const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vincent', {
  isDesktop: true,
  live: true,
  platform: process.platform,
  windowAction: (action) => ipcRenderer.invoke('vincent:window', action),
  linkStatus: () => ipcRenderer.invoke('vincent:link-status'),
  wifiSetup: () => ipcRenderer.invoke('vincent:wifi-setup'),
  linkConnect: (host) => ipcRenderer.invoke('vincent:link-connect', host),
  linkMeasure: (msg) => ipcRenderer.invoke('vincent:link-measure', msg),
  linkEnd: () => ipcRenderer.invoke('vincent:link-end'),
  linkDisconnect: () => ipcRenderer.invoke('vincent:link-disconnect'),
  getDisplays: () => ipcRenderer.invoke('vincent:displays'),
  getDisplayAnchor: () => ipcRenderer.invoke('vincent:display-anchor'),
  patchOpen: (displayId, opts) => ipcRenderer.invoke('vincent:patch-open', displayId, opts),
  patchSet: (color) => ipcRenderer.invoke('vincent:patch-set', color),
  patchClose: () => ipcRenderer.invoke('vincent:patch-close'),
  colorStatus: (displayId) => ipcRenderer.invoke('vincent:color-status', displayId),
  colorSet: (req) => ipcRenderer.invoke('vincent:color-set', req),
  colorRestore: (req) => ipcRenderer.invoke('vincent:color-restore', req),
  checkUpdate: () => ipcRenderer.invoke('vincent:check-update'),
  getLogPath: () => ipcRenderer.invoke('vincent:log-path'),
  showLog: () => ipcRenderer.invoke('vincent:show-log'),
  openExternal: (url) => ipcRenderer.invoke('vincent:open-external', url),
  patchReady: () => ipcRenderer.send('vincent:patch-ready'),
  onPatch: (cb) => {
    const fn = (_event, color) => cb(color);
    ipcRenderer.on('vincent:patch', fn);
    return () => ipcRenderer.removeListener('vincent:patch', fn);
  },
});
