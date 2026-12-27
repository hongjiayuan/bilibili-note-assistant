/** B 站音频 → 语音转写（带时间戳的逐字稿）：先走在线模型，失败则用本地 Whisper。 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { APP_DIR, DATA_DIR } from './paths.mjs'
import { downloadBiliAudio } from './coursemap-core.mjs'
import { findSherpaAssets, transcribeWithSherpa } from './sherpa-asr.mjs'

const CHUNK_SECONDS = 240
const ASR_SYSTEM = '你是语音转写引擎。逐字转写音频中的口语内容，保留中英文混合原文，不要总结、不要翻译、不要添加评论。只输出转写文本。'
const ASR_USER = '请逐字转写这段音频的内容。'

function pickFfmpeg(settings) {
  const candidates = []
  if (settings && settings.ffmpeg) candidates.push(settings.ffmpeg)
  candidates.push('D:\\mingw64\\bin\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe')
  for (const item of candidates) if (existsSync(item)) return item
  return 'ffmpeg'
}

function runProcess(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true })
    let settled = false
    child.on('error', (error) => { if (!settled) { settled = true; reject(error) } })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      if (code === 0) resolve()
      else reject(new Error(command + ' 退出码 ' + code))
    })
  })
}

function listFiles(dir, depth = 0) {
  const out = []
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory() && depth < 3) out.push(...listFiles(full, depth + 1))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

/** 本地 whisper 模型（放在 bin/models 下，优先 small > base）。 */
export function findLocalWhisperModel(settings = {}) {
  const modelDir = join(APP_DIR, 'bin', 'models')
  const wanted = settings.whisperModel ? String(settings.whisperModel) : ''
  let models = listFiles(modelDir).filter((file) => /\.bin$/i.test(file))
  if (wanted) models = [join(modelDir, wanted), ...models.filter((file) => !file.endsWith(wanted))].filter((file) => existsSync(file))
  // 同尺寸下优先量化版（q5/q8，通常快很多）
  const rank = (file) => {
    const tier = /small/i.test(file) ? 0 : /base/i.test(file) ? 1 : /tiny/i.test(file) ? 2 : 3
    const quant = /q[0-9]_[01]/i.test(file) ? 0 : 1
    return tier * 10 + quant
  }
  models = models.slice().sort((a, b) => rank(a) - rank(b) || statSync(a).size - statSync(b).size)
  return models[0] || ''
}

const requireFromHere = createRequire(import.meta.url)
let whisperAddon = null
function loadWhisperAddon() {
  if (whisperAddon) return whisperAddon
  try {
    whisperAddon = requireFromHere('@fugood/whisper.node')
  } catch (error) {
    throw new Error('本地 Whisper 模块不可用（node_modules/@fugood/whisper.node）：' + ((error && error.message) || error))
  }
  return whisperAddon
}

