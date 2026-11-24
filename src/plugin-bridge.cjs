const { contextBridge, ipcRenderer } = require('electron')

let entry
let enter
let input

ipcRenderer.on('plugin:enter', (_event, action) => {
  entry = action
  enter?.(action)
})
ipcRenderer.on('plugin:input', (_event, text) => input?.({ text }))

const expand = height => ipcRenderer.sendSync('plugin:height', height)

contextBridge.exposeInMainWorld('utools', {
  onPluginEnter(callback) {
    if (typeof callback !== 'function') return
    enter = callback
    if (entry) enter(entry)
  },
  setExpandHeight: expand,
  setExpendHeight: expand,
  setSubInput(callback, placeholder = '', focus = true) {
    if (typeof callback !== 'function') return false
    const accepted = ipcRenderer.sendSync('plugin:subinput', placeholder, focus)
    if (accepted) input = callback
    return accepted
  },
  removeSubInput() {
    input = undefined
    return ipcRenderer.sendSync('plugin:subinput', null, false)
  },
  outPlugin: () => ipcRenderer.send('plugin:exit'),
  copyText: text => ipcRenderer.sendSync('plugin:copy', text),
  shellOpenExternal: url => ipcRenderer.send('plugin:open-url', url)
})
