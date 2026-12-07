import { firebaseConfigured, subscribeAuth, ensureMdiAdmin, mdiDataRequest, reauthenticateMdiAdmin, adminSignsInWithPassword, startMdiAdminIdleTimeout } from './firebase-client.js?v=20261122-2';

const $ = selector => document.querySelector(selector);
const eventId = new URLSearchParams(location.search).get('id') || '';
const gate = $('#adminGate');
const content = $('#adminContent');
const tooltip = $('#dashTooltip');
let data = null;
let pendingRefund = null;
let pendingDecision = 'refunded';
let toastTimer;

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = amount => `₹${Number(amount || 0).toLocaleString('en-IN')}`;
const num = value => Number(value || 0).toLocaleString('en-IN');
const pct = (part, whole) => whole ? `${Math.round((part / whole) * 100)}%` : '—';
const when = value => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const modes = { online: 'Online', offline: 'In person', hybrid: 'Hybrid' };

function showGate(message, error = false) { gate.hidden = false; gate.textContent = message; gate.classList.toggle('is-error', error); content.hidden = true; }
function toast(message, error = false) { const el = $('#adminToast'); el.textContent = message; el.classList.toggle('error', error); el.classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('visible'), 4500); }

function renderHead(event) {
  document.title = `${event.title} · Dashboard | MILLION DOLLAR IDEA`;
  $('#dashTitle').textContent = event.title;
  const start = new Date(event.startDatetime);
  $('#dashMeta').innerHTML = `<span class="status-pill status-${esc(event.status)}">${esc(event.status)}</span> ${esc(new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short', timeZone: event.timezone || 'Asia/Kolkata' }).format(start))} · ${esc(modes[event.eventType] || event.eventType)}${event.venueName && event.eventType !== 'online' ? ` · ${esc(event.venueName)}` : ''}`;
  $('#dashPublicLink').href = `events.html?event=${encodeURIComponent(event.slug)}`;
  $('#dashCheckinLink').href = `admin-event-checkin.html?id=${encodeURIComponent(eventId)}`;
}

function renderKpis(t) {
  const seats = t.capacity ? `${num(t.seatsTaken)} / ${num(t.capacity)}` : num(t.seatsTaken);
  const tiles = [
    ['Opened', num(t.views), `${num(t.uniqueVisitors)} unique visitors`],
    ['Signed in', num(t.signedInViewers), `${pct(t.signedInViewers, t.uniqueVisitors)} of unique visitors`],
    ['Registered', num(t.registrations), `${num(t.free)} free · ${num(t.paid)} paid`],
    ['Paid', num(t.paid), `${inr(t.revenueInr)} collected`],
    ['Refund requests', num(t.refundsRequested), `${num(t.refundsApproved)} refunded (${inr(t.refundedInr)}) · ${num(t.refundsDeclined)} declined`, t.refundsRequested > 0],
    ['Seats taken', seats, t.capacity ? `${num(Math.max(0, t.capacity - t.seatsTaken))} left` : 'No seat limit'],
    ['Checked in', num(t.checkedIn), `${pct(t.checkedIn, t.registrations)} of registered`],
  ];
  $('#dashKpis').innerHTML = tiles.map(([label, value, sub, alert]) => `<article class="dash-kpi${alert ? ' is-alert' : ''}"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(sub)}</small></article>`).join('')
    + (t.paidNotSeated ? `<article class="dash-kpi is-alert dash-kpi-wide"><span>Paid but not seated</span><strong>${num(t.paidNotSeated)}</strong><small>The event filled up while they paid. Refund them in Razorpay.</small></article>` : '');
}

