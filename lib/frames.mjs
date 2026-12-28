/** 视频抽帧 + 画面理解（视觉模型）+ 筛选有用画面，供图文笔记使用。 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from './paths.mjs'
import { downloadBiliVideo, parseJson } from './coursemap-core.mjs'

const pad = (n) => String(n).padStart(2, '0')
export function stamp(seconds) { return pad(Math.floor(seconds / 60)) + ':' + pad(Math.floor(seconds % 60)) }

export function pickFfmpeg(settings) {
  const candidates = []
  if (settings && settings.ffmpeg) candidates.push(settings.ffmpeg)
  candidates.push('D:\\mingw64\\bin\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe')
  for (const item of candidates) if (existsSync(item)) return item
  return 'ffmpeg'
}

function runFfmpegCapture(ffmpeg, args, onLine) {
  return new Promise((resolve) => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let rest = ''
    let tail = ''
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8')
      tail = (tail + text).slice(-1500)
      rest += text
      const lines = rest.split(/\r?\n/)
      rest = lines.pop() || ''
      for (const line of lines) onLine(line)
    })
    child.on('error', (error) => resolve({ code: -1, tail: String((error && error.message) || error) }))
    child.on('close', (code) => { if (rest) onLine(rest); resolve({ code, tail }) })
  })
}

/** 抽候选帧：场景切换（画面大变化）+ 每 20 秒兜底，按时间合并去重。 */
export async function extractFrames({ settings, bvid, cid, videoFile, onProgress = () => {} }) {
  const baseDir = join(DATA_DIR, 'video', String(bvid) + '-' + String(cid || 0))
  const sceneDir = join(baseDir, 'frames', 'scene')
  const intervalDir = join(baseDir, 'frames', 'interval')
  rmSync(join(baseDir, 'frames'), { recursive: true, force: true })
  mkdirSync(sceneDir, { recursive: true })
  mkdirSync(intervalDir, { recursive: true })
  const ffmpeg = pickFfmpeg(settings)
  onProgress('抽帧：场景切换检测…')
  const sceneTimes = []
  const r1 = await runFfmpegCapture(ffmpeg, [
    '-hide_banner', '-y', '-i', videoFile,
    '-vf', "select='gt(scene,0.25)',scale=640:-2,showinfo,format=yuvj420p",
    '-fps_mode', 'vfr', '-q:v', '4',
    join(sceneDir, 'f_%05d.jpg'),
  ], (line) => {
    const m = line.match(/pts_time:([0-9.]+)/)
    if (m) sceneTimes.push(Number(m[1]))
  })
  if (r1.code !== 0) throw new Error('抽帧失败（场景检测）：' + (r1.tail || '').slice(-120))
  const sceneFiles = readdirSync(sceneDir).filter((n) => n.endsWith('.jpg')).sort()
  const frames = []
  for (let i = 0; i < sceneFiles.length; i += 1) {
    const t = i < sceneTimes.length ? sceneTimes[i] : 0
    frames.push({ time: t, file: join(sceneDir, sceneFiles[i]), from: 'scene' })
  }
  onProgress('抽帧：每 20 秒兜底采样…')
  const STEP = 20
  const r2 = await runFfmpegCapture(ffmpeg, [
    '-hide_banner', '-y', '-i', videoFile,
    '-vf', 'fps=1/' + STEP + ',scale=640:-2,format=yuvj420p',
    '-q:v', '4', join(intervalDir, 'f_%05d.jpg'),
  ], () => {})
  if (r2.code !== 0) throw new Error('抽帧失败（间隔采样）：' + (r2.tail || '').slice(-120))
  const intFiles = readdirSync(intervalDir).filter((n) => n.endsWith('.jpg')).sort()
  for (let i = 0; i < intFiles.length; i += 1) frames.push({ time: i * STEP, file: join(intervalDir, intFiles[i]), from: 'interval' })
  frames.sort((a, b) => a.time - b.time || (a.from === 'scene' ? -1 : 1))
  const kept = []
  for (const f of frames) {
    const last = kept[kept.length - 1]
    if (last && Math.abs(f.time - last.time) < 2) { if (f.from === 'scene' && last.from !== 'scene') kept[kept.length - 1] = f; continue }
    kept.push(f)
  }
  kept.sort((a, b) => a.time - b.time)
  return kept
}

