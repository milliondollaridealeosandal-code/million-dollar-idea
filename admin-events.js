import { firebaseConfigured, subscribeAuth, ensureMdiAdmin, mdiDataRequest, reauthenticateMdiAdmin, adminSignsInWithPassword, uploadAdminEventCover, startMdiAdminIdleTimeout } from './firebase-client.js?v=20261122-2';

const $ = selector => document.querySelector(selector);
const list = $('#adminEventList');
const status = $('#adminStatus');
const editor = $('#editorPanel');
const form = $('#eventForm');
const planRows = $('#planRows');
const gate = $('#adminGate');
const content = $('#adminContent');
const broadcastDialog = $('#broadcastDialog');
const broadcastForm = $('#broadcastForm');
let user = null;
let events = [];
let toastTimer;
let broadcastEvent = null;

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = amount => `₹${Number(amount || 0).toLocaleString('en-IN')}`;
const modeLabel = { online: 'Online', offline: 'Offline', hybrid: 'Hybrid' };
const paymentLabel = { paid: 'Paid', free: 'Free' };

function showGate(message, error = false) { gate.hidden = false; gate.textContent = message; gate.classList.toggle('is-error', error); content.hidden = true; }
function grantAdmin() { gate.hidden = true; content.hidden = false; }
function toast(message, error = false) { const el = $('#adminToast'); el.textContent = message; el.classList.toggle('error', error); el.classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('visible'), 4500); }
async function api(path, method = 'GET', body) { if (!user) throw new Error('Sign in with your MDI admin account.'); return mdiDataRequest(path, method, body); }
function fmt(date, zone) { try { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: zone }).format(new Date(date)); } catch { return date; } }
function fmtDay(date, zone) { try { return new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeZone: zone }).format(new Date(date)); } catch { return date; } }
function fmtTime(date, zone) { try { return new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: zone }).format(new Date(date)); } catch { return date; } }
const pad = n => String(n).padStart(2, '0');
function localParts(value) { if (!value) return { date: '', time: '' }; const d = new Date(value); return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; }
function toLocalInput(value) { if (!value) return ''; const p = localParts(value); return `${p.date}T${p.time}`; }

async function load() {
  status.textContent = 'Loading events…';
  try {
    const result = await api('/api/admin/events');
    grantAdmin();
    events = result.events || [];
    $('#publishedCount').textContent = String(events.filter(e => e.status === 'published').length).padStart(2, '0');
    render();
    status.textContent = `${events.length} event${events.length === 1 ? '' : 's'} · ${events.filter(e => e.status === 'draft').length} draft`;
  } catch (error) {
    if (error.status === 401) { location.href = `login.html?next=${encodeURIComponent('admin-events.html')}`; return; }
    showGate(error.status === 404 || error.status === 403 ? 'This page could not be found.' : 'Admin data could not be loaded. Try again later.', true);
  }
}

function planSummary(event) {
  const plans = Array.isArray(event.plans) && event.plans.length ? event.plans : [{ name: 'General entry', priceInr: 0 }];
  return plans.map(plan => `${plan.name} · ${Number(plan.priceInr) ? inr(plan.priceInr) : 'Free'}`).join('<br>');
}

function render() {
  if (!events.length) { list.innerHTML = '<p class="admin-empty">No events yet. Create one to start your calendar.</p>'; return; }
  list.innerHTML = events.map(e => {
    const live = e.status === 'published';
    const ended = Date.parse(e.endDatetime) <= Date.now();
    return `<article class="admin-event-row"><div><strong>${esc(e.title)}</strong><small>${esc(modeLabel[e.eventType] || e.eventType)} · ${esc(e.category)}</small></div><div><small>DATE</small><span>${esc(fmt(e.startDatetime, e.timezone))}</span></div><div><small>PLANS</small><span class="plan-summary">${planSummary(e)}</span></div><div><small>REGISTERED</small><span>${esc(e.registrationCount)}${e.capacity ? ` / ${esc(e.capacity)}` : ''}</span></div><div class="admin-row-actions"><span class="status-pill status-${esc(e.status)}">${esc(e.status)}</span><a class="admin-action publish dash-link" href="admin-event-dashboard.html?id=${encodeURIComponent(e.id)}">Dashboard</a>${live ? `<a class="admin-action" href="admin-event-checkin.html?id=${encodeURIComponent(e.id)}">Check-in</a>` : ''}<button class="admin-action" data-edit="${esc(e.id)}">Edit</button><button class="admin-action" data-registrations="${esc(e.id)}">Registrants</button>${live || e.status === 'cancelled' ? `<button class="admin-action publish" data-broadcast="${esc(e.id)}">Email registrants</button>` : ''}${e.status === 'draft' ? `<button class="admin-action publish" data-publish="${esc(e.id)}">Publish</button><button class="admin-action" data-delete="${esc(e.id)}">Delete draft</button>` : ''}${live ? `<button class="admin-action danger-admin" data-cancel="${esc(e.id)}">Cancel event</button>${ended ? `<button class="admin-action" data-complete="${esc(e.id)}">Mark complete</button>` : ''}` : ''}</div><div class="admin-registrations" id="attendees-${esc(e.id)}" hidden></div></article>`;
  }).join('');
}

