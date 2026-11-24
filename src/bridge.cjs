const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('orbit', {
  list: () => ipcRenderer.invoke('orbit:list'),
  execute: (id, query) => ipcRenderer.invoke('orbit:execute', id, query),
  hide: () => ipcRenderer.send('orbit:hide'),
  closePlugin: () => ipcRenderer.send('orbit:close-plugin'),
  pluginInput: text => ipcRenderer.send('orbit:input', text),
  onShow: fn => ipcRenderer.on('orbit:show', () => fn()),
  onPlugin: fn => ipcRenderer.on('orbit:plugin', (_event, value) => fn(value)),
  onChange: fn => ipcRenderer.on('orbit:change', () => fn())
})
