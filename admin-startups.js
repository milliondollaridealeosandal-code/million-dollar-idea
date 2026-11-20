import { firebaseConfigured, subscribeAuth, ensureMdiAdmin, mdiDataRequest, reauthenticateMdiAdmin, adminSignsInWithPassword, startMdiAdminIdleTimeout } from './firebase-client.js?v=20261120-4';

const $ = selector => document.querySelector(selector);
const gate = $('#adminGate');
const content = $('#adminContent');
const list = $('#startupList');
const dialog = $('#startupActionDialog');
const form = $('#startupActionForm');
let rows = [];
let selectedStartup = null;
let operation = 'remove';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

function showGate(message, isError = false) {
  gate.hidden = false;
  gate.textContent = message;
  gate.classList.toggle('is-error', isError);
  content.hidden = true;
}

function render() {
  const search = $('#startupSearch').value.trim().toLowerCase();
  const status = $('#statusFilter').value;
  const filtered = rows.filter(row => (status === 'all' || row.status === status)
    && [row.startupName, row.startupCode, row.founderName, row.username].some(value => String(value || '').toLowerCase().includes(search)));
  if (!filtered.length) {
    list.innerHTML = '<p class="admin-empty">No startup listings match this view.</p>';
    return;
  }
  list.innerHTML = filtered.map(row => `<article class="admin-event-row startup-row">
    <div><strong>${esc(row.startupName || 'Untitled startup')}</strong><small>${esc(row.founderName)} · @${esc(row.username)}</small></div>
    <div><small>STARTUP CODE</small><code>${esc(row.startupCode || '—')}</code></div>
    <div><small>STAGE · INDUSTRY</small><span>${esc(row.stage || '—')} · ${esc(row.industry || '—')}</span></div>
    <div><small>OPEN APPLICATIONS</small><span>${esc(row.openApplications || 0)}</span></div>
    <div><small>STATUS</small><span class="status-pill ${row.status === 'removed' ? 'status-removed' : ''}">${esc(row.status)}</span>${row.status === 'removed' ? `<small>${esc(row.removalReason || '—')} · ${row.removedAt ? esc(new Date(row.removedAt).toLocaleDateString()) : ''}</small>` : ''}</div>
    <div class="admin-row-actions">${row.status === 'removed'
      ? `<button class="admin-action" data-restore="${esc(row.id)}">Restore</button>`
      : row.status === 'live' ? `<button class="admin-action danger-admin" data-remove="${esc(row.id)}">Remove startup</button>` : '<span class="startup-state-note">Founder unlisted</span>'}
    </div>
  </article>`).join('');
}

async function load(user) {
  if (!await ensureMdiAdmin(user)) { showGate('This page could not be found.', true); return; }
  startMdiAdminIdleTimeout('admin-startups.html');
  try {
    const result = await mdiDataRequest('/api/admin/startups');
    rows = result.startups || [];
    $('#liveCount').textContent = String(rows.filter(row => row.status === 'live').length);
    $('#removedCount').textContent = `${rows.filter(row => row.status === 'removed').length} removed`;
    $('#startupStatus').textContent = `${rows.length} founder profile${rows.length === 1 ? '' : 's'} · private contact details are hidden`;
    $('#adminAccount').href = 'profile.html';
    $('#adminAccount').textContent = 'My profile ↗';
    gate.hidden = true;
    content.hidden = false;
    render();
  } catch (error) {
    showGate(error.status === 404 || error.status === 403 ? 'This page could not be found.' : 'Startup listings could not be loaded.', true);
  }
}

function openAction(row, nextOperation) {
  selectedStartup = row;
  operation = nextOperation;
  form.reset();
  const removing = operation === 'remove';
  $('#dialogTitle').textContent = removing ? 'Remove startup?' : 'Restore startup?';
  $('#dialogDescription').textContent = removing
    ? `Remove “${row.startupName}” (${row.startupCode}) from Founder Connect? Open applications will be closed. The founder account and private profile stay in place.`
    : `Restore “${row.startupName}” to Founder Connect? The 30-day restoration window is still open.`;
  $('#confirmCodeWrap').hidden = !removing;
  $('#confirmCodeWrap').querySelector('input').required = removing;
  $('#reasonWrap').hidden = !removing;
  $('#reasonWrap').querySelector('select').required = removing;
  $('#noteWrap').hidden = !removing;
  $('#confirmStartupAction').textContent = removing ? 'Remove startup' : 'Restore startup';
  $('#confirmStartupAction').classList.toggle('danger-admin', removing);
  $('#actionStatus').textContent = '';
  const usesPassword = adminSignsInWithPassword();
  form.elements.password.required = usesPassword;
  form.elements.password.closest('label').hidden = !usesPassword;
  dialog.showModal();
}

list.addEventListener('click', event => {
  const removeButton = event.target.closest('[data-remove]');
  const restoreButton = event.target.closest('[data-restore]');
  const row = rows.find(item => item.id === (removeButton?.dataset.remove || restoreButton?.dataset.restore));
  if (row) openAction(row, removeButton ? 'remove' : 'restore');
});
$('#startupSearch').addEventListener('input', render);
$('#statusFilter').addEventListener('change', render);
$('#closeStartupDialog').addEventListener('click', () => dialog.close());
$('#cancelStartupDialog').addEventListener('click', () => dialog.close());

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!selectedStartup || !form.reportValidity()) return;
  const button = $('#confirmStartupAction');
  button.disabled = true;
  $('#actionStatus').textContent = 'Confirming your sign-in and saving…';
  try {
    await reauthenticateMdiAdmin(form.elements.password.value);
    const endpoint = `/api/admin/startups/${encodeURIComponent(selectedStartup.id)}/${operation}`;
    const data = operation === 'remove' ? {
      confirmCode: form.elements.confirmCode.value.trim(),
      reason: form.elements.reason.value,
      note: form.elements.note.value.trim()
    } : {};
    await mdiDataRequest(endpoint, 'POST', data);
    dialog.close();
    await load(window.mdiCurrentUser);
  } catch (error) {
    $('#actionStatus').textContent = error.message || 'The change could not be saved.';
  } finally {
    button.disabled = false;
  }
});

if (!firebaseConfigured) showGate('Firebase sign-in is not configured for this site.', true);
else subscribeAuth(user => {
  window.mdiCurrentUser = user;
  if (!user) { location.replace('login.html?next=admin-startups.html'); return; }
  load(user);
});
