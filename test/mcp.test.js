import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app.js';
import { createMcpServer } from '../mcp/server.js';

test('MCP 握手、工具发现、发需求、上传附件与后端回复的完整流程', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-ai-collab-mcp-'));
  const { app } = createApp({ dataDir: directory });
  const httpServer = app.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  const url = 'http://127.0.0.1:' + httpServer.address().port;
  const register = async (name, role) => (await fetch(url + '/api/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, role })
  })).json();
  const alice = await register('前端小李', '前端');
  const bob = await register('后端小张', '后端');
  const servers = [];
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    await Promise.all(servers.map(server => server.close()));
    httpServer.closeAllConnections();
    await new Promise(resolve => httpServer.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function connect(token) {
    const server = createMcpServer({ url, token });
    const client = new Client({ name: 'integration-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    servers.push(server); clients.push(client);
    return client;
  }
  const frontend = await connect(alice.token);
  const backend = await connect(bob.token);
  const tools = await frontend.listTools();
  assert.equal(tools.tools.length, 12);
  const colleagues = await frontend.callTool({ name: 'list_colleagues', arguments: {} });
  assert.equal(JSON.parse(colleagues.content[0].text).length, 2);
  const filename = path.join(directory, '接口参数.txt');
  fs.writeFileSync(filename, 'phone=138');
  const upload = await frontend.callTool({ name: 'upload_attachments', arguments: { paths: [filename] } });
  assert.equal(upload.isError, undefined);
  const attachment = JSON.parse(upload.content[0].text)[0];
  const sent = await frontend.callTool({ name: 'send_request', arguments: { recipientId: bob.user.id, title: '增加筛选参数', content: '请支持手机号筛选', attachmentIds: [attachment.id] } });
  const task = JSON.parse(sent.content[0].text);
  assert.equal(task.title, '增加筛选参数');
  const inbox = await backend.callTool({ name: 'list_requests', arguments: { box: 'inbox', unreadOnly: true } });
  assert.equal(JSON.parse(inbox.content[0].text).length, 1);
  const read = await backend.callTool({ name: 'read_attachment', arguments: { attachmentId: attachment.id } });
  assert.equal(JSON.parse(read.content[0].text).content, 'phone=138');
  await backend.callTool({ name: 'reply_request', arguments: { requestId: task.id, content: '已部署测试环境', status: 'done' } });
  const done = await frontend.callTool({ name: 'get_request', arguments: { requestId: task.id } });
  assert.equal(JSON.parse(done.content[0].text).status, 'done');
  assert.equal(JSON.parse(done.content[0].text).replies[0].content, '已部署测试环境');
});
