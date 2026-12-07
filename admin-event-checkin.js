// Door check-in for one event. Every check-in is decided and recorded by the MDI backend.
import { firebaseConfigured, subscribeAuth, ensureMdiAdmin, mdiDataRequest, startMdiAdminIdleTimeout } from './firebase-client.js?v=20261122-2';

const $ = selector => document.querySelector(selector);
const eventId = new URLSearchParams(location.search).get('id') || '';
const gate = $('#adminGate');
const content = $('#adminContent');
let people = [];
let show = 'waiting';
let busy = false;
let toastTimer;

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const time = value => value ? new Date(value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
// A typed value counts as a ticket code when it matches a code on the list, or starts with MDI- (someone who registered after this page loaded).
const asCode = value => { const clean = value.replace(/\s+/g, '').toUpperCase(); return /^MDI-?[A-Z0-9]{6}$/.test(clean) ? clean.replace(/^MDI-?/, 'MDI-') : /^[A-Z0-9]{6}$/.test(clean) ? 'MDI-' + clean : ''; };
const isTicketCode = value => { const code = asCode(value); return Boolean(code) && (/^MDI/i.test(value.trim()) || people.some(p => p.ticketCode === code)); };

function showGate(message, error = false) { gate.hidden = false; gate.textContent = message; gate.classList.toggle('is-error', error); content.hidden = true; }
function toast(message, error = false) { const el = $('#adminToast'); el.textContent = message; el.classList.toggle('error', error); el.classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('visible'), 3500); }
function status(message, kind = '') { const el = $('#ciStatus'); el.textContent = message; el.className = `ci-status${kind ? ' is-' + kind : ''}`; }

function renderCounter() {
  const present = people.filter(p => p.attendance === 'present').length;
  $('#ciCount').textContent = String(present);
  $('#ciTotal').textContent = String(people.length);
  $('#ciBar').style.width = people.length ? `${(present / people.length) * 100}%` : '0%';
}

function matches(person, query) {
  if (!query) return true;
  const q = query.toLowerCase().replace(/\s+/g, ' ').trim();
  const code = (person.ticketCode || '').toLowerCase();
  return code.includes(q.replace(/\s+/g, '')) || code.replace('mdi-', '').includes(q) || [person.name, person.email, person.phone].some(v => String(v || '').toLowerCase().includes(q));
}

function renderList() {
  const query = $('#ciQuery').value.trim();
  const rows = people
    .filter(p => show === 'all' || (show === 'present' ? p.attendance === 'present' : p.attendance !== 'present'))
    .filter(p => matches(p, query))
    .sort((a, b) => show === 'present' ? b.checkedInAt - a.checkedInAt : a.name.localeCompare(b.name));
  $('#ciList').innerHTML = rows.length ? rows.map(p => {
    const inside = p.attendance === 'present';
    return `<li class="ci-person${inside ? ' is-present' : ''}">
      <div class="ci-person-main"><strong>${esc(p.name || 'No name')}</strong><small>${esc(p.ticketCode || 'No code')} · ${esc(p.planName)}${p.paymentStatus === 'paid' ? ' · Paid' : ' · Free'}</small><small>${esc(p.phone || p.email)}</small></div>
      ${inside
        ? `<div class="ci-person-done"><span>✓ In at ${esc(time(p.checkedInAt))}</span><button type="button" class="ci-undo" data-undo="${esc(p.key)}" aria-label="Undo check-in for ${esc(p.name)}">Undo</button></div>`
        : `<button type="button" class="ci-go" data-checkin="${esc(p.key)}" aria-label="Check in ${esc(p.name)}">Check in</button>`}
    </li>`;
  }).join('') : `<li class="ci-empty">${query ? 'No one matches that. Check the spelling or the code.' : show === 'present' ? 'No one is checked in yet.' : show === 'waiting' && people.length ? 'Everyone is checked in. 🎉' : 'No one has registered for this event yet.'}</li>`;
}

