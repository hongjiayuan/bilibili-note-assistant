/**
 * dsh-video-coursemap — 视频课程知识地图 Agent
 *
 * 定时观察 Windows 前台浏览器窗口，识别当前视频课程，按标题/关键词做
 * 学科分类，生成 Markdown + Mermaid 知识地图 / 学习手册。
 *
 * 行为：
 *  - 前台窗口是浏览器/视频客户端时，取其标题并剥离平台后缀；
 *  - 标题已处理过 → 静默；
 *  - 新标题（连续 stablePolls 次稳定）→ LLM 判定是否课程 + 学科分类；
 *  - 旧学科 → 追加到已有「学习手册.md」；新学科 → 新建学习手册；
 *  - 按标题反查 B 站视频，抓取简介/字幕/弹幕/评论，用于知识总结（失败静默降级）；
 *  - 非课程 → 静默忽略（记录到 seen，不再重复询问）。
 *
 * 纯插件、零运行时依赖、零 DSH 核心修改。
 */

import { execFile, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, appendFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execFileP = promisify(execFile)

export const name = 'dsh-video-coursemap'
export const inject = ['llm', 'tools']

export const DEFAULTS = {
  enabled: true,
  pollIntervalMs: 15000, // 轮询间隔（毫秒）
  stablePolls: 2,        // 连续 N 次观察到同一新标题才处理（防标签切换抖动）
  outputDir: null,       // null → <用户目录>/课程知识地图
  provider: null,        // null → 使用默认模型
  model: null,
  maxTokens: 4096,
  titleMinLen: 4,
  fetchContent: true,    // 抓取 B 站简介/字幕/弹幕/评论用于总结（失败自动降级）
}

// 浏览器 / 视频客户端进程名（isBrowserProc 会统一转小写再去 .exe；中文名原样保留）
const BROWSER_PROCESSES = new Set([
  // 浏览器
  'chrome', 'msedge', 'edge', 'firefox', 'iexplore', 'opera', 'brave', 'chromium',
  'vivaldi', 'yandex', 'librewolf', 'waterfox',
  '360chrome', '360se', '360browser', 'qqbrowser', 'sogouexplorer', 'maxthon', 'ucbrowser', 'quark', '夸克',
  // 视频客户端（中文 + 英文进程名都覆盖）
  'bilibili', '哔哩哔哩',
  'douyin', '抖音', 'aweme',
  'kuaishou', '快手',
  'xigua', '西瓜视频',
  'youku', '优酷', 'iqiyi', '爱奇艺', 'pps',
  'qqlive', 'tencentvideo', '腾讯视频',
  'mgtv', '芒果tv', '芒果TV',
  'migu', '咪咕视频',
  'weishi', '微视',
  'sohuvideo', '搜狐视频', 'letv', '乐视',
  // 本地播放器
  'potplayer', 'vlc', 'mpv', 'kmplayer', 'mpc-hc', 'mpc-be',
])

// 标题末尾要剥离的平台/浏览器后缀（循环剥离，处理 "标题 - YouTube - Google Chrome"）
const TITLE_SUFFIXES = [
  ' - Google Chrome', ' - Microsoft Edge', ' - Mozilla Firefox',
  ' - Chromium', ' - Opera', ' - Brave', ' - Internet Explorer',
  ' - 谷歌浏览器', ' - 微软 Edge', ' - 火狐浏览器', ' - 360极速浏览器',
  '_哔哩哔哩_bilibili', '_哔哩哔哩', ' - 哔哩哔哩', ' - bilibili', '-bilibili', ' - Bilibili',
  ' - YouTube', ' - 优酷', ' - 爱奇艺', ' - 腾讯视频', ' - 芒果TV', ' - 抖音', ' - 快手', ' - 夸克', ' - Quark',
]

// 前台窗口标题读取脚本：结果写入文件，避免 stdout 编码问题（中文 GBK/UTF-8 差异）。
const POLL_PS1 = `param([string]$OutFile)
Add-Type -ErrorAction SilentlyContinue @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FGWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@
$h = [FGWin]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[void][FGWin]::GetWindowText($h, $sb, 512)
$procId = 0
[void][FGWin]::GetWindowThreadProcessId($h, [ref]$procId)
$pname = (Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName
$text = "TITLE=" + $sb.ToString() + "\`nPROC=" + $pname
[System.IO.File]::WriteAllText($OutFile, $text, (New-Object System.Text.UTF8Encoding($false)))
`

function resolveConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('dsh-video-coursemap: 配置必须是对象')
  }
  const config = { ...DEFAULTS }
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (!(key in DEFAULTS)) throw new Error(`dsh-video-coursemap: 未知配置项 "${key}"`)
    config[key] = value
  }
  for (const key of ['pollIntervalMs', 'stablePolls', 'maxTokens', 'titleMinLen']) {
    const v = config[key]
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw new Error(`dsh-video-coursemap: ${key} 必须是正数`)
    }
  }
  if (typeof config.enabled !== 'boolean') throw new Error('dsh-video-coursemap: enabled 必须是布尔值')
  if (typeof config.fetchContent !== 'boolean') throw new Error('dsh-video-coursemap: fetchContent 必须是布尔值')
  for (const key of ['provider', 'model']) {
    if (config[key] !== null && (typeof config[key] !== 'string' || config[key].trim() === '')) {
      throw new Error(`dsh-video-coursemap: ${key} 必须是 null 或非空字符串`)
    }
  }
  config.outputDir = config.outputDir ?? join(homedir(), '课程知识地图')
  return config
}

function ensureDir(p) { if (!existsSync(p)) mkdirSync(p, { recursive: true }) }

function atomicWrite(file, content) {
  ensureDir(dirname(file))
  const tmp = `${file}.tmp.${process.pid}`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, file)
}

