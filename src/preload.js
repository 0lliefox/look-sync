'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getSettings: () => ipcRenderer.invoke('get-settings'),
  initialFolder: () => ipcRenderer.invoke('initial-folder'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  pickCatalog: () => ipcRenderer.invoke('pick-catalog'),
  scan: (folder) => ipcRenderer.invoke('scan', folder),
  renameGroup: (signature, name) => ipcRenderer.invoke('rename-group', signature, name),
  writeSidecars: (options) => ipcRenderer.invoke('write-sidecars', options),
  exportPresets: () => ipcRenderer.invoke('export-presets'),
  reveal: (target) => ipcRenderer.invoke('reveal', target),
  onScanProgress: (callback) => ipcRenderer.on('scan-progress', (_event, progress) => callback(progress)),
});
