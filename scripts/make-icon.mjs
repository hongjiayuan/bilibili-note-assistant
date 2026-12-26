/** 生成 app.ico（零依赖：手写 PNG + ICO 容器）。 */
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP_DIR } from '../lib/paths.mjs'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}
function encodePng(size, pixels) {
  const raw = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function mix(a, b, t) { return Math.round(a + (b - a) * t) }
function rounded(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false
  const cx = x < x0 + r ? x0 + r : x > x1 - r ? x1 - r : x
  const cy = y < y0 + r ? y0 + r : y > y1 - r ? y1 - r : y
  const dx = x - cx
  const dy = y - cy
  return dx * dx + dy * dy <= r * r
}

function draw(size) {
  const pixels = Buffer.alloc(size * size * 4)
  const s = size / 64
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const t = (x / size + y / size) / 2
      let r = mix(0x6d, 0x38, t)
      let g = mix(0x6b, 0x32, t)
      let b = mix(0xff, 0xc4, t)
      let a = 255
      if (!rounded(x, y, 0, 0, size - 1, size - 1, Math.round(13 * s))) { a = 0; r = g = b = 0 }
      // 书页
      const px0 = Math.round(15 * s), px1 = Math.round(48 * s) - 1
      const py0 = Math.round(12 * s), py1 = Math.round(51 * s) - 1
      if (rounded(x, y, px0, py0, px1, py1, Math.max(2, Math.round(3 * s)))) { r = g = b = 255 }
      // 书脊
      const spine = Math.round(31.5 * s)
      if (y >= py0 + 2 * s && y <= py1 - 2 * s && x >= spine - Math.max(0.5, s * 0.75) && x <= spine + Math.max(0.5, s * 0.75) && rounded(x, y, px0, py0, px1, py1, Math.max(2, Math.round(3 * s)))) {
        r = 0xc7
        g = 0xd2
        b = 0xfe
      }
      // 文字线
      const lineRows = [20, 26, 32, 38, 44]
      for (const ly of lineRows) {
        const top = Math.round(ly * s)
        const h = Math.max(1, Math.round(1.6 * s))
        if (y >= top && y < top + h && x >= px0 + 4 * s && x <= px1 - 4 * s) {
          const onLeft = x < spine
          const nearSpine = Math.abs(x - spine) < 4 * s
          if (!nearSpine) {
            r = onLeft ? 0x4f : 0x63
            g = onLeft ? 0x46 : 0x66
            b = onLeft ? 0xe5 : 0xf1
            const faded = Math.max(0, Math.min(1, (x - (px0 + 4 * s)) / ((px1 - 4 * s) - (px0 + 4 * s))))
            if (faded > 0.72) { r = 0xee; g = 0xf2; b = 0xff }
          }
        }
      }
      pixels[i] = r
      pixels[i + 1] = g
      pixels[i + 2] = b
      pixels[i + 3] = a
    }
  }
  return pixels
}

const sizes = [16, 32, 48, 64, 128, 256]
const images = sizes.map((size) => encodePng(size, draw(size)))
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = 6 + sizes.length * 16
const entries = sizes.map((size, index) => {
  const entry = Buffer.alloc(16)
  entry[0] = size >= 256 ? 0 : size
  entry[1] = size >= 256 ? 0 : size
  entry[2] = 0
  entry[3] = 0
  entry.writeUInt16LE(1, 4)
  entry.writeUInt16LE(32, 6)
  entry.writeUInt32LE(images[index].length, 8)
  entry.writeUInt32LE(offset, 12)
  offset += images[index].length
  return entry
})
writeFileSync(join(APP_DIR, 'app.ico'), Buffer.concat([header, ...entries, ...images]))
console.log('app.ico 已生成：' + sizes.join('/') + ' px')
