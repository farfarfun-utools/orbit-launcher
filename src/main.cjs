const {
  app, BrowserWindow, WebContentsView, clipboard, dialog, globalShortcut,
  ipcMain, Menu, nativeImage, nativeTheme, net, Notification, protocol,
  screen, session, shell, Tray
} = require('electron')
const { execFile, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const {
  bareDomainURL, desktopApps, parseExecCommand, pluginFile, readPlugin, webURL
} = require('./catalog.cjs')
const { PluginDatabase } = require('./plugin-db.cjs')
const { filterAndRankEntries } = require('./search.cjs')
const { UsageStore } = require('./usage.cjs')

const execute = promisify(execFile)
const scheme = 'orbit-plugin'
const iconScheme = 'orbit-icon'
const launcherHeight = 560
const toolbarHeight = 94
const maxClipboardItems = 50
const root = path.join(__dirname, '..')
const sample = fs.realpathSync(path.join(root, 'examples/quick-notes/plugin.json'))

protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: iconScheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

let win
let tray
let active
let usageStore
let quitting = false
let pinned = false
let dialogOpen = false
let shortcut = ''
let manifests = []
let plugins = []
let appEntries = []
let entries = []
let pluginMatchers = []
let recording = false
let lastCopy = ''
let clipboardRevision = 0
let pollingClipboard = false
let useNativeClipboard = false
let blurTimer = null
let userMoved = false
let positioning = false

const history = []
const iconRegistry = new Map()
const iconUrlByPath = new Map()
const pluginDbs = new Map()
const dynamicFeatures = new Map()

function registerIcon(filePath) {
  if (!filePath || typeof filePath !== 'string') return null
  if (iconUrlByPath.has(filePath)) return iconUrlByPath.get(filePath)
  try {
    const real = fs.realpathSync(filePath)
    if (!fs.statSync(real).isFile()) {
      iconUrlByPath.set(filePath, null)
      return null
    }
    const token = createHash('sha256').update(real).digest('hex').slice(0, 24)
    iconRegistry.set(token, real)
    const url = `${iconScheme}://asset/${token}`
    iconUrlByPath.set(filePath, url)
    return url
  } catch {
    iconUrlByPath.set(filePath, null)
    return null
  }
}

function getPluginDb(pluginId) {
  if (!pluginDbs.has(pluginId)) {
    const baseDir = path.join(app.getPath('userData'), 'plugin-db')
    pluginDbs.set(pluginId, new PluginDatabase(baseDir, pluginId))
  }
  return pluginDbs.get(pluginId)
}

function formatRelativeTime(timestamp, now = Date.now()) {
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (diffSec < 15) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  return `${Math.floor(diffHour / 24)} 天前`
}

function formatClipboardPreview(text) {
  return text.replace(/\r?\n/g, ' ↵ ').replace(/\s+/g, ' ').trim().slice(0, 140)
}

function formatClipboardHint(item) {
  const lines = item.text.split(/\r?\n/).length
  const parts = []
  if (item.pinned) parts.push('已置顶')
  parts.push(formatRelativeTime(item.copiedAt))
  parts.push(lines > 1 ? `${lines} 行 · ${item.text.length} 字符` : `${item.text.length} 字符`)
  return parts.join(' · ')
}

function sortClipboardHistory() {
  history.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.copiedAt - a.copiedAt)
}

function rememberCopy(text) {
  if (!recording || typeof text !== 'string' || text === lastCopy) return
  lastCopy = text
  if (!text.trim() || text.length > 50_000) return
  const id = `copy:${createHash('sha256').update(text).digest('hex').slice(0, 24)}`
  const existingIndex = history.findIndex(item => item.id === id)
  let wasPinned = false
  if (existingIndex !== -1) {
    wasPinned = history[existingIndex].pinned
    history.splice(existingIndex, 1)
  }
  history.unshift({ id, text, copiedAt: Date.now(), pinned: wasPinned })
  sortClipboardHistory()
  while (history.length > maxClipboardItems) {
    const unpinnedIdx = history.findLastIndex(item => !item.pinned)
    if (unpinnedIdx === -1) break
    history.splice(unpinnedIdx, 1)
  }
  notifyChange()
}

