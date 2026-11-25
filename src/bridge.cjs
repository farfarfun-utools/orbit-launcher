const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('orbit', {
  search: (query, attachment) => ipcRenderer.invoke('orbit:search', query, attachment),
  execute: (id, payload) => ipcRenderer.invoke('orbit:execute', id, payload),
  openManager: section => ipcRenderer.invoke('orbit:open-manager', section),
  removePlugin: manifest => ipcRenderer.invoke('orbit:remove-plugin', manifest),
  toggleHomePin: id => ipcRenderer.invoke('orbit:toggle-home-pin', id),
  readPasteAttachment: () => ipcRenderer.invoke('orbit:read-paste'),
  resolveDroppedFiles: paths => ipcRenderer.invoke('orbit:resolve-files', paths),
  getFilePath: file => (webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : file?.path || ''),
  detachPlugin: () => ipcRenderer.invoke('orbit:detach-plugin'),
  toggleDevTools: () => ipcRenderer.invoke('orbit:toggle-devtools'),
  reloadPlugin: () => ipcRenderer.invoke('orbit:reload-plugin'),
  showPluginMenu: () => ipcRenderer.send('orbit:plugin-menu'),
  showItemMenu: item => ipcRenderer.send('orbit:item-menu', item),
  setHeight: height => ipcRenderer.send('orbit:set-height', height),
  hide: () => ipcRenderer.send('orbit:hide'),
  closePlugin: () => ipcRenderer.send('orbit:close-plugin'),
  pluginInput: text => ipcRenderer.send('orbit:input', text),
  onShow: fn => ipcRenderer.on('orbit:show', (_e, data) => fn(data)),
  onPlugin: fn => ipcRenderer.on('orbit:plugin', (_e, value) => fn(value)),
  onSubInputAction: fn => ipcRenderer.on('orbit:subinput-action', (_e, value) => fn(value)),
  onTheme: fn => ipcRenderer.on('orbit:theme', (_e, dark) => fn(dark)),
  onChange: fn => ipcRenderer.on('orbit:change', () => fn()),
  onMainPushResult: fn => ipcRenderer.on('orbit:main-push-result', (_e, data) => fn(data))
})