async function transcribeWithWhisper({ settings, audioFile, dir, onProgress = () => {} }) {
  const model = findLocalWhisperModel(settings)
  if (!model) throw new Error('本地 Whisper 模型不存在（bin/models/ggml-*.bin）')
  const wav = join(tmpdir(), 'ca-' + basename(dir) + '.wav')
  onProgress('本地 Whisper：转换音频…')
  await runProcess(pickFfmpeg(settings), ['-y', '-i', audioFile, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', wav])
  const { initWhisper } = loadWhisperAddon()
  onProgress('本地 Whisper：加载模型…')
  const context = await initWhisper({ filePath: model, useGpu: false })
  try {
    onProgress('本地 Whisper：转写中（30 分钟音频通常要几分钟）…')
    const maxThreads = Math.max(2, Math.min(16, Number(process.env.NUMBER_OF_PROCESSORS) || 8))
    let seenSegments = 0
    const { promise } = context.transcribeFile(wav, {
      language: 'auto',
      maxThreads,
      onNewSegments: (partial) => {
        try {
          const list = partial && partial.segments ? partial.segments : []
          seenSegments += list.length
          if (seenSegments >= 6) {
            seenSegments = 0
            const last = list[list.length - 1]
            const at = last && typeof last.t1 === 'number' ? Math.floor(last.t1 / 1000) : 0
            onProgress('本地 Whisper：转写中（已到 ' + stamp(at) + ' / 共 ' + stamp(Math.round((statSync(wav).size - 44) / 32000)) + '）…')
          }
        } catch { /* 忽略 */ }
      },
    })
    const result = await promise
    const segments = Array.isArray(result && result.segments) ? result.segments : (result && result.text ? [] : [])
    if (!segments.length) throw new Error('Whisper 没有转写出内容')
    // 把毫秒级 segment 按 60 秒桶合并成带 [mm:ss] 的行
    const lines = []
    let bucket = -1
    let buffer = ''
    const flush = () => { if (buffer.trim()) lines.push('[' + stamp(bucket * 60) + '] ' + buffer.trim()); buffer = '' }
    for (const seg of segments) {
      const text = String((seg && seg.text) || '').replace(/\s+/g, ' ').trim()
      if (!text) continue
      const ms = typeof seg.t0 === 'number' && seg.t0 > 0 ? seg.t0 : 0
      const nextBucket = Math.floor(ms / 1000 / 60)
      if (bucket >= 0 && nextBucket !== bucket) { flush(); bucket = nextBucket }
      if (bucket < 0) bucket = nextBucket
      buffer += (buffer ? ' ' : '') + text
    }
    flush()
    if (!lines.length) throw new Error('Whisper 没有转写出内容')
    return lines.join('\n')
  } finally {
    try { await context.release() } catch { /* 忽略 */ }
    try { rmSync(wav, { force: true }) } catch { /* 忽略 */ }
  }
}

async function postAudio(settings, file) {
  const b64 = readFileSync(file).toString('base64')
  const url = String(settings.llm.baseUrl || '').replace(/\/+$/, '') + '/chat/completions'
  if (!settings.llm.baseUrl || !settings.llm.apiKey) throw new Error('没有配置模型端点或 API Key')
  const payload = {
    model: settings.asrModel || 'qwen3.5-omni-flash',
    messages: [
      { role: 'system', content: ASR_SYSTEM },
      { role: 'user', content: [{ type: 'text', text: ASR_USER }, { type: 'input_audio', input_audio: { data: 'data:audio/mpeg;base64,' + b64, format: 'mp3' } }] },
    ],
    max_tokens: 4000,
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(new Error('转写超时')), 150000)
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + settings.llm.apiKey }, body: JSON.stringify(payload), signal: ac.signal })
    const text = await res.text()
    if (!res.ok) throw new Error('ASR HTTP ' + res.status + '：' + text.slice(0, 200))
    let json = null
    try { json = JSON.parse(text) } catch { throw new Error('ASR 返回非 JSON') }
    const msg = json && json.choices && json.choices[0] && json.choices[0].message
    const content = msg && typeof msg.content === 'string' ? msg.content : ''
    if (!content.trim()) throw new Error('ASR 返回空内容（finish_reason=' + (json && json.choices && json.choices[0] && json.choices[0].finish_reason) + '）')
    return content.trim()
  } finally { clearTimeout(timer) }
}

async function transcribeChunk(settings, file) {
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try { return await postAudio(settings, file) } catch (error) {
      lastError = error
      if (/Arrearage|HTTP 401|HTTP 403|Access denied/i.test(String(error && error.message))) break
      await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)))
    }
  }
  throw lastError
}

