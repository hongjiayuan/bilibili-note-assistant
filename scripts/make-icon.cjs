// 用 Electron 把 scripts/icon.svg 渲染成 app.ico（16/32/48/64/128/256，PNG 压缩条目）
const { app, BrowserWindow, nativeImage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const APP_DIR = path.join(__dirname, '..')
const SVG = path.join(__dirname, 'icon.svg')
const OUT = path.join(APP_DIR, 'app.ico')
const SIZES = [16, 32, 48, 64, 128, 256]
const LOG = path.join(__dirname, 'icon.log')
function logLine(m) { try { fs.appendFileSync(LOG, '[' + new Date().toISOString() + '] ' + m + '\n') } catch { /* 忽略 */ } }
logLine('start')

function buildIco(pngs) {
  const count = pngs.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(count, 4)
  const dir = Buffer.alloc(16 * count)
  const data = Buffer.concat(pngs.map((p) => p.buf))
  let offset = 6 + 16 * count
  pngs.forEach((p, i) => {
    const base = i * 16
    dir[base] = p.size >= 256 ? 0 : p.size
    dir[base + 1] = p.size >= 256 ? 0 : p.size
    dir[base + 2] = 0; dir[base + 3] = 0
    dir.writeUInt16LE(1, base + 4); dir.writeUInt16LE(32, base + 6)
    dir.writeUInt32LE(p.buf.length, base + 8)
    dir.writeUInt32LE(offset, base + 12)
    offset += p.buf.length
  })
  return Buffer.concat([header, dir, data])
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const svg = fs.readFileSync(SVG, 'utf8')
  const html = '<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block}</style></head><body>' + svg + '</body></html>'
  const win = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, backgroundColor: '#00000000', webPreferences: { offscreen: true } })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  await new Promise((r) => setTimeout(r, 600))
  logLine('loaded')
  const shot = await win.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 })
  logLine('captured ' + shot.toPNG().length + ' bytes ' + shot.getSize().width + 'x' + shot.getSize().height)
  const base = nativeImage.createFromBuffer(shot.toPNG())
  if (base.isEmpty()) { console.error('render failed: empty image'); app.exit(1); return }
  fs.writeFileSync(path.join(APP_DIR, 'scripts', 'icon-preview.png'), base.toPNG())
  const pngs = SIZES.map((size) => ({ size, buf: size === 512 ? base.toPNG() : base.resize({ width: size, height: size, quality: 'best' }).toPNG() }))
  fs.writeFileSync(OUT, buildIco(pngs))
  console.log('app.ico written:', OUT, fs.statSync(OUT).size, 'bytes')
  app.quit()
}).catch((e) => { logLine('ERR ' + ((e && e.stack) || e)); console.error(e); app.exit(1) })
