import { INDIA_EVENTS } from './india-events.js?v=20261128-1';
import { firebaseConfigured, firebaseDataConfigured, subscribeAuth, mdiDataRequest, loadRazorpayCheckout, guestEventAction } from './firebase-client.js?v=20261121-2';

const $ = selector => document.querySelector(selector);
const list = $('#eventList');
const dialog = $('#eventDialog');
const dialogContent = $('#eventDialogContent');
const eventsStatus = $('#eventsStatus');
let events = [];
let visibleEvents = [];
let currentUser = null;
let mineOnly = false;
let selectedDate = null;
let month = new Date(); month.setDate(1);
let openEvent = null;
let toastTimer;
let loadError = null;
const requestedEventSlug = new URLSearchParams(location.search).get('event');
const labels = { online: 'Online event', offline: 'In person', hybrid: 'Hybrid event' };
const categories = { networking: 'Networking', workshop: 'Workshop', showcase: 'Startup showcase', mentorship: 'Mentorship', 'demo-day': 'Demo day', investor: 'Investor event', community: 'Community', other: 'Community event' };
const STAGES = [['exploring', 'Exploring — no startup idea yet'], ['idea', 'I have a startup idea'], ['building', 'Building the product / MVP'], ['launched', 'Launched with first users'], ['growing', 'Growing or raising funds']];

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Supported formatting for admin-written event text: **bold**, "- " / "* " / "• " bullets, blank-line paragraphs.
// Text is escaped first, so no admin-supplied HTML is ever inserted.
const inlineRich = text => esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
const richText = (value = '') => {
  const blocks = []; let items = []; let para = [];
  const flush = () => { if (para.length) blocks.push(`<p>${para.map(inlineRich).join('<br>')}</p>`); if (items.length) blocks.push(`<ul>${items.map(item => `<li>${inlineRich(item)}</li>`).join('')}</ul>`); para = []; items = []; };
  String(value ?? '').replace(/\r\n?/g, '\n').split('\n').forEach(line => {
    const trimmed = line.trim();
    const bullet = /^(?:[-*•])\s+(.*)$/.exec(trimmed);
    if (!trimmed) flush();
    else if (bullet) { if (para.length) { const keep = items; items = []; flush(); items = keep; } items.push(bullet[1]); }
    else { if (items.length) { const keep = para; para = []; flush(); para = keep; } para.push(trimmed); }
  });
  flush();
  return blocks.join('');
};
const plainText = (value = '') => String(value ?? '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*(?:[-*•])\s+/gm, '').replace(/\s*\n+\s*/g, ' ').trim();
const inr = amount => `₹${Number(amount || 0).toLocaleString('en-IN')}`;
const plansOf = event => Array.isArray(event?.plans) && event.plans.length ? event.plans : [{ id: 'general', name: 'General entry', priceInr: 0, description: '' }];
function dateTime(value, timezone) { try { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(new Date(value)); } catch { return new Date(value).toLocaleString(); } }
function dateOnly(value, timezone) { try { return new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: timezone }).format(new Date(value)); } catch { return new Date(value).toLocaleDateString(); } }
function timeOnly(value, timezone) { try { return new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone: timezone }).format(new Date(value)); } catch { return ''; } }
function priceLabel(event) {
  const prices = plansOf(event).map(plan => Number(plan.priceInr) || 0);
  const paid = prices.filter(Boolean);
  if (!paid.length) return 'Free';
  if (prices.length === 1) return inr(prices[0]);
  return prices.includes(0) ? `Free · from ${inr(Math.min(...paid))}` : `From ${inr(Math.min(...paid))}`;
}
function toast(message, error = false) { const node = $('#eventToast'); node.textContent = message; node.classList.toggle('error', error); node.classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => node.classList.remove('visible'), 5000); }
const dayKey = value => { const d = new Date(value); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };


