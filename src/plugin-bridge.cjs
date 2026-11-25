const { contextBridge, ipcRenderer } = require('electron')

let entry
let isReady = false
let enter
let out
let ready
let input

ipcRenderer.on('plugin:ready', () => {
  isReady = true
  ready?.()
})

ipcRenderer.on('plugin:enter', (_event, action) => {
  entry = action
  enter?.(action)
})

ipcRenderer.on('plugin:out', () => {
  out?.(false)
})

ipcRenderer.on('plugin:input', (_event, text) => input?.({ text }))

const expand = height => ipcRenderer.sendSync('plugin:height', height)
const hostPlatform = ipcRenderer.sendSync('plugin:platform') || 'linux'

contextBridge.exposeInMainWorld('utools', {
  onPluginReady(callback) {
    if (typeof callback !== 'function') return
    ready = callback
    if (isReady) ready()
  },
  onPluginEnter(callback) {
    if (typeof callback !== 'function') return
    enter = callback
    if (entry) enter(entry)
  },
  onPluginOut(callback) {
    if (typeof callback !== 'function') return
    out = callback
  },
  setExpandHeight: expand,
  setExpendHeight: expand,
  setSubInput(callback, placeholder = '', focus = true) {
    if (typeof callback !== 'function') return false
    const accepted = ipcRenderer.sendSync('plugin:subinput', placeholder, focus)
    if (accepted) input = callback
    return accepted
  },
  setSubInputValue: text => ipcRenderer.sendSync('plugin:subinput-value', text),
  subInputFocus: () => ipcRenderer.sendSync('plugin:subinput-focus', 'focus'),
  subInputBlur: () => ipcRenderer.sendSync('plugin:subinput-focus', 'blur'),
  subInputSelect: () => ipcRenderer.sendSync('plugin:subinput-focus', 'select'),
  removeSubInput() {
    input = undefined
    return ipcRenderer.sendSync('plugin:subinput', null, false)
  },
  outPlugin: () => ipcRenderer.send('plugin:exit'),
  hideMainWindow: () => ipcRenderer.sendSync('plugin:hide'),
  showMainWindow: () => ipcRenderer.sendSync('plugin:show'),
  copyText: text => ipcRenderer.sendSync('plugin:copy', text),
  copyImage: img => ipcRenderer.sendSync('plugin:copy-image', img),
  shellOpenExternal: url => ipcRenderer.send('plugin:open-url', url),
  showNotification: body => ipcRenderer.send('plugin:notify', body),
  isDarkColors: () => ipcRenderer.sendSync('plugin:is-dark'),
  isLinux: () => hostPlatform === 'linux',
  isMacOs: () => hostPlatform === 'darwin',
  isWindows: () => hostPlatform === 'win32',
  getFeatures: codes => ipcRenderer.sendSync('plugin:features', 'get', codes),
  setFeature: feature => ipcRenderer.sendSync('plugin:features', 'set', feature),
  removeFeature: code => ipcRenderer.sendSync('plugin:features', 'remove', code),
  dbStorage: {
    getItem: key => ipcRenderer.sendSync('plugin:db-storage', 'get', key),
    setItem: (key, value) => ipcRenderer.sendSync('plugin:db-storage', 'set', key, value),
    removeItem: key => ipcRenderer.sendSync('plugin:db-storage', 'remove', key)
  },
  db: {
    get: id => ipcRenderer.sendSync('plugin:db', 'get', id),
    put: doc => ipcRenderer.sendSync('plugin:db', 'put', doc),
    remove: docOrId => ipcRenderer.sendSync('plugin:db', 'remove', docOrId),
    allDocs: key => ipcRenderer.sendSync('plugin:db', 'allDocs', key)
  }
})
