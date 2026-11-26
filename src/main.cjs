'use strict'

const {
  app, BrowserWindow, WebContentsView, clipboard, desktopCapturer, dialog,
  globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification,
  protocol, safeStorage, screen, session, shell, Tray, webContents
} = require('electron')
const { execFile, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const { callOpenAiCompatible } = require('./ai-client.cjs')
const {
  bareDomainURL, desktopApps, discoverPluginManifests, parseExecCommand,
  pluginFile, readPlugin, webURL
} = require('./catalog.cjs')
const { installPluginPackage } = require('./installer.cjs')
const { DEFAULT_MCP_PORT, LocalMcpServer } = require('./mcp-server.cjs')
const native = require('./native.cjs')
const { PluginDatabase } = require('./plugin-db.cjs')
const { PluginScheduler, validateCron } = require('./scheduler.cjs')
const { filterAndRankEntries } = require('./search.cjs')
const { buildSuperPanelPayload } = require('./superpanel.cjs')
const { UsageStore } = require('./usage.cjs')

const execute = promisify(execFile)

// Observed uTools 7.8.0 window geometry & color constants (REA Evidence ev_a8cb152e...)
const INIT_WIDTH = 800
const INIT_HEIGHT = 56
const DEFAULT_PLUGIN_HEIGHT = 600
const MAX_LAUNCHER_HEIGHT = 656
const LIGHT_BG = '#f5f5f7'
const DARK_BG = '#1e1e1f'
const MAX_CLIPBOARD_ITEMS = 80

const ICON_SCHEME = 'orbit-icon'
const ROOT = path.join(__dirname, '..')
const APISDK_PATH = path.join(__dirname, 'apisdk.cjs')
const TPL_PATH = path.join(__dirname, 'tpl.html')
const MANAGER_MANIFEST = fs.realpathSync(path.join(ROOT, 'builtin/manager/plugin.json'))
const CLIPBOARD_MANIFEST = fs.realpathSync(path.join(ROOT, 'builtin/clipboard/plugin.json'))
const SAMPLE_MANIFEST = fs.realpathSync(path.join(ROOT, 'examples/quick-notes/plugin.json'))
const BUILTIN_MANIFESTS = new Set([MANAGER_MANIFEST, CLIPBOARD_MANIFEST, SAMPLE_MANIFEST])

protocol.registerSchemesAsPrivileged([
  { scheme: ICON_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

let win
let superPanelWin = null
let floatBallWin = null
let floatBallRestoreTimer = null
let mcpServer = null
let scheduler = null
let tray
let active = null
let usageStore
let quitting = false
let dialogOpen = false
let shortcutLabel = ''
let registeredHotkey = ''
let superPanelShortcutLabel = ''
let registeredSuperPanelHotkey = ''
let manifests = []
let plugins = []
let appEntries = []
let entries = []
let pluginMatchers = []
let recording = true
let lastCopy = ''
let lastCopyTimestamp = 0
let lastAutoPastedAt = 0
let lastActiveWindow = { app: '', title: '' }
let clipboardRevision = 0
let pollingClipboard = false
let useNativeClipboard = false
let blurTimer = null
let userMoved = false
let positioning = false
let currentLauncherHeight = INIT_HEIGHT
let nextChildWinId = 1
let nextToolCallId = 1
let nextMainPushReqId = 1
let iconExtractGeneration = 0

const MAX_BACKGROUND_PLUGINS = 6
const history = []
const iconRegistry = new Map()
const iconUrlByPath = new Map()
const pluginDbs = new Map()
const dynamicFeatures = new Map()
const registeredTools = new Map()
const pendingToolCalls = new Map()
const pendingMainPush = new Map()
const pluginSessions = new Map()
const webContentsOwners = new Map()
const backgroundPlugins = new Map()
const detachedWindows = new Map()
const childWindows = new Map()
const ubrowserWindows = new Map()
const activeAiControllers = new Map()
const registeredCustomShortcuts = new Map()
let nextUBrowserId = 1

function isDarkMode() {
  const pref = usageStore?.getPrefs().theme || 'system'
  if (pref === 'dark') return true
  if (pref === 'light') return false
  return nativeTheme.shouldUseDarkColors
}

function getWindowBg() {
  return isDarkMode() ? DARK_BG : LIGHT_BG
}

function isAcrylicActive() {
  const pref = usageStore ? usageStore.getPrefs().acrylic !== false : true
  return pref && (process.platform === 'darwin' || process.platform === 'win32')
}

function getGlassWindowOptions() {
  if (!isAcrylicActive()) {
    return {
      roundedCorners: true,
      hasShadow: true,
      backgroundColor: getWindowBg()
    }
  }
  if (process.platform === 'darwin') {
    return {
      vibrancy: 'under-window',
      visualEffectState: 'active',
      roundedCorners: true,
      hasShadow: true,
      backgroundColor: '#00000000'
    }
  }
  if (process.platform === 'win32') {
    return {
      backgroundMaterial: 'acrylic',
      roundedCorners: true,
      hasShadow: true,
      backgroundColor: '#00000000'
    }
  }
  return {
    roundedCorners: true,
    hasShadow: true,
    backgroundColor: getWindowBg()
  }
}

function applyThemeEverywhere() {
  const dark = isDarkMode()
  const acrylic = isAcrylicActive()
  const bg = acrylic ? '#00000000' : getWindowBg()
  if (win && !win.isDestroyed()) {
    win.setBackgroundColor(bg)
    win.webContents.send('orbit:theme', { dark, acrylic })
  }
  for (const state of detachedWindows.values()) {
    if (!state.detachWin.isDestroyed()) {
      state.detachWin.setBackgroundColor(getWindowBg())
      state.detachWin.webContents.send('detach:theme', dark)
    }
  }
  if (superPanelWin && !superPanelWin.isDestroyed()) {
    superPanelWin.setBackgroundColor(bg)
    superPanelWin.webContents.send('superpanel:theme', { dark, acrylic })
  }
  if (floatBallWin && !floatBallWin.isDestroyed()) {
    floatBallWin.webContents.send('floatball:theme', dark)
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
  if (typeof ses.registerPreloadScript === 'function') {
    ses.registerPreloadScript({ type: 'frame', filePath: APISDK_PATH })
  } else if (typeof ses.setPreloads === 'function') {
    ses.setPreloads([APISDK_PATH])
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
  lastCopyTimestamp = Date.now()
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

function resolveAutoPastePayload() {
  const secs = Number(usageStore?.getPrefs().autoPasteSeconds || 0)
  if (!secs || (secs > 0 && Date.now() - lastCopyTimestamp > secs * 1000)) return null
  if (secs > 0 && lastCopyTimestamp <= lastAutoPastedAt) return null
  const files = readClipboardFiles()
  if (files.length) {
    lastAutoPastedAt = lastCopyTimestamp || Date.now()
    return { attachment: { type: 'files', data: files } }
  }
  const img = clipboard.readImage()
  if (img && !img.isEmpty()) {
    lastAutoPastedAt = lastCopyTimestamp || Date.now()
    return { attachment: { type: 'img', data: img.toDataURL() } }
  }
  const text = clipboard.readText()
  if (text && text.trim()) {
    lastAutoPastedAt = lastCopyTimestamp || Date.now()
    if (text.includes('\n') || text.length > 120) return { attachment: { type: 'text', data: text } }
    return { prefill: text.trim() }
  }
  return null
}

function showWindow(extra = {}) {
  if (!win || win.isDestroyed()) return
  const wasHidden = !win.isVisible()
  if (wasHidden) {
    if (native.available) {
      const aw = native.getActiveWindowInfo()
      if (aw && (aw.app || aw.title) && !/orbit/i.test(aw.app || '')) {
        lastActiveWindow = aw
      }
    }
    positionWindow()
  }
  let showExtra = { ...extra }
  if (wasHidden && !active && !showExtra.prefill && !showExtra.attachment) {
    const auto = resolveAutoPastePayload()
    if (auto) showExtra = { ...showExtra, ...auto }
  }
  win.show()
  win.focus()
  if (active && !active.focus && !active.view.webContents.isDestroyed()) {
    active.view.webContents.focus()
  }
  const placeholder = usageStore?.getPrefs().placeholder || 'Hi, Orbit'
  win.webContents.send('orbit:show', { dark: isDarkMode(), acrylic: isAcrylicActive(), shortcut: shortcutLabel, placeholder, ...showExtra })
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
  registeredSuperPanelHotkey = ''
  superPanelShortcutLabel = ''
  registeredCustomShortcuts.clear()

  const prefs = usageStore ? usageStore.getPrefs() : {}
  const candidates = [...new Set([
    preferred || prefs.hotkey,
    'Alt+Space',
    'CommandOrControl+Shift+Space',
    'Alt+Q'
  ].filter(Boolean))]

  for (const key of candidates) {
    try {
      if (globalShortcut.register(key, toggleWindow)) {
        registeredHotkey = key
        shortcutLabel = formatHotkeyDisplay(key)
        break
      }
    } catch { /* try next */ }
  }

  if (prefs.superPanelEnabled !== false) {
    const spCandidates = [...new Set([
      prefs.superPanelHotkey,
      'Alt+Q',
      'CommandOrControl+Shift+E'
    ].filter(k => k && k !== registeredHotkey))]
    for (const key of spCandidates) {
      try {
        if (globalShortcut.register(key, () => { showSuperPanel().catch(console.warn) })) {
          registeredSuperPanelHotkey = key
          superPanelShortcutLabel = formatHotkeyDisplay(key)
          break
        }
      } catch { /* try next */ }
    }
  }

  // Register user-defined global shortcuts mapped to plugins or commands
  if (usageStore) {
    for (const sc of usageStore.getShortcuts()) {
      if (!sc.enabled || !sc.accelerator || !sc.targetId) continue
      if (sc.accelerator === registeredHotkey || sc.accelerator === registeredSuperPanelHotkey) continue
      try {
        const ok = globalShortcut.register(sc.accelerator, () => {
          triggerShortcutTarget(sc.targetId).catch(console.warn)
        })
        if (ok) registeredCustomShortcuts.set(sc.id, sc.accelerator)
      } catch { /* ignore invalid or conflicting shortcut */ }
    }
  }

  return Boolean(registeredHotkey)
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
  const disabledSet = new Set(usageStore ? usageStore.getDisabledPlugins() : [])

  for (const plugin of plugins) {
    if (!plugin.isManager && disabledSet.has(plugin.id)) continue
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
          app: matcher.app || [],
          title: matcher.title || null,
          minLength: matcher.minLength ?? 1,
          maxLength: matcher.maxLength ?? 100_000,
          iconUrl,
          plugin,
          feature
        })
      }
    })
  }

  const bgCount = backgroundPlugins.size
  const detachCount = detachedWindows.size
  const clearHint = bgCount || detachCount
    ? `当前有 ${bgCount} 个后台驻留插件${detachCount ? `、${detachCount} 个分离窗口` : ''} · 回车清理后台释放内存`
    : '当前无后台驻留插件（可在偏好设置中管理后台保活）'

  const nativeEntries = [
    {
      id: 'native:clear',
      type: 'action',
      icon: 'clear',
      label: 'clear',
      hint: clearHint,
      keywords: ['clear', 'kill', '清理', '清理后台', '清理插件', '释放内存', '结束后台']
    },
    {
      id: 'native:superpanel',
      type: 'action',
      icon: 'super',
      label: '超级面板',
      hint: `在光标处呼出上下文超级面板${superPanelShortcutLabel ? ` (${superPanelShortcutLabel})` : ''}`,
      keywords: ['super', 'superpanel', '超级面板', '快捷面板']
    },
    {
      id: 'native:floatball',
      type: 'action',
      icon: 'super',
      label: '切换桌面悬浮球',
      hint: usageStore?.getPrefs().floatBallEnabled ? '当前已开启悬浮球 · 回车关闭' : '在桌面显示 uTools 8.0 风格悬浮球（支持隐藏 30 分钟自动恢复）',
      keywords: ['floatball', 'ball', 'topdot', '悬浮球', '桌面悬浮球']
    },
    {
      id: 'native:screenshot',
      type: 'action',
      icon: 'capture',
      label: '区域截图',
      hint: '交互框选屏幕区域，自动复制到剪贴板并附着到搜索框',
      keywords: ['screenshot', 'capture', 'jt', '截图', '区域截图', '截屏']
    },
    {
      id: 'native:colorpick',
      type: 'action',
      icon: 'colorpick',
      label: '屏幕取色',
      hint: '9×9 像素放大镜实时拾取屏幕颜色并复制 HEX 色值',
      keywords: ['color', 'colorpick', 'picker', 'qs', '取色', '拾色器']
    },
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
      id: 'native:clear-clipboard',
      type: 'action',
      icon: 'clipboard',
      label: '清空剪贴板历史',
      hint: `当前已记录 ${history.length} 条（保留置顶项）`,
      keywords: ['clearclip', '清空剪贴板', '清理剪贴板']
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
    },
    {
      id: 'native:restart',
      type: 'action',
      icon: 'refresh',
      label: '重启 Orbit',
      hint: '重新启动 Orbit 启动器',
      keywords: ['restart', 'relaunch', '重启']
    },
    {
      id: 'native:quit',
      type: 'action',
      icon: 'lock',
      label: '退出 Orbit',
      hint: '退出 Orbit 与全部后台插件',
      keywords: ['quit', 'exit', '退出']
    }
  ]

  const localOpenEntries = (usageStore ? usageStore.getLocalOpen() : []).map(item => ({
    id: item.id,
    type: 'localopen',
    icon: item.isUrl ? 'url' : 'localopen',
    iconUrl: null,
    label: item.name,
    hint: item.target,
    keywords: [item.name, ...(item.keywords || []), '本地启动', 'localopen'],
    target: item.target,
    isUrl: Boolean(item.isUrl)
  }))

  const indexedApps = appEntries.map(item => ({
    ...item,
    iconUrl: item.iconPath ? registerIcon(item.iconPath) : null
  }))

  entries = [
    ...pluginEntries,
    ...localOpenEntries,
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
      acrylic: isAcrylicActive(),
      shortcut: shortcutLabel,
      placeholder: usageStore?.getPrefs().placeholder || 'Hi, Orbit',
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
    activeWindow: lastActiveWindow,
    filter: 'all',
    usage,
    urlCheck: webURL,
    bareUrlCheck: bareDomainURL
  }).slice(0, 64)

  if (trimmed && !attachment) {
    dispatchMainPushForQuery(trimmed)
  }

  const best = []
  const recommended = []
  const rows = []

  // Dragging or pasting a file/folder offers one-click install (for packages) or Local Open
  if (attachment?.type === 'files' && attachment.data.length === 1) {
    const f = attachment.data[0]
    const lower = f.name.toLowerCase()
    if (f.isFile && (lower.endsWith('.upx') || lower.endsWith('.zip') || lower === 'plugin.json')) {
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
    rows.push({
      id: 'action:add-localopen-dropped',
      type: 'action',
      icon: 'localopen',
      iconUrl: null,
      label: `加入「本地启动」：${f.name}`,
      hint: f.path,
      payload: f.path,
      ranges: []
    })
  }

  for (const item of ranked) {
    const serialized = serializeItem(item, pinnedSet)
    if (item.type === 'calc' || item.type === 'url') {
      rows.push(serialized)
    } else if (item.matchType === 'regex' || item.matchType === 'over' || item.matchType === 'files' || item.matchType === 'img' || item.matchType === 'window') {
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
    acrylic: isAcrylicActive(),
    shortcut: shortcutLabel,
    placeholder: usageStore?.getPrefs().placeholder || 'Hi, Orbit',
    rows,
    best: best.slice(0, 16),
    recommended: recommended.slice(0, 16)
  }
}

function destroyPluginState(state) {
  if (!state?.view) return
  const wc = state.view.webContents
  try {
    if (!wc.isDestroyed()) wc.send('orbit:plugin-out', true)
  } catch { /* ignore */ }
  webContentsOwners.delete(wc.id)
  setTimeout(() => {
    try {
      if (!wc.isDestroyed()) wc.close()
    } catch { /* ignore */ }
  }, 80)
}

function getRunningPluginSummary() {
  const list = []
  if (active) {
    list.push({ pluginId: active.plugin.id, pluginName: active.plugin.name, mode: 'active', label: active.label })
  }
  for (const bg of backgroundPlugins.values()) {
    list.push({ pluginId: bg.plugin.id, pluginName: bg.plugin.name, mode: 'background', label: bg.label, lastUsedAt: bg.lastUsedAt })
  }
  for (const det of detachedWindows.values()) {
    list.push({ pluginId: det.plugin.id, pluginName: det.plugin.name, mode: 'detach', label: det.label })
  }
  return list
}

function killPluginProcess(pluginId) {
  let count = 0
  if (active?.plugin.id === pluginId) {
    closePlugin(true)
    count += 1
  }
  const bg = backgroundPlugins.get(pluginId)
  if (bg) {
    backgroundPlugins.delete(pluginId)
    destroyPluginState(bg)
    count += 1
  }
  for (const det of [...detachedWindows.values()]) {
    if (det.plugin.id === pluginId && !det.detachWin.isDestroyed()) {
      det.detachWin.close()
      count += 1
    }
  }
  if (count) {
    rebuildCatalog()
    notifyChange()
  }
  return count
}

function clearBackgroundPlugins(includeDetached = false) {
  let killed = 0
  for (const [id, bg] of [...backgroundPlugins.entries()]) {
    backgroundPlugins.delete(id)
    destroyPluginState(bg)
    killed += 1
  }
  if (includeDetached) {
    for (const det of [...detachedWindows.values()]) {
      if (!det.detachWin.isDestroyed()) {
        det.detachWin.close()
        killed += 1
      }
    }
  }
  rebuildCatalog()
  notifyChange()
  return killed
}

function closePlugin(isKill = false) {
  if (!active) return
  const closing = active
  active = null
  const wc = closing.view.webContents
  try {
    win.contentView.removeChildView(closing.view)
  } catch { /* ignore */ }

  const noKeepAliveSet = new Set(usageStore ? usageStore.getNoKeepAlivePlugins() : [])
  const shouldKeepAlive = !isKill
    && !quitting
    && !closing.plugin.isManager
    && usageStore?.getPrefs().keepPluginsAlive !== false
    && !noKeepAliveSet.has(closing.plugin.id)
    && !wc.isDestroyed()

  if (shouldKeepAlive) {
    try { wc.send('orbit:plugin-out', false) } catch { /* ignore */ }
    closing.type = 'background'
    closing.lastUsedAt = Date.now()
    const prev = backgroundPlugins.get(closing.plugin.id)
    if (prev && prev !== closing) destroyPluginState(prev)
    backgroundPlugins.set(closing.plugin.id, closing)

    // Evict oldest warm views beyond cap
    while (backgroundPlugins.size > MAX_BACKGROUND_PLUGINS) {
      let oldestKey = null
      let oldestTime = Infinity
      for (const [k, v] of backgroundPlugins.entries()) {
        if ((v.lastUsedAt || 0) < oldestTime) {
          oldestTime = v.lastUsedAt || 0
          oldestKey = k
        }
      }
      if (!oldestKey) break
      const victim = backgroundPlugins.get(oldestKey)
      backgroundPlugins.delete(oldestKey)
      destroyPluginState(victim)
    }
    rebuildCatalog()
  } else {
    destroyPluginState(closing)
  }

  if (win && !win.isDestroyed()) {
    win.webContents.send('orbit:plugin', null)
    setMainHeight(currentLauncherHeight)
  }
}

function resolvePluginEntryUrl(plugin) {
  if (plugin.devMain) return plugin.devMain
  if (plugin.main) return pathToFileURL(plugin.main).href
  if (plugin.isTemplate) return pathToFileURL(TPL_PATH).href
  return 'about:blank'
}

function forwardPluginKeyEvent(wc, code, modifiers = []) {
  if (!wc || wc.isDestroyed() || typeof code !== 'string') return
  const keyMap = {
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Enter: 'Return',
    NumpadEnter: 'Return',
    Tab: 'Tab',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Escape: 'Escape'
  }
  const keyCode = keyMap[code] || code
  try {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  } catch { /* ignore */ }
}

async function ensureBackgroundPluginForMainPush(plugin) {
  if (active?.plugin.id === plugin.id && !active.view.webContents.isDestroyed()) {
    return active.view.webContents
  }
  const existing = backgroundPlugins.get(plugin.id)
  if (existing && !existing.view.webContents.isDestroyed()) {
    return existing.view.webContents
  }
  const ses = getPluginSession(plugin.id)
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      nodeIntegration: false,
      sandbox: false,
      contextIsolation: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: false,
      spellcheck: false
    }
  })
  const state = {
    type: 'background',
    view,
    plugin,
    feature: plugin.features[0],
    label: plugin.name,
    pluginName: plugin.name,
    iconUrl: registerIcon(plugin.logo),
    placeholder: null,
    focus: false,
    lastUsedAt: Date.now()
  }
  backgroundPlugins.set(plugin.id, state)
  webContentsOwners.set(view.webContents.id, state)
  await view.webContents.loadURL(resolvePluginEntryUrl(plugin))
  view.webContents.send('orbit:plugin-ready')
  return view.webContents
}

