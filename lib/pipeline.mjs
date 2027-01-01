/** 扫描一条视频标题 → 分类 → 抓取 B 站内容 → 生成知识笔记 → 写出 Word。 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { callLlm, classify, fetchBiliContentByTarget, resolveBiliTarget } from './coursemap-core.mjs'
import { transcribeVideo } from './transcript.mjs'
import { processVideoFrames, cleanupVideoCaches } from './frames.mjs'
import { createCtx } from './llm.mjs'
import { MANUAL_DIR } from './paths.mjs'
import { buildHandbook, buildOverview, sanitizeFileName, writeDocument } from '../vendor/course-notes/notes.js'
import { mdToBlocks } from '../vendor/course-notes/markdown.js'
import { parseOverview, parseSections } from '../vendor/course-notes/source.js'

const MANUAL_HEADER = [
  '# {subject} 学习手册',
  '',
  '## 学科总览',
  '',
  '{overview}',
  '',
  '---',
  '',
].join('\n')

let manualsDir = MANUAL_DIR

/** 手册目录可指向 coursemap 的源目录（默认），也可用应用自己的 data/manuals。 */
export function configureManuals(dir) {
  manualsDir = dir || MANUAL_DIR
  try { mkdirSync(manualsDir, { recursive: true }) } catch { /* 忽略 */ }
}

export function currentManualsDir() { return manualsDir }

export function ensureDirs() { mkdirSync(manualsDir, { recursive: true }) }

export function manualFile(subject) {
  return join(manualsDir, sanitizeFileName(subject) + '.md')
}

export function listManuals() {
  ensureDirs()
  const out = []
  for (const name of readdirSync(manualsDir)) {
    if (!name.endsWith('.md')) continue
    const file = join(manualsDir, name)
    let markdown = ''
    try { markdown = readFileSync(file, 'utf8') } catch { continue }
    const subject = name.slice(0, -3)
    out.push({ subject, file, markdown, sections: parseSections(markdown), overview: parseOverview(markdown) })
  }
  return out
}

/** 首次运行：把 coursemap 已经生成的学科手册复制进应用自己的数据目录。 */
export function importManuals(sourceDir) {
  ensureDirs()
  try {
    const existing = readdirSync(manualsDir).filter((name) => name.endsWith('.md'))
    if (existing.length) return 0
    const from = join(sourceDir, '.state', 'manuals')
    if (!existsSync(from)) return 0
    let copied = 0
    for (const name of readdirSync(from)) {
      if (!name.endsWith('.md')) continue
      try {
        writeFileSync(join(manualsDir, name), readFileSync(join(from, name), 'utf8'), 'utf8')
        copied += 1
      } catch { /* 单个文件失败不影响整体 */ }
    }
    return copied
  } catch { return 0 }
}

export function subjectNames() { return listManuals().map((item) => item.subject) }

function readManual(subject) {
  const file = manualFile(subject)
  if (!existsSync(file)) return { file, markdown: '', sections: [], overview: '' }
  const markdown = readFileSync(file, 'utf8')
  return { file, markdown, sections: parseSections(markdown), overview: parseOverview(markdown) }
}

function overviewBody(subject, sections) {
  const lines = ['本学科共 ' + sections.length + ' 个视频：']
  for (const section of sections) lines.push('- ' + section.heading)
  return lines.join('\n')
}

function serializeManual(subject, sections, existingOverview) {
  const overview = String(existingOverview || '').trim() || overviewBody(subject, sections)
  const parts = [{ heading: '学科总览', body: overview }, ...sections]
  let text = '# ' + subject + ' 学习手册\n\n'
  for (const part of parts) {
    text += '## ' + part.heading + '\n\n' + String(part.body || '').trim() + '\n\n---\n\n'
  }
  return text
}