function renderFunnel(t) {
  const steps = [
    ['Opened the event', t.uniqueVisitors, 'unique visitors'],
    ['Signed in', t.signedInViewers, 'MDI accounts'],
    ['Registered', t.registrations, `${num(t.free)} free · ${num(t.paid)} paid`],
    ['Paid', t.paid, `${inr(t.revenueInr)} · ${num(t.checkoutsStarted)} started checkout, ${num(t.checkoutsAbandoned)} didn't finish`],
  ];
  const max = Math.max(1, ...steps.map(step => Number(step[1]) || 0));
  $('#dashFunnel').innerHTML = `<ol class="funnel-list">${steps.map(([label, value, note], index) => {
    const previous = index ? Number(steps[index - 1][1]) || 0 : 0;
    const conversion = index && previous ? `${pct(value, previous)} of ${steps[index - 1][0].toLowerCase()}` : '';
    return `<li class="funnel-row" tabindex="0" data-tip="${esc(`${label}: ${num(value)} · ${note}${conversion ? ' · ' + conversion : ''}`)}"><span class="funnel-label">${esc(label)}<small>${esc(note)}</small></span><span class="funnel-track"><span class="funnel-bar" style="width:${Math.max(value ? 2 : 0, (Number(value) / max) * 100).toFixed(1)}%"></span></span><span class="funnel-value">${esc(num(value))}<small>${esc(conversion || ' ')}</small></span></li>`;
  }).join('')}</ol>`;
}

function renderDaily(rows) {
  const node = $('#dashDaily');
  if (!rows.length) { node.innerHTML = '<p class="admin-muted">No opens or registrations yet.</p>'; return; }
  const max = Math.max(1, ...rows.map(row => row.registrations));
  const labelEvery = Math.ceil(rows.length / 8);
  const fmt = day => new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  node.innerHTML = `<div class="daily-chart" role="img" aria-label="Registrations per day: ${esc(rows.map(row => `${fmt(row.day)} ${row.registrations}`).join(', '))}">
    <div class="daily-axis"><span>${num(max)}</span><span>0</span></div>
    <div class="daily-bars">${rows.map((row, index) => `<div class="daily-col" tabindex="0" data-tip="${esc(`${fmt(row.day)}: ${num(row.registrations)} registered · ${num(row.views)} opens`)}"><span class="daily-bar" style="height:${((row.registrations / max) * 100).toFixed(1)}%"></span><small>${index % labelEvery === 0 ? esc(fmt(row.day)) : ''}</small></div>`).join('')}</div>
  </div>
  <details class="dash-table-toggle"><summary>Show as table</summary><table class="registration-table"><thead><tr><th>Day</th><th>Opens</th><th>Registered</th></tr></thead><tbody>${rows.slice().reverse().map(row => `<tr><td>${esc(fmt(row.day))}</td><td>${num(row.views)}</td><td>${num(row.registrations)}</td></tr>`).join('')}</tbody></table></details>`;
}

function renderPlans(plans, t) {
  const max = Math.max(1, ...plans.map(plan => plan.registrations));
  $('#dashPlans').innerHTML = `<table class="registration-table dash-plan-table"><thead><tr><th>Plan</th><th>Price</th><th>Tickets</th><th class="share-col">Share</th><th>Paid</th><th>Revenue</th><th>Refunded</th></tr></thead><tbody>${plans.map(plan => `<tr><td><strong>${esc(plan.name)}</strong></td><td>${plan.priceInr ? esc(inr(plan.priceInr)) : 'Free'}</td><td>${num(plan.registrations)}</td><td class="share-col"><span class="plan-share"><span style="width:${((plan.registrations / max) * 100).toFixed(1)}%"></span></span><small>${pct(plan.registrations, t.registrations)}</small></td><td>${num(plan.paid)}</td><td>${esc(inr(plan.revenueInr))}</td><td>${num(plan.refunded)}</td></tr>`).join('')}</tbody><tfoot><tr><td>Total</td><td></td><td>${num(t.registrations)}</td><td class="share-col"></td><td>${num(t.paid)}</td><td>${esc(inr(t.revenueInr))}</td><td>${num(t.refundsApproved)}</td></tr></tfoot></table>`;
}

