'use strict'

const {
  app, BrowserWindow, WebContentsView, clipboard, desktopCapturer, dialog,
  globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification,
  protocol, safeStorage, screen, session, shell, Tray
} = require('electron')
const { execFile, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const {
  bareDomainURL, desktopApps, discoverPluginManifests, parseExecCommand,
  pluginFile, readPlugin, webURL
} = require('./catalog.cjs')
const { installPluginPackage } = require('./installer.cjs')
const native = require('./native.cjs')
const { PluginDatabase } = require('./plugin-db.cjs')
const { filterAndRankEntries } = require('./search.cjs')
const { UsageStore } = require('./usage.cjs')

const execute = promisify(execFile)

// Observed uTools 7.8.0 window geometry & color constants (REA Evidence ev_a8cb152e...)
const INIT_WIDTH = 800
const INIT_HEIGHT = 56
const DEFAULT_PLUGIN_HEIGHT = 600
const MAX_LAUNCHER_HEIGHT = 656
const LIGHT_BG = '#f4f4f4'
const DARK_BG = '#303133'
const MAX_CLIPBOARD_ITEMS = 80

const ICON_SCHEME = 'orbit-icon'
const ROOT = path.join(__dirname, '..')
const APISDK_PATH = path.join(__dirname, 'apisdk.cjs')
const MANAGER_MANIFEST = fs.realpathSync(path.join(ROOT, 'builtin/manager/plugin.json'))
const CLIPBOARD_MANIFEST = fs.realpathSync(path.join(ROOT, 'builtin/clipboard/plugin.json'))
const SAMPLE_MANIFEST = fs.realpathSync(path.join(ROOT, 'examples/quick-notes/plugin.json'))
const BUILTIN_MANIFESTS = new Set([MANAGER_MANIFEST, CLIPBOARD_MANIFEST, SAMPLE_MANIFEST])

protocol.registerSchemesAsPrivileged([
  { scheme: ICON_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

let win
let tray
let active = null
let usageStore
let quitting = false
let dialogOpen = false
let shortcutLabel = ''
let registeredHotkey = ''
let manifests = []
let plugins = []
let appEntries = []
let entries = []
let pluginMatchers = []
let recording = true
let lastCopy = ''
let clipboardRevision = 0
let pollingClipboard = false
let useNativeClipboard = false
let blurTimer = null
let userMoved = false
let positioning = false
let currentLauncherHeight = INIT_HEIGHT
let nextChildWinId = 1
let iconExtractGeneration = 0

const history = []
const iconRegistry = new Map()
const iconUrlByPath = new Map()
const pluginDbs = new Map()
const dynamicFeatures = new Map()
const registeredTools = new Map()
const pluginSessions = new Map()
const webContentsOwners = new Map()
const detachedWindows = new Map()
const childWindows = new Map()

function isDarkMode() {
  const pref = usageStore?.getPrefs().theme || 'system'
  if (pref === 'dark') return true
  if (pref === 'light') return false
  return nativeTheme.shouldUseDarkColors
}

function getWindowBg() {
  return isDarkMode() ? DARK_BG : LIGHT_BG
}

function applyThemeEverywhere() {
  const dark = isDarkMode()
  const bg = getWindowBg()
  if (win && !win.isDestroyed()) {
    win.setBackgroundColor(bg)
    win.webContents.send('orbit:theme', dark)
  }
  for (const state of detachedWindows.values()) {
    if (!state.detachWin.isDestroyed()) {
      state.detachWin.setBackgroundColor(bg)
      state.detachWin.webContents.send('detach:theme', dark)
    }
  }
}

function iconCachePathFor(appFilename) {
  const hash = createHash('sha256').update(appFilename).digest('hex').slice(0, 20)
  return path.join(app.getPath('userData'), 'icon-cache', `${hash}.png`)
}

function hydrateAndExtractAppIcons(items) {
  if (!native.available || (process.platform !== 'darwin' && process.platform !== 'win32')) return
  const missing = []
  for (const item of items) {
    if (item.iconPath || !item.filename) continue
    const cached = iconCachePathFor(item.filename)
    if (fs.existsSync(cached)) item.iconPath = cached
    else missing.push({ item, cached })
  }
  if (!missing.length) return
  const gen = ++iconExtractGeneration
  let cursor = 0
  let extractedAny = false
  const processBatch = () => {
    if (gen !== iconExtractGeneration || quitting) return
    const end = Math.min(cursor + 4, missing.length)
    for (; cursor < end; cursor += 1) {
      const { item, cached } = missing[cursor]
      if (native.extractAppIconPng(item.filename, cached)) {
        item.iconPath = cached
        extractedAny = true
      }
    }
    if (cursor < missing.length) {
      setTimeout(processBatch, 20).unref()
    } else if (extractedAny && gen === iconExtractGeneration) {
      rebuildCatalog()
      notifyChange()
    }
  }
  setTimeout(processBatch, 80).unref()
}

function scheduleNativePaste() {
  if (!native.available) return
  setTimeout(() => {
    native.simulatePaste()
  }, 90).unref()
}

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
    const url = `${ICON_SCHEME}://asset/${token}`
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

function getPluginSession(pluginId) {
  if (pluginSessions.has(pluginId)) return pluginSessions.get(pluginId)
  const ses = session.fromPartition(`persist:orbit-plugin-${pluginId}`)
  if (typeof ses.setPreloads === 'function') {
    ses.setPreloads([APISDK_PATH])
  } else if (typeof ses.registerPreloadScript === 'function') {
    ses.registerPreloadScript({ type: 'frame', filePath: APISDK_PATH })
  }
  pluginSessions.set(pluginId, ses)
  return ses
}

function installedPluginsDir() {
  return path.join(app.getPath('userData'), 'installed-plugins')
}

function removeInstalledPlugin(manifestPath) {
  if (typeof manifestPath !== 'string' || BUILTIN_MANIFESTS.has(manifestPath)) return false
  if (active?.plugin.manifest === manifestPath) closePlugin(true)
  const next = manifests.filter(m => m !== manifestPath)
  savePlugins(next)
  try {
    const installRoot = fs.realpathSync(installedPluginsDir())
    const pluginDir = path.dirname(fs.realpathSync(manifestPath))
    const rel = path.relative(installRoot, pluginDir)
    if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`)) {
      fs.rmSync(pluginDir, { recursive: true, force: true })
    }
  } catch { /* ignore if external dir or already removed */ }
  return true
}

function getNativeId() {
  const idFile = path.join(app.getPath('userData'), 'native-id')
  try {
    if (fs.existsSync(idFile)) return fs.readFileSync(idFile, 'utf8').trim()
  } catch { /* ignore */ }
  const id = createHash('sha256')
    .update(`${os.hostname()}:${os.platform()}:${os.arch()}:${Date.now()}:${Math.random()}`)
    .digest('hex')
    .slice(0, 32)
  try {
    fs.mkdirSync(path.dirname(idFile), { recursive: true })
    fs.writeFileSync(idFile, id, { mode: 0o600 })
  } catch { /* ignore */ }
  return id
}

function getLocalIPs() {
  const nets = os.networkInterfaces()
  const ips = []
  for (const [name, addrs] of Object.entries(nets)) {
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        ips.push(`${addr.address} (${name})`)
      }
    }
  }
  return ips
}

function sortClipboardHistory() {
  history.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.copiedAt - a.copiedAt)
}

function rememberCopy(text) {
  if (!recording || typeof text !== 'string' || text === lastCopy) return
  lastCopy = text
  if (!text.trim() || text.length > 100_000) return
  const id = `copy:${createHash('sha256').update(text).digest('hex').slice(0, 24)}`
  const existingIndex = history.findIndex(item => item.id === id)
  let wasPinned = false
  if (existingIndex !== -1) {
    wasPinned = history[existingIndex].pinned
    history.splice(existingIndex, 1)
  }
  history.unshift({ id, text, copiedAt: Date.now(), pinned: wasPinned })
  sortClipboardHistory()
  while (history.length > MAX_CLIPBOARD_ITEMS) {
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
  } catch { /* ignore */ } finally {
    pollingClipboard = false
  }
}

function writeClipboard(text) {
  clipboard.writeText(text)
  clipboardRevision += 1
  rememberCopy(text)
}

function readClipboardFiles() {
  try {
    const formats = clipboard.availableFormats()
    if (formats.includes('text/uri-list')) {
      const raw = clipboard.readBuffer('text/uri-list').toString('utf8')
      const paths = raw
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.startsWith('file://'))
        .map(uri => decodeURIComponent(new URL(uri).pathname))
      return resolveFileInfos(paths)
    }
    if (process.platform === 'win32' && clipboard.has('FileNameW')) {
      const raw = clipboard.readBuffer('FileNameW').toString('ucs2').replace(/\0+$/, '')
      if (raw) return resolveFileInfos([raw])
    }
  } catch { /* ignore */ }
  return []
}

function resolveFileInfos(paths) {
  if (!Array.isArray(paths)) return []
  const result = []
  for (const rawPath of paths) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue
    try {
      const stat = fs.statSync(rawPath)
      result.push({
        isFile: stat.isFile(),
        isDirectory: stat.isDirectory(),
        name: path.basename(rawPath),
        path: rawPath
      })
    } catch { /* ignore inaccessible path */ }
  }
  return result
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
  const width = Math.min(INIT_WIDTH, workArea.width)
  const height = Math.min(bounds.height, workArea.height)
  const x = Math.round(workArea.x + (workArea.width - width) / 2)
  const y = Math.round(workArea.y + Math.min(Math.max(48, workArea.height * 0.16), Math.max(0, workArea.height - height)))
  positioning = true
  try {
    win.setBounds({ x, y, width, height })
  } finally {
    positioning = false
  }
}

function setMainHeight(totalHeight) {
  if (!win || win.isDestroyed()) return
  const { workArea } = screen.getDisplayMatching(win.getBounds())
  const bounds = win.getBounds()
  const clamped = Math.max(INIT_HEIGHT, Math.min(Math.round(totalHeight), workArea.height - 24))
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - clamped))
  positioning = true
  try {
    win.setBounds({ x: bounds.x, y, width: bounds.width, height: clamped })
  } finally {
    positioning = false
  }
  if (active && !active.view.webContents.isDestroyed()) {
    const [contentW] = win.getContentSize()
    active.view.setBounds({ x: 0, y: INIT_HEIGHT, width: contentW, height: Math.max(0, clamped - INIT_HEIGHT) })
  }
}

function showWindow() {
  if (!win || win.isDestroyed()) return
  if (!win.isVisible()) positionWindow()
  win.show()
  win.focus()
  if (active && !active.focus && !active.view.webContents.isDestroyed()) {
    active.view.webContents.focus()
  }
  win.webContents.send('orbit:show', { dark: isDarkMode(), shortcut: shortcutLabel })
}

function toggleWindow() {
  if (!win || win.isDestroyed()) return
  if (win.isVisible() && (win.isFocused() || active?.view.webContents.isFocused())) {
    win.hide()
    return
  }
  showWindow()
}

function formatHotkeyDisplay(accel) {
  if (process.platform === 'darwin') {
    return accel
      .replace('CommandOrControl', '⌘')
      .replace('Alt', '⌥')
      .replace('Shift', '⇧')
      .replace('Control', '⌃')
      .replaceAll('+', ' ')
  }
  return accel.replace('CommandOrControl', 'Ctrl').replaceAll('+', ' ')
}

function registerGlobalHotkey(preferred) {
  globalShortcut.unregisterAll()
  registeredHotkey = ''
  shortcutLabel = ''
  const candidates = [...new Set([
    preferred,
    'Alt+Space',
    'CommandOrControl+Shift+Space',
    'Alt+Q'
  ].filter(Boolean))]

  for (const key of candidates) {
    try {
      if (globalShortcut.register(key, toggleWindow)) {
        registeredHotkey = key
        shortcutLabel = formatHotkeyDisplay(key)
        return true
      }
    } catch { /* try next */ }
  }
  return false
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'plugins.json')
}

function statePath() {
  return path.join(app.getPath('userData'), 'state.json')
}

function loadPlugins() {
  const allPaths = [MANAGER_MANIFEST, CLIPBOARD_MANIFEST, SAMPLE_MANIFEST, ...manifests]
  const seenRoots = new Set()
  plugins = allPaths.flatMap(manifest => {
    try {
      const plugin = readPlugin(manifest)
      if (seenRoots.has(plugin.root)) return []
      seenRoots.add(plugin.root)
      plugin.isBuiltin = BUILTIN_MANIFESTS.has(plugin.manifest)
      plugin.isManager = plugin.manifest === MANAGER_MANIFEST
      plugin.isClipboard = plugin.manifest === CLIPBOARD_MANIFEST
      return [plugin]
    } catch (error) {
      console.warn(`${manifest}: ${error.message}`)
      return []
    }
  })
}

function savePlugins(next) {
  const unique = [...new Set(next.filter(p => typeof p === 'string' && !BUILTIN_MANIFESTS.has(p)))]
  const filename = settingsPath()
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  fs.writeFileSync(`${filename}.tmp`, JSON.stringify(unique, null, 2), { mode: 0o600 })
  fs.renameSync(`${filename}.tmp`, filename)
  manifests = unique
  loadPlugins()
  rebuildCatalog()
  notifyChange()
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
          icon: plugin.isManager ? 'settings' : plugin.isClipboard ? 'clipboard' : 'plugin',
          iconUrl,
          label: feature.label,
          hint: feature.explain || plugin.description || feature.commands.join(' · '),
          pluginName: plugin.name,
          keywords: [plugin.name, plugin.description, feature.explain, ...feature.commands].filter(Boolean),
          removable: !plugin.isBuiltin,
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
          fileType: matcher.fileType || 'all',
          extensions: matcher.extensions || [],
          minLength: matcher.minLength ?? 1,
          maxLength: matcher.maxLength ?? 100_000,
          iconUrl,
          plugin,
          feature
        })
      }
    })
  }

  const nativeEntries = [
    {
      id: 'action:import-file',
      type: 'action',
      icon: 'plus',
      label: '安装本地插件',
      hint: '支持 .upx / .zip 安装包或 plugin.json',
      keywords: ['import', 'install', 'upx', 'zip', 'plugin', '导入插件', '安装插件', '本地插件']
    },
    {
      id: 'action:import-dir',
      type: 'action',
      icon: 'folder',
      label: '批量导入插件目录',
      hint: '自动扫描目录下全部 plugin.json 插件',
      keywords: ['import', 'batch', 'scan', 'folder', '批量导入', '扫描插件']
    },
    {
      id: 'action:reload',
      type: 'action',
      icon: 'refresh',
      label: '刷新应用与插件',
      hint: `已索引 ${appEntries.length} 个应用、${plugins.length} 个插件`,
      keywords: ['reload', 'refresh', '刷新', '重新加载']
    },
    {
      id: 'native:ip',
      type: 'action',
      icon: 'network',
      label: '查看并复制本机 IP',
      hint: getLocalIPs().join(' · ') || '未检测到局域网 IPv4',
      keywords: ['ip', 'ipv4', 'network', '本机ip', '局域网']
    },
    {
      id: 'native:lock',
      type: 'action',
      icon: 'lock',
      label: '锁定屏幕',
      hint: '立即锁定当前系统会话',
      keywords: ['lock', 'lockscreen', '锁屏', '锁定']
    }
  ]

  const indexedApps = appEntries.map(item => ({
    ...item,
    iconUrl: item.iconPath ? registerIcon(item.iconPath) : null
  }))

  entries = [
    ...pluginEntries,
    ...nativeEntries,
    ...indexedApps
  ]
  pluginMatchers = matchers
}

function serializeItem(item, pinnedSet) {
  return {
    id: item.id,
    type: item.type,
    icon: item.icon || 'app',
    iconUrl: item.iconUrl || null,
    label: item.label,
    hint: item.hint || '',
    pluginName: item.pluginName || '',
    ranges: item.ranges || [],
    value: item.value,
    pinned: pinnedSet ? pinnedSet.has(item.id) : false,
    removable: Boolean(item.removable),
    manifest: item.removable ? item.manifest : undefined,
    matchType: item.matchType,
    payload: item.payload
  }
}

function searchEntries(rawQuery = '', attachment = null) {
  const usage = usageStore ? usageStore.getUsage() : {}
  const pinnedIds = usageStore ? usageStore.getPinnedIds() : []
  const pinnedSet = new Set(pinnedIds)
  const trimmed = typeof rawQuery === 'string' ? rawQuery.trim() : ''

  // Home state: no query and no attachment -> return Pinned + Recent + Installed Plugins/Apps grids
  if (!trimmed && !attachment) {
    const byId = new Map(entries.map(e => [e.id, e]))
    const pinnedItems = pinnedIds.map(id => byId.get(id)).filter(Boolean).map(i => serializeItem(i, pinnedSet))
    const recentItems = Object.entries(usage)
      .sort((a, b) => (b[1].lastUsed || 0) - (a[1].lastUsed || 0))
      .map(([id]) => byId.get(id))
      .filter(item => item && !pinnedSet.has(item.id))
      .slice(0, 16)
      .map(i => serializeItem(i, pinnedSet))

    const pluginItems = entries
      .filter(e => e.type === 'plugin')
      .slice(0, 24)
      .map(i => serializeItem(i, pinnedSet))

    return {
      mode: 'home',
      dark: isDarkMode(),
      shortcut: shortcutLabel,
      pinned: pinnedItems,
      recent: recentItems,
      plugins: pluginItems
    }
  }

  const ranked = filterAndRankEntries({
    entries,
    matchers: pluginMatchers,
    query: trimmed,
    attachment,
    filter: 'all',
    usage,
    urlCheck: webURL,
    bareUrlCheck: bareDomainURL
  }).slice(0, 64)

  const best = []
  const recommended = []
  const rows = []

  // Dragging or pasting a .upx / .zip / plugin.json offers one-click installation
  if (attachment?.type === 'files' && attachment.data.length === 1 && attachment.data[0].isFile) {
    const f = attachment.data[0]
    const lower = f.name.toLowerCase()
    if (lower.endsWith('.upx') || lower.endsWith('.zip') || lower === 'plugin.json') {
      rows.push({
        id: 'action:install-dropped',
        type: 'action',
        icon: 'plus',
        iconUrl: null,
        label: `安装插件：${f.name}`,
        hint: f.path,
        payload: f.path,
        ranges: []
      })
    }
  }

  for (const item of ranked) {
    const serialized = serializeItem(item, pinnedSet)
    if (item.type === 'calc' || item.type === 'url') {
      rows.push(serialized)
    } else if (item.matchType === 'regex' || item.matchType === 'over' || item.matchType === 'files' || item.matchType === 'img') {
      recommended.push(serialized)
    } else {
      best.push(serialized)
    }
  }

  // Add Bing / Google quick web search recommendations when typing text (like uTools native search)
  if (trimmed && !attachment && trimmed.length <= 120) {
    recommended.push({
      id: 'native:bing',
      type: 'action',
      icon: 'search',
      iconUrl: null,
      label: '必应搜索',
      hint: `在浏览器搜索「${trimmed}」`,
      value: `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}`,
      ranges: []
    })
    recommended.push({
      id: 'native:google',
      type: 'action',
      icon: 'search',
      iconUrl: null,
      label: 'Google 搜索',
      hint: `在浏览器搜索「${trimmed}」`,
      value: `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`,
      ranges: []
    })
  }

  return {
    mode: 'search',
    dark: isDarkMode(),
    shortcut: shortcutLabel,
    rows,
    best: best.slice(0, 16),
    recommended: recommended.slice(0, 16)
  }
}

function closePlugin(isKill = true) {
  if (!active) return
  const closing = active
  active = null
  const wc = closing.view.webContents
  try {
    if (!wc.isDestroyed()) wc.send('orbit:plugin-out', Boolean(isKill))
  } catch { /* ignore */ }
  try {
    win.contentView.removeChildView(closing.view)
  } catch { /* ignore */ }
  webContentsOwners.delete(wc.id)
  setTimeout(() => {
    try {
      if (!wc.isDestroyed()) wc.close()
    } catch { /* ignore */ }
  }, 80)
  if (win && !win.isDestroyed()) {
    win.webContents.send('orbit:plugin', null)
    setMainHeight(currentLauncherHeight)
  }
}

async function openPlugin(plugin, feature, enterType = 'text', enterPayload = null) {
  closePlugin(true)

  const ses = getPluginSession(plugin.id)
  const webPreferences = {
    session: ses,
    nodeIntegration: false,
    sandbox: false,
    contextIsolation: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: false,
    spellcheck: false
  }

  const view = new WebContentsView({ webPreferences })
  const wc = view.webContents
  const iconUrl = registerIcon(feature.icon || plugin.logo)
  const initialPluginHeight = plugin.height || DEFAULT_PLUGIN_HEIGHT

  const state = {
    type: 'main',
    view,
    plugin,
    feature,
    label: feature.label,
    pluginName: plugin.name,
    iconUrl,
    placeholder: null,
    focus: false
  }
  active = state
  webContentsOwners.set(wc.id, state)

  win.contentView.addChildView(view)
  setMainHeight(INIT_HEIGHT + initialPluginHeight)
  win.webContents.send('orbit:plugin', {
    pluginId: plugin.id,
    label: state.label,
    pluginName: state.pluginName,
    iconUrl: state.iconUrl
  })

  wc.setWindowOpenHandler(({ url }) => {
    const safe = webURL(url)
    if (safe) shell.openExternal(safe).catch(console.warn)
    return { action: 'deny' }
  })

  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'Escape') {
      event.preventDefault()
      if (state.type === 'main') closePlugin(true)
    } else if ((input.control || input.meta) && input.key.toLowerCase() === 'd' && state.type === 'main') {
      event.preventDefault()
      detachActivePlugin()
    }
  })

  wc.on('did-finish-load', () => {
    if (wc.isDestroyed()) return
    const payload = enterPayload !== null ? enterPayload : (feature.commands[0] || '')
    wc.send('orbit:plugin-ready')
    wc.send('orbit:plugin-enter', {
      code: feature.code,
      type: enterType,
      payload,
      option: {}
    })
    if (!state.focus) wc.focus()
  })

  if (plugin.main) {
    await wc.loadURL(pathToFileURL(plugin.main).href)
  } else {
    await wc.loadURL('about:blank')
  }
}

function detachActivePlugin() {
  if (!active || !win || win.isDestroyed()) return false
  const state = active
  active = null

  const mainBounds = win.getBounds()
  const [contentW, contentH] = win.getContentSize()
  const detachW = Math.max(INIT_WIDTH, contentW)
  const detachH = Math.max(460, contentH)

  try {
    win.contentView.removeChildView(state.view)
  } catch { /* ignore */ }

  win.webContents.send('orbit:plugin', null)
  setMainHeight(currentLauncherHeight)
  win.hide()

  const detachWin = new BrowserWindow({
    x: mainBounds.x + 24,
    y: mainBounds.y + 24,
    width: detachW,
    height: detachH,
    minWidth: 420,
    minHeight: 280,
    frame: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    trafficLightPosition: { x: 14, y: 20 },
    backgroundColor: getWindowBg(),
    icon: nativeImage.createFromPath(path.join(ROOT, 'assets/orbit.png')),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'detach-preload.cjs'),
      contextIsolation: true,
      sandbox: true
    }
  })

  state.type = 'detach'
  state.detachWin = detachWin
  detachedWindows.set(detachWin.id, state)

  const layoutView = () => {
    if (detachWin.isDestroyed() || state.view.webContents.isDestroyed()) return
    const [w, h] = detachWin.getContentSize()
    state.view.setBounds({ x: 0, y: INIT_HEIGHT, width: w, height: Math.max(0, h - INIT_HEIGHT) })
  }

  detachWin.contentView.addChildView(state.view)
  layoutView()
  detachWin.on('resize', layoutView)

  detachWin.on('closed', () => {
    detachedWindows.delete(detachWin.id)
    const wc = state.view.webContents
    webContentsOwners.delete(wc.id)
    try {
      if (!wc.isDestroyed()) {
        wc.send('orbit:plugin-out', true)
        setTimeout(() => { if (!wc.isDestroyed()) wc.close() }, 60)
      }
    } catch { /* ignore */ }
  })

  detachWin.webContents.once('did-finish-load', () => {
    detachWin.webContents.send('detach:init', {
      dark: isDarkMode(),
      title: `${state.pluginName}${state.label && state.label !== state.pluginName ? ` · ${state.label}` : ''}`,
      iconUrl: state.iconUrl,
      placeholder: state.placeholder,
      focus: state.focus
    })
    detachWin.show()
    detachWin.focus()
    if (!state.view.webContents.isDestroyed()) {
      state.view.webContents.send('orbit:plugin-detach')
      if (!state.focus) state.view.webContents.focus()
    }
  })

  detachWin.loadFile(path.join(__dirname, 'detach.html'))
  return true
}

function createPluginChildWindow(owner, { url, options }) {
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('缺少有效的窗口 HTML 路径')
  }
  const [urlPath, queryPart] = url.split('?')
  const htmlFile = pluginFile(owner.plugin.root, urlPath)
  const opts = options && typeof options === 'object' ? { ...options } : {}
  const ses = getPluginSession(owner.plugin.id)

  const userWebPrefs = opts.webPreferences && typeof opts.webPreferences === 'object' ? { ...opts.webPreferences } : {}
  let childPreload
  if (typeof userWebPrefs.preload === 'string' && userWebPrefs.preload.trim()) {
    childPreload = pluginFile(owner.plugin.root, userWebPrefs.preload)
  }

  const childWin = new BrowserWindow({
    width: Number.isFinite(opts.width) ? opts.width : 800,
    height: Number.isFinite(opts.height) ? opts.height : 600,
    minWidth: opts.minWidth,
    minHeight: opts.minHeight,
    x: opts.x,
    y: opts.y,
    frame: opts.frame !== false,
    transparent: Boolean(opts.transparent),
    resizable: opts.resizable !== false,
    alwaysOnTop: Boolean(opts.alwaysOnTop),
    skipTaskbar: Boolean(opts.skipTaskbar),
    opacity: Number.isFinite(opts.opacity) ? Math.min(1, Math.max(0.1, opts.opacity)) : 1,
    title: typeof opts.title === 'string' ? opts.title : owner.plugin.name,
    backgroundColor: opts.transparent ? undefined : (opts.backgroundColor || getWindowBg()),
    autoHideMenuBar: true,
    show: opts.show !== false,
    webPreferences: {
      session: ses,
      nodeIntegration: false,
      sandbox: false,
      contextIsolation: false,
      webSecurity: false
    }
  })
  childWin.removeMenu()

  const id = nextChildWinId++
  const childState = {
    type: 'child',
    id,
    plugin: owner.plugin,
    feature: owner.feature,
    childWin,
    childPreload: childPreload || null,
    parentContents: owner.view ? owner.view.webContents : owner.childWin?.webContents
  }
  childWindows.set(id, childState)
  webContentsOwners.set(childWin.webContents.id, childState)

  childWin.on('closed', () => {
    childWindows.delete(id)
    webContentsOwners.delete(childWin.webContents.id)
  })

  childWin.webContents.once('did-finish-load', () => {
    if (childState.parentContents && !childState.parentContents.isDestroyed()) {
      childState.parentContents.send('orbit:child-window-ready', id)
    }
  })

  const targetUrl = pathToFileURL(htmlFile).href + (queryPart ? `?${queryPart}` : '')
  childWin.loadURL(targetUrl).catch(console.warn)

  return {
    id,
    methods: [
      'show', 'showInactive', 'hide', 'close', 'destroy', 'focus', 'blur',
      'minimize', 'maximize', 'unmaximize', 'restore', 'center',
      'isVisible', 'isDestroyed', 'isFocused', 'isMinimized', 'isMaximized', 'isAlwaysOnTop',
      'setAlwaysOnTop', 'setBounds', 'getBounds', 'setSize', 'getSize',
      'setPosition', 'getPosition', 'setOpacity', 'getOpacity', 'setTitle',
      'setResizable', 'setSkipTaskbar', 'setIgnoreMouseEvents', 'moveTop'
    ],
    invokes: [],
    webContents: {
      id: childWin.webContents.id,
      methods: ['send', 'reload', 'openDevTools', 'closeDevTools', 'isDevToolsOpened', 'setZoomFactor', 'getZoomFactor'],
      invokes: ['executeJavaScript', 'loadURL', 'insertCSS']
    }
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

async function lockScreen() {
  if (process.platform === 'darwin') {
    await execute('pmset', ['displaysleepnow'])
  } else if (process.platform === 'win32') {
    await execute('rundll32.exe', ['user32.dll,LockWorkStation'])
  } else {
    try {
      await execute('loginctl', ['lock-session'])
    } catch {
      await execute('xdg-screensaver', ['lock'])
    }
  }
}

function openManager(section = 'plugins') {
  const manager = plugins.find(p => p.isManager)
  if (!manager) return
  const feature = manager.features.find(f => f.code === section) || manager.features[0]
  return openPlugin(manager, feature, 'text', section)
}

function handlePluginApiSync(owner, event, method, payload) {
  const db = getPluginDb(owner.plugin.id)
  const targetWin = owner.type === 'detach' ? owner.detachWin : owner.type === 'child' ? owner.childWin : win
  const safeEncrypt = safeStorage.isEncryptionAvailable() ? str => safeStorage.encryptString(str) : null
  const safeDecrypt = safeStorage.isEncryptionAvailable() ? buf => safeStorage.decryptString(buf) : null

  switch (method) {
    case '__getPreloadMeta':
      return {
        preload: owner.type === 'child' ? (owner.childPreload || null) : (owner.plugin.preload || null),
        root: owner.plugin.root
      }
    case 'setExpendHeight':
    case 'setExpandHeight': {
      const h = Number(payload)
      if (!Number.isFinite(h) || h < 1) return false
      if (owner.type === 'main') {
        setMainHeight(INIT_HEIGHT + Math.max(120, Math.round(h)))
        return true
      }
      if (owner.type === 'detach' && owner.detachWin && !owner.detachWin.isDestroyed()) {
        const [w] = owner.detachWin.getSize()
        owner.detachWin.setSize(w, INIT_HEIGHT + Math.max(120, Math.round(h)))
        return true
      }
      return false
    }
    case 'setSubInput': {
      const placeholder = typeof payload?.placeholder === 'string' ? payload.placeholder.slice(0, 160) : ''
      const focus = payload?.isFocus !== false
      owner.placeholder = placeholder
      owner.focus = focus
      if (owner.type === 'main' && win && !win.isDestroyed()) {
        win.webContents.send('orbit:plugin', {
          pluginId: owner.plugin.id,
          label: owner.label,
          pluginName: owner.pluginName,
          iconUrl: owner.iconUrl,
          placeholder,
          focus
        })
        return true
      }
      if (owner.type === 'detach' && owner.detachWin && !owner.detachWin.isDestroyed()) {
        owner.detachWin.webContents.send('detach:subinput', { placeholder, focus })
        return true
      }
      return false
    }
    case 'removeSubInput': {
      owner.placeholder = null
      owner.focus = false
      if (owner.type === 'main' && win && !win.isDestroyed()) {
        win.webContents.send('orbit:plugin', {
          pluginId: owner.plugin.id,
          label: owner.label,
          pluginName: owner.pluginName,
          iconUrl: owner.iconUrl
        })
        return true
      }
      if (owner.type === 'detach' && owner.detachWin && !owner.detachWin.isDestroyed()) {
        owner.detachWin.webContents.send('detach:subinput', null)
        return true
      }
      return false
    }
    case 'setSubInputValue': {
      const text = String(payload ?? '').slice(0, 4096)
      if (owner.type === 'main') win?.webContents.send('orbit:subinput-action', { type: 'value', text })
      else if (owner.type === 'detach') owner.detachWin?.webContents.send('detach:subinput-action', { type: 'value', text })
      return true
    }
    case 'subInputFocus':
    case 'subInputBlur':
    case 'subInputSelect': {
      const action = method.replace('subInput', '').toLowerCase()
      if (owner.type === 'main') win?.webContents.send('orbit:subinput-action', { type: action })
      else if (owner.type === 'detach') owner.detachWin?.webContents.send('detach:subinput-action', { type: action })
      return true
    }
    case 'hideMainWindow':
      if (win && !win.isDestroyed()) win.hide()
      return true
    case 'showMainWindow':
      showWindow()
      return true
    case 'getWindowType':
      return owner.type === 'detach' ? 'detach' : 'main'
    case 'isDarkColors':
      return isDarkMode()
    case 'isDev':
      return !owner.plugin.isBuiltin
    case 'getUser':
      return { avatar: '', nickname: os.userInfo().username || 'Orbit User', type: 'local' }
    case 'getLocalId':
    case 'getNativeId':
      return getNativeId()
    case 'getAppName':
      return 'Orbit'
    case 'getAppVersion':
      return app.getVersion()
    case 'getPath':
      try { return app.getPath(String(payload)) } catch { return '' }
    case 'getFileIcon':
      return ''
    case 'copyText':
      if (typeof payload !== 'string' || payload.length > 5_000_000) return false
      writeClipboard(payload)
      return true
    case 'copyImage': {
      if (typeof payload !== 'string') return false
      const img = payload.startsWith('data:image/')
        ? nativeImage.createFromDataURL(payload)
        : fs.existsSync(payload)
          ? nativeImage.createFromPath(payload)
          : nativeImage.createEmpty()
      if (img.isEmpty()) return false
      clipboard.writeImage(img)
      return true
    }
    case 'copyFile': {
      const files = Array.isArray(payload) ? payload : [payload]
      const valid = files.filter(f => typeof f === 'string' && fs.existsSync(f))
      if (!valid.length) return false
      if (process.platform === 'linux') {
        clipboard.writeBuffer('text/uri-list', Buffer.from(valid.map(f => pathToFileURL(f).href).join('\r\n')))
      } else {
        clipboard.writeText(valid.join('\n'))
      }
      return true
    }
    case 'getCopyedFiles':
      return readClipboardFiles()
    case 'hideMainWindowPasteText':
      if (typeof payload === 'string') writeClipboard(payload)
      if (win && !win.isDestroyed()) win.hide()
      scheduleNativePaste()
      return true
    case 'hideMainWindowPasteImage': {
      if (typeof payload === 'string') {
        const img = payload.startsWith('data:image/')
          ? nativeImage.createFromDataURL(payload)
          : fs.existsSync(payload)
            ? nativeImage.createFromPath(payload)
            : nativeImage.createEmpty()
        if (!img.isEmpty()) clipboard.writeImage(img)
      }
      if (win && !win.isDestroyed()) win.hide()
      scheduleNativePaste()
      return true
    }
    case 'hideMainWindowPasteFile': {
      if (payload) {
        const files = Array.isArray(payload) ? payload : [payload]
        const valid = files.filter(f => typeof f === 'string' && fs.existsSync(f))
        if (valid.length) {
          if (process.platform === 'linux') {
            clipboard.writeBuffer('text/uri-list', Buffer.from(valid.map(f => pathToFileURL(f).href).join('\r\n')))
          } else {
            clipboard.writeText(valid.join('\n'))
          }
        }
      }
      if (win && !win.isDestroyed()) win.hide()
      scheduleNativePaste()
      return true
    }
    case 'hideMainWindowTypeString':
      if (typeof payload === 'string' && payload) writeClipboard(payload)
      if (win && !win.isDestroyed()) win.hide()
      scheduleNativePaste()
      return true
    case 'simulateKeyboardTap':
      return native.simulateKeyboardTap(payload?.key, payload?.modifiers)
    case 'simulateMouseMove':
      return native.simulateMouseMove(payload?.x, payload?.y)
    case 'simulateMouseClick':
      return native.simulateMouseClick(payload?.x, payload?.y, payload?.button, payload?.clicks)
    case 'showOpenDialog': {
      dialogOpen = true
      try {
        return dialog.showOpenDialogSync(targetWin || win, payload || {})
      } finally {
        dialogOpen = false
      }
    }
    case 'showSaveDialog': {
      dialogOpen = true
      try {
        return dialog.showSaveDialogSync(targetWin || win, payload || {})
      } finally {
        dialogOpen = false
      }
    }
    case 'getCursorScreenPoint':
      return screen.getCursorScreenPoint()
    case 'getPrimaryDisplay':
      return screen.getPrimaryDisplay()
    case 'getAllDisplays':
      return screen.getAllDisplays()
    case 'getDisplayNearestPoint':
      return screen.getDisplayNearestPoint(payload)
    case 'getDisplayMatching':
      return screen.getDisplayMatching(payload)
    case 'screenToDipPoint':
      return screen.screenToDipPoint(payload)
    case 'dipToScreenPoint':
      return screen.dipToScreenPoint(payload)
    case 'screenToDipRect':
      return screen.screenToDipRect(targetWin || win, payload)
    case 'dipToScreenRect':
      return screen.dipToScreenRect(targetWin || win, payload)
    case 'getFeatures': {
      const codes = Array.isArray(payload) ? new Set(payload) : null
      return getAllPluginFeatures(owner.plugin)
        .filter(f => !codes || codes.has(f.code))
        .map(f => ({ code: f.code, explain: f.explain || f.label, cmds: f.commands }))
    }
    case 'setFeature': {
      if (!payload || typeof payload.code !== 'string' || !payload.code.trim() || !Array.isArray(payload.cmds)) return false
      const commands = payload.cmds.filter(c => typeof c === 'string' && c.trim()).map(c => c.trim())
      if (!commands.length) return false
      const existing = dynamicFeatures.get(owner.plugin.id) || []
      const label = commands[0]
      const explain = typeof payload.explain === 'string' && payload.explain.trim() ? payload.explain.trim() : label
      const updated = existing.filter(f => f.code !== payload.code.trim())
      updated.push({ code: payload.code.trim(), label, explain, commands, matchers: [], icon: owner.plugin.logo })
      dynamicFeatures.set(owner.plugin.id, updated)
      rebuildCatalog()
      notifyChange()
      return true
    }
    case 'removeFeature': {
      if (typeof payload !== 'string') return false
      const existing = dynamicFeatures.get(owner.plugin.id) || []
      const updated = existing.filter(f => f.code !== payload)
      if (updated.length === existing.length) return false
      dynamicFeatures.set(owner.plugin.id, updated)
      rebuildCatalog()
      notifyChange()
      return true
    }
    case 'redirect': {
      const targetLabel = Array.isArray(payload?.label) ? payload.label[1] || payload.label[0] : payload?.label
      const targetPluginName = Array.isArray(payload?.label) ? payload.label[0] : null
      for (const p of plugins) {
        if (targetPluginName && p.name !== targetPluginName) continue
        for (const f of getAllPluginFeatures(p)) {
          if (f.label === targetLabel || f.commands.includes(targetLabel) || f.code === targetLabel) {
            setImmediate(() => openPlugin(p, f, 'text', payload?.payload ?? targetLabel))
            return true
          }
        }
      }
      return false
    }
    case 'createBrowserWindow':
      return createPluginChildWindow(owner, payload)
    case 'pluginBrowserWindowMethod': {
      const child = childWindows.get(payload?.id)
      if (!child || child.plugin.id !== owner.plugin.id || child.childWin.isDestroyed()) return null
      const target = payload.target === 'webContents' ? child.childWin.webContents : child.childWin
      const fn = target?.[payload.method]
      if (typeof fn !== 'function') return null
      return fn.apply(target, Array.isArray(payload.args) ? payload.args : [])
    }
    case 'dbPut':
      return db.put(payload)
    case 'dbGet':
      return db.get(payload)
    case 'dbRemove':
      return db.remove(payload)
    case 'dbBulkDocs':
      return db.bulkDocs(payload)
    case 'dbAllDocs':
      return db.allDocs(payload)
    case 'dbPostAttachment':
      return db.postAttachment(payload?.docId, payload?.attachment, payload?.type)
    case 'dbGetAttachment':
      return db.getAttachment(payload)
    case 'dbGetAttachmentType':
      return db.getAttachmentType(payload)
    case 'dbStorageSetItem':
      return db.setItem(payload?.key, payload?.value)
    case 'dbStorageGetItem':
      return db.getItem(payload)
    case 'dbStorageRemoveItem':
      return db.removeItem(payload)
    case 'dbCryptoStorageSetItem':
      return db.setCryptoItem(payload?.key, payload?.value, safeEncrypt)
    case 'dbCryptoStorageGetItem':
      return db.getCryptoItem(payload, safeDecrypt)
    default:
      return null
  }
}

function wireIPC() {
  const fromLauncher = event => win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
  const findOwner = event => webContentsOwners.get(event.sender.id) || null
  const isManagerSender = event => findOwner(event)?.plugin?.isManager === true
  const isClipboardSender = event => findOwner(event)?.plugin?.isClipboard === true

  // Unified uTools-compatible plugin.api IPC
  ipcMain.on('plugin.api', (event, method, payload) => {
    const owner = findOwner(event)
    if (!owner) {
      if (event.returnValue !== undefined) event.returnValue = null
      return
    }
    // Async fire-and-forget methods
    if (method === 'outPlugin') {
      if (owner.type === 'main') setImmediate(() => closePlugin(Boolean(payload)))
      else if (owner.type === 'detach' && !owner.detachWin.isDestroyed()) owner.detachWin.close()
      return
    }
    if (method === 'shellOpenExternal') {
      const url = typeof payload === 'string' && webURL(payload)
      if (url) shell.openExternal(url).catch(console.warn)
      return
    }
    if (method === 'shellOpenPath') {
      if (typeof payload === 'string' && payload.trim()) shell.openPath(payload).catch(console.warn)
      return
    }
    if (method === 'shellShowItemInFolder') {
      if (typeof payload === 'string' && payload.trim()) shell.showItemInFolder(payload)
      return
    }
    if (method === 'shellBeep') {
      shell.beep()
      return
    }
    if (method === 'showNotification') {
      const body = typeof payload?.body === 'string' ? payload.body.trim() : ''
      if (body && Notification.isSupported()) {
        new Notification({ title: owner.plugin.name || 'Orbit', body: body.slice(0, 240) }).show()
      }
      return
    }
    if (method === 'findInPage') {
      if (typeof payload?.text === 'string' && payload.text) event.sender.findInPage(payload.text, payload.options)
      return
    }
    if (method === 'stopFindInPage') {
      event.sender.stopFindInPage(payload || 'clearSelection')
      return
    }
    if (method === 'startDrag') {
      const files = Array.isArray(payload) ? payload : [payload]
      const first = files.find(f => typeof f === 'string' && fs.existsSync(f))
      if (first) {
        const icon = nativeImage.createFromPath(path.join(ROOT, 'assets/orbit.png')).resize({ width: 32, height: 32 })
        event.sender.startDrag({ file: first, files: files.filter(f => fs.existsSync(f)), icon })
      }
      return
    }
    if (method === 'sendToParent') {
      const parent = owner.parentContents
      if (parent && !parent.isDestroyed() && typeof payload?.channel === 'string') {
        parent.send(payload.channel, ...(Array.isArray(payload.args) ? payload.args : []))
      }
      return
    }
    if (method === 'registerTool') {
      if (typeof payload === 'string') {
        const set = registeredTools.get(owner.plugin.id) || new Set()
        set.add(payload)
        registeredTools.set(owner.plugin.id, set)
      }
      return
    }
    if (method === 'unregisterTool') {
      registeredTools.get(owner.plugin.id)?.delete(payload)
      return
    }
    if (method === 'hideMainWindow' && payload === false) {
      if (win && !win.isDestroyed()) win.hide()
      return
    }

    try {
      event.returnValue = handlePluginApiSync(owner, event, method, payload)
    } catch (error) {
      event.returnValue = { __orbitError: true, message: error.message }
    }
  })

  ipcMain.handle('plugin.api', async (event, method, payload) => {
    const owner = findOwner(event)
    if (!owner) return null
    const db = getPluginDb(owner.plugin.id)
    switch (method) {
      case 'shellTrashItem':
        if (typeof payload !== 'string') return false
        await shell.trashItem(payload)
        return true
      case 'desktopCaptureSources':
        return desktopCapturer.getSources(payload || { types: ['screen', 'window'] })
      case 'screenCapture': {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } })
        return sources[0]?.thumbnail?.toDataURL() || null
      }
      case 'pluginBrowserWindowInvoke': {
        const child = childWindows.get(payload?.id)
        if (!child || child.plugin.id !== owner.plugin.id || child.childWin.isDestroyed()) return null
        const target = payload.target === 'webContents' ? child.childWin.webContents : child.childWin
        const fn = target?.[payload.method]
        if (typeof fn !== 'function') return null
        return await fn.apply(target, Array.isArray(payload.args) ? payload.args : [])
      }
      case 'dbPromisePut': return db.put(payload)
      case 'dbPromiseGet': return db.get(payload)
      case 'dbPromiseRemove': return db.remove(payload)
      case 'dbPromiseBulkDocs': return db.bulkDocs(payload)
      case 'dbPromiseAllDocs': return db.allDocs(payload)
      case 'dbPromisePostAttachment': return db.postAttachment(payload?.docId, payload?.attachment, payload?.type)
      case 'dbPromiseGetAttachment': return db.getAttachment(payload)
      case 'dbPromiseGetAttachmentType': return db.getAttachmentType(payload)
      case 'readCurrentFolderPath': return native.readCurrentFolderPath()
      case 'readCurrentBrowserUrl': return native.readCurrentBrowserUrl()
      default: return null
    }
  })

  // Launcher IPCs
  ipcMain.handle('orbit:search', (event, query, attachment) => (
    fromLauncher(event) ? searchEntries(query, attachment) : null
  ))

  ipcMain.handle('orbit:open-manager', (event, section) => (
    fromLauncher(event) ? openManager(section || 'plugins') : null
  ))

  ipcMain.handle('orbit:toggle-home-pin', (event, id) => {
    if (!fromLauncher(event) || typeof id !== 'string') return false
    const pinned = usageStore.togglePinnedId(id)
    notifyChange()
    return pinned
  })

  ipcMain.handle('orbit:remove-plugin', (event, manifest) => (
    fromLauncher(event) ? removeInstalledPlugin(manifest) : false
  ))

  ipcMain.handle('orbit:read-paste', event => {
    if (!fromLauncher(event)) return null
    const files = readClipboardFiles()
    if (files.length) return { type: 'files', data: files }
    const img = clipboard.readImage()
    if (img && !img.isEmpty()) return { type: 'img', data: img.toDataURL() }
    const text = clipboard.readText()
    if (text && (text.includes('\n') || text.length > 120)) return { type: 'text', data: text }
    return { type: 'inline-text', data: text || '' }
  })

  ipcMain.handle('orbit:resolve-files', (event, paths) => (
    fromLauncher(event) ? resolveFileInfos(paths) : []
  ))

  ipcMain.handle('orbit:detach-plugin', event => (
    fromLauncher(event) ? detachActivePlugin() : false
  ))

  ipcMain.handle('orbit:toggle-devtools', event => {
    if (!fromLauncher(event) || !active) return false
    const wc = active.view.webContents
    if (wc.isDevToolsOpened()) { wc.closeDevTools(); return false }
    wc.openDevTools({ mode: 'detach' })
    return true
  })

  ipcMain.handle('orbit:reload-plugin', event => {
    if (!fromLauncher(event) || !active) return false
    active.view.webContents.reload()
    return true
  })

  ipcMain.on('orbit:plugin-menu', event => {
    if (!fromLauncher(event) || !active) return
    const menu = Menu.buildFromTemplate([
      { label: '分离为独立窗口 (Ctrl+D)', click: () => detachActivePlugin() },
      { label: '重新加载插件', click: () => active?.view.webContents.reload() },
      { label: '切换开发者工具', click: () => {
        const wc = active?.view.webContents
        if (!wc) return
        if (wc.isDevToolsOpened()) wc.closeDevTools()
        else wc.openDevTools({ mode: 'detach' })
      } },
      { label: '打开插件目录', click: () => active && shell.openPath(active.plugin.root) },
      { type: 'separator' },
      { label: '退出插件 (Esc)', click: () => closePlugin(true) }
    ])
    menu.popup({ window: win })
  })

  ipcMain.on('orbit:item-menu', (event, item) => {
    if (!fromLauncher(event) || !item?.id) return
    const pinnedSet = new Set(usageStore.getPinnedIds())
    const isPinned = pinnedSet.has(item.id)
    const template = [
      {
        label: isPinned ? '从首页取消固定' : '固定到首页',
        click: () => {
          usageStore.togglePinnedId(item.id)
          notifyChange()
        }
      }
    ]
    if (item.removable && item.manifest) {
      template.push(
        { label: '打开插件目录', click: () => shell.openPath(path.dirname(item.manifest)) },
        { type: 'separator' },
        {
          label: '移除此插件',
          click: () => savePlugins(manifests.filter(m => m !== item.manifest))
        }
      )
    }
    Menu.buildFromTemplate(template).popup({ window: win })
  })

  ipcMain.on('orbit:set-height', (event, height) => {
    if (!fromLauncher(event) || active || !Number.isFinite(height)) return
    currentLauncherHeight = Math.max(INIT_HEIGHT, Math.min(MAX_LAUNCHER_HEIGHT, Math.round(height)))
    setMainHeight(currentLauncherHeight)
  })

  ipcMain.on('orbit:hide', event => { if (fromLauncher(event)) win.hide() })
  ipcMain.on('orbit:close-plugin', event => { if (fromLauncher(event)) closePlugin(true) })
  ipcMain.on('orbit:input', (event, text) => {
    if (fromLauncher(event) && active && typeof text === 'string') {
      active.view.webContents.send('orbit:subinput-change', text.slice(0, 4096))
    }
  })

  ipcMain.handle('orbit:execute', async (event, id, payload) => {
    if (!fromLauncher(event)) return null

    if (id === 'calc') {
      const value = typeof payload === 'string' ? payload : ''
      if (!value) return null
      writeClipboard(value)
      return { message: `已复制计算结果：${value}` }
    }

    if (id === 'url' || id === 'native:bing' || id === 'native:google') {
      const raw = typeof payload === 'string' ? payload : ''
      const url = webURL(raw) || bareDomainURL(raw)
      if (!url) throw new Error('请输入有效的 HTTP 或 HTTPS 网址')
      await shell.openExternal(url)
      win.hide()
      return null
    }

    if (id === 'native:ip') {
      const ips = getLocalIPs()
      const text = ips.length ? ips[0].split(' ')[0] : '127.0.0.1'
      writeClipboard(text)
      return { message: `已复制本机 IP：${text}` }
    }

    if (id === 'native:lock') {
      win.hide()
      await lockScreen()
      return null
    }

    if (id === 'action:install-dropped') {
      if (typeof payload !== 'string' || !payload) return null
      const installed = installPluginPackage(payload, installedPluginsDir())
      if (!manifests.includes(installed.manifest) && !BUILTIN_MANIFESTS.has(installed.manifest)) {
        savePlugins([...manifests, installed.manifest])
      } else {
        loadPlugins()
        rebuildCatalog()
        notifyChange()
      }
      return { message: `已安装插件「${installed.plugin.name}」` }
    }

    if (id === 'action:import-file') {
      dialogOpen = true
      try {
        const res = await dialog.showOpenDialog(win, {
          title: '安装本地插件（.upx / .zip / plugin.json）',
          properties: ['openFile'],
          filters: [
            { name: '插件包或清单', extensions: ['upx', 'zip', 'json'] }
          ]
        })
        if (res.canceled) return null
        const installed = installPluginPackage(res.filePaths[0], installedPluginsDir())
        if (!manifests.includes(installed.manifest) && !BUILTIN_MANIFESTS.has(installed.manifest)) {
          savePlugins([...manifests, installed.manifest])
        } else {
          loadPlugins()
          rebuildCatalog()
          notifyChange()
        }
        return { message: `已安装插件「${installed.plugin.name}」` }
      } finally {
        dialogOpen = false
      }
    }

    if (id === 'action:import-dir') {
      dialogOpen = true
      try {
        const res = await dialog.showOpenDialog(win, {
          title: '选择包含多个插件的目录（自动扫描 plugin.json）',
          properties: ['openDirectory']
        })
        if (res.canceled) return null
        const found = discoverPluginManifests(res.filePaths[0])
        const added = found.filter(f => !manifests.includes(f) && !BUILTIN_MANIFESTS.has(f))
        if (added.length) savePlugins([...manifests, ...added])
        return { message: added.length ? `批量导入了 ${added.length} 个插件` : '未发现可导入的新插件' }
      } finally {
        dialogOpen = false
      }
    }

    if (id === 'action:reload') {
      iconUrlByPath.clear()
      appEntries = desktopApps()
      hydrateAndExtractAppIcons(appEntries)
      loadPlugins()
      rebuildCatalog()
      notifyChange()
      return { message: `已刷新 ${appEntries.length} 个应用、${plugins.length} 个插件` }
    }

    if (typeof id === 'string' && id.startsWith('matcher:')) {
      const matcher = pluginMatchers.find(m => m.id === id)
      if (!matcher) return null
      usageStore?.record(`plugin:${matcher.plugin.id}:${matcher.feature.code}`)
      await openPlugin(matcher.plugin, matcher.feature, matcher.matchType, payload)
      return null
    }

    const item = entries.find(e => e.id === id)
    if (!item) return null

    if (item.type === 'plugin') {
      usageStore?.record(item.id)
      await openPlugin(item.plugin, item.feature, 'text', item.feature.commands[0] || '')
      return null
    }

    if (item.type === 'app') {
      usageStore?.record(item.id)
      await launchDesktopApp(item)
      win.hide()
      return null
    }

    return null
  })

  // Detached window chrome IPCs
  const findDetached = event => {
    const bw = BrowserWindow.fromWebContents(event.sender)
    return bw ? detachedWindows.get(bw.id) : null
  }
  ipcMain.on('detach:pin', (event, value) => {
    const st = findDetached(event)
    if (st && !st.detachWin.isDestroyed()) st.detachWin.setAlwaysOnTop(Boolean(value))
  })
  ipcMain.on('detach:minimize', event => findDetached(event)?.detachWin.minimize())
  ipcMain.on('detach:maximize', event => {
    const w = findDetached(event)?.detachWin
    if (!w) return
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
  })
  ipcMain.on('detach:close', event => findDetached(event)?.detachWin.close())
  ipcMain.on('detach:reload', event => findDetached(event)?.view.webContents.reload())
  ipcMain.on('detach:devtools', event => {
    const wc = findDetached(event)?.view.webContents
    if (!wc) return
    if (wc.isDevToolsOpened()) wc.closeDevTools()
    else wc.openDevTools({ mode: 'detach' })
  })
  ipcMain.on('detach:input', (event, text) => {
    const st = findDetached(event)
    if (st && !st.view.webContents.isDestroyed()) {
      st.view.webContents.send('orbit:subinput-change', String(text ?? '').slice(0, 4096))
    }
  })

  // Built-in Management Center privileged IPCs (strictly scoped to manager plugin)
  ipcMain.handle('manager:state', event => {
    if (!isManagerSender(event)) return null
    return {
      appVersion: app.getVersion(),
      platform: process.platform,
      nativeInfo: native.info(),
      prefs: usageStore.getPrefs(),
      shortcut: shortcutLabel,
      registeredHotkey,
      appCount: appEntries.length,
      plugins: plugins.map(p => ({
        id: p.id,
        name: p.name,
        version: p.version,
        description: p.description,
        author: p.author,
        manifest: p.manifest,
        root: p.root,
        isBuiltin: p.isBuiltin,
        iconUrl: registerIcon(p.logo),
        features: getAllPluginFeatures(p).map(f => ({
          code: f.code,
          label: f.label,
          explain: f.explain,
          commands: f.commands,
          matchers: (f.matchers || []).map(m => `${m.type}: ${m.label}`)
        })),
        tools: [...new Set([...(p.tools || []), ...(registeredTools.get(p.id) || [])])]
      }))
    }
  })

  ipcMain.handle('manager:update-prefs', (event, patch) => {
    if (!isManagerSender(event) || !patch || typeof patch !== 'object') return null
    const next = usageStore.updatePrefs(patch)
    if ('theme' in patch) applyThemeEverywhere()
    if ('hotkey' in patch) registerGlobalHotkey(next.hotkey)
    if ('clipboardAutoStart' in patch) {
      recording = Boolean(next.clipboardAutoStart)
      if (!recording) history.length = 0
    }
    notifyChange()
    return { prefs: next, shortcut: shortcutLabel, registeredHotkey }
  })

  ipcMain.handle('manager:import-file', async event => {
    if (!isManagerSender(event)) return null
    dialogOpen = true
    try {
      const res = await dialog.showOpenDialog(win, {
        title: '安装本地插件（.upx / .zip / plugin.json）',
        properties: ['openFile'],
        filters: [{ name: '插件包或清单', extensions: ['upx', 'zip', 'json'] }]
      })
      if (res.canceled) return { canceled: true }
      const installed = installPluginPackage(res.filePaths[0], installedPluginsDir())
      if (!manifests.includes(installed.manifest) && !BUILTIN_MANIFESTS.has(installed.manifest)) {
        savePlugins([...manifests, installed.manifest])
      } else {
        loadPlugins()
        rebuildCatalog()
        notifyChange()
      }
      return { name: installed.plugin.name }
    } finally {
      dialogOpen = false
    }
  })

  ipcMain.handle('manager:import-dir', async event => {
    if (!isManagerSender(event)) return null
    dialogOpen = true
    try {
      const res = await dialog.showOpenDialog(win, {
        title: '批量导入插件目录',
        properties: ['openDirectory']
      })
      if (res.canceled) return { canceled: true }
      const found = discoverPluginManifests(res.filePaths[0])
      const added = found.filter(f => !manifests.includes(f) && !BUILTIN_MANIFESTS.has(f))
      if (added.length) savePlugins([...manifests, ...added])
      return { added: added.length, totalFound: found.length }
    } finally {
      dialogOpen = false
    }
  })

  ipcMain.handle('manager:remove-plugin', (event, manifest) => (
    isManagerSender(event) ? removeInstalledPlugin(manifest) : false
  ))

  ipcMain.handle('manager:open-plugin', (event, pluginId, featureCode) => {
    if (!isManagerSender(event)) return false
    const plugin = plugins.find(p => p.id === pluginId)
    if (!plugin) return false
    const feature = getAllPluginFeatures(plugin).find(f => f.code === featureCode) || plugin.features[0]
    setImmediate(() => openPlugin(plugin, feature, 'text', feature.commands[0] || ''))
    return true
  })

  ipcMain.handle('manager:open-folder', (event, folder) => {
    if (!isManagerSender(event) || typeof folder !== 'string') return false
    shell.openPath(folder).catch(console.warn)
    return true
  })

  // Built-in Clipboard History plugin privileged IPCs (strictly scoped to clipboard plugin)
  ipcMain.handle('clipboard:list', event => {
    if (!isClipboardSender(event)) return null
    return { recording, items: history.map(i => ({ ...i })) }
  })
  ipcMain.handle('clipboard:toggle', async event => {
    if (!isClipboardSender(event)) return false
    if (recording) {
      recording = false
      history.length = 0
    } else {
      lastCopy = await readClipboard()
      recording = true
    }
    clipboardRevision += 1
    return recording
  })
  ipcMain.handle('clipboard:copy', (event, text) => {
    if (!isClipboardSender(event) || typeof text !== 'string') return false
    writeClipboard(text)
    if (win && !win.isDestroyed()) win.hide()
    return true
  })
  ipcMain.handle('clipboard:pin', (event, id) => {
    if (!isClipboardSender(event)) return false
    const item = history.find(h => h.id === id)
    if (!item) return false
    item.pinned = !item.pinned
    sortClipboardHistory()
    return item.pinned
  })
  ipcMain.handle('clipboard:delete', (event, id) => {
    if (!isClipboardSender(event)) return false
    const idx = history.findIndex(h => h.id === id)
    if (idx === -1) return false
    history.splice(idx, 1)
    return true
  })
  ipcMain.handle('clipboard:clear', event => {
    if (!isClipboardSender(event)) return false
    const kept = history.filter(h => h.pinned)
    history.length = 0
    history.push(...kept)
    return true
  })
}

async function start() {
  usageStore = new UsageStore(statePath())
  const prefs = usageStore.getPrefs()
  recording = prefs.clipboardAutoStart !== false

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
  hydrateAndExtractAppIcons(appEntries)
  rebuildCatalog()

  session.defaultSession.protocol.handle(ICON_SCHEME, async request => {
    try {
      const url = new URL(request.url)
      if (url.host !== 'asset') return new Response(null, { status: 404 })
      const file = iconRegistry.get(url.pathname.slice(1))
      if (!file) return new Response(null, { status: 404 })
      return await net.fetch(pathToFileURL(file).href)
    } catch {
      return new Response(null, { status: 404 })
    }
  })

  nativeTheme.on('updated', () => {
    if (usageStore.getPrefs().theme === 'system') applyThemeEverywhere()
  })

  const icon = nativeImage.createFromPath(path.join(ROOT, 'assets/orbit.png'))
  win = new BrowserWindow({
    width: INIT_WIDTH,
    height: INIT_HEIGHT,
    resizable: false,
    frame: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: getWindowBg(),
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
    if (dialogOpen || !usageStore.getPrefs().hideOnBlur) return
    clearTimeout(blurTimer)
    blurTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || dialogOpen) return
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

  registerGlobalHotkey(prefs.hotkey)

  const trayIcon = process.platform === 'darwin' ? icon.resize({ width: 18, height: 18 }) : icon
  tray = new Tray(trayIcon)
  tray.setToolTip('Orbit')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `呼出 Orbit (${shortcutLabel || 'Alt Space'})`, click: showWindow },
    { label: '管理中心 / 设置', click: () => { showWindow(); openManager('settings') } },
    {
      label: '刷新应用与插件',
      click: () => {
        iconUrlByPath.clear()
        appEntries = desktopApps()
        hydrateAndExtractAppIcons(appEntries)
        loadPlugins()
        rebuildCatalog()
        notifyChange()
      }
    },
    { type: 'separator' },
    { label: '退出', role: 'quit' }
  ]))
  tray.on('click', toggleWindow)

  if (recording) {
    readClipboard().then(text => { lastCopy = text || '' }).catch(() => {})
  }
  setInterval(pollClipboard, 600).unref()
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
