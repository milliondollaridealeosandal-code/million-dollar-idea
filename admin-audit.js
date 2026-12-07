import { firebaseConfigured, subscribeAuth, ensureMdiAdmin, mdiDataRequest, startMdiAdminIdleTimeout } from './firebase-client.js?v=20261121-1';
const $ = selector => document.querySelector(selector);
const gate = $('#adminGate');
const content = $('#adminContent');
const list = $('#auditList');
let entries = [];
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
function showGate(message, error = false) { gate.hidden = false; gate.textContent = message; gate.classList.toggle('is-error', error); content.hidden = true; }
function render() {
  const filter = $('#actionFilter').value;
  const selected = entries.filter(row => filter === 'all' || row.entity === filter);
  if (!selected.length) { list.innerHTML = '<p class="admin-empty">No activity is recorded here yet.</p>'; return; }
  list.innerHTML = selected.map(row => `<article class="admin-event-row"><div><strong>${esc(row.action || 'change')} · ${esc(row.entity || 'item')}</strong><small>${esc(row.actorEmail || 'MDI admin')}</small></div><div><small>RECORD</small><span>${esc(row.entityId || '—')}</span></div><div><small>DETAILS</small><span>${esc(Object.entries(row.details || {}).map(([key, value]) => `${key}: ${value}`).join(' · ') || '—')}</span></div><div><small>TIME</small><span>${esc(new Date(Number(row.at) || 0).toLocaleString())}</span></div></article>`).join('');
}
async function load(user) {
  if (!await ensureMdiAdmin(user)) { showGate('This page could not be found.', true); return; }
  startMdiAdminIdleTimeout('admin-audit.html');
  try {
    const result = await mdiDataRequest('/api/admin/audit?limit=250');
    entries = result.entries || [];
    $('#auditCount').textContent = String(entries.length);
    $('#auditStatus').textContent = 'Sensitive startup contact details are not included.';
    $('#adminAccount').href = 'profile.html'; $('#adminAccount').textContent = 'My profile ↗';
    gate.hidden = true; content.hidden = false; render();
  } catch (error) { showGate(error.status === 404 || error.status === 403 ? 'This page could not be found.' : 'The audit log could not be loaded.', true); }
}
$('#actionFilter').addEventListener('change', render);
if (!firebaseConfigured) showGate('Firebase sign-in is not configured for this site.', true);
else subscribeAuth(user => { if (!user) { location.replace('login.html?next=admin-audit.html'); return; } load(user); });
