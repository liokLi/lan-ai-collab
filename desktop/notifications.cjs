const path = require('node:path');

function createNotifier({ BrowserWindow, screen, ipcMain }, openRequest) {
  const MAX_VISIBLE = 5;
  const slots = [];
  let stopped = false;

  function acquireSlot() {
    const empty = slots.findIndex(item => !item);
    if (empty !== -1) return empty;
    if (slots.length < MAX_VISIBLE) { slots.push(null); return slots.length - 1; }
    const oldest = slots.shift();
    if (oldest && !oldest.isDestroyed()) oldest.close();
    slots.unshift(null);
    return 0;
  }

  function show(item) {
    if (stopped || !item || typeof item.title !== 'string') return;
    const index = acquireSlot();
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(420, area.width - 32);
    const height = 132;
    const current = new BrowserWindow({
      width, height,
      x: area.x + area.width - width - 16,
      y: area.y + 16 + index * (height + 12),
      frame: false, resizable: false, movable: false, minimizable: false,
      maximizable: false, skipTaskbar: true, focusable: false, alwaysOnTop: true,
      show: false, backgroundColor: '#ffffff',
      webPreferences: { preload: path.join(__dirname, 'notification-preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    slots[index] = current;
    current.requestId = item.id;
    current.setAlwaysOnTop(true, 'screen-saver');
    current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    current.webContents.on('will-navigate', event => event.preventDefault());
    current.once('ready-to-show', () => { if (!current.isDestroyed()) current.showInactive(); });
    current.once('closed', () => { if (slots[index] === current) slots[index] = null; });
    current.loadFile(path.join(__dirname, 'notification.html'), {
      query: {
        title: item.title.slice(0, 120),
        kind: ['new', 'reply', 'status'].includes(item.kind) ? item.kind : 'new',
        actor: String(item.actor || '').slice(0, 40)
      }
    }).catch(() => { if (!current.isDestroyed()) current.close(); });
  }

  function handleAction(event, action) {
    if (!['open', 'dismiss'].includes(action)) return;
    const current = slots.find(item => item && !item.isDestroyed() && event.sender === item.webContents);
    if (!current || event.senderFrame !== current.webContents.mainFrame) return;
    const id = current.requestId;
    current.close();
    if (action === 'open') openRequest(id);
  }

  ipcMain.on('collab:notification-action', handleAction);
  return {
    show,
    close() {
      stopped = true;
      ipcMain.removeListener('collab:notification-action', handleAction);
      for (const current of slots) if (current && !current.isDestroyed()) current.close();
      slots.length = 0;
    }
  };
}

module.exports = { createNotifier };
