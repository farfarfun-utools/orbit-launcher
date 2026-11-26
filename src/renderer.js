'use strict'

const $ = id => document.getElementById(id)
const queryInput = $('query')
const launcherBar = $('launcher-bar')
const pluginBar = $('plugin-bar')
const pluginInput = $('plugin-input')
const avatarBtn = $('avatar-btn')
const pluginEnteredBtn = $('plugin-entered-btn')
const enteredLogo = $('entered-logo')
const panel = $('panel')
const groupsEl = $('groups')
const emptyEl = $('empty')
const toastEl = $('toast')
const dropOverlay = $('drop-overlay')

const GRID_COLS = 8
// Refined uTools 8.0.2 native icon language: airy free-form glyphs & soft gradient circles (no harsh flat neon boxes)
const SVG_ICONS = {
  search: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38BDF8"/><stop offset="100%" stop-color="#1276C5"/></linearGradient></defs><circle cx="17.5" cy="17.5" r="10.5" fill="none" stroke="url(#g)" stroke-width="3.6"/><line x1="25.2" y1="25.2" x2="34" y2="34" stroke="url(#g)" stroke-width="3.8" stroke-linecap="round"/></svg>'),
  settings: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3A3C42"/><stop offset="100%" stop-color="#1F2024"/></linearGradient></defs><circle cx="20" cy="20" r="18" fill="url(#g)"/><path d="M14.5 11.5h11l5.5 8.5-5.5 8.5h-11L9 20z" fill="none" stroke="#F4F4F5" stroke-width="2.5" stroke-linejoin="round"/><circle cx="20" cy="20" r="4" fill="none" stroke="#F4F4F5" stroke-width="2.5"/></svg>'),
  clipboard: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#34D399"/><stop offset="100%" stop-color="#0F9D8A"/></linearGradient></defs><rect x="8" y="8" width="24" height="28" rx="4.5" fill="url(#g)"/><rect x="14" y="4.5" width="12" height="6" rx="2.5" fill="#E2E8F0"/><path d="M13.5 17.5h13M13.5 23h13M13.5 28.5h8.5" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity="0.92"/></svg>'),
  plus: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#34D399"/><stop offset="100%" stop-color="#16A34A"/></linearGradient></defs><circle cx="20" cy="20" r="17.5" fill="url(#g)"/><path d="M20 12v16M12 20h16" stroke="#fff" stroke-width="3" stroke-linecap="round"/></svg>'),
  folder: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#60B5FF"/><stop offset="100%" stop-color="#257FE6"/></linearGradient></defs><path d="M5 12.5A3.5 3.5 0 0 1 8.5 9h7.8l3 3.2h12.2A3.5 3.5 0 0 1 35 15.7v15.8A3.5 3.5 0 0 1 31.5 35h-23A3.5 3.5 0 0 1 5 31.5z" fill="url(#g)"/><path d="M5 15.5h30" stroke="#fff" stroke-opacity="0.32" stroke-width="1.2"/></svg>'),
  refresh: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#60A5FA"/><stop offset="100%" stop-color="#3B82F6"/></linearGradient></defs><path d="M31.5 20a11.5 11.5 0 1 1-3.3-8.1M31.5 7.5v7h-7" fill="none" stroke="url(#g)" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
  network: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38BDF8"/><stop offset="100%" stop-color="#0284C7"/></linearGradient></defs><circle cx="20" cy="20" r="14.5" fill="none" stroke="url(#g)" stroke-width="2.6"/><ellipse cx="20" cy="20" rx="6.8" ry="14.5" fill="none" stroke="url(#g)" stroke-width="2.2"/><path d="M6 20h28M8.5 13h23M8.5 27h23" stroke="url(#g)" stroke-width="2"/></svg>'),
  lock: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#8B93A3"/><stop offset="100%" stop-color="#585E6B"/></linearGradient></defs><path d="M13.5 17.5V13a6.5 6.5 0 0 1 13 0v4.5" fill="none" stroke="#7A8190" stroke-width="3.2" stroke-linecap="round"/><rect x="8.5" y="17" width="23" height="17.5" rx="4.5" fill="url(#g)"/><circle cx="20" cy="25" r="2.2" fill="#fff"/></svg>'),
  calc: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FBBF24"/><stop offset="100%" stop-color="#EA580C"/></linearGradient></defs><circle cx="20" cy="20" r="17.5" fill="url(#g)"/><path d="M12.5 16h15M12.5 24h15" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/></svg>'),
  url: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38BDF8"/><stop offset="100%" stop-color="#2563EB"/></linearGradient></defs><circle cx="20" cy="20" r="17.5" fill="url(#g)"/><path d="M14.5 25.5L25.5 14.5M17 14.5h8.5V23" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
  plugin: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#8B7DF8"/><stop offset="100%" stop-color="#299EF9"/></linearGradient></defs><circle cx="20" cy="20" r="18" fill="url(#g)"/><path d="M20 9.5l9.5 5.2v10.6L20 30.5l-9.5-5.2V14.7z" fill="none" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/><path d="M10.8 14.9L20 20l9.2-5.1M20 20v10.4" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>'),
  clear: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#8A8E99"/><stop offset="100%" stop-color="#60636D"/></linearGradient></defs><path d="M20 5.5a3.5 3.5 0 0 1 3.5 3.5v3.5h6.5a3.2 3.2 0 0 1 0 6.4H10a3.2 3.2 0 0 1 0-6.4h6.5V9A3.5 3.5 0 0 1 20 5.5z" fill="url(#g)"/><path d="M10.5 21.8h19.8c0 5.2-1.8 10.6-5.2 13.7H7.2c2.2-3.3 3.3-8.2 3.3-13.7z" fill="url(#g)"/></svg>'),
  super: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FBBF24"/><stop offset="100%" stop-color="#F97316"/></linearGradient></defs><path d="M22.5 5L9.5 22.5h9L16.5 35l14-18.5h-9.2z" fill="url(#g)" stroke="url(#g)" stroke-width="1.2" stroke-linejoin="round"/></svg>'),
  localopen: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#5EB6FF"/><stop offset="100%" stop-color="#1E88E5"/></linearGradient></defs><path d="M5 12.5A3.5 3.5 0 0 1 8.5 9h7.8l3 3.2h12.2A3.5 3.5 0 0 1 35 15.7v15.8A3.5 3.5 0 0 1 31.5 35h-23A3.5 3.5 0 0 1 5 31.5z" fill="url(#g)"/><path d="M16.5 26.5l7.5-7.5M18.5 19H24v5.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
  capture: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38BDF8"/><stop offset="100%" stop-color="#1D8FE1"/></linearGradient></defs><path d="M11 6v21a3 3 0 0 0 3 3h20M6 11h21a3 3 0 0 1 3 3v20" fill="none" stroke="url(#g)" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
  colorpick: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop offset="0%" stop-color="#F27968"/><stop offset="55%" stop-color="#9A7276"/><stop offset="100%" stop-color="#656871"/></linearGradient></defs><path d="M22.2 12.4l5.4 5.4-14.2 14.2a3.8 3.8 0 0 1-5.4-5.4z" fill="url(#g)"/><path d="M21 9.5l9.5 9.5M26.8 10.2l3-3a3.2 3.2 0 1 1 4.5 4.5l-3 3" fill="none" stroke="#656871" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/></svg>')
}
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
let navSections = []
let flatItems = []
let selectedIndex = 0
let busy = false
let refreshSeq = 0
let toastTimer = null
let expandedGroups = new Set()
let inputHistory = []
let historyCursor = -1
let lastBaseSections = []
let mainPushGroups = new Map()