function loadState(p) {
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'))
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {}
  } catch { return {} }
}

function saveState(p, s) { atomicWrite(p, JSON.stringify(s, null, 2) + '\n') }

function cleanTitle(raw) {
  let t = String(raw || '').trim()
  let changed = true
  while (changed) {
    changed = false
    for (const suf of TITLE_SUFFIXES) {
      if (t.endsWith(suf)) { t = t.slice(0, -suf.length).trim(); changed = true }
    }
  }
  return t
}

function sanitizeSubject(s) {
  return String(s || '').trim().replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').slice(0, 60) || '未分类'
}

function mermaidSafe(s) {
  return String(s || '').replace(/[()[\]{}|<>'"`\\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
}

function parseJson(text) {
  if (!text) return null
  let t = String(text).trim()
  // 1) 直接解析
  try { return JSON.parse(t) } catch { /* 继续 */ }
  // 2) 剥离 markdown 代码块围栏
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) {
    try { return JSON.parse(fence[1].trim()) } catch { /* 继续 */ }
  }
  // 3) 提取最外层 {} 对象
  const m = t.match(/\{[\s\S]*\}/)
  if (!m) return null
  const candidate = m[0]
  try { return JSON.parse(candidate) } catch { /* 继续 */ }
  // 4) 修复常见 LLM JSON 瑕疵：尾逗号、未加引号的键、单引号字符串值
  try {
    const fixed = candidate
      .replace(/,\s*([}\]])/g, '$1')                                    // 去尾逗号
      .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*:)/g, '$1"$2"$3')  // 键加引号
      .replace(/:\s*'([^']*)'/g, ':"$1"')                               // 单引号值 → 双引号
    return JSON.parse(fixed)
  } catch { return null }
}

function resolveModel(ctx, config) {
  if (config.provider && config.model) return { provider: config.provider, model: config.model }
  try {
    const sel = ctx.get?.('agentDefaultModel')?.currentSelection?.()
    if (sel && typeof sel.provider === 'string' && typeof sel.model === 'string') {
      return { provider: sel.provider, model: sel.model }
    }
  } catch { /* 忽略 */ }
  try {
    const providers = ctx.llm?.listProviders?.() ?? []
    for (const p of providers) {
      const mid = p.models?.[0]?.id ?? p.defaultModel ?? p.model
      if (p.id && mid) return { provider: p.id, model: mid }
    }
  } catch { /* 忽略 */ }
  return { provider: 'deepseek-official', model: 'deepseek-v4-pro' }
}

async function callLlm(ctx, config, { system, messages, maxTokens }) {
  const model = resolveModel(ctx, config)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(new Error('dsh-video-coursemap: LLM 调用超时')), 420000)
  try {
    const stream = ctx.llm.stream({
      provider: model.provider,
      model: model.model,
      system,
      messages,
      maxTokens: maxTokens ?? config.maxTokens,
      signal: ac.signal,
    })
    let text = ''
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    }
    return text
  } finally {
    clearTimeout(timer)
  }
}

const userMsg = (text) => ({ role: 'user', id: randomUUID(), content: [{ type: 'text', text }] })

// ---- B 站内容抓取（标题 → 搜索反查 → 视频信息/弹幕/评论） ----
const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let cachedBuvid3 = null
async function getBuvid3() {
  if (cachedBuvid3 !== null) return cachedBuvid3
  try {
    const r = await fetch('https://api.bilibili.com/x/frontend/finger/spi', { headers: { 'User-Agent': BILI_UA } })
    const j = await r.json()
    cachedBuvid3 = j?.data?.b_3 || ''
  } catch { cachedBuvid3 = '' }
  return cachedBuvid3
}

async function biliFetch(url, { json = true, timeoutMs = 10000, retries = 2 } = {}) {
  const buvid3 = await getBuvid3()
  let lastErr = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(new Error('timeout')), timeoutMs)
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': BILI_UA,
          'Referer': 'https://www.bilibili.com/',
          'Accept': 'application/json, text/plain, */*',
          ...(buvid3 ? { Cookie: 'buvid3=' + buvid3 } : {}),
        },
        signal: ac.signal,
      })
      if (res.status === 412) throw new Error('HTTP 412')
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const text = await res.text()
      return json ? JSON.parse(text) : text
    } catch (e) {
      lastErr = e
      if (attempt < retries) await sleep(1500 * (attempt + 1))
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastErr
}

function stripHtml(s) { return String(s || '').replace(/<[^>]+>/g, '').trim() }

function decodeXml(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
}

function normTitle(s) { return String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '') }

function titleSimilar(a, b) {
  const na = normTitle(a); const nb = normTitle(b)
  if (!na || !nb) return 0
  if (na.includes(nb) || nb.includes(na)) return 1
  const bigrams = (s) => { const m = new Set(); for (let i = 0; i < s.length - 1; i++) m.add(s.slice(i, i + 2)); return m }
  const A = bigrams(na); const B = bigrams(nb)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const x of A) if (B.has(x)) inter++
  return (2 * inter) / (A.size + B.size)
}

/** 把标题拆成几个更容易被 B 站搜索命中的查询（原样、去竖线、去掉括号补充、截断）。 */
function searchQueries(title) {
  const raw = String(title || '').trim()
  const variants = []
  const push = (q) => {
    const t = String(q || '').replace(/\s+/g, ' ').trim()
    if (t.length >= 2 && !variants.includes(t)) variants.push(t)
  }
  push(raw)
  push(raw.replace(/[|｜丨·•]+/g, ' '))
  push(raw.split(/[|｜丨]/)[0])
  push(raw.replace(/[|｜丨]/g, ' ').replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' '))
  push(raw.replace(/[|｜丨]/g, ' ').slice(0, 20))
  push(raw.replace(/[|｜丨]/g, ' ').replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ').slice(0, 14))
  return variants.slice(0, 5)
}

