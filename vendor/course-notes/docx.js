/**
 * 零依赖 DOCX 生成器：store 方式 ZIP + 最小 OOXML。
 *
 * 只做课程笔记需要的排版：标题、正文、项目符号、引用、代码、分隔线、分页。
 * 生成结果可被 Word / LibreOffice 打开；不依赖 python-docx 或任何 npm 包。
 */
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { inlineRuns } from './markdown.js'
import { latexToOmml } from './omml.js'

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosStamp(date) {
  const d = date || new Date()
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f)
  const day = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f)
  return { time, day }
}

/** 无压缩 ZIP（store）。条目名按 UTF-8 写入并置 UTF-8 标志位。 */
export function zipStore(entries, date) {
  const stamp = dosStamp(date)
  const localParts = []
  const centralParts = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(stamp.time, 10)
    local.writeUInt16LE(stamp.day, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, name, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(stamp.time, 12)
    central.writeUInt16LE(stamp.day, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, name)
    offset += local.length + name.length + data.length
  }
  const localBuf = Buffer.concat(localParts)
  const centralBuf = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(localBuf.length, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([localBuf, centralBuf, end])
}

function esc(value) {
  return String(value == null ? '' : value)
    .split('&').join('&amp;')
    .split('<').join('&lt;')
    .split('>').join('&gt;')
    .split('"').join('&quot;')
}

function runXml(run, opts) {
  const o = opts || {}
  const props = []
  if (run.bold || o.bold) props.push('<w:b/>')
  if (run.italic || o.italic) props.push('<w:i/>')
  if (run.size || o.size) { const sz = run.size || o.size; props.push('<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/>') }
  const color = run.color || o.color
  if (color) props.push('<w:color w:val="' + color + '"/>')
  const rPr = props.length ? '<w:rPr>' + props.join('') + '</w:rPr>' : ''
  return '<w:r>' + rPr + '<w:t xml:space="preserve">' + esc(run.text) + '</w:t></w:r>'
}

const MARKER_COLORS = {
  '画面': '1F4E79', '术语': '5B2C6F', '例子': '1E6B3A', '数据': 'B45F06', '金句': '7F6000',
  '注意': 'B00020', '要点': '1F4E79', '总结': '1F4E79', '考点': 'B00020', '定义': '5B2C6F',
}

/** 把一段文字按 $…$ / $$…$$ 拆成普通文字与公式，普通文字交给 makeRuns 生成 run。 */
function splitMath(text) {
  const s = String(text == null ? '' : text)
  const parts = []
  let i = 0
  while (i < s.length) {
    const dollar = s.indexOf('$', i)
    if (dollar < 0) { parts.push({ text: s.slice(i) }); break }
    if (s[dollar + 1] === '$') {
      const end = s.indexOf('$$', dollar + 2)
      if (end < 0) { parts.push({ text: s.slice(i) }); break }
      if (dollar > i) parts.push({ text: s.slice(i, dollar) })
      const latex = s.slice(dollar + 2, end)
      if (latex.trim()) parts.push({ math: latex, display: true })
      i = end + 2
      continue
    }
    const end = s.indexOf('$', dollar + 1)
    if (end < 0 || end === dollar + 1) { parts.push({ text: s.slice(i, dollar + 1) }); i = dollar + 1; continue }
    const latex = s.slice(dollar + 1, end)
    if (dollar > i) parts.push({ text: s.slice(i, dollar) })
    if (latex.trim()) parts.push({ math: latex, display: false })
    i = end + 1
  }
  return parts
}

function mathRuns(text, makeRuns) {
  const out = []
  for (const part of splitMath(text)) {
    if (part.text !== undefined) {
      if (part.text === '') continue
      for (const r of makeRuns(part.text)) out.push(r)
    } else {
      const xml = latexToOmml(part.math, part.display)
      if (xml) out.push({ mathXml: xml })
    }
  }
  return out.length ? out : [{ text: '' }]
}

/** 把开头的【标记】染成对应颜色，其余按 **粗体** 拆 run；$…$ 公式转成 Word 原生公式（OMML）。 */
function coloredRuns(text) {
  const source = String(text == null ? '' : text)
  const match = source.match(/^【([^】]{1,8})】(.*)$/s)
  if (!match) return mathRuns(source, inlineRuns)
  const color = MARKER_COLORS[match[1]] || '1F4E79'
  return [{ text: '【' + match[1] + '】', bold: true, color }, ...mathRuns(match[2] || '', inlineRuns)]
}

function paragraph(runs, opts) {
  const o = opts || {}
  const props = []
  if (o.style) props.push('<w:pStyle w:val="' + o.style + '"/>')
  if (o.border) props.push('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D9D9D9"/></w:pBdr>')
  props.push('<w:spacing w:before="' + (o.before || 0) + '" w:after="' + (o.after == null ? 120 : o.after) + '"/>')
  if (o.indent) props.push('<w:ind w:left="' + o.indent + '" w:hanging="' + (o.hanging || 0) + '"/>')
  if (o.justify) props.push('<w:jc w:val="both"/>')
  if (o.center) props.push('<w:jc w:val="center"/>')
  const body = (runs || []).map((run) => (run && run.mathXml ? run.mathXml : runXml(run, o))).join('')
  return '<w:p><w:pPr>' + props.join('') + '</w:pPr>' + body + '</w:p>'
}

function bulletBlock(block) {
  const depth = Math.max(0, block.depth || 0)
  const runs = coloredRuns(block.text)
  const marker = depth === 0 ? '• ' : '– '
  runs[0] = { ...runs[0], text: marker + (runs[0].text || '') }
  return paragraph(runs, { indent: 360 + depth * 360, hanging: 240, after: 60 })
}

function renderBlock(block, images) {
  switch (block.type) {
    case 'heading': {
      const level = Math.min(4, Math.max(1, block.level || 1))
      const style = 'Heading' + level
      return paragraph(mathRuns(block.text, inlineRuns), { style, before: level === 1 ? 260 : 180, after: 100 })
    }
    case 'paragraph': {
      const whole = String(block.text || '').trim()
      const m = whole.match(/^\$\$([\s\S]+?)\$\$$/) || whole.match(/^\\\[([\s\S]+?)\\\]$/)
      if (m) return paragraph([{ mathXml: latexToOmml(m[1], true) }], { center: true, after: 140 })
      return paragraph(coloredRuns(block.text), { justify: true })
    }
    case 'callout': {
      const runs = coloredRuns(block.text)
      return paragraph(runs, { style: 'Callout' })
    }
    case 'image': {
      const info = images && images.get(block.path)
      if (!info) return ''
      const drawing = '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
        + '<wp:extent cx="' + info.cx + '" cy="' + info.cy + '"/>'
        + '<wp:docPr id="' + info.id + '" name="' + esc(info.name) + '"/>'
        + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        + '<pic:nvPicPr><pic:cNvPr id="' + info.id + '" name="' + esc(info.name) + '"/><pic:cNvPicPr/></pic:nvPicPr>'
        + '<pic:blipFill><a:blip r:embed="' + info.rId + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
        + '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + info.cx + '" cy="' + info.cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
        + '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
      let xml = '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="80" w:after="40"/></w:pPr>' + drawing + '</w:p>'
      if (block.caption) xml += paragraph(mathRuns(block.caption, inlineRuns), { style: 'Caption' })
      return xml
    }
    case 'bullet':
      return bulletBlock(block)
    case 'outline':
      return (block.items || []).map((item) => bulletBlock(item)).join('')
    case 'quote':
      return paragraph(mathRuns(block.text, inlineRuns), { style: 'Quote', italic: true, color: '404040', before: 60, after: 140 })
    case 'code':
      return (block.lines || []).map((line) => paragraph([{ text: line || ' ' }], { style: 'Code', after: 0 })).join('')
    case 'hr':
      return paragraph([{ text: '' }], { border: true, after: 160 })
    case 'pagebreak':
      return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
    default:
      return ''
  }
}

const MAX_IMAGE_EMU = 5900000

/** 读 PNG / JPEG 像素尺寸（只支持这两种）。 */
function imageSize(buf) {
  try {
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i += 1; continue }
        const marker = buf[i + 1]
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
        }
        const len = buf.readUInt16BE(i + 2)
        i += 2 + len
      }
    }
  } catch { /* 忽略 */ }
  return { width: 640, height: 360 }
}

