const query = new URLSearchParams(location.search);
const kind = ['new', 'reply', 'status'].includes(query.get('kind')) ? query.get('kind') : 'new';
const labels = { new: '新需求', reply: '新回复', status: '状态更新' };
document.body.dataset.kind = kind;
document.getElementById('kind').textContent = labels[kind];
document.getElementById('actor').textContent = query.get('actor') || '';
document.getElementById('title').textContent = query.get('title') || '';
document.getElementById('open').onclick = () => window.collabNotification.open();
document.getElementById('dismiss').onclick = () => window.collabNotification.dismiss();
