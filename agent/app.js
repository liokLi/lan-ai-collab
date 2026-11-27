import express from 'express';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer } from '../mcp/server.js';
import { discover } from '../server/discovery.js';
import { startServer } from '../server/index.js';
import { AgentState } from './state.js';
import { codexBlock, inspectCodex, installCodex } from './codex.js';
import { createGateway } from './oauth.js';
import { Tunnel } from './tunnel.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const equal = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function createAgent({ dataDir, codexFile, downloadDir = path.join(os.homedir(), 'Downloads', 'LAN AI Collab'), onNotification = () => {}, onPreferences = () => {}, pollInterval = 5000 }) {
  const state = new AgentState(dataDir);
  const app = express();
  const browserSession = randomBytes(32).toString('hex');
  let origin;
  let timer;
  let closed = false;
  let hostedServer;
  let online = false;
  let lastAiActivity = null;
  let lastChatgptActivity = null;
  let recovering = false;
  let setupPending = false;
  let chatgptPending = false;
  let gatewayServer;
  let chatgptStatus = 'off';
  let chatgptError = null;
  const tunnel = new Tunnel(path.join(dataDir, 'runtime'));
  const gateway = createGateway({ state, downloadDir, allowedUploadDir: path.join(dataDir, 'outbox'), onActivity: () => { lastChatgptActivity = new Date().toISOString(); } });
  const mcpUrl = () => origin + '/mcp';

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const allowed = ['127.0.0.1', 'localhost'].map(host => host + ':' + req.socket.localPort);
    if (!allowed.includes(req.headers.host)) return res.status(403).json({ error: '只允许本机连接' });
    if (req.headers.origin && !allowed.map(host => 'http://' + host).includes(req.headers.origin)) return res.status(403).json({ error: '不允许跨站请求' });
    if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: '不允许跨站请求' });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    if (req.path === '/') res.setHeader('Set-Cookie', 'collab-local-session=' + browserSession + '; HttpOnly; SameSite=Strict; Path=/');
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  app.get('/runtime.js', (req, res) => res.type('application/javascript').send('window.COLLAB_LOCAL = true;'));
  app.use('/mcp', (req, res, next) => {
    if (!equal(req.headers.authorization?.replace(/^Bearer /, ''), state.data.aiToken)) return res.status(401).json({ error: 'AI 工具密钥无效' });
    next();
  });
  app.post('/mcp', async (req, res) => {
    if (req.headers['x-collab-diagnostic'] !== '1') lastAiActivity = new Date().toISOString();
    const server = createMcpServer({ getConnection: () => state.connection(), downloadDir, profile: state.profile?.user });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
    catch (error) { if (!res.headersSent) res.status(500).json({ error: error.message }); }
  });
  app.all('/mcp', (req, res) => res.status(405).end());

  app.use('/api', (req, res, next) => {
    const cookie = (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith('collab-local-session='))?.slice('collab-local-session='.length);
    if (!equal(cookie, browserSession)) return res.status(401).json({ error: '请从本机协作站客户端打开' });
    next();
  });
  async function verifyHub(address) {
    let target;
    try { target = new URL(address); } catch { fail(400, '请输入完整的协作站地址'); }
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) fail(400, '协作站地址无效');
    const response = await fetch(new URL('/api/info', target), { signal: AbortSignal.timeout(4000), redirect: 'error' });
    if (!response.ok) fail(400, '无法连接这个协作站');
    const info = await response.json();
    if (info.name !== '局域网 AI 协作站' || typeof info.instanceId !== 'string') fail(400, '这个地址不是协作站服务');
    return { url: target.origin, instanceId: info.instanceId, name: info.name };
  }
  async function connectHub(address) {
    const hub = await verifyHub(address);
    state.data.hub = hub;
    state.save();
    online = true;
    return context();
  }
  function context() {
    return {
      localAgent: true, hub: state.data.hub, user: state.profile?.user || null, online,
      preferences: state.data.preferences,
      ai: { ...inspectCodex({ file: codexFile, url: mcpUrl(), token: state.data.aiToken }), lastActivity: lastAiActivity },
      chatgpt: { lastActivity: lastChatgptActivity, status: chatgptStatus, url: state.data.chatgpt.url, mode: state.data.chatgpt.mode, error: chatgptError, hasTunnelToken: Boolean(state.data.chatgpt.tunnelToken) },
      hosting: Boolean(hostedServer)
    };
  }
  app.get('/api/local/context', (req, res) => res.json(context()));
  app.get('/api/local/discover', async (req, res) => res.json(await discover()));
  app.post('/api/local/connect', async (req, res) => {
    if (setupPending) return res.status(409).json({ error: '正在连接，请稍候' });
    setupPending = true;
    try { res.json(await connectHub(req.body.url)); } finally { setupPending = false; }
  });
  app.post('/api/local/host', async (req, res) => {
    if (setupPending) return res.status(409).json({ error: '正在连接，请稍候' });
    setupPending = true;
    try {
      try { return res.json(await connectHub('http://127.0.0.1:4310')); } catch {}
      hostedServer = startServer({ port: 4310, dataDir: path.join(dataDir, 'hub') });
      await new Promise((resolve, reject) => { hostedServer.once('listening', resolve); hostedServer.once('error', reject); });
      const connected = await connectHub('http://127.0.0.1:4310');
      state.data.hostedInstanceId = state.data.hub.instanceId;
      state.save();
      res.json(connected);
    } finally { setupPending = false; }
  });
  app.post('/api/local/install-codex', (req, res) => {
    if (!state.profile) fail(400, '请先连接团队并设置身份');
    res.json(installCodex({ file: codexFile, url: mcpUrl(), token: state.data.aiToken }));
  });
  app.get('/api/local/mcp-config', (req, res) => res.json({
    url: mcpUrl(), httpHeaders: { Authorization: 'Bearer ' + state.data.aiToken },
    codex: codexBlock(mcpUrl(), state.data.aiToken)
  }));
  app.post('/api/local/test-mcp', async (req, res) => {
    if (!state.profile) fail(400, '请先连接团队并设置身份');
    const client = new Client({ name: 'collab-diagnostic', version: '0.2.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl()), { requestInit: { headers: { Authorization: 'Bearer ' + state.data.aiToken, 'X-Collab-Diagnostic': '1' } } }));
      const tools = await client.listTools();
      const profile = await client.callTool({ name: 'get_my_profile', arguments: {} });
      if (profile.isError) fail(400, profile.content[0].text);
      res.json({ ok: true, tools: tools.tools.length, user: JSON.parse(profile.content[0].text) });
    } finally { await client.close(); }
  });
  async function startChatgpt({ mode, url, tunnelToken }) {
    if (!state.profile) fail(400, '请先连接团队并设置身份');
    if (!['quick', 'fixed'].includes(mode)) fail(400, '请选择连接方式');
    if (mode === 'fixed') {
      try { const parsed = new URL(url); if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error(); url = parsed.origin; }
      catch { fail(400, '固定连接需要完整的 HTTPS 地址'); }
    }
    chatgptStatus = 'connecting'; chatgptError = null; lastChatgptActivity = null;
    try {
      if (!gatewayServer?.listening) {
        gatewayServer = gateway.app.listen(43121, '127.0.0.1');
        await new Promise((resolve, reject) => { gatewayServer.once('listening', resolve); gatewayServer.once('error', reject); });
      }
      if (mode === 'quick') url = await tunnel.start({ target: 'http://127.0.0.1:43121' });
      else if (tunnelToken) await tunnel.start({ target: 'http://127.0.0.1:43121', token: tunnelToken, fixedUrl: url });
      else tunnel.stop();
      gateway.setIssuer(url);
      const response = await fetch(url + '/.well-known/oauth-authorization-server', { signal: AbortSignal.timeout(12000), redirect: 'error' });
      const metadata = await response.json();
      if (!response.ok || metadata.issuer !== url) throw new Error('HTTPS 地址没有正确转发到本机 43121 端口，请检查隧道设置。');
      state.data.chatgpt = { mode, url, tunnelToken: mode === 'fixed' ? tunnelToken || null : null };
      state.save(); chatgptStatus = 'ready';
      return { url: url + '/mcp', approval: gateway.approval(), temporary: mode === 'quick' };
    } catch (error) {
      chatgptStatus = 'error'; chatgptError = error.message;
      tunnel.stop(); throw error;
    }
  }
  app.post('/api/local/chatgpt/start', async (req, res) => {
    if (chatgptPending) return res.status(409).json({ error: '正在建立连接，请稍候' });
    chatgptPending = true;
    try {
      const saved = state.data.chatgpt;
      res.json(await startChatgpt({ mode: req.body.mode, url: req.body.url, tunnelToken: req.body.tunnelToken || (req.body.url === saved.url ? saved.tunnelToken : null) }));
    } finally { chatgptPending = false; }
  });
  app.post('/api/local/chatgpt/approval', (req, res) => {
    if (chatgptStatus !== 'ready') fail(400, '请先建立 ChatGPT 连接');
    res.json(gateway.approval());
  });
  app.post('/api/local/chatgpt/stop', (req, res) => {
    if (chatgptPending) return res.status(409).json({ error: '正在建立连接，请稍候' });
    tunnel.stop(); gateway.revokeAll(); chatgptStatus = 'off';
    state.data.chatgpt.mode = null; state.save();
    res.json({ ok: true });
  });
  app.patch('/api/local/preferences', async (req, res) => {
    const current = state.data.preferences;
    const next = { ...current };
    next.notifications = true;
    for (const key of ['startOnLogin']) if (typeof req.body[key] === 'boolean') next[key] = req.body[key];
    await onPreferences(next);
    state.data.preferences = next;
    state.save();
    res.json(next);
  });

  app.use('/api/local', (req, res) => res.status(404).json({ error: '本机接口不存在' }));
  app.use('/api', async (req, res) => {
    if (!state.data.hub) fail(409, '请先连接或创建团队');
    const connection = state.connection();
    const headers = {};
    if (connection.token) headers.Authorization = 'Bearer ' + connection.token;
    if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
    const options = { method: req.method, headers, signal: AbortSignal.timeout(30000), redirect: 'error' };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.is('application/json')) options.body = JSON.stringify(req.body);
      else { options.body = req; options.duplex = 'half'; }
    }
    const response = await fetch(new URL(req.originalUrl, connection.url), options);
    online = true;
    if (req.path === '/register' && req.method === 'POST' && response.ok) {
      const profile = await response.json();
      state.data.profiles[state.data.hub.instanceId] = profile;
      state.save();
      return res.status(201).json({ user: profile.user, token: 'local-session' });
    }
    if (req.path === '/me' && response.ok) {
      const user = await response.json();
      state.profile.user = user;
      state.save();
      return res.json(user);
    }
    res.status(response.status);
    for (const header of ['content-type', 'content-disposition', 'content-length']) if (response.headers.has(header)) res.setHeader(header, response.headers.get(header));
    if (response.body) Readable.fromWeb(response.body).on('error', error => res.destroy(error)).pipe(res);
    else res.end();
  });
  app.use(express.static(publicDir));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const networkError = error instanceof TypeError || error.name === 'TimeoutError';
    if (networkError) online = false;
    res.status(error.status || 502).json({ error: networkError ? '暂时无法连接协作站，正在自动重试' : error.message });
  });

  async function bootstrap() {
    if (state.data.hostedInstanceId && state.data.hub?.instanceId === state.data.hostedInstanceId) {
      try { await verifyHub('http://127.0.0.1:4310'); }
      catch {
        hostedServer = startServer({ port: 4310, dataDir: path.join(dataDir, 'hub') });
        await new Promise((resolve, reject) => { hostedServer.once('listening', resolve); hostedServer.once('error', reject); });
      }
    }
    if (state.data.chatgpt.mode === 'fixed' && state.profile) {
      chatgptPending = true;
      startChatgpt(state.data.chatgpt).catch(() => {}).finally(() => { chatgptPending = false; });
    }
    if (state.data.hub) {
      try {
        const verified = await verifyHub(state.data.hub.url);
        if (verified.instanceId === state.data.hub.instanceId) { online = true; return; }
      } catch {}
      await recover();
      return;
    }
    const services = await discover();
    if (services.length === 1) await connectHub(services[0].url).catch(() => {});
  }
  async function recover() {
    if (recovering || !state.data.hub) return;
    recovering = true;
    try {
      const found = (await discover()).find(service => service.id === state.data.hub.instanceId);
      if (found) {
        const hub = await verifyHub(found.url);
        if (hub.instanceId === state.data.hub.instanceId) { state.data.hub = hub; state.save(); online = true; }
      }
    } finally { recovering = false; }
  }
  async function poll() {
    if (closed) return;
    try {
      if (state.profile) {
        const connection = state.connection();
        const response = await fetch(new URL('/api/tasks', connection.url), { headers: { Authorization: 'Bearer ' + connection.token }, signal: AbortSignal.timeout(4000) });
        if (!response.ok) throw new Error('连接中断');
        online = true;
        const tasks = await response.json();
        let changed = false;
        for (const task of tasks) {
          const key = state.data.hub.instanceId + ':' + task.id;
          if (task.revision <= (state.data.revisions[key] || 0)) continue;
          const meta = state.data.taskMeta[key] || { status: null, replies: 0 };
          let kind = 'new';
          if (meta.status !== null && meta.status !== task.status) kind = 'status';
          else if (task.replies.length > meta.replies) kind = 'reply';
          state.data.revisions[key] = task.revision;
          state.data.taskMeta[key] = { status: task.status, replies: task.replies.length };
          changed = true;
          if (task.unread) {
            const actor = task.recipientId === state.profile?.id ? '发给你的需求' : '你发起的需求';
            onNotification({ id: task.id, title: task.title, kind, actor });
          }
        }
        if (changed) state.save();
      }
    } catch { online = false; await recover().catch(() => {}); }
    finally { if (!closed) { timer = setTimeout(poll, pollInterval); timer.unref(); } }
  }
  return {
    app, state, context, bootstrap, connectHub,
    start(address) { origin = address; poll(); },
    async close() {
      closed = true;
      clearTimeout(timer);
      if (hostedServer?.listening) await new Promise(resolve => hostedServer.close(resolve));
      tunnel.stop();
      if (gatewayServer?.listening) { gatewayServer.closeAllConnections(); await new Promise(resolve => gatewayServer.close(resolve)); }
    }
  };
}
