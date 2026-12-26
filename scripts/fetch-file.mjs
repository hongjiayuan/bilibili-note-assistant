/** 通用分片下载器：node scripts/fetch-file.mjs <url> <file> <totalBytes> <sha256|-> [parts] */
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
const [url, file, totalText, expected, partsText] = process.argv.slice(2)
const TOTAL = Number(totalText)
const PARTS = Number(partsText) || 4
const PARTS_MAX = Math.max(1, Math.min(PARTS, 12))
if (!url || !file || !TOTAL) { console.log('usage: fetch-file.mjs <url> <file> <totalBytes> <sha256|-> [parts]'); process.exit(1) }
mkdirSync(dirname(file), { recursive: true })
const partFile = (i) => file + '.part' + i
const chunk = Math.ceil(TOTAL / PARTS_MAX)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (existsSync(file) && statSync(file).size === TOTAL) {
  if (!expected || expected === '-') { console.log('already present'); process.exit(0) }
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
  if (hash === expected) { console.log('already OK'); process.exit(0) }
  console.log('existing hash mismatch, removing'); unlinkSync(file)
}
async function downloadPart(i) {
  const start = i * chunk
  const end = Math.min(TOTAL - 1, start + chunk - 1)
  const want = end - start + 1
  if (want <= 0) return
  let have = existsSync(partFile(i)) ? statSync(partFile(i)).size : 0
  if (have > want) { unlinkSync(partFile(i)); have = 0 }
  for (let attempt = 0; have < want && attempt < 200; attempt += 1) {
    try {
      const r = await fetch(url, { headers: { Range: 'bytes=' + (start + have) + '-' + end }, signal: AbortSignal.timeout(300000) })
      if (r.status !== 206) throw new Error('HTTP ' + r.status)
      const reader = r.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        appendFileSync(partFile(i), Buffer.from(value))
        have += value.length
      }
    } catch (e) {
      console.log('part', i, 'attempt', attempt, 'ERR', (e.message || '').slice(0, 50), 'have', have)
      await sleep(1500)
    }
  }
  if (have < want) throw new Error('part ' + i + ' incomplete ' + have + '/' + want)
}
const printer = setInterval(() => {
  let total = 0
  for (let i = 0; i < PARTS_MAX; i += 1) if (existsSync(partFile(i))) total += statSync(partFile(i)).size
  console.log('download', (total / 1048576).toFixed(1), '/', (TOTAL / 1048576).toFixed(1), 'MB')
}, 20000)
try {
  await Promise.all(Array.from({ length: PARTS_MAX }, (_, i) => downloadPart(i)))
  clearInterval(printer)
  const out = openSync(file, 'w')
  for (let i = 0; i < PARTS_MAX; i += 1) {
    const buf = readFileSync(partFile(i))
    writeSync(out, buf, 0, buf.length, i * chunk)
    unlinkSync(partFile(i))
  }
  closeSync(out)
  if (expected && expected !== '-') {
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
    console.log('sha256', hash, hash === expected ? 'OK' : 'MISMATCH')
    if (hash !== expected) { unlinkSync(file); process.exit(1) }
  }
  console.log('DONE', statSync(file).size)
} catch (e) { clearInterval(printer); console.log('FAILED', e.message); process.exit(1) }
