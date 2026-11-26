document.getElementById('title').textContent = new URLSearchParams(location.search).get('title') || '';
document.getElementById('open').onclick = () => window.collabNotification.open();
document.getElementById('dismiss').onclick = () => window.collabNotification.dismiss();
