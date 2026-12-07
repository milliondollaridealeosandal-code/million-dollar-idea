import { firebaseConfigured, subscribeAuth, ensureMdiAdmin, mdiDataRequest, startMdiAdminIdleTimeout } from './firebase-client.js?v=20261122-2';

const $ = selector => document.querySelector(selector);
const gate = $('#adminGate');
const content = $('#adminContent');

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = value => Number(value || 0).toLocaleString('en-IN');
const inr = value => `₹${num(value)}`;
const ago = time => { const days = Math.floor((Date.now() - time) / 86400000); return days < 1 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`; };

function renderOverview(o) {
  const tiles = [
    ['People', num(o.people.total), `${num(o.people.newThisWeek)} new this week · ${num(o.people.founders)} founders`, 'admin-startups.html'],
    ['Verified founders', num(o.founders.verified), `${num(o.founders.pending)} waiting for review`, 'admin-founders.html'],
    ['Talent listed', num(o.talent.listed), `people open to joining a startup${o.talent.hidden ? ` · ${num(o.talent.hidden)} hidden` : ''}`, 'admin-talent.html'],
    ['20% pre-registrations', num(o.earlyAccess.paid), `${inr(o.earlyAccess.revenueInr)} · ${num(o.earlyAccess.newThisWeek)} this week`, ''],
    ['Event registrations', num(o.events.registrations), `${num(o.events.checkedIn)} checked in at events`, 'admin-events.html'],
    ['Event revenue', inr(o.events.revenueInr), `${num(o.events.upcoming)} upcoming · ${num(o.events.past)} past`, 'admin-events.html'],
  ];
  $('#ovKpis').innerHTML = tiles.map(([label, value, sub, href]) => `<${href ? `a href="${esc(href)}"` : 'article'} class="ov-kpi"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(sub)}</small></${href ? 'a' : 'article'}>`).join('');

  const items = [];
  if (o.founders.pending) items.push({ alert: true, count: o.founders.pending, text: `founder verification${o.founders.pending === 1 ? '' : 's'} to review · oldest ${ago(o.founders.oldestPendingAt)}`, href: 'admin-founders.html', action: 'Review' });
  if (o.events.refundsPending) items.push({ alert: true, count: o.events.refundsPending, text: `refund request${o.events.refundsPending === 1 ? '' : 's'} waiting`, href: o.upcoming.find(e => e.refundsPending) ? `admin-event-dashboard.html?id=${encodeURIComponent(o.upcoming.find(e => e.refundsPending).id)}` : 'admin-events.html', action: 'Decide' });
  if (o.talent.editedSinceHidden) items.push({ alert: true, count: o.talent.editedSinceHidden, text: `hidden talent listing${o.talent.editedSinceHidden === 1 ? '' : 's'} edited since, ready for another look`, href: 'admin-talent.html', action: 'Review' });
  if (o.events.drafts) items.push({ count: o.events.drafts, text: `draft event${o.events.drafts === 1 ? '' : 's'} not published yet`, href: 'admin-events.html', action: 'Open' });
  if (!o.events.upcoming) items.push({ count: 0, text: 'No upcoming events on the calendar', href: 'admin-events.html', action: 'Create one' });
  $('#ovAttention').innerHTML = items.length ? items.map(item => `<li${item.alert ? ' class="is-alert"' : ''}><a href="${esc(item.href)}"><span>${item.count ? `<b>${num(item.count)}</b> ` : ''}${esc(item.text)}</span><em>${esc(item.action)} ↗</em></a></li>`).join('') : '<li class="ov-empty">All clear. Nothing is waiting on you.</li>';

  $('#ovUpcoming').innerHTML = o.upcoming.length ? o.upcoming.map(e => {
    const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: e.timezone }).format(new Date(e.startDatetime));
    return `<li><a href="admin-event-dashboard.html?id=${encodeURIComponent(e.id)}"><div><strong>${esc(e.title)}</strong><small>${esc(date)}${e.refundsPending ? ` · ${num(e.refundsPending)} refund request${e.refundsPending === 1 ? '' : 's'}` : ''}</small></div><span class="ov-seats">${num(e.registrations)}${e.capacity ? ` / ${num(e.capacity)}` : ''}<small> registered</small></span></a></li>`;
  }).join('') : '<li class="ov-empty">No upcoming events. Create one from Events.</li>';
  $('#ovUpdated').textContent = `Updated ${new Date(o.generatedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}. Reload the page for fresh numbers.`;
}

function showGate(message, isError = false) {
  gate.hidden = false;
  gate.textContent = message;
  gate.classList.toggle('is-error', isError);
  content.hidden = true;
}

async function loadAdmin(user) {
  if (!await ensureMdiAdmin(user)) {
    showGate('This page could not be found.', true);
    return;
  }
  startMdiAdminIdleTimeout('admin.html');
  try {
    const [eventsResult, startupsResult, overview] = await Promise.all([
      mdiDataRequest('/api/admin/events'),
      mdiDataRequest('/api/admin/startups'),
      mdiDataRequest('/api/admin/overview').catch(() => null)
    ]);
    if (overview) renderOverview(overview);
    else $('#ovKpis').innerHTML = '<p class="ov-empty">Headline numbers could not load. The sections below still work.</p>';
    const events = eventsResult.events || [];
    const startups = startupsResult.startups || [];
    $('#eventCount').textContent = String(events.filter(event => event.status === 'published').length);
    $('#registrationCount').textContent = String(events.reduce((total, event) => total + (Number(event.registrationCount) || 0), 0));
    $('#startupCount').textContent = String(startups.filter(startup => startup.status === 'live').length);
    $('#adminIdentity').textContent = user.email || 'Verified admin';
    $('#adminAccount').href = 'profile.html';
    $('#adminAccount').textContent = 'My profile ↗';
    gate.hidden = true;
    content.hidden = false;
  } catch (error) {
    showGate(error.status === 404 || error.status === 403 ? 'This page could not be found.' : 'Admin information could not be loaded. Try again later.', true);
  }
}

if (!firebaseConfigured) {
  showGate('Firebase sign-in is not configured for this site.', true);
} else {
  subscribeAuth(user => {
    if (!user) {
      location.replace('login.html?next=admin.html');
      return;
    }
    loadAdmin(user);
  });
}
