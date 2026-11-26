const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('collabNotification', {
  open: () => ipcRenderer.send('collab:notification-action', 'open'),
  dismiss: () => ipcRenderer.send('collab:notification-action', 'dismiss')
});