// ---- Ticket / subscription plans ----
function addPlanRow(plan = {}) {
  const row = document.createElement('div');
  row.className = 'plan-row';
  row.dataset.planId = plan.id || '';
  row.innerHTML = `<label>Plan name<input data-plan="name" required maxlength="60" placeholder="General pass" value="${esc(plan.name || '')}"></label><label>Price (₹)<input data-plan="priceInr" type="number" min="0" max="500000" step="1" inputmode="numeric" required placeholder="0" value="${esc(plan.priceInr ?? '')}"></label><label class="plan-desc">What's included<input data-plan="description" maxlength="200" placeholder="Entry, lunch and networking" value="${esc(plan.description || '')}"></label><button type="button" class="plan-remove" aria-label="Remove this plan">×</button>`;
  planRows.append(row);
  syncPlanButtons();
  return row;
}
function syncPlanButtons() {
  const rows = [...planRows.children];
  rows.forEach(row => { row.querySelector('.plan-remove').disabled = rows.length === 1; });
  $('#addPlan').disabled = rows.length >= 10;
}
function readPlans() {
  return [...planRows.children].map(row => ({
    id: row.dataset.planId,
    name: row.querySelector('[data-plan="name"]').value.trim(),
    priceInr: Number(row.querySelector('[data-plan="priceInr"]').value || 0),
    description: row.querySelector('[data-plan="description"]').value.trim(),
  }));
}
$('#addPlan').addEventListener('click', () => addPlanRow().querySelector('input').focus());
planRows.addEventListener('click', event => { const button = event.target.closest('.plan-remove'); if (button && planRows.children.length > 1) { button.closest('.plan-row').remove(); syncPlanButtons(); } });

function syncModeFields() {
  const mode = form.elements.eventType.value;
  form.querySelectorAll('[data-mode]').forEach(label => { label.hidden = !(mode === 'hybrid' || label.dataset.mode === mode); });
}
form.elements.eventType.addEventListener('change', syncModeFields);