function renderRefunds(rows) {
  const node = $('#dashRefunds');
  if (!rows.length) { node.innerHTML = '<p class="admin-muted">No refund requests for this event.</p>'; return; }
  const label = { requested: 'Waiting', processing: 'Refunding…', refunded: 'Refunded', declined: 'Declined' };
  node.innerHTML = `<div class="refund-list">${rows.map(row => `<article class="refund-row status-${esc(row.status)}"><div><strong>${esc(row.name)}</strong><small>${esc(row.email)} · ${esc(row.planName)} · ${esc(inr(row.amountInr))}</small><small>Payment ${esc(row.paymentId || '—')} · asked ${esc(when(row.requestedAt))}</small>${row.razorpayRefundId ? `<small>Razorpay refund ${esc(row.razorpayRefundId)} · ${esc(row.razorpayRefundStatus || 'pending')}</small>` : ''}</div><p>“${esc(row.reason)}”</p>${row.note ? `<p class="refund-note">Reply: ${esc(row.note)}</p>` : ''}<div class="admin-row-actions"><span class="pay-pill pay-${row.status === 'refunded' ? 'paid' : esc(row.status)}">${esc(label[row.status] || row.status)}</span>${row.status === 'requested' ? `<button class="admin-action publish" data-refund="${esc(row.uid)}" data-decision="refunded">Refund ${esc(inr(row.amountInr))} via Razorpay</button><button class="admin-action danger-admin" data-refund="${esc(row.uid)}" data-decision="declined">Decline</button>` : ''}</div></article>`).join('')}</div>`;
}

function filteredPeople() {
  const query = $('#peopleSearch').value.trim().toLowerCase();
  const filter = $('#peopleFilter').value;
  return (data?.registrations || []).filter(row => (filter === 'all' || (filter === 'paid' && row.paymentStatus === 'paid') || (filter === 'free' && row.paymentStatus !== 'paid') || (filter === 'refund' && row.refundStatus === 'requested') || (filter === 'present' && row.attendance === 'present') || (filter === 'absent' && row.attendance !== 'present'))
    && [row.name, row.email, row.phone, row.ticketCode].some(value => String(value || '').toLowerCase().includes(query)));
}

