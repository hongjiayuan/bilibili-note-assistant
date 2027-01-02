/** 生成后自检：检查 docx 里的公式有没有 Word/WPS 会显示成方框的空槽位、LaTeX 残留、bigl 之类未识别命令。
 *  用法：node scripts/verify-docx.mjs <文件夹> [--recursive]
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const folder = process.argv[2]
const recursive = process.argv.includes('--recursive')
if (!folder) { console.error('用法：node scripts/verify-docx.mjs <文件夹> [--recursive]'); process.exit(2) }

function listDocx(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) { if (recursive) listDocx(full, out); continue }
    if (!/.docx$/i.test(name) || name.startsWith('~$') || name.includes('.fixed') || name.includes('.narybak')) continue
    out.push(full)
  }
}
function checkOne(file) {
  const tmp = path.join(process.env.TEMP, 'verify-docx-' + Math.random().toString(36).slice(2, 7))
  fs.mkdirSync(tmp, { recursive: true })
  const r = spawnSync('tar.exe', ['-xf', file, '-C', tmp], { stdio: 'ignore' })
  if (r.status !== 0) { fs.rmSync(tmp, { recursive: true, force: true }); return { file, error: '解压失败' } }
  let xml = ''
  try { xml = fs.readFileSync(path.join(tmp, 'word', 'document.xml'), 'utf8') } catch { fs.rmSync(tmp, { recursive: true, force: true }); return { file, error: '没有 document.xml' } }
  fs.rmSync(tmp, { recursive: true, force: true })
  // 空参数槽位：Word/WPS 会画成占位方框。m:deg 在隐藏（degHide）时不算。
  const empty = []
  for (const m of xml.matchAll(/<(m:num|m:den|m:e|m:sub|m:sup|m:deg)\s*\/>|<(m:num|m:den|m:e|m:sub|m:sup|m:deg)>\s*<\/\2>/g)) {
    const tag = m[1] || m[2]
    if (tag === 'm:deg') {
      const before = xml.slice(Math.max(0, m.index - 200), m.index)
      if (/<m:radPr>[\s\S]*<m:degHide m:val="1"\/>(?:(?!<m:radPr>)[\s\S])*$/.test(before)) continue
    }
    empty.push(tag)
  }
  const wtexts = [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1])
  const mtexts = [...xml.matchAll(/<m:t[^>]*>([^<]*)<\/m:t>/g)].map((m) => m[1])
  const bigText = [...mtexts, ...wtexts].filter((t) => /\b(bigl|bigr|Bigl|Bigr|bigg|Bigg|biggl|biggr)\b/.test(t))
  const leftovers = wtexts.filter((t) => /[$\\]/.test(t))
  const nary = (xml.match(/<m:nary[ >/]/g) || []).length
  const oMath = (xml.match(/<m:oMath>/g) || []).length
  const drawings = (xml.match(/<w:drawing>/g) || []).length
  const problems = []
  if (empty.length) problems.push('空公式槽位 ' + empty.length + '（' + [...new Set(empty)].join(',') + '）')
  if (nary) problems.push('m:nary ' + nary)
  if (bigText.length) problems.push('未识别命令文字 ' + bigText.length + '（' + bigText[0].slice(0, 30) + '）')
  if (leftovers.length) problems.push('正文残留 LaTeX ' + leftovers.length)
  return { file, problems, oMath, drawings }
}

const files = []
listDocx(folder, files)
let bad = 0
for (const f of files) {
  const info = checkOne(f)
  if (info.error) { console.log('✗ ' + path.basename(f) + '：' + info.error); bad += 1; continue }
  if (info.problems.length) { bad += 1; console.log('✗ ' + path.basename(f) + '：' + info.problems.join('；') + '（公式 ' + info.oMath + '，图 ' + info.drawings + '）') }
  else console.log('✓ ' + path.basename(f) + '：公式 ' + info.oMath + '，图 ' + info.drawings)
}
console.log('\n检查 ' + files.length + ' 个 docx，有问题的 ' + bad + ' 个')
process.exit(bad ? 1 : 0)
