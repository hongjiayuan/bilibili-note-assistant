/**
 * LaTeX → OMML（Office Math Markup Language，Word / WPS 原生公式）。
 * 只覆盖课程笔记里常见的写法：分式、上下标、根号、积分/求和符号、希腊字母、重音、\text。
 */
const escXml = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const SYMBOLS = {
  cdot: '⋅', times: '×', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', propto: '∝',
  infty: '∞', partial: '∂', nabla: '∇', in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cup: '∪', cap: '∩', emptyset: '∅', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨', wedge: '∧', vee: '∨',
  ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱',
  to: '→', rightarrow: '→', leftarrow: '←', gets: '←', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', leftrightarrow: '↔', implies: '⇒', iff: '⇔', mapsto: '↦', uparrow: '↑', downarrow: '↓',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', Theta: 'Θ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', Lambda: 'Λ', mu: 'μ', nu: 'ν', xi: 'ξ', Xi: 'Ξ', pi: 'π', Pi: 'Π', rho: 'ρ', varrho: 'ϱ',
  sigma: 'σ', Sigma: 'Σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', Phi: 'Φ', chi: 'χ', psi: 'ψ', Psi: 'Ψ', omega: 'ω', Omega: 'Ω',
  prime: '′', circ: '∘', degree: '°', angle: '∠', perp: '⊥', parallel: '∥', triangle: '△', square: '□',
  because: '∵', therefore: '∴', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ',
  quad: ' ', qquad: ' ', enspace: ' ', thinspace: ' ', space: ' ',
  lbrace: '{', rbrace: '}', langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋', vert: '|', Vert: '‖',
}

// 极限/积分类大运算符：用 m:nary 排（上下限在正上/正下）
const NARY = { int: '∫', iint: '∬', iiint: '∭', oint: '∮', sum: '∑', prod: '∏', bigcup: '⋃', bigcap: '⋂', bigoplus: '⊕', bigotimes: '⊗' }
const FUNCS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth', 'ln', 'log', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'gcd', 'arg', 'deg', 'ker', 'hom', 'Pr', 'mod', 'bmod'])
const ACCENTS = { hat: '^', widehat: '^', bar: '‾', overline: '‾', vec: '→', tilde: '~', widetilde: '~', dot: '˙', ddot: '¨', check: 'ˇ', breve: '˘', acute: '´', grave: String.fromCharCode(96) }
const SPACE_CMDS = new Set([',', ';', ':', '!', ' ', '>'])

function runXml(text) {
  if (text === '') return ''
  return '<m:r><m:t xml:space="preserve">' + escXml(text) + '</m:t></m:r>'
}