function renderPeople() {
  const rows = filteredPeople();
  $('#peopleCount').textContent = `${rows.length} of ${data.registrations.length} people`;
  $('#dashPeople').innerHTML = rows.length ? `<table class="registration-table"><thead><tr><th>Name</th><th>Ticket</th><th>Email</th><th>Phone</th><th>Stage</th><th>Plan</th><th>Payment</th><th>Registered</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.name)}</td><td><code>${esc(r.ticketCode || '—')}</code>${r.attendance === 'present' ? '<small class="checkin-flag">✓ Checked in</small>' : ''}</td><td>${esc(r.email)}</td><td>${esc(r.phone || '—')}</td><td>${esc(r.stage || '—')}</td><td>${esc(r.planName)}</td><td><span class="pay-pill pay-${esc(r.paymentStatus)}">${r.paymentStatus === 'paid' ? `Paid · ${esc(inr(r.amountInr))}` : 'Free'}</span>${r.refundStatus === 'requested' ? '<small class="refund-flag">Refund requested</small>' : ''}</td><td>${esc(when(r.registeredAt))}</td></tr>`).join('')}</tbody></table>` : '<p class="admin-muted">No one matches this view.</p>';
}

function exportCsv() {
  const rows = filteredPeople();
  const columns = [['name', 'Name'], ['ticketCode', 'Ticket code'], ['attendance', 'Attendance'], ['email', 'Email'], ['phone', 'Phone'], ['stage', 'Startup stage'], ['planName', 'Plan'], ['amountInr', 'Amount (INR)'], ['paymentStatus', 'Payment'], ['paymentId', 'Razorpay payment ID'], ['refundStatus', 'Refund'], ['registeredAt', 'Registered']];
  const quote = value => { let text = String(value ?? ''); if (/^[=+@-]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"', '""')}"`; };
  const csv = [columns.map(([, label]) => label).join(','), ...rows.map(row => columns.map(([key]) => quote(key === 'registeredAt' && row[key] ? new Date(row[key]).toISOString() : row[key])).join(','))].join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = `${(data.event.slug || 'event')}-people.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

// ---- Message everyone registered ----
const messageForm = $('#messageForm');
function fmtDay(value, zone) { try { return new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeZone: zone }).format(new Date(value)); } catch { return ''; } }
function fmtTime(value, zone) { try { return new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: zone }).format(new Date(value)); } catch { return ''; } }
function messageTemplates(event) {
  const zone = event.timezone || 'Asia/Kolkata';
  const when = `${fmtDay(event.startDatetime, zone)}, ${fmtTime(event.startDatetime, zone)} – ${fmtTime(event.endDatetime, zone)}`;
  const where = event.eventType === 'online' ? 'Online — the meeting link is on the event page.' : `${event.venueName || 'Venue on the event page'}${event.venueAddress ? `, ${event.venueAddress}` : ''}`;
  return {
    custom: { subject: `Update: ${event.title}`, message: '' },
    reminder: { subject: `Reminder: ${event.title} is coming up`, message: `A quick reminder that ${event.title} is coming up.\n\nWhen: ${when}\nWhere: ${where}\n\nSee you there!` },
    date_change: { subject: `New date: ${event.title}`, message: `${event.title} has moved to a new date.\n\nNew date and time: ${when}\n\nYour registration and ticket stay valid, so you don't need to do anything. If the new date doesn't work for you, reply using the contact details below.` },
    time_change: { subject: `New time: ${event.title}`, message: `The time for ${event.title} has changed.\n\nNew time: ${when}\n\nYour registration stays valid. See you there!` },
    cancelled: { subject: `Cancelled: ${event.title}`, message: `We're sorry, but ${event.title} (${when}) has been cancelled.\n\nIf you paid for a ticket, we'll contact you about your refund. Thank you for understanding.` },
  };
}
function applyMessagePreset() {
  if (!data?.event) return;
  const preset = messageForm.elements.preset.value;
  const template = messageTemplates(data.event)[preset];
  messageForm.elements.subject.value = template.subject;
  messageForm.elements.message.value = template.message;
  $('#messageCancelWrap').hidden = !(preset === 'cancelled' && data.event.status !== 'cancelled');
  $('#messageChars').textContent = String(messageForm.elements.message.value.length);
  if (!template.message) messageForm.elements.message.focus();
}
function renderMessageBox() {
  const count = (data.registrations || []).length;
  $('#messageCount').textContent = count
    ? `Sends one email to all ${count} registered ${count === 1 ? 'person' : 'people'}, members and guests, plus an in-app notice for members.`
    : 'No one has registered yet, so there is no one to message.';
  $('#messageSend').textContent = count ? `Send to ${count} ${count === 1 ? 'person' : 'people'}` : 'No one to send to';
  $('#messageSend').disabled = !count;
  if (!messageForm.elements.subject.value) applyMessagePreset();
  const history = data.broadcasts || [];
  $('#messageHistory').hidden = !history.length;
  $('#messageHistory summary').textContent = `Messages sent · ${history.length}`;
  $('#messageHistoryList').innerHTML = history.map(item => `<li><strong>${esc(item.subject)}</strong><small>${esc(when(item.sentAt))} · ${esc(item.sentBy)} · emailed ${esc(item.delivered)} of ${esc(item.recipients)}</small></li>`).join('');
}
messageForm.addEventListener('change', event => { if (event.target.name === 'preset') applyMessagePreset(); });
messageForm.elements.message.addEventListener('input', () => { $('#messageChars').textContent = String(messageForm.elements.message.value.length); });
messageForm.addEventListener('submit', async event => {
  event.preventDefault();
  const statusNode = $('#messageStatus');
  const els = messageForm.elements;
  const subject = els.subject.value.trim();
  const message = els.message.value.trim();
  if (subject.length < 3) { statusNode.textContent = 'Add a subject.'; els.subject.focus(); return; }
  if (message.length < 10) { statusNode.textContent = 'Write a message of at least 10 characters.'; els.message.focus(); return; }
  const count = (data.registrations || []).length;
  const passwordWrap = $('#messagePasswordWrap');
  if (passwordWrap.hidden && !passwordWrap.dataset.google && !confirm(`Send “${subject}” to ${count} ${count === 1 ? 'person' : 'people'}? This can't be unsent.`)) return;
  const button = $('#messageSend');
  button.disabled = true;
  try {
    if (!passwordWrap.hidden) {
      if (!els.password.value) { statusNode.textContent = 'Enter your admin password to send.'; els.password.focus(); return; }
      statusNode.textContent = 'Confirming it’s you…';
      await reauthenticateMdiAdmin(els.password.value);
    } else if (passwordWrap.dataset.google) {
      await reauthenticateMdiAdmin('');
      delete passwordWrap.dataset.google;
    }
    statusNode.textContent = 'Sending…';
    const preset = els.preset.value === 'reminder' ? 'custom' : els.preset.value;
    const result = await mdiDataRequest(`/api/admin/events/${encodeURIComponent(eventId)}/broadcast`, 'POST', {
      preset, subject, message, alsoCancel: preset === 'cancelled' && !$('#messageCancelWrap').hidden && els.alsoCancel.checked,
    });
    passwordWrap.hidden = true;
    els.password.value = '';
    statusNode.textContent = '';
    toast(!result.recipients ? 'No one is registered yet, so nothing was sent.' : result.emailConfigured ? `Sent to ${result.delivered} of ${result.recipients} people.` : `In-app notice sent to ${result.recipients}. Email isn't set up on the backend.`, !result.emailConfigured && result.recipients > 0);
    els.subject.value = '';
    els.preset.value = 'custom';
    await load();
  } catch (error) {
    if (error.status === 401 && !adminSignsInWithPassword()) { passwordWrap.dataset.google = '1'; statusNode.textContent = 'For safety, click Send again and confirm with your Google account.'; }
    else if (error.status === 401) { passwordWrap.hidden = false; statusNode.textContent = 'For safety, re-enter your admin password to send this.'; els.password.focus(); }
    else statusNode.textContent = error.message;
  } finally { button.disabled = !(data.registrations || []).length; }
});