function setTheme(dark, acrylic) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  if (typeof acrylic === 'boolean') {
    document.documentElement.dataset.acrylic = acrylic ? 'true' : 'false'
  }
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
  const toastH = toastEl.hidden ? 0 : toastEl.offsetHeight + 12
  const emptyH = emptyEl.hidden ? 0 : emptyEl.offsetHeight
  const contentHeight = Math.min(600, Math.ceil(groupsEl.offsetHeight + toastH + emptyH + 6))
  window.orbit.setHeight(56 + contentHeight)
}

function renderAttachmentChip() {
  $('attach-files').hidden = true
  $('attach-img').hidden = true
  $('attach-text').hidden = true

  if (!attachment) return
  if (attachment.type === 'files' && attachment.data?.length) {
    $('attach-files').hidden = false
    $('attach-file-glyph').textContent = attachment.data[0].isDirectory ? '📁' : '📄'
    $('attach-file-name').textContent = attachment.data[0].name
    const countEl = $('attach-file-count')
    if (attachment.data.length > 1) {
      countEl.textContent = String(attachment.data.length)
      countEl.hidden = false
    } else {
      countEl.hidden = true
    }
  } else if (attachment.type === 'img') {
    $('attach-thumb').src = attachment.data
    $('attach-img').hidden = false
  } else if (attachment.type === 'text') {
    const clean = attachment.data.replace(/\r?\n/g, ' ↵ ')
    $('attach-text-preview').textContent = clean.length > 26 ? `${clean.slice(0, 14)} … ${clean.slice(-10)}` : clean
    $('attach-text').hidden = false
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
    const span = document.createElement('span')
    span.className = 'match'
    span.textContent = text.slice(start, end)
    container.append(span)
    cursor = end
  }
  if (cursor < text.length) container.append(document.createTextNode(text.slice(cursor)))
}