// "Browse by category" tiles. Icons are simple 24px line drawings; colours cycle through the site accents.
const CATEGORY_TILES = [
  ['all', 'All events', '#eff2ea', '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'],
  ['networking', 'Networking', '#b9ff3b', '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 19c0-3.3 2.7-6 6-6s6 2.7 6 6M14.5 14.2c3.2-.6 6 1.4 6.5 4.8"/>'],
  ['workshop', 'Workshops', '#91baff', '<path d="M4 6h16v10H4zM2 19h20M9 10h6"/>'],
  ['showcase', 'Startup showcase', '#ffb86b', '<path d="M12 3c3 2 4.5 5 4.5 9L12 16l-4.5-4c0-4 1.5-7 4.5-9zM9 15l-3 5 4-1.5M15 15l3 5-4-1.5"/><circle cx="12" cy="9" r="1.5"/>'],
  ['mentorship', 'Mentorship', '#d4a3ff', '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5z"/>'],
  ['demo-day', 'Demo day', '#ff8fb1', '<path d="M3 4h18v12H3zM12 16v4M8 20h8M8 12l3-3 2 2 3-4"/>'],
  ['investor', 'Investor events', '#7ce0c3', '<path d="M8 5h9M8 9h9M8 5c4 0 6 1.5 6 4s-2 4-6 4l7 6"/>'],
  ['community', 'Community', '#ffd45c', '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'],
];
const CATEGORY_HINTS = { all: 'Every MDI event', networking: 'Meet founders', workshop: 'Learn by doing', showcase: 'Show what you built', mentorship: 'Guidance from operators', 'demo-day': 'Pitch on stage', investor: 'Meet investors', community: 'Founder meetups' };
function renderCategoryGrid() {
  const grid = $('#categoryGrid'); if (!grid) return;
  const selected = $('#categoryFilter').value;
  const upcoming = events.filter(event => event.status === 'published' && Date.parse(event.endDatetime || event.startDatetime) > Date.now());
  grid.innerHTML = CATEGORY_TILES.map(([id, name, color, icon]) => {
    const count = upcoming.filter(event => id === 'all' || event.category === id).length;
    return `<button type="button" class="ev-cat" data-category="${id}" aria-pressed="${selected === id}" style="--cat:${color}"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span><strong>${esc(name)}</strong><small>${count ? `${count} event${count === 1 ? '' : 's'}` : esc(CATEGORY_HINTS[id] || 'New dates soon')}</small></span></button>`;
  }).join('');
}
function filtered() {
  const queryText = $('#eventSearch').value.trim().toLowerCase();
  const type = $('#typeFilter').value; const category = $('#categoryFilter').value;
  visibleEvents = events.filter(event => {
    if (mineOnly && !event.registered) return false;
    if (selectedDate && dayKey(event.startDatetime) !== selectedDate) return false;
    if (type !== 'all' && type !== event.eventType) return false;
    if (category !== 'all' && category !== event.category) return false;
    const haystack = [event.title, event.shortDescription, event.fullDescription, event.hostName, event.category, event.venueName, event.venueAddress].join(' ').toLowerCase();
    return !queryText || haystack.includes(queryText);
  }).sort((a, b) => Date.parse(a.startDatetime) - Date.parse(b.startDatetime));
}

function renderNextEvent() {
  const node = $('#nextEvent');
  if (!node) return;
  const next = events.filter(event => event.status === 'published' && Date.parse(event.endDatetime) > Date.now()).sort((a, b) => Date.parse(a.startDatetime) - Date.parse(b.startDatetime))[0];
  if (loadError) { node.innerHTML = '<span class="next-label">NEXT EVENT</span><strong class="next-title">Events unavailable</strong><small>Reload the page to try again.</small>'; return; }
  if (!next) { node.innerHTML = '<span class="next-label">NEXT EVENT</span><strong class="next-title">New dates coming soon</strong><small>Check back shortly.</small>'; return; }
  const start = new Date(next.startDatetime);
  const days = Math.ceil((start.setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  const when = Date.parse(next.startDatetime) <= Date.now() ? 'Happening now' : days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`;
  const d = new Date(next.startDatetime);
  node.innerHTML = `<span class="next-label">NEXT EVENT · ${esc(when.toUpperCase())}</span><div class="next-body"><div class="next-date" aria-hidden="true"><b>${esc(new Intl.DateTimeFormat(undefined, { day: 'numeric', timeZone: next.timezone }).format(d))}</b><span>${esc(new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: next.timezone }).format(d).toUpperCase())}</span></div><div><strong class="next-title">${esc(next.title)}</strong><small>${esc(dateOnly(next.startDatetime, next.timezone))} · ${esc(timeOnly(next.startDatetime, next.timezone))}</small><small>${esc(labels[next.eventType] || '')} · ${esc(priceLabel(next))}</small></div></div><button type="button" class="next-cta" data-details="${esc(next.slug)}">${next.registered ? 'View registration' : 'Register'} ↗</button>`;
}

// Google Event structured data for the upcoming published events (rich results in search).
function updateEventsJsonLd() {
  if (window.MDI_LOCAL_DEMO) return;
  const base = 'https://milliondollaridea.online';
  const modes = { online: 'OnlineEventAttendanceMode', offline: 'OfflineEventAttendanceMode', hybrid: 'MixedEventAttendanceMode' };
  const upcoming = events.filter(e => (e.status === 'published' || e.status === 'cancelled') && Date.parse(e.endDatetime) > Date.now()).slice(0, 20);
  const graph = upcoming.map(e => {
    const url = `${base}/events.html?event=${encodeURIComponent(e.slug)}`;
    const place = { '@type': 'Place', name: e.venueName || 'MILLION DOLLAR IDEA', address: { '@type': 'PostalAddress', streetAddress: e.venueAddress || '', addressCountry: 'IN' } };
    const virtual = { '@type': 'VirtualLocation', url };
    return {
      '@type': 'Event', name: e.title, description: plainText(e.shortDescription || e.fullDescription || ''), url,
      startDate: e.startDatetime, endDate: e.endDatetime,
      eventStatus: `https://schema.org/${e.status === 'cancelled' ? 'EventCancelled' : 'EventScheduled'}`,
      eventAttendanceMode: `https://schema.org/${modes[e.eventType] || 'OfflineEventAttendanceMode'}`,
      location: e.eventType === 'online' ? virtual : e.eventType === 'hybrid' ? [place, virtual] : place,
      image: [e.coverPath || `${base}/social-preview.jpg`],
      organizer: { '@type': 'Organization', name: 'MILLION DOLLAR IDEA', url: base },
      offers: plansOf(e).map(plan => ({ '@type': 'Offer', name: plan.name, price: String(Number(plan.priceInr) || 0), priceCurrency: 'INR', availability: `https://schema.org/${e.isFull ? 'SoldOut' : 'InStock'}`, url, validFrom: e.publishedAt ? new Date(Number(e.publishedAt)).toISOString() : undefined })),
    };
  });
  let node = document.getElementById('mdiEventsJsonLd');
  if (!graph.length) { node?.remove(); return; }
  if (!node) { node = document.createElement('script'); node.type = 'application/ld+json'; node.id = 'mdiEventsJsonLd'; document.head.append(node); }
  node.textContent = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph });
}

