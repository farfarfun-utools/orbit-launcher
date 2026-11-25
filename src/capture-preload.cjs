'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('captureBridge', {
  onInit: fn => ipcRenderer.on('capture:init', (_e, data) => fn(data)),
  commit: rect => ipcRenderer.send('capture:commit', rect),
  cancel: () => ipcRenderer.send('capture:cancel')
})
