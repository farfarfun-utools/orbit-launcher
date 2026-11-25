'use strict'

const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('floatBall', {
  toggleMain: () => ipcRenderer.send('floatball:toggle-main'),
  openMenu: () => ipcRenderer.send('floatball:menu'),
  moveBy: (dx, dy) => ipcRenderer.send('floatball:move-by', { dx, dy }),
  moveEnd: () => ipcRenderer.send('floatball:move-end'),
  dropFiles: paths => ipcRenderer.send('floatball:drop-files', paths),
  getFilePath: file => (webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : file?.path || ''),
  onTheme: fn => ipcRenderer.on('floatball:theme', (_e, dark) => fn(dark))
})