function selectByIndex(nextIdx, scroll = true) {
  if (!flatItems.length) return
  flatItems[selectedIndex]?.el.classList.remove('actived-item')
  selectedIndex = (nextIdx + flatItems.length) % flatItems.length
  const target = flatItems[selectedIndex]
  target.el.classList.add('actived-item')
  if (scroll) target.el.scrollIntoView({ block: 'nearest' })
}

function createIconNode(item) {
  const src = item.iconUrl || SVG_ICONS[item.icon]
  if (src) {
    const img = document.createElement('img')
    img.src = src
    img.alt = ''
    img.decoding = 'async'
    img.addEventListener('error', () => {
      const box = document.createElement('span')
      box.className = 'glyph-box'
      box.textContent = GLYPHS[item.icon] || '▦'
      img.replaceWith(box)
    })
    return img
  }
  const box = document.createElement('span')
  box.className = 'glyph-box'
  box.textContent = GLYPHS[item.icon] || '▦'
  return box
}

let draggedPinnedId = null

function buildCell(item, flatIdx, groupKey = '') {
  const cell = document.createElement('div')
  cell.className = 'cell-item'
  cell.title = item.hint ? `${item.label}\n${item.hint}` : item.label

  const iconWrap = document.createElement('div')
  iconWrap.className = 'cell-icon-wrap'
  iconWrap.append(createIconNode(item))

  if (flatIdx < 9) {
    const idx = document.createElement('div')
    idx.className = 'idx-badge'
    const num = document.createElement('span')
    num.textContent = String(flatIdx + 1)
    idx.append(num)
    iconWrap.append(idx)
  }

  const label = document.createElement('span')
  label.className = 'cell-text'
  appendHighlighted(label, item.label, item.ranges)

  cell.append(iconWrap, label)

  // uTools 8.0.2 drag-to-reorder inside Pinned home grid
  if (groupKey === 'pinned') {
    cell.draggable = true
    cell.addEventListener('dragstart', e => {
      draggedPinnedId = item.id
      cell.classList.add('dragging')
      e.dataTransfer.effectAllowed = 'move'
    })
    cell.addEventListener('dragover', e => {
      if (!draggedPinnedId || draggedPinnedId === item.id) return
      e.preventDefault()
      cell.classList.add('drag-target')
    })
    cell.addEventListener('dragleave', () => cell.classList.remove('drag-target'))
    cell.addEventListener('drop', async e => {
      if (!draggedPinnedId || draggedPinnedId === item.id) return
      e.preventDefault()
      e.stopPropagation()
      cell.classList.remove('drag-target')
      const src = draggedPinnedId
      draggedPinnedId = null
      await window.orbit.reorderPinned(src, item.id)
      load()
    })
    cell.addEventListener('dragend', () => {
      draggedPinnedId = null
      cell.classList.remove('dragging')
      document.querySelectorAll('.drag-target').forEach(el => el.classList.remove('drag-target'))
    })
  }

  cell.addEventListener('pointerenter', () => selectByIndex(flatIdx, false))
  cell.addEventListener('click', () => executeItem(item))
  cell.addEventListener('contextmenu', event => {
    event.preventDefault()
    window.orbit.showItemMenu(item)
  })
  return cell
}

