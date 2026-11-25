'use strict'

const $ = id => document.getElementById(id)
const queryInput = $('query')
const launcherBar = $('launcher-bar')
const pluginBar = $('plugin-bar')
const pluginInput = $('plugin-input')
const panel = $('panel')
const groupsEl = $('groups')
const emptyEl = $('empty')
const toastEl = $('toast')
const attachChip = $('attach-chip')
const attachThumb = $('attach-thumb')
const attachIcon = $('attach-icon')
const attachLabel = $('attach-label')
const dropOverlay = $('drop-overlay')

const GRID_COLS = 8
const GLYPHS = {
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
  url: '↗'
}

let pluginOpen = false
let attachment = null
let navSections = [] // [{ kind: 'rows'|'grid', items: [...] }]
let flatItems = []   // [{ item, el, sectionIdx, idxInSection }]
let selectedIndex = 0
let busy = false
let refreshSeq = 0
let toastTimer = null

function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
}

function showToast(message, isError = false, ms = 2400) {
  clearTimeout(toastTimer)
  toastEl.textContent = message
  toastEl.classList.toggle('error', isError)
  toastEl.hidden = !message
  if (message) {
    panel.hidden = false
    syncHeight()
    if (ms > 0) {
      toastTimer = setTimeout(() => {
        toastEl.hidden = true
        toastEl.textContent = ''
        syncHeight()
      }, ms)
    }
  }
}

function syncHeight() {
  if (pluginOpen) return
  if (panel.hidden) {
    window.orbit.setHeight(56)
    return
  }
  const contentHeight = Math.min(600, Math.ceil(panel.scrollHeight) + 2)
  window.orbit.setHeight(56 + contentHeight)
}

function renderAttachmentChip() {
  if (!attachment) {
    attachChip.hidden = true
    attachThumb.hidden = true
    attachThumb.removeAttribute('src')
    return
  }
  attachChip.hidden = false
  if (attachment.type === 'img') {
    attachThumb.src = attachment.data
    attachThumb.hidden = false
    attachIcon.textContent = ''
    attachLabel.textContent = '剪贴板图片'
  } else if (attachment.type === 'files') {
    attachThumb.hidden = true
    attachIcon.textContent = attachment.data[0]?.isDirectory ? '📁' : '📄'
    attachLabel.textContent = attachment.data.length === 1
      ? attachment.data[0].name
      : `${attachment.data[0].name} 等 ${attachment.data.length} 项`
  } else if (attachment.type === 'text') {
    attachThumb.hidden = true
    attachIcon.textContent = '📝'
    attachLabel.textContent = `文本 (${attachment.data.length} 字)`
  }
}

function setAttachment(next) {
  attachment = next
  renderAttachmentChip()
  load()
}

function appendHighlighted(container, text, ranges) {
  if (!Array.isArray(ranges) || !ranges.length) {
    container.textContent = text
    return
  }
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) container.append(document.createTextNode(text.slice(cursor, start)))
    const mark = document.createElement('mark')
    mark.textContent = text.slice(start, end)
    container.append(mark)
    cursor = end
  }
  if (cursor < text.length) container.append(document.createTextNode(text.slice(cursor)))
}

function selectByIndex(nextIdx, scroll = true) {
  if (!flatItems.length) return
  flatItems[selectedIndex]?.el.classList.remove('selected')
  selectedIndex = (nextIdx + flatItems.length) % flatItems.length
  const target = flatItems[selectedIndex]
  target.el.classList.add('selected')
  if (scroll) target.el.scrollIntoView({ block: 'nearest' })
}

function buildGridCell(item, flatIdx) {
  const cell = document.createElement('div')
  cell.className = 'grid-cell'
  cell.title = item.hint ? `${item.label}\n${item.hint}` : item.label

  const iconBox = document.createElement('div')
  iconBox.className = 'cell-icon'
  if (item.iconUrl) {
    iconBox.classList.add('has-img')
    const img = document.createElement('img')
    img.src = item.iconUrl
    img.alt = ''
    img.decoding = 'async'
    img.addEventListener('error', () => {
      img.remove()
      iconBox.classList.remove('has-img')
      iconBox.textContent = GLYPHS[item.icon] || '▦'
    })
    iconBox.append(img)
  } else {
    iconBox.textContent = GLYPHS[item.icon] || '▦'
  }

  const label = document.createElement('div')
  label.className = 'cell-label'
  appendHighlighted(label, item.label, item.ranges)

  cell.append(iconBox, label)
  if (item.pinned) {
    const dot = document.createElement('span')
    dot.className = 'pin-dot'
    cell.append(dot)
  }

  cell.addEventListener('pointerenter', () => selectByIndex(flatIdx, false))
  cell.addEventListener('click', () => executeItem(item))
  cell.addEventListener('contextmenu', event => {
    event.preventDefault()
    window.orbit.showItemMenu(item)
  })
  return cell
}

