'use strict'

const { ipcRenderer, nativeImage, webUtils } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { createSharpShim } = require('./sharp-shim.cjs')
const { UBrowserClient } = require('./ubrowser.cjs')

const _setImmediate = setImmediate
process.once('loaded', () => {
  global.setImmediate = _setImmediate
})

// Electron 28+/45 ipcRenderer.sendTo compatibility shim (aligned with uTools 8.0.2)
if (ipcRenderer && typeof ipcRenderer.on === 'function') {
  const origOn = ipcRenderer.on.bind(ipcRenderer)
  const origOnce = ipcRenderer.once.bind(ipcRenderer)
  const wrapListener = fn => (event, ...args) => {
    if (args[0] && typeof args[0] === 'object' && args[0].__senderId__) {
      const wrappedEvent = Object.create(event)
      Object.defineProperty(wrappedEvent, 'senderId', { value: args[0].__senderId__ })
      fn(wrappedEvent, ...(Array.isArray(args[0].args) ? args[0].args : []))
    } else {
      fn(event, ...args)
    }
  }
  ipcRenderer.on = (channel, listener) => origOn(channel, wrapListener(listener))
  ipcRenderer.once = (channel, listener) => origOnce(channel, wrapListener(listener))
  if (typeof ipcRenderer.sendTo !== 'function') {
    ipcRenderer.sendTo = (...args) => {
      ipcRenderer.send('plugin.api', 'fitIpcRendererSendTo', args)
    }
  }
}

// uTools 8.0 Electron 34+/45 File.prototype.path compatibility shim
if (typeof window !== 'undefined' && window.File && webUtils && typeof webUtils.getPathForFile === 'function') {
  try {
    Object.defineProperty(window.File.prototype, 'path', {
      get() { return webUtils.getPathForFile(this) },
      configurable: true,
      enumerable: true
    })
  } catch { /* ignore if already defined */ }
}

function ipcSendSync(method, payload) {
  const result = ipcRenderer.sendSync('plugin.api', method, payload)
  if (result && typeof result === 'object' && result.__orbitError) {
    throw new Error(result.message || `plugin.api ${method} failed`)
  }
  return result
}

function ipcSend(method, payload) {
  ipcRenderer.send('plugin.api', method, payload)
}

async function ipcInvoke(method, payload) {
  try {
    return await ipcRenderer.invoke('plugin.api', method, payload)
  } catch (error) {
    throw new Error(String(error?.message || error).replace(/^.*?Error:\s*/, '').trim())
  }
}

const events = {}
const tools = {
  _: {
    sendProgress: progress => ipcInvoke('mcpSendProgress', progress)
  }
}
let pendingReady = false
let pendingEnter = null

ipcRenderer.on('orbit:schedule-trigger', (_event, scheduleInfo) => {
  if (typeof events.onScheduleTrigger === 'function') {
    try { events.onScheduleTrigger(scheduleInfo) } catch (e) { console.error(e) }
  }
})

ipcRenderer.on('orbit:invoke-tool', async (_event, { callId, name, args }) => {
  const fn = tools[name]
  if (typeof fn !== 'function') {
    ipcSend('toolCallResult', { callId, ok: false, error: `Tool "${name}" is not registered` })
    return
  }
  try {
    const result = await Promise.resolve(fn(args || {}))
    ipcSend('toolCallResult', { callId, ok: true, result })
  } catch (err) {
    ipcSend('toolCallResult', { callId, ok: false, error: String(err?.message || err) })
  }
})

ipcRenderer.on('orbit:plugin-ready', () => {
  pendingReady = true
  if (typeof events.onPluginReady === 'function') {
    try { events.onPluginReady() } catch (e) { console.error(e) }
  }
})

ipcRenderer.on('orbit:plugin-enter', (_event, action) => {
  pendingEnter = action
  if (typeof events.onPluginEnter === 'function') {
    try { events.onPluginEnter(action) } catch (e) { console.error(e) }
  }
})

ipcRenderer.on('orbit:plugin-out', (_event, isKill) => {
  if (typeof events.onPluginOut === 'function') {
    try { events.onPluginOut(Boolean(isKill)) } catch (e) { console.error(e) }
  }
})

ipcRenderer.on('orbit:plugin-detach', () => {
  if (typeof events.onPluginDetach === 'function') {
    try { events.onPluginDetach() } catch (e) { console.error(e) }
  }
})