async function load() {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(eventId)) { showGate('Choose an event from the events list.', true); return; }
  $('#dashStatus').textContent = 'Loading numbers…';
  try {
    data = await mdiDataRequest(`/api/admin/events/${encodeURIComponent(eventId)}/stats`);
    gate.hidden = true; content.hidden = false;
    renderHead(data.event);
    renderKpis(data.totals);
    renderFunnel(data.totals);
    renderDaily(data.daily || []);
    renderPlans(data.plans || [], data.totals);
    renderRefunds(data.refunds || []);
    renderPeople();
    renderMessageBox();
    $('#dashStatus').textContent = `Updated ${new Date().toLocaleTimeString(undefined, { timeStyle: 'short' })}`;
  } catch (error) {
    if (error.status === 401) { location.href = `login.html?next=admin-events.html`; return; }
    showGate(error.status === 404 || error.status === 403 ? 'This event could not be found.' : 'The dashboard could not be loaded. Try again.', true);
  }
}

// Tooltip for funnel rows and daily bars (mouse and keyboard focus).
function showTip(target) {
  const tip = target?.closest?.('[data-tip]');
  if (!tip) { tooltip.hidden = true; return; }
  tooltip.textContent = tip.dataset.tip;
  tooltip.hidden = false;
  const rect = tip.getBoundingClientRect();
  const left = Math.min(window.innerWidth - tooltip.offsetWidth - 8, Math.max(8, rect.left + rect.width / 2 - tooltip.offsetWidth / 2));
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${Math.max(8, rect.top - tooltip.offsetHeight - 8)}px`;
}
content.addEventListener('pointerover', event => showTip(event.target));
content.addEventListener('pointerleave', () => { tooltip.hidden = true; });
content.addEventListener('focusin', event => showTip(event.target));
content.addEventListener('focusout', () => { tooltip.hidden = true; });
window.addEventListener('scroll', () => { tooltip.hidden = true; }, { passive: true });

// Refund decisions
const refundDialog = $('#refundDialog');
const refundForm = $('#refundDecisionForm');
content.addEventListener('click', event => {
  const button = event.target.closest('[data-refund]');
  if (!button) return;
  pendingRefund = data.refunds.find(row => row.uid === button.dataset.refund);
  pendingDecision = button.dataset.decision;
  if (!pendingRefund) return;
  refundForm.reset();
  $('#refundPasswordWrap').hidden = true;
  delete $('#refundPasswordWrap').dataset.google;
  $('#refundDialogStatus').textContent = '';
  $('#refundDialogTitle').textContent = pendingDecision === 'refunded' ? `Refund ${inr(pendingRefund.amountInr)} to ${pendingRefund.name}?` : 'Decline this refund?';
  $('#refundDialogCopy').textContent = pendingDecision === 'refunded'
    ? `This sends ${inr(pendingRefund.amountInr)} back through Razorpay right now (payment ${pendingRefund.paymentId || '—'}), frees their seat and emails them. Money usually reaches them in 5–7 working days. This can't be undone.`
    : `${pendingRefund.name} keeps their ticket and gets an email with your reason.`;
  $('#refundConfirm').textContent = pendingDecision === 'refunded' ? `Refund ${inr(pendingRefund.amountInr)}` : 'Decline refund';
  $('#refundConfirm').classList.toggle('danger-admin', pendingDecision === 'declined');
  refundDialog.showModal();
});
refundDialog.addEventListener('click', event => { if (event.target.closest('[data-close-refund]')) refundDialog.close(); });
refundForm.addEventListener('submit', async event => {
  event.preventDefault();
  const statusNode = $('#refundDialogStatus');
  const note = refundForm.elements.note.value.trim();
  if (pendingDecision === 'declined' && note.length < 5) { statusNode.textContent = 'Tell the attendee why it was declined.'; refundForm.elements.note.focus(); return; }
  const button = $('#refundConfirm');
  button.disabled = true;
  try {
    if (!$('#refundPasswordWrap').hidden) {
      if (!refundForm.elements.password.value) { statusNode.textContent = 'Enter your admin password.'; refundForm.elements.password.focus(); return; }
      await reauthenticateMdiAdmin(refundForm.elements.password.value);
    } else if ($('#refundPasswordWrap').dataset.google) {
      await reauthenticateMdiAdmin('');
      delete $('#refundPasswordWrap').dataset.google;
    }
    statusNode.textContent = 'Saving…';
    await mdiDataRequest(`/api/admin/events/${encodeURIComponent(eventId)}/refund-decision`, 'POST', { uid: pendingRefund.uid, decision: pendingDecision, note });
    refundDialog.close();
    toast(pendingDecision === 'refunded' ? 'Refund sent through Razorpay. The attendee was emailed.' : 'Refund declined. The attendee was emailed.');
    await load();
  } catch (error) {
    if (error.status === 401 && !adminSignsInWithPassword()) { $('#refundPasswordWrap').dataset.google = '1'; statusNode.textContent = 'For safety, click Confirm again and confirm with your Google account.'; }
    else if (error.status === 401) { $('#refundPasswordWrap').hidden = false; statusNode.textContent = 'For safety, re-enter your admin password.'; refundForm.elements.password.focus(); }
    else statusNode.textContent = error.message;
  } finally { button.disabled = false; }
});

$('#peopleSearch').addEventListener('input', renderPeople);
$('#peopleFilter').addEventListener('change', renderPeople);
$('#peopleExport').addEventListener('click', exportCsv);
$('#dashRefresh').addEventListener('click', load);

if (!firebaseConfigured) showGate('Firebase authentication is not configured.', true);
else subscribeAuth(async user => {
  if (!user) { location.replace('login.html?next=admin-events.html'); return; }
  $('#adminAccount').href = 'profile.html';
  $('#adminAccount').textContent = 'My profile ↗';
  if (!await ensureMdiAdmin(user)) { showGate('This page could not be found.', true); return; }
  startMdiAdminIdleTimeout('admin-events.html');
  load();
});
