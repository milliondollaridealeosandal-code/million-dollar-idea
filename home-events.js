// Home page: a 3D preview of the real events page.
// Reads only public data (published events and the plan catalog).
const stage = document.getElementById('homeEvStage');
const grid = document.getElementById('homeEvGrid');
const cards = document.getElementById('homeEvCards');
const nextNode = document.getElementById('homeNextEvent');
const windowNextNode = document.getElementById('homeEvNext');
const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = amount => `₹${Number(amount || 0).toLocaleString('en-IN')}`;
const labels = { online: 'Online event', offline: 'In person', hybrid: 'Hybrid event' };
const categories = { networking: 'Networking', workshop: 'Workshop', showcase: 'Startup showcase', mentorship: 'Mentorship', 'demo-day': 'Demo day', investor: 'Investor event', community: 'Community', other: 'Community event' };
const dayKey = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const priceOf = event => {
  const prices = (Array.isArray(event.plans) && event.plans.length ? event.plans : [{ priceInr: 0 }]).map(plan => Number(plan.priceInr) || 0);
  const paid = prices.filter(Boolean);
  if (!paid.length) return 'Free';
  if (prices.length === 1) return inr(prices[0]);
  return prices.includes(0) ? `Free · from ${inr(Math.min(...paid))}` : `From ${inr(Math.min(...paid))}`;
};

function examples() {
  const now = new Date();
  const month = now.getDate() > 8 ? new Date(now.getFullYear(), now.getMonth() + 1, 1) : new Date(now.getFullYear(), now.getMonth(), 1);
  const at = (day, hour, length = 2) => { const start = new Date(month.getFullYear(), month.getMonth(), day, hour, 0, 0); return { startDatetime: start.toISOString(), endDatetime: new Date(start.getTime() + length * 36e5).toISOString() }; };
  return [
    { title: 'Founder Networking Night', eventType: 'offline', category: 'networking', venueName: 'MDI Community Studio', ...at(10, 18), plans: [{ priceInr: 0 }, { priceInr: 299 }], shortDescription: 'Meet builders, share what you are working on and find collaborators.' },
    { title: 'MVP Build Workshop', eventType: 'online', category: 'workshop', ...at(17, 11, 1.5), plans: [{ priceInr: 0 }], shortDescription: 'Turn your idea into a first working version in one focused session.' },
    { title: 'Demo Day & Investor Meet', eventType: 'hybrid', category: 'demo-day', venueName: 'T-Hub, Hyderabad', ...at(25, 16, 3), plans: [{ priceInr: 499 }], shortDescription: 'Pitch to investors and get honest feedback on your startup.' },
  ];
}

function timeRange(event) {
  const fmt = (value, options) => new Intl.DateTimeFormat(undefined, { ...options, timeZone: event.timezone || undefined }).format(new Date(value));
  try { return `${fmt(event.startDatetime, { day: 'numeric', month: 'short' })} · ${fmt(event.startDatetime, { timeStyle: 'short' })}${event.endDatetime ? ` – ${fmt(event.endDatetime, { timeStyle: 'short' })}` : ''}`; } catch { return ''; }
}

function render(events, real) {
  const upcoming = events.filter(e => Date.parse(e.endDatetime || e.startDatetime) > Date.now()).sort((a, b) => Date.parse(a.startDatetime) - Date.parse(b.startDatetime));
  const focus = upcoming[0] ? new Date(upcoming[0].startDatetime) : new Date();
  const month = new Date(focus.getFullYear(), focus.getMonth(), 1);
  document.getElementById('homeEvMonth').textContent = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(month);
  document.getElementById('homeEvNote').textContent = real ? `${upcoming.length} UPCOMING` : 'EXAMPLES';

  // Calendar exactly like events.html: Monday-first weeks with event markers in each day.
  const byDay = new Map();
  upcoming.forEach(event => { const key = dayKey(new Date(event.startDatetime)); byDay.set(key, [...(byDay.get(key) || []), event]); });
  const first = new Date(month); first.setDate(1 - ((month.getDay() + 6) % 7));
  const final = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const cellCount = Math.ceil((final.getDate() + ((month.getDay() + 6) % 7)) / 7) * 7;
  const today = dayKey(new Date());
  grid.innerHTML = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(name => `<span class="home-ev-weekday">${name}</span>`).join('') + Array.from({ length: cellCount }, (_, index) => {
    const day = new Date(first); day.setDate(first.getDate() + index);
    const list = byDay.get(dayKey(day)) || [];
    const classes = ['home-ev-day', day.getMonth() !== month.getMonth() ? 'is-outside' : '', dayKey(day) === today ? 'is-today' : '', list.length ? 'has-event' : ''].filter(Boolean).join(' ');
    return `<span class="${classes}"><b>${day.getDate()}</b>${list.slice(0, 2).map(event => `<i class="home-ev-marker ${esc(event.eventType)}"><u></u>${esc(event.title)}</i>`).join('')}</span>`;
  }).join('');

  // Event cards like the events page (cover image when the event has one).
  cards.innerHTML = upcoming.slice(0, 2).map((event, index) => {
    const inner = `<div class="home-ev-card-cover ${esc(event.eventType)}">${event.coverPath ? `<img src="${esc(event.coverPath)}" alt="" loading="lazy" decoding="async">` : `<span>${esc(categories[event.category] || 'MDI event')}</span>`}</div><div class="home-ev-card-body"><div class="home-ev-card-top"><span class="home-ev-type ${esc(event.eventType)}"><u></u>${esc(labels[event.eventType] || 'Event')}</span><span>${real ? esc(categories[event.category] || '') : 'EXAMPLE'}</span></div><strong>${esc(event.title)}</strong><p>${esc(event.shortDescription || '')}</p><div class="home-ev-card-meta"><span>◷ ${esc(timeRange(event))}</span><span>${esc(event.eventType === 'online' ? 'Google Meet' : event.venueName || 'Venue to be announced')}</span><span class="home-ev-price">${esc(priceOf(event))}</span></div><div class="home-ev-card-actions"><span class="is-primary">View details</span><span>Register</span></div></div>`;
    return real
      ? `<a class="home-ev-card card-${index}" href="events.html?event=${encodeURIComponent(event.slug)}" aria-label="${esc(event.title)}">${inner}</a>`
      : `<div class="home-ev-card card-${index}" aria-hidden="true">${inner}</div>`;
  }).join('');

  const next = upcoming[0];
  if (windowNextNode) windowNextNode.innerHTML = next ? `<span>NEXT EVENT</span><b>${esc(next.title)}</b><small>${esc(timeRange(next))}</small>` : '<span>NEXT EVENT</span><b>Coming soon</b>';
  if (nextNode) {
    nextNode.innerHTML = real && next
      ? `<span class="home-next-label">NEXT EVENT</span><a href="events.html?event=${encodeURIComponent(next.slug)}"><strong>${esc(next.title)}</strong><small>${esc(new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(new Date(next.startDatetime)))} · ${esc(labels[next.eventType] || '')}</small></a>`
      : '<span class="home-next-label">NEXT EVENT</span><strong>New dates are announced soon</strong><small>The preview shows the kind of events MDI hosts.</small>';
  }
}