async function searchBili(title) {
  let best = null
  let bestScore = 0
  for (const query of searchQueries(title)) {
    let data = null
    try { data = await biliFetch('https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' + encodeURIComponent(query)) } catch { continue }
    if (data?.code !== 0) continue
    const results = (data?.data?.result ?? []).filter((r) => r?.bvid)
    for (const item of results.slice(0, 20)) {
      const clean = stripHtml(item.title)
      const score = titleSimilar(title, clean)
      if (score > bestScore) { bestScore = score; best = { item, clean } }
    }
    if (bestScore >= 0.9) break
    await sleep(350)
  }
  if (!best || bestScore < 0.5) return null
  const top = best.item
  return {
    bvid: top.bvid,
    aid: top.aid,
    title: best.clean,
    desc: stripHtml(top.description || ''),
    tags: String(top.tag || '').split(',').map((s) => s.trim()).filter(Boolean),
  }
}

async function viewBili(bvid) {
  const data = await biliFetch('https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bvid))
  if (data?.code !== 0) throw new Error('bili view code ' + data?.code)
  const d = data?.data ?? {}
  return {
    aid: d.aid,
    cid: d.cid ?? d.pages?.[0]?.cid,
    desc: d.desc || '',
    owner: d.owner?.name || '',
    stat: d.stat || {},
    subtitle: d.subtitle?.list ?? [],
  }
}

async function fetchDanmaku(cid) {
  if (!cid) return []
  const xml = await biliFetch('https://comment.bilibili.com/' + cid + '.xml', { json: false })
  const items = []
  const re = /<d[^>]*>([\s\S]*?)<\/d>/g
  let m
  while ((m = re.exec(xml)) !== null) {
    const t = decodeXml(m[1]).trim()
    if (!t) continue
    if (t.startsWith('[') && t.endsWith(']')) continue // 高级弹幕 JSON
    items.push(t)
  }
  const seen = new Set()
  return items.filter((t) => { if (seen.has(t)) return false; seen.add(t); return true }).slice(0, 150)
}

async function fetchComments(aid) {
  if (!aid) return []
  const data = await biliFetch('https://api.bilibili.com/x/v2/reply?type=1&oid=' + aid + '&sort=2&ps=20&pn=1')
  if (data?.code !== 0) throw new Error('bili reply code ' + data?.code)
  return (data?.data?.replies ?? []).map((r) => String(r?.content?.message || '').trim()).filter(Boolean).slice(0, 20)
}

async function fetchSubtitle(view) {
  const list = view?.subtitle ?? []
  if (!list.length) return ''
  let u = list[0]?.subtitle_url
  if (!u) return ''
  if (u.startsWith('//')) u = 'https:' + u
  const data = await biliFetch(u, { json: true })
  return (data?.body ?? []).map((b) => String(b?.content || '').trim()).filter(Boolean).join(' ')
}

// 综合抓取：返回 null 表示未能识别（静默降级为仅标题总结）
/** 取视频音频流地址（DASH 里码率最低的那条，够语音转写用）。 */
async function fetchAudioSource(bvid, cid) {
  if (!bvid || !cid) return ''
  const data = await biliFetch('https://api.bilibili.com/x/player/playurl?bvid=' + encodeURIComponent(bvid) + '&cid=' + encodeURIComponent(cid) + '&fnval=16&fourk=1')
  if (data?.code !== 0) throw new Error('bili playurl code ' + data?.code)
  const audios = (data?.data?.dash?.audio ?? []).filter((a) => a?.baseUrl)
  if (!audios.length) return ''
  audios.sort((a, b) => (a.bandwidth || 0) - (b.bandwidth || 0))
  return audios[0].baseUrl
}

/** 下载视频音频到本地文件（供语音转写）。 */
async function downloadBiliAudio(bvid, cid, outFile) {
  const url = await fetchAudioSource(bvid, cid)
  if (!url) return ''
  const buvid3 = await getBuvid3()
  const res = await fetch(url, {
    headers: {
      'User-Agent': BILI_UA,
      'Referer': 'https://www.bilibili.com/',
      ...(buvid3 ? { Cookie: 'buvid3=' + buvid3 } : {}),
    },
  })
  if (!res.ok) throw new Error('audio HTTP ' + res.status)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 1000) throw new Error('audio too small')
  writeFileSync(outFile, buf)
  return outFile
}

/** 取视频画面流地址（优先 H.264，不高于 maxHeight，清晰度优先、码率低优先）。 */
async function fetchVideoSource(bvid, cid, maxHeight = 720) {
  if (!bvid || !cid) return ''
  const data = await biliFetch('https://api.bilibili.com/x/player/playurl?bvid=' + encodeURIComponent(bvid) + '&cid=' + encodeURIComponent(cid) + '&fnval=16&fourk=1')
  if (data?.code !== 0) throw new Error('bili playurl code ' + data?.code)
  let videos = (data?.data?.dash?.video ?? []).filter((v) => v?.baseUrl)
  if (!videos.length) return ''
  const avc = videos.filter((v) => v.codecid === 7)
  if (avc.length) videos = avc
  const under = videos.filter((v) => (v.height || 0) <= maxHeight)
  const pool = under.length ? under : videos
  pool.sort((a, b) => (b.height || 0) - (a.height || 0) || (a.bandwidth || 0) - (b.bandwidth || 0))
  return pool[0].baseUrl
}

/** 下载视频画面到本地文件（供抽帧）。 */
async function downloadBiliVideo(bvid, cid, outFile, maxHeight) {
  const url = await fetchVideoSource(bvid, cid, maxHeight)
  if (!url) return ''
  const buvid3 = await getBuvid3()
  const res = await fetch(url, {
    headers: { 'User-Agent': BILI_UA, 'Referer': 'https://www.bilibili.com/', ...(buvid3 ? { Cookie: 'buvid3=' + buvid3 } : {}) },
  })
  if (!res.ok) throw new Error('video HTTP ' + res.status)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 1000) throw new Error('video too small')
  writeFileSync(outFile, buf)
  return outFile
}

