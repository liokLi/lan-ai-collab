import express from 'express';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer } from '../mcp/server.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const equal = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fail = message => { throw new Error(message); };

export function createGateway({ state, downloadDir, allowedUploadDir, onActivity = () => {} }) {
  const app = express();
  let issuer;
  let approval;
  const pending = new Map();
  const attempts = new Map();
  const oauth = state.data.oauth;
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    if (!issuer) return res.status(503).json({ error: '连接地址尚未就绪' });
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: false, limit: '32kb' }));
  function limit(req, res, next) {
    const key = String(req.headers['cf-connecting-ip'] || req.ip).slice(0, 100) + ':' + req.path;
    const now = Date.now();
    for (const [id, value] of attempts) if (value.until < now) attempts.delete(id);
    const entry = attempts.get(key) || { count: 0, until: now + 600000 };
    entry.count += 1; attempts.set(key, entry);
    if (entry.count > 30) return res.status(429).json({ error: 'too_many_requests' });
    next();
  }
  const metadata = () => ({
    issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
    registration_endpoint: issuer + '/register', revocation_endpoint: issuer + '/revoke',
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: ['collab'], authorization_response_iss_parameter_supported: true
  });
  app.get('/.well-known/oauth-authorization-server', (req, res) => res.json(metadata()));
  app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => res.json({ resource: issuer + '/mcp', authorization_servers: [issuer], scopes_supported: ['collab'], bearer_methods_supported: ['header'] }));
  const allowedRedirect = value => {
    try {
      const url = new URL(value);
      return !url.username && !url.password && !url.hash &&
        ((url.protocol === 'https:' && ['chatgpt.com', 'chat.openai.com'].includes(url.hostname)) ||
         (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)));
    } catch { return false; }
  };
  app.post('/register', limit, (req, res) => {
    const redirects = req.body.redirect_uris;
    if (!Array.isArray(redirects) || !redirects.length || redirects.length > 5 || !redirects.every(allowedRedirect)) return res.status(400).json({ error: 'invalid_redirect_uri' });
    const method = req.body.token_endpoint_auth_method || 'none';
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) return res.status(400).json({ error: 'invalid_client_metadata' });
    const clientId = secret(); const clientSecret = secret();
    oauth.clients = oauth.clients.slice(-99);
    oauth.clients.push({ id: clientId, redirectUris: redirects, method, secretHash: hash(clientSecret), name: String(req.body.client_name || 'ChatGPT').slice(0, 80) });
    state.save();
    res.status(201).json({ client_id: clientId, ...(method !== 'none' ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}), redirect_uris: redirects, token_endpoint_auth_method: method, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  });
  function authorization(query) {
    const client = oauth.clients.find(item => item.id === query.client_id);
    if (!client || !client.redirectUris.includes(query.redirect_uri)) fail('无效的客户端或回调地址');
    if (query.response_type !== 'code' || query.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(query.code_challenge || '')) fail('需要使用 PKCE S256 授权');
    if (query.resource && query.resource !== issuer + '/mcp') fail('无效的工具资源');
    if (query.scope && query.scope !== 'collab') fail('无效的授权范围');
    return client;
  }
  app.get('/oauth.css', (req, res) => res.type('text/css').send('body{font:15px/1.8 system-ui;background:#f5f5fb;color:#30364c;margin:0;padding:50px 20px}main{max-width:480px;margin:auto;background:white;padding:32px;border-radius:16px;border:1px solid #e9e7f5}h1{font-size:23px}p{overflow-wrap:anywhere}input,button{font:inherit;padding:12px;border:1px solid #ddd;border-radius:8px;box-sizing:border-box;width:100%;margin-top:12px}button{background:#6858dd;color:white;border:0;cursor:pointer}small{color:#8991a2}'));
  app.get('/authorize', limit, (req, res) => {
    try {
      const client = authorization(req.query);
      if (!state.profile) fail('请先在电脑上的协作站客户端设置身份');
      const now = Date.now();
      for (const [id, item] of pending) if (item.expiresAt < now) pending.delete(id);
      if (pending.size >= 100) fail('授权请求过多，请稍后再试');
      const requestId = secret(); const csrf = secret();
      pending.set(requestId, { query: { ...req.query }, csrf, expiresAt: now + 600000 });
      res.setHeader('Set-Cookie', 'collab-oauth-consent=' + csrf + '; HttpOnly; Secure; SameSite=Lax; Path=/authorize; Max-Age=600');
      res.type('html').send('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>授权连接协作站</title><link rel="stylesheet" href="/oauth.css"></head><body><main><h1>连接你的局域网 AI 协作站</h1><p>客户端：' + escapeHtml(client.name) + '<br>回调站点：' + escapeHtml(new URL(req.query.redirect_uri).hostname) + '<br>身份：' + escapeHtml(state.profile.user.name + ' · ' + state.profile.user.role) + '</p><p>允许查询同事、收发你的需求、回复进度，以及读取你有权访问的附件。ChatGPT 可读取的数据会进入你使用的 AI 服务。</p><form method="post" action="/authorize"><input type="hidden" name="request_id" value="' + requestId + '"><label>输入电脑客户端中显示的本次授权码<input name="approval_code" autocomplete="off" inputmode="numeric" maxlength="8" required></label><button type="submit">授权连接</button></form><p><small>授权码只在你电脑的客户端中显示。若不是你发起的连接，请关闭此页面。</small></p></main></body></html>');
    } catch (error) { res.status(400).type('text').send(error.message); }
  });
  app.post('/authorize', limit, (req, res) => {
    try {
      const request = pending.get(req.body.request_id);
      const cookie = (req.headers.cookie || '').split(';').map(item => item.trim()).find(item => item.startsWith('collab-oauth-consent='))?.slice('collab-oauth-consent='.length);
      if (!request || request.expiresAt < Date.now() || !equal(cookie, request.csrf)) fail('授权页面已过期，请从 ChatGPT 重新连接');
      authorization(request.query);
      if (!approval || approval.expiresAt < Date.now() || !equal(String(req.body.approval_code), approval.code)) fail('授权码错误或已过期，请查看电脑客户端');
      if (!state.profile) fail('本机身份尚未就绪');
      const code = secret();
      oauth.codes = oauth.codes.filter(item => item.expiresAt > Date.now());
      oauth.codes.push({ hash: hash(code), clientId: request.query.client_id, redirectUri: request.query.redirect_uri,
        challenge: request.query.code_challenge, hubId: state.data.hub.instanceId, userId: state.profile.user.id, expiresAt: Date.now() + 300000 });
      state.save(); pending.delete(req.body.request_id); approval = null;
      const redirect = new URL(request.query.redirect_uri);
      redirect.searchParams.set('code', code); redirect.searchParams.set('iss', issuer);
      if (request.query.state) redirect.searchParams.set('state', request.query.state);
      res.redirect(303, redirect.href);
    } catch (error) { res.status(400).type('text').send(error.message); }
  });
  function authenticateClient(req) {
    let clientId = req.body.client_id; let clientSecret = req.body.client_secret;
    if (req.headers.authorization?.startsWith('Basic ')) {
      const credentials = Buffer.from(req.headers.authorization.slice(6), 'base64').toString('utf8');
      const separator = credentials.indexOf(':');
      clientId = decodeURIComponent(credentials.slice(0, separator)); clientSecret = decodeURIComponent(credentials.slice(separator + 1));
    }
    const client = oauth.clients.find(item => item.id === clientId);
    if (!client || (client.method !== 'none' && (!clientSecret || !equal(hash(clientSecret), client.secretHash)))) fail('invalid_client');
    return client;
  }
  function issueToken(grant, clientId) {
    const access = secret(); const refresh = secret();
    oauth.tokens = oauth.tokens.filter(item => item.refreshExpiresAt > Date.now());
    oauth.tokens.push({ accessHash: hash(access), refreshHash: hash(refresh), clientId, hubId: grant.hubId, userId: grant.userId,
      expiresAt: Date.now() + 3600000, refreshExpiresAt: Date.now() + 30 * 86400000 });
    state.save();
    return { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh, scope: 'collab' };
  }
  app.post('/token', limit, (req, res) => {
    try {
      const client = authenticateClient(req);
      if (req.body.resource && req.body.resource !== issuer + '/mcp') fail('invalid_target');
      if (req.body.grant_type === 'authorization_code') {
        const code = oauth.codes.find(item => item.hash === hash(String(req.body.code)) && item.clientId === client.id && item.expiresAt > Date.now());
        if (!code || code.redirectUri !== req.body.redirect_uri || !/^[A-Za-z0-9._~-]{43,128}$/.test(req.body.code_verifier || '') || createHash('sha256').update(req.body.code_verifier).digest('base64url') !== code.challenge) fail('invalid_grant');
        if (state.data.hub?.instanceId !== code.hubId || state.profile?.user.id !== code.userId) fail('invalid_grant');
        oauth.codes = oauth.codes.filter(item => item !== code);
        return res.json(issueToken(code, client.id));
      }
      if (req.body.grant_type === 'refresh_token') {
        const grant = oauth.tokens.find(item => item.refreshHash === hash(String(req.body.refresh_token)) && item.clientId === client.id && item.refreshExpiresAt > Date.now());
        if (!grant || state.data.hub?.instanceId !== grant.hubId || state.profile?.user.id !== grant.userId) fail('invalid_grant');
        oauth.tokens = oauth.tokens.filter(item => item !== grant);
        return res.json(issueToken(grant, client.id));
      }
      fail('unsupported_grant_type');
    } catch (error) { res.status(400).json({ error: error.message }); }
  });
  app.post('/revoke', limit, (req, res) => {
    try {
      const client = authenticateClient(req); const tokenHash = hash(String(req.body.token));
      oauth.tokens = oauth.tokens.filter(item => item.clientId !== client.id || (item.accessHash !== tokenHash && item.refreshHash !== tokenHash));
      state.save(); res.json({});
    } catch { res.status(400).json({ error: 'invalid_client' }); }
  });
  app.use('/mcp', (req, res, next) => {
    const token = req.headers.authorization?.replace(/^Bearer /, '');
    const grant = token && oauth.tokens.find(item => equal(item.accessHash, hash(token)) && item.expiresAt > Date.now());
    if (!grant || state.data.hub?.instanceId !== grant.hubId || state.profile?.user.id !== grant.userId) {
      res.setHeader('WWW-Authenticate', 'Bearer resource_metadata="' + issuer + '/.well-known/oauth-protected-resource", scope="collab"');
      return res.status(401).json({ error: 'invalid_token' });
    }
    req.grant = grant; next();
  });
  app.post('/mcp', async (req, res) => {
    const grant = req.grant;
    onActivity();
    const server = createMcpServer({
      getConnection: () => {
        if (state.data.hub?.instanceId !== grant.hubId || state.profile?.user.id !== grant.userId) throw new Error('协作身份已改变，请重新授权');
        return state.connection();
      }, downloadDir, allowedUploadDir, profile: state.profile?.user
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
    catch (error) { if (!res.headersSent) res.status(500).json({ error: error.message }); }
  });
  app.all('/mcp', (req, res) => res.status(405).end());
  app.use((req, res) => res.status(404).json({ error: 'not_found' }));
  app.use((error, req, res, next) => { if (res.headersSent) return next(error); res.status(400).json({ error: 'invalid_request' }); });
  return {
    app,
    setIssuer(value) {
      const url = new URL(value);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) throw new Error('ChatGPT 需要 HTTPS 连接地址');
      issuer = url.origin;
    },
    approval() { approval = { code: String(randomBytes(4).readUInt32BE() % 100000000).padStart(8, '0'), expiresAt: Date.now() + 600000 }; return { ...approval }; },
    revokeAll() { oauth.tokens = []; oauth.codes = []; pending.clear(); approval = null; state.save(); }
  };
}