function dispatchMainPushForQuery(query) {
  const disabledSet = new Set(usageStore ? usageStore.getDisabledPlugins() : [])
  const lowerQ = query.toLowerCase()
  for (const plugin of plugins) {
    if (plugin.isManager || disabledSet.has(plugin.id)) continue
    for (const feature of getAllPluginFeatures(plugin)) {
      if (!feature.mainPush) continue
      let matched = feature.commands.some(c => c.toLowerCase().startsWith(lowerQ) || lowerQ.startsWith(c.toLowerCase()))
      let matchType = 'text'
      if (!matched) {
        for (const m of feature.matchers || []) {
          if (m.type === 'over' && query.length >= m.minLength && query.length <= m.maxLength) {
            matched = true; matchType = 'over'; break
          }
          if (m.type === 'regex' && m.match && query.length >= m.minLength && query.length <= m.maxLength) {
            try {
              const last = m.match.lastIndexOf('/')
              const re = new RegExp(m.match.slice(1, last), m.match.slice(last + 1))
              if (re.test(query)) { matched = true; matchType = 'regex'; break }
            } catch { /* ignore */ }
          }
        }
      }
      if (!matched) continue
      const reqId = `mp:${nextMainPushReqId++}`
      const action = { code: feature.code, type: matchType, payload: query, option: {} }
      pendingMainPush.set(reqId, {
        key: `${plugin.id}:${feature.code}`,
        pluginId: plugin.id,
        pluginName: plugin.name,
        iconUrl: registerIcon(feature.icon || plugin.logo),
        code: feature.code,
        query,
        action
      })
      ensureBackgroundPluginForMainPush(plugin)
        .then(wc => {
          if (!wc.isDestroyed()) wc.send('orbit:main-push', reqId, action)
        })
        .catch(() => pendingMainPush.delete(reqId))
    }
  }
}

