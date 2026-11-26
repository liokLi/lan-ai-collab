const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('collabDesktop', {
  copyText: text => ipcRenderer.invoke('collab:copy-text', text),
  notify: (title, body) => ipcRenderer.invoke('collab:notify', { title, body })
});