async function fetchBiliContent(title) {
  const s = await searchBili(title)
  if (!s) return null
  let view = null
  try { view = await viewBili(s.bvid) } catch { /* 忽略 */ }
  const cid = view?.cid
  const aid = view?.aid || s.aid
  const [danmaku, comments] = await Promise.allSettled([
    cid ? fetchDanmaku(cid) : Promise.resolve([]),
    aid ? fetchComments(aid) : Promise.resolve([]),
  ])
  let transcript = ''
  try { transcript = await fetchSubtitle(view) } catch { /* 忽略 */ }
  return {
    bvid: s.bvid,
    aid,
    cid,
    desc: String(view?.desc || s.desc || '').trim(),
    tags: s.tags || [],
    owner: view?.owner || '',
    stat: view?.stat || {},
    transcript,
    danmaku: danmaku.status === 'fulfilled' ? danmaku.value : [],
    comments: comments.status === 'fulfilled' ? comments.value : [],
  }
}

// ---- 链接解析与合集 / 分P 解析（按链接生成，比按标题搜索更准） ----

/** 解析 B 站链接、短链、BV/av 号 → { bvid, aid, page, mid, seasonId }。 */
async function parseBiliLink(input) {
  const raw = String(input || '').trim()
  if (!raw) throw new Error('链接不能为空')
  let url = (raw.match(/https?:\/\/[^\s"'<>]+/i) || [])[0] || ''
  if (url && /(?:b23\.tv|bili2233\.cn)/i.test(url)) {
    try {
      const r = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': BILI_UA } })
      if (r.url) url = r.url
      try { await r.body?.cancel() } catch { /* 忽略 */ }
    } catch { /* 短链解析失败就按原文本继续 */ }
  }
  const hay = url || raw
  let bvid = (hay.match(/BV[0-9A-Za-z]{10}/) || [])[0] || ''
  let aid = 0
  const av = hay.match(/\/av(\d+)/i) || raw.match(/^av(\d+)$/i)
  if (av) aid = Number(av[1])
  let page = 1
  let mid = 0
  let seasonId = 0
  const sm = hay.match(/space\.bilibili\.com\/(\d+)\/(?:lists|channel\/series|seriesdetail)\/(\d+)/i)
  if (sm) { mid = Number(sm[1]); seasonId = Number(sm[2]) }
  if (url) {
    try {
      const u = new URL(url)
      const p = Number(u.searchParams.get('p') || 0)
      if (p > 0) page = p
      const sid = Number(u.searchParams.get('sid') || u.searchParams.get('season_id') || 0)
      if (!seasonId && sid > 0) seasonId = sid
      if (!mid) mid = Number(u.searchParams.get('mid') || 0)
    } catch { /* 忽略 */ }
  }
  if (!bvid && !aid && !seasonId) throw new Error('没有识别出 B 站视频链接 / BV 号 / 合集链接')
  return { bvid, aid, page, mid, seasonId }
}

async function viewBiliRaw({ bvid, aid }) {
  const q = bvid ? 'bvid=' + encodeURIComponent(bvid) : 'aid=' + encodeURIComponent(aid)
  const data = await biliFetch('https://api.bilibili.com/x/web-interface/view?' + q)
  if (data?.code !== 0) throw new Error('B 站视频信息获取失败（链接可能失效 / 已下架）：' + (data?.message || data?.code))
  return data.data || {}
}

async function fetchSeasonArchives(mid, seasonId) {
  if (!mid || !seasonId) return []
  const data = await biliFetch('https://api.bilibili.com/x/polymer/web-space/seasons_archives_list?mid=' + encodeURIComponent(mid) + '&season_id=' + encodeURIComponent(seasonId) + '&page_num=1&page_size=100')
  if (data?.code !== 0) return []
  return (data?.data?.archives || []).map((a) => ({ aid: a.aid, bvid: a.bvid, cid: a.cid, title: String(a.title || '').trim() }))
}

/** 解析目标：非合集用链接对应的这一期；合集按「第几P」或标题在分P / 合集里匹配。 */
async function resolveBiliTarget({ link, isCollection = false, partTitle = '' }) {
  const parsed = await parseBiliLink(link)
  const wanted = String(partTitle || '').trim()
  let view = null
  if (parsed.bvid || parsed.aid) view = await viewBiliRaw({ bvid: parsed.bvid, aid: parsed.aid })
  const candidates = []
  if (view) {
    const pages = Array.isArray(view.pages) ? view.pages : []
    const mainTitle = String(view.title || '').trim()
    if (pages.length > 1) {
      for (const pg of pages) candidates.push({ kind: 'page', bvid: view.bvid, aid: view.aid, cid: pg.cid, page: Number(pg.page) || 1, partTitle: String(pg.part || '').trim(), title: mainTitle, pageCount: pages.length })
    }
    const episodes = view.ugc_season?.sections?.flatMap((s) => s.episodes || []) || []
    for (const ep of episodes) {
      const bv = ep.bvid || ''
      if (!bv) continue
      candidates.push({ kind: 'season', bvid: bv, aid: ep.aid, cid: ep.cid || ep.pages?.[0]?.cid || 0, page: 1, partTitle: '', title: String(ep.title || ep.arc?.title || '').trim(), pageCount: 1 })
    }
  }
  if (parsed.seasonId) {
    const list = await fetchSeasonArchives(parsed.mid, parsed.seasonId)
    for (const a of list) if (a.bvid) candidates.push({ kind: 'season', bvid: a.bvid, aid: a.aid, cid: a.cid, page: 1, partTitle: '', title: a.title, pageCount: 1 })
  }
  const seen = new Set()
  const unique = candidates.filter((c) => { const k = c.bvid + '#' + c.cid; if (seen.has(k)) return false; seen.add(k); return true })
  if (!isCollection) {
    if (!view) throw new Error('这是合集链接：请勾选「这是合集」并填上要生成的那一集标题（或第几P）')
    const pages = Array.isArray(view.pages) ? view.pages : []
    const pageNo = Math.min(Math.max(1, parsed.page || 1), Math.max(1, pages.length))
    const pg = pages[pageNo - 1]
    const mainTitle = String(view.title || '').trim()
    const part = pages.length > 1 ? String(pg?.part || '').trim() : ''
    return { bvid: view.bvid, aid: view.aid, cid: pg?.cid || view.cid, title: mainTitle, partTitle: part, page: pageNo, pageCount: pages.length, seasonTitle: String(view.ugc_season?.title || '') }
  }
  if (!unique.length) throw new Error('这条视频既没有分P、也不在任何合集里；请取消勾选「这是合集」直接生成')
  if (!wanted) throw new Error('已勾选「这是合集」：请填上分P / 这一集的标题（也可以填「第3P」）')
  let pick = null
  const idxMatch = wanted.match(/^(?:第\s*)?(\d+)\s*(?:[pP]|集|话|期)?$/) || wanted.match(/^[pP](\d+)$/)
  if (idxMatch) { const idx = Number(idxMatch[1]); if (idx >= 1 && idx <= unique.length) pick = unique[idx - 1] }
  if (!pick) {
    let bestScore = 0
    for (const c of unique) {
      const texts = c.kind === 'page' ? [c.partTitle, c.title + ' ' + c.partTitle] : [c.title]
      let score = 0
      for (const t of texts) if (t) score = Math.max(score, titleSimilar(wanted, t))
      if (score > bestScore) { bestScore = score; pick = c }
    }
    if (bestScore < 0.45) pick = null
  }
  if (!pick) {
    const names = unique.slice(0, 40).map((c, i) => (i + 1) + '. ' + (c.kind === 'page' ? ('P' + c.page + ' ' + (c.partTitle || c.title)) : c.title))
    const error = new Error('合集里没找到「' + wanted + '」。合集里有：\n' + names.join('\n'))
    error.candidates = unique.map((c) => ({ kind: c.kind, page: c.page, bvid: c.bvid, cid: c.cid, title: c.title, partTitle: c.partTitle }))
    throw error
  }
  return { bvid: pick.bvid, aid: pick.aid, cid: pick.cid, title: pick.title, partTitle: pick.kind === 'page' ? pick.partTitle : '', page: pick.page || 1, pageCount: pick.pageCount || 1, seasonTitle: String(view?.ugc_season?.title || '') }
}

async function fetchSubtitleByCid(bvid, cid) {
  try {
    const data = await biliFetch('https://api.bilibili.com/x/player/v2?bvid=' + encodeURIComponent(bvid) + '&cid=' + encodeURIComponent(cid))
    const list = data?.data?.subtitle?.subtitles || []
    if (!list.length) return ''
    const first = list.find((s) => /zh/i.test(String(s.lan || ''))) || list[0]
    let u = first.subtitle_url || ''
    if (!u) return ''
    if (u.startsWith('//')) u = 'https:' + u
    const sub = await biliFetch(u, { json: true })
    return (sub?.body || []).map((b) => String(b?.content || '').trim()).filter(Boolean).join(' ')
  } catch { return '' }
}

/** 按 BVID/CID 直接抓视频信息（不经过标题搜索）。 */
async function fetchBiliContentByTarget({ bvid, cid }) {
  const view = await viewBiliRaw({ bvid })
  const aid = view.aid
  const useCid = cid || view.cid
  const [danmaku, comments] = await Promise.allSettled([
    useCid ? fetchDanmaku(useCid) : Promise.resolve([]),
    aid ? fetchComments(aid) : Promise.resolve([]),
  ])
  const transcript = useCid ? await fetchSubtitleByCid(view.bvid, useCid) : ''
  return {
    bvid: view.bvid, aid, cid: useCid,
    title: String(view.title || '').trim(),
    desc: String(view.desc || '').trim(),
    tags: [],
    owner: view.owner?.name || '',
    stat: view.stat || {},
    transcript,
    danmaku: danmaku.status === 'fulfilled' ? danmaku.value : [],
    comments: comments.status === 'fulfilled' ? comments.value : [],
  }
}
async function classify(ctx, config, title, existingSubjects) {
  const system = '你是视频内容分类助手。判断一个「浏览器当前标题」是否值得整理成知识地图，并归类到学科。'
  const user = `浏览器当前标题：${JSON.stringify(title)}
已有学科列表：${JSON.stringify(existingSubjects)}

只返回一个合法 JSON 对象（不要任何多余文字、不要 markdown 代码块、不要尾逗号），格式：
{"isCourse":true,"subject":"学科名","title":"清洗后的视频标题","keywords":["关键词1","关键词2"]}

规则：
- isCourse 填 true 的「有知识含量」内容：课程、教程、教学、科普、纪录片、开箱测评、知识分享、技能讲解、历史/文化/科技解读等。
- isCourse 填 false 的「无知识含量」内容：纯音乐、纯搞笑段子、无解说游戏实况、直播聊天、新闻播报、普通网页、搜索页、社交页、邮箱、工作软件等。
- 若该视频属于已有学科之一，subject 必须与列表里某个已有名字完全一致；否则给一个简洁的新学科名（中文，≤8 字，如 机器学习/前端开发/英语/历史/数学/算法/美食测评）。
- title 为去掉浏览器与平台后缀后的纯视频标题。
- keywords 为 3~6 个核心知识点关键词。`
  let text = await callLlm(ctx, config, { system, messages: [userMsg(user)], maxTokens: 700 })
  let cls = parseJson(text)
  if (!cls) {
    // 解析失败重试一次：强调只输出合法 JSON
    const retry = user + '\n\n（注意：上一次你的回复无法被解析。请严格只输出一个合法 JSON 对象本身，前后不要任何解释文字、不要 markdown 代码块、不要尾逗号。）'
    text = await callLlm(ctx, config, { system, messages: [userMsg(retry)], maxTokens: 700 })
    cls = parseJson(text)
  }
  return cls
}

async function generate(ctx, config, { title, subject, keywords, content }) {
  const system = '你是学习笔记整理专家，为视频课程生成「知识地图」（Markdown + Mermaid 思维导图）。'
  const safeTitle = mermaidSafe(title)
  let srcBlock = ''
  if (content) {
    const parts = []
    if (content.desc) parts.push('【视频简介】\n' + content.desc.slice(0, 800))
    if (content.tags?.length) parts.push('【视频标签】\n' + content.tags.join('、'))
    if (content.transcript) parts.push('【字幕/讲解文本（节选）】\n' + content.transcript.slice(0, 1500))
    if (content.danmaku?.length) parts.push('【弹幕（节选 ' + content.danmaku.length + ' 条）】\n' + content.danmaku.slice(0, 120).join('\n'))
    if (content.comments?.length) parts.push('【评论区热评（节选 ' + content.comments.length + ' 条）】\n' + content.comments.slice(0, 20).join('\n'))
    if (parts.length) srcBlock = '\n\n已抓取到以下视频真实内容/弹幕/评论，请基于它们总结（不要凭空编造）：\n\n' + parts.join('\n\n')
  }
  const user = `视频标题：${title}
学科：${subject}
关键词：${keywords.join('、')}${srcBlock}

只返回 Markdown（不要任何解释、不要首尾多余说明），结构如下：

## ${title}

> 一句话简介（概括本视频核心内容）

### 核心知识点
- **主题一**
  - 要点
  - 要点

### 弹幕与评论讨论焦点
- 观众关注/讨论的重点（1~3 条）

### 思维导图
\`\`\`mermaid
mindmap
  root((${safeTitle}))
    ...
\`\`\`

要求：${content ? '优先基于抓取到的简介/字幕/弹幕/评论提炼真实知识点，不要编造。' : '基于标题与关键词合理推断、通用化。'}全部用中文；知识点 8~20 条、分 2~3 层；mermaid 用 mindmap 语法、2~3 层、节点文字避免括号等特殊字符。`
  return await callLlm(ctx, config, { system, messages: [userMsg(user)], maxTokens: config.maxTokens })
}

// 插件自身目录（file: 安装后整个目录被复制，scripts/md2docx.py 就在其中）
const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
const MD2DOCX_PATH = join(PLUGIN_DIR, 'scripts', 'md2docx.py')

/** 找一个可用的 Python（优先 DSH 捆绑运行时，其次 PATH）。 */
function findPython() {
  const cands = []
  const runtimesDir = join(homedir(), '.dsh', 'dsh-runtimes')
  try {
    for (const rt of readdirSync(runtimesDir)) {
      cands.push(join(runtimesDir, rt, 'dependencies', 'python', 'python.exe'))
    }
  } catch { /* 忽略 */ }
  cands.push('python', 'python3')
  for (const c of cands) {
    try {
      const r = spawnSync(c, ['--version'], { timeout: 8000, windowsHide: true })
      if (r.status === 0) return c
    } catch { /* 忽略 */ }
  }
  return 'python'
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  ensureDir(config.outputDir)
  const stateDir = join(config.outputDir, '.state')
  ensureDir(stateDir)
  const statePath = join(stateDir, 'state.json')
  const ps1Path = join(stateDir, 'poll.ps1')
  const pollOutPath = join(stateDir, 'poll-out.txt')
  const manualsDir = join(stateDir, 'manuals')
  ensureDir(manualsDir)
  const pythonPath = findPython()
  writeFileSync(ps1Path, POLL_PS1, 'utf8')

  const state = loadState(statePath)
  if (!state.subjects || typeof state.subjects !== 'object') state.subjects = {}
  if (!state.seen || typeof state.seen !== 'object') state.seen = {}
  if (typeof state.lastTitle !== 'string') state.lastTitle = ''
  if (typeof state.lastRunAt !== 'number') state.lastRunAt = 0

  // 调试日志：写到 .state/poll.log，便于排查「为何没生成」
  const logPath = join(stateDir, 'poll.log')
  function logLine(msg) {
    try { appendFileSync(logPath, `[${new Date().toISOString()}] ${msg}\n`, 'utf8') } catch { /* 忽略 */ }
  }
  let lastLogKey = ''
  function logObservation(proc, title) {
    const key = `${proc}|${title}`
    if (key === lastLogKey) return
    lastLogKey = key
    logLine(`fg proc=${proc} title=${JSON.stringify(title)}`)
  }

  let pending = null   // { title, count } — 稳定性去抖
  let running = false  // 处理中互斥

  async function pollForeground() {
    try {
      await execFileP('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', ps1Path, '-OutFile', pollOutPath,
      ], { timeout: 8000, windowsHide: true })
      const txt = readFileSync(pollOutPath, 'utf8').replace(/^\uFEFF/, '')
      const title = (txt.match(/^TITLE=(.*)$/m)?.[1] ?? '').trim()
      const proc = (txt.match(/^PROC=(.*)$/m)?.[1] ?? '').trim()
      return { title, proc }
    } catch { return null }
  }

  function isBrowserProc(proc) {
    return BROWSER_PROCESSES.has(String(proc || '').toLowerCase().replace(/\.exe$/i, ''))
  }

  const subjectDir = (subject) => join(config.outputDir, subject)
  const manualMdPath = (subject) => join(manualsDir, `${subject}.md`)             // 内部 Markdown 源
  const manualDocxPath = (subject) => join(subjectDir(subject), '学习手册.docx')   // 对外 Word 文档
  const indexMdPath = () => join(manualsDir, 'index.md')

  function createSubjectManual(subject) {
    const header = `# ${subject} 学习手册\n\n<!-- OVERVIEW_START -->\n## 学科总览\n\`\`\`mermaid\nmindmap\n  root((${mermaidSafe(subject)}))\n\`\`\`\n<!-- OVERVIEW_END -->\n`
    atomicWrite(manualMdPath(subject), header)
  }

  function buildOverviewBlock(subject) {
    const videos = state.subjects[subject]?.videos ?? []
    const lines = ['```mermaid', 'mindmap', `  root((${mermaidSafe(subject)}))`]
    for (const v of videos) lines.push(`    ${mermaidSafe(v)}`)
    lines.push('```')
    return `<!-- OVERVIEW_START -->\n## 学科总览\n${lines.join('\n')}\n<!-- OVERVIEW_END -->`
  }

  function regenerateOverview(subject) {
    const p = manualMdPath(subject)
    let text = readFileSync(p, 'utf8')
    const start = text.indexOf('<!-- OVERVIEW_START -->')
    const end = text.indexOf('<!-- OVERVIEW_END -->')
    if (start === -1 || end === -1) return
    text = text.slice(0, start) + buildOverviewBlock(subject) + text.slice(end + '<!-- OVERVIEW_END -->'.length)
    atomicWrite(p, text)
  }

  function appendVideo(subject, title, md) {
    const p = manualMdPath(subject)
    const text = readFileSync(p, 'utf8').replace(/\s+$/, '') + `\n\n---\n\n${md}\n`
    atomicWrite(p, text)
  }

  // 用捆绑 Python + python-docx 把 Markdown 转成 Word（.docx）
  function convertToDocx(mdPath, docxPath) {
    ensureDir(dirname(docxPath))
    const r = spawnSync(pythonPath, [MD2DOCX_PATH, mdPath, docxPath], { timeout: 60000, windowsHide: true, encoding: 'utf8' })
    if (r.status !== 0) {
      throw new Error(`md2docx 转换失败（${pythonPath}）：${String(r.stderr || r.stdout || '').trim().slice(0, 500)}`)
    }
  }

  function convertSubject(subject) {
    convertToDocx(manualMdPath(subject), manualDocxPath(subject))
  }

  function regenerateIndex() {
    const subjects = Object.keys(state.subjects)
    const lines = ['# 视频课程知识地图', '', `> 自动生成 · 最后更新 ${new Date().toLocaleString('zh-CN', { hour12: false })}`, '', '## 学科总览', '```mermaid', 'mindmap', '  root((课程知识地图))']
    for (const s of subjects) lines.push(`    ${mermaidSafe(s)}`)
    lines.push('```', '', '## 学科列表')
    if (subjects.length === 0) lines.push('（暂无，开始观看视频课程后会自动生成）')
    for (const s of subjects) {
      const n = state.subjects[s]?.videos?.length ?? 0
      lines.push(`- ${s} — ${n} 个视频 → 「${s}/学习手册.docx」`)
    }
    lines.push('')
    const mdPath = indexMdPath()
    atomicWrite(mdPath, lines.join('\n'))
    convertToDocx(mdPath, join(config.outputDir, '课程总览.docx'))
  }

  // 启动时：迁移旧版 .md 源（<subject>/学习手册.md → .state/manuals/），并为已有学科重新生成 Word
  function migrateLegacyMd(subject) {
    const newPath = manualMdPath(subject)
    if (existsSync(newPath)) return
    const oldPath = join(subjectDir(subject), '学习手册.md')
    if (existsSync(oldPath)) {
      ensureDir(dirname(newPath))
      renameSync(oldPath, newPath)
    }
  }
  try {
    for (const subject of Object.keys(state.subjects)) {
      migrateLegacyMd(subject)
      convertSubject(subject)
    }
    if (Object.keys(state.subjects).length > 0) regenerateIndex()
  } catch (error) {
    logLine(`startup docx error msg=${error?.message ?? error}`)
    console.error('[dsh-video-coursemap] 启动时生成 Word 失败：', error)
  }

  async function processTitle(title) {
    if (running) return
    running = true
    try {
      const existing = Object.keys(state.subjects)
      const cls = await classify(ctx, config, title, existing)
      logLine(`classify title=${JSON.stringify(title)} result=${JSON.stringify(cls)}`)
      if (!cls || cls.isCourse === false) {
        state.seen[title] = Date.now()
        state.lastTitle = title
        pruneSeen()
        saveState(statePath, state)
        return
      }
      const subject = sanitizeSubject(cls.subject)
      const clean = String(cls.title || title).trim() || title
      const keywords = (Array.isArray(cls.keywords) ? cls.keywords : []).map(String).filter(Boolean)
      // 抓取 B 站真实内容（简介/字幕/弹幕/评论），失败则静默降级为仅标题总结
      let content = null
      if (config.fetchContent) {
        try {
          content = await fetchBiliContent(clean)
          if (content?.tags?.length) {
            for (const t of content.tags) if (t && !keywords.includes(t) && keywords.length < 10) keywords.push(t)
          }
          logLine(`bili content title=${JSON.stringify(clean)} bvid=${content?.bvid ?? 'none'} danmaku=${content?.danmaku?.length ?? 0} comments=${content?.comments?.length ?? 0} transcript=${content?.transcript?.length || 0}`)
        } catch (e) {
          logLine(`bili fetch error title=${JSON.stringify(clean)} msg=${e?.message ?? e}`)
        }
      }
      const md = await generate(ctx, config, { title: clean, subject, keywords, content })
      const isNew = !state.subjects[subject]
      if (isNew) {
        state.subjects[subject] = { createdAt: Date.now(), videos: [] }
        createSubjectManual(subject)
      }
      appendVideo(subject, clean, md)
      if (!state.subjects[subject].videos.includes(clean)) state.subjects[subject].videos.push(clean)
      regenerateOverview(subject)
      convertSubject(subject)
      regenerateIndex()
      state.seen[title] = Date.now()
      state.lastTitle = title
      state.lastRunAt = Date.now()
      pruneSeen()
      saveState(statePath, state)
      console.log(`[dsh-video-coursemap] ${isNew ? '新学科' : '更新学科'}「${subject}」 ← ${clean}`)
    } catch (error) {
      logLine(`error title=${JSON.stringify(title)} msg=${error?.message ?? error}`)
      console.error('[dsh-video-coursemap] 处理失败（不影响后续轮询）：', error)
    } finally {
      running = false
    }
  }

  function pruneSeen() {
    const keys = Object.keys(state.seen)
    if (keys.length <= 500) return
    const sorted = keys.sort((a, b) => (state.seen[a] ?? 0) - (state.seen[b] ?? 0))
    for (const k of sorted.slice(0, keys.length - 500)) delete state.seen[k]
  }

  async function observeOnce() {
    if (!config.enabled) return
    const fg = await pollForeground()
    if (!fg) return
    logObservation(fg.proc, fg.title)
    if (!isBrowserProc(fg.proc)) return
    const title = cleanTitle(fg.title)
    if (title.length < config.titleMinLen) return
    if (/哔哩哔哩|bilibili/i.test(title)) return // 搜索页/分类页/首页（标题仍含平台名，非具体视频）
    if (Object.hasOwn(state.seen, title)) { pending = null; return }
    logLine(`browser proc=${fg.proc} cleaned=${JSON.stringify(title)}`)
    if (!pending || pending.title !== title) pending = { title, count: 1 }
    else pending.count += 1
    if (pending.count >= config.stablePolls) {
      const t = pending.title
      pending = null
      await processTitle(t)
    }
  }

  // 状态查看工具
  ctx.effect(() => ctx.tools.register({
    name: 'course_map_status',
    description: '查看「视频课程知识地图 Agent」的运行状态：是否启用、输出目录、已分类学科与视频数、最近观察到的标题。',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' }, enabled: { type: 'boolean' },
          outputDir: { type: 'string' }, lastTitle: { type: 'string' },
          lastRunAt: { type: 'integer' },
          subjects: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { subject: { type: 'string' }, videos: { type: 'integer' } }, required: ['subject', 'videos'] } },
          message: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_a, v) => [{ type: 'text', text: v.message ?? '' }],
    },
    async execute() {
      const subjects = Object.entries(state.subjects).map(([subject, d]) => ({ subject, videos: d.videos?.length ?? 0 }))
      const message = [
        '视频课程知识地图 Agent 状态：',
        `- 启用：${config.enabled}`,
        `- 输出目录：${config.outputDir}`,
        `- 学科数：${subjects.length}`,
        ...subjects.map((s) => `  · ${s.subject}（${s.videos} 个视频）`),
        `- 最近观察：${state.lastTitle || '（无）'}`,
      ].join('\n')
      return { ok: true, enabled: config.enabled, outputDir: config.outputDir, lastTitle: state.lastTitle, lastRunAt: state.lastRunAt, subjects, message }
    },
  }), 'dsh-video-coursemap: status tool')

  // 手动扫描工具
  ctx.effect(() => ctx.tools.register({
    name: 'course_map_scan',
    description: '立即执行一次前台窗口观察与知识地图生成（绕过轮询间隔，便于测试或手动触发）；可传 title 直接指定要处理的视频标题。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '可选：直接指定要处理的视频标题（跳过前台窗口读取，便于测试/手动输入）' },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
        required: ['ok'],
      },
      render: (_a, v) => [{ type: 'text', text: v.message ?? '' }],
    },
    async execute(args) {
      if (!config.enabled) return { ok: false, message: 'Agent 未启用（config.enabled=false）' }
      let title = null
      if (args && typeof args.title === 'string' && args.title.trim()) {
        title = cleanTitle(args.title)
      } else {
        const fg = await pollForeground()
        if (!fg) return { ok: false, message: '无法读取前台窗口' }
        if (!isBrowserProc(fg.proc)) return { ok: false, message: `前台窗口不是浏览器/视频客户端（进程 ${fg.proc || '未知'}）：${fg.title}` }
        title = cleanTitle(fg.title)
      }
      // 若另有处理在进行，等待其结束（最多 90 秒），避免被静默丢弃
      let waited = 0
      while (running && waited < 90000) { await sleep(1000); waited += 1000 }
      await processTitle(title)
      return { ok: true, message: `已处理「${title}」，已生成 Word 文档。输出目录：${config.outputDir}` }
    },
  }), 'dsh-video-coursemap: scan tool')

  // 轮询定时器
  ctx.effect(() => {
    const id = setInterval(() => { observeOnce().catch((e) => console.error('[dsh-video-coursemap] 观察异常：', e)) }, config.pollIntervalMs)
    return () => clearInterval(id)
  }, 'dsh-video-coursemap: poll timer')

  console.log(`[dsh-video-coursemap] 已启动：每 ${config.pollIntervalMs}ms 轮询前台窗口，输出目录 ${config.outputDir}`)
}

// 独立运行时额外暴露内部函数（供 course-assistant 直接调用，不改动原逻辑）
export { callLlm, classify, generate, fetchBiliContent, fetchBiliContentByTarget, parseBiliLink, resolveBiliTarget, fetchAudioSource, downloadBiliAudio, fetchVideoSource, downloadBiliVideo, parseJson }