async function readClipboard() {
  if (process.platform !== 'linux' || useNativeClipboard) {
    return clipboard.readText()
  }
  const command = process.env.WAYLAND_DISPLAY
    ? ['wl-paste', ['--type', 'text', '--no-newline']]
    : ['xclip', ['-selection', 'clipboard', '-out']]
  try {
    const { stdout } = await execute(...command, { timeout: 1000, maxBuffer: 256_000 })
    return stdout
  } catch (error) {
    if (error.code === 'ENOENT') {
      useNativeClipboard = true
      return clipboard.readText()
    }
    return clipboard.readText()
  }
}

async function pollClipboard() {
  if (!recording || pollingClipboard) return
  pollingClipboard = true
  const revision = clipboardRevision
  try {
    const text = await readClipboard()
    if (clipboardRevision === revision) rememberCopy(text)
  } catch {
    // Keep recording resilient on transient clipboard lock errors
  } finally {
    pollingClipboard = false
  }
}

function writeClipboard(text) {
  clipboard.writeText(text)
  clipboardRevision += 1
  rememberCopy(text)
}

function notifyChange() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('orbit:change')
  }
}

function positionWindow() {
  if (!win || win.isDestroyed() || userMoved) return
  const cursor = screen.getCursorScreenPoint()
  const { workArea } = screen.getDisplayNearestPoint(cursor)
  const bounds = win.getBounds()
  const width = Math.min(bounds.width, workArea.width)
  const height = Math.min(bounds.height, workArea.height)
  const x = Math.round(workArea.x + (workArea.width - width) / 2)
  const y = Math.round(workArea.y + Math.min(Math.max(40, workArea.height * 0.16), Math.max(0, workArea.height - height)))
  positioning = true
  try {
    win.setBounds({ x, y, width, height })
  } finally {
    positioning = false
  }
}

function resize(height) {
  if (!win || win.isDestroyed()) return
  const { workArea } = screen.getDisplayMatching(win.getBounds())
  const bounds = win.getBounds()
  const limited = Math.min(height, workArea.height)
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - limited))
  positioning = true
  try {
    win.setBounds({ ...bounds, height: limited, y })
  } finally {
    positioning = false
  }
  if (active) {
    const [width] = win.getContentSize()
    active.view.setBounds({ x: 0, y: toolbarHeight, width, height: Math.max(0, limited - toolbarHeight) })
  }
}

function closePlugin() {
  if (!active) return
  const closing = active
  active = undefined
  try {
    closing.view.webContents.send('plugin:out')
  } catch {
    // ignore if already destroyed
  }
  win.contentView.removeChildView(closing.view)
  setTimeout(() => {
    try {
      if (!closing.view.webContents.isDestroyed()) closing.view.webContents.close()
    } catch {
      // ignore
    }
  }, 80)
  win.webContents.send('orbit:plugin', null)
  resize(launcherHeight)
}

function toggleWindow() {
  if (win.isVisible() && (win.isFocused() || active?.view.webContents.isFocused())) {
    return win.hide()
  }
  showWindow()
}

function showWindow() {
  if (!win.isVisible()) positionWindow()
  win.show()
  win.focus()
  if (active && !active.focus) active.view.webContents.focus()
  win.webContents.send('orbit:show')
}

function setPinned(nextPinned) {
  pinned = Boolean(nextPinned)
  if (win && !win.isDestroyed()) {
    win.setAlwaysOnTop(pinned)
    win.webContents.send('orbit:pin', pinned)
  }
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'plugins.json')
}

function statePath() {
  return path.join(app.getPath('userData'), 'state.json')
}

