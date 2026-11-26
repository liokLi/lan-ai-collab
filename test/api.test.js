import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server/app.js';

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-ai-collab-test-'));
  const { app, store } = createApp({ dataDir: directory });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function call(route, { token, body, method = 'GET', ...options } = {}) {
    const headers = { ...options.headers };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
    const response = await fetch(base + '/api' + route, { ...options, method, headers, body });
    const value = response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text();
    return { status: response.status, value, headers: response.headers };
  }
  async function register(name, role) {
    const response = await call('/register', { method: 'POST', body: { name, role } });
    assert.equal(response.status, 201);
    return response.value;
  }
  const alice = await register('小李', '前端');
  const bob = await register('小张', '后端');
  return { call, alice, bob, store, directory, register };
}

test('双向需求、回复、未读、状态与重启后数据保持完整', async t => {
  const { call, alice, bob, directory } = await fixture(t);
  const created = await call('/tasks', { method: 'POST', token: alice.token, body: { title: '手机号搜索', content: '新增 phone 参数', recipientId: bob.user.id } });
  assert.equal(created.status, 201);
  const id = created.value.id;
  assert.equal(created.value.unread, false);
  let inbox = await call('/tasks', { token: bob.token });
  assert.equal(inbox.value[0].unread, true);
  await call('/tasks/' + id + '/read', { method: 'POST', token: bob.token });
  inbox = await call('/tasks', { token: bob.token });
  assert.equal(inbox.value[0].unread, false);
  const reply = await call('/tasks/' + id + '/replies', { method: 'POST', token: bob.token, body: { content: '测试环境已部署', status: 'done' } });
  assert.equal(reply.status, 201);
  assert.equal(reply.value.status, 'done');
  assert.equal(reply.value.replies[0].content, '测试环境已部署');
  const sent = await call('/tasks', { token: alice.token });
  assert.equal(sent.value[0].unread, true);
  await call('/tasks/' + id + '/read', { method: 'POST', token: alice.token, body: { revision: 1 } });
  assert.equal((await call('/tasks/' + id, { token: alice.token })).value.unread, true);
  const reverse = await call('/tasks', { method: 'POST', token: bob.token, body: { title: '请确认空状态设计', content: '', recipientId: alice.user.id } });
  assert.equal(reverse.status, 201);
  await call('/me', { method: 'PATCH', token: alice.token, body: { name: '小李改名', role: '前端工程师' } });
  const { store: restored } = createApp({ dataDir: directory });
  assert.equal(restored.data.tasks.length, 2);
  assert.equal(restored.data.tasks[0].status, 'done');
  assert.equal(restored.data.users.find(user => user.id === alice.user.id).name, '小李改名');
  assert.equal(JSON.stringify(restored.data).includes(alice.token), false);
});

test('附件保留中文名、内容与访问边界，不能被其他用户或需求盗用', async t => {
  const { call, alice, bob, register } = await fixture(t);
  const outsider = await register('路人', '设计');
  const form = new FormData();
  form.append('files', new Blob(['接口示例'], { type: 'text/plain' }), '参数示例.txt');
  const uploaded = await call('/attachments', { token: alice.token, method: 'POST', body: form });
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.value[0].name, '参数示例.txt');
  const fileId = uploaded.value[0].id;
  assert.equal((await call('/attachments/' + fileId, { token: bob.token })).status, 404);
  const body = { title: '附件需求', content: '', recipientId: bob.user.id, attachmentIds: [fileId] };
  const task = await call('/tasks', { method: 'POST', token: alice.token, body });
  assert.equal(task.status, 201);
  const download = await call('/attachments/' + fileId, { token: bob.token });
  assert.equal(download.value, '接口示例');
  assert.match(download.headers.get('content-disposition'), /attachment/);
  assert.equal((await call('/attachments/' + fileId, { token: outsider.token })).status, 404);
  assert.equal((await call('/tasks/' + task.value.id, { token: outsider.token })).status, 404);
  assert.equal((await call('/tasks', { method: 'POST', token: alice.token, body })).status, 400);
  assert.equal((await call('/attachments/' + fileId, { method: 'DELETE', token: alice.token })).status, 404);
});

test('拒绝无身份请求、跨站请求、非法状态、空回复及超限文件', async t => {
  const { call, alice, bob, store } = await fixture(t);
  assert.equal((await call('/tasks')).status, 401);
  assert.equal((await call('/register', { method: 'POST', body: { name: '跨站', role: '测试' }, headers: { Origin: 'https://evil.example' } })).status, 403);
  const task = await call('/tasks', { method: 'POST', token: alice.token, body: { title: '测试', content: '', recipientId: bob.user.id } });
  assert.equal((await call('/tasks/' + task.value.id, { method: 'PATCH', token: bob.token, body: { status: 'invalid' } })).status, 400);
  assert.equal((await call('/tasks/' + task.value.id + '/replies', { method: 'POST', token: bob.token, body: { content: '' } })).status, 400);
  const form = new FormData();
  form.append('files', new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]), 'too-big.bin');
  assert.equal((await call('/attachments', { method: 'POST', token: alice.token, body: form })).status, 400);
  assert.equal(store.data.attachments.length, 0);
});
