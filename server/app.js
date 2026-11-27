import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { Store } from './store.js';
import { discover, localAddresses } from './discovery.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const statuses = ['pending', 'working', 'done'];
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const text = (value, label, max, required = true) => {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
    fail(400, label + '不能为空且不能超过 ' + max + ' 个字符');
  }
  return value.trim();
};

export function createApp({ dataDir }) {
  const store = new Store(dataDir);
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    if (req.headers.origin) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host) return res.status(403).json({ error: '不允许跨站请求' });
      } catch { return res.status(403).json({ error: '无效来源' }); }
    }
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  const visibleUser = user => ({ id: user.id, name: user.name, role: user.role, online: Date.now() - user.lastSeen < 25000 });
  const participant = (task, user) => task.senderId === user.id || task.recipientId === user.id;
  const getTask = (id, user) => {
    const task = store.data.tasks.find(item => item.id === id);
    if (!task || !participant(task, user)) fail(404, '需求不存在');
    return task;
  };
  const visibleAttachment = item => ({ id: item.id, name: item.name, size: item.size, type: item.type });
  const visibleTask = (task, user) => ({
    ...task,
    reads: undefined,
    unread: (task.reads[user.id] || 0) < task.revision,
    attachments: task.attachmentIds.map(id => visibleAttachment(store.data.attachments.find(item => item.id === id))),
    replies: task.replies.map(reply => ({ ...reply, attachments: reply.attachmentIds.map(id => visibleAttachment(store.data.attachments.find(item => item.id === id))) }))
  });
  const attachmentsFor = (ids, user) => {
    if (!Array.isArray(ids) || ids.length > 10 || new Set(ids).size !== ids.length) fail(400, '每次最多附加 10 个文件');
    return ids.map(id => {
      const attachment = store.data.attachments.find(item => item.id === id && item.ownerId === user.id && !item.taskId);
      if (!attachment) fail(400, '附件无效或已经发送');
      return attachment;
    });
  };
  const touch = (task, user) => {
    task.updatedAt = new Date().toISOString();
    task.updatedBy = user.id;
    task.revision += 1;
    task.reads[user.id] = task.revision;
  };

  app.get('/api/info', (req, res) => res.json({
    name: '局域网 AI 协作站', instanceId: store.data.instanceId,
    addresses: localAddresses(req.socket.localPort)
  }));
  app.get('/api/discover', async (req, res) => res.json(await discover()));
  app.post('/api/register', (req, res) => {
    const name = text(req.body.name, '名字', 30);
    const role = text(req.body.role, '职位', 30);
    const token = randomBytes(32).toString('hex');
    const user = { id: randomUUID(), name, role, tokenHash: hash(token), lastSeen: Date.now() };
    store.data.users.push(user);
    store.save();
    res.status(201).json({ user: visibleUser(user), token });
  });

  app.use('/api', (req, res, next) => {
    const token = req.headers.authorization?.replace(/^Bearer /, '');
    req.user = token && store.data.users.find(user => user.tokenHash === hash(token));
    if (!req.user) return res.status(401).json({ error: '请先设置你的身份' });
    req.user.lastSeen = Date.now();
    next();
  });
  app.get('/api/me', (req, res) => res.json(visibleUser(req.user)));
  app.patch('/api/me', (req, res) => {
    const name = text(req.body.name, '名字', 30);
    const role = text(req.body.role, '职位', 30);
    Object.assign(req.user, { name, role });
    store.save();
    res.json(visibleUser(req.user));
  });
  app.get('/api/users', (req, res) => res.json(store.data.users.map(visibleUser)));
  app.get('/api/tasks', (req, res) => res.json(store.data.tasks
    .filter(task => participant(task, req.user))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(task => visibleTask(task, req.user))));
  app.post('/api/tasks', (req, res) => {
    const title = text(req.body.title, '标题', 120);
    const content = text(req.body.content, '内容', 20000, false);
    const recipient = store.data.users.find(user => user.id === req.body.recipientId && user.id !== req.user.id);
    if (!recipient) fail(400, '请选择一位同事');
    const attachments = attachmentsFor(req.body.attachmentIds || [], req.user);
    const now = new Date().toISOString();
    const task = {
      id: randomUUID(), title, content, senderId: req.user.id, recipientId: recipient.id,
      status: 'pending', createdAt: now, updatedAt: now, updatedBy: req.user.id,
      revision: 1, reads: { [req.user.id]: 1 },
      attachmentIds: attachments.map(item => item.id), replies: []
    };
    attachments.forEach(item => { item.taskId = task.id; });
    store.data.tasks.push(task);
    store.save();
    res.status(201).json(visibleTask(task, req.user));
  });
  app.get('/api/tasks/:id', (req, res) => res.json(visibleTask(getTask(req.params.id, req.user), req.user)));
  app.post('/api/tasks/:id/read', (req, res) => {
    const task = getTask(req.params.id, req.user);
    const revision = req.body?.revision ?? task.revision;
    if (!Number.isInteger(revision) || revision < 1 || revision > task.revision) fail(400, '无效的已读版本');
    task.reads[req.user.id] = Math.max(task.reads[req.user.id] || 0, revision);
    store.save();
    res.json({ ok: true });
  });
  app.patch('/api/tasks/:id', (req, res) => {
    const task = getTask(req.params.id, req.user);
    if (!statuses.includes(req.body.status)) fail(400, '无效的需求状态');
    if (task.status !== req.body.status) {
      task.status = req.body.status;
      touch(task, req.user);
      store.save();
    }
    res.json(visibleTask(task, req.user));
  });
  app.post('/api/tasks/:id/replies', (req, res) => {
    const task = getTask(req.params.id, req.user);
    const content = text(req.body.content, '回复', 20000, false);
    const attachments = attachmentsFor(req.body.attachmentIds || [], req.user);
    if (!content && !attachments.length) fail(400, '请填写回复或添加附件');
    if (req.body.status !== undefined && !statuses.includes(req.body.status)) fail(400, '无效的需求状态');
    task.replies.push({ id: randomUUID(), authorId: req.user.id, content, createdAt: new Date().toISOString(), attachmentIds: attachments.map(item => item.id) });
    attachments.forEach(item => { item.taskId = task.id; });
    if (req.body.status) task.status = req.body.status;
    touch(task, req.user);
    store.save();
    res.status(201).json(visibleTask(task, req.user));
  });

  const upload = multer({
    storage: multer.diskStorage({
      destination: path.join(dataDir, 'uploads'),
      filename: (req, file, callback) => callback(null, randomUUID())
    }),
    limits: { fileSize: 20 * 1024 * 1024, files: 10, fields: 0 }
  });
  app.get('/api/attachments', (req, res) => res.json(store.data.attachments.filter(item => item.ownerId === req.user.id && !item.taskId).map(visibleAttachment)));
  app.post('/api/attachments', upload.array('files', 10), (req, res) => {
    if (!req.files?.length) fail(400, '请选择文件');
    const attachments = req.files.map(file => ({
      id: file.filename, ownerId: req.user.id, taskId: null,
      name: Buffer.from(file.originalname, 'latin1').toString('utf8').slice(0, 255),
      size: file.size, type: file.mimetype, createdAt: new Date().toISOString()
    }));
    store.data.attachments.push(...attachments);
    store.save();
    res.status(201).json(attachments.map(visibleAttachment));
  });
  app.get('/api/attachments/:id', (req, res) => {
    const item = store.data.attachments.find(value => value.id === req.params.id);
    if (!item) fail(404, '附件不存在');
    if (item.taskId) getTask(item.taskId, req.user);
    else if (item.ownerId !== req.user.id) fail(404, '附件不存在');
    res.type('application/octet-stream');
    res.download(path.join(dataDir, 'uploads', item.id), item.name);
  });
  app.delete('/api/attachments/:id', (req, res) => {
    const index = store.data.attachments.findIndex(item => item.id === req.params.id && item.ownerId === req.user.id && !item.taskId);
    if (index === -1) fail(404, '附件不存在或已经发送');
    const [item] = store.data.attachments.splice(index, 1);
    fs.rmSync(path.join(dataDir, 'uploads', item.id), { force: true });
    store.save();
    res.json({ ok: true });
  });
  app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));
  app.use(express.static(publicDir));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const message = error instanceof multer.MulterError
      ? '每次最多 10 个文件，每个文件不超过 20 MB'
      : error.status && error.status < 500 ? error.message : '服务暂时不可用，请稍后重试';
    if (!error.status && !(error instanceof multer.MulterError)) console.error(error);
    res.status(error.status || (error instanceof multer.MulterError ? 400 : 500)).json({ error: message });
  });
  return { app, store };
}