function loadPlugins() {
  plugins = [sample, ...manifests].flatMap(manifest => {
    try {
      const plugin = readPlugin(manifest)
      plugin.isSample = plugin.manifest === sample
      return [plugin]
    } catch (error) {
      console.warn(`${manifest}: ${error.message}`)
      return []
    }
  })
}

function savePlugins(next) {
  const filename = settingsPath()
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  fs.writeFileSync(`${filename}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 })
  fs.renameSync(`${filename}.tmp`, filename)
  manifests = next
  loadPlugins()
  rebuildCatalog()
}

function getAllPluginFeatures(plugin) {
  const extras = dynamicFeatures.get(plugin.id) || []
  const byCode = new Map(plugin.features.map(f => [f.code, f]))
  for (const extra of extras) byCode.set(extra.code, extra)
  return [...byCode.values()]
}

function rebuildCatalog() {
  const pluginEntries = []
  const matchers = []

  for (const plugin of plugins) {
    const allFeatures = getAllPluginFeatures(plugin)
    allFeatures.forEach((feature, slot) => {
      const iconUrl = registerIcon(feature.icon || plugin.logo)
      if (feature.commands.length) {
        pluginEntries.push({
          id: `plugin:${plugin.id}:${feature.code}`,
          type: 'plugin',
          icon: 'plugin',
          iconUrl,
          label: feature.label,
          hint: `${plugin.name}${plugin.version ? ` v${plugin.version}` : ''} · ${feature.commands.join(' · ')}`,
          keywords: [plugin.name, plugin.description, ...feature.commands].filter(Boolean),
          removable: !plugin.isSample,
          manifest: plugin.manifest,
          plugin,
          feature
        })
      }
      for (const matcher of feature.matchers || []) {
        matchers.push({
          id: `matcher:${plugin.id}:${feature.code}:${slot}:${matcher.type}:${matcher.label}`,
          pluginName: plugin.name,
          label: matcher.label,
          matchType: matcher.type,
          match: matcher.match || null,
          exclude: matcher.exclude || null,
          minLength: matcher.minLength,
          maxLength: matcher.maxLength,
          iconUrl,
          plugin,
          feature
        })
      }
    })
  }

  const actions = [
    {
      id: 'clipboard',
      type: 'action',
      icon: 'clipboard',
      label: recording ? '停止记录剪贴板' : '启用剪贴板历史',
      hint: recording ? `正在记录（当前 ${history.length} 条），点击停止并清空` : '记录本次运行期间复制的文本',
      keywords: ['clipboard', 'copy', '剪贴板', '历史']
    }
  ]

  if (recording && history.length) {
    actions.push({
      id: 'clipboard-clear',
      type: 'action',
      icon: 'trash',
      label: '清空未置顶的剪贴板历史',
      hint: '保留已置顶条目并继续记录',
      keywords: ['clipboard', 'clear', '清空', '剪贴板']
    })
  }

  const importAction = {
    id: 'import',
    type: 'action',
    icon: 'plus',
    label: '导入本地插件',
    hint: '选择 plugin.json 清单文件',
    keywords: ['import', 'plugin', '插件', '导入']
  }

  const reloadAction = {
    id: 'reload',
    type: 'action',
    icon: 'refresh',
    label: '刷新应用与插件列表',
    hint: `已索引 ${appEntries.length} 个应用、${plugins.length} 个插件`,
    keywords: ['reload', 'refresh', '刷新', '重新加载']
  }

  const clipboardItems = history.map(item => ({
    id: item.id,
    type: 'copy',
    icon: item.pinned ? 'pin' : 'clipboard',
    label: formatClipboardPreview(item.text),
    hint: formatClipboardHint(item),
    keywords: [item.text.slice(0, 500)],
    pinned: item.pinned,
    value: item.text
  }))

  const indexedApps = appEntries.map(item => ({
    ...item,
    iconUrl: item.iconPath ? registerIcon(item.iconPath) : null
  }))

  entries = [
    ...actions,
    ...pluginEntries,
    importAction,
    reloadAction,
    ...clipboardItems,
    ...indexedApps
  ]
  pluginMatchers = matchers
}

function searchEntries(rawQuery = '', filter = 'all') {
  rebuildCatalog()
  const usage = usageStore ? usageStore.getUsage() : {}
  const ranked = filterAndRankEntries({
    entries,
    matchers: pluginMatchers,
    query: typeof rawQuery === 'string' ? rawQuery : '',
    filter: typeof filter === 'string' ? filter : 'all',
    usage,
    urlCheck: webURL,
    bareUrlCheck: bareDomainURL
  }).slice(0, 80)

  const counts = {
    all: entries.length,
    app: entries.filter(item => item.type === 'app').length,
    plugin: entries.filter(item => item.type === 'plugin').length,
    copy: history.length
  }

  return {
    shortcut,
    pinned,
    recording,
    counts,
    matches: ranked.map(({
      id, type, icon, iconUrl, label, hint, ranges, value, pinned: itemPinned,
      removable, manifest, matchType, payload
    }) => ({
      id,
      type,
      icon,
      iconUrl: iconUrl || null,
      label,
      hint: hint || '',
      ranges: ranges || [],
      value,
      pinned: Boolean(itemPinned),
      removable: Boolean(removable),
      manifest: removable ? manifest : undefined,
      matchType,
      payload
    }))
  }
}

async function launchDesktopApp(item) {
  if (process.platform === 'darwin') {
    await execute('open', ['-a', item.filename])
    return
  }
  if (process.platform === 'win32') {
    const err = await shell.openPath(item.filename)
    if (err) throw new Error(err)
    return
  }
  try {
    await execute('gio', ['launch', item.filename])
    return
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const parsed = parseExecCommand(item.exec)
  if (!parsed) throw new Error('无法解析应用启动命令')
  const child = spawn(parsed.command, parsed.args, { detached: true, stdio: 'ignore' })
  child.unref()
}

async function openPlugin(plugin, feature, enterType = 'text', enterPayload = null) {
  closePlugin()
  const host = plugin.id
  const origin = `${scheme}://${host}`
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'plugin-bridge.cjs'),
      contextIsolation: true,
      sandbox: true,
      partition: 'persist:orbit-plugins'
    }
  })
  const { webContents: contents } = view
  const iconUrl = registerIcon(feature.icon || plugin.logo)
  active = {
    view,
    plugin,
    feature,
    host,
    label: feature.label,
    pluginName: plugin.name,
    iconUrl,
    focus: false
  }
  const state = active
  win.contentView.addChildView(view)
  const initialHeight = plugin.height ? plugin.height + toolbarHeight : 480 + toolbarHeight
  resize(initialHeight)
  win.webContents.send('orbit:plugin', {
    label: state.label,
    pluginName: state.pluginName,
    iconUrl: state.iconUrl
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-frame-navigate', event => {
    try {
      const target = new URL(event.url)
      if (target.protocol !== `${scheme}:` || target.host !== host) event.preventDefault()
    } catch {
      event.preventDefault()
    }
  })
  contents.on('before-input-event', (event, input) => {
    if (input.key === 'Escape' && input.type === 'keyDown') {
      event.preventDefault()
      closePlugin()
    }
  })
  contents.on('did-finish-load', async () => {
    try {
      if (plugin.preload) {
        const script = fs.readFileSync(pluginFile(plugin.root, path.relative(plugin.root, plugin.preload)), 'utf8')
        await contents.executeJavaScript(script)
      }
      if (active !== state) return
      const payload = enterPayload !== null ? enterPayload : (feature.commands[0] || '')
      contents.send('plugin:ready')
      contents.send('plugin:enter', { code: feature.code, type: enterType, payload })
      if (!state.focus) contents.focus()
    } catch (error) {
      if (active !== state) return
      closePlugin()
      dialog.showErrorBox('无法加载插件', error.message)
    }
  })
  const relative = path.relative(plugin.root, plugin.main).split(path.sep).map(encodeURIComponent).join('/')
  try {
    await contents.loadURL(`${origin}/${relative}`)
  } catch (error) {
    if (active !== state) return
    closePlugin()
    throw error
  }
}