ipcRenderer.on('orbit:subinput-change', (_event, text) => {
  if (typeof events.onSubInputChange === 'function') {
    try { events.onSubInputChange({ text }) } catch (e) { console.error(e) }
  }
})

ipcRenderer.on('orbit:child-window-ready', (_event, windowId) => {
  const cb = events[`cbw:${windowId}`]
  if (typeof cb === 'function') {
    delete events[`cbw:${windowId}`]
    try { cb() } catch (e) { console.error(e) }
  }
})

ipcRenderer.on('orbit:main-push', async (_event, requestId, action) => {
  if (typeof events.onMainPushCallback !== 'function') {
    ipcSend('pushMain', [requestId, undefined])
    return
  }
  let res
  try {
    res = await Promise.resolve(events.onMainPushCallback(action))
  } catch {
    res = undefined
  }
  if (Array.isArray(res)) {
    res = { type: 'list', data: res.slice(0, 6) }
  } else if (res && typeof res === 'object' && Array.isArray(res.data)) {
    const type = ['list', 'cards', 'cells'].includes(res.type) ? res.type : 'list'
    const cap = type === 'cards' ? 4 : type === 'cells' ? 18 : 6
    res = { type, data: res.data.slice(0, cap) }
  } else {
    res = undefined
  }
  ipcSend('pushMain', [requestId, res])
})

ipcRenderer.on('orbit:main-push-select', (_event, action, selectData) => {
  if (typeof events.onMainPushSelectCallback === 'function') {
    try {
      const shouldEnter = events.onMainPushSelectCallback(action, selectData)
      if (shouldEnter) ipcSend('pushMainEnter', action)
    } catch (e) {
      console.error(e)
    }
  }
})

const setExpandHeight = height => ipcSendSync('setExpendHeight', height)

