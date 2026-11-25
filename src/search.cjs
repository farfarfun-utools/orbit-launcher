'use strict'

const path = require('node:path')
const native = require('./native.cjs')

const MATH_CONSTANTS = Object.freeze({
  pi: Math.PI,
  e: Math.E
})

const MATH_FUNCTIONS = Object.freeze({
  abs: x => Math.abs(x),
  ceil: x => Math.ceil(x),
  cos: x => Math.cos(x),
  floor: x => Math.floor(x),
  ln: x => Math.log(x),
  log: (x, base) => (base === undefined ? Math.log10(x) : Math.log(x) / Math.log(base)),
  max: (...args) => Math.max(...args),
  min: (...args) => Math.min(...args),
  pow: (a, b) => Math.pow(a, b),
  round: (x, digits = 0) => {
    const factor = 10 ** Math.max(0, Math.min(12, Math.trunc(digits)))
    return Math.round(x * factor) / factor
  },
  sin: x => Math.sin(x),
  sqrt: x => Math.sqrt(x),
  tan: x => Math.tan(x)
})

function tokenizeMath(input) {
  const tokens = []
  let i = 0
  while (i < input.length) {
    const ch = input[i]
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (/[0-9.]/.test(ch)) {
      let end = i
      let hasDot = false
      let hasExp = false
      while (end < input.length) {
        const c = input[end]
        if (/[0-9]/.test(c)) {
          end += 1
        } else if (c === '.' && !hasDot && !hasExp) {
          hasDot = true
          end += 1
        } else if ((c === 'e' || c === 'E') && !hasExp && end > i) {
          hasExp = true
          end += 1
          if (input[end] === '+' || input[end] === '-') end += 1
        } else {
          break
        }
      }
      const raw = input.slice(i, end)
      const value = Number(raw)
      if (!Number.isFinite(value)) return null
      tokens.push({ type: 'number', value })
      i = end
      continue
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let end = i
      while (end < input.length && /[a-zA-Z0-9_]/.test(input[end])) end += 1
      tokens.push({ type: 'ident', value: input.slice(i, end).toLowerCase() })
      i = end
      continue
    }
    if (ch === '*' && input[i + 1] === '*') {
      tokens.push({ type: 'op', value: '^' })
      i += 2
      continue
    }
    if ('+-*/%^(),'.includes(ch)) {
      tokens.push({ type: ch === '(' || ch === ')' || ch === ',' ? ch : 'op', value: ch })
      i += 1
      continue
    }
    return null
  }
  return tokens
}

function formatMathResult(value) {
  if (!Number.isFinite(value)) return null
  const cleaned = Object.is(value, -0) || Math.abs(value) < 1e-15 ? 0 : Number(value.toPrecision(12))
  if (Math.abs(cleaned) >= 1e15 || (cleaned !== 0 && Math.abs(cleaned) < 1e-9)) {
    return cleaned.toExponential(6).replace(/\.?0+e/, 'e')
  }
  return String(cleaned)
}

function evaluateMath(raw) {
  if (typeof raw !== 'string') return null
  const input = raw.trim()
  if (input.length < 2 || input.length > 200) return null
  if (!/[+\-*/%^()]/.test(input) && !/^[a-z]+\s*\(/i.test(input)) return null

  const tokens = tokenizeMath(input)
  if (!tokens || !tokens.length) return null
  const hasOperatorOrCall = tokens.some(token => token.type === 'op' || token.type === 'ident')
  if (!hasOperatorOrCall) return null

  let pos = 0
  let depth = 0
  const peek = () => tokens[pos]
  const consume = () => tokens[pos++]

  function parseExpression() {
    let left = parseTerm()
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value
      const right = parseTerm()
      left = op === '+' ? left + right : left - right
    }
    return left
  }

  function parseTerm() {
    let left = parsePower()
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value
      const right = parsePower()
      if (op === '*') left *= right
      else if (op === '/') {
        if (right === 0) throw new Error('division by zero')
        left /= right
      } else {
        if (right === 0) throw new Error('modulo by zero')
        left %= right
      }
    }
    return left
  }

  function parsePower() {
    let base = parseUnary()
    if (peek()?.type === 'op' && peek().value === '^') {
      consume()
      const exp = parsePower()
      base = Math.pow(base, exp)
    }
    return base
  }

  function parseUnary() {
    if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value
      const operand = parseUnary()
      return op === '-' ? -operand : operand
    }
    return parsePrimary()
  }

  function parsePrimary() {
    if (++depth > 64) throw new Error('expression too deep')
    try {
      const token = peek()
      if (!token) throw new Error('unexpected end')
      if (token.type === 'number') {
        consume()
        return token.value
      }
      if (token.type === 'ident') {
        consume()
        if (peek()?.type === '(') {
          const fn = MATH_FUNCTIONS[token.value]
          if (!fn) throw new Error(`unknown function: ${token.value}`)
          consume()
          const args = []
          if (peek()?.type !== ')') {
            args.push(parseExpression())
            while (peek()?.type === ',') {
              consume()
              args.push(parseExpression())
            }
          }
          if (peek()?.type !== ')') throw new Error('expected )')
          consume()
          if (!args.length) throw new Error('missing arguments')
          return fn(...args)
        }
        if (Object.hasOwn(MATH_CONSTANTS, token.value)) {
          return MATH_CONSTANTS[token.value]
        }
        throw new Error(`unknown identifier: ${token.value}`)
      }
      if (token.type === '(') {
        consume()
        const value = parseExpression()
        if (peek()?.type !== ')') throw new Error('expected )')
        consume()
        return value
      }
      throw new Error('unexpected token')
    } finally {
      depth -= 1
    }
  }

  try {
    const value = parseExpression()
    if (pos !== tokens.length) return null
    const formatted = formatMathResult(value)
    if (!formatted || formatted === input) return null
    return { expression: input, value, formatted }
  } catch {
    return null
  }
}

