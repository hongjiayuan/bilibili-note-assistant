/**
 * Markdown → 文档块模型。
 *
 * 只覆盖课程手册实际会用到的语法：标题、段落、无序/有序列表、引用、
 * 代码块、分隔线、HTML 注释。刻意不引入依赖，也刻意不实现完整 CommonMark。
 *
 * 块类型：
 *   { type: 'heading', level, text }
 *   { type: 'paragraph', text }
 *   { type: 'bullet', depth, text }
 *   { type: 'quote', text }
 *   { type: 'outline', items: [{ depth, text }] }   // mermaid mindmap 展开
 *   { type: 'code', lang, lines }
 *   { type: 'hr' }
 *   { type: 'pagebreak' }
 */

const FENCE = String.fromCharCode(96, 96, 96)
const TICK = String.fromCharCode(96)

function isFence(line) {
  const t = line.trim()
  return t.startsWith(FENCE) || t.startsWith('~~~')
}

function fenceLang(line) {
  return line.trim().slice(3).trim().toLowerCase()
}

function isHr(line) {
  const t = line.trim()
  if (t.length < 3) return false
  const body = t.split('').filter((c) => c !== ' ' && c !== String.fromCharCode(9))
  if (!body.length) return false
  const first = body[0]
  if (first !== '-' && first !== '*' && first !== '_') return false
  return body.every((c) => c === first)
}

export function cleanInline(text) {
  let t = String(text == null ? '' : text)
  while (true) {
    const start = t.indexOf('<!--')
    if (start < 0) break
    const end = t.indexOf('-->', start)
    if (end < 0) break
    t = t.slice(0, start) + t.slice(end + 3)
  }
  while (true) {
    const start = t.indexOf('<')
    if (start < 0) break
    const end = t.indexOf('>', start)
    if (end < 0) break
    t = t.slice(0, start) + t.slice(end + 1)
  }
  t = stripLinks(t.split('![').join('['))
  t = t.split(TICK).join('')
  return t.trim()
}

function stripLinks(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] === '[') {
      const close = text.indexOf(']', i + 1)
      if (close > 0 && text[close + 1] === '(') {
        const end = text.indexOf(')', close + 2)
        if (end > 0) {
          out += text.slice(i + 1, close)
          i = end + 1
          continue
        }
      }
    }
    out += text[i]
    i += 1
  }
  return out
}

function leadingSpaces(line) {
  let n = 0
  for (const ch of line) {
    if (ch === ' ') n += 1
    else if (ch === String.fromCharCode(9)) n += 2
    else break
  }
  return n
}

/** 有序列表项：「1. 」「1) 」「12. 」 */
function orderedItem(line) {
  const t = line.trimStart()
  let i = 0
  while (i < t.length && t[i] >= '0' && t[i] <= '9') i += 1
  if (i === 0) return null
  const mark = t[i]
  if (mark !== '.' && mark !== ')') return null
  if (t[i + 1] !== ' ') return null
  return t.slice(i + 2).trim()
}

function bulletItem(line) {
  const t = line.trimStart()
  if (t.length >= 2 && (t[0] === '-' || t[0] === '*' || t[0] === '+') && t[1] === ' ') {
    return t.slice(2).trim()
  }
  return null
}

function headingLevel(line) {
  let n = 0
  while (n < line.length && line[n] === '#') n += 1
  if (n < 1 || n > 6) return 0
  if (line[n] !== ' ') return 0
  return n
}