async function openPlugin(plugin, feature, enterType = 'text', enterPayload = null) {
  const iconUrl = registerIcon(feature.icon || plugin.logo)
  const initialPluginHeight = plugin.height || DEFAULT_PLUGIN_HEIGHT
  const payload = enterPayload !== null ? enterPayload : (feature.commands[0] || '')
  const autoDetachSet = new Set(usageStore ? usageStore.getAutoDetachPlugins() : [])
  const shouldAutoDetach = !plugin.isManager && !feature.mainHide && autoDetachSet.has(plugin.id)

  // Headless mainHide feature: run invisibly in background without expanding main launcher
  if (feature.mainHide) {
    const wc = await ensureBackgroundPluginForMainPush(plugin)
    if (!wc.isDestroyed()) {
      wc.send('orbit:plugin-enter', {
        code: feature.code,
        type: enterType,
        payload,
        option: {}
      })
    }
    if (win && !win.isDestroyed()) win.hide()
    return
  }

  closePlugin(false)

  // Instant re-entry if plugin is warm in background cache (only when single-instance)
  const cached = plugin.single !== false ? backgroundPlugins.get(plugin.id) : null
  if (cached && cached.view && !cached.view.webContents.isDestroyed()) {
    backgroundPlugins.delete(plugin.id)
    cached.type = 'main'
    cached.plugin = plugin
    cached.feature = feature
    cached.label = feature.label
    cached.pluginName = plugin.name
    cached.iconUrl = iconUrl
    cached.placeholder = null
    cached.focus = false
    active = cached
    webContentsOwners.set(cached.view.webContents.id, cached)

    win.contentView.addChildView(cached.view)
    setMainHeight(INIT_HEIGHT + initialPluginHeight)
    win.webContents.send('orbit:plugin', {
      pluginId: plugin.id,
      label: cached.label,
      pluginName: cached.pluginName,
      iconUrl: cached.iconUrl,
      isMatch: enterType !== 'text'
    })
    cached.view.webContents.send('orbit:plugin-enter', {
      code: feature.code,
      type: enterType,
      payload,
      option: {}
    })
    if (!cached.focus) cached.view.webContents.focus()
    rebuildCatalog()
    if (shouldAutoDetach) setImmediate(() => detachActivePlugin())
    return
  }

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
    iconUrl: state.iconUrl,
    isMatch: enterType !== 'text'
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
      if (state.type === 'main') closePlugin(false)
    } else if ((input.control || input.meta) && input.key.toLowerCase() === 'd' && state.type === 'main') {
      event.preventDefault()
      detachActivePlugin()
    }
  })

  wc.on('did-finish-load', () => {
    if (wc.isDestroyed()) return
    wc.send('orbit:plugin-ready')
    wc.send('orbit:plugin-enter', {
      code: feature.code,
      type: enterType,
      payload,
      option: {}
    })
    if (!state.focus) wc.focus()
    if (shouldAutoDetach && active === state) {
      setImmediate(() => detachActivePlugin())
    }
  })

  await wc.loadURL(resolvePluginEntryUrl(plugin))
}

function ensureSuperPanelWindow() {
  if (superPanelWin && !superPanelWin.isDestroyed()) return superPanelWin
  superPanelWin = new BrowserWindow({
    width: 340,
    height: 240,
    resizable: false,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    ...getGlassWindowOptions(),
    webPreferences: {
      preload: path.join(__dirname, 'superpanel-preload.cjs'),
      contextIsolation: true,
      sandbox: true
    }
  })
  superPanelWin.on('blur', () => {
    if (superPanelWin && !superPanelWin.isDestroyed() && superPanelWin.isVisible()) {
      superPanelWin.hide()
    }
  })
  superPanelWin.on('closed', () => {
    superPanelWin = null
  })
  superPanelWin.loadFile(path.join(__dirname, 'superpanel.html')).catch(console.warn)
  return superPanelWin
}

function captureSuperPanelContext() {
  const ctx = {
    type: 'empty',
    data: null,
    activeWindow: native.available ? native.getActiveWindowInfo() : { app: '', title: '' },
    folderPath: native.available ? native.readCurrentFolderPath() : '',
    browserUrl: native.available ? native.readCurrentBrowserUrl() : ''
  }
  const files = readClipboardFiles()
  if (files.length) {
    ctx.type = 'files'
    ctx.data = files
    return ctx
  }
  const img = clipboard.readImage()
  if (img && !img.isEmpty()) {
    ctx.type = 'img'
    ctx.data = img.toDataURL()
    return ctx
  }
  const text = clipboard.readText()
  if (text && text.trim()) {
    ctx.type = 'text'
    ctx.data = text
  }
  return ctx
}

async function showSuperPanel() {
  const sp = ensureSuperPanelWindow()
  if (sp.webContents.isLoading()) {
    await new Promise(resolve => sp.webContents.once('did-finish-load', resolve))
  }
  const context = captureSuperPanelContext()
  const payload = buildSuperPanelPayload({
    dark: isDarkMode(),
    context,
    entries,
    matchers: pluginMatchers,
    pinnedIds: usageStore ? usageStore.getSuperPanelPins() : [],
    urlCheck: webURL,
    bareUrlCheck: bareDomainURL
  })

  const cursor = screen.getCursorScreenPoint()
  const { workArea } = screen.getDisplayNearestPoint(cursor)
  const w = 340
  const h = sp.getBounds().height || 240
  const x = Math.max(workArea.x + 8, Math.min(cursor.x - Math.round(w / 2), workArea.x + workArea.width - w - 8))
  const y = Math.max(workArea.y + 8, Math.min(cursor.y + 12, workArea.y + workArea.height - h - 8))
  const acrylic = isAcrylicActive()
  payload.acrylic = acrylic
  sp.setBackgroundColor(acrylic ? '#00000000' : getWindowBg())
  sp.setBounds({ x, y, width: w, height: h })
  sp.webContents.send('superpanel:show', payload)
  sp.show()
  sp.focus()
}

async function triggerShortcutTarget(targetId) {
  if (!targetId || typeof targetId !== 'string') return
  if (targetId === 'native:superpanel') {
    await showSuperPanel()
    return
  }
  if (targetId === 'native:clear') {
    const killed = clearBackgroundPlugins(false)
    showWindow()
    if (Notification.isSupported()) {
      new Notification({ title: 'Orbit', body: killed ? `已清理 ${killed} 个后台运行插件` : '当前无后台驻留插件' }).show()
    }
    return
  }
  const item = entries.find(e => e.id === targetId)
  if (!item) return
  if (item.type === 'plugin') {
    showWindow()
    usageStore?.record(item.id)
    await openPlugin(item.plugin, item.feature, 'text', item.feature.commands[0] || '')
    return
  }
  if (item.type === 'localopen') {
    usageStore?.record(item.id)
    if (item.isUrl) {
      const safe = webURL(item.target) || bareDomainURL(item.target)
      if (safe) await shell.openExternal(safe)
    } else {
      await shell.openPath(item.target)
    }
    return
  }
  if (item.type === 'app') {
    usageStore?.record(item.id)
    await launchDesktopApp(item)
  }
}

// ===== uTools 8.0.2 Desktop Floating Ball (with 30-min temporary hide auto-restore) =====
function clearFloatBallTimer() {
  if (floatBallRestoreTimer) {
    clearTimeout(floatBallRestoreTimer)
    floatBallRestoreTimer = null
  }
}

function ensureFloatBallWindow() {
  if (floatBallWin && !floatBallWin.isDestroyed()) return floatBallWin
  const { workArea } = screen.getPrimaryDisplay()
  const saved = usageStore?.getPrefs().floatBallPos
  const x = Number.isFinite(saved?.x) ? saved.x : workArea.x + workArea.width - 78
  const y = Number.isFinite(saved?.y) ? saved.y : workArea.y + Math.round(workArea.height * 0.42)
  floatBallWin = new BrowserWindow({
    x,
    y,
    width: 56,
    height: 56,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'floatball-preload.cjs'),
      contextIsolation: true,
      sandbox: true
    }
  })
  floatBallWin.on('closed', () => { floatBallWin = null })
  floatBallWin.webContents.once('did-finish-load', () => {
    floatBallWin?.webContents.send('floatball:theme', isDarkMode())
  })
  floatBallWin.loadFile(path.join(__dirname, 'floatball.html')).catch(console.warn)
  return floatBallWin
}

function syncFloatBall() {
  clearFloatBallTimer()
  const prefs = usageStore ? usageStore.getPrefs() : {}
  if (!prefs.floatBallEnabled) {
    if (floatBallWin && !floatBallWin.isDestroyed()) floatBallWin.hide()
    return
  }
  const hiddenUntil = Number(prefs.floatBallHiddenUntil || 0)
  const remaining = hiddenUntil - Date.now()
  if (remaining > 1000) {
    if (floatBallWin && !floatBallWin.isDestroyed()) floatBallWin.hide()
    floatBallRestoreTimer = setTimeout(() => {
      usageStore?.updatePrefs({ floatBallHiddenUntil: 0 })
      syncFloatBall()
    }, remaining)
    if (typeof floatBallRestoreTimer.unref === 'function') floatBallRestoreTimer.unref()
    return
  }
  if (hiddenUntil) usageStore?.updatePrefs({ floatBallHiddenUntil: 0 })
  const fb = ensureFloatBallWindow()
  if (!fb.isVisible()) fb.showInactive()
}