const VISION_PROMPT = [
  '这是一段视频课程里的画面截图。请判断它是否包含值得记入学习笔记的画面信息：',
  '判断标准：只要画面里有 PPT/课件/板书/图表/示意图/代码/演示/文档截图/课程要点文字（比如屏幕上显示的标题、要点、数字、英文术语），就算有用（即使同时有讲解者出镜或底部字幕）。',
  '只有画面里除了讲解者（脸/上半身）和底部口语字幕之外，没有任何课件/文字/图表时，才算没用（useful=false，kind 填 face/scene/transition）。',
  '画面底部的口语字幕不算课件内容，不要抄进 text；text 只抄录课件/图表/屏幕要点文字。',
  '只输出一行 JSON（不要 markdown 代码块）：',
  '{"useful":true或false,"kind":"ppt|board|chart|code|demo|example|face|scene|transition|other","title":"画面主题(不超过20字)","text":"课件/画面的关键文字(没有就空字符串)","desc":"一句话描述画面内容(不超过50字)"}',
].join('')

async function describeOne({ settings, model, base, key, frame }) {
  const b64 = readFileSync(frame.file).toString('base64')
  const body = {
    model,
    temperature: 0,
    max_tokens: 300,
    messages: [{ role: 'user', content: [
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } },
      { type: 'text', text: '画面时间点：' + stamp(frame.time) + '\n' + VISION_PROMPT },
    ] }],
  }
  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error('视觉模型 HTTP ' + res.status + '：' + text.slice(0, 100))
  let json = null
  try { json = JSON.parse(text) } catch { throw new Error('视觉模型返回非 JSON') }
  const content = (json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || ''
  const parsed = parseJson(content)
  if (!parsed || typeof parsed !== 'object') throw new Error('视觉模型输出无法解析')
  if (!parsed.title && !parsed.text && !parsed.desc) throw new Error('视觉模型输出为空')
  return {
    useful: parsed.useful === true || parsed.useful === 'true',
    kind: String(parsed.kind || 'other').toLowerCase(),
    title: String(parsed.title || '').trim().slice(0, 40),
    text: String(parsed.text || '').replace(/\\n/g, ' ').trim().slice(0, 500),
    desc: String(parsed.desc || '').trim().slice(0, 120),
  }
}

/** 并发调用视觉模型，给每个候选帧打标。失败帧记为无用。 */
export async function describeFrames({ settings, frames, onProgress = () => {} }) {
  const model = settings.visionModel || 'deepseek-chat'
  const base = String(settings.visionBaseUrl || settings.llm.baseUrl || '').replace(/\/+$/, '')
  const key = settings.visionApiKey || settings.llm.apiKey
  if (!base || !key) throw new Error('没有配置视觉模型端点或 API Key')
  if (!frames.length) return []
  const results = new Array(frames.length).fill(null)
  let cursor = 0
  let done = 0
  const concurrency = Math.min(6, frames.length)
  async function worker() {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= frames.length) return
      let lastError = null
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try { results[index] = await describeOne({ settings, model, base, key, frame: frames[index] }); lastError = null; break } catch (error) {
          lastError = error
          await new Promise((resolve) => setTimeout(resolve, 400))
        }
      }
      if (lastError) results[index] = { useful: false, kind: 'error', title: '', text: '', desc: String((lastError && lastError.message) || lastError).slice(0, 80) }
      done += 1
      if (done % 5 === 0 || done === frames.length) onProgress('画面分析 ' + done + '/' + frames.length)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  return results
}

