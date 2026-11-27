import { chromium } from '@playwright/test';
import { createApp } from '../server/app.js';
import { createAgent } from '../agent/app.js';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-ai-collab-ui-'));
const { app } = createApp({ dataDir: directory });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port;
const agents = [];
for (const name of ['frontend', 'backend']) {
  const agent = createAgent({ dataDir: path.join(directory, name), codexFile: path.join(directory, name + '.toml'), discover: async () => [] });
  const local = agent.app.listen(0, '127.0.0.1');
  await once(local, 'listening');
  const address = 'http://127.0.0.1:' + local.address().port;
  agent.start(address);
  agents.push({ agent, server: local, url: address });
}
let browser;
try {
  browser = process.env.BROWSER_CDP_URL
    ? await chromium.connectOverCDP(process.env.BROWSER_CDP_URL)
    : await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
  const frontendContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const backendContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const frontend = await frontendContext.newPage();
  const backend = await backendContext.newPage();
  const errors = [];
  const dialogOpen = (page, id) => page.evaluate(id => !!document.querySelector('#' + id)?.open, id);
  async function waitDialog(page, id, expected) {
    await page.waitForFunction(([id, expected]) => {
      const el = document.querySelector('#' + id);
      return !!el && !!el.open === expected;
    }, [id, expected]);
  }
  for (const page of [frontend, backend]) page.on('pageerror', error => errors.push(error.message));
  async function register(page, name, role, address) {
    await page.goto(address);
    await waitDialog(page, 'welcome-dialog', true);
    await page.keyboard.press('Escape');
    assert.equal(await dialogOpen(page, 'welcome-dialog'), true);
    assert.match(await page.locator('#welcome-content .ai-card').first().innerText(), /这个软件能帮你做什么/);
    await page.locator('#welcome-content').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await page.waitForTimeout(3200);
    assert.equal(await dialogOpen(page, 'welcome-dialog'), true);
    await page.locator('#welcome-start').click();
    await waitDialog(page, 'welcome-dialog', false);
    assert.equal(await page.evaluate(() => localStorage.getItem('collab-tutorial-version')), '3');
    await page.locator('[data-view="tutorial"]').click();
    await page.locator('#tutorial-panel').waitFor({ state: 'visible' });
    await page.locator('[data-view="ai"]').click();
    assert.equal(await page.locator('#client-chatgpt').isVisible(), true);
    assert.equal(await page.locator('[data-client]').count(), 10);
    await page.locator('#tab-chatgpt').click();
    assert.equal(await page.locator('#client-codex').isVisible(), false);
    assert.equal(await page.locator('#local-config').isVisible(), true);
    assert.equal(await page.locator('#install-codex').isVisible(), false);
    assert.equal(await page.locator('#chatgpt-form').isVisible(), false);
    await page.locator('#ai-panel .cloud-settings summary').click();
    assert.equal(await page.locator('#chatgpt-form').isVisible(), true);
    await page.locator('#tab-codex').click();
    assert.equal(await page.locator('#chatgpt-form').isVisible(), false);
    assert.ok(await page.locator('#tutorial-panel .guide-action').count() > 0);
    await page.locator('#agent-connect-form').locator('..').locator('summary').click();
    await page.getByLabel('协作站地址', { exact: true }).fill(url);
    await page.locator('#agent-connect-form button').click();
    await page.keyboard.press('Escape');
    await waitDialog(page, 'identity-dialog', false);
    await page.locator('#agent-profile').click();
    await page.getByLabel('名字', { exact: true }).fill(name);
    await page.locator('#identity-form select[name="role"]').selectOption(role);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await waitDialog(page, 'identity-dialog', false);
    assert.equal(await page.locator('#notifications, #agent-notifications').count(), 0);
    assert.match(await page.locator('#ai-bound-identity').innerText(), new RegExp(name));
    await page.evaluate(() => { window.collabDesktop = { copyText: async text => { window.copiedSetup = text; } }; });
    await page.locator('#tab-zed').click();
    await page.locator('#copy-setup').click();
    assert.match(await page.evaluate(() => window.copiedSetup), /Zed 接入文档/);
    assert.match(await page.evaluate(() => window.copiedSetup), /context_servers/);
    await page.locator('#tab-codex').click();
    await page.evaluate(() => { delete window.collabDesktop; });
    await page.locator('#test-local-mcp').click();
    await page.locator('#codex-result').filter({ hasText: '12' }).waitFor();
    await page.locator('[data-view="inbox"]').click();
  }
  await register(frontend, '前端小李', '前端开发', agents[0].url);
  await register(backend, '后端小张', '后端开发', agents[1].url);
  await frontend.locator('#members').getByText('后端小张', { exact: true }).waitFor();
  await frontend.locator('#compose').click();
  await frontend.locator('#compose-form select[name="recipientId"]').selectOption({ label: '后端小张 · 后端开发' });
  await frontend.getByLabel('标题', { exact: true }).fill('会员列表支持手机号筛选');
  await frontend.getByLabel('需求内容').fill('接口：GET /member/list\n新增参数：phone，选填，支持模糊搜索。\n返回结果增加 levelName，方便前端展示会员等级。');
  await frontend.locator('#compose-files').setInputFiles([
    { name: '接口参数.json', mimeType: 'application/json', buffer: Buffer.from('{"phone":"138","page":1}') },
    { name: '页面截图.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') }
  ]);
  await frontend.locator('#compose-attachments .staged-file').nth(1).waitFor();
  await frontend.getByRole('button', { name: '发送需求', exact: true }).click();
  await waitDialog(frontend, 'compose-dialog', false);
  await backend.locator('.task-card', { hasText: '会员列表支持手机号筛选' }).click();
  await backend.locator('#task-status').selectOption('working');
  await backend.getByLabel('回复内容').fill('可以，phone 按模糊搜索处理，会员等级字段使用 levelName。');
  await backend.getByRole('button', { name: '发送回复 ↗' }).click();
  await backend.locator('.reply .message-text').waitFor();
  await frontend.locator('.reply .message-text').waitFor();
  await frontend.getByLabel('回复内容').fill('我这边会按这个字段联调。');
  await frontend.waitForTimeout(5600);
  assert.equal(await frontend.getByLabel('回复内容').inputValue(), '我这边会按这个字段联调。');
  await frontend.getByRole('button', { name: '发送回复 ↗' }).click();
  await frontend.locator('.reply').nth(1).waitFor();
  await frontend.locator('[data-preview]').evaluate(image => image.decode());
  await frontend.locator('[data-file][data-image="true"]').click();
  await waitDialog(frontend, 'image-dialog', true);
  await frontend.keyboard.press('Escape');
  const downloadEvent = frontend.waitForEvent('download');
  await frontend.locator('[data-file][data-image="false"]').click();
  const download = await downloadEvent;
  assert.equal(download.suggestedFilename(), '接口参数.json');
  if (process.env.SCREENSHOT_PATH) {
    fs.mkdirSync(path.dirname(process.env.SCREENSHOT_PATH), { recursive: true });
    await frontend.screenshot({ path: process.env.SCREENSHOT_PATH, fullPage: true });
  }
  await frontend.setViewportSize({ width: 390, height: 844 });
  assert.equal(await frontend.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await backend.locator('#task-status').selectOption('done');
  await frontend.locator('#detail .badge.done').waitFor();
  assert.deepEqual(errors, []);
  console.log('UI 通过：双身份注册、需求收发、图片附件、状态同步、回复、草稿保持、下载和手机布局。');
} finally {
  if (browser) await browser.close();
  for (const item of agents) {
    await item.agent.close();
    item.server.closeAllConnections();
    await new Promise(resolve => item.server.close(resolve));
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(directory, { recursive: true, force: true });
}