function buildCompactPushRow(item, flatIdx) {
  const row = document.createElement('div')
  row.className = 'panel-list-item'

  const iconWrap = document.createElement('div')
  iconWrap.className = 'panel-list-icon'
  iconWrap.append(createIconNode(item))

  const text = document.createElement('div')
  text.className = 'panel-list-text'
  text.textContent = item.label || item.hint || ''

  row.append(iconWrap, text)
  const rawTags = item.mainPush?.selectData?.tags
  if (Array.isArray(rawTags) && rawTags.length) {
    const tags = document.createElement('div')
    tags.className = 'panel-list-tags'
    for (const t of rawTags.slice(0, 3)) {
      const span = document.createElement('span')
      if (typeof t === 'object' && t) {
        span.textContent = t.text || ''
        if (['error', 'warning', 'info', 'success'].includes(t.type)) {
          span.className = `panel-list-tag-${t.type}`
        }
      } else {
        span.textContent = String(t)
      }
      tags.append(span)
    }
    row.append(tags)
  }

  row.addEventListener('pointerenter', () => selectByIndex(flatIdx, false))
  row.addEventListener('click', () => executeItem(item))
  return row
}

function buildPushCard(item, flatIdx) {
  const card = document.createElement('div')
  card.className = 'panel-card-item'
  const prev = document.createElement('div')
  prev.className = 'panel-card-preview'
  prev.append(createIconNode(item))
  const cap = document.createElement('span')
  cap.className = 'panel-card-caption'
  cap.textContent = item.label || ''
  card.append(prev, cap)
  card.addEventListener('pointerenter', () => selectByIndex(flatIdx, false))
  card.addEventListener('click', () => executeItem(item))
  return card
}

function buildRow(item, flatIdx) {
  const row = document.createElement('div')
  row.className = 'item-row'

  const iconWrap = document.createElement('div')
  iconWrap.className = 'pluginIcon'
  iconWrap.append(createIconNode(item))

  if (flatIdx < 9) {
    const idx = document.createElement('div')
    idx.className = 'idx-badge'
    const num = document.createElement('span')
    num.textContent = String(flatIdx + 1)
    idx.append(num)
    iconWrap.append(idx)
  }

  const cmd = document.createElement('div')
  cmd.className = 'pluginCommand'
  const label = document.createElement('div')
  label.className = 'label'
  appendHighlighted(label, item.label, item.ranges)
  const explain = document.createElement('div')
  explain.className = 'explain'
  explain.textContent = item.hint || ''
  cmd.append(label, explain)

  const right = document.createElement('div')
  right.className = 'pluginName'
  right.textContent = item.pluginName || (item.type === 'calc' ? '计算' : item.type === 'url' ? '网址' : item.type === 'app' ? '应用' : '')

  row.append(iconWrap, cmd, right)
  row.addEventListener('pointerenter', () => selectByIndex(flatIdx, false))
  row.addEventListener('click', () => executeItem(item))
  row.addEventListener('contextmenu', event => {
    event.preventDefault()
    window.orbit.showItemMenu(item)
  })
  return row
}