/** 两段文本的 bigram Dice 相似度。 */
function textSimilarity(a, b) {
  if (!a || !b) return 0
  if (a.includes(b) || b.includes(a)) return 1
  const bigrams = (s) => { const m = new Set(); for (let i = 0; i < s.length - 1; i += 1) m.add(s.slice(i, i + 2)); return m }
  const A = bigrams(a), B = bigrams(b)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const x of A) if (B.has(x)) inter += 1
  return (2 * inter) / (A.size + B.size)
}
const normKey = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

/** 依据视觉结果筛选：去掉无用/重复画面，编号 IMG-1..N。 */
export function selectUsefulFrames(frames, descriptions) {
  const out = []
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i]
    const d = descriptions[i]
    if (!d || !d.useful) continue
    if (['face', 'scene', 'transition', 'error'].includes(d.kind)) continue
    const text = String(d.text || '')
    const title = String(d.title || '')
    if (text.replace(/\s+/g, '').length < 4 && title.replace(/\s+/g, '').length < 2) continue
    const tKey = normKey(title)
    const xKey = normKey(text)
    const size = tKey.length + xKey.length
    let merged = false
    for (const item of out) {
      const sameTitle = tKey && item._tKey && (tKey === item._tKey || (tKey.length > 3 && item._tKey.length > 3 && textSimilarity(tKey, item._tKey) > 0.72))
      const sameText = xKey.length > 8 && item._xKey && item._xKey.length > 8 && textSimilarity(xKey, item._xKey) > 0.6
      if (!sameTitle && !sameText) continue
      if (size > item._size) {
        item.time = frame.time; item.stamp = stamp(frame.time); item.file = frame.file; item.kind = d.kind
        item.title = title; item.text = text; item.desc = d.desc; item._tKey = tKey; item._xKey = xKey; item._size = size
      }
      merged = true
      break
    }
    if (merged) continue
    out.push({ time: frame.time, stamp: stamp(frame.time), file: frame.file, kind: d.kind, title, text, desc: d.desc, _tKey: tKey, _xKey: xKey, _size: size })
  }
  let list = out.slice().sort((a, b) => a.time - b.time)
  if (list.length > 60) {
    const picked = []
    const step = list.length / 60
    for (let i = 0; i < 60; i += 1) picked.push(list[Math.floor(i * step)])
    list = picked
  }
  return list.map((item, index) => ({ id: index + 1, time: item.time, stamp: item.stamp, file: item.file, kind: item.kind, title: item.title, text: item.text, desc: item.desc }))
}

/** 下载视频 + 抽帧 + 识图 + 筛选 一条龙。返回有用的画面列表（失败时抛错，由调用方降级为纯文字笔记）。 */
export async function processVideoFrames({ settings, bvid, cid, onProgress = () => {} }) {
  const dir = join(DATA_DIR, 'video', String(bvid) + '-' + String(cid || 0))
  mkdirSync(dir, { recursive: true })
  const videoFile = join(dir, 'video.m4s')
  if (!existsSync(videoFile) || statSync(videoFile).size < 10000) {
    onProgress('下载视频画面…')
    await downloadBiliVideo(bvid, cid, videoFile, settings.videoMaxHeight || 720)
  }
  const candidates = await extractFrames({ settings, bvid, cid, videoFile, onProgress })
  if (!candidates.length) return []
  onProgress('分析 ' + candidates.length + ' 张候选画面…')
  const descriptions = await describeFrames({ settings, frames: candidates, onProgress })
  const useful = selectUsefulFrames(candidates, descriptions)
  return useful
}

/** 清理某条视频（某个分P）的中间缓存：按 bvid+cid 定位，只清它自己，不动别的。 */
export function cleanupVideoCaches(bvid, cid) {
  if (!bvid) return
  const key = String(bvid) + '-' + String(cid || 0)
  for (const target of [join(DATA_DIR, 'video', key), join(DATA_DIR, 'audio', key)]) {
    try { rmSync(target, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
  try { rmSync(join(DATA_DIR, 'transcripts', key + '.txt'), { force: true }) } catch { /* 忽略 */ }
}

