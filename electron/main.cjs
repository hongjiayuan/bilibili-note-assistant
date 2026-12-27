// 课程助手 · Electron 外壳：拉起本地服务 → 独立窗口 + 系统托盘 + 通知 + 单实例 + 开机自启
const { app, BrowserWindow, Tray, Menu, nativeImage, dialog, shell } = require('electron')
const { spawn } = require('node:child_process')
const path = require('node:path')
const http = require('node:http')
const fs = require('node:fs')

const APP_DIR = path.join(__dirname, '..')
const PORT = (() => { try { return Number(JSON.parse(fs.readFileSync(path.join(APP_DIR, 'data', 'settings.json'), 'utf8')).port) || 3099 } catch { return 3099 } })()
const BASE = 'http://127.0.0.1:' + PORT
const ICON = path.join(APP_DIR, 'app.ico')
const LOG_FILE = path.join(APP_DIR, 'data', 'electron.log')

function logLine(message) {
  try { fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true }); fs.appendFileSync(LOG_FILE, '[' + new Date().toISOString() + '] ' + message + '\n') } catch { /* 忽略 */ }
}
process.on('uncaughtException', (error) => { logLine('uncaught: ' + ((error && error.stack) || error)) })
process.on('unhandledRejection', (error) => { logLine('rejection: ' + ((error && error.stack) || error)) })
app.disableHardwareAcceleration()

let win = null
let tray = null
let serverProc = null
let quitting = false

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => { showWindow() })
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

function ping() {
  return new Promise((resolve) => {
    const req = http.get(BASE + '/api/ping', { timeout: 1500 }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode === 200))
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

async function ensureServer() {
  if (await ping()) return true
  // 用 Electron 自带的 Node 跑本地服务（ELECTRON_RUN_AS_NODE）
  const env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
  serverProc = spawn(process.execPath, ['server.mjs'], { cwd: APP_DIR, env, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true })
  serverProc.on('exit', () => { serverProc = null })
  for (let i = 0; i < 80; i += 1) {
    await sleep(500)
    if (await ping()) return true
  }
  return false
}

function showWindow() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createWindow() {
  win = new BrowserWindow({
    width: 1160,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: '#f6f7f9',
    title: '课程助手',
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, spellcheck: false },
  })
  win.loadURL(BASE + '/')
  win.on('close', (event) => {
    if (!quitting) { event.preventDefault(); win.hide() }
  })
  win.on('closed', () => { win = null })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  // 允许 F5 / Ctrl+R 刷新界面
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.key === 'F5' || (input.control && String(input.key).toLowerCase() === 'r'))) {
      win.webContents.reload()
      event.preventDefault()
    }
  })
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '打开课程助手', click: showWindow },
    { type: 'separator' },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked, path: process.execPath, args: [] })
      },
    },
    { type: 'separator' },
    { label: '退出课程助手', click: () => { quitting = true; app.quit() } },
  ])
}

function createTray() {
  try {
    const image = nativeImage.createFromPath(ICON)
    tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image)
    tray.setToolTip('课程助手 · 输入标题生成图文笔记')
    tray.setContextMenu(buildTrayMenu())
    tray.on('click', showWindow)
    tray.on('double-click', showWindow)
  } catch { /* 托盘失败不影响主窗口 */ }
}

app.whenReady().then(async () => {
  logLine('app ready; exe=' + process.execPath)
  Menu.setApplicationMenu(null)
  const ok = await ensureServer()
  logLine('server up=' + ok)
  if (!ok) {
    logLine('server failed; see ' + path.join(APP_DIR, 'data', 'app.log'))
    dialog.showErrorBox('课程助手', '本地服务启动失败。请查看 resources\\app\\data\\app.log 里的报错。')
    quitting = true
    app.quit()
    return
  }
  createWindow()
  createTray()
  logLine('window + tray created')
}).catch((error) => {
  logLine('whenReady failed: ' + ((error && error.stack) || error))
})

app.on('window-all-closed', () => { /* 留在托盘 */ })
app.on('before-quit', () => {
  quitting = true
  if (serverProc) { try { serverProc.kill() } catch { /* 忽略 */ } serverProc = null }
})