/** 收集块里的图片：path → { rId, name, ext, buf, cx, cy, id } */
function collectImages(blocks) {
  const map = new Map()
  for (const block of blocks || []) {
    if (!block || block.type !== 'image' || !block.path) continue
    if (map.has(block.path)) continue
    let buf = null
    try { buf = readFileSync(block.path) } catch { continue }
    const size = imageSize(buf)
    const ext = /\.png$/i.test(block.path) ? 'png' : (/\.webp$/i.test(block.path) ? 'webp' : 'jpg')
    const index = map.size + 1
    let cx = size.width * 9525
    let cy = size.height * 9525
    if (cx > MAX_IMAGE_EMU) { cy = Math.round(cy * (MAX_IMAGE_EMU / cx)); cx = MAX_IMAGE_EMU }
    map.set(block.path, { rId: 'rIdImg' + index, id: index, name: 'image' + index + '.' + ext, ext, buf, cx, cy })
  }
  return map
}

export function stylesXml() {
  const font = '<w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="Microsoft YaHei" w:cs="Microsoft YaHei"/>'
  const heading = (id, size, color, before) =>
    '<w:style w:type="paragraph" w:styleId="' + id + '"><w:name w:val="' + id + '"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:keepNext/><w:spacing w:before="' + before + '" w:after="100"/></w:pPr>'
    + '<w:rPr><w:b/><w:sz w:val="' + size + '"/><w:szCs w:val="' + size + '"/><w:color w:val="' + color + '"/></w:rPr></w:style>'
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:styles xmlns:w="' + W_NS + '">'
    + '<w:docDefaults><w:rPrDefault><w:rPr>' + font + '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault>'
    + '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:spacing w:before="0" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/><w:color w:val="1F3864"/></w:rPr></w:style>'
    + heading('Heading1', '32', '1F3864', '260')
    + heading('Heading2', '26', '2E5496', '200')
    + heading('Heading3', '24', '2E5496', '160')
    + heading('Heading4', '22', '404040', '140')
    + '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:ind w:left="360"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="B4C6E7"/></w:pBdr></w:pPr>'
    + '<w:rPr><w:i/><w:color w:val="404040"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Callout"><w:name w:val="Callout"/><w:basedOn w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="8FAADC"/></w:pBdr>'
    + '<w:shd w:val="clear" w:color="auto" w:fill="F3F6FB"/><w:ind w:left="180" w:right="120"/><w:spacing w:before="40" w:after="120"/></w:pPr>'
    + '<w:rPr><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="Caption"/><w:basedOn w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:jc w:val="center"/><w:spacing w:after="160"/></w:pPr>'
    + '<w:rPr><w:color w:val="7F7F7F"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/>'
    + '<w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>'
    + '<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="Microsoft YaHei"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>'
    + '</w:styles>'
}

