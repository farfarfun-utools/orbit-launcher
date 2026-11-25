const $ = id => document.getElementById(id)
const query = $('query')
const clearQueryBtn = $('clear-query')
const results = $('results')
const status = $('status')
const pinBtn = $('pin')
const filters = [...document.querySelectorAll('[data-filter]')]
const filterOrder = filters.map(btn => btn.dataset.filter)

const names = { app: '应用', action: '操作', plugin: '插件', url: '网址', copy: '文本', calc: '计算' }
const symbols = {
  app: '▦',
  calc: '=',
  clipboard: '▤',
  pin: '⌖',
  plugin: '◇',
  plus: '+',
  refresh: '↻',
  trash: '⌫',
  url: '↗'
}

let matches = []
let selected = 0
let filter = 'all'
let busy = false
let pluginOpen = false
let refreshSeq = 0
let toastTimer = null

function statusText(message, mode = 'info', autoClearMs = 0) {
  clearTimeout(toastTimer)
  status.textContent = message
  status.classList.toggle('empty', mode === 'empty')
  status.classList.toggle('toast', mode === 'toast')
  status.classList.toggle('error', mode === 'error')
  status.hidden = !message
  if (message && autoClearMs > 0) {
    toastTimer = setTimeout(() => {
      if (status.textContent === message) {
        status.hidden = true
        status.textContent = ''
      }
    }, autoClearMs)
  }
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

function select(index, scroll = true) {
  if (!matches.length) return
  results.children[selected]?.setAttribute('aria-selected', 'false')
  selected = (index + matches.length) % matches.length
  const option = results.children[selected]
  option.setAttribute('aria-selected', 'true')
  query.setAttribute('aria-activedescendant', option.id)
  if (scroll) option.scrollIntoView({ block: 'nearest' })
}

function setFilter(nextFilter) {
  if (!filterOrder.includes(nextFilter)) return
  filter = nextFilter
  filters.forEach(tab => tab.setAttribute('aria-pressed', String(tab.dataset.filter === filter)))
  load()
  query.focus()
}

function renderIcon(item) {
  const icon = document.createElement('span')
  icon.className = 'option-icon'
  icon.dataset.icon = item.icon || 'app'
  icon.setAttribute('aria-hidden', 'true')

  if (item.iconUrl) {
    const img = document.createElement('img')
    img.src = item.iconUrl
    img.alt = ''
    img.decoding = 'async'
    img.addEventListener('error', () => {
      img.remove()
      icon.textContent = symbols[icon.dataset.icon] || '▦'
    })
    icon.append(img)
  } else {
    icon.textContent = symbols[icon.dataset.icon] || '▦'
  }
  return icon
}

function buildRowActions(item) {
  const wrap = document.createElement('span')
  wrap.className = 'option-actions'

  if (item.type === 'copy') {
    const pin = document.createElement('button')
    pin.type = 'button'
    pin.className = 'row-btn'
    pin.dataset.active = String(Boolean(item.pinned))
    pin.title = item.pinned ? '取消置顶' : '置顶条目'
    pin.setAttribute('aria-label', pin.title)
    pin.textContent = item.pinned ? '已顶' : '置顶'
    pin.addEventListener('click', async event => {
      event.stopPropagation()
      await window.orbit.pinClipboard(item.id)
      await load()
    })

    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'row-btn danger'
    del.title = '删除此条剪贴板记录'
    del.setAttribute('aria-label', del.title)
    del.textContent = '删除'
    del.addEventListener('click', async event => {
      event.stopPropagation()
      await window.orbit.deleteClipboard(item.id)
      await load()
    })

    wrap.append(pin, del)
    return wrap
  }

  if (item.removable && item.manifest) {
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'row-btn danger'
    remove.title = '从 Orbit 移除此本地插件'
    remove.setAttribute('aria-label', remove.title)
    remove.textContent = '移除'
    remove.addEventListener('click', async event => {
      event.stopPropagation()
      try {
        await window.orbit.removePlugin(item.manifest)
        statusText(`已移除插件「${item.label}」`, 'toast', 2600)
        await load()
      } catch (error) {
        statusText(error.message.replace(/^.*?Error: /, ''), 'error')
      }
    })
    wrap.append(remove)
    return wrap
  }

  return null
}

function renderList(previousId) {
  results.replaceChildren(...matches.map((item, index) => {
    const row = document.createElement('div')
    row.className = 'option'
    row.dataset.type = item.type
    row.id = `result-${index}`
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', 'false')

    const icon = renderIcon(item)
    const main = document.createElement('span')
    main.className = 'option-main'
    const name = document.createElement('span')
    name.className = 'option-name'
    appendHighlighted(name, item.label, item.ranges)
    main.append(name)

    if (item.hint) {
      const hint = document.createElement('span')
      hint.className = 'option-hint'
      hint.textContent = item.hint
      main.append(hint)
    }

    const tail = document.createElement('span')
    tail.className = 'option-tail'
    const actions = buildRowActions(item)
    if (actions) tail.append(actions)

    const type = document.createElement('span')
    type.className = 'option-type'
    type.textContent = names[item.type] || ''
    tail.append(type)

    row.append(icon, main, tail)
    row.addEventListener('pointerenter', () => select(index, false))
    row.addEventListener('click', () => run(item))
    return row
  }))

  selected = 0
  if (matches.length) {
    const keepIndex = previousId ? matches.findIndex(item => item.id === previousId) : -1
    select(keepIndex >= 0 ? keepIndex : 0)
  } else {
    query.removeAttribute('aria-activedescendant')
  }
  results.hidden = !matches.length
  query.setAttribute('aria-expanded', String(Boolean(matches.length)))
  if (!matches.length) {
    statusText('没有匹配的结果', 'empty')
  } else if (status.classList.contains('empty')) {
    statusText('')
  }
}

function updatePinUI(isPinned) {
  pinBtn.setAttribute('aria-pressed', String(Boolean(isPinned)))
  pinBtn.title = isPinned ? '取消置顶（恢复失焦自动隐藏）' : '置顶窗口（禁用失焦自动隐藏）'
}

async function load(preserveSelection = true) {
  const revision = ++refreshSeq
  const previousId = preserveSelection ? matches[selected]?.id : null
  const result = await window.orbit.search(query.value, filter)
  if (revision !== refreshSeq || !result) return

  matches = result.matches || []
  $('shortcut').hidden = !result.shortcut
  $('shortcut').textContent = result.shortcut || ''
  updatePinUI(result.pinned)

  if (result.counts) {
    for (const [key, count] of Object.entries(result.counts)) {
      const badge = document.querySelector(`[data-count="${key}"]`)
      if (badge) badge.textContent = count > 0 ? String(count) : ''
    }
  }
  clearQueryBtn.hidden = !query.value
  renderList(previousId)
}

async function run(item) {
  if (!item || busy) return
  busy = true
  try {
    const payload = item.payload !== undefined
      ? item.payload
      : item.value !== undefined
        ? item.value
        : query.value.trim()
    const outcome = await window.orbit.execute(item.id, payload)
    if (outcome?.message) {
      statusText(outcome.message, 'toast', 2600)
    }
    if (item.type === 'action' || item.type === 'calc' || item.type === 'copy') {
      await load()
    }
  } catch (error) {
    statusText(error.message.replace(/^.*?Error: /, ''), 'error')
  } finally {
    busy = false
  }
}

query.addEventListener('input', () => {
  clearQueryBtn.hidden = !query.value
  load(false)
})

clearQueryBtn.addEventListener('click', () => {
  query.value = ''
  clearQueryBtn.hidden = true
  load(false)
  query.focus()
})

query.addEventListener('keydown', async event => {
  if (event.isComposing) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    select(selected + (event.key === 'ArrowDown' ? 1 : -1))
  } else if (event.key === 'PageDown' || event.key === 'PageUp') {
    event.preventDefault()
    if (matches.length) {
      const delta = event.key === 'PageDown' ? 6 : -6
      const target = Math.max(0, Math.min(matches.length - 1, selected + delta))
      select(target)
    }
  } else if (event.key === 'Tab') {
    event.preventDefault()
    const idx = filterOrder.indexOf(filter)
    const next = filterOrder[(idx + (event.shiftKey ? -1 : 1) + filterOrder.length) % filterOrder.length]
    setFilter(next)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    run(matches[selected])
  } else if (event.key === 'Delete' && event.shiftKey) {
    const current = matches[selected]
    if (!current) return
    event.preventDefault()
    if (current.type === 'copy') {
      await window.orbit.deleteClipboard(current.id)
      await load()
    } else if (current.removable && current.manifest) {
      await window.orbit.removePlugin(current.manifest)
      statusText(`已移除插件「${current.label}」`, 'toast', 2600)
      await load()
    }
  }
})

