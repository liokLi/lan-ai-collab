const path = require('node:path');

function createNotifier({ BrowserWindow, screen, ipcMain }, openRequest) {
  const queue = [];
  let window;
  let timer;
  let stopped = false;
  function showNext() {
    if (stopped || window || !queue.length) return;
    const item = queue.shift();
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(440, area.width - 32);
    const height = Math.min(160, area.height - 32);
    const current = new BrowserWindow({
      width, height, x: area.x + area.width - width - 16, y: area.y + 16,
      frame: false, resizable: false, movable: false, minimizable: false,
      maximizable: false, skipTaskbar: true, focusable: false, alwaysOnTop: true,
      show: false, backgroundColor: '#ffffff',
      webPreferences: { preload: path.join(__dirname, 'notification-preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    window = current;
    current.setAlwaysOnTop(true, 'screen-saver');
    current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    current.webContents.on('will-navigate', event => event.preventDefault());
    current.once('ready-to-show', () => {
      if (current.isDestroyed()) return;
      current.showInactive();
      timer = setTimeout(() => current.close(), 8000);
    });
    current.once('closed', () => {
      clearTimeout(timer);
      window = null;
      showNext();
    });
    current.loadFile(path.join(__dirname, 'notification.html'), { query: { title: item.title } }).catch(() => {
      if (!current.isDestroyed()) current.close();
    });
    current.requestId = item.id;
  }
  function handleAction(event, action) {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return;
    if (!['open', 'dismiss'].includes(action)) return;
    const id = window.requestId;
    window.close();
    if (action === 'open') openRequest(id);
  }
  ipcMain.on('collab:notification-action', handleAction);
  return {
    show(item) { if (!stopped && item && typeof item.title === 'string') { queue.push({ id: item.id, title: item.title.slice(0, 120) }); showNext(); } },
    close() {
      stopped = true;
      queue.length = 0;
      clearTimeout(timer);
      ipcMain.removeListener('collab:notification-action', handleAction);
      if (window && !window.isDestroyed()) window.close();
    }
  };
}

module.exports = { createNotifier };