function wireIPC() {
  const fromLauncher = event => event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
  const fromPlugin = event => {
    const contents = active?.view.webContents
    return contents && event.sender === contents && event.senderFrame === contents.mainFrame
  }

  ipcMain.handle('orbit:search', (event, query, filter) => (
    fromLauncher(event) ? searchEntries(query, filter) : null
  ))

  ipcMain.handle('orbit:toggle-pin', event => {
    if (!fromLauncher(event)) return pinned
    setPinned(!pinned)
    return pinned
  })

  ipcMain.handle('orbit:toggle-devtools', event => {
    if (!fromLauncher(event) || !active) return false
    const contents = active.view.webContents
    if (contents.isDevToolsOpened()) {
      contents.closeDevTools()
      return false
    }
    contents.openDevTools({ mode: 'detach' })
    return true
  })

  ipcMain.handle('orbit:remove-plugin', (event, manifest) => {
    if (!fromLauncher(event) || typeof manifest !== 'string') return false
    if (manifest === sample) throw new Error('内置示例插件不可移除')
    const next = manifests.filter(item => item !== manifest)
    if (next.length === manifests.length) return false
    if (active?.plugin.manifest === manifest) closePlugin()
    savePlugins(next)
    notifyChange()
    return true
  })

  ipcMain.handle('orbit:clipboard-pin', (event, id) => {
    if (!fromLauncher(event) || typeof id !== 'string') return false
    const item = history.find(entry => entry.id === id)
    if (!item) return false
    item.pinned = !item.pinned
    sortClipboardHistory()
    notifyChange()
    return item.pinned
  })

  ipcMain.handle('orbit:clipboard-delete', (event, id) => {
    if (!fromLauncher(event) || typeof id !== 'string') return false
    const index = history.findIndex(entry => entry.id === id)
    if (index === -1) return false
    history.splice(index, 1)
    notifyChange()
    return true
  })

  ipcMain.handle('orbit:execute', async (event, id, payload) => {
    if (!fromLauncher(event)) return null

    if (id === 'calc') {
      const value = typeof payload === 'string' ? payload : ''
      if (!value) return null
      writeClipboard(value)
      return { message: `已复制计算结果：${value}` }
    }

    if (id === 'url') {
      const raw = typeof payload === 'string' ? payload : ''
      const url = webURL(raw) || bareDomainURL(raw)
      if (!url) throw new Error('请输入有效的 HTTP 或 HTTPS 网址')
      await shell.openExternal(url)
      if (!pinned) win.hide()
      return { message: `已打开 ${url}` }
    }

    if (id === 'import') {
      dialogOpen = true
      try {
        const result = await dialog.showOpenDialog(win, {
          title: '导入本地插件',
          properties: ['openFile'],
          filters: [{ name: '插件清单', extensions: ['json'] }]
        })
        if (result.canceled) return null
        const file = fs.realpathSync(result.filePaths[0])
        const parsed = readPlugin(file)
        if (!manifests.includes(file) && file !== sample) {
          savePlugins([...manifests, file])
        }
        return { message: `已导入插件「${parsed.name}」` }
      } finally {
        dialogOpen = false
      }
    }

    if (id === 'reload') {
      iconUrlByPath.clear()
      appEntries = desktopApps()
      loadPlugins()
      rebuildCatalog()
      return { message: `已刷新 ${appEntries.length} 个应用和 ${plugins.length} 个插件` }
    }

    if (id === 'clipboard') {
      if (recording) {
        recording = false
        history.length = 0
        clipboardRevision += 1
        return { message: '已停止剪贴板记录并清空历史' }
      }
      lastCopy = await readClipboard()
      recording = true
      clipboardRevision += 1
      return { message: '已开启剪贴板历史记录' }
    }

    if (id === 'clipboard-clear') {
      const remaining = history.filter(item => item.pinned)
      history.length = 0
      history.push(...remaining)
      return { message: '已清空未置顶的剪贴板历史' }
    }

    if (typeof id === 'string' && id.startsWith('matcher:')) {
      const matcher = pluginMatchers.find(item => item.id === id)
      if (!matcher) return null
      usageStore?.record(`plugin:${matcher.plugin.id}:${matcher.feature.code}`)
      await openPlugin(matcher.plugin, matcher.feature, matcher.matchType, typeof payload === 'string' ? payload : '')
      return null
    }

    const item = entries.find(entry => entry.id === id)
    if (!item) return null

    if (item.type === 'plugin') {
      usageStore?.record(item.id)
      await openPlugin(item.plugin, item.feature, 'text', item.feature.commands[0] || '')
      return null
    }

    if (item.type === 'app') {
      usageStore?.record(item.id)
      await launchDesktopApp(item)
      if (!pinned) win.hide()
      return null
    }

    if (item.type === 'copy') {
      writeClipboard(item.value)
      if (!pinned) win.hide()
      return { message: '已复制到剪贴板' }
    }

    return null
  })

  ipcMain.on('orbit:hide', event => { if (fromLauncher(event)) win.hide() })
  ipcMain.on('orbit:close-plugin', event => { if (fromLauncher(event)) closePlugin() })
  ipcMain.on('orbit:input', (event, text) => {
    if (fromLauncher(event) && active && typeof text === 'string') {
      active.view.webContents.send('plugin:input', text.slice(0, 4096))
    }
  })

  // Plugin host IPCs (strictly bound to active plugin mainFrame)
  ipcMain.on('plugin:height', (event, height) => {
    const accepted = fromPlugin(event) && Number.isFinite(height) && height >= 1
    if (accepted) resize(Math.max(120, Math.round(height) + toolbarHeight))
    event.returnValue = Boolean(accepted)
  })

  ipcMain.on('plugin:subinput', (event, placeholder, focus) => {
    const accepted = fromPlugin(event) && (placeholder === null || typeof placeholder === 'string')
    if (accepted) {
      active.focus = placeholder !== null && focus === true
      win.webContents.send('orbit:plugin', {
        label: active.label,
        pluginName: active.pluginName,
        iconUrl: active.iconUrl,
        placeholder: placeholder?.slice(0, 160),
        focus: active.focus
      })
    }
    event.returnValue = Boolean(accepted)
  })

  ipcMain.on('plugin:subinput-value', (event, text) => {
    const accepted = fromPlugin(event) && typeof text === 'string'
    if (accepted) {
      win.webContents.send('orbit:subinput-action', { type: 'value', text: text.slice(0, 4096) })
    }
    event.returnValue = Boolean(accepted)
  })

  ipcMain.on('plugin:subinput-focus', (event, action) => {
    const accepted = fromPlugin(event) && ['focus', 'blur', 'select'].includes(action)
    if (accepted) {
      win.webContents.send('orbit:subinput-action', { type: action })
    }
    event.returnValue = Boolean(accepted)
  })

  ipcMain.on('plugin:exit', event => { if (fromPlugin(event)) setImmediate(closePlugin) })
  ipcMain.on('plugin:hide', event => {
    const accepted = fromPlugin(event)
    if (accepted && !pinned) win.hide()
    event.returnValue = Boolean(accepted)
  })
  ipcMain.on('plugin:show', event => {
    const accepted = fromPlugin(event)
    if (accepted) showWindow()
    event.returnValue = Boolean(accepted)
  })

  ipcMain.on('plugin:open-url', (event, value) => {
    const url = fromPlugin(event) && typeof value === 'string' && webURL(value)
    if (url) shell.openExternal(url).catch(console.warn)
  })

  ipcMain.on('plugin:copy', (event, text) => {
    const accepted = fromPlugin(event) && typeof text === 'string' && text.length <= 1_000_000
    if (accepted) writeClipboard(text)
    event.returnValue = Boolean(accepted)
  })

  ipcMain.on('plugin:copy-image', (event, img) => {
    let accepted = false
    if (fromPlugin(event) && typeof img === 'string' && img.startsWith('data:image/') && img.length <= 12_000_000) {
      const image = nativeImage.createFromDataURL(img)
      if (!image.isEmpty()) {
        clipboard.writeImage(image)
        accepted = true
      }
    }
    event.returnValue = accepted
  })

  ipcMain.on('plugin:notify', (event, body) => {
    if (fromPlugin(event) && typeof body === 'string' && body.trim() && Notification.isSupported()) {
      new Notification({ title: active.pluginName || 'Orbit', body: body.slice(0, 240) }).show()
    }
  })

  ipcMain.on('plugin:is-dark', event => {
    event.returnValue = fromPlugin(event) ? (nativeTheme.shouldUseDarkColors || true) : true
  })

  ipcMain.on('plugin:platform', event => {
    event.returnValue = fromPlugin(event) ? process.platform : ''
  })

  ipcMain.on('plugin:db-storage', (event, op, key, value) => {
    if (!fromPlugin(event)) {
      event.returnValue = null
      return
    }
    const db = getPluginDb(active.plugin.id)
    if (op === 'get') event.returnValue = db.getItem(key)
    else if (op === 'set') event.returnValue = db.setItem(key, value)
    else if (op === 'remove') event.returnValue = db.removeItem(key)
    else event.returnValue = null
  })

  ipcMain.on('plugin:db', (event, op, arg) => {
    if (!fromPlugin(event)) {
      event.returnValue = null
      return
    }
    const db = getPluginDb(active.plugin.id)
    if (op === 'get') event.returnValue = db.get(arg)
    else if (op === 'put') event.returnValue = db.put(arg)
    else if (op === 'remove') event.returnValue = db.remove(arg)
    else if (op === 'allDocs') event.returnValue = db.allDocs(arg)
    else event.returnValue = null
  })

  ipcMain.on('plugin:features', (event, op, arg) => {
    if (!fromPlugin(event)) {
      event.returnValue = null
      return
    }
    const plugin = active.plugin
    if (op === 'get') {
      const codes = Array.isArray(arg) ? new Set(arg) : null
      const list = getAllPluginFeatures(plugin)
        .filter(f => !codes || codes.has(f.code))
        .map(f => ({ code: f.code, explain: f.label, cmds: f.commands }))
      event.returnValue = list
      return
    }
    if (op === 'set') {
      if (!arg || typeof arg.code !== 'string' || !arg.code.trim() || !Array.isArray(arg.cmds)) {
        event.returnValue = false
        return
      }
      const commands = arg.cmds.filter(c => typeof c === 'string' && c.trim()).map(c => c.trim())
      if (!commands.length) {
        event.returnValue = false
        return
      }
      const existing = dynamicFeatures.get(plugin.id) || []
      const label = typeof arg.explain === 'string' && arg.explain.trim() ? arg.explain.trim() : commands[0]
      const updated = existing.filter(f => f.code !== arg.code.trim())
      updated.push({ code: arg.code.trim(), label, commands, matchers: [], icon: plugin.logo })
      dynamicFeatures.set(plugin.id, updated)
      notifyChange()
      event.returnValue = true
      return
    }
    if (op === 'remove') {
      if (typeof arg !== 'string') {
        event.returnValue = false
        return
      }
      const existing = dynamicFeatures.get(plugin.id) || []
      const updated = existing.filter(f => f.code !== arg)
      const changed = updated.length !== existing.length
      dynamicFeatures.set(plugin.id, updated)
      if (changed) notifyChange()
      event.returnValue = changed
      return
    }
    event.returnValue = null
  })
}