class Parser {
  constructor(src) { this.s = String(src || ''); this.i = 0 }
  eof() { return this.i >= this.s.length }
  peek() { return this.s[this.i] }
  skipSpaces() { while (!this.eof() && /\s/.test(this.s[this.i])) this.i += 1 }
  /** 读一个命令名（当前在反斜杠上）：字母命令或单字符命令 */
  readCommand() {
    this.i += 1
    if (this.eof()) return ''
    const ch = this.s[this.i]
    if (/[a-zA-Z]/.test(ch)) {
      let j = this.i
      while (j < this.s.length && /[a-zA-Z]/.test(this.s[j])) j += 1
      const name = this.s.slice(this.i, j)
      this.i = j
      return name
    }
    this.i += 1
    return ch
  }
  /** 读原始 {…} 文本（\text 用，保留空格） */
  readRawGroup() {
    this.skipSpaces()
    if (this.peek() !== '{') return ''
    this.i += 1
    let depth = 1
    let out = ''
    while (!this.eof()) {
      const ch = this.s[this.i]
      this.i += 1
      if (ch === '{') { depth += 1; out += ch; continue }
      if (ch === '}') { depth -= 1; if (depth === 0) break; out += ch; continue }
      if (ch === '\\' && !this.eof()) { const name = this.readCommand(); out += SYMBOLS[name] || name; continue }
      out += ch
    }
    return out
  }
  /** 读上下标的参数：{…} 或单个 token（LaTeX 规则：x^2 只上标 2） */
  parseScriptArg() {
    this.skipSpaces()
    if (this.eof()) return { t: 'group', items: [] }
    if (this.peek() === '{') return this.parseArg()
    return this.parseToken()
  }
  /** 读单个 token（一个字符或一条命令）→ group 节点。 */
  parseToken() {
    this.skipSpaces()
    if (this.eof()) return { t: 'group', items: [] }
    const ch = this.peek()
    if (ch === '^' || ch === '_' || ch === '}' || ch === '&' || ch === '$') { this.i += 1; return { t: 'group', items: [] } }
    if (ch === '\\') {
      // 大括号尺寸命令（\bigl \bigr \Big 等）只是调整括号大小，直接忽略，后面的括号按普通字符保留
      const name = this.readCommand()
      if (name === 'big' || name === 'Big' || name === 'bigg' || name === 'Bigg' || name === 'bigl' || name === 'bigr' || name === 'Bigl' || name === 'Bigr' || name === 'biggl' || name === 'biggr' || name === 'Biggl' || name === 'Biggr' || name === 'bigm' || name === 'Bigm' || name === 'middle') return { t: 'group', items: [] }
      const a = this.parseAtom()
      return { t: 'group', items: a ? [a] : [] }
    }
    this.i += 1
    if (ch === '~') return { t: 'group', items: [{ t: 'run', text: ' ' }] }
    return { t: 'group', items: [{ t: 'run', text: ch, plain: true }] }
  }
  /** 读一个参数：{…} 或单个 token（LaTeX 规则：\frac13 的分子=1、分母=3） */
  parseArg() {
    this.skipSpaces()
    if (this.peek() === '{') {
      this.i += 1
      const inner = this.parseSeq('}')
      if (this.peek() === '}') this.i += 1
      return inner
    }
    return this.parseToken()
  }
  parseSeq(endChar) {
    const items = []
    while (!this.eof()) {
      this.skipSpaces()
      if (this.eof()) break
      if (endChar && this.peek() === endChar) break
      if (this.peek() === '}') break
      const atom = this.parseAtom()
      if (!atom) continue
      let node = atom
      this.skipSpaces()
      // 上下标只作用于紧挨着的“最后一个字符/数字”，例：Q(x)y^{n} 的底数是 y 而不是整串
      if (this.peek() === '^' || this.peek() === '_') {
        if (node.t === 'run' && node.plain && node.text.length > 1) {
          const m = node.text.match(/^(.*?)(\d+(?:\.\d+)?|[A-Za-z\u0370-\u03ff\u4e00-\u9fff]|.)$/s)
          const baseText = m ? m[2] : node.text.slice(-1)
          const prefix = node.text.slice(0, node.text.length - baseText.length)
          if (prefix) items.push({ t: 'run', text: prefix, plain: true })
          node = { t: 'run', text: baseText, plain: true }
        }
        this.skipSpaces()
      }
      let sup = null
      let sub = null
      while (this.peek() === '^' || this.peek() === '_') {
        const which = this.peek()
        this.i += 1
        const arg = this.parseScriptArg()
        if (which === '^') sup = arg
        else sub = arg
        this.skipSpaces()
      }
      if (sup && sub) node = { t: 'subsup', base: node, sup, sub }
      else if (sup) node = { t: 'sup', base: node, sup }
      else if (sub) node = { t: 'sub', base: node, sub }
      items.push(node)
    }
    return { t: 'group', items }
  }
  parseAtom() {
    this.skipSpaces()
    if (this.eof()) return null
    const ch = this.peek()
    if (ch === '{') {
      this.i += 1
      const inner = this.parseSeq('}')
      if (this.peek() === '}') this.i += 1
      return inner
    }
    if (ch === '^' || ch === '_') { this.i += 1; return null }
    if (ch === '&') { this.i += 1; return null }
    if (ch === '$') { this.i += 1; return null }
    if (ch === '~') { this.i += 1; return { t: 'run', text: ' ' } }
    if (ch === '\\') {
      const name = this.readCommand()
      if (!name) return null
      if (name === '\\') return { t: 'run', text: ' ; ' }
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
        const num = this.parseArg()
        const den = this.parseArg()
        return { t: 'frac', num, den }
      }
      if (name === 'sqrt') {
        this.skipSpaces()
        let deg = null
        if (this.peek() === '[') {
          this.i += 1
          const d = this.parseSeq(']')
          if (this.peek() === ']') this.i += 1
          deg = d
        }
        const e = this.parseArg()
        return { t: 'sqrt', deg, e }
      }
      if (name === 'text' || name === 'textrm' || name === 'mathrm' || name === 'mathbf' || name === 'mathit' || name === 'mathsf' || name === 'mathtt' || name === 'mathbb' || name === 'mathcal' || name === 'operatorname' || name === 'mbox' || name === 'textbf' || name === 'textit') {
        return { t: 'run', text: this.readRawGroup() }
      }
      if (ACCENTS[name]) {
        const e = this.parseArg()
        return { t: 'acc', chr: ACCENTS[name], e }
      }
      if (name === 'left' || name === 'right') {
        this.skipSpaces()
        let delim = ''
        if (this.peek() === '\\') {
          const d = this.readCommand()
          delim = d === '{' ? '{' : d === '}' ? '}' : d === '|' ? '‖' : (d === 'langle' ? '⟨' : d === 'rangle' ? '⟩' : '')
        } else {
          delim = this.peek() || ''
          this.i += 1
        }
        if (delim === '.') delim = ''
        return delim ? { t: 'run', text: delim } : null
      }
      // 大括号尺寸命令（\big \bigl \bigr \Big …）：忽略，后面的括号当普通字符即可
      if (name === 'big' || name === 'Big' || name === 'bigg' || name === 'Bigg' || name === 'bigl' || name === 'bigr' || name === 'Bigl' || name === 'Bigr' || name === 'biggl' || name === 'biggr' || name === 'Biggl' || name === 'Biggr' || name === 'bigm' || name === 'Bigm' || name === 'middle') return null
      if (SPACE_CMDS.has(name)) return { t: 'run', text: ' ' }
      // 大运算符（∫ ∑ ∏ …）不生成 m:nary：空的 m:nary 参数在 Word/WPS 里会显示成方框占位符。
      // 这里直接当普通符号输出，后面的上下标会按 sSub/sSup/sSubSup 附加到它上面。
      if (NARY[name]) return { t: 'run', text: NARY[name] }
      if (FUNCS.has(name)) return { t: 'run', text: name }
      if (SYMBOLS[name] !== undefined) return { t: 'run', text: SYMBOLS[name] }
      if (name === 'begin' || name === 'end') { this.skipSpaces(); if (this.peek() === '{') { this.readRawGroup() } ; return null }
      return { t: 'run', text: name }
    }
    let j = this.i
    let out = ''
    while (j < this.s.length) {
      const c = this.s[j]
      if (c === '\\' || c === '{' || c === '}' || c === '^' || c === '_' || c === '&' || c === '$' || c === '~') break
      out += c
      j += 1
    }
    if (j === this.i) { this.i += 1; return null }
    this.i = j
    out = out.replace(/\s+/g, '')
    if (!out) return null
    return { t: 'run', text: out, plain: true }
  }
}