const utoolsApi = Object.freeze({
  __event__: events,
  __tools__: tools,

  onPluginReady(callback) {
    if (typeof callback !== 'function') return
    events.onPluginReady = callback
    if (pendingReady) {
      try { callback() } catch (e) { console.error(e) }
    }
  },
  onPluginEnter(callback) {
    if (typeof callback !== 'function') return
    events.onPluginEnter = callback
    if (pendingEnter) {
      const action = pendingEnter
      try { callback(action) } catch (e) { console.error(e) }
    }
  },
  onPluginOut(callback) {
    if (typeof callback !== 'function') return
    events.onPluginOut = callback
  },
  onPluginDetach(callback) {
    if (typeof callback !== 'function') return
    events.onPluginDetach = callback
  },
  onDbPull(callback) {
    if (typeof callback !== 'function') return
    events.onDbPull = callback
  },
  onScheduleTrigger(callback) {
    if (typeof callback !== 'function') return
    events.onScheduleTrigger = callback
  },
  onMainPush(callback, selectCallback) {
    if (typeof callback !== 'function') {
      delete events.onMainPushCallback
      delete events.onMainPushSelectCallback
      return
    }
    events.onMainPushCallback = callback
    if (typeof selectCallback === 'function') events.onMainPushSelectCallback = selectCallback
    else delete events.onMainPushSelectCallback
  },

  registerTool(name, handler) {
    if (typeof name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/i.test(name)) {
      throw new Error(`invalid tool name "${name}".`)
    }
    if (typeof handler !== 'function') {
      if (handler === null) {
        delete tools[name]
        ipcSend('unregisterTool', name)
        return
      }
      throw new TypeError(`tool "${name}" handler must be a function`)
    }
    tools[name] = handler
    ipcSend('registerTool', name)
  },

  hideMainWindow: (isRestorePreWindow = true) => (
    isRestorePreWindow === false
      ? (ipcSend('hideMainWindow', false), true)
      : ipcSendSync('hideMainWindow', true)
  ),
  showMainWindow: () => ipcSendSync('showMainWindow'),
  setExpendHeight: setExpandHeight,
  setExpandHeight: setExpandHeight,

  setSubInput(callback, placeholder = '', isFocus = true) {
    if (typeof callback !== 'function') return false
    events.onSubInputChange = callback
    return ipcSendSync('setSubInput', { placeholder: String(placeholder ?? ''), isFocus: isFocus !== false })
  },
  removeSubInput() {
    delete events.onSubInputChange
    return ipcSendSync('removeSubInput')
  },
  setSubInputValue: text => ipcSendSync('setSubInputValue', String(text ?? '')),
  subInputFocus: () => ipcSendSync('subInputFocus'),
  subInputSelect: () => ipcSendSync('subInputSelect'),
  subInputBlur: () => ipcSendSync('subInputBlur'),

  createBrowserWindow(url, options, callback) {
    const desc = ipcSendSync('createBrowserWindow', { url, options })
    const id = desc.id
    if (typeof callback === 'function') {
      events[`cbw:${id}`] = callback
    }
    for (const method of desc.methods) {
      desc[method] = (...args) => ipcSendSync('pluginBrowserWindowMethod', { id, method, args })
    }
    delete desc.methods
    for (const method of desc.invokes) {
      desc[method] = (...args) => ipcInvoke('pluginBrowserWindowInvoke', { id, method, args })
    }
    delete desc.invokes
    for (const method of desc.webContents.methods) {
      desc.webContents[method] = (...args) => ipcSendSync('pluginBrowserWindowMethod', { id, target: 'webContents', method, args })
    }
    delete desc.webContents.methods
    for (const method of desc.webContents.invokes) {
      desc.webContents[method] = (...args) => ipcInvoke('pluginBrowserWindowInvoke', { id, target: 'webContents', method, args })
    }
    delete desc.webContents.invokes
    return desc
  },

  sendToParent: (channel, ...args) => ipcSend('sendToParent', { channel, args }),
  outPlugin: isKill => ipcSend('outPlugin', Boolean(isKill)),
  isDarkColors: () => ipcSendSync('isDarkColors'),
  isDev: () => ipcSendSync('isDev'),
  getUser: () => ipcSendSync('getUser'),
  fetchUserServerTemporaryToken: () => ipcInvoke('fetchUserServerTemporaryToken'),
  openPayment(options, callback) {
    if (typeof callback === 'function') events.openPaymentCallback = callback
    else delete events.openPaymentCallback
    return ipcSendSync('openPayment', options)
  },
  fetchUserPayments: () => ipcInvoke('fetchUserPayments'),
  openAccountPurchase(options, callback) {
    if (typeof callback === 'function') events.openPaymentCallback = callback
    else delete events.openPaymentCallback
    return ipcSendSync('openAccountPurchase', options)
  },
  openPurchase(options, callback) {
    if (typeof callback === 'function') events.openPaymentCallback = callback
    else delete events.openPaymentCallback
    const opts = options && typeof options === 'object' ? { ...options, purchase: true } : { purchase: true }
    return ipcSendSync('openPayment', opts)
  },
  isPurchasedUser: () => ipcSendSync('isPurchasedUser'),
  getLocalId: () => ipcSendSync('getLocalId'),
  getNativeId: () => ipcSendSync('getNativeId'),
  getAppName: () => ipcSendSync('getAppName'),
  getAppVersion: () => ipcSendSync('getAppVersion'),
  getPath: name => ipcSendSync('getPath', name),
  getPluginLocalDataPath: () => ipcSendSync('getPluginLocalDataPath'),
  getPluginTempPath: () => ipcSendSync('getPluginTempPath'),
  getFileIcon: filePath => ipcSendSync('getFileIcon', filePath),
  getFileIconAsync: filePath => ipcInvoke('getFileIconAsync', filePath),
  getWindowType: () => ipcSendSync('getWindowType'),

  setFeature: feature => ipcSendSync('setFeature', feature),
  removeFeature: code => ipcSendSync('removeFeature', code),
  getFeatures: codes => ipcSendSync('getFeatures', codes),
  requestSchedule: options => ipcInvoke('requestSchedule', options),
  getSchedules: () => ipcSendSync('getSchedules'),
  removeSchedule: id => ipcSendSync('removeSchedule', id),
  redirect: (label, payload) => ipcSendSync('redirect', { label, payload }),
  getIdleUBrowsers: () => ipcSendSync('getIdleUBrowsers'),
  setUBrowserProxy: config => ipcSendSync('setUBrowserProxy', config),
  clearUBrowserCache: () => ipcSendSync('clearUBrowserCache'),
  getCmdHotKey: cmd => ipcSendSync('getCmdHotKey', cmd),
  redirectHotKeySetting: (label, autocopy) => ipcSendSync('redirectHotKeySetting', { label, autocopy }),
  redirectAiModelsSetting: () => ipcSendSync('redirectAiModelsSetting'),

  showNotification: (body, clickFeatureCode) => ipcSend('showNotification', { body, clickFeatureCode }),
  showOpenDialog: options => ipcSendSync('showOpenDialog', options),
  showSaveDialog: options => ipcSendSync('showSaveDialog', options),
  findInPage: (text, options) => ipcSend('findInPage', { text, options }),
  stopFindInPage: action => ipcSend('stopFindInPage', action),
  startDrag: filePath => ipcSend('startDrag', filePath),

  copyText: text => ipcSendSync('copyText', text),
  copyImage: img => ipcSendSync('copyImage', img),
  copyFile: filePath => ipcSendSync('copyFile', filePath),
  getCopyedFiles: () => ipcSendSync('getCopyedFiles'),
  getCopiedFiles: () => ipcSendSync('getCopyedFiles'),
  hideMainWindowPasteText: text => ipcSendSync('hideMainWindowPasteText', text),
  hideMainWindowPasteImage: img => ipcSendSync('hideMainWindowPasteImage', img),
  hideMainWindowPasteFile: filePath => ipcSendSync('hideMainWindowPasteFile', filePath),
  hideMainWindowTypeString: text => ipcSendSync('hideMainWindowTypeString', text),
  simulateKeyboardTap: (key, ...modifiers) => ipcSendSync('simulateKeyboardTap', { key, modifiers: modifiers.flat() }),
  simulateMouseMove: (x, y) => ipcSendSync('simulateMouseMove', { x, y }),
  simulateMouseClick: (x, y) => ipcSendSync('simulateMouseClick', { x, y, button: 'left', clicks: 1 }),
  simulateMouseDoubleClick: (x, y) => ipcSendSync('simulateMouseClick', { x, y, button: 'left', clicks: 2 }),
  simulateMouseRightClick: (x, y) => ipcSendSync('simulateMouseClick', { x, y, button: 'right', clicks: 1 }),
  readCurrentFolderPath: () => ipcInvoke('readCurrentFolderPath'),
  getCurrentFolderPath: () => ipcInvoke('readCurrentFolderPath'),
  readCurrentBrowserUrl: () => ipcInvoke('readCurrentBrowserUrl'),
  getCurrentBrowserUrl: () => ipcInvoke('readCurrentBrowserUrl'),

  shellOpenExternal: url => ipcSend('shellOpenExternal', url),
  shellOpenPath: fullPath => ipcSend('shellOpenPath', fullPath),
  shellOpenItem: fullPath => ipcSend('shellOpenPath', fullPath),
  shellShowItemInFolder: fullPath => ipcSend('shellShowItemInFolder', fullPath),
  shellTrashItem: fullPath => ipcInvoke('shellTrashItem', fullPath),
  shellBeep: () => ipcSend('shellBeep'),

  getCursorScreenPoint: () => ipcSendSync('getCursorScreenPoint'),
  getPrimaryDisplay: () => ipcSendSync('getPrimaryDisplay'),
  getAllDisplays: () => ipcSendSync('getAllDisplays'),
  getDisplayNearestPoint: point => ipcSendSync('getDisplayNearestPoint', point),
  getDisplayMatching: rect => ipcSendSync('getDisplayMatching', rect),
  screenToDipPoint: point => ipcSendSync('screenToDipPoint', point),
  dipToScreenPoint: point => ipcSendSync('dipToScreenPoint', point),
  screenToDipRect: rect => ipcSendSync('screenToDipRect', rect),
  dipToScreenRect: rect => ipcSendSync('dipToScreenRect', rect),
  desktopCaptureSources: options => ipcInvoke('desktopCaptureSources', options),
  screenColorPick(callback) {
    if (typeof callback !== 'function') return ipcInvoke('screenColorPick')
    ipcInvoke('screenColorPick').then(hex => {
      if (hex) callback({ hex })
    }).catch(() => {})
  },
  screenCapture(callback) {
    if (typeof callback !== 'function') return ipcInvoke('screenCapture')
    ipcInvoke('screenCapture').then(dataUrl => {
      if (dataUrl) callback(dataUrl)
    }).catch(() => {})
  },
  captureDisplay: displayId => ipcInvoke('captureDisplay', displayId),

  isMacOs: () => process.platform === 'darwin',
  isMacOS: () => process.platform === 'darwin',
  isWindows: () => process.platform === 'win32',
  isLinux: () => process.platform === 'linux',
  allAiModels: () => ipcInvoke('allAiModels'),
  ai(option, streamCallback) {
    const params = option && typeof option === 'object' ? { ...option } : {}
    const key = `ai:${Math.floor(65536 * (1 + Math.random())).toString(16).slice(1)}${Date.now().toString(36)}`
    const isStream = typeof streamCallback === 'function'
    params.stream = isStream
    let promise
    if (isStream) {
      promise = new Promise((resolve, reject) => {
        const listener = (_e, chunk) => {
          if (!chunk) {
            ipcRenderer.removeAllListeners(key)
            resolve()
            return
          }
          try { streamCallback(chunk) } catch (err) { console.error(err) }
        }
        ipcRenderer.on(key, listener)
        ipcInvoke('ai', { key, params }).then(result => {
          ipcRenderer.removeAllListeners(key)
          resolve(result)
        }).catch(err => {
          ipcRenderer.removeAllListeners(key)
          reject(err)
        })
      })
    } else {
      promise = ipcInvoke('ai', { key, params })
    }
    promise.abort = () => { ipcSend('aiAbort', key) }
    return promise
  },
  get ubrowser() {
    return new UBrowserClient(payload => ipcInvoke('runUBrowser', payload))
  },
  get sharp() {
    try {
      return require('sharp')
    } catch {
      return createSharpShim(nativeImage)
    }
  },
  runFFmpeg(args, options) {
    if (!Array.isArray(args) || !args.length || args.some(a => typeof a !== 'string')) {
      throw new Error('runFFmpeg requires a non-empty string[] args')
    }
    const opts = typeof options === 'function' ? { onProgress: options } : (options && typeof options === 'object' ? options : {})
    const onLog = typeof opts.onLog === 'function' ? opts.onLog : null
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null
    let child = null
    let aborted = false

    const promise = new Promise((resolve, reject) => {
      ipcInvoke('getFFmpegPath').then(binPath => {
        try {
          child = spawn(binPath || 'ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] })
        } catch (err) {
          reject(err)
          return
        }
        const tail = []
        let durationSec = null
        child.stderr.on('data', chunk => {
          const text = chunk.toString()
          const trimmed = text.trim()
          if (onLog && trimmed) onLog(trimmed)
          if (onProgress && durationSec === null) {
            const m = trimmed.match(/Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/)
            if (m) durationSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
          }
          if (onProgress && /time=\d+:\d{2}:\d{2}/.test(trimmed)) {
            const prog = {}
            for (const pair of trimmed.split(/\s+/)) {
              const eq = pair.indexOf('=')
              if (eq > 0) {
                const k = pair.slice(0, eq)
                const v = pair.slice(eq + 1)
                prog[k] = /^-?\d+(?:\.\d+)?$/.test(v) ? Number(v) : v
              }
            }
            if (prog.time && durationSec) {
              const parts = String(prog.time).split(':')
              const sec = Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2])
              prog.percent = Math.min(100, (sec / durationSec) * 100)
            }
            onProgress(prog)
          } else if (trimmed) {
            tail.push(trimmed)
            if (tail.length > 6) tail.shift()
          }
        })
        child.on('error', reject)
        child.on('close', code => {
          if (aborted) reject(new Error('ffmpeg aborted'))
          else if (code !== 0) reject(new Error(tail.join('\n') || `ffmpeg exited with code ${code}`))
          else resolve()
        })
      }).catch(reject)
    })

    promise.kill = () => {
      if (!child || child.exitCode !== null) return
      aborted = true
      child.kill()
    }
    promise.quit = () => {
      if (!child || child.exitCode !== null) return
      try {
        child.stdin.write('q\n')
        child.stdin.end()
      } catch { /* ignore */ }
    }
    return promise
  },

  db: Object.freeze({
    put: doc => ipcSendSync('dbPut', doc),
    get: id => ipcSendSync('dbGet', id),
    remove: docOrId => ipcSendSync('dbRemove', docOrId),
    bulkDocs: docs => ipcSendSync('dbBulkDocs', docs),
    allDocs: key => ipcSendSync('dbAllDocs', key),
    postAttachment: (docId, attachment, type) => ipcSendSync('dbPostAttachment', { docId, attachment, type }),
    getAttachment: docId => ipcSendSync('dbGetAttachment', docId),
    getAttachmentType: docId => ipcSendSync('dbGetAttachmentType', docId),
    replicateStateFromCloud: () => 0,
    promises: Object.freeze({
      put: doc => ipcInvoke('dbPromisePut', doc),
      get: id => ipcInvoke('dbPromiseGet', id),
      remove: docOrId => ipcInvoke('dbPromiseRemove', docOrId),
      bulkDocs: docs => ipcInvoke('dbPromiseBulkDocs', docs),
      allDocs: key => ipcInvoke('dbPromiseAllDocs', key),
      postAttachment: (docId, attachment, type) => ipcInvoke('dbPromisePostAttachment', { docId, attachment, type }),
      getAttachment: docId => ipcInvoke('dbPromiseGetAttachment', docId),
      getAttachmentType: docId => ipcInvoke('dbPromiseGetAttachmentType', docId),
      replicateStateFromCloud: () => Promise.resolve(0)
    })
  }),

  dbStorage: Object.freeze({
    setItem: (key, value) => { ipcSendSync('dbStorageSetItem', { key: String(key), value }) },
    getItem: key => ipcSendSync('dbStorageGetItem', String(key)),
    removeItem: key => { ipcSendSync('dbStorageRemoveItem', String(key)) }
  }),

  dbCryptoStorage: Object.freeze({
    setItem: (key, value) => { ipcSendSync('dbCryptoStorageSetItem', { key: String(key), value }) },
    getItem: key => ipcSendSync('dbCryptoStorageGetItem', String(key)),
    removeItem: key => { ipcSendSync('dbStorageRemoveItem', String(key)) }
  })
})

