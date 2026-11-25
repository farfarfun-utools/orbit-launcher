const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('orbit', {
  search: (query, filter) => ipcRenderer.invoke('orbit:search', query, filter),
  execute: (id, payload) => ipcRenderer.invoke('orbit:execute', id, payload),
  removePlugin: manifest => ipcRenderer.invoke('orbit:remove-plugin', manifest),
  pinClipboard: id => ipcRenderer.invoke('orbit:clipboard-pin', id),
  deleteClipboard: id => ipcRenderer.invoke('orbit:clipboard-delete', id),
  togglePin: () => ipcRenderer.invoke('orbit:toggle-pin'),
  toggleDevTools: () => ipcRenderer.invoke('orbit:toggle-devtools'),
  hide: () => ipcRenderer.send('orbit:hide'),
  closePlugin: () => ipcRenderer.send('orbit:close-plugin'),
  pluginInput: text => ipcRenderer.send('orbit:input', text),
  onShow: fn => ipcRenderer.on('orbit:show', () => fn()),
  onPlugin: fn => ipcRenderer.on('orbit:plugin', (_event, value) => fn(value)),
  onSubInputAction: fn => ipcRenderer.on('orbit:subinput-action', (_event, value) => fn(value)),
  onChange: fn => ipcRenderer.on('orbit:change', () => fn()),
  onPinChange: fn => ipcRenderer.on('orbit:pin', (_event, value) => fn(value))
})