export function mdToBlocks(markdown) {
  const lines = String(markdown == null ? '' : markdown).replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i += 1; continue }

    if (line.trim().startsWith('<!--')) {
      while (i < lines.length && lines[i].indexOf('-->') < 0) i += 1
      i += 1
      continue
    }

    if (isFence(line)) {
      const lang = fenceLang(line)
      i += 1
      const body = []
      while (i < lines.length && !isFence(lines[i])) { body.push(lines[i]); i += 1 }
      i += 1
      const first = (body[0] || '').trim()
      if (lang === 'mermaid' || first === 'mindmap') {
        blocks.push({ type: 'outline', items: mindmapToOutline(body) })
      } else {
        blocks.push({ type: 'code', lang, lines: body })
      }
      continue
    }

    const hl = headingLevel(line)
    if (hl) {
      blocks.push({ type: 'heading', level: hl, text: cleanInline(line.slice(hl + 1)) })
      i += 1
      continue
    }

    if (isHr(line)) { blocks.push({ type: 'hr' }); i += 1; continue }

    if (line.trimStart().startsWith('>')) {
      const body = []
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        body.push(lines[i].trimStart().slice(1).trim())
        i += 1
      }
      blocks.push({ type: 'quote', text: cleanInline(body.join(' ')) })
      continue
    }

    const bullet = bulletItem(line)
    if (bullet != null) {
      blocks.push({ type: 'bullet', depth: Math.floor(leadingSpaces(line) / 2), text: cleanInline(bullet) })
      i += 1
      continue
    }

    const ordered = orderedItem(line)
    if (ordered != null) {
      blocks.push({ type: 'bullet', depth: Math.floor(leadingSpaces(line) / 2), text: cleanInline(ordered) })
      i += 1
      continue
    }

    const body = [line.trim()]
    i += 1
    while (i < lines.length) {
      const next = lines[i]
      if (!next.trim()) break
      if (headingLevel(next) || isFence(next) || isHr(next)) break
      if (next.trimStart().startsWith('>')) break
      if (bulletItem(next) != null || orderedItem(next) != null) break
      if (next.trim().startsWith('<!--')) break
      body.push(next.trim())
      i += 1
    }
    blocks.push({ type: 'paragraph', text: cleanInline(body.join(' ')) })
  }
  return blocks
}

/** mermaid mindmap → 层级大纲。跳过 root 节点与装饰行。 */
export function mindmapToOutline(lines) {
  const rows = []
  for (const raw of lines) {
    const line = String(raw == null ? '' : raw)
    if (!line.trim()) continue
    const t = line.trim()
    if (t === 'mindmap' || t.startsWith('%%') || t.startsWith('classDef') || t.startsWith('class ') || t.startsWith('style ') || t.startsWith('::')) continue
    if (t.startsWith('root(') || t.startsWith('root[')) continue
    const text = cleanNode(t)
    if (!text) continue
    rows.push({ indent: leadingSpaces(line), text })
  }
  if (!rows.length) return []
  const base = Math.min(...rows.map((r) => r.indent))
  return rows.map((r) => ({ depth: Math.max(0, Math.round((r.indent - base) / 2)), text: r.text }))
}

function cleanNode(text) {
  let t = text
  const icon = t.indexOf('::icon(')
  if (icon >= 0) t = t.slice(0, icon)
  let cut = 0
  while (cut < t.length) {
    const ch = t[cut]
    if (ch === '(' || ch === '[' || ch === '{') break
    cut += 1
  }
  if (cut > 0 && cut < t.length) {
    const next = t[cut]
    if (next === '(' || next === '[' || next === '{') t = t.slice(cut)
  }
  let start = 0
  while (start < t.length && '([{'.indexOf(t[start]) >= 0) start += 1
  let end = t.length
  while (end > start && ')]}'.indexOf(t[end - 1]) >= 0) end -= 1
  return t.slice(start, end).trim()
}

/** 粗体片段切分，供 DOCX 渲染使用。 */
export function inlineRuns(text) {
  const source = String(text == null ? '' : text)
  const runs = []
  let i = 0
  while (i < source.length) {
    const start = source.indexOf('**', i)
    if (start < 0) {
      if (i < source.length) runs.push({ text: source.slice(i) })
      break
    }
    const end = source.indexOf('**', start + 2)
    if (end < 0) {
      runs.push({ text: source.slice(i) })
      break
    }
    if (start > i) runs.push({ text: source.slice(i, start) })
    const bold = source.slice(start + 2, end)
    if (bold) runs.push({ text: bold, bold: true })
    i = end + 2
  }
  return runs.length ? runs : [{ text: '' }]
}