function isWordBoundary(text, index) {
  if (index === 0) return true
  const prev = text[index - 1]
  return /[\s\-_./:()[\]]/.test(prev)
}

function matchText(target, term) {
  if (typeof target !== 'string' || typeof term !== 'string' || !target || !term) return null
  if (native.available) {
    return native.matchTextWithPinyin(target, term)
  }
  const lower = target.toLocaleLowerCase()
  const idx = lower.indexOf(term)
  if (idx !== -1) {
    let score = 60
    if (lower === term) score = 120
    else if (idx === 0) score = 100
    else if (isWordBoundary(lower, idx)) score = 85
    return { score, ranges: [[idx, idx + term.length]] }
  }
  if (term.length < 2) return null

  const positions = []
  let cursor = 0
  for (let i = 0; i < term.length; i += 1) {
    const found = lower.indexOf(term[i], cursor)
    if (found === -1) return null
    positions.push(found)
    cursor = found + 1
  }

  let consecutive = 0
  let boundaries = 0
  for (let i = 0; i < positions.length; i += 1) {
    if (i > 0 && positions[i] === positions[i - 1] + 1) consecutive += 1
    if (isWordBoundary(lower, positions[i])) boundaries += 1
  }
  const span = positions[positions.length - 1] - positions[0] + 1
  const density = term.length / span
  if (density < 0.28 && boundaries < Math.ceil(term.length * 0.5)) return null

  const ranges = []
  for (const p of positions) {
    const prev = ranges[ranges.length - 1]
    if (prev && prev[1] === p) prev[1] = p + 1
    else ranges.push([p, p + 1])
  }
  const score = Math.round(25 + consecutive * 6 + boundaries * 8 + density * 20)
  return { score, ranges }
}

function mergeRanges(ranges) {
  if (!ranges.length) return []
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const merged = [sorted[0].slice()]
  for (let i = 1; i < sorted.length; i += 1) {
    const last = merged[merged.length - 1]
    const current = sorted[i]
    if (current[0] <= last[1]) last[1] = Math.max(last[1], current[1])
    else merged.push(current.slice())
  }
  return merged
}

function frecencyScore(entryUsage, now = Date.now()) {
  if (!entryUsage || !entryUsage.count) return 0
  const ageHours = Math.max(0, (now - (entryUsage.lastUsed || 0)) / 3_600_000)
  const recency = ageHours < 1 ? 1.5 : ageHours < 24 ? 1.2 : ageHours < 168 ? 1.0 : 0.7
  return Math.min(45, Math.round(Math.log2(entryUsage.count + 1) * 14 * recency))
}

function scoreEntry(item, terms, usageMap, now = Date.now()) {
  if (!terms.length) {
    return { matched: true, score: frecencyScore(usageMap?.[item.id], now), ranges: [] }
  }

  let total = 0
  const labelRanges = []
  const keywords = Array.isArray(item.keywords) ? item.keywords : []
  const hint = typeof item.hint === 'string' ? item.hint : ''

  for (const term of terms) {
    const labelHit = matchText(item.label || '', term)
    let bestScore = labelHit ? labelHit.score : 0
    if (labelHit) labelRanges.push(...labelHit.ranges)

    for (const kw of keywords) {
      if (typeof kw !== 'string' || !kw) continue
      const hit = matchText(kw, term)
      if (hit) bestScore = Math.max(bestScore, Math.round(hit.score * 0.65))
    }
    if (hint) {
      const hit = matchText(hint, term)
      if (hit) bestScore = Math.max(bestScore, Math.round(hit.score * 0.5))
    }

    if (!bestScore) return { matched: false, score: 0, ranges: [] }
    total += bestScore
  }

  const boost = frecencyScore(usageMap?.[item.id], now)
  const typeBonus = item.type === 'plugin' ? 8 : item.type === 'app' ? 4 : 0
  return { matched: true, score: total + boost + typeBonus, ranges: mergeRanges(labelRanges) }
}