filters.forEach(button => button.addEventListener('click', () => setFilter(button.dataset.filter)))

pinBtn.addEventListener('click', async () => {
  const next = await window.orbit.togglePin()
  updatePinUI(next)
})

$('hide').addEventListener('click', () => window.orbit.hide())
$('back').addEventListener('click', () => window.orbit.closePlugin())
$('plugin-devtools').addEventListener('click', () => window.orbit.toggleDevTools())
$('plugin-input').addEventListener('input', event => window.orbit.pluginInput(event.target.value))

document.addEventListener('keydown', event => {
  if (!pluginOpen && event.altKey && !event.ctrlKey && !event.metaKey) {
    const num = Number.parseInt(event.key, 10)
    if (num >= 1 && num <= filterOrder.length) {
      event.preventDefault()
      setFilter(filterOrder[num - 1])
      return
    }
  }
  if (event.key !== 'Escape') return
  if (pluginOpen) {
    window.orbit.closePlugin()
  } else if (query.value) {
    query.value = ''
    clearQueryBtn.hidden = true
    load(false)
    query.focus()
  } else {
    window.orbit.hide()
  }
})

window.orbit.onShow(() => {
  if (!pluginOpen) {
    load()
    query.focus()
    query.select()
  }
})

window.orbit.onPlugin(info => {
  pluginOpen = Boolean(info)
  $('launcher').hidden = pluginOpen
  $('plugin').hidden = !pluginOpen
  $('plugin-name').textContent = info?.label || ''
  const iconEl = $('plugin-icon')
  if (info?.iconUrl) {
    iconEl.src = info.iconUrl
    iconEl.hidden = false
  } else {
    iconEl.hidden = true
    iconEl.removeAttribute('src')
  }
  const inputEl = $('plugin-input')
  inputEl.hidden = typeof info?.placeholder !== 'string'
  inputEl.placeholder = info?.placeholder || ''
  inputEl.value = ''
  if (!pluginOpen) {
    query.focus()
    load()
  } else if (info.focus) {
    inputEl.focus()
  }
})

window.orbit.onSubInputAction(action => {
  if (!action || !pluginOpen) return
  const inputEl = $('plugin-input')
  if (action.type === 'value') {
    inputEl.value = action.text || ''
    window.orbit.pluginInput(inputEl.value)
  } else if (action.type === 'focus') {
    inputEl.focus()
  } else if (action.type === 'blur') {
    inputEl.blur()
  } else if (action.type === 'select') {
    inputEl.focus()
    inputEl.select()
  }
})

window.orbit.onPinChange(updatePinUI)
window.orbit.onChange(() => load())
load().then(() => query.focus()).catch(error => statusText(error.message, 'error'))