function contentTypesXml(images) {
  const exts = new Set()
  for (const info of images ? images.values() : []) exts.add(info.ext)
  const extra = []
  if (exts.has('jpg')) extra.push('<Default Extension="jpg" ContentType="image/jpeg"/>')
  if (exts.has('png')) extra.push('<Default Extension="png" ContentType="image/png"/>')
  if (exts.has('webp')) extra.push('<Default Extension="webp" ContentType="image/webp"/>')
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + extra.join('')
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '</Types>'
}

function rootRelsXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="' + PKG_REL_NS + '">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
    + '</Relationships>'
}

function documentRelsXml(images) {
  const imgs = []
  for (const info of images ? images.values() : []) {
    imgs.push('<Relationship Id="' + info.rId + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/' + info.name + '"/>')
  }
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="' + PKG_REL_NS + '">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + imgs.join('')
    + '</Relationships>'
}

function coreXml(title, creator) {
  const now = new Date().toISOString()
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"'
    + ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"'
    + ' xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + '<dc:title>' + esc(title) + '</dc:title>'
    + '<dc:creator>' + esc(creator || 'dsh-course-notes') + '</dc:creator>'
    + '<cp:lastModifiedBy>' + esc(creator || 'dsh-course-notes') + '</cp:lastModifiedBy>'
    + '<dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created>'
    + '<dcterms:modified xsi:type="dcterms:W3CDTF">' + now + '</dcterms:modified>'
    + '</cp:coreProperties>'
}

function appXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"'
    + ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    + '<Application>dsh-course-notes</Application>'
    + '<AppVersion>0.1.0</AppVersion>'
    + '</Properties>'
}

function documentXml(options, images) {
  const body = []
  const title = options.title || ''
  const subtitle = options.subtitle || ''
  const meta = options.meta || []
  const footer = options.footer || ''
  if (title) body.push(paragraph([{ text: title }], { style: 'Title', after: 60 }))
  if (subtitle) body.push(paragraph([{ text: subtitle }], { color: '595959', size: 20, after: 120 }))
  for (const line of meta) body.push(paragraph([{ text: line }], { color: '404040', size: 18, after: 40 }))
  if (title || subtitle || meta.length) body.push(paragraph([{ text: '' }], { border: true, after: 180 }))
  for (const block of options.blocks || []) body.push(renderBlock(block, images))
  if (footer) {
    body.push(paragraph([{ text: '' }], { border: true, before: 240, after: 80 }))
    body.push(paragraph([{ text: footer }], { color: '808080', size: 16, after: 0 }))
  }
  const sectPr = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
    + '<w:pgMar w:top="1440" w:right="1247" w:bottom="1440" w:left="1247" w:header="851" w:footer="992" w:gutter="0"/>'
    + '<w:cols w:space="425"/><w:docGrid w:linePitch="312"/></w:sectPr>'
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="' + W_NS + '" xmlns:r="' + R_NS + '" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>'
    + body.join('')
    + sectPr
    + '</w:body></w:document>'
}

/** 生成 .docx 字节。options: { title, subtitle, meta: string[], blocks, footer, creator } */
export function buildDocx(options) {
  const o = options || {}
  const images = collectImages(o.blocks || [])
  const parts = [
    { name: '[Content_Types].xml', data: contentTypesXml(images) },
    { name: '_rels/.rels', data: rootRelsXml() },
    { name: 'word/document.xml', data: documentXml(o, images) },
    { name: 'word/_rels/document.xml.rels', data: documentRelsXml(images) },
    { name: 'word/styles.xml', data: stylesXml() },
    { name: 'docProps/core.xml', data: coreXml(o.title || '', o.creator) },
    { name: 'docProps/app.xml', data: appXml() },
  ]
  for (const info of images.values()) parts.push({ name: 'word/media/' + info.name, data: info.buf })
  return zipStore(parts)
}