if (stage && grid && cards) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduce && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    let frame = 0;
    stage.addEventListener('pointermove', event => {
      const rect = stage.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - 0.5;
      const y = (event.clientY - rect.top) / rect.height - 0.5;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { stage.style.setProperty('--ev-ry', `${(x * 8).toFixed(2)}deg`); stage.style.setProperty('--ev-rx', `${(-y * 6).toFixed(2)}deg`); });
    }, { passive: true });
    stage.addEventListener('pointerleave', () => { stage.style.setProperty('--ev-ry', '0deg'); stage.style.setProperty('--ev-rx', '0deg'); });
  }
  if ('IntersectionObserver' in window && !reduce) {
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { stage.classList.add('is-in'); observer.disconnect(); } }, { threshold: 0.2 });
    observer.observe(stage);
  } else stage.classList.add('is-in');
  render(examples(), false);
}

function setNextNote(title, detail) {
  if (nextNode) nextNode.innerHTML = `<span class="home-next-label">NEXT EVENT</span><strong>${esc(title)}</strong><small>${esc(detail)}</small><span class="home-next-links"><a href="https://www.instagram.com/milliondollaridea.co/" target="_blank" rel="noopener">Get date drops on Instagram ↗</a><a href="contact.html">Host an event with MDI</a></span>`;
}

// Load live events.
import('./firebase-client.js?v=20261121-1').then(client => {
  if (stage && grid && cards) {
    (client.firebaseDataConfigured ? client.mdiDataRequest('/api/events') : Promise.resolve({ events: [] }))
      .then(result => {
        const events = (result.events || []).filter(e => e.status === 'published');
        if (events.some(e => Date.parse(e.endDatetime) > Date.now())) render(events, true);
        else setNextNote('New dates drop soon', 'Networking nights, workshops, demo days and investor sessions. The preview shows the kind of events MDI hosts.');
      })
      .catch(() => setNextNote('Live events could not be loaded', 'See the Events page for the latest dates. The preview shows example events.'));
  }
}).catch(() => {});

// Phones: a slim "Create free account" bar after the hero, hidden again near the closing call to action.
(() => {
  const bar = document.getElementById('homeStickyCta');
  const finalCta = document.getElementById('start');
  if (!bar || !finalCta || !window.matchMedia('(max-width: 760px)').matches) return;
  let signedIn = false;
  import('./firebase-client.js?v=20261121-2').then(client => client.subscribeAuth?.(user => { signedIn = Boolean(user); update(); })).catch(() => {});
  let finalVisible = false;
  const update = () => {
    const show = !signedIn && !finalVisible && window.scrollY > window.innerHeight * 0.9;
    bar.hidden = false;
    bar.classList.toggle('is-shown', show);
    bar.setAttribute('aria-hidden', String(!show));
    bar.querySelectorAll('a').forEach(a => { a.tabIndex = show ? 0 : -1; });
  };
  if ('IntersectionObserver' in window) new IntersectionObserver(entries => { finalVisible = entries.some(e => e.isIntersecting); update(); }).observe(finalCta);
  window.addEventListener('scroll', update, { passive: true });
  update();
})();