function renderCards() {
  filtered();
  if (loadError) { list.innerHTML = ''; eventsStatus.textContent = loadError; showEventsEmpty('Events could not be loaded', `${loadError} Reload the page to try again.`); renderNextEvent(); return; }
  list.innerHTML = visibleEvents.map(event => `<article class="event-card">${event.coverPath ? `<img class="event-card-cover" src="${esc(event.coverPath)}" alt="" loading="lazy" decoding="async">` : ''}<div class="event-card-top"><span class="event-type ${esc(event.eventType)}"><i></i>${esc(labels[event.eventType])}</span><span>${esc(categories[event.category] || event.category)}</span></div><h2>${esc(event.title)}</h2><p>${esc(plainText(event.shortDescription))}</p><div class="event-card-meta"><span>◷ ${esc(dateTime(event.startDatetime, event.timezone))} – ${esc(timeOnly(event.endDatetime, event.timezone))}</span><span>${esc(event.eventType === 'online' ? 'Online · Google Meet' : event.venueName || 'Venue to be announced')}</span><span class="event-price">${esc(priceLabel(event))}${plansOf(event).length > 1 ? ` · ${plansOf(event).length} plans` : ''}</span></div><div class="event-card-actions"><button class="primary" type="button" data-details="${esc(event.slug)}">${event.registered ? 'View registration' : 'View details'}</button><button type="button" data-details="${esc(event.slug)}">${event.registered ? 'Registered ✓' : 'Register'}</button></div></article>`).join('');
  $('#eventCount').textContent = String(events.filter(event => event.status === 'published').length).padStart(2, '0');
  $('#eventsEmpty').hidden = visibleEvents.length !== 0;
  const formats = $('#eventFormats');
  if (formats) formats.hidden = Boolean(loadError) || events.some(event => event.status === 'published' && Date.parse(event.endDatetime || event.startDatetime) > Date.now());
  if (!visibleEvents.length) {
    const none = !events.length;
    $('#eventsEmpty h2').textContent = none ? 'New events are on the way' : 'No events match';
    $('#eventsEmpty p').innerHTML = none
      ? 'MDI hosts founder meetups, workshops and demo days. Follow <a href="https://www.instagram.com/milliondollaridea.co/" target="_blank" rel="noopener">@milliondollaridea.co</a> to hear first, or <a href="pre-register.html">pre-register for 20% off</a> MDI plans.'
      : 'Try another month, a different format or category, or clear your search.';
  }
  eventsStatus.textContent = mineOnly ? 'SHOWING YOUR REGISTRATIONS' : selectedDate ? `EVENTS ON ${selectedDate}` : 'UPCOMING MDI EVENTS';
  renderNextEvent();
  updateEventsJsonLd();
  renderCategoryGrid();
}

function startOfWeekMonday(date) { const day = (date.getDay() + 6) % 7; const result = new Date(date); result.setDate(date.getDate() - day); result.setHours(0, 0, 0, 0); return result; }
function renderCalendar() {
  $('#calendarMonth').textContent = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(month);
  const first = startOfWeekMonday(month);
  const final = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const cells = Math.ceil((final.getDate() + ((month.getDay() + 6) % 7)) / 7) * 7;
  const today = new Date();
  $('#calendarGrid').innerHTML = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(name => `<div class="calendar-weekday">${name}</div>`).join('') + Array.from({ length: cells }, (_, index) => {
    const day = new Date(first); day.setDate(first.getDate() + index);
    const key = dayKey(day);
    const outside = mineOnly ? [] : INDIA_EVENTS.filter(event => dayKey(event.start) === key).map(event => ({ title: event.title, eventType: 'external' }));
    const dayEvents = [...events.filter(event => dayKey(event.startDatetime) === key && (!mineOnly || event.registered)), ...outside];
    const classes = ['calendar-day', day.getMonth() !== month.getMonth() ? 'outside' : '', day.toDateString() === today.toDateString() ? 'today' : '', selectedDate === key ? 'selected' : ''].filter(Boolean).join(' ');
    const markers = dayEvents.slice(0, 2).map(event => `<span class="day-event-count ${esc(event.eventType)}"><i></i>${esc(event.title)}</span>`).join('') + (dayEvents.length > 2 ? `<span class="day-event-count">+${dayEvents.length - 2} more</span>` : '');
    return `<button type="button" class="${classes}" data-date="${key}" aria-label="${day.toLocaleDateString()}, ${dayEvents.length} events"><span class="day-number">${day.getDate()}</span>${markers}</button>`;
  }).join('');
}
function setView(next) { $('#calendarPanel').hidden = next !== 'calendar'; list.hidden = next === 'calendar'; $('#listViewButton').classList.toggle('selected', next === 'list'); $('#calendarViewButton').classList.toggle('selected', next === 'calendar'); $('#listViewButton').setAttribute('aria-pressed', String(next === 'list')); $('#calendarViewButton').setAttribute('aria-pressed', String(next === 'calendar')); if (next === 'calendar') renderCalendar(); }

