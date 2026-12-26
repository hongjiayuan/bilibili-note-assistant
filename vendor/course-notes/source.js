/**
 * 读取 dsh-video-coursemap 的产出：state.json、.state/manuals/*.md、poll.log。
 * 全部只读；任何缺失都返回空结构而不是抛错。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const OVERVIEW_HEADING = '学科总览'

export function manualsDir(sourceDir) {
  return join(sourceDir, '.state', 'manuals')
}

export function readCoursemapState(sourceDir) {
  const file = join(sourceDir, '.state', 'state.json')
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return {
      subjects: raw && typeof raw.subjects === 'object' && raw.subjects ? raw.subjects : {},
      seen: raw && raw.seen && typeof raw.seen === 'object' ? raw.seen : {},
      lastRunAt: raw && Number.isFinite(raw.lastRunAt) ? raw.lastRunAt : 0,
    }
  } catch {
    return null
  }
}

/** 解析一份学习手册，返回 [{ heading, body }]；同一标题重复出现时保留最后一份内容。 */
export function parseSections(markdown) {
  const lines = String(markdown == null ? '' : markdown).replace(/\r\n?/g, '\n').split('\n')
  const raw = []
  let current = null
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '---') { current = null; continue }
    if (trimmed.startsWith('## ') && !trimmed.startsWith('###')) {
      current = { heading: trimmed.slice(3).trim(), lines: [] }
      raw.push(current)
      continue
    }
    if (current) current.lines.push(line)
  }
  const out = []
  const index = new Map()
  for (const section of raw) {
    if (!section.heading || section.heading === OVERVIEW_HEADING) continue
    const body = section.lines.join('\n').trim()
    if (!body) continue
    if (index.has(section.heading)) {
      out[index.get(section.heading)].body = body
    } else {
      index.set(section.heading, out.length)
      out.push({ heading: section.heading, body })
    }
  }
  return out
}

/** 列出学科手册（跳过 index.md），返回 { available, dir, manuals: [{ subject, file, mtimeMs, size }] } */
export function readManuals(sourceDir) {
  const dir = manualsDir(sourceDir)
  if (!existsSync(dir)) return { available: false, dir, manuals: [] }
  const manuals = []
  for (const name of readdirSync(dir)) {
    if (!name.toLowerCase().endsWith('.md')) continue
    if (name === 'index.md') continue
    const file = join(dir, name)
    try {
      const stat = statSync(file)
      manuals.push({ subject: name.slice(0, -3), file, mtimeMs: stat.mtimeMs, size: stat.size })
    } catch { /* 忽略单个文件的读取失败 */ }
  }
  manuals.sort((a, b) => a.subject.localeCompare(b.subject, 'zh-CN'))
  return { available: true, dir, manuals }
}

export function readSections(file) {
  try {
    return parseSections(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
}

/** 读取 poll.log 自 offset 起的新行；文件变小（被重建）时从头读。 */
export function readLogDelta(file, offset) {
  if (!existsSync(file)) return { lines: [], offset: 0 }
  let buffer
  try {
    buffer = readFileSync(file)
  } catch {
    return { lines: [], offset }
  }
  const start = Number.isFinite(offset) && offset >= 0 && offset <= buffer.length ? offset : 0
  const text = buffer.slice(start).toString('utf8')
  return { lines: text.split('\n').filter((line) => line.trim()), offset: buffer.length }
}

export function parseBiliMeta(line) {
  if (line.indexOf('bili content') < 0) return null
  const pick = (label) => {
    const at = line.indexOf(label)
    if (at < 0) return ''
    let i = at + label.length
    let out = ''
    while (i < line.length && line[i] !== ' ' && line[i] !== '\t') { out += line[i]; i += 1 }
    return out
  }
  return {
    bvid: pick('bvid='),
    danmaku: pick('danmaku='),
    comments: pick('comments='),
    transcript: pick('transcript='),
  }
}

export function isNonCourseLog(line) {
  return line.indexOf('classify') >= 0 && line.indexOf('isCourse') >= 0 && line.indexOf('false') >= 0
}

export function isErrorLog(line) {
  return line.indexOf('[error]') >= 0
}

/** 取「## 学科总览」小节正文（mermaid 思维导图），用于学习手册总览。 */
export function parseOverview(markdown) {
  const lines = String(markdown == null ? '' : markdown).replace(/\r\n?/g, '\n').split('\n')
  let inside = false
  const buf = []
  for (const line of lines) {
    const t = line.trim()
    if (t.startsWith('## ') && !t.startsWith('###')) {
      if (inside) break
      if (t.slice(3).trim() === OVERVIEW_HEADING) { inside = true; continue }
      continue
    }
    if (inside) {
      if (t === '---') break
      buf.push(line)
    }
  }
  return buf.join('\n').trim()
}