async function start() {
  usageStore = new UsageStore(statePath())

  if (fs.existsSync(settingsPath())) {
    try {
      const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
      if (Array.isArray(saved)) manifests = saved.filter(entry => typeof entry === 'string')
    } catch {
      manifests = []
    }
  }
  loadPlugins()
  appEntries = desktopApps()
  rebuildCatalog()

  const pluginSession = session.fromPartition('persist:orbit-plugins')
  pluginSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  pluginSession.setPermissionCheckHandler(() => false)
  pluginSession.protocol.handle(scheme, async request => {
    const url = new URL(request.url)
    if (!active || url.host !== active.host) return new Response(null, { status: 404 })
    try {
      const relative = decodeURIComponent(url.pathname.slice(1))
      const file = pluginFile(active.plugin.root, relative)
      return await net.fetch(pathToFileURL(file).href)
    } catch {
      return new Response(null, { status: 404 })
    }
  })

  session.defaultSession.protocol.handle(iconScheme, async request => {
    try {
      const url = new URL(request.url)
      if (url.host !== 'asset') return new Response(null, { status: 404 })
      const token = url.pathname.slice(1)
      const file = iconRegistry.get(token)
      if (!file) return new Response(null, { status: 404 })
      return await net.fetch(pathToFileURL(file).href)
    } catch {
      return new Response(null, { status: 404 })
    }
  })

  const workArea = screen.getPrimaryDisplay().workArea
  const icon = nativeImage.createFromPath(path.join(root, 'assets/orbit.png'))
  win = new BrowserWindow({
    width: Math.min(680, workArea.width),
    height: Math.min(launcherHeight, workArea.height),
    resizable: false,
    frame: false,
    show: false,
    backgroundColor: '#111222',
    icon,
    webPreferences: {
      preload: path.join(__dirname, 'bridge.cjs'),
      sandbox: true,
      contextIsolation: true
    }
  })

  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('moved', () => { if (!positioning) userMoved = true })
  win.on('blur', () => {
    if (pinned || dialogOpen || !usageStore.getPrefs().hideOnBlur) return
    clearTimeout(blurTimer)
    blurTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || pinned || dialogOpen) return
      const pluginFocused = Boolean(active && !active.view.webContents.isDestroyed() && (
        active.view.webContents.isFocused() || active.view.webContents.isDevToolsFocused()
      ))
      if (!win.isFocused() && !pluginFocused) win.hide()
    }, 120)
  })
  win.on('close', event => {
    if (!quitting) {
      event.preventDefault()
      win.hide()
    }
  })
  win.once('ready-to-show', showWindow)
  wireIPC()

  const shortcutCandidates = [
    ['Alt+Space', process.platform === 'darwin' ? 'Option Space' : 'Alt Space'],
    ['CommandOrControl+Shift+Space', process.platform === 'darwin' ? 'Cmd Shift Space' : 'Ctrl Shift Space']
  ]
  for (const [key, display] of shortcutCandidates) {
    if (!globalShortcut.register(key, toggleWindow)) continue
    shortcut = display
    break
  }

  const trayIcon = process.platform === 'darwin' ? icon.resize({ width: 18, height: 18 }) : icon
  tray = new Tray(trayIcon)
  tray.setToolTip('Orbit')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 Orbit', click: showWindow },
    {
      label: '刷新应用与插件',
      click: () => {
        iconUrlByPath.clear()
        appEntries = desktopApps()
        loadPlugins()
        rebuildCatalog()
        notifyChange()
      }
    },
    { type: 'separator' },
    { label: '退出', role: 'quit' }
  ]))
  tray.on('click', toggleWindow)

  setInterval(pollClipboard, 500).unref()
  await win.loadFile(path.join(__dirname, 'index.html'))
}

if (app.requestSingleInstanceLock()) {
  app.on('before-quit', () => { quitting = true })
  app.on('will-quit', () => globalShortcut.unregisterAll())
  app.on('second-instance', () => { if (win) showWindow() })
  app.on('activate', () => { if (win) showWindow() })
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('Orbit 启动失败', error.message)
    app.exit(1)
  })
} else {
  app.quit()
}