const api = (path, method = 'GET', body) => mdiDataRequest(path, method, body);
function showEventsEmpty(title, message) { $('#eventsEmpty h2').textContent = title; $('#eventsEmpty p').textContent = message; $('#eventsEmpty').hidden = false; }

async function loadEvents() {
  if (window.MDI_LOCAL_DEMO) {
    const key = 'mdi-local-demo-events-v2';
    events = JSON.parse(localStorage.getItem(key) || 'null') || [
      { id: 'demo-event-1', slug: 'founder-product-night', title: 'Founder Product Night', shortDescription: 'A practical evening for early founders to share product questions and meet collaborators.', fullDescription: 'Bring one product question, meet other builders, and leave with a clear experiment to run next.', eventType: 'offline', category: 'networking', startDatetime: new Date(Date.now() + 3 * 86400000).toISOString(), endDatetime: new Date(Date.now() + 3 * 86400000 + 7200000).toISOString(), timezone: 'Asia/Kolkata', venueName: 'MDI Community Studio', venueAddress: 'Hyderabad', hostName: 'MILLION DOLLAR IDEA', registrationCount: 12, capacity: 40, status: 'published', registered: false, agenda: 'Introductions · Founder stories · Product feedback · Open networking', contactName: 'MDI Events', contactEmail: 'events@example.com', contactPhone: '+91 90000 00000', plans: [{ id: 'general', name: 'General pass', priceInr: 0, description: 'Entry and networking' }, { id: 'founder', name: 'Founder pass', priceInr: 499, description: 'Entry, dinner and 1:1 product review' }] },
      { id: 'demo-event-2', slug: 'customer-research-workshop', title: 'Customer Research Workshop', shortDescription: 'Practice interview questions and turn conversations into useful evidence.', fullDescription: 'A hands-on workshop on customer discovery for teams at idea and building stages.', eventType: 'online', category: 'workshop', startDatetime: new Date(Date.now() + 7 * 86400000).toISOString(), endDatetime: new Date(Date.now() + 7 * 86400000 + 5400000).toISOString(), timezone: 'Asia/Kolkata', hostName: 'MDI Research Circle', registrationCount: 18, capacity: 60, status: 'published', registered: false, agenda: 'Research goals · Interview practice · Synthesis', contactEmail: 'events@example.com', plans: [{ id: 'general', name: 'Workshop seat', priceInr: 0, description: '' }] }
    ];
    localStorage.setItem(key, JSON.stringify(events));
    renderCards(); renderCalendar();
    eventsStatus.textContent = 'LOCAL DEMO · sample events';
    if (requestedEventSlug) openDetails(requestedEventSlug);
    return;
  }
  if (!firebaseDataConfigured) { eventsStatus.textContent = 'MDI events are not connected to Firebase yet.'; showEventsEmpty('Events are not connected yet', 'Please try again later.'); return; }
  try {
    const result = await api(`/api/events${mineOnly ? '?mine=1' : ''}`);
    events = result.events || [];
    loadError = null;
    renderCards(); renderCalendar();
    if (requestedEventSlug && !mineOnly && !dialog.open) openDetails(requestedEventSlug, true);
  } catch (error) { loadError = error.message || 'Events could not be loaded.'; renderCards(); renderCalendar(); }
}