function hideFloatBallTemporarily(minutes = 30) {
  const until = Date.now() + minutes * 60_000
  usageStore?.updatePrefs({ floatBallHiddenUntil: until })
  syncFloatBall()
  if (Notification.isSupported()) {
    new Notification({ title: 'Orbit 悬浮球', body: `悬浮球已隐藏，将在 ${minutes} 分钟后自动恢复` }).show()
  }
}

// ===== uTools 8.0 Local MCP Server (AI Agent Connection) =====
function collectMcpTools() {
  const list = [
    {
      name: 'orbit_search',
      description: '在 Orbit 启动器中搜索应用、插件与本地启动项（支持中文拼音与首字母）',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', description: '搜索关键词或拼音' } },
        required: ['query']
      }
    },
    {
      name: 'orbit_list_plugins',
      description: '列出 Orbit 中所有已安装插件及其功能指令',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'orbit_open_plugin',
      description: '打开指定的 Orbit/uTools 插件功能',
      inputSchema: {
        type: 'object',
        properties: {
          pluginName: { type: 'string', description: '插件名称' },
          command: { type: 'string', description: '功能指令或 code（可选）' },
          payload: { type: 'string', description: '传入文本负载（可选）' }
        },
        required: ['pluginName']
      }
    },
    {
      name: 'orbit_clipboard_list',
      description: '读取 Orbit 最近记录的剪贴板文本历史',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'number', description: '返回条数上限（默认 10）' } }
      }
    },
    {
      name: 'orbit_clear_background',
      description: '执行 clear 指令清理所有后台驻留插件并释放内存',
      inputSchema: { type: 'object', properties: {} }
    }
  ]

  const disabledSet = new Set(usageStore ? usageStore.getDisabledPlugins() : [])
  const seen = new Set(list.map(t => t.name))
  for (const plugin of plugins) {
    if (plugin.isManager || disabledSet.has(plugin.id)) continue
    const toolNames = [...new Set([...(plugin.tools || []), ...(registeredTools.get(plugin.id) || [])])]
    for (const toolName of toolNames) {
      if (seen.has(toolName)) continue
      seen.add(toolName)
      list.push({
        name: toolName,
        description: `[${plugin.name}] ${plugin.description || toolName}`,
        pluginId: plugin.id,
        inputSchema: { type: 'object', properties: {} }
      })
    }
  }
  return list
}

function invokePluginWebContentsTool(wc, name, args) {
  return new Promise((resolve, reject) => {
    const callId = nextToolCallId++
    const timer = setTimeout(() => {
      pendingToolCalls.delete(callId)
      reject(new Error(`Plugin tool "${name}" timed out after 15s`))
    }, 15_000)
    pendingToolCalls.set(callId, {
      resolve: val => { clearTimeout(timer); resolve(val) },
      reject: err => { clearTimeout(timer); reject(err) }
    })
    wc.send('orbit:invoke-tool', { callId, name, args })
  })
}

async function invokeMcpTool(name, args = {}) {
  if (name === 'orbit_search') {
    const res = searchEntries(String(args.query || ''), null)
    return {
      rows: (res.rows || []).map(i => ({ id: i.id, label: i.label, hint: i.hint })),
      best: (res.best || []).slice(0, 10).map(i => ({ id: i.id, label: i.label, hint: i.hint, type: i.type }))
    }
  }
  if (name === 'orbit_list_plugins') {
    return plugins.map(p => ({
      id: p.id,
      name: p.name,
      version: p.version,
      description: p.description,
      features: getAllPluginFeatures(p).map(f => ({ code: f.code, commands: f.commands }))
    }))
  }
  if (name === 'orbit_open_plugin') {
    const pName = String(args.pluginName || '').toLowerCase()
    const targetPlugin = plugins.find(p => p.name.toLowerCase() === pName || p.name.toLowerCase().includes(pName))
    if (!targetPlugin) throw new Error(`未找到插件：${args.pluginName}`)
    const feats = getAllPluginFeatures(targetPlugin)
    const cmd = args.command ? String(args.command).toLowerCase() : ''
    const feat = (cmd && feats.find(f => f.code.toLowerCase() === cmd || f.commands.some(c => c.toLowerCase() === cmd))) || feats[0]
    if (!feat) throw new Error(`插件 ${targetPlugin.name} 没有可打开的功能`)
    showWindow()
    await openPlugin(targetPlugin, feat, 'text', args.payload !== undefined ? String(args.payload) : (feat.commands[0] || ''))
    return { opened: targetPlugin.name, feature: feat.code }
  }
  if (name === 'orbit_clipboard_list') {
    const limit = Math.max(1, Math.min(50, Number(args.limit) || 10))
    return history.slice(0, limit).map(h => ({ text: h.text, pinned: h.pinned, copiedAt: h.copiedAt }))
  }
  if (name === 'orbit_clear_background') {
    const killed = clearBackgroundPlugins(false)
    return { cleared: killed }
  }

  // Dispatch to plugin-registered tool handler
  const meta = collectMcpTools().find(t => t.name === name && t.pluginId)
  if (!meta) throw new Error(`Unknown MCP tool: ${name}`)
  const plugin = plugins.find(p => p.id === meta.pluginId)
  if (!plugin) throw new Error(`Plugin for tool "${name}" is not loaded`)

  let wc = null
  if (active?.plugin.id === plugin.id && !active.view.webContents.isDestroyed()) {
    wc = active.view.webContents
  } else if (backgroundPlugins.has(plugin.id) && !backgroundPlugins.get(plugin.id).view.webContents.isDestroyed()) {
    wc = backgroundPlugins.get(plugin.id).view.webContents
  } else {
    for (const det of detachedWindows.values()) {
      if (det.plugin.id === plugin.id && !det.view.webContents.isDestroyed()) {
        wc = det.view.webContents
        break
      }
    }
  }
  if (!wc) {
    await openPlugin(plugin, plugin.features[0], 'text', '')
    await new Promise(r => setTimeout(r, 300))
    wc = active?.plugin.id === plugin.id ? active.view.webContents : null
  }
  if (!wc || wc.isDestroyed()) throw new Error(`Failed to activate plugin "${plugin.name}" for tool "${name}"`)
  return await invokePluginWebContentsTool(wc, name, args)
}

async function syncMcpServer() {
  if (!mcpServer) {
    mcpServer = new LocalMcpServer({
      getTools: () => collectMcpTools(),
      callTool: (name, args) => invokeMcpTool(name, args)
    })
  }
  const prefs = usageStore ? usageStore.getPrefs() : {}
  if (prefs.mcpEnabled) {
    return await mcpServer.start(Number(prefs.mcpPort) || DEFAULT_MCP_PORT)
  }
  return await mcpServer.stop()
}

// ===== uTools 8.0 Plugin Task Scheduler =====
async function executeScheduledTask(task) {
  if (task.pluginId) {
    const plugin = plugins.find(p => p.id === task.pluginId)
    if (!plugin) throw new Error('目标插件未安装')
    const info = { id: task.id, name: task.name, payload: task.payload ?? '' }
    if (active?.plugin.id === plugin.id && !active.view.webContents.isDestroyed()) {
      active.view.webContents.send('orbit:schedule-trigger', info)
      return
    }
    const bg = backgroundPlugins.get(plugin.id)
    if (bg && !bg.view.webContents.isDestroyed()) {
      bg.view.webContents.send('orbit:schedule-trigger', info)
      return
    }
    const feat = plugin.features[0]
    if (feat) {
      await openPlugin(plugin, feat, 'schedule', task.payload ?? '')
      setTimeout(() => {
        if (active?.plugin.id === plugin.id && !active.view.webContents.isDestroyed()) {
          active.view.webContents.send('orbit:schedule-trigger', info)
        }
      }, 350).unref()
    }
    return
  }
  if (task.targetId) {
    await triggerShortcutTarget(task.targetId)
  }
}

// ===== uTools ubrowser Engine, Screen Color Pick & FFmpeg Discovery =====
function getUBrowserSession() {
  return session.fromPartition('persist:orbit-ubrowser')
}

function getIdleUBrowsersList() {
  const list = []
  for (const [id, entry] of ubrowserWindows.entries()) {
    if (!entry.win || entry.win.isDestroyed()) {
      ubrowserWindows.delete(id)
      continue
    }
    if (!entry.busy) {
      list.push({ id, url: entry.win.webContents.getURL(), title: entry.win.getTitle() })
    }
  }
  return list
}

