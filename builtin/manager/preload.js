'use strict'

const { ipcRenderer } = require('electron')

window.orbitManager = {
  getState: () => ipcRenderer.invoke('manager:state'),
  updatePrefs: patch => ipcRenderer.invoke('manager:update-prefs', patch),
  importFile: () => ipcRenderer.invoke('manager:import-file'),
  importDir: () => ipcRenderer.invoke('manager:import-dir'),
  removePlugin: manifest => ipcRenderer.invoke('manager:remove-plugin', manifest),
  openPlugin: (pluginId, code) => ipcRenderer.invoke('manager:open-plugin', pluginId, code),
  openFolder: folder => ipcRenderer.invoke('manager:open-folder', folder)
}
