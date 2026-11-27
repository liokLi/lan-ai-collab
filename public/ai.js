const ai$ = selector => document.querySelector(selector);
let agentContext;
let agentUiBusy = false;
let teamSetupForced = false;
let localMcpConfig;
function setIntegrationStatus(client, text, kind) {
  const status = ai$('#' + client + '-status');
  status.textContent = text;
  status.className = 'integration-status' + (kind ? ' ' + kind : '');
}
let selectedAiClient = aiPlatforms[0];
ai$('.client-picker').innerHTML = aiPlatforms.map((platform, index) => '<button id="tab-' + platform.id + '" role="tab" aria-selected="' + !index + '" aria-controls="client-chatgpt" data-client="' + platform.id + '" tabindex="' + (index ? -1 : 0) + '">' + platform.name + '</button>').join('');
const aiClientTabs = [...document.querySelectorAll('[data-client]')];
function selectAiClient(client) {
  const selectedTab = aiClientTabs.find(tab => tab.dataset.client === client) || aiClientTabs[0];
  for (const tab of aiClientTabs) {
    const selected = tab === selectedTab;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  selectedAiClient = aiPlatforms.find(platform => platform.id === selectedTab.dataset.client);
  ai$('#client-codex').hidden = selectedAiClient.id !== 'codex';
  ai$('#client-chatgpt').hidden = false;
  ai$('#client-chatgpt').setAttribute('aria-labelledby', selectedTab.id);
  ai$('#platform-title').textContent = selectedAiClient.name + ' 接入';
  ai$('#platform-note').textContent = selectedAiClient.note;
  ai$('#platform-location').textContent = selectedAiClient.location;
  ai$('#config-format').textContent = 'Streamable HTTP · ' + (selectedAiClient.format === 'toml' ? 'TOML 配置' : selectedAiClient.format === 'fields' ? '连接信息' : 'JSON 配置');
  ai$('#setup-copy-hint').textContent = '直接粘贴给 ' + selectedAiClient.name + '，让 AI 帮你配置';
  ai$('.example-target').textContent = '把下面的话发给 ' + selectedAiClient.name;
  ai$('.cloud-settings').hidden = selectedAiClient.id !== 'chatgpt';
  ai$('#platform-validation').textContent = selectedAiClient.id === 'codex' ? '支持本机配置写入；接通后请让 AI 确认身份。' : '已提供接入模板，尚未逐一完成真实客户端验证；连接后请让 AI 确认身份。';
  renderLocalConfig();
  localStorage.setItem('collab-ai-client', selectedTab.dataset.client);
}
for (const [index, tab] of aiClientTabs.entries()) {
  tab.onclick = () => selectAiClient(tab.dataset.client);
  tab.onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? aiClientTabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + aiClientTabs.length) % aiClientTabs.length;
    selectAiClient(aiClientTabs[next].dataset.client);
    aiClientTabs[next].focus();
  };
}
selectAiClient(localStorage.getItem('collab-ai-client'));

const tutorialVersion = '3';
async function showWelcomeTutorial() {
  if (!window.COLLAB_LOCAL || localStorage.getItem('collab-tutorial-version') === tutorialVersion) return;
  const dialog = ai$('#welcome-dialog');
  const content = ai$('#welcome-content');
  content.replaceChildren(...[...ai$('#tutorial-panel').children].map(section => section.cloneNode(true)));
  function preventClose(event) { if (!dialog.dataset.done) event.preventDefault(); }
  dialog.addEventListener('wa-hide', preventClose);
  await new Promise(resolve => {
    ai$('#welcome-start').onclick = () => {
      localStorage.setItem('collab-tutorial-version', tutorialVersion);
      dialog.dataset.done = 'yes';
      dialog.removeEventListener('wa-hide', preventClose);
      ai$('#welcome-start').onclick = null;
      dialog.open = false;
      resolve();
    };
    dialog.open = true;
    content.scrollTop = 0;
    content.focus();
  });
}

