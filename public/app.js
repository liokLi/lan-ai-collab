const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const statuses = { pending: '待处理', working: '处理中', done: '已完成' };
const state = {
  token: localStorage.getItem('collab-token'), me: null, users: [], tasks: [],
  view: 'ai', selected: null, rendered: '', listKey: '', composeAttachments: [], drafts: new Map(),
  images: new Map(), knownRevisions: new Map(), loaded: false, uploads: 0
};
const pendingActions = new Set();
let refreshPromise;
let stopped = false;
function openDialog(id) {
  const element = typeof id === 'string' ? $(id) : id;
  if (element.tagName.toLowerCase() === 'wa-dialog') element.open = true;
  else element.showModal();
}
function closeDialog(id) {
  const element = typeof id === 'string' ? $(id) : id;
  if (element.tagName.toLowerCase() === 'wa-dialog') element.open = false;
  else element.close();
}
function toast(message) {
  const item = document.createElement('div');
  item.className = 'toast-item';
  const text = document.createElement('span');
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('aria-label', '关闭提示');
  close.textContent = '×';
  item.append(text, close);
  $('#toast').appendChild(item);
  const timer = setTimeout(() => { item.classList.add('leaving'); setTimeout(() => item.remove(), 200); }, 3500);
  close.onclick = () => { clearTimeout(timer); item.remove(); };
}
async function api(route, options = {}) {
  const headers = { ...options.headers };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  const response = await fetch('/api' + route, { ...options, headers });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      state.token = null;
      localStorage.removeItem('collab-token');
      showIdentity();
    }
    throw new Error(data.error || '请求失败，请稍后重试');
  }
  return response.json();
}
function user(id) { return state.users.find(item => item.id === id) || { name: '同事', role: '' }; }
function avatar(person) { return '<span class="avatar">' + escapeHtml(person.name.slice(-2)) + '</span>'; }
function date(value) { return new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
function fileSize(value) { return value < 1024 ? value + ' B' : value < 1048576 ? (value / 1024).toFixed(1) + ' KB' : (value / 1048576).toFixed(1) + ' MB'; }
function isImage(file) { return /^image\/(png|jpeg|gif|webp|avif)$/.test(file.type); }
function draft(id = state.selected) {
  if (!state.drafts.has(id)) state.drafts.set(id, { content: '', attachments: [] });
  return state.drafts.get(id);
}
function attachmentsHtml(files) {
  if (!files.length) return '';
  return '<div class="attachments">' + files.map(file => '<button class="attachment" data-file="' + file.id + '" data-image="' + isImage(file) + '" type="button">' +
    (isImage(file) ? '<img data-preview="' + file.id + '" alt="' + escapeHtml(file.name) + '">' : '<span>▧</span>') +
    '<span>' + escapeHtml(file.name) + '<small>' + fileSize(file.size) + (isImage(file) ? ' · 点击预览' : ' · 点击下载') + '</small></span></button>').join('') + '</div>';
}
async function fileBlob(file) {
  if (!state.images.has(file.id)) {
    const promise = fetch('/api/attachments/' + file.id, { headers: { Authorization: 'Bearer ' + state.token } })
      .then(async response => {
        if (!response.ok) throw new Error('附件读取失败');
        return URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: isImage(file) ? file.type : 'application/octet-stream' }));
      }).catch(error => { state.images.delete(file.id); throw error; });
    state.images.set(file.id, promise);
  }
  return state.images.get(file.id);
}
function findFile(id) {
  for (const task of state.tasks) {
    const file = [...task.attachments, ...task.replies.flatMap(reply => reply.attachments)].find(item => item.id === id);
    if (file) return file;
  }
}
function hydrateImages() {
  for (const image of document.querySelectorAll('[data-preview]')) {
    const file = findFile(image.dataset.preview);
    if (file) fileBlob(file).then(url => { if (image.isConnected) image.src = url; }).catch(() => { image.alt = '图片读取失败'; });
  }
}
function renderMembers() {
  $('#team-count').textContent = state.users.length;
  $('#members').innerHTML = state.users.map(person => '<button class="member" data-person="' + person.id + '">' + avatar(person) + '<span class="member-info"><strong>' + escapeHtml(person.name) + (person.id === state.me.id ? '（我）' : '') + '</strong><small>' + escapeHtml(person.role) + '</small></span><span class="online-dot ' + (person.online ? '' : 'offline-dot') + '" title="' + (person.online ? '在线' : '离线') + '"></span></button>').join('');
  $('#my-name').textContent = state.me.name;
  $('#my-role').textContent = state.me.role;
  $('#my-avatar').textContent = state.me.name.slice(-2);
}
function renderList() {
  const query = $('#search').value.toLowerCase().trim();
  const filter = $('#status-filter').value;
  const tasks = state.tasks.filter(task => {
    const matchesView = state.view === 'done' ? task.status === 'done' : state.view === 'sent' ? task.senderId === state.me.id : task.recipientId === state.me.id;
    return matchesView && (!filter || task.status === filter) && (!query || [task.title, task.content, user(task.senderId).name, user(task.recipientId).name].join(' ').toLowerCase().includes(query));
  });
  $('#inbox-count').textContent = state.tasks.filter(task => task.recipientId === state.me.id && task.unread).length;
  $('#sent-count').textContent = state.tasks.filter(task => task.senderId === state.me.id && task.unread).length;
  $('#list-count').textContent = tasks.length + ' 条需求';
  const key = [state.view, query, filter, state.selected, ...tasks.map(task => task.id + ':' + task.revision + ':' + task.status + ':' + (task.unread ? 1 : 0))].join('|');
  if (state.listKey === key) return;
  state.listKey = key;
  const list = $('#task-list');
  const scrollTop = list.scrollTop;
  list.innerHTML = tasks.length ? tasks.map(task => {
    const person = user(task.senderId === state.me.id ? task.recipientId : task.senderId);
    const variant = { pending: 'warning', working: 'primary', done: 'success' }[task.status];
    return '<button class="task-card ' + (task.id === state.selected ? 'selected' : '') + '" data-task="' + task.id + '"><div class="card-top">' + (task.unread ? '<span class="unread-dot"></span>' : '') + '<h3>' + escapeHtml(task.title) + '</h3><wa-tag class="badge ' + task.status + '" size="small" variant="' + variant + '">' + statuses[task.status] + '</wa-tag></div><p>' + escapeHtml(task.content || '查看图片和附件') + '</p><div class="card-bottom">' + avatar(person) + '<span>' + escapeHtml(person.name) + '</span><time>' + date(task.updatedAt) + '</time></div></button>';
  }).join('') : '<div class="empty"><span class="empty-icon">▣</span><h2>' + (query || filter ? '没有匹配的需求' : '这里还没有需求') + '</h2><p>' + (state.users.length < 2 ? '邀请同事连接这个协作站，开始第一次协作。' : '发起一条需求，让沟通有处可寻。') + '</p><button class="secondary" id="empty-action">' + (state.users.length < 2 ? '邀请同事' : '发起需求') + '</button></div>';
  list.scrollTop = scrollTop;
}
function renderDetail(force = false) {
  const task = state.tasks.find(item => item.id === state.selected);
  if (!task) {
    state.rendered = '';
    $('#detail').innerHTML = '<div class="empty"><span class="empty-icon">↗</span><h2>把协作留在这里</h2><p>选择一条需求，查看详情和沟通记录。</p></div>';
    return;
  }
  const key = task.id + ':' + task.revision + ':' + state.users.map(item => item.name + item.role).join('|');
  if (!force && state.rendered === key) return;
  state.rendered = key;
  const sender = user(task.senderId);
  const recipient = user(task.recipientId);
  const currentDraft = draft(task.id);
  $('#detail').innerHTML = '<div class="detail-header"><div class="detail-eyebrow"><span>需求 / ' + task.id.slice(0, 8).toUpperCase() + '</span><wa-tag class="badge ' + task.status + '" size="small" variant="' + ({ pending: 'warning', working: 'primary', done: 'success' })[task.status] + '">' + statuses[task.status] + '</wa-tag></div><h2>' + escapeHtml(task.title) + '</h2><div class="detail-meta">' + avatar(sender) + '<span>' + escapeHtml(sender.name) + ' → ' + escapeHtml(recipient.name) + '</span><select class="status-select" id="task-status" aria-label="需求状态">' + Object.entries(statuses).map(([value, label]) => '<option value="' + value + '" ' + (task.status === value ? 'selected' : '') + '>' + label + '</option>').join('') + '</select></div></div><div class="detail-body"><p class="message-text">' + escapeHtml(task.content) + '</p>' + attachmentsHtml(task.attachments) + '<div class="section-divider">沟通记录 · ' + task.replies.length + '</div>' + task.replies.map(reply => '<div class="reply ' + (reply.authorId === state.me.id ? 'mine' : '') + '">' + avatar(user(reply.authorId)) + '<div class="reply-main"><div class="reply-head"><strong>' + escapeHtml(user(reply.authorId).name) + '</strong><time>' + date(reply.createdAt) + '</time></div>' + (reply.content ? '<p class="message-text">' + escapeHtml(reply.content) + '</p>' : '') + attachmentsHtml(reply.attachments) + '</div></div>').join('') + (task.replies.length ? '' : '<p class="muted small">确认做法、补充信息、交付结果，都可以在这里回复。</p>') + '</div><form class="reply-form" id="reply-form"><textarea id="reply-content" maxlength="20000" rows="3" placeholder="回复你的想法，或附上完成结果…" aria-label="回复内容">' + escapeHtml(currentDraft.content) + '</textarea><div id="reply-attachments" class="staged-files"></div><div class="reply-actions"><label class="file-button">＋ 图片 / 附件<input type="file" id="reply-files" multiple></label><button class="primary" type="submit">发送回复 ↗</button></div></form>';
  renderStaged('reply');
  hydrateImages();
}
function renderStaged(kind) {
  const files = kind === 'compose' ? state.composeAttachments : draft().attachments;
  const target = $('#' + kind + '-attachments');
  if (target) target.innerHTML = files.map(file => '<span class="staged-file">' + escapeHtml(file.name) + ' · ' + fileSize(file.size) + '<button type="button" data-remove="' + file.id + '" data-kind="' + kind + '" aria-label="移除附件">×</button></span>').join('');
}
async function markRead(task) {
  if (!task?.unread || document.visibilityState !== 'visible') return;
  const revision = task.revision;
  await api('/tasks/' + task.id + '/read', { method: 'POST', body: { revision } });
  const latest = state.tasks.find(item => item.id === task.id);
  if (latest?.revision === revision) latest.unread = false;
  renderList();
}
async function refresh() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    if (window.COLLAB_LOCAL) await window.AgentUI.refresh();
    if (!state.token) return;
    const [me, users, tasks] = await Promise.all([api('/me'), api('/users'), api('/tasks')]);
    state.me = me;
    state.users = users;
    state.tasks = tasks;
    for (const task of tasks) {
      if (!window.COLLAB_LOCAL && state.loaded && task.unread && task.revision > (state.knownRevisions.get(task.id) || 0) && window.collabDesktop && localStorage.getItem('collab-notifications') === 'yes') {
        window.collabDesktop.notify({ title: '协作站 · ' + user(task.updatedBy).name, body: task.title, kind: 'new' });
      } else if (!window.COLLAB_LOCAL && state.loaded && task.unread && task.revision > (state.knownRevisions.get(task.id) || 0) && 'Notification' in window && Notification.permission === 'granted') {
        const notification = new Notification('协作站 · ' + user(task.updatedBy).name, { body: task.title, tag: task.id });
        notification.onclick = () => { window.focus(); selectTask(task.id); };
      }
      state.knownRevisions.set(task.id, task.revision);
    }
    state.loaded = true;
    renderMembers();
    renderList();
    renderDetail();
    if (state.view === 'ai' && window.COLLAB_LOCAL) await window.AgentUI.ready();
    await markRead(tasks.find(task => task.id === state.selected));
    $('#network-status').classList.remove('error');
    $('#network-status').innerHTML = '<i></i>已连接';
  })().finally(() => { refreshPromise = null; });
  return refreshPromise;
}
async function poll() {
  try { await refresh(); } catch {
    $('#network-status').classList.add('error');
    $('#network-status').innerHTML = '<i></i>连接中断，正在重试';
  } finally { if (!stopped) setTimeout(poll, 5000); }
}
function selectTask(id) {
  state.selected = id;
  renderList();
  renderDetail();
  markRead(state.tasks.find(task => task.id === id)).catch(error => toast(error.message));
}
function showIdentity() {
  const form = $('#identity-form');
  form.elements.name.value = state.me?.name || '';
  form.elements.role.value = state.me?.role || '';
  $('#identity-cancel').hidden = false;
  $('#identity-title').textContent = state.token ? '个人身份' : '先认识一下你';
  if (!$('#identity-dialog').open) openDialog('#identity-dialog');
}
function compose(recipientId) {
  if (!state.me) return showIdentity();
  const select = $('#compose-form').elements.recipientId;
  select.innerHTML = '<option value="">选择一位同事</option>' + state.users.filter(item => item.id !== state.me.id).map(item => '<option value="' + item.id + '">' + escapeHtml(item.name + ' · ' + item.role) + '</option>').join('');
  if (recipientId) select.value = recipientId;
  renderStaged('compose');
  openDialog('#compose-dialog');
}
async function uploadFiles(files, kind) {
  const target = kind === 'compose' ? state.composeAttachments : draft().attachments;
  const selected = [...files];
  if (!selected.length) return;
  if (target.length + selected.length > 10 || selected.some(file => file.size > 20 * 1024 * 1024)) return toast('每次最多 10 个文件，每个文件不超过 20 MB');
  if (state.uploads) return toast('请等待当前附件上传完成');
  const form = new FormData();
  selected.forEach(file => form.append('files', file));
  state.uploads += 1;
  document.querySelectorAll('#compose-form button[type="submit"], #reply-form button[type="submit"]').forEach(button => { button.disabled = true; });
  try {
    target.push(...await api('/attachments', { method: 'POST', body: form }));
    renderStaged(kind);
  } catch (error) { toast(error.message); }
  finally {
    state.uploads -= 1;
    document.querySelectorAll('#compose-form button[type="submit"], #reply-form button[type="submit"]').forEach(button => { button.disabled = false; });
  }
}
async function withButton(button, callback) {
  const key = button.closest('form')?.id || button.id;
  if (button.disabled || pendingActions.has(key)) return;
  pendingActions.add(key);
  button.disabled = true;
  try { await callback(); } catch (error) { toast(error.message); }
  finally { button.disabled = false; pendingActions.delete(key); }
}
async function openConnection() {
  if (window.COLLAB_LOCAL) { $('#navigation [data-view="ai"]').click(); return; }
  $('#mcp-config').hidden = true;
  $('#mcp-config').textContent = '';
  openDialog('#connection-dialog');
  try {
    const info = await api('/info');
    $('#server-addresses').textContent = [location.origin, ...info.addresses].filter((item, index, array) => array.indexOf(item) === index).join('\n');
  } catch (error) { toast(error.message); }
}
$('#compose').onclick = () => compose();
$('#profile').onclick = showIdentity;
$('#identity-cancel').onclick = () => closeDialog('#identity-dialog');
$('#connection').onclick = openConnection;
$('#navigation').onclick = event => {
  const button = event.target.closest('[data-view]');
  if (!button || (!state.me && !['ai', 'tutorial'].includes(button.dataset.view))) return;
  state.view = button.dataset.view;
  state.selected = null;
  const labels = { ai: 'AI 接入', inbox: '收到的需求', sent: '发出的需求', done: '已完成', tutorial: '使用教程' };
  $('#page-title').textContent = $('#breadcrumb').textContent = labels[state.view];
  $('#ai-panel').hidden = state.view !== 'ai';
  $('#tutorial-panel').hidden = state.view !== 'tutorial';
  $('.content-panel').hidden = ['ai', 'tutorial'].includes(state.view);
  $('#page-subtitle').textContent = state.view === 'ai' ? '选好客户端接入一次，以后在 AI 里说句话就能发送、查看和回复。' : state.view === 'tutorial' ? '从连团队到让 AI 收发，几步完成；不用 AI 也能用。' : '在这里查看需求、回复和附件。';
  $('#status-filter').value = '';
  document.querySelectorAll('[data-view]').forEach(item => item.classList.toggle('active', item === button));
  const main = $('.main');
  main.classList.remove('view-enter');
  void main.offsetWidth;
  main.classList.add('view-enter');
  if (state.me) { renderList(); renderDetail(); }
};
$('#search').oninput = () => { if (state.me) renderList(); };
$('#status-filter').onchange = () => { if (state.me) renderList(); };
$('#task-list').onclick = event => {
  const card = event.target.closest('[data-task]');
  if (card) selectTask(card.dataset.task);
  if (event.target.closest('#empty-action')) state.users.length < 2 ? openConnection() : compose();
};
$('#members').onclick = event => {
  const person = event.target.closest('[data-person]');
  if (person && person.dataset.person !== state.me.id) compose(person.dataset.person);
};
document.addEventListener('click', async event => {
  const close = event.target.closest('[data-close]');
  if (close) closeDialog(document.getElementById(close.dataset.close));
  const remove = event.target.closest('[data-remove]');
  if (remove) {
    const files = remove.dataset.kind === 'compose' ? state.composeAttachments : draft().attachments;
    try {
      await api('/attachments/' + remove.dataset.remove, { method: 'DELETE' });
      const index = files.findIndex(file => file.id === remove.dataset.remove);
      if (index !== -1) files.splice(index, 1);
      renderStaged(remove.dataset.kind);
    } catch (error) { toast(error.message); }
  }
  const attachment = event.target.closest('[data-file]');
  if (attachment) {
    try {
      const file = findFile(attachment.dataset.file);
      const url = await fileBlob(file);
      if (isImage(file)) {
        $('#preview-image').src = url;
        openDialog('#image-dialog');
      } else {
        const link = document.createElement('a'); link.href = url; link.download = file.name; link.click();
      }
    } catch (error) { toast(error.message); }
  }
});
$('#identity-form').onsubmit = event => {
  event.preventDefault();
  withButton(event.submitter, async () => {
    const form = event.target;
    const body = { name: form.elements.name.value, role: form.elements.role.value };
    if (state.token) state.me = await api('/me', { method: 'PATCH', body });
    else {
      const result = await api('/register', { method: 'POST', body });
      state.token = result.token; state.me = result.user;
      localStorage.setItem('collab-token', result.token);
    }
    closeDialog('#identity-dialog');
    await refresh();
  });
};
$('#compose-form').onsubmit = event => {
  event.preventDefault();
  if (state.uploads) return;
  withButton(event.submitter, async () => {
    const form = event.target;
    try {
      const task = await api('/tasks', { method: 'POST', body: { recipientId: form.elements.recipientId.value, title: form.elements.title.value, content: form.elements.content.value, attachmentIds: state.composeAttachments.map(file => file.id) } });
      toast('需求已发送');
      $('#navigation [data-view="sent"]').click();
      await refresh(); selectTask(task.id);
    } finally {
      state.composeAttachments = []; form.reset(); closeDialog('#compose-dialog');
    }
  });
};
$('#detail').addEventListener('input', event => { if (event.target.id === 'reply-content') draft().content = event.target.value; });
$('#detail').addEventListener('change', event => {
  if (event.target.id === 'reply-files') { uploadFiles(event.target.files, 'reply'); event.target.value = ''; }
  if (event.target.id === 'task-status') {
    const id = state.selected;
    const next = event.target.value;
    const task = state.tasks.find(item => item.id === id);
    const previous = task?.status;
    if (task) { task.status = next; renderList(); }
    withButton(event.target, async () => {
      try {
        await api('/tasks/' + id, { method: 'PATCH', body: { status: next } });
        await refresh();
      } catch (error) {
        if (task) { task.status = previous; state.listKey = ''; renderList(); renderDetail(true); }
        throw error;
      }
    });
  }
});
$('#detail').addEventListener('submit', event => {
  if (event.target.id !== 'reply-form') return;
  event.preventDefault();
  if (state.uploads) return;
  const id = state.selected;
  const currentDraft = draft(id);
  withButton(event.submitter, async () => {
    await api('/tasks/' + id + '/replies', { method: 'POST', body: { content: currentDraft.content, attachmentIds: currentDraft.attachments.map(file => file.id) } });
    state.drafts.delete(id); state.rendered = '';
    await refresh();
  });
});
$('#compose-files').onchange = event => { uploadFiles(event.target.files, 'compose'); event.target.value = ''; };
document.addEventListener('paste', event => {
  const kind = $('#compose-dialog').open ? 'compose' : event.target.id === 'reply-content' ? 'reply' : null;
  const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
  if (kind && files.length) { event.preventDefault(); uploadFiles(files, kind); }
});
$('#discover').onclick = event => withButton(event.target, async () => {
  if (window.COLLAB_LOCAL) { closeDialog('#connection-dialog'); $('#navigation [data-view="ai"]').click(); return; }
  const services = await api('/discover');
  $('#discovered').innerHTML = services.length ? services.map(service => '<a class="discovered-service" href="' + escapeHtml(service.url) + '">' + escapeHtml(service.name) + ' · ' + escapeHtml(service.url) + '</a>').join('') : '暂未发现其他协作站，可以手动输入地址连接。';
});
$('#connect-form').onsubmit = async event => {
  event.preventDefault();
  if (window.COLLAB_LOCAL) { closeDialog('#connection-dialog'); $('#navigation [data-view="ai"]').click(); return; }
  try {
    const url = new URL(event.target.elements.address.value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
    location.assign(url.origin);
  } catch { toast('请输入完整的 HTTP 或 HTTPS 地址'); }
};
$('#show-config').onclick = async () => {
  if (window.COLLAB_LOCAL) {
    try {
      const config = await api('/local/mcp-config');
      $('#mcp-config').textContent = config.codex;
      $('#mcp-config').hidden = false;
    } catch (error) { toast(error.message); }
    return;
  }
  const config = { mcpServers: { 'lan-ai-collab': { command: 'node', args: ['D:/your-path/lan-ai-collab/mcp/server.js'], env: { COLLAB_URL: location.origin, COLLAB_TOKEN: state.token } } } };
  $('#mcp-config').textContent = JSON.stringify(config, null, 2);
  $('#mcp-config').hidden = false;
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.token) refresh().catch(() => {}); });
window.addEventListener('beforeunload', () => { stopped = true; for (const promise of state.images.values()) promise.then(URL.revokeObjectURL).catch(() => {}); });
async function boot() {
  try {
    await window.AgentUI.welcome();
    const context = await window.AgentUI.bootstrap();
    if (window.COLLAB_LOCAL) {
      state.token = context?.user ? 'local-session' : null;
      if (context?.hub && !context.user) showIdentity();
    } else if (!state.token) showIdentity();
    await refresh();
    if (location.hash === '#connection' && state.token) openConnection();
    else if (location.hash.startsWith('#request=') && state.me) {
      const id = location.hash.slice('#request='.length);
      const task = state.tasks.find(item => item.id === id);
      if (task) { $('#navigation [data-view="' + (task.senderId === state.me.id ? 'sent' : 'inbox') + '"]').click(); selectTask(id); }
    } else if (location.hash === '#inbox' && state.me) $('#navigation [data-view="inbox"]').click();
  } catch (error) { toast(error.message); }
  poll();
}
boot();