/** 把一节的 Markdown 写进学科手册（同标题覆盖）。 */
export function upsertSection(subject, heading, body) {
  ensureDirs()
  const manual = readManual(subject)
  const sections = manual.sections.filter((item) => item.heading !== heading)
  sections.push({ heading, body: String(body || '').trim() })
  writeFileSync(manual.file, serializeManual(subject, sections, manual.overview), 'utf8')
  return { file: manual.file, sections }
}

/** 正文 Markdown → 文档块：[[IMG-n]] 变图片（带图注），【标记】段落变彩色提示块。 */
function buildNoteBlocks(body, frames) {
  const raw = mdToBlocks(body)
  const byId = new Map((frames || []).map((frame) => [String(frame.id), frame]))
  const blocks = []
  for (let i = 0; i < raw.length; i += 1) {
    const block = raw[i]
    if (block.type === 'paragraph') {
      const text = String(block.text || '').trim()
      const m = text.match(/^\[\[IMG[-_ ]?(\d+)\]\]$/)
      if (m) {
        const frame = byId.get(m[1])
        if (frame && existsSync(frame.file)) {
          let caption = ''
          const next = raw[i + 1]
          if (next && next.type === 'quote' && /^画面[：:]/.test(String(next.text || '').trim())) { caption = String(next.text).trim(); i += 1 }
          blocks.push({ type: 'image', path: frame.file, caption })
        }
        continue
      }
      if (/^【[^】]{1,8}】/.test(text)) { blocks.push({ type: 'callout', text }); continue }
    }
    blocks.push(block)
  }
  return blocks
}

function buildNoteDoc(heading, body, frames) {
  return { title: heading, subtitle: '', meta: [], blocks: buildNoteBlocks(body, frames), footer: '' }
}