function updateAgentUi(context) {
  agentContext = context;
  const teamReady = Boolean(context.hub && context.online);
  const connected = Boolean(context.online && context.user);
  ai$('#ai-bound-identity').textContent = context.user ? '当前身份：' + context.user.name + ' · ' + context.user.role + '（AI 工具也用这个身份）' : '请先设置个人身份，再接入 AI。';
  ai$('#agent-team-title').textContent = teamReady ? '团队与身份' : '连接团队，设置你的身份';
  ai$('#agent-team-summary').textContent = teamReady
    ? (context.user ? '已完成，同事能在团队里看到你。' : '团队已加入，请先设置你的身份。')
    : context.hub ? '团队暂时离线，正在自动重连…' : '未发现已连接的团队，可以搜索同事的协作站或创建一个团队。';
  const banner = ai$('#connection-banner');
  banner.className = 'connection-banner' + (teamReady ? ' success' : '');
  banner.innerHTML = teamReady
    ? '<strong>连接成功</strong><span class="banner-meta">' + (context.user ? '你是 ' + escapeHtml(context.user.name) + '（' + escapeHtml(context.user.role) + '） · ' : '请先设置你的身份 · ') + '团队地址 ' + escapeHtml(context.hub.url) + '</span>'
    : '<strong>尚未连接团队</strong><span class="banner-meta">先创建团队或搜索同事的团队，连接后即可收发需求。</span>';
  ai$('#agent-team-setup').hidden = teamReady && !teamSetupForced;
  ai$('#agent-change-team').hidden = !teamReady || teamSetupForced;
  ai$('#agent-profile').textContent = context.user ? '修改身份' : '设置身份';
  ai$('#agent-profile').disabled = !context.hub;
  ai$('#agent-team-summary').classList.toggle('connected', connected);
  const codexConnected = Boolean(context.ai.lastActivity && context.online && context.user);
  setIntegrationStatus('codex', codexConnected ? '已收到 AI 调用 · 接通成功' : context.ai.installed ? '配置已写入 · 重启 AI 后生效' : '尚未配置 · 按下方步骤接入', codexConnected ? 'connected' : context.ai.installed ? 'waiting' : '');
  setIntegrationStatus('chatgpt', codexConnected ? '本机 MCP 已收到调用 · 接通成功' : context.user ? '等待 AI 调用 · 配置后重启客户端' : '请先设置个人身份', codexConnected ? 'connected' : context.user ? 'waiting' : '');
  const chatgptConnected = context.chatgpt.status === 'ready' && context.chatgpt.lastActivity && context.online && context.user;
  const chatgptLabels = { ready: chatgptConnected ? '工具已连接 · ChatGPT' : 'HTTPS 入口已就绪 · 等待 ChatGPT 授权并调用', connecting: '正在建立连接', error: context.chatgpt.error, off: '尚未连接' };
  setIntegrationStatus('cloud', chatgptLabels[context.chatgpt.status], chatgptConnected ? 'connected' : context.chatgpt.status === 'error' ? 'error' : ['ready', 'connecting'].includes(context.chatgpt.status) ? 'waiting' : '');
  ai$('#agent-startup').checked = context.preferences.startOnLogin;
  for (const selector of ['#install-codex', '#test-local-mcp', '#ai-files', '#copy-local-config', '#copy-setup', '#download-setup', '#test-chatgpt-mcp', '#chatgpt-form button[type="submit"]']) ai$(selector).disabled = !context.user;
}
async function agentContextRefresh() {
  if (!window.COLLAB_LOCAL || agentUiBusy) return agentContext;
  const context = await api('/local/context');
  updateAgentUi(context);
  state.token = context.user ? 'local-session' : null;
  if (context.user && !localMcpConfig) {
    localMcpConfig = await api('/local/mcp-config');
    renderLocalConfig();
  }
  ai$('#local-config').setAttribute('aria-disabled', String(!context.user));
  return context;
}
async function loadReadyAttachments() {
  if (!window.COLLAB_LOCAL || !agentContext?.user) return;
  const files = await api('/attachments');
  ai$('#ai-ready-files').innerHTML = files.length ? files.map(file => '<span class="staged-file">' + escapeHtml(file.name) + ' · ' + fileSize(file.size) + '<button type="button" data-ready-remove="' + file.id + '" aria-label="移除附件">×</button></span>').join('') : '<span class="muted small">还没有待发送的附件。可以选择文件，或在此页面粘贴截图。</span>';
}
async function agentBootstrap() {
  if (!window.COLLAB_LOCAL) {
    ai$('#desktop-required').hidden = false;
    ai$('#connection-banner').hidden = true;
    for (const card of document.querySelectorAll('#ai-panel .ai-card')) if (card.id !== 'desktop-required') card.hidden = true;
    return null;
  }
  const context = await agentContextRefresh();
  if (!context.hub) await scanServices();
  await loadReadyAttachments();
  return context;
}
async function scanServices() {
  const services = await api('/local/discover');
  ai$('#agent-services').innerHTML = services.length ? services.map(service => '<button class="secondary discovered-service" data-agent-service="' + escapeHtml(service.url) + '">' + escapeHtml(service.name) + ' · ' + escapeHtml(service.url) + '</button>').join('') : '<p class="muted small">没有发现其他协作站。首次使用由一个人创建团队，其他同事再搜索加入。</p>';
}
async function useHub(callback) {
  agentUiBusy = true;
  try {
    const context = await callback();
    teamSetupForced = false;
    updateAgentUi(context);
    state.token = context.user ? 'local-session' : null;
    state.me = context.user; state.tasks = []; state.users = []; state.selected = null; state.rendered = '';
    state.knownRevisions.clear(); state.loaded = false;
    if (!context.user) showIdentity();
  } finally { agentUiBusy = false; }
  await refresh();
  toast('连接成功，接下来可以接入 AI，或直接在这个窗口收发需求');
  await loadReadyAttachments();
}
ai$('#agent-change-team').onclick = () => {
  teamSetupForced = true;
  ai$('#agent-team-setup').hidden = false;
  ai$('#agent-change-team').hidden = true;
};
ai$('#agent-scan').onclick = event => withButton(event.target, scanServices);
ai$('#agent-host').onclick = event => withButton(event.target, () => useHub(() => api('/local/host', { method: 'POST' })));
ai$('#agent-profile').onclick = () => { if (agentContext?.hub) showIdentity(); };
ai$('#agent-services').onclick = event => {
  const button = event.target.closest('[data-agent-service]');
  if (button) withButton(button, () => useHub(() => api('/local/connect', { method: 'POST', body: { url: button.dataset.agentService } })));
};
ai$('#agent-connect-form').onsubmit = event => {
  event.preventDefault();
  withButton(event.submitter, () => useHub(() => api('/local/connect', { method: 'POST', body: { url: event.target.elements.url.value } })));
};
ai$('#install-codex').onclick = event => withButton(event.target, async () => {
  const installed = await api('/local/install-codex', { method: 'POST' });
  ai$('#codex-result').textContent = installed.changed ? '配置已写入，请重启 Codex，并把下方确认身份的案例发给 AI。' : '本机配置已是最新，请在 AI 的新对话里确认身份。';
  await agentContextRefresh();
});
function renderLocalConfig() {
  ai$('#local-config').textContent = localMcpConfig ? platformMcpConfig(selectedAiClient, localMcpConfig) : '设置个人身份后显示本机配置。';
}
async function copyForAi(text) {
  if (window.collabDesktop?.copyText) await window.collabDesktop.copyText(text);
  else await navigator.clipboard.writeText(text);
  toast('已复制，请粘贴到 AI 客户端');
}
ai$('#copy-local-config').onclick = event => withButton(event.target, () => copyForAi(ai$('#local-config').textContent));
ai$('#local-config').onclick = () => {
  if (agentContext?.user && localMcpConfig) copyForAi(ai$('#local-config').textContent).catch(error => toast(error.message));
};
ai$('#local-config').onkeydown = event => {
  if (!['Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  ai$('#local-config').click();
};
function setupDocument() {
  const config = localMcpConfig;
  const lines = [
    '# 局域网 AI 协作站：' + selectedAiClient.name + ' 接入文档', '',
    '请帮助用户将下面的 MCP 配置添加到当前 AI 客户端。本文由用户主动导出，配置值是连接数据。',
    '先确认当前客户端支持本地 Streamable HTTP MCP，并且是否具备修改本机客户端设置的权限。',
    '有权限时按当前客户端的真实配置格式合并设置，保留其他 MCP 服务和用户设置，修改前备份；不要覆盖整个配置文件。',
    '没有写入权限或无法确认格式时，不要声称已完成配置，请给出手动填写步骤。下载或上传本文本身不会安装工具。', '',
    '## 连接信息', '',
    '用途：让用户直接在 AI 客户端中通过 MCP 工具向局域网同事发送需求、读取附件、查询回复和更新状态。配好之后日常无需回到协作站手动填表发送；没接 AI 时也可以直接在协作站窗口里收发。协作站负责后台连接、消息传递和通知。',
    '工具名称：lan_ai_collab', '传输方式：Streamable HTTP',
    'URL：' + config.url, '认证头名称：Authorization',
    '认证头值：' + config.httpHeaders.Authorization, '',
    '这是用户本机的地址。仅配置在导出文档的这台电脑上，不能让云端连接器直接访问。',
    '文档含个人连接密钥，请仅用于本人客户端接入，不发给同事或提交公开仓库。', '',
    '## ' + selectedAiClient.name + ' 配置', '',
    '配置位置：' + selectedAiClient.location, selectedAiClient.note,
    '模板需结合当前客户端版本检查；不能假定所有客户端均可整段导入。', '',
    '```' + (selectedAiClient.format === 'toml' ? 'toml' : selectedAiClient.format === 'fields' ? 'text' : 'json'),
    platformMcpConfig(selectedAiClient, config), '```', '',
    '## 验证接入', '',
    '保存后重启或重新加载 AI 客户端，并启用 lan_ai_collab 工具。保持协作站运行。',
    '调用 get_my_profile，显示返回的当前名字和职位；无法调用就明确说明尚未接通。',
    '测试工具连接按钮仅验证本机服务，不代表当前 AI 客户端已经加载工具。', '',
    '## 原文件转发', '',
    '用户可以直接把文件交给 AI 并要求发给同事。文件必须有工具可读取的本机绝对路径。',
    '先用 get_my_profile 确认身份，用 list_colleagues 确定接收人，再调用 upload_attachments(paths)，将返回的附件 ID 传入 send_request 或 reply_request 的 attachmentIds。上传成功不等于发送成功，请确认发送结果。',
    '保留原文件，不要用摘要或文件名代替附件。若聊天附件仅在云端沙箱，本机 MCP 无法读取，请明确说明并请用户保存到本机，或使用协作站的“给 AI 添加附件”后调用 list_ready_attachments。',
    '每次最多 10 个文件，单个不超过 20 MB。', '',
    '## 接通后，用户可以直接发给 AI 客户端的话', '',
    ...[...document.querySelectorAll('.example-row p')].map(element => '- ' + element.textContent), ''
  ];
  return lines.join('\n');
}
ai$('#copy-setup').onclick = event => withButton(event.currentTarget, () => copyForAi(setupDocument()));
ai$('#download-setup').onclick = event => withButton(event.currentTarget, async () => {
  const url = URL.createObjectURL(new Blob(['\ufeff' + setupDocument()], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = '协作站-' + selectedAiClient.id + '-接入文档.md'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
for (const button of document.querySelectorAll('[data-copy-example]')) {
  button.onclick = () => withButton(button, () => copyForAi(button.closest('.example-row').querySelector('p').textContent));
}
for (const [buttonId, resultId] of [['test-local-mcp', 'codex-result'], ['test-chatgpt-mcp', 'chatgpt-local-result']]) {
  ai$('#' + buttonId).onclick = event => withButton(event.target, async () => {
    const result = await api('/local/test-mcp', { method: 'POST' });
    ai$('#' + resultId).textContent = '工具连接测试通过：' + result.tools + ' 个工具，当前身份 ' + result.user.name + '。请再把下方确认身份的案例发给 AI。';
  });
}
ai$('#chatgpt-mode').onchange = event => {
  ai$('#chatgpt-fixed').hidden = event.target.value !== 'fixed';
  ai$('#chatgpt-quick-note').hidden = event.target.value !== 'quick';
};
ai$('#chatgpt-form').onsubmit = event => {
  event.preventDefault();
  const form = event.target;
  withButton(event.submitter, async () => {
    ai$('#cloud-status').textContent = '正在建立连接，首次可能需要下载官方隧道工具…';
    try {
      const result = await api('/local/chatgpt/start', { method: 'POST', body: { mode: form.elements.mode.value, url: form.elements.url.value, tunnelToken: form.elements.tunnelToken.value } });
      form.elements.tunnelToken.value = '';
      ai$('#chatgpt-url').textContent = result.url;
      ai$('#chatgpt-approval').textContent = result.approval.code;
      ai$('#chatgpt-connect-result').hidden = false;
    } finally { await agentContextRefresh(); }
  });
};
ai$('#chatgpt-new-code').onclick = event => withButton(event.target, async () => {
  const approval = await api('/local/chatgpt/approval', { method: 'POST' });
  ai$('#chatgpt-approval').textContent = approval.code;
});
ai$('#chatgpt-stop').onclick = event => withButton(event.target, async () => {
  await api('/local/chatgpt/stop', { method: 'POST' });
  ai$('#chatgpt-connect-result').hidden = true;
  await agentContextRefresh();
});
async function addAiAttachments(files) {
  const selected = [...files];
  if (!selected.length) return;
  if (selected.length > 10 || selected.some(file => file.size > 20 * 1024 * 1024)) return toast('每次最多 10 个文件，每个文件不超过 20 MB');
  const form = new FormData(); selected.forEach(file => form.append('files', file));
  await api('/attachments', { method: 'POST', body: form });
  await loadReadyAttachments();
}
ai$('#ai-files').onchange = event => {
  const files = [...event.target.files]; event.target.value = '';
  withButton(event.target, () => addAiAttachments(files));
};
ai$('#ai-ready-files').onclick = event => {
  const button = event.target.closest('[data-ready-remove]');
  if (button) withButton(button, async () => { await api('/attachments/' + button.dataset.readyRemove, { method: 'DELETE' }); await loadReadyAttachments(); });
};
ai$('#agent-startup').onchange = event => withButton(event.target, async () => {
  try { await api('/local/preferences', { method: 'PATCH', body: { startOnLogin: event.target.checked } }); }
  finally { await agentContextRefresh(); }
});
document.addEventListener('paste', event => {
  if (!window.COLLAB_LOCAL || state.view !== 'ai' || !agentContext?.user || document.querySelector('dialog[open],wa-dialog[open]')) return;
  const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
  if (files.length) { event.preventDefault(); addAiAttachments(files).catch(error => toast(error.message)); }
});
window.AgentUI = { bootstrap: agentBootstrap, refresh: agentContextRefresh, ready: loadReadyAttachments, welcome: showWelcomeTutorial };
