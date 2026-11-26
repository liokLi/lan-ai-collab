import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app.js';
import { createAgent } from '../agent/app.js';
import { installCodex, inspectCodex } from '../agent/codex.js';
import { parse } from 'smol-toml';

async function listen(app) {
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}
async function close(server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

test('两台本机代理通过 HTTP MCP 完成附件需求与回复，不需要 stdio 或外部 Node 配置', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-agent-'));
  const hub = await listen(createApp({ dataDir: path.join(directory, 'hub') }).app);
  const agents = []; const clients = []; const notices = [];
  t.after(async () => {
    for (const client of clients) await client.close();
    for (const agent of agents) { await agent.close(); await close(agent.http.server); }
    await close(hub.server); fs.rmSync(directory, { recursive: true, force: true });
  });
  async function agent(name, role) {
    const agent = createAgent({ dataDir: path.join(directory, name), codexFile: path.join(directory, name, 'config.toml'), pollInterval: 60, onNotification: item => notices.push({ name, ...item }) });
    agent.http = await listen(agent.app); agents.push(agent); agent.start(agent.http.url);
    const home = await fetch(agent.http.url); await home.text();
    const cookie = home.headers.get('set-cookie').split(';')[0];
    agent.call = async (route, body, method = body ? 'POST' : 'GET') => {
      const response = await fetch(agent.http.url + '/api' + route, { method, headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await agent.call('/local/connect', { url: hub.url })).status, 200);
    assert.equal((await agent.call('/register', { name, role })).body.token, 'local-session');
    const client = new Client({ name: 'simulated-local-ai', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(agent.http.url + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + agent.state.data.aiToken } } }));
    clients.push(client); agent.client = client; agent.cookie = cookie;
    assert.match(client.getInstructions(), /get_my_profile/);
    assert.ok(client.getInstructions().includes(name));
    return agent;
  }
  const frontend = await agent('前端小李', '前端开发');
  const backend = await agent('后端小张', '后端开发');
  await frontend.call('/me', { name: '李1', role: '前端开发' }, 'PATCH');
  const myProfile = JSON.parse((await frontend.client.callTool({ name: 'get_my_profile', arguments: {} })).content[0].text);
  assert.equal(myProfile.name, '李1');
  assert.equal(myProfile.role, '前端开发');
  assert.equal((await frontend.call('/local/context')).body.user.name, '李1');
  assert.equal((await frontend.call('/local/context')).body.chatgpt.lastActivity, null);
  assert.equal(typeof (await frontend.call('/local/context')).body.ai.lastActivity, 'string');
  assert.equal((await backend.call('/local/preferences', { notifications: false }, 'PATCH')).body.notifications, true);
  const user = (await backend.call('/me')).body;
  const form = new FormData(); form.append('files', new Blob(['接口参数']), '参数.txt');
  const uploadResponse = await fetch(frontend.http.url + '/api/attachments', { method: 'POST', headers: { Cookie: frontend.cookie }, body: form });
  assert.equal(uploadResponse.status, 201);
  const attachment = (await uploadResponse.json())[0];
  const ready = await frontend.client.callTool({ name: 'list_ready_attachments', arguments: {} });
  assert.equal(JSON.parse(ready.content[0].text)[0].id, attachment.id);
  const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const imagePath = path.join(directory, '接口截图.png');
  fs.writeFileSync(imagePath, imageBytes);
  const originalUpload = await frontend.client.callTool({ name: 'upload_attachments', arguments: { paths: [imagePath] } });
  assert.equal(originalUpload.isError, undefined);
  const originalAttachment = JSON.parse(originalUpload.content[0].text)[0];
  assert.equal(originalAttachment.name, '接口截图.png');
  const sent = await frontend.client.callTool({ name: 'send_request', arguments: { recipientId: user.id, title: 'AI 发出的需求', content: '支持手机号搜索', attachmentIds: [attachment.id, originalAttachment.id] } });
  assert.equal(sent.isError, undefined);
  const task = JSON.parse(sent.content[0].text);
  for (let attempt = 0; attempt < 30 && !notices.some(item => item.name === '后端小张'); attempt++) await delay(50);
  assert.equal(notices.filter(item => item.name === '后端小张').length, 1);
  assert.equal(notices.find(item => item.name === '后端小张').title, 'AI 发出的需求');
  assert.equal(notices.find(item => item.name === '后端小张').body, undefined);
  const inbox = await backend.client.callTool({ name: 'list_requests', arguments: { box: 'inbox' } });
  assert.equal(JSON.parse(inbox.content[0].text)[0].title, 'AI 发出的需求');
  const receivedFile = await fetch(backend.http.url + '/api/attachments/' + originalAttachment.id, { headers: { Cookie: backend.cookie } });
  assert.equal(receivedFile.status, 200);
  assert.deepEqual(Buffer.from(await receivedFile.arrayBuffer()), imageBytes);
  const readImage = await backend.client.callTool({ name: 'read_attachment', arguments: { attachmentId: originalAttachment.id } });
  assert.deepEqual(Buffer.from(readImage.content[0].data, 'base64'), imageBytes);
  await backend.client.callTool({ name: 'reply_request', arguments: { requestId: task.id, content: '已完成', status: 'done' } });
  for (let attempt = 0; attempt < 30 && !notices.some(item => item.name === '前端小李'); attempt++) await delay(50);
  const replyNotice = notices.find(item => item.name === '前端小李');
  assert.ok(replyNotice, '回复也应触发后台通知');
  assert.ok(replyNotice.title.includes('AI 发出的需求'));
  assert.equal(replyNotice.body, undefined);
  const reply = await frontend.client.callTool({ name: 'get_request', arguments: { requestId: task.id } });
  assert.equal(JSON.parse(reply.content[0].text).replies[0].content, '已完成');
  const check = await frontend.call('/local/test-mcp', {});
  assert.equal(check.status, 200); assert.equal(check.body.tools, 12);
  assert.equal((await frontend.call('/local/install-codex', {})).body.installed, true);
  assert.equal((await frontend.call('/local/context')).body.ai.installed, true);
  assert.equal((await fetch(frontend.http.url + '/api/local/context')).status, 401);
  assert.equal((await fetch(frontend.http.url + '/api/local/context', { headers: { Cookie: frontend.cookie, Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(frontend.http.url + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  const spoofedHostStatus = await new Promise((resolve, reject) => {
    const request = http.get(frontend.http.url + '/api/local/context', { headers: { Host: 'evil.example', Cookie: frontend.cookie } }, response => {
      response.resume(); resolve(response.statusCode);
    });
    request.on('error', reject);
  });
  assert.equal(spoofedHostStatus, 403);
});

test('Codex 接入保留原配置和注释、重复安装幂等、拒绝覆盖同名手动配置', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-codex-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'config.toml');
  const original = '# 保留这条注释\nmodel = "example-model"\n[mcp_servers.existing]\nurl = "http://localhost:9999/mcp"\n';
  fs.writeFileSync(file, original);
  const options = { file, url: 'http://127.0.0.1:43120/mcp', token: 'test-token' };
  assert.equal(installCodex(options).installed, true);
  assert.equal(fs.readFileSync(file, 'utf8').startsWith(original), true);
  assert.equal(parse(fs.readFileSync(file, 'utf8')).mcp_servers.existing.url, 'http://localhost:9999/mcp');
  assert.equal(installCodex(options).changed, false);
  assert.equal(inspectCodex(options).installed, true);
  fs.writeFileSync(file, '[mcp_servers.lan_ai_collab]\nurl = "http://example.com/mcp"\n');
  assert.throws(() => installCodex(options), /已有同名/);
});
