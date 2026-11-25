'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('colorPickBridge', {
  onInit: fn => ipcRenderer.on('colorpick:init', (_e, data) => fn(data)),
  commit: hex => ipcRenderer.send('colorpick:commit', hex),
  cancel: () => ipcRenderer.send('colorpick:cancel')
})