function compileRegex(raw) {
  if (typeof raw !== 'string') return null
  const lastSlash = raw.lastIndexOf('/')
  if (lastSlash <= 0 || !raw.startsWith('/')) return null
  try {
    return new RegExp(raw.slice(1, lastSlash), raw.slice(lastSlash + 1))
  } catch {
    return null
  }
}

function matchFilesCondition(matcher, files) {
  if (!Array.isArray(files) || !files.length) return false
  if (files.length < matcher.minLength || files.length > matcher.maxLength) return false
  const regex = matcher.match ? compileRegex(matcher.match) : null
  const exts = Array.isArray(matcher.extensions) && matcher.extensions.length ? new Set(matcher.extensions) : null

  return files.every(file => {
    if (matcher.fileType === 'file' && !file.isFile) return false
    if (matcher.fileType === 'directory' && !file.isDirectory) return false
    const name = file.name || path.basename(file.path || '')
    if (exts) {
      const ext = path.extname(name).toLowerCase().replace(/^\./, '')
      if (!exts.has(ext)) return false
    }
    if (regex && !regex.test(name) && !regex.test(file.path || '')) return false
    return true
  })
}

function matchWindowCondition(matcher, activeWindow) {
  if (!activeWindow || (!activeWindow.app && !activeWindow.title)) return false
  const appLower = String(activeWindow.app || '').toLowerCase()
  const titleStr = String(activeWindow.title || '')
  if (Array.isArray(matcher.app) && matcher.app.length) {
    const matchedApp = matcher.app.some(a => {
      const bare = a.replace(/\.(app|exe)$/i, '')
      return appLower === a || appLower === bare || appLower.includes(bare) || titleStr.toLowerCase().includes(bare)
    })
    if (!matchedApp) return false
  }
  if (matcher.title) {
    const re = compileRegex(matcher.title)
    if (!re || !re.test(titleStr)) return false
  }
  return true
}

function matchPluginMatchers(matchers, rawQuery, attachment = null, activeWindow = null) {
  if (!Array.isArray(matchers) || !matchers.length) return []
  const hits = []

  // Window context matchers (when active OS window matches e.g. VS Code / Chrome / Finder)
  if (!attachment && activeWindow && (activeWindow.app || activeWindow.title)) {
    const queryTerms = typeof rawQuery === 'string' ? rawQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean) : []
    for (const item of matchers) {
      if (item.matchType !== 'window') continue
      if (!matchWindowCondition(item, activeWindow)) continue
      if (queryTerms.length) {
        const text = `${item.label} ${item.pluginName}`.toLocaleLowerCase()
        if (!queryTerms.every(t => text.includes(t) || Boolean(matchText(text, t)))) continue
      }
      hits.push({
        id: item.id,
        type: 'plugin',
        icon: 'plugin',
        iconUrl: item.iconUrl || null,
        label: item.label,
        hint: `${item.pluginName} · 适配当前窗口 (${activeWindow.app || activeWindow.title.slice(0, 24)})`,
        matchType: 'window',
        payload: { app: activeWindow.app || '', title: activeWindow.title || '' },
        score: 140
      })
    }
  }

  // Attachment mode: files or img or long text
  if (attachment && attachment.type === 'files' && Array.isArray(attachment.data) && attachment.data.length) {
    const queryTerms = typeof rawQuery === 'string' ? rawQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean) : []
    for (const item of matchers) {
      if (item.matchType !== 'files') continue
      if (!matchFilesCondition(item, attachment.data)) continue
      if (queryTerms.length) {
        const text = `${item.label} ${item.pluginName}`.toLocaleLowerCase()
        if (!queryTerms.every(t => text.includes(t))) continue
      }
      hits.push({
        id: item.id,
        type: 'plugin',
        icon: 'plugin',
        iconUrl: item.iconUrl || null,
        label: item.label,
        hint: `${item.pluginName} · 处理 ${attachment.data.length} 个文件`,
        matchType: 'files',
        payload: attachment.data,
        score: 160
      })
    }
    return hits
  }

  if (attachment && attachment.type === 'img' && typeof attachment.data === 'string') {
    const queryTerms = typeof rawQuery === 'string' ? rawQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean) : []
    for (const item of matchers) {
      if (item.matchType !== 'img') continue
      if (queryTerms.length) {
        const text = `${item.label} ${item.pluginName}`.toLocaleLowerCase()
        if (!queryTerms.every(t => text.includes(t))) continue
      }
      hits.push({
        id: item.id,
        type: 'plugin',
        icon: 'plugin',
        iconUrl: item.iconUrl || null,
        label: item.label,
        hint: `${item.pluginName} · 处理图片`,
        matchType: 'img',
        payload: attachment.data,
        score: 160
      })
    }
    return hits
  }

  const effectiveText = attachment && attachment.type === 'text' && typeof attachment.data === 'string'
    ? attachment.data
    : typeof rawQuery === 'string'
      ? rawQuery.trim()
      : ''

  if (!effectiveText) return hits

  for (const item of matchers) {
    if (item.matchType !== 'regex' && item.matchType !== 'over') continue
    if (effectiveText.length < item.minLength || effectiveText.length > item.maxLength) continue
    if (item.matchType === 'regex') {
      const regex = compileRegex(item.match)
      if (!regex || !regex.test(effectiveText)) continue
      hits.push({
        id: item.id,
        type: 'plugin',
        icon: 'plugin',
        iconUrl: item.iconUrl || null,
        label: item.label,
        hint: `${item.pluginName} · 匹配输入文本`,
        matchType: 'regex',
        payload: effectiveText,
        score: 145
      })
    } else if (item.matchType === 'over') {
      if (item.exclude) {
        const excludeRe = compileRegex(item.exclude)
        if (excludeRe && excludeRe.test(effectiveText)) continue
      }
      hits.push({
        id: item.id,
        type: 'plugin',
        icon: 'plugin',
        iconUrl: item.iconUrl || null,
        label: item.label,
        hint: `${item.pluginName} · 发送当前文本`,
        matchType: 'over',
        payload: effectiveText,
        score: 55
      })
    }
  }
  return hits
}

