'use strict'

const { ipcRenderer } = require('electron')

window.orbitClipboard = {
  list: () => ipcRenderer.invoke('clipboard:list'),
  toggle: () => ipcRenderer.invoke('clipboard:toggle'),
  copy: text => ipcRenderer.invoke('clipboard:copy', text),
  pin: id => ipcRenderer.invoke('clipboard:pin', id),
  remove: id => ipcRenderer.invoke('clipboard:delete', id),
  clear: () => ipcRenderer.invoke('clipboard:clear')
}
