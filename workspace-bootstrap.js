const localDemo = ['localhost', '127.0.0.1'].includes(location.hostname)
  && new URLSearchParams(location.search).get('demo') === '1';

if (localDemo) {
  window.mdiCurrentUserName = 'Demo Founder';
  window.mdiFounderProfile = JSON.parse(localStorage.getItem('mdi-local-demo-profile-v1') || '{}');
  window.mdiCanEditFounderStage = true;
  const loading = document.querySelector('#workspaceLoading');
  if (loading) loading.hidden = true;
  const shell = document.querySelector('.app-shell');
  if (shell) shell.hidden = false;
  const saveStatus = document.querySelector('#workspaceSaveStatus');
  if (saveStatus) {
    saveStatus.textContent = 'Local demo · saved in this browser';
    saveStatus.dataset.syncState = 'saved';
  }
  import('./workspace.js?v=20261119-2').catch(error => {
    console.error('Local demo workspace could not load.', error);
  });
} else import('./firebase-workspace.js?v=20261119-2').catch(error => {
  console.error('The workspace could not initialize its Firebase adapter.', error);
  document.querySelector('#workspaceLoading')?.remove();
  const gate = document.createElement('main');
  gate.className = 'firebase-gate';
  gate.innerHTML = '<div class="gate-card"><span class="gate-mark">MDI</span><h1>We could not connect.</h1><p>Check your internet connection and Firebase availability, then reload the workspace.</p><a href="workspace.html">Try again ↻</a></div>';
  document.body.prepend(gate);
});