async function transcribeWithGateway({ settings, audioFile, dir, onProgress = () => {} }) {
  const chunksDir = join(dir, 'chunks')
  if (!existsSync(chunksDir) || !readdirSync(chunksDir).some((name) => name.endsWith('.mp3'))) {
    rmSync(chunksDir, { recursive: true, force: true })
    mkdirSync(chunksDir, { recursive: true })
    onProgress('切分音频…')
    await runProcess(pickFfmpeg(settings), ['-y', '-i', audioFile, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', '-f', 'segment', '-segment_time', String(CHUNK_SECONDS), '-reset_timestamps', '1', join(chunksDir, 'chunk-%03d.mp3')])
  }
  const files = readdirSync(chunksDir).filter((name) => name.endsWith('.mp3')).sort()
  if (!files.length) throw new Error('音频切分失败（ffmpeg 没有产出分段）')
  const texts = new Array(files.length).fill('')
  let next = 0
  let done = 0
  const workers = Math.min(2, files.length)
  async function worker() {
    while (true) {
      const index = next
      next += 1
      if (index >= files.length) return
      const text = await transcribeChunk(settings, join(chunksDir, files[index]))
      texts[index] = text
      done += 1
      onProgress('语音转写 ' + done + '/' + files.length)
    }
  }
  await Promise.all(Array.from({ length: workers }, () => worker()))
  return texts.map((text, index) => '[' + stamp(index * CHUNK_SECONDS) + '] ' + text).join('\n')
}

const pad = (n) => String(n).padStart(2, '0')
function stamp(seconds) { return pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60) }

/** 返回带 [mm:ss] 时间戳的逐字稿文本；失败抛错。 */
export async function transcribeVideo({ settings, bvid, cid, onProgress = () => {} }) {
  const key = String(bvid) + '-' + String(cid || 0)
  const transcriptDir = join(DATA_DIR, 'transcripts')
  mkdirSync(transcriptDir, { recursive: true })
  const transcriptFile = join(transcriptDir, key + '.txt')
  if (existsSync(transcriptFile)) {
    try {
      const cached = readFileSync(transcriptFile, 'utf8').trim()
      if (cached.length > 100) { onProgress('复用已缓存的逐字稿'); return cached }
    } catch { /* 忽略 */ }
  }
  const dir = join(DATA_DIR, 'audio', key)
  mkdirSync(dir, { recursive: true })
  const audioFile = join(dir, 'audio.m4s')
  if (!existsSync(audioFile) || readFileSync(audioFile).length < 100000) {
    onProgress('下载音频…')
    await downloadBiliAudio(bvid, cid, audioFile)
  }
  let full = ''
  const errors = []
  // 1) 本地 SenseVoice（最快，优先）
  if (findSherpaAssets()) {
    const wav = join(tmpdir(), 'ca-' + basename(dir) + '.wav')
    try {
      onProgress('本地 SenseVoice：转换音频…')
      await runProcess(pickFfmpeg(settings), ['-y', '-i', audioFile, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', wav])
      full = await transcribeWithSherpa({ settings, wavFile: wav, onProgress })
    } catch (error) {
      if (error && error.canceled) throw error
      errors.push('SenseVoice: ' + String((error && error.message) || error).slice(0, 120))
      full = ''
    } finally {
      try { rmSync(wav, { force: true }) } catch { /* 忽略 */ }
    }
  }
  // 2) 在线网关（qwen omni 等）
  if (!full) {
    try {
      full = await transcribeWithGateway({ settings, audioFile, dir, onProgress })
    } catch (error) {
      if (error && error.canceled) throw error
      errors.push('在线: ' + String((error && error.message) || error).slice(0, 120))
      // 3) 本地 Whisper 兜底
      if (findLocalWhisperModel(settings)) {
        try {
          onProgress('在线转写不可用，改用本地 Whisper…')
          full = await transcribeWithWhisper({ settings, audioFile, dir, onProgress })
        } catch (localError) {
          errors.push('Whisper: ' + String((localError && localError.message) || localError).slice(0, 120))
        }
      }
    }
  }
  if (!full || full.length < 50) throw new Error('语音转写失败：' + errors.join('；'))
  try { writeFileSync(transcriptFile, full, 'utf8') } catch { /* 忽略 */ }
  try { rmSync(join(dir, 'chunks'), { recursive: true, force: true }) } catch { /* 忽略 */ }
  // 保留 audio.m4s 以便重试/复扫；占用较大时可手动删除 data/audio
  return full
}
