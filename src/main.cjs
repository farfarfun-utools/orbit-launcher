const { app, BrowserWindow, WebContentsView, clipboard, dialog, globalShortcut,
  ipcMain, Menu, nativeImage, net, protocol, screen, session, shell, Tray } = require('electron')
const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const { desktopApps, readPlugin, pluginFile, webURL } = require('./catalog.cjs')

const execute = promisify(execFile)
const scheme = 'orbit-plugin'
const launcherHeight = 530
const toolbarHeight = 94
const root = path.join(__dirname, '..')
const sample = path.join(root, 'examples/quick-notes/plugin.json')
protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }])

let win
let tray
let active
let quitting = false
let shortcut = ''
let manifests = []
let plugins = []
let entries = []
let appEntries = []
let recording = false
let lastCopy = ''
let clipboardRevision = 0
let pollingClipboard = false
const history = []

function rememberCopy(text) {
  if (!recording || text === lastCopy) return
  lastCopy = text
  if (!text.trim() || text.length > 50_000) return
  const existing = history.indexOf(text)
  if (existing !== -1) history.splice(existing, 1)
  history.unshift(text)
  history.length = Math.min(history.length, 30)
  win.webContents.send('orbit:change')
}

async function readClipboard() {
  const command = process.env.WAYLAND_DISPLAY
    ? ['wl-paste', ['--type', 'text', '--no-newline']]
    : ['xclip', ['-selection', 'clipboard', '-out']]
  try {
    const { stdout } = await execute(...command, { timeout: 1000, maxBuffer: 256_000 })
    return stdout
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`剪贴板历史需要安装 ${command[0]}`)
    return ''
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
    if (clipboardRevision === revision) {
      recording = false
      history.length = 0
      win.webContents.send('orbit:change')
    }
  } finally {
    pollingClipboard = false
  }
}

function writeClipboard(text) {
  clipboard.writeText(text)
  clipboardRevision += 1
  rememberCopy(text)
}

function resize(height) {
  const { workArea } = screen.getDisplayMatching(win.getBounds())
  const bounds = win.getBounds()
  const limited = Math.min(height, workArea.height)
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - limited))
  win.setBounds({ ...bounds, height: limited, y })
  if (active) {
    const [width] = win.getContentSize()
    active.view.setBounds({ x: 0, y: toolbarHeight, width, height: Math.max(0, limited - toolbarHeight) })
  }
}

function closePlugin() {
  if (!active) return
  const { view } = active
  active = undefined
  win.contentView.removeChildView(view)
  view.webContents.close()
  win.webContents.send('orbit:plugin', null)
  resize(launcherHeight)
}

function toggleWindow() {
  if (win.isVisible() && win.isFocused()) return win.hide()
  showWindow()
}

function showWindow() {
  win.show()
  win.focus()
  if (active && !active.focus) active.view.webContents.focus()
  win.webContents.send('orbit:show')
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'plugins.json')
}

function loadPlugins() {
  plugins = [sample, ...manifests].flatMap(manifest => {
    try { return [readPlugin(manifest)] } catch (error) {
      console.warn(`${manifest}: ${error.message}`)
      return []
    }
  })
}

function savePlugins(next) {
  const filename = settingsPath()
  fs.writeFileSync(`${filename}.tmp`, JSON.stringify(next), { mode: 0o600 })
  fs.renameSync(`${filename}.tmp`, filename)
  manifests = next
  loadPlugins()
}

function getEntries() {
  entries = [
    { id: 'clipboard', type: 'action', icon: 'clipboard', label: recording ? '停止记录剪贴板' : '启用剪贴板历史',
      hint: recording ? '停止收集并清空历史' : '记录本次运行期间复制的文本', keywords: ['clipboard', 'copy'] },
    ...plugins.flatMap((plugin, index) => plugin.features.map((feature, slot) => ({
      id: `plugin:${index}:${slot}`, type: 'plugin', icon: 'plugin', label: feature.label,
      hint: feature.commands.join(' · '), keywords: feature.commands, plugin, feature
    }))),
    { id: 'import', type: 'action', icon: 'plus', label: '导入本地插件', hint: '选择 plugin.json', keywords: ['import', '插件'] },
    ...history.map(value => ({
      id: `copy:${createHash('sha256').update(value).digest('hex')}`, type: 'copy', icon: 'clipboard', label: value.slice(0, 160),
      hint: '复制到剪贴板', keywords: [value.slice(0, 500)], value
    })),
    ...appEntries
  ]
  return { shortcut, entries: entries.map(({ id, type, icon, label, hint, keywords }) => ({ id, type, icon, label, hint, keywords })) }
}

