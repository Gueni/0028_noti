const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('notiDesktop', {
  notiRoot: () => ipcRenderer.invoke('noti:root'),
  pickRoot: () => ipcRenderer.invoke('noti:pick'),
  list: (rel) => ipcRenderer.invoke('noti:list', rel),
  read: (rel) => ipcRenderer.invoke('noti:read', rel),
  savePdf: (name, data) => ipcRenderer.invoke('noti:savePdf', name, data),
  openFolder: (rel) => ipcRenderer.invoke('noti:open', rel),
  onChange: (cb) => ipcRenderer.on('noti:changed', () => cb()),
});
