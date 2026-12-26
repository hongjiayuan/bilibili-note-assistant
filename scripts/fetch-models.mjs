/** 下载本地语音识别模型（SenseVoice int8 + tokens + Silero VAD），默认走 hf-mirror，带 sha256 校验。
 *  用法：npm run fetch-models   （可用环境变量 HF_ENDPOINT 换镜像，PARTS 调分片数） */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MIRROR = (process.env.HF_ENDPOINT || 'https://hf-mirror.com').replace(/\/+$/, '')
const FILES = [
  {
    out: 'bin/models/sense-voice/model.int8.onnx',
    url: MIRROR + '/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx',
    bytes: 239233841,
    sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
  },
  {
    out: 'bin/models/sense-voice/tokens.txt',
    url: MIRROR + '/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt',
    bytes: 315894,
    sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
  },
  {
    out: 'bin/models/vad/silero_vad.onnx',
    url: MIRROR + '/onnx-community/silero-vad/resolve/main/onnx/model.onnx',
    bytes: 2243022,
    sha256: 'a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808',
  },
]

function sha256(file) { return createHash('sha256').update(readFileSync(file)).digest('hex') }

for (const file of FILES) {
  const out = join(ROOT, file.out)
  if (existsSync(out) && statSync(out).size === file.bytes && sha256(out) === file.sha256) {
    console.log('[跳过] 已存在且校验通过：' + file.out)
    continue
  }
  mkdirSync(dirname(out), { recursive: true })
  console.log('[下载] ' + file.out + '（' + (file.bytes / 1048576).toFixed(1) + ' MB）')
  const result = spawnSync(process.execPath, [
    join(ROOT, 'scripts', 'fetch-file.mjs'), file.url, out, String(file.bytes), file.sha256, String(process.env.PARTS || 4),
  ], { stdio: 'inherit' })
  if (result.status !== 0) { console.error('下载失败：' + file.url); process.exit(1) }
}
console.log('模型就绪：' + join(ROOT, 'bin', 'models'))