function showEditor(event) {
  form.reset();
  form.elements.slug.dataset.manual = '';
  form.elements.id.value = event?.id || '';
  form.elements.coverPath.value = event?.coverPath || '';
  form.elements.status.value = event?.status || 'draft';
  form.elements.timezone.value = event?.timezone || 'Asia/Kolkata';
  $('#editorTitle').textContent = event ? 'Edit event' : 'Create event';
  planRows.innerHTML = '';
  (Array.isArray(event?.plans) && event.plans.length ? event.plans : [{ name: 'General entry', priceInr: 0 }]).forEach(addPlanRow);
  if (event) {
    form.elements.slug.dataset.manual = 'true';
    for (const key of ['title', 'slug', 'shortDescription', 'fullDescription', 'eventType', 'category', 'venueName', 'venueAddress', 'googleMapsUrl', 'googleMeetUrl', 'hostName', 'agenda', 'instructions', 'contactName', 'contactEmail', 'contactPhone']) {
      if (form.elements[key]) form.elements[key].value = event[key] ?? '';
    }
    form.elements.capacity.value = event.capacity ?? '';
    form.elements.autoEmails.checked = event.autoEmails !== false;
    const start = localParts(event.startDatetime);
    form.elements.eventDate.value = start.date;
    form.elements.startTime.value = start.time;
    form.elements.endTime.value = localParts(event.endDatetime).time;
    form.elements.registrationDeadline.value = toLocalInput(event.registrationDeadline);
  }
  syncModeFields();
  editor.hidden = false;
  editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function payload() {
  const data = Object.fromEntries(new FormData(form).entries());
  for (const key of ['coverFile', 'eventDate', 'startTime', 'endTime']) delete data[key];
  const start = new Date(`${form.elements.eventDate.value}T${form.elements.startTime.value}`);
  const end = new Date(`${form.elements.eventDate.value}T${form.elements.endTime.value}`);
  if (end <= start) end.setDate(end.getDate() + 1);
  data.startDatetime = start.toISOString();
  data.endDatetime = end.toISOString();
  data.registrationDeadline = data.registrationDeadline ? new Date(data.registrationDeadline).toISOString() : '';
  data.capacity = data.capacity ? Number(data.capacity) : null;
  data.autoEmails = form.elements.autoEmails.checked;
  data.plans = readPlans();
  data.registrationUrl = '';
  return data;
}

function formProblem() {
  if (!form.reportValidity()) return 'Fill in the highlighted fields.';
  const plans = readPlans();
  if (plans.some(plan => plan.name.length < 2)) return 'Give every plan a name.';
  if (plans.some(plan => !Number.isInteger(plan.priceInr) || plan.priceInr < 0)) return 'Plan prices must be whole rupees (₹0 for free).';
  return '';
}

async function save(publish = false) {
  const problem = formProblem();
  if (problem) { $('#formStatus').textContent = problem; return; }
  const button = $('#eventForm button[type=submit]');
  button.disabled = true;
  $('#formStatus').textContent = 'Saving…';
  const data = payload();
  try {
    const cover = form.elements.coverFile.files?.[0];
    if (cover) { $('#formStatus').textContent = 'Uploading cover image…'; data.coverPath = await uploadAdminEventCover(cover); }
    let saved = data.id ? await api(`/api/admin/events/${encodeURIComponent(data.id)}`, 'PUT', data) : await api('/api/admin/events', 'POST', data);
    if (publish && saved.event.status === 'draft') saved = { ...saved, ...(await api(`/api/admin/events/${encodeURIComponent(saved.event.id)}/publish`, 'POST', {})) };
    $('#formStatus').textContent = 'Saved.';
    toast(publish ? 'Event published.' : 'Event saved.');
    editor.hidden = true;
    await load();
    if (saved.timeChanged) {
      const before = saved.previousStart;
      const after = saved.event.startDatetime;
      const preset = localParts(before).date !== localParts(after).date ? 'date_change' : 'time_change';
      openBroadcast(saved.event, preset, 'The time changed, so registrants got an in-app notice. Send them an email too:');
    }
  } catch (error) {
    $('#formStatus').textContent = error.message;
    toast(error.message, true);
  } finally { button.disabled = false; }
}

// ---- Email registrants ----
function templates(event) {
  const when = `${fmtDay(event.startDatetime, event.timezone)}, ${fmtTime(event.startDatetime, event.timezone)} – ${fmtTime(event.endDatetime, event.timezone)}`;
  return {
    date_change: { subject: `New date: ${event.title}`, message: `${event.title} has moved to a new date.\n\nNew date and time: ${when}\n\nYour registration and ticket stay valid, so you don't need to do anything. If the new date doesn't work for you, reply to the organiser using the contact details below.` },
    time_change: { subject: `New time: ${event.title}`, message: `The time for ${event.title} has changed.\n\nNew time: ${when}\n\nYour registration stays valid. See you there!` },
    cancelled: { subject: `Cancelled: ${event.title}`, message: `We're sorry, but ${event.title} (${when}) has been cancelled.\n\nIf you paid for a ticket, the organiser will contact you about your refund. Thank you for understanding.` },
    custom: { subject: `Update: ${event.title}`, message: '' },
  };
}
function applyPreset() {
  const preset = broadcastForm.elements.preset.value;
  const template = templates(broadcastEvent)[preset];
  broadcastForm.elements.subject.value = template.subject;
  broadcastForm.elements.message.value = template.message;
  $('#alsoCancelWrap').hidden = !(preset === 'cancelled' && broadcastEvent.status !== 'cancelled');
}
function openBroadcast(event, preset = 'date_change', lead = '') {
  broadcastEvent = event;
  broadcastForm.reset();
  broadcastForm.elements.preset.value = preset;
  $('#broadcastPasswordWrap').hidden = true;
  delete $('#broadcastPasswordWrap').dataset.google;
  $('#broadcastStatus').textContent = '';
  $('#broadcastDescription').textContent = `${lead ? lead + ' ' : ''}Goes to all ${event.registrationCount || 0} people registered for “${event.title}”, by email and as an in-app notification. Pick a ready-made message or write your own.`;
  applyPreset();
  broadcastDialog.showModal();
  broadcastForm.elements.message.focus();
}
broadcastForm.addEventListener('change', event => { if (event.target.name === 'preset') applyPreset(); });
broadcastDialog.addEventListener('click', event => { if (event.target.closest('[data-close-broadcast]')) broadcastDialog.close(); });
broadcastForm.addEventListener('submit', async event => {
  event.preventDefault();
  const statusNode = $('#broadcastStatus');
  const elements = broadcastForm.elements;
  if (elements.subject.value.trim().length < 3 || elements.message.value.trim().length < 10) { statusNode.textContent = 'Add a subject and a message of at least 10 characters.'; return; }
  const button = $('#sendBroadcast');
  button.disabled = true;
  try {
    if (!$('#broadcastPasswordWrap').hidden) {
      if (!elements.password.value) { statusNode.textContent = 'Enter your admin password to send.'; elements.password.focus(); return; }
      statusNode.textContent = 'Confirming it’s you…';
      await reauthenticateMdiAdmin(elements.password.value);
    } else if ($('#broadcastPasswordWrap').dataset.google) {
      await reauthenticateMdiAdmin('');
      delete $('#broadcastPasswordWrap').dataset.google;
    }
    statusNode.textContent = 'Sending…';
    const result = await api(`/api/admin/events/${encodeURIComponent(broadcastEvent.id)}/broadcast`, 'POST', {
      preset: elements.preset.value, subject: elements.subject.value.trim(), message: elements.message.value.trim(),
      alsoCancel: elements.preset.value === 'cancelled' && !$('#alsoCancelWrap').hidden && elements.alsoCancel.checked,
    });
    broadcastDialog.close();
    toast(!result.recipients ? 'No one is registered yet, so no email was sent.' : result.emailConfigured ? `Sent to ${result.delivered} of ${result.recipients} registrants.` : `In-app notice sent to ${result.recipients}. Email is not set up yet (RESEND_API_KEY).`, !result.emailConfigured && result.recipients > 0);
    await load();
  } catch (error) {
    if (error.status === 401 && !adminSignsInWithPassword()) { $('#broadcastPasswordWrap').dataset.google = '1'; statusNode.textContent = 'For safety, click Send again and confirm with your Google account.'; }
    else if (error.status === 401) { $('#broadcastPasswordWrap').hidden = false; statusNode.textContent = 'For safety, re-enter your admin password to send this.'; elements.password.focus(); }
    else statusNode.textContent = error.message;
  } finally { button.disabled = false; }
});

// ---- Registrants ----
function exportCsv(rows, title) {
  const columns = [['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['stage', 'Startup stage'], ['ideaSummary', 'Idea'], ['planName', 'Plan'], ['amountInr', 'Amount (INR)'], ['paymentStatus', 'Payment'], ['paymentId', 'Razorpay payment ID'], ['registeredAt', 'Registered']];
  const quote = value => { let text = String(value ?? ''); if (/^[=+@-]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"', '""')}"`; };
  const csv = [columns.map(([, label]) => label).join(','), ...rows.map(row => columns.map(([key]) => quote(key === 'registeredAt' ? new Date(row[key]).toISOString() : row[key])).join(','))].join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-registrants.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function showRegistrants(id, box) {
  if (!box.hidden) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = '<p class="admin-muted">Loading registrants…</p>';
  const event = events.find(row => row.id === id);
  const result = await api(`/api/admin/events/${encodeURIComponent(id)}/registrations`);
  const rows = (result.registrations || []).sort((a, b) => b.registeredAt - a.registeredAt);
  const issues = result.paymentIssues || [];
  const history = result.broadcasts || [];
  box.innerHTML = `<div class="admin-board-head"><strong>Registrants · ${rows.length} · ${esc(inr(result.revenueInr))} collected</strong><span class="admin-row-actions">${rows.length ? '<button class="admin-action" data-export="1">Export CSV</button>' : ''}</span></div>
    ${issues.length ? `<div class="admin-alert"><strong>${issues.length} paid but not seated (event was full)</strong> — refund these in the Razorpay dashboard: ${issues.map(item => `${esc(item.name)} · ${esc(item.email)} · ${esc(inr(item.amountInr))} · ${esc(item.paymentId)}`).join('; ')}</div>` : ''}
    ${rows.length ? `<div class="table-scroll"><table class="registration-table"><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Stage / idea</th><th>Plan</th><th>Payment</th><th>Registered</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.name)}</td><td>${esc(r.email)}</td><td>${esc(r.phone || '—')}</td><td>${esc(r.stage || '—')}${r.ideaSummary ? `<small>${esc(r.ideaSummary)}</small>` : ''}</td><td>${esc(r.planName)}</td><td><span class="pay-pill pay-${esc(r.paymentStatus)}">${esc(paymentLabel[r.paymentStatus] || r.paymentStatus)}${r.amountInr ? ` · ${esc(inr(r.amountInr))}` : ''}</span>${r.paymentId ? `<small>${esc(r.paymentId)}</small>` : ''}</td><td>${esc(new Date(r.registeredAt).toLocaleString())}</td></tr>`).join('')}</tbody></table></div>` : '<p class="admin-muted">No registrations yet.</p>'}
    ${history.length ? `<details class="broadcast-history"><summary>Messages sent · ${history.length}</summary><ul>${history.map(item => `<li><strong>${esc(item.subject)}</strong><small>${esc(new Date(item.sentAt).toLocaleString())} · ${esc(item.sentBy)} · emailed ${esc(item.delivered)} of ${esc(item.recipients)}</small></li>`).join('')}</ul></details>` : ''}`;
  box.querySelector('[data-export]')?.addEventListener('click', () => exportCsv(rows, event?.title || 'event'));
}

async function confirmRecentAdminAction(message) {
  if (!confirm(message)) return false;
  if (!adminSignsInWithPassword()) { await reauthenticateMdiAdmin(''); return true; }
  const password = prompt('Re-enter your MDI admin password to continue.');
  if (password === null) return false;
  await reauthenticateMdiAdmin(password);
  return true;
}

$('#newEventButton').addEventListener('click', () => showEditor(null));
$('#closeEditor').addEventListener('click', () => { editor.hidden = true; });
form.addEventListener('submit', event => { event.preventDefault(); save(false); });
$('#saveAndPublish').addEventListener('click', () => save(true));
form.elements.title.addEventListener('input', () => { if (!form.elements.slug.dataset.manual) form.elements.slug.value = form.elements.title.value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); });
form.elements.slug.addEventListener('input', () => { form.elements.slug.dataset.manual = 'true'; });

list.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.dataset.export) return;
  const id = button.dataset.edit || button.dataset.publish || button.dataset.cancel || button.dataset.complete || button.dataset.delete || button.dataset.registrations || button.dataset.broadcast;
  const item = events.find(row => row.id === id);
  if (!item) return;
  try {
    if (button.dataset.edit) showEditor(item);
    else if (button.dataset.broadcast) openBroadcast(item, item.status === 'cancelled' ? 'cancelled' : 'date_change');
    else if (button.dataset.cancel) openBroadcast(item, 'cancelled', 'Cancelling tells everyone who registered.');
    else if (button.dataset.publish) { await api(`/api/admin/events/${encodeURIComponent(id)}/publish`, 'POST', {}); toast('Event published.'); await load(); }
    else if (button.dataset.complete) { await api(`/api/admin/events/${encodeURIComponent(id)}/complete`, 'POST', {}); toast('Event marked complete.'); await load(); }
    else if (button.dataset.delete) { if (!await confirmRecentAdminAction(`Delete draft “${item.title}”? This cannot be undone.`)) return; await api(`/api/admin/events/${encodeURIComponent(id)}`, 'DELETE'); toast('Draft deleted.'); await load(); }
    else if (button.dataset.registrations) await showRegistrants(id, $(`#attendees-${CSS.escape(id)}`));
  } catch (error) { toast(error.message, true); }
});

if (firebaseConfigured) subscribeAuth(async authUser => {
  user = authUser;
  if (!user) { showGate('Sign in to continue.'); location.replace(`login.html?next=${encodeURIComponent('admin-events.html')}`); return; }
  $('#adminAccount').href = 'profile.html';
  $('#adminAccount').textContent = 'My profile ↗';
  showGate('Checking MDI admin access…');
  if (!await ensureMdiAdmin(user)) { showGate('This page could not be found.', true); return; }
  startMdiAdminIdleTimeout('admin-events.html');
  load();
});
else showGate('Firebase authentication is not configured.', true);
