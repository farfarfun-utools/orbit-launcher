'use strict'

const { evaluateMath, matchPluginMatchers } = require('./search.cjs')

const ACTION_GLYPHS = Object.freeze({
  app: '▦',
  calc: '=',
  clipboard: '▤',
  folder: '📁',
  lock: '🔒',
  network: '🌐',
  plugin: '◇',
  plus: '+',
  refresh: '↻',
  search: '⌕',
  settings: '⚙',
  url: '↗',
  clear: '🧹',
  super: '⚡',
  localopen: '📌',
  terminal: '⌘',
  copy: '📋'
})

function buildSuperPanelPayload({
  dark = false,
  context = {},
  entries = [],
  matchers = [],
  pinnedIds = [],
  urlCheck,
  bareUrlCheck
}) {
  const sections = []
  const byId = new Map(entries.map(e => [e.id, e]))

  // 1. Context-matched plugins (files / img / regex / over)
  const attachment = context.type === 'files' || context.type === 'img' || context.type === 'text'
    ? { type: context.type, data: context.data }
    : null
  const matched = attachment
    ? matchPluginMatchers(matchers, '', attachment).slice(0, 12)
    : []

  if (matched.length) {
    sections.push({
      title: '匹配插件',
      items: matched.map(m => ({
        kind: 'matcher',
        id: m.id,
        label: m.label,
        hint: m.hint,
        iconUrl: m.iconUrl || null,
        glyph: '◇',
        payload: m.payload
      }))
    })
  }

  // 2. Context quick actions (calculator / URL / search / localopen / folder / copy)
  const quickItems = []
  if (context.type === 'text' && typeof context.data === 'string' && context.data.trim()) {
    const text = context.data.trim()
    const math = evaluateMath(text)
    if (math) {
      quickItems.push({
        kind: 'copy-text',
        id: 'sp:calc',
        label: `= ${math.formatted}`,
        hint: `复制计算结果：${math.expression}`,
        glyph: '=',
        payload: math.formatted
      })
    }
    const url = (urlCheck ? urlCheck(text) : null) || (bareUrlCheck ? bareUrlCheck(text) : null)
    if (url) {
      quickItems.push({
        kind: 'open-url',
        id: 'sp:open-url',
        label: '打开网址',
        hint: url,
        glyph: '↗',
        payload: url
      })
    }
    quickItems.push({
      kind: 'open-url',
      id: 'sp:bing',
      label: '必应搜索',
      hint: `搜索「${text.slice(0, 40)}」`,
      glyph: '⌕',
      payload: `https://www.bing.com/search?q=${encodeURIComponent(text.slice(0, 160))}`
    })
    quickItems.push({
      kind: 'open-url',
      id: 'sp:google',
      label: 'Google 搜索',
      hint: `搜索「${text.slice(0, 40)}」`,
      glyph: '⌕',
      payload: `https://www.google.com/search?q=${encodeURIComponent(text.slice(0, 160))}`
    })
    quickItems.push({
      kind: 'open-launcher',
      id: 'sp:to-launcher',
      label: '发送到主框',
      hint: '带当前文本打开 Orbit 主搜索框',
      glyph: '⚡',
      payload: text
    })
  }

  if (context.type === 'files' && Array.isArray(context.data) && context.data.length) {
    const first = context.data[0]
    quickItems.push({
      kind: 'add-localopen',
      id: 'sp:add-localopen',
      label: '加入本地启动',
      hint: first.path,
      glyph: '📌',
      payload: first.path
    })
    quickItems.push({
      kind: 'reveal-path',
      id: 'sp:reveal',
      label: '打开所在目录',
      hint: first.path,
      glyph: '📁',
      payload: first.path
    })
    quickItems.push({
      kind: 'copy-text',
      id: 'sp:copy-path',
      label: '复制路径',
      hint: context.data.map(f => f.path).join('\n'),
      glyph: '📋',
      payload: context.data.map(f => f.path).join('\n')
    })
  }

  if (context.folderPath) {
    quickItems.push({
      kind: 'copy-text',
      id: 'sp:copy-folder',
      label: '复制当前路径',
      hint: context.folderPath,
      glyph: '📁',
      payload: context.folderPath
    })
    quickItems.push({
      kind: 'add-localopen',
      id: 'sp:pin-folder',
      label: '目录加入启动',
      hint: context.folderPath,
      glyph: '📌',
      payload: context.folderPath
    })
  }

  if (context.browserUrl) {
    quickItems.push({
      kind: 'copy-text',
      id: 'sp:copy-url',
      label: '复制当前网址',
      hint: context.browserUrl,
      glyph: '↗',
      payload: context.browserUrl
    })
  }

  if (quickItems.length) {
    sections.push({ title: '上下文快捷操作', items: quickItems.slice(0, 8) })
  }

  // 3. Pinned Super Panel entries (fallback to helpful defaults if user hasn't pinned any yet)
  let pinnedEntries = pinnedIds.map(id => byId.get(id)).filter(Boolean)
  if (!pinnedEntries.length) {
    const defaultIds = [
      'native:clear',
      'action:import-file',
      'native:ip',
      'native:lock'
    ]
    const builtinPlugins = entries.filter(e => e.type === 'plugin').slice(0, 4)
    const defaults = defaultIds.map(id => byId.get(id)).filter(Boolean)
    pinnedEntries = [...builtinPlugins, ...defaults]
  }

  if (pinnedEntries.length) {
    sections.push({
      title: pinnedIds.length ? '已固定到超级面板' : '常用快捷功能',
      items: pinnedEntries.slice(0, 12).map(item => ({
        kind: 'entry',
        id: item.id,
        label: item.label,
        hint: item.hint || '',
        iconUrl: item.iconUrl || null,
        glyph: ACTION_GLYPHS[item.icon] || '◇'
      }))
    })
  }

  return {
    dark: Boolean(dark),
    context,
    sections
  }
}

module.exports = {
  ACTION_GLYPHS,
  buildSuperPanelPayload
}