function stripImageMarkers(body) {
  return String(body || '').replace(/^\[\[IMG[-_ ]?\d+\]\]\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
}

export function rebuildDocuments({ subject, heading, settings, meta, frames }) {
  const manual = readManual(subject)
  const section = manual.sections.find((item) => item.heading === heading)
  if (!section) throw new Error('手册里找不到章节：' + heading)
  const outDir = settings.outputDir
  mkdirSync(outDir, { recursive: true })
  const note = buildNoteDoc(heading, section.body, frames)
  const noteFiles = writeDocument(join(outDir, sanitizeFileName(subject), '笔记', sanitizeFileName(heading)), note)
  const handbookSections = manual.sections.map((item) => ({ heading: item.heading, body: stripImageMarkers(item.body) }))
  const handbook = buildHandbook({ subject, overviewBody: manual.overview, sections: handbookSections, sourceFile: manual.file, generatedAt: Date.now() })
  handbook.meta = []
  handbook.footer = ''
  const handbookFiles = writeDocument(join(outDir, sanitizeFileName(subject), '学习手册'), handbook)
  const overviewFiles = writeOverview(settings)
  return { note: noteFiles, handbook: handbookFiles, overview: overviewFiles }
}

/** 按当前所有学科手册重写「课程总览」。 */
export function writeOverview(settings) {
  const outDir = settings.outputDir
  mkdirSync(outDir, { recursive: true })
  const manuals = listManuals()
  const subjects = manuals.map((item) => ({ subject: item.subject, videos: item.sections.length, handbook: join(outDir, sanitizeFileName(item.subject), '学习手册.docx') }))
  const recent = []
  for (const item of manuals) {
    for (const section of item.sections) recent.push({ subject: item.subject, title: section.heading, at: 0 })
  }
  const overview = buildOverview({ subjects, recent: recent.slice(-12).reverse(), videoCount: recent.length, generatedAt: Date.now(), meta: [] })
  return writeDocument(join(outDir, '课程总览'), overview)
}

/** 删除一篇笔记：删 Word/Markdown、从学科手册移除该节、重写学习手册与课程总览。 */
export function removeNote(settings, record) {
  const subject = String(record.subject || '')
  const heading = String(record.heading || '')
  const outDir = settings.outputDir
  const subjDir = join(outDir, sanitizeFileName(subject))
  const removedFiles = []
  const candidates = new Set()
  const noteFiles = record.files && record.files.note
  if (noteFiles) {
    if (noteFiles.docx) candidates.add(noteFiles.docx)
    if (noteFiles.md) candidates.add(noteFiles.md)
  }
  candidates.add(join(subjDir, '笔记', sanitizeFileName(heading) + '.docx'))
  candidates.add(join(subjDir, '笔记', sanitizeFileName(heading) + '.md'))
  for (const file of candidates) {
    try { if (existsSync(file)) { unlinkSync(file); removedFiles.push(file) } } catch { /* 忽略单个文件 */ }
  }
  const manual = readManual(subject)
  const sections = manual.sections.filter((item) => item.heading !== heading)
  const subjectExists = sections.length > 0
  if (subjectExists) writeFileSync(manual.file, serializeManual(subject, sections, manual.overview), 'utf8')
  else { try { if (existsSync(manual.file)) unlinkSync(manual.file) } catch { /* 忽略 */ } }
  if (subjectExists) {
    const handbook = buildHandbook({ subject, overviewBody: manual.overview, sections, sourceFile: manual.file, generatedAt: Date.now() })
    writeDocument(join(subjDir, '学习手册'), handbook)
  } else {
    try { rmSync(subjDir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
  writeOverview(settings)
  return { removedFiles, subject, heading, subjectExists }
}

function stripHeading(markdown, heading) {
  const lines = String(markdown || '').split(/\r?\n/)
  if (lines.length && /^#{1,2}\s+/.test(lines[0]) && lines[0].replace(/^#{1,2}\s+/, '').trim() === heading) lines.shift()
  return lines.join('\n').trim()
}

/** 笔记正文里的标题统一压到 ### 及以下（学科手册用 ## 分节，不能让正文的 ## 干扰解析）。 */
/** 把模型输出里残留的 LaTeX 公式转成 Word 里能直接读的文本 / Unicode（Word 不渲染 LaTeX）。 */
export function latexToReadable(text) {
  let s = String(text || '')
  if (!s.includes('\\') && !s.includes('$')) return s
  s = s.replace(/\\\(([\s\S]*?)\\\)/g, '$1').replace(/\\\[([\s\S]*?)\\\]/g, '$1')
  s = s.replace(/\$([^$\n]{1,300})\$/g, (m, inner) => (/[\\^_=]/.test(inner) ? inner : m))
  s = s.replace(/\\d?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
  s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
  s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|mathcal)\s*\{([^{}]*)\}/g, '$1')
  s = s.replace(/\\(?:left|right|big|Big|bigl|bigr)\b/g, '')
  const sup = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', 'n': 'ⁿ', 'i': 'ⁱ', 'x': 'ˣ', 'y': 'ʸ', 'a': 'ᵃ', 'b': 'ᵇ', 'c': 'ᶜ', 'd': 'ᵈ', 'e': 'ᵉ', 'k': 'ᵏ', 'm': 'ᵐ', 't': 'ᵗ' }
  const sub = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎', 'a': 'ₐ', 'e': 'ₑ', 'o': 'ₒ', 'x': 'ₓ', 'i': 'ᵢ', 'u': 'ᵤ', 'n': 'ₙ', 'r': 'ᵣ', 's': 'ₛ', 't': 'ₜ', 'k': 'ₖ', 'm': 'ₘ', 'p': 'ₚ', 'h': 'ₕ', 'l': 'ₗ' }
  const mapAll = (t, dict) => { let out = ''; for (const ch of t) { if (!dict[ch]) return null; out += dict[ch] } return out }
  s = s.replace(/\^\{([^{}]{1,10})\}|\^([0-9a-zA-Z+\-=()])/g, (m, a, b) => { const t = a || b; const x = mapAll(t, sup); return x !== null ? x : '^(' + t + ')' })
  s = s.replace(/_\{(\d+)\}|_(\d)/g, (m, a, b) => { const x = mapAll(a || b, sub); return x !== null ? x : m })
  const sym = { cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', infty: '∞', int: '∫', sum: '∑', prod: '∏', partial: '∂', nabla: '∇', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩', forall: '∀', exists: '∃', rightarrow: '→', to: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', leftrightarrow: '↔', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', Theta: 'Θ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', Sigma: 'Σ', tau: 'τ', phi: 'φ', varphi: 'φ', Phi: 'Φ', chi: 'χ', psi: 'ψ', omega: 'ω', Omega: 'Ω', degree: '°', circ: '°', ldots: '…', dots: '…', cdots: '⋯', quad: ' ', qquad: ' ', sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', ln: 'ln', log: 'log', lim: 'lim', max: 'max', min: 'min', exp: 'exp', because: '∵', therefore: '∴', angle: '∠', perp: '⊥', parallel: '∥' }
  s = s.replace(/\\([a-zA-Z]+)/g, (m, name) => (sym[name] !== undefined ? sym[name] : name))
  s = s.replace(/\\,/g, ' ').replace(/\\;/g, ' ').replace(/\\!/g, '').replace(/\\ /g, ' ')
  s = s.replace(/\\([{}_%$&#^~])/g, '$1')
  s = s.replace(/\\\\/g, '\n')
  return s
}
function normalizeBody(markdown, heading) {
  let body = stripHeading(markdown, heading)
  body = body.replace(/^#{1,2}\s+/gm, '### ').replace(/^#{5,6}\s+/gm, '#### ')
  return normalizeMathDelimiters(body.trim())
}

/** 统一公式定界符：\( … \) → $…$，\[ … \] → $$…$$（docx 渲染时会转成 Word 原生公式 OMML）。 */
export function normalizeMathDelimiters(text) {
  let s = String(text || '')
  if (!s.includes('\\(') && !s.includes('\\[')) return s
  s = s.replace(/\\\[([\s\S]*?)\\\]/g, (m, inner) => '\n$$' + inner.trim() + '$$\n')
  s = s.replace(/\\\(([\s\S]*?)\\\)/g, (m, inner) => '$' + inner.trim() + '$')
  return s
}

/** 把逐字稿按大约 maxChars 字一批切分（按行切，保留时间戳）。 */
function splitTranscript(transcript, maxChars) {
  const lines = String(transcript || '').split('\n').map((line) => line.trim()).filter(Boolean)
  const batches = []
  let current = []
  let size = 0
  for (const line of lines) {
    current.push(line)
    size += line.length
    if (size >= maxChars) { batches.push(current.join('\n')); current = []; size = 0 }
  }
  if (current.length) batches.push(current.join('\n'))
  return batches
}

function stampToSeconds(text) {
  const m = String(text || '').match(/\[(\d{1,2}):(\d{2})\]/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0
}

/** 基于完整逐字稿生成详细笔记：分批写详细笔记（可选插图），再提炼一句话总结与核心要点。 */
async function generateDetailed({ settings, title, subject, keywords, content, transcript, frames = [], onProgress = () => {} }) {
  const ctx = createCtx(settings.llm)
  const config = { provider: 'local', model: settings.llm.model, maxTokens: Math.min(settings.maxTokens, 8192) }
  const batches = splitTranscript(transcript, 5200)
  if (!batches.length) throw new Error('没有可用的逐字稿')
  const system = '你是给视频课程整理详细学习笔记的助手。严格依据语音转写整理笔记，不编造内容。'
  const parts = []
  const errors = []
  for (let index = 0; index < batches.length; index += 1) {
    onProgress('整理详细笔记 ' + (index + 1) + '/' + batches.length)
    const batch = batches[index]
    const stamps = batch.match(/\[\d{2}:\d{2}\]/g) || []
    const range = stamps.length ? stamps[0] + ' ~ ' + stamps[stamps.length - 1] : ''
    const startSec = stamps.length ? stampToSeconds(stamps[0]) : 0
    const endSec = stamps.length ? stampToSeconds(stamps[stamps.length - 1]) + 60 : 0
    const batchFrames = frames.filter((f) => f.time >= startSec - 5 && f.time <= endSec)
    let frameBlock = ''
    if (batchFrames.length) {
      const rows = batchFrames.map((f) => '- IMG-' + f.id + ' [' + f.stamp + '] ' + (f.title || f.desc || '') + (f.text ? ' | 画面文字：' + f.text.slice(0, 180) : ''))
      frameBlock = '\n\n【本段可用的视频画面】（编号 | 时间 | 画面内容 | 画面里的关键文字）\n' + rows.join('\n') + '\n如果其中某张画面能帮助理解这一段，请在相应位置的单独一行插入标记「[[IMG-编号]]」（如「[[IMG-3]]」，独占一行），紧接着下一行写「> 画面：…」一句说明（结合讲解说明这张图里传达的信息，不要编造图里没有的东西）。只插入真正有信息价值的画面；没有合适的就不插。'
    }
    const user = `视频《${title}》（学科：${subject}）语音转写中的一段${range ? '（约 ' + range + '）' : ''}：

${batch}${frameBlock}

请把这一段整理成详细的中文笔记（Markdown）：
1. 按时间顺序划分子节，每个子节以「#### [mm:ss] 小标题」开头（时间取自转写里的时间戳，可细化到分钟），小标题概括这一段在讲什么。
2. 每个子节用要点列表，把这段里所有有信息量的内容都写出来：方法、步骤、观点、例子、数据、术语、注意事项、金句。要写具体说了什么，不要写“介绍了…”“强调了…”这种空话。
3. 可以合并重复的口语和语气词，但不要漏掉任何知识点或例子。
4. 中文为主，英文术语和专有名词保留原文；语音识别有同音错字时按上下文纠正。
5. 不编造转写里没有的内容；如果某段只是音乐、静音或识别失败，直接跳过，不要为它写说明。
6. 如果提供了「本段可用的视频画面」，按上面的规则插入 [[IMG-编号]] 和 > 画面：…；绝不引用列表里没有的编号。
7. 用【术语】【例子】【数据】【注意】【金句】等标记开头写关键条目（可作独立段落，也可作要点开头），每段 2~4 个，别滥用；标记后面紧跟内容。
8. 数学公式一律用 LaTeX 写，Word 会渲染成真正的数学格式（分式、指数、根号都会正确排版）：行内公式用 $...$ 包起来，独立公式单独一行用 $$...$$；分式用 frac、根号用 sqrt、上下标用 ^ 和 _、积分用 int、求和用 sum、希腊字母写命令；公式里的中文用 text 命令包起来；不要用纯文本拼公式（不要写 y^n、1/(1-n) 这种写法）。
9. 只输出这一段的笔记（从第一个 #### 开始），不要写总标题、不要写总结或核心要点。`
    const batchMax = Math.min(Math.max(settings.maxTokens, 12288), 16384)
    try {
      let text = ''
      try {
        text = await callLlm(ctx, config, { system, messages: [{ role: 'user', content: [{ type: 'text', text: user }] }], maxTokens: batchMax })
      } catch (firstError) {
        // 推理模型有时把 token 全花在思考上（finish_reason=length、正文为空）→ 加大预算再试一次
        if (/finish_reason=length/.test(String((firstError && firstError.message) || '')) && batchMax < 16384) {
          text = await callLlm(ctx, config, { system, messages: [{ role: 'user', content: [{ type: 'text', text: user }] }], maxTokens: 16384 })
        } else throw firstError
      }
      const cleaned = String(text || '').trim()
      if (cleaned) parts.push(cleaned)
    } catch (error) {
      errors.push('第 ' + (index + 1) + ' 段：' + String((error && error.message) || error).slice(0, 100))
    }
  }
  if (!parts.length) throw new Error('所有分段的笔记都生成失败了（' + errors.join('；') + '）')
  const detail = parts.join('\n\n')
  onProgress('提炼一句话总结与核心要点')
  const summaryPrompt = `视频标题：${title}
学科：${subject}

以下是这份视频已经整理好的详细笔记：

${detail.slice(0, 14000)}

请只输出下面两部分（Markdown，不要任何解释）：

### 一句话总结
（1~2 句话概括整期视频讲什么）

### 核心要点
- （5~10 条最值得记住的结论、方法或要点）
- 要点`
  let tail = ''
  try {
    tail = String(await callLlm(ctx, config, { system, messages: [{ role: 'user', content: [{ type: 'text', text: summaryPrompt }] }], maxTokens: 6144 }) || '').trim()
  } catch { tail = '' }
  let summaryBlock = ''
  let coreBlock = ''
  if (tail) {
    const at = tail.indexOf('### 核心要点')
    if (at > 0) { summaryBlock = tail.slice(0, at).trim(); coreBlock = tail.slice(at).trim() }
    else if (tail.indexOf('### 一句话总结') === 0) summaryBlock = tail
    else coreBlock = '### 核心要点\n' + tail
  }
  let body = ''
  if (summaryBlock) body += summaryBlock + '\n\n'
  body += '### 详细笔记\n\n' + detail + '\n\n'
  if (coreBlock) body += coreBlock
  return body.trim()
}
/**
 * 按链接扫描一条视频（或合集里的某一集）。onStep(name, status, detail) 用于前端实时展示进度。
 * 返回 { kind: 'non-course' | 'note', ... }
 */
export async function scanVideo({ settings, link, isCollection = false, partTitle = '', onStep = () => {}, isCanceled = () => false, onTarget = () => {} }) {
  const ctx = createCtx(settings.llm)
  const config = { provider: 'local', model: settings.llm.model, maxTokens: settings.maxTokens }
  const checkCancel = () => { if (isCanceled && isCanceled()) { const e = new Error('已取消'); e.canceled = true; throw e } }
  const step = (name, status, detail) => { checkCancel(); onStep(name, status, detail) }
  onStep('resolve', 'running', '解析链接 / 合集')
  let target
  try {
    target = await resolveBiliTarget({ link, isCollection, partTitle })
  } catch (error) {
    onStep('resolve', 'fail', String((error && error.message) || error).split('\n')[0].slice(0, 160))
    throw error
  }
  checkCancel()
  const heading = target.partTitle && target.partTitle !== target.title ? target.title + ' - ' + target.partTitle : target.title
  try { onTarget({ heading, bvid: target.bvid, page: target.page }) } catch { /* 忽略 */ }
  onStep('resolve', 'ok', target.bvid + (target.pageCount > 1 ? ' · P' + target.page + '/' + target.pageCount : '') + ' · ' + heading.slice(0, 60))

  onStep('classify', 'running', '判断是否课程、归到哪个学科')
  const cls = await classify(ctx, config, heading, subjectNames())
  onStep('classify', cls ? 'ok' : 'fail', cls ? (cls.isCourse ? '学科：' + cls.subject : '非课程内容') : '模型未返回可解析 JSON')
  if (!cls) throw new Error('分类失败：模型没有返回可解析的 JSON')
  if (!cls.isCourse) return { kind: 'non-course', title: heading, reason: '模型判定为无知识含量内容' }
  const subject = sanitizeFileName(String(cls.subject || '').trim()) || '未分类'
  const keywords = Array.isArray(cls.keywords) ? cls.keywords.filter((item) => typeof item === 'string') : []
  checkCancel()

  onStep('fetch', 'running', '抓取视频信息 / 字幕 / 弹幕 / 评论')
  let content = null
  let fetchError = ''
  try { content = await fetchBiliContentByTarget({ bvid: target.bvid, cid: target.cid }) } catch (error) { fetchError = String((error && error.message) || error) }
  if (fetchError) onStep('fetch', 'fail', fetchError)
  else if (content) onStep('fetch', 'ok', 'BVID ' + target.bvid + ' · ' + (content.owner || '') + (content.transcript ? ' · 有字幕' : ' · 无字幕，将转写音频'))
  else onStep('fetch', 'skip', '未取到视频信息（继续用标题）')
  let transcript = content && content.transcript ? String(content.transcript) : ''
  let asrError = ''
  if (!transcript) {
    if (target.bvid && target.cid) {
      onStep('fetch', 'running', '下载音频并语音转写（30 分钟视频约 1 分钟）…')
      try {
        transcript = await transcribeVideo({ settings, bvid: target.bvid, cid: target.cid, onProgress: (detail) => step('fetch', 'running', detail) })
        onStep('fetch', 'ok', '语音转写完成，共 ' + transcript.length + ' 字')
      } catch (error) {
        if (error && error.canceled) throw error
        asrError = String((error && error.message) || error)
        onStep('fetch', 'fail', '语音转写失败：' + asrError)
        transcript = ''
      }
    } else {
      asrError = '没有可下载的音频地址'
      onStep('fetch', 'fail', asrError)
    }
  }
  if (!transcript) {
    throw new Error('没有拿到视频语音内容（无 CC 字幕，语音转写失败：' + (asrError || '未知原因') + '）。详细笔记需要完整逐字稿，暂不生成。')
  }
  checkCancel()
  let frames = []
  if (target.bvid && target.cid) {
    onStep('frames', 'running', '下载视频画面并抽帧…')
    try {
      frames = await processVideoFrames({ settings, bvid: target.bvid, cid: target.cid, onProgress: (detail) => step('frames', 'running', detail) })
      onStep('frames', 'ok', '选中 ' + frames.length + ' 张有用画面')
    } catch (error) {
      if (error && error.canceled) throw error
      onStep('frames', 'fail', '画面处理失败（改为纯文字笔记）：' + String((error && error.message) || error).slice(0, 100))
      frames = []
    }
  } else {
    onStep('frames', 'skip', '没有视频信息，跳过画面')
  }
  checkCancel()
  onStep('summarize', 'running', '整理详细笔记')
  let summarizeError = ''
  let markdown = ''
  try {
    markdown = await generateDetailed({ settings, title: heading, subject, keywords, content, transcript, frames, onProgress: (detail) => step('summarize', 'running', detail) })
  } catch (error) {
    if (error && error.canceled) throw error
    summarizeError = String((error && error.message) || error)
  }
  onStep('summarize', markdown && markdown.trim() ? 'ok' : 'fail', (markdown || '').length + ' 字')
  if (!markdown || !markdown.trim()) throw new Error('详细笔记生成失败：' + (summarizeError || '模型返回空内容'))
  const body = normalizeBody(markdown, heading)
  checkCancel()
  onStep('write', 'running', '写入学科手册并生成 Word')
  upsertSection(subject, heading, body)
  const baseMeta = { bvid: target.bvid, cid: target.cid }
  const meta = content ? { ...baseMeta, danmaku: content.danmaku.length, comments: content.comments.length, transcript: content.transcript ? '1' : '0' } : baseMeta
  const files = rebuildDocuments({ subject, heading, settings, meta, frames })
  onStep('write', 'ok', '笔记 / 学习手册 / 课程总览（含 ' + frames.length + ' 张插图）')
  try { cleanupVideoCaches(target.bvid, target.cid) } catch { /* 忽略 */ }
  return { kind: 'note', subject, heading, keywords, files, meta, body, frames: frames.map((f) => ({ id: f.id, time: f.time, title: f.title })) }
}