async function runUBrowserQueue({ options = {}, queue = [] }) {
  const opts = options && typeof options === 'object' ? options : {}
  let entry = null
  if (typeof opts.id === 'number' && ubrowserWindows.has(opts.id)) {
    const candidate = ubrowserWindows.get(opts.id)
    if (candidate?.win && !candidate.win.isDestroyed()) entry = candidate
  }
  if (!entry) {
    for (const candidate of ubrowserWindows.values()) {
      if (!candidate.busy && candidate.win && !candidate.win.isDestroyed()) {
        entry = candidate
        break
      }
    }
  }
  if (!entry) {
    const id = nextUBrowserId++
    const bw = new BrowserWindow({
      width: Number.isFinite(opts.width) ? opts.width : 1024,
      height: Number.isFinite(opts.height) ? opts.height : 720,
      show: Boolean(opts.show),
      alwaysOnTop: Boolean(opts.alwaysOnTop),
      autoHideMenuBar: true,
      webPreferences: {
        session: getUBrowserSession(),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    })
    entry = { id, win: bw, busy: true }
    ubrowserWindows.set(id, entry)
    bw.on('closed', () => ubrowserWindows.delete(id))
  }

  entry.busy = true
  const bw = entry.win
  const wc = bw.webContents
  const results = []
  let skipDepth = 0

  try {
    for (const step of queue) {
      if (!step || typeof step.method !== 'string') continue
      if (bw.isDestroyed()) throw new Error('ubrowser window closed')
      const { method, args = [] } = step

      if (method === 'end') {
        if (skipDepth > 0) skipDepth -= 1
        continue
      }
      if (skipDepth > 0) {
        if (method === 'when') skipDepth += 1
        continue
      }

      if (method === 'goto') {
        const url = webURL(args[0]) || bareDomainURL(args[0])
        if (!url) throw new Error(`Invalid ubrowser URL: ${args[0]}`)
        await wc.loadURL(url, args[1] && typeof args[1] === 'object' ? { extraHeaders: Object.entries(args[1]).map(([k, v]) => `${k}: ${v}`).join('\n') } : undefined)
      } else if (method === 'show') {
        bw.show()
      } else if (method === 'hide') {
        bw.hide()
      } else if (method === 'useragent') {
        if (typeof args[0] === 'string') wc.setUserAgent(args[0])
      } else if (method === 'viewport') {
        const w = Number(args[0])
        const h = Number(args[1])
        if (Number.isFinite(w) && Number.isFinite(h)) bw.setContentSize(Math.round(w), Math.round(h))
      } else if (method === 'css') {
        if (typeof args[0] === 'string') await wc.insertCSS(args[0])
      } else if (method === 'javascript') {
        const res = await wc.executeJavaScript(String(args[0] || ''), true)
        if (res && typeof res === 'object' && res.__ubErr) throw new Error(res.message)
        if (res && typeof res === 'object' && Object.hasOwn(res, 'data')) results.push(res.data)
        else if (res !== undefined) results.push(res)
      } else if (method === 'when') {
        const res = await wc.executeJavaScript(String(args[0] || ''), true)
        const cond = Boolean(res && typeof res === 'object' && Object.hasOwn(res, 'data') ? res.data : res)
        if (!cond) skipDepth = 1
      } else if (method === 'wait') {
        if (typeof args[0] === 'number') {
          await new Promise(r => setTimeout(r, Math.min(60_000, Math.max(0, args[0]))))
        } else {
          const code = String(args[0] || '')
          const timeout = Math.min(120_000, Number(args[1]) || 30_000)
          const interval = Math.max(50, Number(args[2]) || 300)
          const deadline = Date.now() + timeout
          let matched = false
          while (Date.now() < deadline && !bw.isDestroyed()) {
            const res = await wc.executeJavaScript(code, true)
            const val = res && typeof res === 'object' && Object.hasOwn(res, 'data') ? res.data : res
            if (val) { matched = true; break }
            await new Promise(r => setTimeout(r, interval))
          }
          if (!matched) throw new Error('ubrowser wait timeout')
        }
      } else if (method === 'value') {
        const [sel, val] = args
        await wc.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) { el.value = ${JSON.stringify(val ?? '')}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } })()`, true)
      } else if (method === 'check') {
        const [sel, checked] = args
        await wc.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) { el.checked = ${Boolean(checked)}; el.dispatchEvent(new Event('change', { bubbles: true })); } })()`, true)
      } else if (method === 'focus') {
        await wc.executeJavaScript(`(() => { document.querySelector(${JSON.stringify(args[0])})?.focus() })()`, true)
      } else if (method === 'scroll') {
        const [x, y] = args
        if (typeof x === 'string') {
          await wc.executeJavaScript(`(() => { document.querySelector(${JSON.stringify(x)})?.scrollIntoView() })()`, true)
        } else {
          await wc.executeJavaScript(`window.scrollTo(${Number(x) || 0}, ${Number(y) || 0})`, true)
        }
      } else if (method === 'screenshot') {
        const img = await wc.capturePage()
        if (typeof args[0] === 'string' && args[0]) {
          fs.writeFileSync(args[0], img.toPNG())
          results.push(args[0])
        } else {
          results.push(img.toDataURL())
        }
      } else if (method === 'pdf') {
        const buf = await wc.printToPDF(args[0] && typeof args[0] === 'object' ? args[0] : {})
        if (typeof args[1] === 'string' && args[1]) {
          fs.writeFileSync(args[1], buf)
          results.push(args[1])
        } else {
          results.push(buf)
        }
      } else if (method === 'cookies') {
        const filter = typeof args[0] === 'string' ? { name: args[0] } : (args[0] || {})
        results.push(await getUBrowserSession().cookies.get(filter))
      } else if (method === 'setCookies') {
        const url = wc.getURL() || 'https://localhost'
        const items = Array.isArray(args[0]) ? args[0] : [{ name: args[0], value: args[1] }]
        for (const c of items) {
          if (c?.name) await getUBrowserSession().cookies.set({ url, ...c })
        }
      } else if (method === 'removeCookies') {
        const url = wc.getURL() || 'https://localhost'
        if (typeof args[0] === 'string') await getUBrowserSession().cookies.remove(url, args[0])
      } else if (method === 'clearCookies') {
        await getUBrowserSession().clearStorageData({ storages: ['cookies'] })
      } else if (method === 'devTools') {
        wc.openDevTools({ mode: args[0] || 'detach' })
      } else if (method === 'paste') {
        if (typeof args[0] === 'string') clipboard.writeText(args[0])
        wc.paste()
      }
    }
    return { data: results }
  } catch (err) {
    return { error: true, message: err?.message || String(err), data: results }
  } finally {
    entry.busy = false
    if (opts.show === false && !bw.isDestroyed() && ubrowserWindows.size > 3) {
      bw.close()
    }
  }
}

async function captureActiveDisplayThumbnail() {
  const pt = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(pt)
  const scale = display.scaleFactor || 1
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(display.bounds.width * scale),
      height: Math.round(display.bounds.height * scale)
    }
  })
  const src = sources.find(s => String(s.display_id) === String(display.id)) || sources[0]
  return { display, thumbnail: src?.thumbnail || null }
}

async function interactiveScreenCapture() {
  const wasVisible = Boolean(win && !win.isDestroyed() && win.isVisible())
  if (wasVisible) win.hide()
  await new Promise(r => setTimeout(r, 120))

  const { display, thumbnail } = await captureActiveDisplayThumbnail()
  if (!thumbnail || thumbnail.isEmpty()) return null

  return await new Promise(resolve => {
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      ipcMain.removeListener('capture:commit', onCommit)
      ipcMain.removeListener('capture:cancel', onCancel)
      if (!overlay.isDestroyed()) overlay.close()
      resolve(result)
    }

    const overlay = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: false,
      resizable: false,
      movable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      fullscreenable: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'capture-preload.cjs'),
        contextIsolation: true,
        sandbox: true
      }
    })

    const onCommit = (event, rect) => {
      if (event.sender !== overlay.webContents || !rect) return
      const imgSize = thumbnail.getSize()
      const sx = imgSize.width / Math.max(1, rect.viewWidth || display.bounds.width)
      const sy = imgSize.height / Math.max(1, rect.viewHeight || display.bounds.height)
      const cx = Math.max(0, Math.min(imgSize.width - 1, Math.round(rect.x * sx)))
      const cy = Math.max(0, Math.min(imgSize.height - 1, Math.round(rect.y * sy)))
      const cw = Math.max(1, Math.min(imgSize.width - cx, Math.round(rect.width * sx)))
      const ch = Math.max(1, Math.min(imgSize.height - cy, Math.round(rect.height * sy)))
      const cropped = thumbnail.crop({ x: cx, y: cy, width: cw, height: ch })
      clipboard.writeImage(cropped)
      lastCopyTimestamp = Date.now()
      finish(cropped.toDataURL())
    }

    const onCancel = event => {
      if (event.sender !== overlay.webContents) return
      finish(null)
    }

    ipcMain.on('capture:commit', onCommit)
    ipcMain.on('capture:cancel', onCancel)
    overlay.on('closed', () => finish(null))
    overlay.webContents.once('did-finish-load', () => {
      overlay.webContents.send('capture:init', { dataUrl: thumbnail.toDataURL() })
      overlay.show()
      overlay.focus()
    })
    overlay.loadFile(path.join(__dirname, 'capture.html')).catch(() => finish(null))
  })
}

async function interactiveScreenColorPick() {
  const wasVisible = Boolean(win && !win.isDestroyed() && win.isVisible())
  if (wasVisible) win.hide()
  await new Promise(r => setTimeout(r, 120))

  const { display, thumbnail } = await captureActiveDisplayThumbnail()
  if (!thumbnail || thumbnail.isEmpty()) return ''

  return await new Promise(resolve => {
    let settled = false
    const finish = hex => {
      if (settled) return
      settled = true
      ipcMain.removeListener('colorpick:commit', onCommit)
      ipcMain.removeListener('colorpick:cancel', onCancel)
      if (!overlay.isDestroyed()) overlay.close()
      resolve(hex || '')
    }

    const overlay = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: false,
      resizable: false,
      movable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      fullscreenable: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'colorpick-preload.cjs'),
        contextIsolation: true,
        sandbox: true
      }
    })

    const onCommit = (event, hex) => {
      if (event.sender !== overlay.webContents) return
      if (typeof hex === 'string' && hex) writeClipboard(hex)
      finish(hex || '')
    }
    const onCancel = event => {
      if (event.sender !== overlay.webContents) return
      finish('')
    }

    ipcMain.on('colorpick:commit', onCommit)
    ipcMain.on('colorpick:cancel', onCancel)
    overlay.on('closed', () => finish(''))
    overlay.webContents.once('did-finish-load', () => {
      overlay.webContents.send('colorpick:init', { dataUrl: thumbnail.toDataURL() })
      overlay.show()
      overlay.focus()
    })
    overlay.loadFile(path.join(__dirname, 'colorpick.html')).catch(() => finish(''))
  })
}

async function pickScreenColorHex() {
  return await interactiveScreenColorPick()
}