function filterAndRankEntries({ entries, matchers = [], query = '', attachment = null, activeWindow = null, filter = 'all', usage = {}, now = Date.now(), urlCheck, bareUrlCheck }) {
  const trimmed = query.trim()

  if (attachment && (attachment.type === 'files' || attachment.type === 'img')) {
    const matcherHits = matchPluginMatchers(matchers, trimmed, attachment, activeWindow)
    return matcherHits.map(({ score: _s, ...rest }) => ({ ...rest, ranges: [] }))
  }

  const terms = trimmed.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const scored = []

  entries.forEach((item, originalIndex) => {
    const filterAllows = filter === 'all' || filter === item.type
    if (!filterAllows) return
    const result = scoreEntry(item, terms, usage, now)
    if (!result.matched) return
    scored.push({
      ...item,
      ranges: result.ranges,
      _score: result.score,
      _order: originalIndex
    })
  })

  if (terms.length) {
    scored.sort((a, b) => b._score - a._score || a._order - b._order)
  }

  const dynamic = []

  if (filter === 'all' && trimmed) {
    const math = evaluateMath(trimmed)
    if (math) {
      dynamic.push({
        id: 'calc',
        type: 'calc',
        icon: 'calc',
        label: `= ${math.formatted}`,
        hint: `${math.expression} · 按回车复制结果`,
        value: math.formatted,
        ranges: [],
        _score: 210
      })
    }

    const explicitUrl = urlCheck ? urlCheck(trimmed) : (/^https?:\/\/\S+$/i.test(trimmed) ? trimmed : null)
    const bareUrl = !explicitUrl && bareUrlCheck ? bareUrlCheck(trimmed) : null
    const targetUrl = explicitUrl || bareUrl
    if (targetUrl) {
      dynamic.push({
        id: 'url',
        type: 'url',
        icon: 'url',
        label: targetUrl,
        hint: '在默认浏览器中打开',
        value: targetUrl,
        ranges: [],
        _score: explicitUrl ? 195 : 130
      })
    }
  }

  if ((filter === 'all' || filter === 'plugin') && (trimmed || attachment?.type === 'text' || activeWindow)) {
    const matcherHits = matchPluginMatchers(matchers, trimmed, attachment, activeWindow)
    for (const hit of matcherHits) {
      dynamic.push({ ...hit, _score: hit.score, ranges: [] })
    }
  }

  const combined = [...dynamic, ...scored]
  if ((terms.length || attachment?.type === 'text') && dynamic.length) {
    combined.sort((a, b) => (b._score || 0) - (a._score || 0) || (a._order ?? -1) - (b._order ?? -1))
  }

  return combined.map(({ _score, _order, score, ...rest }) => rest)
}

module.exports = {
  evaluateMath,
  filterAndRankEntries,
  formatMathResult,
  frecencyScore,
  matchFilesCondition,
  matchPluginMatchers,
  matchText,
  matchWindowCondition,
  scoreEntry
}
