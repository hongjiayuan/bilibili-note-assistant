/** HTTP 服务：静态页面 + JSON API + SSE 实时推送。零依赖。 */
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, appendFileSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { APP_DIR, DATA_DIR, LOG_FILE, PUBLIC_DIR, VERSION } from './lib/paths.mjs'
import { loadSettings } from './lib/settings.mjs'
import { createEngine } from './lib/engine.mjs'
import { configureManuals, importManuals, listManuals } from './lib/pipeline.mjs'

mkdirSync(DATA_DIR, { recursive: true })

function rotateLog() {
  try {
    if (existsSync(LOG_FILE) && statSync(LOG_FILE).size > 1024 * 1024) renameSync(LOG_FILE, LOG_FILE + '.1')
  } catch { /* 忽略 */ }
}

function log(level, message) {
  const line = '[' + new Date().toISOString() + '] [' + level + '] ' + message
  try { appendFileSync(LOG_FILE, line + '\n', 'utf8') } catch { /* 忽略 */ }
  rotateLog()
  if (level === 'error') console.error(line)
  else if (process.env.COURSE_ASSISTANT_VERBOSE) console.log(line)
}

const settings = loadSettings()
configureManuals(settings.manualsDir)
const imported = importManuals(settings.sourceDir)
if (imported) log('info', '已从 ' + settings.sourceDir + ' 导入 ' + imported + ' 个学科手册')
let engine = null
let emitPending = false

const clients = new Set()

function broadcast() {
  if (!engine) return
  const payload = 'data: ' + JSON.stringify(engine.snapshot()) + '\n\n'
  for (const res of clients) {
    try { res.write(payload) } catch { clients.delete(res) }
  }
}

function emit() {
  if (emitPending) return
  emitPending = true
  setTimeout(() => { emitPending = false; broadcast() }, 120)
}

engine = createEngine({ settings, log, emit })

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' }

function json(res, code, data) {
  const body = JSON.stringify(data)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) })
  res.end(body)
}

function readBody(req) {
  return new Promise((done, fail) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 1024 * 1024) { fail(new Error('请求体过大')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) return done({})
      try { done(JSON.parse(text)) } catch { fail(new Error('请求体不是合法 JSON')) }
    })
    req.on('error', fail)
  })
}

function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '')
  const file = resolve(PUBLIC_DIR, normalize(rel).replace(/^(\.\.(\\|\/))+/, ''))
  if (!file.startsWith(resolve(PUBLIC_DIR)) || !existsSync(file)) return false
  const body = readFileSync(file)
  res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Length': body.length })
  res.end(body)
  return true
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname
  try {
    if (path === '/api/ping') return json(res, 200, { ok: true, version: VERSION })

    if (path === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      res.write('retry: 2000\n\n')
      clients.add(res)
      res.write('data: ' + JSON.stringify(engine.snapshot()) + '\n\n')
      const keep = setInterval(() => { try { res.write(': keep-alive\n\n') } catch { /* 忽略 */ } }, 20000)
      req.on('close', () => { clearInterval(keep); clients.delete(res) })
      return
    }

    if (path === '/api/state') return json(res, 200, engine.snapshot())

    if (path === '/api/restart' && req.method === 'POST') {

      log('info', '收到重启请求')
      const { spawn } = await import('node:child_process')
      spawn(process.execPath, ['server.mjs'], { cwd: APP_DIR, detached: true, stdio: 'ignore', windowsHide: true }).unref()
      json(res, 200, { ok: true })
      setTimeout(() => process.exit(0), 400)
      return
    }

    if ((path === '/api/scan' || path === '/api/enqueue') && req.method === 'POST') {
      const body = await readBody(req)
      try {
        const job = engine.enqueue({ link: body.link, isCollection: body.isCollection === true, partTitle: body.partTitle })
        return json(res, 200, { ok: true, started: true, id: job.id })
      } catch (error) {
        return json(res, 400, { ok: false, error: String((error && error.message) || error), candidates: error && error.candidates })
      }
    }

    if (path === '/api/cancel' && req.method === 'POST') {
      const body = await readBody(req)
      try {
        const result = engine.cancelJob(String(body.id || ''))
        return json(res, 200, { ok: true, ...result })
      } catch (error) {
        return json(res, 400, { ok: false, error: String((error && error.message) || error) })
      }
    }

    if ((path === '/api/queue/delete' || path === '/api/queue-delete') && req.method === 'POST') {
      const body = await readBody(req)
      try {
        const result = engine.removeJob(String(body.id || ''))
        return json(res, 200, { ok: true, ...result })
      } catch (error) {
        return json(res, 400, { ok: false, error: String((error && error.message) || error) })
      }
    }

    if (path === '/api/delete' && req.method === 'POST') {
      const body = await readBody(req)
      try {
        const result = engine.removeNote(body.key)
        return json(res, 200, { ok: true, result })
      } catch (error) {
        return json(res, 400, { ok: false, error: String((error && error.message) || error) })
      }
    }

    if (path === '/api/notes') {
      const manuals = listManuals()
      return json(res, 200, { manuals: manuals.map((item) => ({ subject: item.subject, videos: item.sections.map((section) => section.heading) })) })
    }

    if (path === '/api/reveal' && req.method === 'POST') {
      const body = await readBody(req)
      const target = String(body.path || '')
      if (!target || !existsSync(target)) return json(res, 400, { ok: false, error: '文件不存在：' + target })
      const { spawn } = await import('node:child_process')
      spawn('explorer.exe', ['/select,' + target], { detached: true, stdio: 'ignore' }).unref()
      return json(res, 200, { ok: true })
    }

    if (path === '/api/open' && req.method === 'POST') {
      const body = await readBody(req)
      const target = String(body.path || '')
      if (!target || !existsSync(target)) return json(res, 400, { ok: false, error: '文件不存在：' + target })
      const { spawn } = await import('node:child_process')
      spawn('cmd.exe', ['/c', 'start "" "' + target + '"'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true, windowsHide: true }).unref()
      return json(res, 200, { ok: true })
    }

    if (req.method === 'GET' && serveStatic(res, path)) return

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('404')
  } catch (error) {
    log('error', String((error && error.stack) || error))
    if (!res.headersSent) json(res, 500, { ok: false, error: String((error && error.message) || error) })
    else res.end()
  }
})

let listenTries = 0
server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    if (listenTries < 12) {
      listenTries += 1
      setTimeout(() => { server.listen(settings.port, '127.0.0.1') }, 500)
      return
    }
    console.log('[course-assistant] 端口 ' + settings.port + ' 已被占用：可能已经在运行，直接打开页面即可。')
    process.exit(0)
  }
  console.error('[course-assistant] 服务启动失败：', error)
  process.exit(1)
})

server.listen(settings.port, '127.0.0.1', () => {
  log('info', '服务已启动：http://127.0.0.1:' + settings.port + '（模型 ' + (settings.llm.model || '未配置') + '）')
  console.log('[course-assistant] 已启动 http://127.0.0.1:' + settings.port)
  console.log('[course-assistant] 输出目录 ' + settings.outputDir)
  engine.start()
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try { engine.dispose() } catch { /* 忽略 */ }
    log('info', '收到 ' + signal + '，退出')
    process.exit(0)
  })
}