function findFFmpegBinary() {
  const candidates = process.platform === 'win32'
    ? ['ffmpeg.exe']
    : ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg', 'ffmpeg']
  for (const bin of candidates) {
    if (bin.includes(path.sep) && fs.existsSync(bin)) return bin
  }
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

function detachActivePlugin() {
  if (!active || !win || win.isDestroyed()) return false
  const state = active
  active = null

  const mainBounds = win.getBounds()
  const [contentW, contentH] = win.getContentSize()
  const savedSize = usageStore ? usageStore.getDetachSize(state.plugin.id) : null
  const detachW = savedSize ? Math.max(420, savedSize.width) : Math.max(INIT_WIDTH, contentW)
  const detachH = savedSize ? Math.max(280, savedSize.height) : Math.max(460, contentH)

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

  let saveSizeTimer = null
  const layoutView = () => {
    if (detachWin.isDestroyed() || state.view.webContents.isDestroyed()) return
    const [w, h] = detachWin.getContentSize()
    state.view.setBounds({ x: 0, y: INIT_HEIGHT, width: w, height: Math.max(0, h - INIT_HEIGHT) })
    clearTimeout(saveSizeTimer)
    saveSizeTimer = setTimeout(() => {
      if (!detachWin.isDestroyed() && !detachWin.isMaximized()) {
        const [ow, oh] = detachWin.getSize()
        usageStore?.setDetachSize(state.plugin.id, { width: ow, height: oh })
      }
    }, 250)
  }

  detachWin.contentView.addChildView(state.view)
  if (savedSize?.zoom && savedSize.zoom !== 1 && !state.view.webContents.isDestroyed()) {
    state.view.webContents.setZoomFactor(savedSize.zoom)
  }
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
    case 'isPurchasedUser':
      return true
    case 'openPayment':
    case 'openAccountPurchase':
      if (Notification.isSupported()) {
        new Notification({ title: 'Orbit', body: 'Orbit 为本地开源宿主，不包含云端付费与结算流程' }).show()
      }
      return false
    case 'getIdleUBrowsers':
      return getIdleUBrowsersList()
    case 'setUBrowserProxy':
      if (payload && typeof payload === 'object') {
        getUBrowserSession().setProxy(payload).catch(console.warn)
        return true
      }
      return false
    case 'clearUBrowserCache':
      getUBrowserSession().clearCache().catch(console.warn)
      getUBrowserSession().clearStorageData().catch(console.warn)
      return true
    case 'redirectAiModelsSetting':
      setImmediate(() => openManager('mcp'))
      return true
    case 'getLocalId':
    case 'getNativeId':
      return getNativeId()
    case 'getAppName':
      return 'Orbit'
    case 'getAppVersion':
      return app.getVersion()
    case 'getPath':
      try { return app.getPath(String(payload)) } catch { return '' }
    case 'getPluginLocalDataPath': {
      const dir = path.join(app.getPath('userData'), 'plugin-data', owner.plugin.id)
      fs.mkdirSync(dir, { recursive: true })
      return dir
    }
    case 'getPluginTempPath': {
      const dir = path.join(app.getPath('temp'), 'orbit-plugin', owner.plugin.id)
      fs.mkdirSync(dir, { recursive: true })
      return dir
    }
    case 'getFileIcon':
      return ''
    case 'getSchedules':
      return usageStore ? usageStore.getSchedules(owner.plugin.id) : []
    case 'removeSchedule': {
      if (typeof payload !== 'string' || !usageStore) return false
      const own = usageStore.getSchedules(owner.plugin.id).some(s => s.id === payload)
      return own ? usageStore.removeSchedule(payload) : false
    }
    case 'getCmdHotKey': {
      if (!usageStore || typeof payload !== 'string') return ''
      const feat = getAllPluginFeatures(owner.plugin).find(f => f.code === payload || f.commands.includes(payload) || f.label === payload)
      if (!feat) return ''
      const targetId = `plugin:${owner.plugin.id}:${feat.code}`
      const match = usageStore.getShortcuts().find(s => s.enabled !== false && s.targetId === targetId)
      return match ? match.accelerator : ''
    }
    case 'redirectHotKeySetting':
      setImmediate(() => openManager('shortcuts'))
      return true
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
    if (method === 'toolCallResult') {
      const pending = pendingToolCalls.get(payload?.callId)
      if (pending) {
        pendingToolCalls.delete(payload.callId)
        if (payload.ok) pending.resolve(payload.result)
        else pending.reject(new Error(payload.error || 'Tool call failed'))
      }
      return
    }
    if (method === 'fitIpcRendererSendTo') {
      if (Array.isArray(payload) && payload.length >= 2) {
        const [targetWcId, channel, ...args] = payload
        const targetWc = webContents.fromId(Number(targetWcId))
        if (targetWc && !targetWc.isDestroyed() && typeof channel === 'string') {
          targetWc.send(channel, { __senderId__: event.sender.id, args })
        }
      }
      return
    }
    if (method === 'aiAbort') {
      const ctrl = activeAiControllers.get(payload)
      if (ctrl) {
        ctrl.abort()
        activeAiControllers.delete(payload)
      }
      return
    }
    if (method === 'pushMain' && Array.isArray(payload)) {
      const [reqId, res] = payload
      const meta = pendingMainPush.get(reqId)
      if (meta) {
        pendingMainPush.delete(reqId)
        const items = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : []
        if (win && !win.isDestroyed()) {
          win.webContents.send('orbit:main-push-result', {
            key: meta.key,
            pluginId: meta.pluginId,
            pluginName: meta.pluginName,
            iconUrl: meta.iconUrl,
            code: meta.code,
            query: meta.query,
            action: meta.action,
            renderType: res?.type || 'list',
            items: items.slice(0, 6)
          })
        }
      }
      return
    }
    if (method === 'pushMainEnter' && payload && typeof payload === 'object') {
      const plugin = owner.plugin
      const feat = getAllPluginFeatures(plugin).find(f => f.code === payload.code) || plugin.features[0]
      if (feat) {
        setImmediate(() => openPlugin(plugin, feat, payload.type || 'text', payload.payload ?? ''))
      }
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
      case 'screenCapture':
        return await interactiveScreenCapture()
      case 'captureDisplay': {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } })
        const matched = payload ? sources.find(s => String(s.display_id) === String(payload)) : sources[0]
        return (matched || sources[0])?.thumbnail?.toDataURL() || null
      }
      case 'getFileIconAsync': {
        if (typeof payload !== 'string' || !payload) return ''
        try {
          const img = await app.getFileIcon(payload, { size: 'normal' })
          return img && !img.isEmpty() ? img.toDataURL() : ''
        } catch {
          return ''
        }
      }
      case 'requestSchedule': {
        if (!payload || typeof payload !== 'object' || !usageStore) return null
        const cron = typeof payload.cron === 'string' ? payload.cron.trim() : ''
        const intervalMinutes = Number(payload.intervalMinutes || 0)
        if (cron && !validateCron(cron)) throw new Error('无效的 5 段 Cron 表达式')
        if (!cron && (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0)) {
          throw new Error('请提供有效的 cron 表达式或 intervalMinutes')
        }
        return usageStore.upsertSchedule({
          name: String(payload.name || payload.label || owner.plugin.name),
          pluginId: owner.plugin.id,
          cron,
          intervalMinutes,
          payload: payload.payload ?? '',
          enabled: true
        })
      }
      case 'mcpSendProgress':
        return true
      case 'fetchUserServerTemporaryToken':
        return { token: '', expired_at: 0 }
      case 'fetchUserPayments':
        return []
      case 'screenColorPick':
        return await pickScreenColorHex()
      case 'allAiModels':
        return (usageStore ? usageStore.getAiModels() : []).map(m => ({
          id: m.id,
          label: m.label,
          description: m.description,
          icon: '',
          cost: 0
        }))
      case 'ai': {
        const models = usageStore ? usageStore.getAiModels() : []
        const requested = payload?.params?.model
        const modelConfig = models.find(m => m.id === requested || m.model === requested || m.label === requested) || models[0]
        const ctrl = new AbortController()
        if (payload?.key) activeAiControllers.set(payload.key, ctrl)
        try {
          const result = await callOpenAiCompatible({
            modelConfig,
            params: payload?.params || {},
            signal: ctrl.signal,
            onChunk: payload?.params?.stream
              ? chunk => { if (!event.sender.isDestroyed()) event.sender.send(payload.key, chunk) }
              : null
          })
          if (payload?.params?.stream && !event.sender.isDestroyed()) {
            event.sender.send(payload.key, null)
          }
          return result
        } finally {
          if (payload?.key) activeAiControllers.delete(payload.key)
        }
      }
      case 'runUBrowser':
        return await runUBrowserQueue(payload || {})
      case 'getFFmpegPath':
        return findFFmpegBinary()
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

  ipcMain.handle('orbit:reorder-pinned', (event, { sourceId, targetId } = {}) => {
    if (!fromLauncher(event)) return false
    const ok = usageStore.reorderPinnedIds(sourceId, targetId)
    if (ok) notifyChange()
    return ok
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
    const currentPlugin = active.plugin
    const menu = Menu.buildFromTemplate([
      { label: '分离为独立窗口 (Ctrl+D)', click: () => detachActivePlugin() },
      { label: '重新加载插件', click: () => active?.view.webContents.reload() },
      { label: '切换开发者工具', click: () => {
        const wc = active?.view.webContents
        if (!wc) return
        if (wc.isDevToolsOpened()) wc.closeDevTools()
        else wc.openDevTools({ mode: 'detach' })
      } },
      { label: '打开插件目录', click: () => shell.openPath(currentPlugin.root) },
      { type: 'separator' },
      { label: '隐藏到后台 (Esc)', click: () => closePlugin(false) },
      { label: '完全退出插件（释放内存）', click: () => closePlugin(true) }
    ])
    menu.popup({ window: win })
  })

  ipcMain.on('orbit:item-menu', (event, item) => {
    if (!fromLauncher(event) || !item?.id) return
    const pinnedSet = new Set(usageStore.getPinnedIds())
    const spPinnedSet = new Set(usageStore.getSuperPanelPins())
    const isPinned = pinnedSet.has(item.id)
    const isSpPinned = spPinnedSet.has(item.id)
    const fullEntry = entries.find(e => e.id === item.id)

    const template = [
      {
        label: isPinned ? '从首页取消固定' : '固定到首页',
        click: () => {
          usageStore.togglePinnedId(item.id)
          notifyChange()
        }
      },
      {
        label: isSpPinned ? '取消固定「超级面板」' : '固定到「超级面板」',
        click: () => {
          usageStore.toggleSuperPanelPin(item.id)
          notifyChange()
        }
      }
    ]

    if (fullEntry?.type === 'plugin' && backgroundPlugins.has(fullEntry.plugin.id)) {
      template.push({
        label: '结束后台驻留进程',
        click: () => killPluginProcess(fullEntry.plugin.id)
      })
    }

    if (fullEntry?.type === 'localopen') {
      if (!fullEntry.isUrl) {
        template.push({ label: '打开所在目录', click: () => shell.showItemInFolder(fullEntry.target) })
      }
      template.push({ type: 'separator' }, {
        label: '从「本地启动」移除',
        click: () => {
          usageStore.removeLocalOpen(fullEntry.id)
          rebuildCatalog()
          notifyChange()
        }
      })
    } else if (fullEntry?.type === 'app' && fullEntry.filename) {
      template.push({ label: '打开应用所在位置', click: () => shell.showItemInFolder(fullEntry.filename) })
    }

    if (item.removable && item.manifest) {
      template.push(
        { label: '打开插件目录', click: () => shell.openPath(path.dirname(item.manifest)) },
        { type: 'separator' },
        {
          label: '移除此插件',
          click: () => removeInstalledPlugin(item.manifest)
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
  ipcMain.on('orbit:close-plugin', event => { if (fromLauncher(event)) closePlugin(false) })
  ipcMain.on('orbit:input', (event, text) => {
    if (fromLauncher(event) && active && typeof text === 'string') {
      active.view.webContents.send('orbit:subinput-change', text.slice(0, 4096))
    }
  })
  ipcMain.on('orbit:plugin-key', (event, payload) => {
    if (fromLauncher(event) && active && !active.view.webContents.isDestroyed()) {
      forwardPluginKeyEvent(active.view.webContents, payload?.code, payload?.modifiers)
    }
  })
  ipcMain.handle('orbit:input-history', event => (
    fromLauncher(event) && usageStore ? usageStore.getInputHistory() : []
  ))
  ipcMain.handle('orbit:main-push-select', async (event, mp) => {
    if (!fromLauncher(event) || !mp?.pluginId) return false
    const plugin = plugins.find(p => p.id === mp.pluginId)
    if (!plugin) return false
    const wc = await ensureBackgroundPluginForMainPush(plugin)
    if (!wc.isDestroyed()) {
      wc.send('orbit:main-push-select', mp.action, mp.selectData)
    }
    return true
  })

  ipcMain.handle('orbit:execute', async (event, id, payload) => {
    if (!fromLauncher(event)) return null
    if (typeof payload === 'string' && payload.trim() && !id.startsWith('native:')) {
      usageStore?.recordInputHistory(payload)
    }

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

    if (id === 'native:clear') {
      const killed = clearBackgroundPlugins(false)
      return {
        message: killed
          ? `已清理 ${killed} 个后台驻留插件并释放内存`
          : '当前没有在后台驻留的插件'
      }
    }

    if (id === 'native:superpanel') {
      win.hide()
      await showSuperPanel()
      return null
    }

    if (id === 'native:floatball') {
      const next = !usageStore.getPrefs().floatBallEnabled
      usageStore.updatePrefs({ floatBallEnabled: next, floatBallHiddenUntil: 0 })
      syncFloatBall()
      rebuildCatalog()
      notifyChange()
      return { message: next ? '已开启桌面悬浮球' : '已关闭桌面悬浮球' }
    }

    if (id === 'native:screenshot') {
      const dataUrl = await interactiveScreenCapture()
      if (dataUrl) {
        showWindow({ attachment: { type: 'img', data: dataUrl } })
      }
      return null
    }

    if (id === 'native:colorpick') {
      const hex = await interactiveScreenColorPick()
      if (hex) {
        if (Notification.isSupported()) {
          new Notification({ title: 'Orbit 屏幕取色', body: `已复制颜色：${hex}` }).show()
        }
        showWindow()
        return { message: `已拾取并复制颜色：${hex}` }
      }
      return null
    }

    if (id === 'native:clear-clipboard') {
      const kept = history.filter(h => h.pinned)
      const cleared = history.length - kept.length
      history.length = 0
      history.push(...kept)
      rebuildCatalog()
      return { message: cleared ? `已清空 ${cleared} 条剪贴板历史（保留置顶）` : '剪贴板历史已为空' }
    }

    if (id === 'native:restart') {
      quitting = true
      app.relaunch()
      app.exit(0)
      return null
    }

    if (id === 'native:quit') {
      quitting = true
      app.quit()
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

    if (id === 'action:add-localopen-dropped') {
      if (typeof payload !== 'string' || !payload) return null
      const added = usageStore.addLocalOpen({ name: path.basename(payload), target: payload, isUrl: false })
      rebuildCatalog()
      notifyChange()
      return { message: `已将「${added?.name || payload}」加入本地启动` }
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

    if (item.type === 'localopen') {
      usageStore?.record(item.id)
      if (item.isUrl) {
        const safe = webURL(item.target) || bareDomainURL(item.target)
        if (!safe) throw new Error('无效的网址目标')
        await shell.openExternal(safe)
      } else {
        const err = await shell.openPath(item.target)
        if (err) throw new Error(err)
      }
      win.hide()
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

  // Floating Ball IPCs
  const fromFloatBall = event => floatBallWin && !floatBallWin.isDestroyed() && event.sender === floatBallWin.webContents
  ipcMain.on('floatball:toggle-main', event => {
    if (fromFloatBall(event)) toggleWindow()
  })
  ipcMain.on('floatball:move-by', (event, { dx, dy }) => {
    if (!fromFloatBall(event) || !Number.isFinite(dx) || !Number.isFinite(dy)) return
    const [x, y] = floatBallWin.getPosition()
    floatBallWin.setPosition(Math.round(x + dx), Math.round(y + dy))
  })
  ipcMain.on('floatball:move-end', event => {
    if (!fromFloatBall(event)) return
    const [x, y] = floatBallWin.getPosition()
    usageStore?.updatePrefs({ floatBallPos: { x, y } })
  })
  ipcMain.on('floatball:drop-files', (event, paths) => {
    if (!fromFloatBall(event) || !Array.isArray(paths)) return
    const resolved = resolveFileInfos(paths)
    if (resolved.length) showWindow({ attachment: { type: 'files', data: resolved } })
  })
  ipcMain.on('floatball:menu', event => {
    if (!fromFloatBall(event)) return
    Menu.buildFromTemplate([
      { label: '呼出 Orbit 主框', click: () => showWindow() },
      { label: '呼出超级面板', click: () => { showSuperPanel().catch(console.warn) } },
      { type: 'separator' },
      { label: '隐藏 30 分钟后自动恢复', click: () => hideFloatBallTemporarily(30) },
      {
        label: '关闭悬浮球',
        click: () => {
          usageStore?.updatePrefs({ floatBallEnabled: false, floatBallHiddenUntil: 0 })
          syncFloatBall()
          rebuildCatalog()
          notifyChange()
        }
      }
    ]).popup({ window: floatBallWin })
  })

  // Super Panel IPCs
  const fromSuperPanel = event => superPanelWin && !superPanelWin.isDestroyed() && event.sender === superPanelWin.webContents
  ipcMain.on('superpanel:hide', event => {
    if (fromSuperPanel(event)) superPanelWin.hide()
  })
  ipcMain.on('superpanel:resize', (event, height) => {
    if (!fromSuperPanel(event) || !Number.isFinite(height)) return
    const bounds = superPanelWin.getBounds()
    const { workArea } = screen.getDisplayMatching(bounds)
    const nextH = Math.max(120, Math.min(540, Math.round(height)))
    const nextY = Math.max(workArea.y + 8, Math.min(bounds.y, workArea.y + workArea.height - nextH - 8))
    superPanelWin.setBounds({ x: bounds.x, y: nextY, width: bounds.width, height: nextH })
  })
  ipcMain.on('superpanel:settings', event => {
    if (!fromSuperPanel(event)) return
    superPanelWin.hide()
    showWindow()
    openManager('superpanel')
  })
  ipcMain.handle('superpanel:execute', async (event, action) => {
    if (!fromSuperPanel(event) || !action) return false
    superPanelWin.hide()
    if (action.kind === 'copy-text' && typeof action.payload === 'string') {
      writeClipboard(action.payload)
      if (Notification.isSupported()) {
        new Notification({ title: 'Orbit 超级面板', body: `已复制：${action.payload.slice(0, 60)}` }).show()
      }
      return true
    }
    if (action.kind === 'open-url' && typeof action.payload === 'string') {
      const safe = webURL(action.payload) || bareDomainURL(action.payload)
      if (safe) await shell.openExternal(safe)
      return true
    }
    if (action.kind === 'open-launcher') {
      showWindow({ prefill: typeof action.payload === 'string' ? action.payload : '' })
      return true
    }
    if (action.kind === 'add-localopen' && typeof action.payload === 'string') {
      const added = usageStore.addLocalOpen({ name: path.basename(action.payload), target: action.payload, isUrl: false })
      rebuildCatalog()
      notifyChange()
      if (Notification.isSupported()) {
        new Notification({ title: 'Orbit 本地启动', body: `已添加「${added?.name || action.payload}」` }).show()
      }
      return true
    }
    if (action.kind === 'reveal-path' && typeof action.payload === 'string') {
      shell.showItemInFolder(action.payload)
      return true
    }
    if (action.kind === 'matcher') {
      const matcher = pluginMatchers.find(m => m.id === action.id)
      if (!matcher) return false
      showWindow()
      usageStore?.record(`plugin:${matcher.plugin.id}:${matcher.feature.code}`)
      await openPlugin(matcher.plugin, matcher.feature, matcher.matchType, action.payload)
      return true
    }
    if (action.kind === 'entry') {
      await triggerShortcutTarget(action.id)
      return true
    }
    return false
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
  ipcMain.on('detach:plugin-key', (event, payload) => {
    const st = findDetached(event)
    if (st && !st.view.webContents.isDestroyed()) {
      forwardPluginKeyEvent(st.view.webContents, payload?.code, payload?.modifiers)
    }
  })
  ipcMain.on('detach:zoom', (event, delta) => {
    const st = findDetached(event)
    if (!st || st.view.webContents.isDestroyed()) return
    const cur = st.view.webContents.getZoomFactor()
    const next = delta === 0 ? 1 : Math.max(0.5, Math.min(2.5, Math.round((cur + Number(delta || 0)) * 10) / 10))
    st.view.webContents.setZoomFactor(next)
    usageStore?.setDetachSize(st.plugin.id, { zoom: next })
  })

  // Built-in Management Center privileged IPCs (strictly scoped to manager plugin)
  ipcMain.handle('manager:state', event => {
    if (!isManagerSender(event)) return null
    const disabledSet = new Set(usageStore.getDisabledPlugins())
    const noKeepAliveSet = new Set(usageStore.getNoKeepAlivePlugins())
    const autoDetachSet = new Set(usageStore.getAutoDetachPlugins())
    const spPinSet = new Set(usageStore.getSuperPanelPins())
    const homePinSet = new Set(usageStore.getPinnedIds())
    const running = getRunningPluginSummary()
    const runningByPlugin = new Map()
    for (const r of running) runningByPlugin.set(r.pluginId, r.mode)

    const allCommandTargets = entries
      .filter(e => e.type === 'plugin' || e.type === 'localopen' || e.id === 'native:clear' || e.id === 'native:superpanel')
      .map(e => ({
        id: e.id,
        label: e.pluginName && e.pluginName !== e.label ? `${e.pluginName} · ${e.label}` : e.label,
        type: e.type,
        pinnedHome: homePinSet.has(e.id),
        pinnedSuper: spPinSet.has(e.id)
      }))

    const pluginsState = plugins.map(p => {
      const dbStats = getPluginDb(p.id).getStats()
      return {
        id: p.id,
        name: p.name,
        version: p.version,
        description: p.description,
        author: p.author,
        manifest: p.manifest,
        root: p.root,
        isBuiltin: p.isBuiltin,
        isManager: p.isManager,
        disabled: !p.isManager && disabledSet.has(p.id),
        keepAlive: !noKeepAliveSet.has(p.id),
        autoDetach: !p.isManager && autoDetachSet.has(p.id),
        isTemplate: Boolean(p.isTemplate),
        runningMode: runningByPlugin.get(p.id) || null,
        dbStats,
        iconUrl: registerIcon(p.logo),
        features: getAllPluginFeatures(p).map(f => ({
          id: `plugin:${p.id}:${f.code}`,
          code: f.code,
          label: f.label,
          explain: f.explain,
          commands: f.commands,
          matchers: (f.matchers || []).map(m => `${m.type}: ${m.label}`),
          pinnedHome: homePinSet.has(`plugin:${p.id}:${f.code}`),
          pinnedSuper: spPinSet.has(`plugin:${p.id}:${f.code}`)
        })),
        tools: [...new Set([...(p.tools || []), ...(registeredTools.get(p.id) || [])])]
      }
    })

    const byId = new Map(entries.map(e => [e.id, e]))
    const superPanelPinItems = usageStore.getSuperPanelPins().map(id => {
      const e = byId.get(id)
      return { id, label: e ? (e.pluginName && e.pluginName !== e.label ? `${e.pluginName} · ${e.label}` : e.label) : id, exists: Boolean(e) }
    })

    return {
      appVersion: app.getVersion(),
      platform: process.platform,
      userDataPath: app.getPath('userData'),
      nativeInfo: native.info(),
      prefs: usageStore.getPrefs(),
      shortcut: shortcutLabel,
      registeredHotkey,
      superPanelShortcut: superPanelShortcutLabel,
      registeredSuperPanelHotkey,
      appCount: appEntries.length,
      clipboardCount: history.length,
      usageCount: Object.keys(usageStore.getUsage()).length,
      runningPlugins: running,
      superPanelPins: superPanelPinItems,
      shortcuts: usageStore.getShortcuts().map(s => ({
        ...s,
        active: registeredCustomShortcuts.has(s.id)
      })),
      localOpen: usageStore.getLocalOpen(),
      schedules: usageStore.getSchedules(),
      aiModels: usageStore.getAiModels(),
      mcpStatus: mcpServer ? mcpServer.getStatus() : { running: false, port: usageStore.getPrefs().mcpPort || DEFAULT_MCP_PORT, endpoint: '', lastError: null, requestCount: 0 },
      mcpTools: collectMcpTools(),
      allCommandTargets,
      plugins: pluginsState
    }
  })

  ipcMain.handle('manager:update-prefs', async (event, patch) => {
    if (!isManagerSender(event) || !patch || typeof patch !== 'object') return null
    const next = usageStore.updatePrefs(patch)
    if ('theme' in patch || 'acrylic' in patch) applyThemeEverywhere()
    if ('hotkey' in patch || 'superPanelHotkey' in patch || 'superPanelEnabled' in patch) {
      registerGlobalHotkey(next.hotkey)
    }
    if ('clipboardAutoStart' in patch) {
      recording = Boolean(next.clipboardAutoStart)
      if (!recording) history.length = 0
    }
    if ('keepPluginsAlive' in patch && next.keepPluginsAlive === false) {
      clearBackgroundPlugins(false)
    }
    if ('floatBallEnabled' in patch || 'floatBallHiddenUntil' in patch) {
      syncFloatBall()
    }
    if ('launchAtLogin' in patch && (process.platform === 'darwin' || process.platform === 'win32')) {
      try {
        app.setLoginItemSettings({ openAtLogin: Boolean(next.launchAtLogin) })
      } catch { /* ignore in unsigned dev environments */ }
    }
    let mcpStatus = mcpServer ? mcpServer.getStatus() : null
    if ('mcpEnabled' in patch || 'mcpPort' in patch) {
      mcpStatus = await syncMcpServer()
    }
    rebuildCatalog()
    notifyChange()
    return {
      prefs: next,
      shortcut: shortcutLabel,
      registeredHotkey,
      superPanelShortcut: superPanelShortcutLabel,
      registeredSuperPanelHotkey,
      mcpStatus
    }
  })

  ipcMain.handle('manager:upsert-schedule', (event, task) => {
    if (!isManagerSender(event) || !task) return null
    if (task.cron && !validateCron(task.cron)) throw new Error('无效的 5 段 Cron 表达式（示例：*/10 * * * *）')
    return usageStore.upsertSchedule(task)
  })

  ipcMain.handle('manager:remove-schedule', (event, id) => (
    isManagerSender(event) && typeof id === 'string' ? usageStore.removeSchedule(id) : false
  ))

  ipcMain.handle('manager:run-schedule', async (event, id) => {
    if (!isManagerSender(event) || typeof id !== 'string') return null
    const task = usageStore.getSchedules().find(s => s.id === id)
    if (!task || !scheduler) return null
    return await scheduler.runTask(task)
  })

  ipcMain.handle('manager:hide-floatball-30m', event => {
    if (!isManagerSender(event)) return false
    hideFloatBallTemporarily(30)
    return true
  })

  ipcMain.handle('manager:upsert-ai-model', (event, entry) => (
    isManagerSender(event) ? usageStore.upsertAiModel(entry) : null
  ))

  ipcMain.handle('manager:remove-ai-model', (event, id) => (
    isManagerSender(event) && typeof id === 'string' ? usageStore.removeAiModel(id) : false
  ))

  ipcMain.handle('manager:toggle-plugin-enabled', (event, pluginId, enabled) => {
    if (!isManagerSender(event) || typeof pluginId !== 'string') return false
    const target = plugins.find(p => p.id === pluginId)
    if (!target || target.isManager) return false
    usageStore.setPluginDisabled(pluginId, !enabled)
    if (!enabled) killPluginProcess(pluginId)
    rebuildCatalog()
    notifyChange()
    return true
  })

  ipcMain.handle('manager:toggle-plugin-keepalive', (event, pluginId, keepAlive) => {
    if (!isManagerSender(event) || typeof pluginId !== 'string') return false
    usageStore.setPluginNoKeepAlive(pluginId, !keepAlive)
    if (!keepAlive && backgroundPlugins.has(pluginId)) {
      const bg = backgroundPlugins.get(pluginId)
      backgroundPlugins.delete(pluginId)
      destroyPluginState(bg)
      rebuildCatalog()
    }
    return true
  })

  ipcMain.handle('manager:toggle-plugin-autodetach', (event, pluginId, enabled) => {
    if (!isManagerSender(event) || typeof pluginId !== 'string') return false
    return usageStore.setPluginAutoDetach(pluginId, Boolean(enabled))
  })

  ipcMain.handle('manager:kill-plugin', (event, pluginId) => (
    isManagerSender(event) && typeof pluginId === 'string' ? killPluginProcess(pluginId) : 0
  ))

  ipcMain.handle('manager:clear-background', (event, includeDetached) => (
    isManagerSender(event) ? clearBackgroundPlugins(Boolean(includeDetached)) : 0
  ))

  ipcMain.handle('manager:clear-plugin-data', (event, pluginId) => {
    if (!isManagerSender(event) || typeof pluginId !== 'string') return false
    return getPluginDb(pluginId).clearAll()
  })

  ipcMain.handle('manager:clear-usage', event => {
    if (!isManagerSender(event)) return false
    usageStore.clearUsage()
    notifyChange()
    return true
  })

  ipcMain.handle('manager:clear-clipboard', event => {
    if (!isManagerSender(event)) return false
    history.length = 0
    rebuildCatalog()
    return true
  })

  ipcMain.handle('manager:toggle-home-pin', (event, id) => {
    if (!isManagerSender(event) || typeof id !== 'string') return false
    const pinned = usageStore.togglePinnedId(id)
    notifyChange()
    return pinned
  })

  ipcMain.handle('manager:toggle-superpanel-pin', (event, id) => {
    if (!isManagerSender(event) || typeof id !== 'string') return false
    const pinned = usageStore.toggleSuperPanelPin(id)
    notifyChange()
    return pinned
  })

  ipcMain.handle('manager:preview-superpanel', async event => {
    if (!isManagerSender(event)) return false
    await showSuperPanel()
    return true
  })

  ipcMain.handle('manager:upsert-shortcut', (event, entry) => {
    if (!isManagerSender(event)) return null
    const saved = usageStore.upsertShortcut(entry)
    registerGlobalHotkey(usageStore.getPrefs().hotkey)
    return saved ? { ...saved, active: registeredCustomShortcuts.has(saved.id) } : null
  })

  ipcMain.handle('manager:remove-shortcut', (event, id) => {
    if (!isManagerSender(event) || typeof id !== 'string') return false
    const ok = usageStore.removeShortcut(id)
    registerGlobalHotkey(usageStore.getPrefs().hotkey)
    return ok
  })

  ipcMain.handle('manager:add-localopen', (event, entry) => {
    if (!isManagerSender(event) || !entry) return null
    const added = usageStore.addLocalOpen(entry)
    rebuildCatalog()
    notifyChange()
    return added
  })

  ipcMain.handle('manager:pick-localopen', async (event, mode) => {
    if (!isManagerSender(event)) return null
    dialogOpen = true
    try {
      const res = await dialog.showOpenDialog(win, {
        title: mode === 'directory' ? '选择要加入「本地启动」的文件夹' : '选择要加入「本地启动」的文件或脚本',
        properties: [mode === 'directory' ? 'openDirectory' : 'openFile']
      })
      if (res.canceled || !res.filePaths[0]) return { canceled: true }
      const target = res.filePaths[0]
      const added = usageStore.addLocalOpen({ name: path.basename(target), target, isUrl: false })
      rebuildCatalog()
      notifyChange()
      return added
    } finally {
      dialogOpen = false
    }
  })

  ipcMain.handle('manager:remove-localopen', (event, id) => {
    if (!isManagerSender(event) || typeof id !== 'string') return false
    const ok = usageStore.removeLocalOpen(id)
    rebuildCatalog()
    notifyChange()
    return ok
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
    scheduleNativePaste()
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
    ...getGlassWindowOptions(),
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
    { label: `呼出 Orbit (${shortcutLabel || 'Alt Space'})`, click: () => showWindow() },
    { label: `呼出超级面板 (${superPanelShortcutLabel || 'Alt Q'})`, click: () => { showSuperPanel().catch(console.warn) } },
    {
      label: '显示 / 隐藏悬浮球',
      click: () => {
        const next = !usageStore.getPrefs().floatBallEnabled
        usageStore.updatePrefs({ floatBallEnabled: next, floatBallHiddenUntil: 0 })
        syncFloatBall()
        rebuildCatalog()
      }
    },
    { label: '管理中心 / 设置', click: () => { showWindow(); openManager('settings') } },
    { label: '清理后台驻留插件 (clear)', click: () => clearBackgroundPlugins(false) },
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

  scheduler = new PluginScheduler({
    getTasks: () => usageStore.getSchedules(),
    onRunTask: task => executeScheduledTask(task),
    onTaskUpdated: (id, patch) => usageStore.updateScheduleRun(id, patch)
  })
  scheduler.start()
  syncFloatBall()
  syncMcpServer().catch(console.warn)

  if (recording) {
    readClipboard().then(text => { lastCopy = text || '' }).catch(() => {})
  }
  setInterval(pollClipboard, 600).unref()
  await win.loadFile(path.join(__dirname, 'index.html'))
}

if (app.requestSingleInstanceLock()) {
  app.on('before-quit', () => {
    quitting = true
    scheduler?.stop()
    clearFloatBallTimer()
    mcpServer?.stop().catch(() => {})
  })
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
