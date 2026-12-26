/** sherpa-onnx（SenseVoice int8）本地语音转写，替代慢速 Whisper。 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { APP_DIR } from './paths.mjs'

const requireFromHere = createRequire(import.meta.url)
let sherpaLib = null
function loadSherpa() {
  if (sherpaLib) return sherpaLib
  try { sherpaLib = requireFromHere('sherpa-onnx-node') } catch (error) {
    throw new Error('sherpa-onnx 模块不可用（node_modules/sherpa-onnx-node）：' + ((error && error.message) || error))
  }
  return sherpaLib
}

const pad = (n) => String(n).padStart(2, '0')
function stamp(seconds) { return pad(Math.floor(seconds / 60)) + ':' + pad(Math.floor(seconds) % 60) }

/** 自己解析 16k 单声道 16bit wav（不用 sherpa.readWave：Electron 的 Node 会报 External buffers are not allowed）。 */
function readWav16k(file) {
  const buf = readFileSync(file)
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('不是有效的 wav 文件')
  let offset = 12
  let fmt = null
  let data = null
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) }
    else if (id === 'data') { data = { start: body, length: Math.min(size, buf.length - body) }; break }
    offset = body + size + (size % 2)
  }
  if (!fmt || !data) throw new Error('wav 缺少 fmt/data 块')
  if (fmt.sampleRate !== 16000 || fmt.channels !== 1 || fmt.bits !== 16) throw new Error('需要 16kHz 单声道 16bit wav（当前 ' + fmt.sampleRate + 'Hz/' + fmt.channels + 'ch/' + fmt.bits + 'bit）')
  const count = Math.floor(data.length / 2)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i += 1) samples[i] = buf.readInt16LE(data.start + i * 2) / 32768
  return { samples }
}

export function findSherpaAssets() {
  const base = join(APP_DIR, 'bin', 'models')
  const model = join(base, 'sense-voice', 'model.int8.onnx')
  const tokens = join(base, 'sense-voice', 'tokens.txt')
  const vad = join(base, 'vad', 'silero_vad.onnx')
  if (!existsSync(model) || !existsSync(tokens)) return null
  return { model, tokens, vad: existsSync(vad) ? vad : null }
}

const CHUNK_SECONDS = 25

/** 用 SenseVoice 转写 16k 单声道 wav，返回带 [mm:ss] 时间戳的逐字稿文本。 */
export async function transcribeWithSherpa({ settings, wavFile, onProgress = () => {} }) {
  const assets = findSherpaAssets()
  if (!assets) throw new Error('sherpa-onnx 模型缺失（bin/models/sense-voice）')
  const sherpa = loadSherpa()
  onProgress('本地 SenseVoice：读取音频…')
  const { samples } = readWav16k(wavFile)
  const total = Math.max(1, Math.ceil(samples.length / (CHUNK_SECONDS * 16000)))
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: assets.model, language: 'auto', useInverseTextNormalization: 1 },
      tokens: assets.tokens,
      numThreads: 8, provider: 'cpu', debug: 0,
    },
  })
  onProgress('本地 SenseVoice：转写 0/' + total + ' 段…')
  const pieces = []
  for (let index = 0; index < total; index += 1) {
    const start = index * CHUNK_SECONDS * 16000
    const length = Math.min(CHUNK_SECONDS * 16000, samples.length - start)
    // 全静音段跳过识别（省时间）
    let sum = 0
    const step = 160
    let count = 0
    for (let i = start; i < start + length; i += step) { sum += samples[i] * samples[i]; count += 1 }
    const silent = count > 0 && Math.sqrt(sum / count) < 0.0015
    if (!silent) {
      try {
        const stream = recognizer.createStream()
        stream.acceptWaveform({ samples: samples.slice(start, start + length), sampleRate: 16000 })
        recognizer.decode(stream)
        const result = recognizer.getResult(stream)
        const text = String((result && result.text) || '').trim()
        if (text) pieces.push({ t: index * CHUNK_SECONDS, text })
      } catch (error) {
        onProgress('本地 SenseVoice：第 ' + (index + 1) + ' 段失败 ' + String((error && error.message) || error).slice(0, 60))
      }
    }
    if (index % 4 === 3 || index === total - 1) onProgress('本地 SenseVoice：转写 ' + (index + 1) + '/' + total + ' 段…')
  }
  const lines = []
  for (const piece of pieces) {
    const text = String(piece.text || '').trim()
    if (!text) continue
    if (!lines.length || piece.t - lines[lines.length - 1].t >= 30) lines.push({ t: piece.t, texts: [text] })
    else lines[lines.length - 1].texts.push(text)
  }
  const out = lines.map((line) => '[' + stamp(line.t) + '] ' + line.texts.join('')).join('\n')
  if (!out || out.length < 20) throw new Error('SenseVoice 没有识别出语音内容')
  return out
}
