'use strict'

const { ipcRenderer } = require('electron')

window.orbitManager = {
  getState: () => ipcRenderer.invoke('manager:state'),
  updatePrefs: patch => ipcRenderer.invoke('manager:update-prefs', patch),
  importFile: () => ipcRenderer.invoke('manager:import-file'),
  importDir: () => ipcRenderer.invoke('manager:import-dir'),
  removePlugin: manifest => ipcRenderer.invoke('manager:remove-plugin', manifest),
  openPlugin: (pluginId, code) => ipcRenderer.invoke('manager:open-plugin', pluginId, code),
  openFolder: folder => ipcRenderer.invoke('manager:open-folder', folder),
  togglePluginEnabled: (pluginId, enabled) => ipcRenderer.invoke('manager:toggle-plugin-enabled', pluginId, enabled),
  togglePluginKeepAlive: (pluginId, keepAlive) => ipcRenderer.invoke('manager:toggle-plugin-keepalive', pluginId, keepAlive),
  togglePluginAutoDetach: (pluginId, enabled) => ipcRenderer.invoke('manager:toggle-plugin-autodetach', pluginId, enabled),
  killPlugin: pluginId => ipcRenderer.invoke('manager:kill-plugin', pluginId),
  clearBackground: includeDetached => ipcRenderer.invoke('manager:clear-background', includeDetached),
  clearPluginData: pluginId => ipcRenderer.invoke('manager:clear-plugin-data', pluginId),
  clearUsage: () => ipcRenderer.invoke('manager:clear-usage'),
  clearClipboard: () => ipcRenderer.invoke('manager:clear-clipboard'),
  toggleHomePin: id => ipcRenderer.invoke('manager:toggle-home-pin', id),
  toggleSuperPanelPin: id => ipcRenderer.invoke('manager:toggle-superpanel-pin', id),
  previewSuperPanel: () => ipcRenderer.invoke('manager:preview-superpanel'),
  upsertShortcut: entry => ipcRenderer.invoke('manager:upsert-shortcut', entry),
  removeShortcut: id => ipcRenderer.invoke('manager:remove-shortcut', id),
  addLocalOpen: entry => ipcRenderer.invoke('manager:add-localopen', entry),
  pickLocalOpen: mode => ipcRenderer.invoke('manager:pick-localopen', mode),
  removeLocalOpen: id => ipcRenderer.invoke('manager:remove-localopen', id),
  upsertSchedule: task => ipcRenderer.invoke('manager:upsert-schedule', task),
  removeSchedule: id => ipcRenderer.invoke('manager:remove-schedule', id),
  runSchedule: id => ipcRenderer.invoke('manager:run-schedule', id),
  hideFloatBall30m: () => ipcRenderer.invoke('manager:hide-floatball-30m'),
  upsertAiModel: entry => ipcRenderer.invoke('manager:upsert-ai-model', entry),
  removeAiModel: id => ipcRenderer.invoke('manager:remove-ai-model', id)
}
