const $ = id => document.getElementById(id)
const query = $('query')
const results = $('results')
const status = $('status')
const filters = [...document.querySelectorAll('[data-filter]')]
const names = { app: '应用', action: '操作', plugin: '插件', url: '网址', copy: '文本' }
const symbols = { app: '▦', clipboard: '▤', plugin: '◇', plus: '+', url: '↗' }

let entries = []
let matches = []
let selected = 0
let filter = 'all'
let busy = false
let pluginOpen = false
let refresh = 0

function statusText(message, empty = false) {
  status.textContent = message
  status.classList.toggle('empty', empty)
  status.hidden = !message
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

function render() {
  const terms = query.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const previous = matches[selected]?.id
  matches = entries.filter(item => {
    if (filter !== 'all' && filter !== item.type &&
        !(filter === 'copy' && item.id === 'clipboard') && !(filter === 'plugin' && item.id === 'import')) return false
    const text = [item.label, ...(item.keywords || [])].join(' ').toLocaleLowerCase()
    return terms.every(term => text.includes(term))
  })
  if (filter === 'all' && /^https?:\/\/\S+$/i.test(query.value.trim())) {
    matches.unshift({ id: 'url', label: query.value.trim(), type: 'url', icon: 'url', hint: '在默认浏览器中打开' })
  }
  results.replaceChildren(...matches.map((item, index) => {
    const row = document.createElement('div')
    row.className = 'option'
    row.id = `result-${index}`
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', 'false')
    const icon = document.createElement('span')
    icon.className = 'option-icon'
    icon.dataset.icon = item.icon || 'app'
    icon.textContent = symbols[icon.dataset.icon]
    icon.setAttribute('aria-hidden', 'true')

    const main = document.createElement('span')
    const name = document.createElement('span')
    name.className = 'option-name'
    name.textContent = item.label
    main.append(name)
    if (item.hint) {
      const hint = document.createElement('span')
      hint.className = 'option-hint'
      hint.textContent = item.hint
      main.append(hint)
    }
    const type = document.createElement('span')
    type.className = 'option-type'
    type.textContent = names[item.type]
    row.append(icon, main, type)
    row.addEventListener('pointerenter', () => select(index, false))
    row.addEventListener('click', () => run(item))
    return row
  }))
  selected = 0
  if (matches.length) select(Math.max(0, matches.findIndex(item => item.id === previous)))
  else query.removeAttribute('aria-activedescendant')
  results.hidden = !matches.length
  query.setAttribute('aria-expanded', String(Boolean(matches.length)))
  statusText(matches.length ? '' : '没有匹配的结果', true)
}

async function load() {
  const revision = ++refresh
  const result = await window.orbit.list()
  if (revision !== refresh) return
  entries = result.entries
  $('shortcut').hidden = !result.shortcut
  $('shortcut').textContent = result.shortcut
  render()
}

async function run(item) {
  if (!item || busy) return
  busy = true
  try {
    await window.orbit.execute(item.id, query.value.trim())
    if (item.type === 'action') await load()
  } catch (error) {
    statusText(error.message.replace(/^.*?Error: /, ''))
  } finally { busy = false }
}

query.addEventListener('input', () => {
  matches = []
  render()
})
query.addEventListener('keydown', event => {
  if (event.isComposing) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    select(selected + (event.key === 'ArrowDown' ? 1 : -1))
  } else if (event.key === 'Enter') {
    event.preventDefault()
    run(matches[selected])
  }
})
filters.forEach(button => button.addEventListener('click', () => {
  filter = button.dataset.filter
  filters.forEach(tab => tab.setAttribute('aria-pressed', String(tab === button)))
  render()
  query.focus()
}))
$('hide').addEventListener('click', () => window.orbit.hide())
$('back').addEventListener('click', () => window.orbit.closePlugin())
$('plugin-input').addEventListener('input', event => window.orbit.pluginInput(event.target.value))
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  if (pluginOpen) window.orbit.closePlugin()
  else window.orbit.hide()
})
window.orbit.onShow(() => {
  if (!pluginOpen) { query.focus(); query.select() }
})
window.orbit.onPlugin(info => {
  pluginOpen = Boolean(info)
  $('launcher').hidden = pluginOpen
  $('plugin').hidden = !pluginOpen
  $('plugin-name').textContent = info?.label || ''
  $('plugin-input').hidden = typeof info?.placeholder !== 'string'
  $('plugin-input').placeholder = info?.placeholder || ''
  $('plugin-input').value = ''
  if (!pluginOpen) query.focus()
  else if (info.focus) $('plugin-input').focus()
})
window.orbit.onChange(load)
load().then(() => query.focus()).catch(error => statusText(error.message))
