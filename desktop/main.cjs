const { app, BrowserWindow, Menu, dialog, Tray, nativeImage, ipcMain, screen, clipboard } = require('electron');
const { createNotifier } = require('./notifications.cjs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let agent;
let mainWindow;
let tray;
let notifier;
let quitting = false;
const origin = 'http://127.0.0.1:43120';
const importLocal = file => import(pathToFileURL(path.join(__dirname, '..', file)).href);
function showWindow(fragment = '') {
  if (!mainWindow) return;
  if (fragment) mainWindow.loadURL(origin + '/#' + fragment);
  mainWindow.show(); mainWindow.restore(); mainWindow.focus();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId('io.github.liokli.lanaicollab');
  app.on('second-instance', () => showWindow());
  app.whenReady().then(async () => {
    notifier = createNotifier({ BrowserWindow, screen, ipcMain }, id => showWindow(id ? 'request=' + id : 'inbox'));
    const { startAgent } = await importLocal('agent/index.js');
    agent = startAgent({
      dataDir: path.join(app.getPath('userData'), 'agent'),
      downloadDir: path.join(app.getPath('downloads'), 'LAN AI Collab'),
      onPreferences: preferences => app.setLoginItemSettings({ openAtLogin: preferences.startOnLogin, args: ['--background'] }),
      onNotification: item => notifier.show(item)
    });
    await new Promise((resolve, reject) => { agent.server.once('listening', resolve); agent.server.once('error', reject); });
    mainWindow = new BrowserWindow({
      title: '局域网 AI 协作站', width: 1280, height: 900, minWidth: 850, minHeight: 620,
      icon: path.join(__dirname, 'icon.png'), backgroundColor: '#f3f7f8', show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainWindow.webContents.on('will-navigate', (event, destination) => {
      try { if (new URL(destination).origin !== origin) event.preventDefault(); }
      catch { event.preventDefault(); }
    });
    mainWindow.webContents.session.setPermissionRequestHandler((contents, permission, callback) => callback(false));
    ipcMain.handle('collab:copy-text', (event, text) => {
      if (event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('无法复制');
      if (typeof text !== 'string' || text.length > 200000) throw new Error('复制内容无效');
      clipboard.writeText(text);
    });
    ipcMain.handle('collab:notify', async (event, payload) => {
      if (event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return;
      if (!payload || typeof payload.title !== 'string') return;
      notifier.show({ title: payload.title, kind: payload.kind, actor: payload.actor });
    });
    const image = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
    tray = new Tray(image.resize({ width: 20, height: 20 }));
    tray.setToolTip('局域网 AI 协作站 · 后台运行中');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开 AI 接入', click: () => showWindow('ai') },
      { label: '查看需求', click: () => showWindow('inbox') },
      { type: 'separator' }, { label: '退出协作站', click: () => { quitting = true; app.quit(); } }
    ]));
    tray.on('double-click', () => showWindow());
    mainWindow.on('close', event => { if (!quitting) { event.preventDefault(); mainWindow.hide(); } });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: '协作站', submenu: [{ label: 'AI 接入', click: () => showWindow('ai') }, { label: '需求收件箱', click: () => showWindow('inbox') }, { type: 'separator' }, { label: '退出', click: () => { quitting = true; app.quit(); } }] },
      { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: '视图', submenu: [{ role: 'reload', label: '刷新' }, { role: 'toggleDevTools', label: '开发者工具' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] }
    ]));
    mainWindow.once('ready-to-show', () => { if (!process.argv.includes('--background')) mainWindow.show(); });
    await mainWindow.loadURL(origin + '/#ai');
  }).catch(error => {
    dialog.showErrorBox('协作站启动失败', error.code === 'EADDRINUSE' ? '本机 AI 接入端口已被占用，请先退出正在运行的开发版或另一个协作站进程。' : error.message);
    quitting = true; app.quit();
  });
  app.on('before-quit', () => { quitting = true; notifier?.close(); if (agent) { agent.close(); agent.server.closeAllConnections(); agent.server.close(); } });
}