function renderSections(sections, emptyMessage = '') {
  groupsEl.replaceChildren()
  navSections = []
  flatItems = []

  for (const sec of sections) {
    if (!sec.items || !sec.items.length) continue
    const groupKey = sec.key || sec.title
    const expanded = expandedGroups.has(groupKey)
    const maxCollapsed = sec.kind === 'grid' ? (sec.maxRows || 2) * GRID_COLS : 8
    const visibleItems = expanded ? sec.items : sec.items.slice(0, maxCollapsed)
    const hasMore = sec.items.length > maxCollapsed

    const sectionIdx = navSections.length
    navSections.push({ kind: sec.kind, count: visibleItems.length, start: flatItems.length })

    const groupEl = document.createElement('section')
    groupEl.className = 'result-panel-group'

    if (sec.title) {
      const titleBar = document.createElement('div')
      titleBar.className = 'result-group-title'
      const label = document.createElement('div')
      label.className = 'result-group-label'
      label.textContent = sec.title
      titleBar.append(label)

      if (hasMore) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'result-group-btn'
        btn.textContent = expanded ? '收起' : `展开全部 (${sec.items.length})`
        btn.addEventListener('click', () => {
          if (expanded) expandedGroups.delete(groupKey)
          else expandedGroups.add(groupKey)
          load()
        })
        titleBar.append(btn)
      }
      groupEl.append(titleBar)
    }

    const container = document.createElement('div')
    container.className = sec.kind === 'rows'
      ? 'result-list-group'
      : sec.kind === 'push-list'
        ? 'result-group-list'
        : sec.kind === 'push-cards'
          ? 'result-group-cards'
          : 'result-group-cells'

    visibleItems.forEach((item, idxInSection) => {
      const flatIdx = flatItems.length
      const el = sec.kind === 'rows'
        ? buildRow(item, flatIdx)
        : sec.kind === 'push-list'
          ? buildCompactPushRow(item, flatIdx)
          : sec.kind === 'push-cards'
            ? buildPushCard(item, flatIdx)
            : buildCell(item, flatIdx, groupKey)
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

  setTheme(res.dark, res.acrylic)
  if (typeof res.placeholder === 'string' && res.placeholder) {
    queryInput.placeholder = res.placeholder
  }

  if (res.mode === 'home') {
    mainPushGroups.clear()
    const sections = []
    if (res.pinned?.length) sections.push({ key: 'pinned', title: '固定', kind: 'grid', maxRows: 2, items: res.pinned })
    if (res.recent?.length) sections.push({ key: 'recent', title: '最近使用', kind: 'grid', maxRows: 2, items: res.recent })
    if (res.plugins?.length) sections.push({ key: 'plugins', title: '插件应用', kind: 'grid', maxRows: 2, items: res.plugins })
    lastBaseSections = sections
    renderSections(sections, '')
    return
  }

  mainPushGroups.clear()
  const sections = []
  if (res.rows?.length) sections.push({ key: 'rows', title: '', kind: 'rows', items: res.rows })
  if (res.best?.length) sections.push({ key: 'best', title: '最佳搜索结果', kind: 'grid', maxRows: 2, items: res.best })
  if (res.recommended?.length) sections.push({ key: 'rec', title: '匹配推荐', kind: 'grid', maxRows: 2, items: res.recommended })
  lastBaseSections = sections
  renderSections(sections, sections.length ? '' : '没有匹配的结果')
}

async function executeItem(item) {
  if (!item || busy) return
  busy = true
  try {
    if (item.type === 'mainpush') {
      await window.orbit.selectMainPush(item.mainPush)
      return
    }
    const payload = item.payload !== undefined
      ? item.payload
      : item.value !== undefined
        ? item.value
        : queryInput.value.trim()
    const outcome = await window.orbit.execute(item.id, payload)
    if (outcome?.message) showToast(outcome.message, false, 2400)
    if (item.type === 'action' || item.type === 'calc') {
      if (item.id === 'action:install-dropped' || item.id === 'action:add-localopen-dropped') setAttachment(null)
      else await load()
    }
  } catch (error) {
    showToast(String(error.message || error).replace(/^.*?Error:\s*/, ''), true, 3800)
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

queryInput.addEventListener('input', () => {
  historyCursor = -1
  expandedGroups.clear()
  load()
})

queryInput.addEventListener('keydown', async event => {
  if (event.isComposing) return
  if ((event.ctrlKey || event.metaKey) && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault()
    if (!inputHistory.length) inputHistory = (await window.orbit.getInputHistory()) || []
    if (!inputHistory.length) return
    if (event.key === 'ArrowUp') historyCursor = Math.min(inputHistory.length - 1, historyCursor + 1)
    else historyCursor = Math.max(-1, historyCursor - 1)
    queryInput.value = historyCursor >= 0 ? inputHistory[historyCursor] : ''
    load()
    return
  }
  if (event.key === 'ArrowUp' && !queryInput.value && !attachment && selectedIndex === 0) {
    if (!inputHistory.length) inputHistory = (await window.orbit.getInputHistory()) || []
    if (inputHistory.length) {
      event.preventDefault()
      historyCursor = 0
      queryInput.value = inputHistory[0]
      queryInput.select()
      load()
      return
    }
  }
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

queryInput.addEventListener('paste', async event => {
  const pasted = await window.orbit.readPasteAttachment()
  if (!pasted) return
  if (pasted.type === 'files' || pasted.type === 'img' || pasted.type === 'text') {
    event.preventDefault()
    setAttachment(pasted)
  }
})

// Drag & Drop files (or .upx/.zip/plugin.json) onto Orbit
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

avatarBtn.addEventListener('click', () => window.orbit.openManager('plugins'))
pluginEnteredBtn.addEventListener('click', () => window.orbit.showPluginMenu())
$('pill1-exit').addEventListener('click', () => window.orbit.closePlugin())
$('pill2-exit').addEventListener('click', () => window.orbit.closePlugin())

$('search-bar').addEventListener('dblclick', event => {
  if (pluginOpen && !event.target.closest('button, input, .pluginEntered')) {
    window.orbit.detachPlugin()
  }
})

pluginInput.addEventListener('input', () => window.orbit.pluginInput(pluginInput.value))
pluginInput.addEventListener('keydown', event => {
  if (event.isComposing) return
  if (event.key === 'Escape' && pluginInput.value) {
    event.preventDefault()
    event.stopPropagation()
    pluginInput.value = ''
    window.orbit.pluginInput('')
    return
  }
  if (event.key === 'Backspace' && !pluginInput.value) {
    event.preventDefault()
    window.orbit.closePlugin()
    return
  }
  const atStart = pluginInput.selectionStart === 0 && pluginInput.selectionEnd === 0
  const atEnd = pluginInput.selectionStart === pluginInput.value.length && pluginInput.selectionEnd === pluginInput.value.length
  if ((event.key === 'ArrowLeft' && atStart) || (event.key === 'ArrowRight' && atEnd) || ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'PageUp', 'PageDown'].includes(event.key)) {
    event.preventDefault()
    const mods = []
    if (event.ctrlKey) mods.push('control')
    if (event.shiftKey) mods.push('shift')
    if (event.altKey) mods.push('alt')
    if (event.metaKey) mods.push('meta')
    window.orbit.sendPluginKey(event.key, mods)
  }
})

// Alt+1..9 (Linux/Win) or Cmd+1..9 (macOS) quick index overlay & launch
document.addEventListener('keydown', event => {
  if (!pluginOpen && (event.altKey || event.metaKey) && !event.ctrlKey) {
    document.body.classList.add('show-idx')
    const digit = Number.parseInt(event.key, 10)
    if (digit >= 1 && digit <= 9 && flatItems[digit - 1]) {
      event.preventDefault()
      document.body.classList.remove('show-idx')
      executeItem(flatItems[digit - 1].item)
      return
    }
  }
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

document.addEventListener('keyup', event => {
  if (event.key === 'Alt' || event.key === 'Meta') {
    document.body.classList.remove('show-idx')
  }
})
window.addEventListener('blur', () => document.body.classList.remove('show-idx'))

window.orbit.onShow(info => {
  if (info && typeof info.dark === 'boolean') setTheme(info.dark, info.acrylic)
  if (info && typeof info.placeholder === 'string' && info.placeholder) {
    queryInput.placeholder = info.placeholder
  }
  if (info && typeof info.prefill === 'string') {
    queryInput.value = info.prefill
  }
  if (info && info.attachment) {
    attachment = info.attachment
    renderAttachmentChip()
  }
  if (!pluginOpen) {
    load()
    queryInput.focus()
    if (!info?.prefill) queryInput.select()
  }
})

window.orbit.onTheme(info => {
  if (typeof info === 'boolean') setTheme(info)
  else if (info && typeof info === 'object') setTheme(Boolean(info.dark), info.acrylic)
})

window.orbit.onPlugin(info => {
  pluginOpen = Boolean(info)
  launcherBar.hidden = pluginOpen
  pluginBar.hidden = !pluginOpen
  avatarBtn.hidden = pluginOpen
  pluginEnteredBtn.hidden = !pluginOpen
  panel.hidden = pluginOpen

  if (pluginOpen) {
    const showDual = Boolean(info.pluginName && info.label && info.pluginName !== info.label)
    $('plugin-pill-single').hidden = showDual
    $('plugin-pill-dual').hidden = !showDual

    if (showDual) {
      $('pill2-plugin').textContent = info.pluginName
      $('pill2-cmd').textContent = info.label
      const p2Right = $('pill2-right')
      p2Right.className = info.isMatch ? 'enterFeature-match' : 'enterFeature-cmd'
      const p2Icon = $('pill2-icon')
      if (info.iconUrl) { p2Icon.src = info.iconUrl; p2Icon.hidden = false } else { p2Icon.hidden = true }
    } else {
      $('pill1-label').textContent = info.label || info.pluginName || ''
      const p1Icon = $('pill1-icon')
      if (info.iconUrl) { p1Icon.src = info.iconUrl; p1Icon.hidden = false } else { p1Icon.hidden = true }
    }

    enteredLogo.src = info.iconUrl || '../assets/orbit.png'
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

window.orbit.onMainPushResult(push => {
  if (pluginOpen || !push || !push.key) return
  if (push.query !== queryInput.value.trim()) return
  if (!Array.isArray(push.items) || !push.items.length) {
    mainPushGroups.delete(push.key)
  } else {
    const pushKind = push.renderType === 'cards' ? 'push-cards' : push.renderType === 'cells' ? 'grid' : 'push-list'
    mainPushGroups.set(push.key, {
      key: `mp:${push.key}`,
      title: push.pluginName || '插件推送',
      kind: pushKind,
      items: push.items.map((row, idx) => ({
        id: `mp:${push.key}:${idx}`,
        type: 'mainpush',
        icon: 'plugin',
        iconUrl: row.icon || push.iconUrl || null,
        label: row.title || row.text || '',
        hint: row.text && row.title ? row.text : (push.pluginName || ''),
        pluginName: push.pluginName || '',
        ranges: [],
        mainPush: { pluginId: push.pluginId, code: push.code, action: push.action, selectData: row }
      }))
    })
  }
  const merged = [...mainPushGroups.values(), ...lastBaseSections]
  renderSections(merged, merged.length ? '' : '没有匹配的结果')
})

window.orbit.onChange(() => { if (!pluginOpen) load() })
load().then(() => queryInput.focus()).catch(err => showToast(err.message, true, 4000))
