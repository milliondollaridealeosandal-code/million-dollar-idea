import { firebaseConfigured, subscribeAuth, mdiDataRequest, signOutUser } from './firebase-client.js?v=20261121-1';

const $ = selector => document.querySelector(selector);
const list = $('#ticketList');
const statusNode = $('#ticketStatus');
const dialog = $('#refundDialog');
const form = $('#refundForm');
let tickets = [];
let selected = null;
let toastTimer;

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = amount => `₹${Number(amount || 0).toLocaleString('en-IN')}`;
const fmtDate = (value, zone) => { try { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: zone || 'Asia/Kolkata' }).format(new Date(value)); } catch { return ''; } };
const shortDate = value => value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
function toast(message) { const node = $('#ticketToast'); node.textContent = message; node.classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => node.classList.remove('visible'), 4500); }

function refundSteps(t) {
  if (!t.refundStatus) return '';
  const steps = [['Requested', true, shortDate(t.refundRequestedAt)]];
  if (t.refundStatus === 'declined') steps.push(['Declined', true, shortDate(t.refundDecidedAt)]);
  else {
    const sent = ['refunded'].includes(t.refundStatus);
    const done = t.razorpayRefundStatus === 'processed';
    steps.push(['Approved', sent, sent ? shortDate(t.refundDecidedAt) : 'Waiting for MDI']);
    steps.push([t.razorpayRefundStatus === 'failed' ? 'Refund failed' : 'Money returned', done || t.razorpayRefundStatus === 'failed', done ? 'Check your bank or card statement' : sent ? 'Usually 5–7 working days' : '']);
  }
  return `<ol class="refund-steps">${steps.map(([label, on, note]) => `<li class="${on ? 'is-on' : ''}"><span></span><b>${esc(label)}</b>${note ? `<small>${esc(note)}</small>` : ''}</li>`).join('')}</ol>
    ${t.refundReason ? `<p class="refund-line"><b>Your reason:</b> ${esc(t.refundReason)}</p>` : ''}
    ${t.refundNote ? `<p class="refund-line"><b>MDI replied:</b> ${esc(t.refundNote)}</p>` : ''}
    ${t.razorpayRefundId ? `<p class="refund-line"><b>Razorpay refund ID:</b> <code>${esc(t.razorpayRefundId)}</code></p>` : ''}`;
}

function badge(t) {
  if (t.status === 'refunded') return t.razorpayRefundStatus === 'processed' ? ['Refunded', 'good'] : ['Refund on its way', 'good'];
  if (t.refundStatus === 'requested' || t.refundStatus === 'processing') return ['Refund requested', 'wait'];
  if (t.eventStatus === 'cancelled') return ['Event cancelled', 'bad'];
  if (Date.parse(t.startDatetime) < Date.now()) return ['Event ended', 'muted'];
  return ['Upcoming', 'good'];
}

