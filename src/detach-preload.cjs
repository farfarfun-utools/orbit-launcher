const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('detachBridge', {
  platform: process.platform,
  setAlwaysOnTop: value => ipcRenderer.send('detach:pin', Boolean(value)),
  minimize: () => ipcRenderer.send('detach:minimize'),
  maximize: () => ipcRenderer.send('detach:maximize'),
  close: () => ipcRenderer.send('detach:close'),
  toggleDevTools: () => ipcRenderer.send('detach:devtools'),
  reload: () => ipcRenderer.send('detach:reload'),
  subInput: text => ipcRenderer.send('detach:input', String(text ?? '')),
  onInit: fn => ipcRenderer.on('detach:init', (_e, data) => fn(data)),
  onSubInput: fn => ipcRenderer.on('detach:subinput', (_e, data) => fn(data)),
  onSubInputAction: fn => ipcRenderer.on('detach:subinput-action', (_e, data) => fn(data)),
  onTheme: fn => ipcRenderer.on('detach:theme', (_e, dark) => fn(dark))
})