window.utools = utoolsApi

// Load plugin's own preload.js explicitly in CommonJS mode (immune to ancestor "type": "module" package.json)
function resolveRelativeInPlugin(baseFile, specifier, pluginRoot) {
  const baseDir = path.dirname(baseFile)
  const rawTarget = path.resolve(baseDir, specifier)
  const candidates = [
    rawTarget,
    `${rawTarget}.js`,
    `${rawTarget}.cjs`,
    `${rawTarget}.json`,
    path.join(rawTarget, 'index.js'),
    path.join(rawTarget, 'index.cjs')
  ]
  for (const candidate of candidates) {
    try {
      const real = fs.realpathSync(candidate)
      const rel = path.relative(pluginRoot, real)
      if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`)) continue
      if (fs.statSync(real).isFile()) return real
    } catch { /* try next */ }
  }
  return null
}

function loadPluginCommonJS(entryPath, pluginRoot) {
  const realRoot = fs.realpathSync(pluginRoot)
  const cache = new Map()

  function loadFile(filePath) {
    const realFile = fs.realpathSync(filePath)
    if (cache.has(realFile)) return cache.get(realFile).exports

    const ext = path.extname(realFile).toLowerCase()
    const mod = { exports: {}, filename: realFile, id: realFile, loaded: false }
    cache.set(realFile, mod)

    if (ext === '.json') {
      mod.exports = JSON.parse(fs.readFileSync(realFile, 'utf8'))
      mod.loaded = true
      return mod.exports
    }

    const nativeRequire = Module.createRequire(realFile)
    const customRequire = specifier => {
      if (typeof specifier === 'string' && (specifier.startsWith('./') || specifier.startsWith('../'))) {
        const local = resolveRelativeInPlugin(realFile, specifier, realRoot)
        if (local) return loadFile(local)
      }
      return nativeRequire(specifier)
    }
    customRequire.resolve = nativeRequire.resolve

    const code = fs.readFileSync(realFile, 'utf8').replace(/^\uFEFF/, '')
    const wrapper = new Function('exports', 'require', 'module', '__filename', '__dirname', code)
    wrapper(mod.exports, customRequire, mod, realFile, path.dirname(realFile))
    mod.loaded = true
    return mod.exports
  }

  return loadFile(entryPath)
}

try {
  const meta = ipcSendSync('__getPreloadMeta')
  if (meta && typeof meta.preload === 'string' && typeof meta.root === 'string') {
    loadPluginCommonJS(meta.preload, meta.root)
  }
} catch (error) {
  console.error('[Orbit] Failed to load plugin preload:', error)
}