function render() {
  const paid = tickets.filter(t => t.paymentStatus === 'paid');
  const refunded = tickets.filter(t => t.status === 'refunded');
  $('#ticketSummary').innerHTML = [
    ['Tickets', tickets.length],
    ['Paid', inr(paid.reduce((sum, t) => sum + t.amountInr, 0))],
    ['Refunded', inr(refunded.reduce((sum, t) => sum + t.amountInr, 0))],
    ['Open requests', tickets.filter(t => t.refundStatus === 'requested' || t.refundStatus === 'processing').length],
  ].map(([label, value]) => `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('');
  if (!tickets.length) {
    statusNode.textContent = '';
    list.innerHTML = '<div class="ticket-empty"><h2>No tickets yet</h2><p>When you register for an MDI event, your ticket shows up here.</p><a class="button primary" href="events.html">Browse events ↗</a></div>';
    return;
  }
  statusNode.textContent = `${tickets.length} ticket${tickets.length === 1 ? '' : 's'}`;
  list.innerHTML = tickets.map(t => {
    const [label, tone] = badge(t);
    const action = t.canRequestRefund
      ? `<button class="button" type="button" data-refund="${esc(t.eventId)}">Request a refund</button>`
      : t.paymentStatus !== 'paid' && t.status === 'registered' && Date.parse(t.startDatetime) > Date.now()
        ? `<a class="button" href="events.html?event=${encodeURIComponent(t.slug)}">Free ticket · manage ↗</a>` : '';
    return `<article class="ticket-card">
      <div class="ticket-main">
        <span class="ticket-badge is-${tone}">${esc(label)}</span>
        <h2><a href="events.html?event=${encodeURIComponent(t.slug)}">${esc(t.title)}</a></h2>
        <p class="ticket-when">${esc(fmtDate(t.startDatetime, t.timezone))}</p>
        ${t.ticketCode ? `<div class="ticket-code" aria-label="Ticket code ${esc(t.ticketCode)}"><span>TICKET CODE · SHOW AT CHECK-IN</span><strong>${esc(t.ticketCode)}</strong>${t.attendance === 'present' ? '<em>✓ Checked in</em>' : ''}</div>` : ''}<dl class="ticket-facts"><div><dt>Plan</dt><dd>${esc(t.planName)}</dd></div><div><dt>Paid</dt><dd>${t.paymentStatus === 'paid' ? esc(inr(t.amountInr)) : 'Free'}</dd></div>${t.paymentId ? `<div><dt>Payment ID</dt><dd><code>${esc(t.paymentId)}</code></dd></div>` : ''}<div><dt>Registered</dt><dd>${esc(shortDate(t.registeredAt))}</dd></div></dl>
        ${refundSteps(t)}
      </div>
      <div class="ticket-actions">${action}<a class="ticket-link" href="events.html?event=${encodeURIComponent(t.slug)}">View event ↗</a></div>
    </article>`;
  }).join('');
}

async function load() {
  statusNode.textContent = 'Loading your tickets…';
  try {
    tickets = (await mdiDataRequest('/api/me/tickets')).tickets || [];
    render();
  } catch (error) {
    statusNode.textContent = error.message || 'Your tickets could not be loaded. Refresh to try again.';
  }
}

list.addEventListener('click', event => {
  const button = event.target.closest('[data-refund]');
  if (!button) return;
  selected = tickets.find(t => t.eventId === button.dataset.refund);
  if (!selected) return;
  form.reset();
  $('#refundStatus').textContent = '';
  $('#refundDialogTitle').textContent = `Refund ${inr(selected.amountInr)}?`;
  const hoursLeft = (Date.parse(selected.startDatetime) - Date.now()) / 36e5;
  $('#refundDialogCopy').textContent = `For your ${selected.planName} ticket to ${selected.title}. MDI reviews every request, usually within 2 working days.${hoursLeft < 48 && selected.eventStatus !== 'cancelled' ? ' This event starts in less than 48 hours, so it may not qualify for a refund under our policy.' : ''}`;
  dialog.showModal();
  form.elements.reason.focus();
});
dialog.addEventListener('click', event => { if (event.target.closest('[data-close]')) dialog.close(); });
form.addEventListener('submit', async event => {
  event.preventDefault();
  const reason = form.elements.reason.value.trim();
  const status = $('#refundStatus');
  if (reason.length < 10) { status.textContent = 'Tell us briefly why (at least 10 characters).'; status.classList.add('is-error'); form.elements.reason.focus(); return; }
  const button = $('#refundSubmit');
  button.disabled = true; status.classList.remove('is-error'); status.textContent = 'Sending…';
  try {
    await mdiDataRequest(`/api/events/${encodeURIComponent(selected.eventId)}/refund`, 'POST', { reason });
    dialog.close();
    toast('Refund request sent. We’ll email you when it’s reviewed.');
    await load();
  } catch (error) { status.textContent = error.message; status.classList.add('is-error'); }
  finally { button.disabled = false; }
});

$('#signOutButton').addEventListener('click', async () => { await signOutUser().catch(() => {}); location.replace('login.html'); });

if (!firebaseConfigured) statusNode.textContent = 'Sign-in is temporarily unavailable.';
else subscribeAuth(user => {
  if (!user) { location.replace('login.html?next=my-tickets.html'); return; }
  $('#sideName').textContent = user.displayName || 'Signed in';
  $('#sideEmail').textContent = user.email || 'MDI account';
  load();
});