function buildRow(item, flatIdx) {
  const row = document.createElement('div')
  row.className = 'result-row'

  const glyph = document.createElement('div')
  glyph.className = 'row-glyph'
  glyph.textContent = GLYPHS[item.icon] || '↗'

  const body = document.createElement('div')
  body.className = 'row-body'
  const title = document.createElement('div')
  title.className = 'row-title'
  title.textContent = item.label
  const hint = document.createElement('div')
  hint.className = 'row-hint'
  hint.textContent = item.hint || ''
  body.append(title, hint)

  const badge = document.createElement('span')
  badge.className = 'row-badge'
  badge.textContent = item.type === 'calc' ? '回车复制' : '回车打开'

  row.append(glyph, body, badge)
  row.addEventListener('pointerenter', () => selectByIndex(flatIdx, false))
  row.addEventListener('click', () => executeItem(item))
  return row
}

function renderSections(sections, emptyMessage = '') {
  groupsEl.replaceChildren()
  navSections = []
  flatItems = []

  for (const sec of sections) {
    if (!sec.items || !sec.items.length) continue
    const sectionIdx = navSections.length
    navSections.push({ kind: sec.kind, count: sec.items.length, start: flatItems.length })

    const groupEl = document.createElement('section')
    groupEl.className = 'group'
    if (sec.title) {
      const heading = document.createElement('div')
      heading.className = 'group-title'
      heading.textContent = sec.title
      groupEl.append(heading)
    }

    const container = document.createElement('div')
    container.className = sec.kind === 'rows' ? 'row-list' : 'icon-grid'

    sec.items.forEach((item, idxInSection) => {
      const flatIdx = flatItems.length
      const el = sec.kind === 'rows' ? buildRow(item, flatIdx) : buildGridCell(item, flatIdx)
      flatItems.push({ item, el, sectionIdx, idxInSection })
      container.append(el)
    })

    groupEl.append(container)
    groupsEl.append(groupEl)
  }

  selectedIndex = 0
  if (flatItems.length) {
    selectByIndex(0, false)
    emptyEl.hidden = true
    panel.hidden = false
  } else if (emptyMessage) {
    emptyEl.textContent = emptyMessage
    emptyEl.hidden = false
    panel.hidden = false
  } else {
    emptyEl.hidden = true
    panel.hidden = toastEl.hidden
  }

  requestAnimationFrame(syncHeight)
}

async function load() {
  if (pluginOpen) return
  const seq = ++refreshSeq
  const res = await window.orbit.search(queryInput.value, attachment)
  if (seq !== refreshSeq || !res || pluginOpen) return

  setTheme(res.dark)

  if (res.mode === 'home') {
    const sections = []
    if (res.pinned?.length) sections.push({ title: '已固定', kind: 'grid', items: res.pinned })
    if (res.recent?.length) sections.push({ title: '最近使用', kind: 'grid', items: res.recent })
    if (res.plugins?.length) sections.push({ title: '插件应用', kind: 'grid', items: res.plugins })
    renderSections(sections, '')
    return
  }

  const sections = []
  if (res.rows?.length) sections.push({ title: '', kind: 'rows', items: res.rows })
  if (res.best?.length) sections.push({ title: '最佳搜索结果', kind: 'grid', items: res.best })
  if (res.recommended?.length) sections.push({ title: '匹配推荐', kind: 'grid', items: res.recommended })
  renderSections(sections, sections.length ? '' : '没有匹配的结果')
}

async function executeItem(item) {
  if (!item || busy) return
  busy = true
  try {
    const payload = item.payload !== undefined
      ? item.payload
      : item.value !== undefined
        ? item.value
        : queryInput.value.trim()
    const outcome = await window.orbit.execute(item.id, payload)
    if (outcome?.message) showToast(outcome.message, false, 2400)
    if (item.type === 'action' || item.type === 'calc') await load()
  } catch (error) {
    showToast(String(error.message || error).replace(/^.*?Error:\s*/, ''), true, 3500)
  } finally {
    busy = false
  }
}

function moveVertical(direction) {
  if (!flatItems.length) return
  const current = flatItems[selectedIndex]
  const sec = navSections[current.sectionIdx]

  if (sec.kind === 'grid') {
    const targetInSec = current.idxInSection + direction * GRID_COLS
    if (targetInSec >= 0 && targetInSec < sec.count) {
      selectByIndex(sec.start + targetInSec)
      return
    }
    const nextSecIdx = current.sectionIdx + direction
    if (nextSecIdx >= 0 && nextSecIdx < navSections.length) {
      const nextSec = navSections[nextSecIdx]
      const col = current.idxInSection % GRID_COLS
      if (nextSec.kind === 'rows') {
        selectByIndex(direction > 0 ? nextSec.start : nextSec.start + nextSec.count - 1)
      } else if (direction > 0) {
        selectByIndex(nextSec.start + Math.min(col, nextSec.count - 1))
      } else {
        const lastRowStart = Math.floor((nextSec.count - 1) / GRID_COLS) * GRID_COLS
        selectByIndex(nextSec.start + Math.min(lastRowStart + col, nextSec.count - 1))
      }
      return
    }
  } else {
    selectByIndex(selectedIndex + direction)
  }
}

queryInput.addEventListener('input', () => load())