function isEmptyNode(node) {
  if (!node) return true
  if (node.t === 'run') return String(node.text == null ? '' : node.text).trim() === ''
  if (node.t === 'group') return !(node.items || []).some((item) => !isEmptyNode(item))
  return false
}

function nodeXml(node) {
  if (!node) return ''
  switch (node.t) {
    case 'run': return runXml(node.text)
    case 'group': return (node.items || []).map(nodeXml).join('')
    case 'frac':
      // 空分子/空分母在 Word/WPS 里会显示成占位方框 —— 退化成一个普通分数/式，绝不输出空参数
      if (isEmptyNode(node.num) && isEmptyNode(node.den)) return ''
      if (isEmptyNode(node.den)) return nodeXml(node.num)
      if (isEmptyNode(node.num)) return nodeXml(node.den)
      return '<m:f><m:num>' + nodeXml(node.num) + '</m:num><m:den>' + nodeXml(node.den) + '</m:den></m:f>'
    case 'sqrt': {
      if (isEmptyNode(node.e)) return runXml('√')
      const hasDeg = !!(node.deg && (node.deg.items || []).length)
      return '<m:rad>' + (hasDeg ? '<m:radPr/>' : '<m:radPr><m:degHide m:val="1"/></m:radPr>') + '<m:deg>' + (hasDeg ? nodeXml(node.deg) : '') + '</m:deg><m:e>' + nodeXml(node.e) + '</m:e></m:rad>'
    }
    case 'sup': {
      if (isEmptyNode(node.sup)) return nodeXml(node.base)
      if (isEmptyNode(node.base)) return nodeXml(node.sup)
      return '<m:sSup><m:e>' + nodeXml(node.base) + '</m:e><m:sup>' + nodeXml(node.sup) + '</m:sup></m:sSup>'
    }
    case 'sub': {
      if (isEmptyNode(node.sub)) return nodeXml(node.base)
      if (isEmptyNode(node.base)) return nodeXml(node.sub)
      return '<m:sSub><m:e>' + nodeXml(node.base) + '</m:e><m:sub>' + nodeXml(node.sub) + '</m:sub></m:sSub>'
    }
    case 'subsup': {
      if (isEmptyNode(node.sub) && isEmptyNode(node.sup)) return nodeXml(node.base)
      if (isEmptyNode(node.sup)) return nodeXml({ t: 'sub', base: node.base, sub: node.sub })
      if (isEmptyNode(node.sub)) return nodeXml({ t: 'sup', base: node.base, sup: node.sup })
      if (isEmptyNode(node.base)) return nodeXml(node.sub) + nodeXml(node.sup)
      return '<m:sSubSup><m:e>' + nodeXml(node.base) + '</m:e><m:sub>' + nodeXml(node.sub) + '</m:sub><m:sup>' + nodeXml(node.sup) + '</m:sup></m:sSubSup>'
    }
    case 'acc': return '<m:acc><m:accPr><m:chr m:val="' + escXml(node.chr) + '"/></m:accPr><m:e>' + nodeXml(node.e) + '</m:e></m:acc>'
    case 'nary': {
      const hasSub = !!(node.sub && (node.sub.items || []).length)
      const hasSup = !!(node.sup && (node.sup.items || []).length)
      const props = '<m:chr m:val="' + escXml(node.chr) + '"/><m:limLoc m:val="subSup"/>' + (hasSub ? '' : '<m:subHide m:val="1"/>') + (hasSup ? '' : '<m:supHide m:val="1"/>')
      return '<m:nary><m:naryPr>' + props + '</m:naryPr><m:sub>' + (hasSub ? nodeXml(node.sub) : '') + '</m:sub><m:sup>' + (hasSup ? nodeXml(node.sup) : '') + '</m:sup><m:e></m:e></m:nary>'
    }
    default: return ''
  }
}

/** LaTeX → OMML。display=true 用独立公式（居中整行），否则行内公式。解析失败时退回纯文本 run。 */
export function latexToOmml(latex, display) {
  try {
    const parser = new Parser(latex)
    const tree = parser.parseSeq('')
    const inner = nodeXml(tree)
    if (!inner) return ''
    return display
      ? '<m:oMathPara><m:oMath>' + inner + '</m:oMath></m:oMathPara>'
      : '<m:oMath>' + inner + '</m:oMath>'
  } catch {
    return runXml(String(latex || ''))
  }
}
