/**
 * 把 coursemap 的章节内容组装成三份文档：单视频笔记、学科学习手册、课程总览。
 * 每个文档都同时产出 .md 与 .docx，内容来自同一份块模型，避免两套渲染逻辑漂移。
 */
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDocx } from './docx.js'
import { mdToBlocks } from './markdown.js'

const TICKS = String.fromCharCode(96, 96, 96)

export function sanitizeFileName(name, maxLen) {
  const bad = '/\\:*?"<>|'
  let out = ''
  for (const ch of String(name == null ? '' : name)) {
    if (bad.indexOf(ch) >= 0 || ch.charCodeAt(0) < 32) out += '_'
    else out += ch
  }
  let collapsed = ''
  let lastSpace = false
  for (const ch of out) {
    const isSpace = ch === ' '
    if (isSpace && lastSpace) continue
    collapsed += ch
    lastSpace = isSpace
  }
  let trimmed = collapsed.trim()
  while (trimmed.endsWith('.')) trimmed = trimmed.slice(0, -1)
  const limit = maxLen || 60
  if (trimmed.length > limit) trimmed = trimmed.slice(0, limit).trim()
  return trimmed || '未命名'
}

export function formatTime(value) {
  const d = value instanceof Date ? value : new Date(value || Date.now())
  const pad = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

/** 唯一文件名：已存在则追加 -2、-3。mk 用于探测（默认 existsSync）。 */
export function uniqueFileName(want, mk) {
  const exists = mk || existsSync
  const extAt = want.lastIndexOf('.')
  const stem = extAt > 0 ? want.slice(0, extAt) : want
  const ext = extAt > 0 ? want.slice(extAt) : ''
  let candidate = want
  let index = 2
  while (exists(candidate)) {
    candidate = stem + '-' + index + ext
    index += 1
    if (index > 200) break
  }
  return candidate
}

/** 从章节正文中拆出一句话简介 / 核心知识点 / 弹幕评论 / 思维导图。 */
export function splitNoteBody(body) {
  const lines = String(body == null ? '' : body).replace(/\r\n?/g, '\n').split('\n')
  const parts = { summary: [], knowledge: [], discussion: [], mindmap: [] }
  let bucket = null
  for (const line of lines) {
    const t = line.trim()
    if (t.startsWith('### ')) {
      const heading = t.slice(4).trim()
      if (heading.indexOf('核心知识点') >= 0) bucket = 'knowledge'
      else if (heading.indexOf('弹幕') >= 0 || heading.indexOf('评论') >= 0) bucket = 'discussion'
      else if (heading.indexOf('思维导图') >= 0) bucket = 'mindmap'
      else bucket = null
      continue
    }
    if (t.startsWith('## ')) { bucket = null; continue }
    if (bucket) parts[bucket].push(line)
    else if (t.startsWith('>')) parts.summary.push(t.slice(1).trim())
  }
  const join = (list) => list.join('\n').trim()
  let summary = join(parts.summary)
  for (const prefix of ['一句话简介：', '一句话简介:', '一句话总结：', '一句话总结:']) {
    if (summary.startsWith(prefix)) summary = summary.slice(prefix.length).trim()
  }
  return {
    summary: summary || join(parts.summary),
    knowledge: join(parts.knowledge),
    discussion: join(parts.discussion),
    mindmap: join(parts.mindmap),
  }
}

function demote(blocks) {
  return blocks.map((block) => {
    if (block.type !== 'heading') return block
    return { type: 'heading', level: Math.min(4, Math.max(2, (block.level || 1) - 1)), text: block.text }
  })
}

function sectionBlocks(markdown, options) {
  const blocks = mdToBlocks(markdown)
  return options && options.demote ? demote(blocks) : blocks
}

function sourceMetaLines(input) {
  const lines = []
  lines.push('学科：' + input.subject)
  lines.push('视频：' + input.title)
  const bits = []
  if (input.meta && input.meta.bvid) bits.push(input.meta.bvid)
  bits.push('B站')
  if (input.meta && input.meta.danmaku) bits.push('弹幕 ' + input.meta.danmaku)
  if (input.meta && input.meta.comments) bits.push('评论 ' + input.meta.comments)
  if (input.meta && input.meta.transcript) bits.push('字幕 ' + (input.meta.transcript === '0' ? '无' : '有'))
  lines.push('来源：' + bits.join(' · '))
  lines.push('生成时间：' + formatTime(input.generatedAt))
  return lines
}

export function buildNote(input) {
  const note = splitNoteBody(input.body)
  const blocks = []
  blocks.push({ type: 'heading', level: 1, text: '一句话总结' })
  blocks.push({ type: 'paragraph', text: note.summary || '（源章节未包含一句话简介）' })
  blocks.push({ type: 'heading', level: 1, text: '核心知识点' })
  const knowledge = sectionBlocks(note.knowledge)
  if (knowledge.length) blocks.push(...knowledge)
  else blocks.push({ type: 'paragraph', text: '（源章节未包含核心知识点）' })
  blocks.push({ type: 'heading', level: 1, text: '弹幕与评论关注点' })
  const discussion = sectionBlocks(note.discussion)
  if (discussion.length) blocks.push(...discussion)
  else blocks.push({ type: 'paragraph', text: '（本次未获取到弹幕/评论，按标题与关键词总结）' })
  if (note.mindmap.trim()) {
    blocks.push({ type: 'heading', level: 1, text: '思维导图' })
    const mind = sectionBlocks(note.mindmap)
    if (mind.length) blocks.push(...mind)
  }
  return {
    title: input.title,
    subtitle: input.subject + ' · 课程笔记',
    meta: sourceMetaLines(input),
    blocks,
    footer: '由 dsh-course-notes 自动生成 · 源手册：' + input.sourceFile,
  }
}

export function buildHandbook(input) {
  const blocks = []
  blocks.push({ type: 'heading', level: 1, text: '学科总览' })
  const overview = sectionBlocks(input.overviewBody)
  if (overview.length) blocks.push(...overview)
  else blocks.push({ type: 'paragraph', text: '（源手册暂未生成学科总览）' })
  blocks.push({ type: 'heading', level: 1, text: '视频目录' })
  if (!input.sections.length) blocks.push({ type: 'paragraph', text: '（暂无视频）' })
  input.sections.forEach((section, index) => {
    blocks.push({ type: 'bullet', depth: 0, text: String(index + 1) + '. ' + section.heading })
  })
  blocks.push({ type: 'pagebreak' })
  for (const section of input.sections) {
    blocks.push({ type: 'heading', level: 1, text: section.heading })
    const content = sectionBlocks(section.body, { demote: true })
    if (content.length) blocks.push(...content)
    else blocks.push({ type: 'paragraph', text: '（本节暂无内容）' })
  }
  return {
    title: input.subject + ' 学习手册',
    subtitle: '共 ' + input.sections.length + ' 个视频 · 更新于 ' + formatTime(input.generatedAt),
    meta: ['学科：' + input.subject, '来源手册：' + input.sourceFile],
    blocks,
    footer: '由 dsh-course-notes 自动生成',
  }
}

export function buildOverview(input) {
  const blocks = []
  const subjects = input.subjects || []
  blocks.push({ type: 'heading', level: 1, text: '学科列表' })
  if (!subjects.length) blocks.push({ type: 'paragraph', text: '（暂无学科）' })
  for (const item of subjects) {
    blocks.push({ type: 'bullet', depth: 0, text: item.subject + '（' + item.videos + ' 个视频）' })
    blocks.push({ type: 'bullet', depth: 1, text: item.handbook })
  }
  blocks.push({ type: 'heading', level: 1, text: '最近更新' })
  const recent = input.recent || []
  if (!recent.length) blocks.push({ type: 'paragraph', text: '（暂无笔记）' })
  for (const item of recent) {
    blocks.push({ type: 'bullet', depth: 0, text: item.title + ' — ' + item.subject + '（' + formatTime(item.at) + '）' })
  }
  return {
    title: '课程总览',
    subtitle: subjects.length + ' 个学科 · 共 ' + (input.videoCount || 0) + ' 个视频 · 更新于 ' + formatTime(input.generatedAt),
    meta: input.meta || [],
    blocks,
    footer: '由 dsh-course-notes 自动生成',
  }
}

/** 块模型 → Markdown（与 DOCX 同源）。 */
export function blocksToMarkdown(doc) {
  const lines = []
  if (doc.title) lines.push('# ' + doc.title, '')
  if (doc.subtitle) lines.push('*' + doc.subtitle + '*', '')
  for (const line of doc.meta || []) lines.push('- ' + line)
  if (doc.meta && doc.meta.length) lines.push('')
  for (const block of doc.blocks || []) {
    switch (block.type) {
      case 'heading':
        lines.push('', '#'.repeat(Math.min(6, Math.max(1, (block.level || 1) + 1))) + ' ' + block.text, '')
        break
      case 'paragraph':
        lines.push(block.text, '')
        break
      case 'bullet':
        lines.push('  '.repeat(Math.max(0, block.depth || 0)) + '- ' + block.text)
        break
      case 'quote':
        lines.push('> ' + block.text, '')
        break
      case 'outline':
        for (const item of block.items || []) lines.push('  '.repeat(Math.max(0, item.depth || 0)) + '- ' + item.text)
        lines.push('')
        break
      case 'code':
        lines.push(TICKS + (block.lang || ''), ...(block.lines || []), TICKS, '')
        break
      case 'hr':
        lines.push('---', '')
        break
      case 'pagebreak':
        lines.push('', '---', '')
        break
      default:
        break
    }
  }
  if (doc.footer) lines.push('', '---', '', '_' + doc.footer + '_')
  return lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n'
}

function atomicWrite(file, data) {
  mkdirSync(join(file, '..'), { recursive: true })
  const tmp = file + '.tmp.' + process.pid
  writeFileSync(tmp, data)
  try {
    renameSync(tmp, file)
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* 忽略 */ }
    if (error && (error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES')) {
      throw new Error('文件被占用写不进去：' + file + '（这个文档正在 WPS / Word 里打开，关掉后再试一次）')
    }
    throw error
  }
}

/** 同时写出 md 与 docx；返回两个绝对路径。 */
export function writeDocument(basePath, doc) {
  const target = basePath + '.docx'
  const stem = basePath
  const buffer = buildDocx(doc)
  atomicWrite(target, buffer)
  atomicWrite(stem + '.md', blocksToMarkdown(doc))
  return { docx: target, md: stem + '.md' }
}