function calendarUrl(event) {
  const format = value => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(event.title)}&dates=${format(event.startDatetime)}/${format(event.endDatetime)}&details=${encodeURIComponent(event.shortDescription)}&location=${encodeURIComponent(event.venueAddress || 'Online')}`;
}

function contactHtml(event) {
  const rows = [
    event.contactName ? `<span>${esc(event.contactName)}</span>` : '',
    event.contactEmail ? `<a href="mailto:${esc(event.contactEmail)}">${esc(event.contactEmail)}</a>` : '',
    event.contactPhone ? `<a href="tel:${esc(event.contactPhone.replace(/[^+0-9]/g, ''))}">${esc(event.contactPhone)}</a>` : '',
  ].filter(Boolean);
  return rows.length ? `<div class="event-contact"><span class="event-contact-label">CONTACT</span>${rows.join('')}</div>` : '';
}

function plansHtml(event) {
  return `<h3>Plans</h3><ul class="event-plans">${plansOf(event).map(plan => `<li><div><strong>${esc(plan.name)}</strong>${plan.description ? `<small>${esc(plan.description)}</small>` : ''}</div><b>${Number(plan.priceInr) ? esc(inr(plan.priceInr)) : 'Free'}</b></li>`).join('')}</ul>`;
}

async function openDetails(slug, countView = false) {
  try {
    const event = window.MDI_LOCAL_DEMO ? events.find(item => item.slug === slug) : (await api(`/api/events/${encodeURIComponent(slug)}${countView ? '?view=1' : ''}`)).event;
    if (!event) throw new Error('This event is no longer available.');
    openEvent = event;
    const eventType = labels[event.eventType] || 'Event';
    const guestTicket = !currentUser ? guestTickets()[event.slug] : null;
    if (guestTicket && !event.registered) { event.registered = true; event.myRegistration = { planName: guestTicket.planName, amountInr: guestTicket.amountInr, paymentStatus: guestTicket.amountInr ? 'paid' : 'free', email: guestTicket.email, guest: true }; }
    const isRegistered = Boolean(event.registered);
    const paidTicket = event.myRegistration?.paymentStatus === 'paid';
    const location = event.eventType === 'online' ? 'Online · Google Meet' : `${event.venueName || 'Venue to be announced'}${event.venueAddress ? ` · ${event.venueAddress}` : ''}`;
    const open = event.status === 'published' && !event.isFull && Date.parse(event.endDatetime) > Date.now() && !(event.registrationDeadline && Date.parse(event.registrationDeadline) < Date.now());
    const closedLabel = event.status === 'cancelled' ? 'Event cancelled' : event.isFull ? 'Event full' : 'Registration closed';
    const registerButton = `<button class="primary" type="button" data-register-event ${open ? '' : 'disabled'}>${open ? 'Register now' : closedLabel}</button>`;
    const pending = !isRegistered && event.pendingPayment ? `<div class="registration-pending"><p>You started paying ${esc(inr(event.pendingPayment.amountInr))} for <b>${esc(event.pendingPayment.planName)}</b>. If the money left your account, check it here.</p><button type="button" data-check-payment="${esc(event.pendingPayment.orderId)}">Check my payment</button></div>` : '';
    dialogContent.innerHTML = `${event.coverPath ? `<img class="event-detail-cover" src="${esc(event.coverPath)}" alt="" decoding="async">` : ''}<p class="event-detail-kicker">${esc(eventType)} · ${esc(categories[event.category] || event.category)}${event.status !== 'published' ? ` · ${esc(event.status)}` : ''}</p><h2>${esc(event.title)}</h2><div class="event-detail-description">${richText(event.fullDescription)}</div><div class="detail-facts"><div class="detail-fact"><span>Date</span><strong>${esc(dateOnly(event.startDatetime, event.timezone))}</strong></div><div class="detail-fact"><span>Time</span><strong>${esc(timeOnly(event.startDatetime, event.timezone))} – ${esc(timeOnly(event.endDatetime, event.timezone))} (${esc(event.timezone)})</strong></div><div class="detail-fact"><span>Mode &amp; location</span><strong>${esc(location)}</strong></div><div class="detail-fact"><span>Host</span><strong>${esc(event.hostName || 'MILLION DOLLAR IDEA')}</strong></div><div class="detail-fact"><span>Seats</span><strong>${event.isFull ? 'Full' : open ? 'Open' : 'Closed'} · ${esc(event.registrationCount)}${event.capacity ? ` / ${esc(event.capacity)}` : ''} registered</strong></div><div class="detail-fact"><span>Price</span><strong>${esc(priceLabel(event))}</strong></div></div>${plansHtml(event)}${event.agenda ? `<h3>Agenda</h3><div class="agenda-box">${richText(event.agenda)}</div>` : ''}${event.instructions ? `<h3>Before you join</h3><div class="event-detail-description">${richText(event.instructions)}</div>` : ''}${contactHtml(event)}${pending}<div class="detail-actions">${event.googleMeetUrl && isRegistered ? `<a class="primary" href="${esc(event.googleMeetUrl)}" target="_blank" rel="noopener">Join Google Meet ↗</a>` : ''}${event.venueAddress && event.googleMapsUrl ? `<a href="${esc(event.googleMapsUrl)}" target="_blank" rel="noopener">Get directions ↗</a>` : ''}<a href="${calendarUrl(event)}" target="_blank" rel="noopener">Add to Google Calendar ↗</a>${isRegistered ? (paidTicket || event.myRegistration?.guest ? '' : '<button type="button" data-cancel-registration>Cancel registration</button>') : registerButton}</div>${refundHtml(event)}${isRegistered ? `<p class="registration-success">✓ You’re registered${event.myRegistration ? ` · ${esc(event.myRegistration.planName)}${event.myRegistration.amountInr ? ` · ${esc(inr(event.myRegistration.amountInr))} paid` : ''}` : ''}. ${event.googleMeetUrl ? 'The meeting link is above.' : 'A confirmation was sent to your email.'}${paidTicket ? ' For changes or refunds, use the contact details above.' : ''}</p>` : ''}`;
    // Phones: keep the main action in reach while reading a long description.
    if (!isRegistered && open) dialogContent.insertAdjacentHTML('beforeend', `<div class="detail-sticky-cta"><span><b>${esc(priceLabel(event))}</b><small>${esc(dateOnly(event.startDatetime, event.timezone))}</small></span><button class="primary" type="button" data-register-event>Register now</button></div>`);
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  } catch (error) { toast(error.message, true); }
}

function refundHtml(event) {
  if (event.refundedTicket) return `<p class="registration-pending">Your ${esc(inr(event.refundedTicket.amountInr))} ticket was refunded. You can register again if seats are open.</p>`;
  const mine = event.myRegistration;
  if (mine?.guest) return `<p class="registration-pending">Registered as a guest${mine.email ? ` with ${esc(mine.email)}` : ''}. Your confirmation email has your ticket details. To change, cancel or get a refund, use the contact details above.</p>`;
  if (!event.registered || mine?.paymentStatus !== 'paid') return '';
  if (mine.refundStatus === 'requested') return '<p class="registration-pending">Refund requested. MDI will reply by email, usually within 2 working days.</p>';
  if (mine.refundStatus === 'declined') return `<p class="registration-pending">Your refund request was declined${mine.refundNote ? `: ${esc(mine.refundNote)}` : '.'} Your ticket is still valid.</p>`;
  return `<details class="refund-request"><summary>Need a refund?</summary><form id="refundForm" novalidate><label>Why do you need a refund?<textarea name="reason" required minlength="10" maxlength="500" rows="3" placeholder="For example: I can't attend on the new date."></textarea></label><p class="refund-policy-note">Refunds follow our <a href="refunds.html" target="_blank" rel="noopener">refund policy</a>: full refund if you ask at least 48 hours before the event.</p><button type="submit">Send refund request</button><p class="registration-status" id="refundStatus" role="status" aria-live="polite"></p></form></details>`;
}

function registrationForm() {
  const plans = plansOf(openEvent);
  const name = currentUser?.displayName || '';
  const email = currentUser?.email || '';
  dialogContent.innerHTML = `<p class="event-detail-kicker">REGISTER · ${esc(dateOnly(openEvent.startDatetime, openEvent.timezone))}</p><h2>${esc(openEvent.title)}</h2>
  <form id="registrationForm" class="registration-form" novalidate>
    <fieldset class="plan-choice"><legend>Choose your plan</legend>${plans.map((plan, index) => `<label class="plan-option"><input type="radio" name="planId" value="${esc(plan.id)}" ${index === 0 ? 'checked' : ''}><span><strong>${esc(plan.name)}</strong>${plan.description ? `<small>${esc(plan.description)}</small>` : ''}</span><b>${Number(plan.priceInr) ? esc(inr(plan.priceInr)) : 'Free'}</b></label>`).join('')}</fieldset>
    <div class="registration-grid">
      <label>Full name<input name="name" required minlength="2" maxlength="100" autocomplete="name" value="${esc(name)}"></label>
      <label>Email for your ticket<input name="email" type="email" required maxlength="254" autocomplete="email" value="${esc(email)}"></label>
      <label>Phone number<input name="phone" type="tel" required maxlength="24" autocomplete="tel" placeholder="+91 98765 43210"></label>
      <label>Where are you with your startup?<select name="stage" required><option value="">Choose one</option>${STAGES.map(([value, label]) => `<option value="${value}">${esc(label)}</option>`).join('')}</select></label>
      <label class="wide"><span>Your startup idea <span class="optional">(optional)</span></span><textarea name="ideaSummary" maxlength="400" rows="3" placeholder="In a sentence or two: what are you building, and for whom?"></textarea></label>
    </div>
    <label class="consent-line"><input type="checkbox" name="consent" required><span>I agree to receive emails about this event. The organisers can see these details.</span></label>
    <div class="registration-actions"><button type="button" data-back>← Back</button><button class="primary" type="submit" id="registrationSubmit"></button></div>
    <p id="registrationStatus" class="registration-status" role="status" aria-live="polite"></p>
    <p class="registration-trust">Paid tickets use secure Razorpay checkout · <a href="refunds.html" target="_blank" rel="noopener">Refund policy</a> · <a href="privacy.html" target="_blank" rel="noopener">Privacy</a></p>
  </form>`;
  const form = $('#registrationForm');
  const submit = $('#registrationSubmit');
  const selectedPlan = () => plans.find(plan => plan.id === form.elements.planId.value) || plans[0];
  const syncButton = () => { const plan = selectedPlan(); submit.textContent = Number(plan.priceInr) ? `Pay ${inr(plan.priceInr)} & register` : 'Confirm free registration'; };
  form.addEventListener('change', syncButton);
  syncButton();
  form.querySelector('[data-back]').addEventListener('click', () => openDetails(openEvent.slug));
  form.addEventListener('submit', event => { event.preventDefault(); submitRegistration(form, selectedPlan()); });
  form.elements.phone.focus();
}

function registrationProblem(form) {
  const v = form.elements;
  if (v.name.value.trim().length < 2) return ['Enter your full name.', 'name'];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.value.trim())) return ['Enter a valid email address.', 'email'];
  if (!/^\+?[0-9 ().-]{8,24}$/.test(v.phone.value.trim())) return ['Enter a valid phone number.', 'phone'];
  if (!v.stage.value) return ['Choose where you are with your startup.', 'stage'];
  if (!v.consent.checked) return ['Tick the box to agree to event emails.', 'consent'];
  return null;
}

async function submitRegistration(form, plan) {
  const statusNode = $('#registrationStatus');
  const submit = $('#registrationSubmit');
  const problem = registrationProblem(form);
  statusNode.classList.remove('is-error');
  if (problem) { statusNode.textContent = problem[0]; statusNode.classList.add('is-error'); form.elements[problem[1]].focus(); return; }
  const details = { planId: plan.id, name: form.elements.name.value.trim(), email: form.elements.email.value.trim(), phone: form.elements.phone.value.trim(), stage: form.elements.stage.value, ideaSummary: form.elements.ideaSummary.value.trim() };
  const fail = message => { statusNode.textContent = message; statusNode.classList.add('is-error'); submit.disabled = false; };
  submit.disabled = true;
  if (window.MDI_LOCAL_DEMO) {
    openEvent.registered = true;
    openEvent.registrationCount = (Number(openEvent.registrationCount) || 0) + 1;
    openEvent.myRegistration = { planName: plan.name, amountInr: Number(plan.priceInr) || 0, paymentStatus: Number(plan.priceInr) ? 'paid' : 'free' };
    localStorage.setItem('mdi-local-demo-events-v2', JSON.stringify(events));
    toast('Demo registration saved in this browser. No payment was taken.');
    renderCards(); renderCalendar(); openDetails(openEvent.slug);
    return;
  }
  try {
    if (!Number(plan.priceInr)) {
      statusNode.textContent = 'Registering…';
      const result = currentUser ? await api(`/api/events/${encodeURIComponent(openEvent.id)}/register`, 'POST', details) : await guestEventAction('register', { ...details, eventId: openEvent.id });
      if (!currentUser) rememberGuestTicket(plan, details.email);
      return finishRegistration(result.emailed);
    }
    statusNode.textContent = 'Opening secure Razorpay checkout…';
    guestEmail = details.email;
    pendingPlan = plan;
    const [order] = await Promise.all([currentUser ? api(`/api/events/${encodeURIComponent(openEvent.id)}/order`, 'POST', details) : guestEventAction('order', { ...details, eventId: openEvent.id }), loadRazorpayCheckout()]);
    const checkout = new window.Razorpay({
      key: order.keyId, order_id: order.orderId, amount: order.amount, currency: order.currency,
      name: 'MILLION DOLLAR IDEA', description: `${order.eventTitle} · ${order.planName}`,
      image: new URL('mdi-logo.svg', location.href).href, prefill: order.prefill, theme: { color: '#b9ff3b' },
      modal: { ondismiss: () => fail('Payment window closed. You have not been charged.') },
      handler: response => verifyPayment(order.orderId, response),
    });
    checkout.on('payment.failed', response => fail(response?.error?.description || 'The payment did not go through. You can try again.'));
    checkout.open();
  } catch (error) { fail(error.message || 'Registration could not be completed.'); }
}

async function verifyPayment(orderId, response = {}) {
  const statusNode = $('#registrationStatus') || $('#paymentCheckStatus');
  const say = (message, error = false) => { if (statusNode) { statusNode.textContent = message; statusNode.classList.toggle('is-error', error); } else toast(message, error); };
  say('Payment received. Confirming with Razorpay…');
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const proof = { orderId, paymentId: response.razorpay_payment_id || '', signature: response.razorpay_signature || '' };
      const result = currentUser ? await api(`/api/events/${encodeURIComponent(openEvent.id)}/payment`, 'POST', proof) : await guestEventAction('payment', { ...proof, eventId: openEvent.id, email: guestEmail });
      if (!currentUser && pendingPlan) rememberGuestTicket(pendingPlan, guestEmail);
      return finishRegistration(result.emailed);
    } catch (error) {
      if (error.status === 409 && /confirming|being confirmed/i.test(error.message) && attempt < 5) { await new Promise(resolve => setTimeout(resolve, 3000)); continue; }
      say(error.message, true);
      const submit = $('#registrationSubmit'); if (submit) submit.disabled = false;
      return;
    }
  }
}

// Guests have no account, so this browser remembers their ticket to show "You're registered".
let guestEmail = '';
let pendingPlan = null;
function guestTickets() { try { return JSON.parse(localStorage.getItem('mdi-guest-tickets') || '{}'); } catch { return {}; } }
function rememberGuestTicket(plan, email) {
  try {
    const all = guestTickets();
    all[openEvent.slug] = { planName: plan.name, amountInr: Number(plan.priceInr) || 0, email, at: Date.now() };
    localStorage.setItem('mdi-guest-tickets', JSON.stringify(all));
  } catch { /* storage blocked: the confirmation email is still sent */ }
}

async function finishRegistration(emailed) {
  toast(emailed ? 'You’re registered! A confirmation email is on its way.' : 'You’re registered!');
  await loadEvents();
  await openDetails(openEvent.slug);
}

$('#eventSearch').addEventListener('input', () => { renderCards(); renderCalendar(); });
$('#typeFilter').addEventListener('change', () => { renderCards(); renderCalendar(); });
$('#categoryFilter').addEventListener('change', () => { renderCards(); renderCalendar(); });
$('#categoryGrid')?.addEventListener('click', event => {
  const tile = event.target.closest('[data-category]'); if (!tile) return;
  const filter = $('#categoryFilter');
  filter.value = filter.value === tile.dataset.category ? 'all' : tile.dataset.category;
  setView('list'); renderCards(); renderCalendar();
  $('.events-toolbar').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
});
$('#myRegistrations').addEventListener('click', () => { if (!currentUser) { location.href = `login.html?next=${encodeURIComponent('events.html')}`; return; } mineOnly = !mineOnly; selectedDate = null; $('#myRegistrations').textContent = mineOnly ? 'All events' : 'My registrations'; loadEvents(); });
$('#listViewButton').addEventListener('click', () => setView('list'));
$('#calendarViewButton').addEventListener('click', () => setView('calendar'));
$('#previousMonth').addEventListener('click', () => { month.setMonth(month.getMonth() - 1); renderCalendar(); });
$('#nextMonth').addEventListener('click', () => { month.setMonth(month.getMonth() + 1); renderCalendar(); });
$('#todayButton').addEventListener('click', () => { month = new Date(); month.setDate(1); selectedDate = null; renderCalendar(); renderCards(); announceDate(); });
const announceDate = () => window.dispatchEvent(new CustomEvent('mdi-events-date', { detail: selectedDate }));
$('#calendarGrid').addEventListener('click', event => { const button = event.target.closest('[data-date]'); if (!button) return; selectedDate = selectedDate === button.dataset.date ? null : button.dataset.date; renderCalendar(); setView('list'); renderCards(); announceDate(); });
window.addEventListener('mdi-events-date-clear', () => { selectedDate = null; renderCalendar(); renderCards(); });
document.addEventListener('click', event => { const details = event.target.closest('[data-details]'); if (details && !dialog.contains(details)) openDetails(details.dataset.details, true); });
dialog.addEventListener('click', async event => {
  if (event.target === $('#closeEventDialog')) { dialog.close(); return; }
  if (event.target.closest('[data-register-event]')) {
    registrationForm();
    return;
  }
  const check = event.target.closest('[data-check-payment]');
  if (check) { check.disabled = true; check.insertAdjacentHTML('afterend', '<p id="paymentCheckStatus" class="registration-status" role="status"></p>'); await verifyPayment(check.dataset.checkPayment); check.disabled = false; return; }
  if (event.target.closest('[data-cancel-registration]') && openEvent) {
    if (!confirm(`Cancel your registration for “${openEvent.title}”?`)) return;
    try { await api(`/api/events/${encodeURIComponent(openEvent.id)}/register`, 'DELETE'); toast('Your registration was cancelled.'); dialog.close(); await loadEvents(); } catch (error) { toast(error.message, true); }
  }
});
dialog.addEventListener('submit', async event => {
  if (event.target.id !== 'refundForm') return;
  event.preventDefault();
  const form = event.target;
  const statusNode = form.querySelector('#refundStatus');
  const reason = form.elements.reason.value.trim();
  if (reason.length < 10) { statusNode.textContent = 'Tell us briefly why (at least 10 characters).'; statusNode.classList.add('is-error'); form.elements.reason.focus(); return; }
  const button = form.querySelector('button');
  button.disabled = true; statusNode.classList.remove('is-error'); statusNode.textContent = 'Sending…';
  try {
    if (!window.MDI_LOCAL_DEMO) await api(`/api/events/${encodeURIComponent(openEvent.id)}/refund`, 'POST', { reason });
    toast('Refund request sent. MDI will reply by email.');
    await openDetails(openEvent.slug);
  } catch (error) { statusNode.textContent = error.message; statusNode.classList.add('is-error'); button.disabled = false; }
});
$('#closeEventDialog').addEventListener('click', () => dialog.close());
renderCategoryGrid();
setView(window.matchMedia('(max-width: 760px)').matches ? 'list' : 'calendar');
if (window.MDI_LOCAL_DEMO) { currentUser = { uid: 'local-demo-user', displayName: 'Demo Founder', email: 'demo@local.mdi' }; loadEvents(); }
else if (firebaseConfigured) subscribeAuth(user => { currentUser = user; loadEvents(); });
else { eventsStatus.textContent = 'MDI events are not connected.'; showEventsEmpty('Events are not available yet', 'Please try again later.'); }
