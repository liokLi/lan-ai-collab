import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const { createNotifier } = createRequire(import.meta.url)('../desktop/notifications.cjs');

test('右上角通知不激活主窗口，按队列展示标题并只接受自己的点击事件', t => {
  const windows = [];
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.destroyed = false;
      this.webContents = new EventEmitter(); this.webContents.mainFrame = {};
      this.webContents.setWindowOpenHandler = () => {};
      windows.push(this);
    }
    setAlwaysOnTop(value, level) { this.level = level; }
    loadFile(file, options) { this.query = options.query; return Promise.resolve(); }
    showInactive() { this.shownInactive = true; }
    isDestroyed() { return this.destroyed; }
    close() { this.destroyed = true; this.emit('closed'); }
  }
  const ipcMain = new EventEmitter();
  const opened = [];
  const notifier = createNotifier({ BrowserWindow: Window, ipcMain, screen: {
    getCursorScreenPoint: () => ({ x: 2000, y: 200 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 1920, y: 0, width: 1920, height: 1040 } })
  } }, id => opened.push(id));
  t.after(() => notifier.close());
  notifier.show({ title: '会员筛选接口已完成', body: '不应显示的正文', id: 'first' });
  notifier.show({ title: '新增需求', id: 'second' });
  assert.equal(windows.length, 1);
  const first = windows[0]; first.emit('ready-to-show');
  assert.equal(first.options.x, 3384);
  assert.equal(first.options.y, 16);
  assert.equal(first.options.focusable, false);
  assert.equal(first.options.alwaysOnTop, true);
  assert.equal(first.shownInactive, true);
  assert.deepEqual(first.query, { title: '会员筛选接口已完成' });
  ipcMain.emit('collab:notification-action', { sender: {} }, 'open');
  assert.deepEqual(opened, []);
  ipcMain.emit('collab:notification-action', { sender: first.webContents, senderFrame: first.webContents.mainFrame }, 'open');
  assert.deepEqual(opened, ['first']);
  assert.equal(windows.length, 2);
  assert.equal(windows[1].query.title, '新增需求');
  notifier.close();
  assert.equal(windows[1].destroyed, true);
  assert.equal(ipcMain.listenerCount('collab:notification-action'), 0);
});