async function openPlugin(entry) {
  closePlugin()
  const { plugin, feature } = entry
  const host = createHash('sha256').update(plugin.root).digest('hex').slice(0, 24)
  const origin = `${scheme}://${host}`
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'plugin-bridge.cjs'), contextIsolation: true,
      sandbox: true, partition: 'persist:orbit-plugins'
    }
  })
  const { webContents: contents } = view
  active = { view, plugin, host, label: entry.label, focus: false }
  const state = active
  win.contentView.addChildView(view)
  resize(480)
  win.webContents.send('orbit:plugin', { label: state.label })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-frame-navigate', event => {
    const target = new URL(event.url)
    if (target.protocol !== `${scheme}:` || target.host !== host) event.preventDefault()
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
        await contents.executeJavaScript(fs.readFileSync(pluginFile(plugin.root, path.relative(plugin.root, plugin.preload)), 'utf8'))
      }
      if (active !== state) return
      contents.send('plugin:enter', { code: feature.code, type: 'text', payload: feature.commands[0] })
      if (!state.focus) contents.focus()
    } catch (error) {
      if (active !== state) return
      closePlugin()
      dialog.showErrorBox('无法加载插件', error.message)
    }
  })
  const relative = path.relative(plugin.root, plugin.main).split(path.sep).map(encodeURIComponent).join('/')
  try { await contents.loadURL(`${origin}/${relative}`) } catch (error) {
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

  ipcMain.handle('orbit:list', event => fromLauncher(event) ? getEntries() : null)
  ipcMain.handle('orbit:execute', async (event, id, query) => {
    if (!fromLauncher(event)) return
    if (id === 'url') {
      const url = typeof query === 'string' && webURL(query)
      if (!url) throw new Error('请输入有效的 HTTP 或 HTTPS 网址')
      await shell.openExternal(url)
      win.hide()
      return
    }
    if (id === 'import') {
      const result = await dialog.showOpenDialog(win, {
        title: '导入本地插件', properties: ['openFile'], filters: [{ name: '插件清单', extensions: ['json'] }]
      })
      if (result.canceled) return
      const file = fs.realpathSync(result.filePaths[0])
      readPlugin(file)
      if (!manifests.includes(file) && file !== sample) savePlugins([...manifests, file])
      return
    }
    if (id === 'clipboard') {
      if (recording) {
        recording = false
        history.length = 0
      } else {
        lastCopy = await readClipboard()
        recording = true
      }
      clipboardRevision += 1
      return
    }
    const item = entries.find(entry => entry.id === id)
    if (item?.type === 'plugin') return openPlugin(item)
    if (item?.type === 'app') {
      await execute('gio', ['launch', item.filename])
      win.hide()
    }
    if (item?.type === 'copy') {
      writeClipboard(item.value)
      win.hide()
    }
  })
  ipcMain.on('orbit:hide', event => { if (fromLauncher(event)) win.hide() })
  ipcMain.on('orbit:close-plugin', event => { if (fromLauncher(event)) closePlugin() })
  ipcMain.on('orbit:input', (event, text) => {
    if (fromLauncher(event) && active && typeof text === 'string') active.view.webContents.send('plugin:input', text.slice(0, 4096))
  })
  ipcMain.on('plugin:height', (event, height) => {
    const accepted = fromPlugin(event) && Number.isFinite(height) && height >= 1
    if (accepted) resize(Math.max(120, Math.round(height) + toolbarHeight))
    event.returnValue = Boolean(accepted)
  })
  ipcMain.on('plugin:subinput', (event, placeholder, focus) => {
    const accepted = fromPlugin(event) && (placeholder === null || typeof placeholder === 'string')
    if (accepted) {
      active.focus = placeholder !== null && focus === true
      win.webContents.send('orbit:plugin', { label: active.label, placeholder: placeholder?.slice(0, 160), focus: active.focus })
    }
    event.returnValue = Boolean(accepted)
  })
  ipcMain.on('plugin:exit', event => { if (fromPlugin(event)) setImmediate(closePlugin) })
  ipcMain.on('plugin:open-url', (event, value) => {
    const url = fromPlugin(event) && typeof value === 'string' && webURL(value)
    if (url) shell.openExternal(url).catch(console.warn)
  })
  ipcMain.on('plugin:copy', (event, text) => {
    const accepted = fromPlugin(event) && typeof text === 'string' && text.length <= 1_000_000
    if (accepted) writeClipboard(text)
    event.returnValue = Boolean(accepted)
  })
}

async function start() {
  if (fs.existsSync(settingsPath())) {
    const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    if (Array.isArray(saved)) manifests = saved.filter(entry => typeof entry === 'string')
  }
  loadPlugins()
  appEntries = desktopApps()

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
    } catch { return new Response(null, { status: 404 }) }
  })
  const workArea = screen.getPrimaryDisplay().workArea
  const icon = nativeImage.createFromPath(path.join(root, 'assets/orbit.png'))
  win = new BrowserWindow({
    width: Math.min(660, workArea.width), height: Math.min(launcherHeight, workArea.height),
    resizable: false, frame: false, show: false, backgroundColor: '#111222', icon,
    webPreferences: { preload: path.join(__dirname, 'bridge.cjs'), sandbox: true, contextIsolation: true }
  })
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('close', event => {
    if (!quitting) { event.preventDefault(); win.hide() }
  })
  win.once('ready-to-show', showWindow)
  wireIPC()

  for (const key of ['Alt+Space', 'Control+Shift+Space']) {
    if (!globalShortcut.register(key, toggleWindow)) continue
    shortcut = key === 'Alt+Space' ? 'Alt Space' : 'Ctrl Shift Space'
    break
  }
  tray = new Tray(icon)
  tray.setToolTip('Orbit')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 Orbit', click: showWindow },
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
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('Orbit 启动失败', error.message)
    app.exit(1)
  })
} else {
  app.quit()
}
