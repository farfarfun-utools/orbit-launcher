'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('superPanel', {
  onShow: fn => ipcRenderer.on('superpanel:show', (_e, data) => fn(data)),
  onTheme: fn => ipcRenderer.on('superpanel:theme', (_e, dark) => fn(dark)),
  execute: (action) => ipcRenderer.invoke('superpanel:execute', action),
  hide: () => ipcRenderer.send('superpanel:hide'),
  resize: height => ipcRenderer.send('superpanel:resize', height),
  openSettings: () => ipcRenderer.send('superpanel:settings')
})
