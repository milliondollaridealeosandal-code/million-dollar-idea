// Admin review of Founder Connect talent listings. The MDI backend checks admin access on every call.
import { firebaseConfigured, subscribeAuth, ensureMdiAdmin, startMdiAdminIdleTimeout, adminTalentAction } from './firebase-client.js?v=20261122-3';

const $ = selector => document.querySelector(selector);
const gate = $('#adminGate');
const content = $('#adminContent');
const dialog = $('#hideDialog');
const form = $('#hideForm');
let rows = [];
let selected = null;

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = value => value ? new Date(Number(value)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const link = (url, label) => { try { const u = new URL(url); return u.protocol === 'https:' ? `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer nofollow">${esc(label || u.hostname)} ↗</a>` : ''; } catch { return ''; } };
const EXPERIENCE = { student: 'Student', early: '0–2 years', mid: '3–6 years', senior: '7+ years' };
const AVAILABILITY = { 'full-time': 'Full-time', 'part-time': 'Part-time', weekends: 'Evenings & weekends', freelance: 'Project / freelance' };
const state = row => row.moderation?.status === 'hidden' ? (row.moderation.editedSince ? 'edited' : 'hidden') : row.listed ? 'visible' : 'off';
const stateLabel = { visible: ['listed', 'Visible'], hidden: ['hidden', 'Hidden by MDI'], edited: ['edited', 'Edited · review'], off: ['off', 'Turned off'] };

function showGate(message, isError = false) { gate.hidden = false; gate.textContent = message; gate.classList.toggle('is-error', isError); content.hidden = true; }
function toast(message) { const node = $('#adminToast'); node.textContent = message; node.classList.add('visible'); setTimeout(() => node.classList.remove('visible'), 3200); }

function counts() {
  $('#visibleCount').textContent = String(rows.filter(r => state(r) === 'visible').length);
  const hidden = rows.filter(r => r.moderation).length;
  const edited = rows.filter(r => state(r) === 'edited').length;
  $('#hiddenCount').textContent = `${hidden} hidden${edited ? ` · ${edited} edited since` : ''}`;
  $('#talentStatus').textContent = `${rows.length} listing${rows.length === 1 ? '' : 's'} in total`;
}

function render() {
  const search = $('#talentSearch').value.trim().toLowerCase();
  const filter = $('#talentFilter').value;
  const filtered = rows.filter(r => (filter === 'all' || state(r) === filter || (filter === 'hidden' && state(r) === 'edited'))
    && [r.displayName, r.username, r.headline, r.location, ...(r.skills || []), ...(r.areas || [])].some(v => String(v || '').toLowerCase().includes(search)));
  const list = $('#talentList');
  if (!filtered.length) { list.innerHTML = `<p class="admin-empty">${filter === 'edited' ? 'No hidden listings have been edited since.' : 'No listings match this view.'}</p>`; return; }
  list.innerHTML = filtered.map(r => {
    const s = state(r);
    const [pillClass, pillText] = stateLabel[s];
    const links = [link(r.portfolioUrl, 'Portfolio'), link(r.linkedinUrl, 'LinkedIn'), link(r.githubUrl, 'GitHub')].filter(Boolean).join('<br>') || '<span>No links</span>';
    return `<article class="admin-event-row startup-row talent-row">
      <div><strong>${esc(r.displayName)}</strong><small>@${esc(r.username)} · ${esc(r.headline)}</small><small>${esc((r.areas || []).join(' · '))}</small><div class="talent-skills">${(r.skills || []).map(k => `<span>${esc(k)}</span>`).join('')}</div></div>
      <div><small>EXPERIENCE</small><span>${esc(EXPERIENCE[r.experience] || r.experience || '—')}</span><small>TIME</small><span>${esc(AVAILABILITY[r.availability] || r.availability || '—')}</span><small>LOCATION</small><span>${esc(r.location || '—')}${r.remote ? ' · Remote OK' : ''}</span></div>
      <div><small>LINKS</small>${links}<small>STATUS</small><span class="status-pill status-${pillClass}">${esc(pillText)}</span><small>Updated ${esc(day(r.updatedAt))}</small></div>
      <div class="admin-row-actions">${r.moderation ? `<button class="admin-action publish" data-restore="${esc(r.uid)}">Restore</button>` : `<button class="admin-action danger-admin" data-hide="${esc(r.uid)}">Hide</button>`}</div>
      <p class="talent-about">${esc(r.about)}</p>
      ${r.moderation ? `<p class="talent-hidden-note">Hidden ${esc(day(r.moderation.hiddenAt))}: ${esc(r.moderation.reason)}${r.moderation.editedSince ? ' · The person has edited their listing since.' : ''}</p>` : ''}
    </article>`;
  }).join('');
}

async function load() {
  try {
    rows = (await adminTalentAction('list')).talent || [];
    gate.hidden = true; content.hidden = false;
    counts(); render();
  } catch (error) { showGate(error.status === 404 || error.status === 403 ? 'This page could not be found.' : 'Talent listings could not be loaded.', true); }
}

$('#talentSearch').addEventListener('input', render);
$('#talentFilter').addEventListener('change', render);
$('#talentList').addEventListener('click', async event => {
  const hide = event.target.closest('[data-hide]');
  const restore = event.target.closest('[data-restore]');
  if (hide) {
    selected = rows.find(r => r.uid === hide.dataset.hide);
    form.reset(); $('#hideStatus').textContent = '';
    $('#hideTitle').textContent = `Hide ${selected.displayName}'s listing?`;
    $('#hideDescription').textContent = `Founders will stop seeing @${selected.username} on Founder Connect. They'll get a notice with your reason and can edit their listing.`;
    dialog.showModal();
  }
  if (restore) {
    const row = rows.find(r => r.uid === restore.dataset.restore);
    if (!confirm(`Make ${row.displayName}'s listing visible to founders again?`)) return;
    restore.disabled = true;
    try { await adminTalentAction('restore', { uid: row.uid }); row.moderation = null; counts(); render(); toast('Listing restored.'); }
    catch (error) { restore.disabled = false; toast(error.message || 'Could not restore the listing.'); }
  }
});
dialog.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => dialog.close()));
form.addEventListener('submit', async event => {
  event.preventDefault();
  const reason = form.elements.reason.value.trim();
  if (reason.length < 5) { $('#hideStatus').textContent = 'Write a short reason (at least 5 characters).'; form.elements.reason.focus(); return; }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true; $('#hideStatus').textContent = 'Hiding…';
  try {
    const result = await adminTalentAction('hide', { uid: selected.uid, reason });
    selected.moderation = result.moderation;
    dialog.close(); counts(); render(); toast('Listing hidden. The person has been notified.');
  } catch (error) { $('#hideStatus').textContent = error.message || 'Could not hide the listing.'; }
  finally { button.disabled = false; }
});

if (!firebaseConfigured) showGate('Firebase sign-in is not configured for this site.', true);
else subscribeAuth(async user => {
  if (!user) { location.replace('login.html?next=admin-talent.html'); return; }
  $('#adminAccount').href = 'profile.html'; $('#adminAccount').textContent = 'My profile ↗';
  if (!await ensureMdiAdmin(user)) { showGate('This page could not be found.', true); return; }
  startMdiAdminIdleTimeout('admin-talent.html');
  load();
});