queryInput.addEventListener('keydown', event => {
  if (event.isComposing) return
  if (event.key === 'ArrowRight') {
    if (queryInput.selectionStart === queryInput.value.length && flatItems.length) {
      event.preventDefault()
      selectByIndex(selectedIndex + 1)
    }
  } else if (event.key === 'ArrowLeft') {
    if (queryInput.selectionStart === 0 && flatItems.length) {
      event.preventDefault()
      selectByIndex(selectedIndex - 1)
    }
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveVertical(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveVertical(-1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    if (flatItems[selectedIndex]) executeItem(flatItems[selectedIndex].item)
  } else if (event.key === 'Backspace' && !queryInput.value && attachment) {
    event.preventDefault()
    setAttachment(null)
  }
})

// Paste files / images / long text directly into search bar (signature uTools UX)
queryInput.addEventListener('paste', async event => {
  const pasted = await window.orbit.readPasteAttachment()
  if (!pasted) return
  if (pasted.type === 'files' || pasted.type === 'img' || pasted.type === 'text') {
    event.preventDefault()
    setAttachment(pasted)
  }
})

// Drag & Drop files onto Orbit
let dragDepth = 0
document.addEventListener('dragenter', event => {
  if (pluginOpen) return
  event.preventDefault()
  dragDepth += 1
  dropOverlay.hidden = false
})
document.addEventListener('dragover', event => {
  if (!pluginOpen) event.preventDefault()
})
document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) dropOverlay.hidden = true
})
document.addEventListener('drop', async event => {
  if (pluginOpen) return
  event.preventDefault()
  dragDepth = 0
  dropOverlay.hidden = true
  const rawFiles = [...(event.dataTransfer?.files || [])]
  const paths = rawFiles.map(f => window.orbit.getFilePath(f)).filter(Boolean)
  if (!paths.length) return
  const resolved = await window.orbit.resolveDroppedFiles(paths)
  if (resolved.length) setAttachment({ type: 'files', data: resolved })
})

$('attach-clear').addEventListener('click', () => {
  setAttachment(null)
  queryInput.focus()
})

$('brand-btn').addEventListener('click', () => window.orbit.openManager('plugins'))
$('plugin-exit').addEventListener('click', () => window.orbit.closePlugin())
$('plugin-detach').addEventListener('click', () => window.orbit.detachPlugin())
$('plugin-menu').addEventListener('click', () => window.orbit.showPluginMenu())

$('search-bar').addEventListener('dblclick', event => {
  if (pluginOpen && !event.target.closest('button, input')) {
    window.orbit.detachPlugin()
  }
})

pluginInput.addEventListener('input', () => window.orbit.pluginInput(pluginInput.value))
pluginInput.addEventListener('keydown', event => {
  if (event.key === 'Backspace' && !pluginInput.value && !event.isComposing) {
    event.preventDefault()
    window.orbit.closePlugin()
  }
})

document.addEventListener('keydown', event => {
  if (pluginOpen && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
    event.preventDefault()
    window.orbit.detachPlugin()
    return
  }
  if (event.key !== 'Escape') return
  if (pluginOpen) {
    window.orbit.closePlugin()
  } else if (attachment) {
    setAttachment(null)
    queryInput.focus()
  } else if (queryInput.value) {
    queryInput.value = ''
    load()
    queryInput.focus()
  } else {
    window.orbit.hide()
  }
})

window.orbit.onShow(info => {
  if (info && typeof info.dark === 'boolean') setTheme(info.dark)
  if (!pluginOpen) {
    load()
    queryInput.focus()
    queryInput.select()
  }
})

window.orbit.onTheme(dark => setTheme(dark))

window.orbit.onPlugin(info => {
  pluginOpen = Boolean(info)
  launcherBar.hidden = pluginOpen
  pluginBar.hidden = !pluginOpen
  panel.hidden = pluginOpen

  if (pluginOpen) {
    $('plugin-name').textContent = info.label || info.pluginName || ''
    const iconEl = $('plugin-icon')
    if (info.iconUrl) {
      iconEl.src = info.iconUrl
      iconEl.hidden = false
    } else {
      iconEl.hidden = true
      iconEl.removeAttribute('src')
    }
    pluginInput.hidden = typeof info.placeholder !== 'string'
    pluginInput.placeholder = info.placeholder || ''
    pluginInput.value = ''
    if (info.focus) pluginInput.focus()
  } else {
    queryInput.value = ''
    attachment = null
    renderAttachmentChip()
    load()
    queryInput.focus()
  }
})

window.orbit.onSubInputAction(action => {
  if (!action || !pluginOpen) return
  if (action.type === 'value') {
    pluginInput.value = action.text || ''
    window.orbit.pluginInput(pluginInput.value)
  } else if (action.type === 'focus') {
    pluginInput.focus()
  } else if (action.type === 'blur') {
    pluginInput.blur()
  } else if (action.type === 'select') {
    pluginInput.focus()
    pluginInput.select()
  }
})

window.orbit.onChange(() => { if (!pluginOpen) load() })
load().then(() => queryInput.focus()).catch(err => showToast(err.message, true, 4000))