function applyResult(result) {
  const reg = result.registrant;
  const person = people.find(p => p.key === reg.key);
  if (person) Object.assign(person, reg);
  renderCounter();
  renderList();
  return reg;
}

async function checkIn(payload) {
  if (busy) return;
  busy = true;
  try {
    const result = await mdiDataRequest(`/api/admin/events/${encodeURIComponent(eventId)}/checkin`, { method: 'POST', data: payload });
    const reg = applyResult(result);
    if (payload.present === false) status(`Undone: ${reg.name} is no longer checked in.`);
    else if (result.alreadyCheckedIn) status(`${reg.name} was already checked in at ${time(reg.checkedInAt)}.`, 'warn');
    else { status(`✓ ${reg.name} is checked in. ${reg.planName}${reg.paymentStatus === 'paid' ? ', paid' : ''}.`, 'good'); navigator.vibrate?.(60); }
    return true;
  } catch (error) {
    status(error.message || 'Check-in failed. Try again.', 'error');
    return false;
  } finally { busy = false; }
}

async function load() {
  try {
    const result = await mdiDataRequest(`/api/admin/events/${encodeURIComponent(eventId)}/stats`);
    const event = result.event;
    document.title = `${event.title} · Check-in | MILLION DOLLAR IDEA`;
    $('#ciTitle').textContent = event.title;
    $('#ciMeta').textContent = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: event.timezone || 'Asia/Kolkata' }).format(new Date(event.startDatetime));
    $('#ciBack').href = `admin-event-dashboard.html?id=${encodeURIComponent(eventId)}`;
    people = (result.registrations || []).map(p => ({ ...p, checkedInAt: Number(p.checkedInAt) || 0 }));
    gate.hidden = true;
    content.hidden = false;
    renderCounter();
    renderList();
    $('#ciQuery').focus();
  } catch (error) { showGate(error.message || 'This event could not load.', true); }
}

$('#ciForm').addEventListener('submit', async event => {
  event.preventDefault();
  const query = $('#ciQuery').value.trim();
  if (!query) { $('#ciQuery').focus(); return; }
  if (isTicketCode(query)) {
    if (await checkIn({ ticketCode: asCode(query) })) { $('#ciQuery').value = ''; renderList(); }
    $('#ciQuery').focus();
    return;
  }
  const found = people.filter(p => p.attendance !== 'present' && matches(p, query));
  if (found.length === 1) { if (await checkIn({ key: found[0].key })) { $('#ciQuery').value = ''; renderList(); } }
  else status(found.length ? `${found.length} people match. Tap the right one below.` : 'No one waiting matches that.', found.length ? '' : 'error');
  $('#ciQuery').focus();
});
$('#ciQuery').addEventListener('input', renderList);
$('#ciList').addEventListener('click', event => {
  const go = event.target.closest('[data-checkin]');
  const undo = event.target.closest('[data-undo]');
  if (go) checkIn({ key: go.dataset.checkin });
  if (undo && confirm('Undo this check-in?')) checkIn({ key: undo.dataset.undo, present: false });
});
document.querySelectorAll('[data-show]').forEach(button => button.addEventListener('click', () => {
  show = button.dataset.show;
  document.querySelectorAll('[data-show]').forEach(other => other.setAttribute('aria-pressed', String(other === button)));
  renderList();
}));

if (!eventId) showGate('Open check-in from an event dashboard.', true);
else if (!firebaseConfigured) showGate('Firebase is not configured.', true);
else subscribeAuth(async user => {
  if (!user) { location.replace(`login.html?next=${encodeURIComponent(location.pathname.slice(1) + location.search)}`); return; }
  $('#adminAccount').href = 'profile.html';
  $('#adminAccount').textContent = 'My profile ↗';
  if (!await ensureMdiAdmin(user)) { showGate('This page could not be found.', true); return; }
  startMdiAdminIdleTimeout('admin-events.html');
  load();
});
