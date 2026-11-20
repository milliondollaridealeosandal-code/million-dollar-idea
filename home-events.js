// Home page 3D events calendar. Reads only the public event list; no personal data.
const grid = document.getElementById('homeCalGrid');
const cards = document.getElementById('homeCalCards');
const stage = document.getElementById('homeCalStage');
const nextNode = document.getElementById('homeNextEvent');

if (grid && cards && stage) {
  const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const modes = { online: 'Online', offline: 'In person', hybrid: 'Hybrid' };
  const dayKey = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const priceOf = event => {
    const prices = (Array.isArray(event.plans) && event.plans.length ? event.plans : [{ priceInr: 0 }]).map(plan => Number(plan.priceInr) || 0);
    const paid = prices.filter(Boolean);
    return !paid.length ? 'Free' : prices.includes(0) ? 'Free + paid passes' : `From ₹${Math.min(...paid).toLocaleString('en-IN')}`;
  };

  // Shown only when no real events are published yet, so visitors still see what MDI events look like.
  function examples() {
    // Keep all examples inside one month so the calendar shows the full picture.
    const now = new Date();
    const month = now.getDate() > 8 ? new Date(now.getFullYear(), now.getMonth() + 1, 1) : new Date(now.getFullYear(), now.getMonth(), 1);
    const at = (day, hour) => new Date(month.getFullYear(), month.getMonth(), day, hour, 0, 0).toISOString();
    return [
      { title: 'Founder Networking Night', eventType: 'offline', category: 'Networking', startDatetime: at(10, 18), plans: [{ priceInr: 0 }, { priceInr: 299 }] },
      { title: 'MVP Build Workshop', eventType: 'online', category: 'Workshop', startDatetime: at(17, 11), plans: [{ priceInr: 0 }] },
      { title: 'Demo Day & Investor Meet', eventType: 'hybrid', category: 'Demo day', startDatetime: at(25, 16), plans: [{ priceInr: 499 }] },
    ];
  }

  function render(events, real) {
    const upcoming = events.filter(e => Date.parse(e.endDatetime || e.startDatetime) > Date.now()).sort((a, b) => Date.parse(a.startDatetime) - Date.parse(b.startDatetime));
    const focus = upcoming[0] ? new Date(upcoming[0].startDatetime) : new Date();
    const month = new Date(focus.getFullYear(), focus.getMonth(), 1);
    document.getElementById('homeCalMonth').textContent = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(month);
    document.getElementById('homeCalNote').textContent = real ? `${upcoming.length} UPCOMING` : 'EXAMPLE EVENTS';
    const byDay = new Map();
    upcoming.forEach(event => { const key = dayKey(new Date(event.startDatetime)); byDay.set(key, [...(byDay.get(key) || []), event]); });
    const offset = (month.getDay() + 6) % 7;
    const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const today = dayKey(new Date());
    const cells = [];
    for (let i = 0; i < offset; i += 1) cells.push('<span class="home-cal-day is-blank" aria-hidden="true"></span>');
    for (let day = 1; day <= days; day += 1) {
      const date = new Date(month.getFullYear(), month.getMonth(), day);
      const list = byDay.get(dayKey(date)) || [];
      const classes = ['home-cal-day', list.length ? `has-event mode-${list[0].eventType}` : '', dayKey(date) === today ? 'is-today' : ''].filter(Boolean).join(' ');
      const label = list.length ? `${day}: ${list.map(e => e.title).join(', ')}` : '';
      cells.push(list.length && real
        ? `<a class="${classes}" href="events.html?event=${encodeURIComponent(list[0].slug)}" aria-label="${esc(label)}"><b>${day}</b><i></i></a>`
        : `<span class="${classes}"${list.length ? ` role="img" aria-label="${esc(label)} (example)"` : ' aria-hidden="true"'}><b>${day}</b>${list.length ? '<i></i>' : ''}</span>`);
    }
    grid.innerHTML = cells.join('');

    const shown = upcoming.slice(0, 3);
    cards.innerHTML = shown.map((event, index) => {
      const d = new Date(event.startDatetime);
      const inner = `<span class="home-cal-card-top"><i class="${esc(event.eventType)}"></i>${esc(modes[event.eventType] || 'Event')}${real ? '' : ' · EXAMPLE'}</span><strong>${esc(event.title)}</strong><small>${esc(new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(d))} · ${esc(new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(d))}</small><em>${esc(priceOf(event))}</em>`;
      return real
        ? `<a class="home-cal-card card-${index}" href="events.html?event=${encodeURIComponent(event.slug)}">${inner}</a>`
        : `<div class="home-cal-card card-${index}" aria-hidden="true">${inner}</div>`;
    }).join('');

    if (nextNode) {
      const next = real && upcoming[0];
      nextNode.innerHTML = next
        ? `<span class="home-next-label">NEXT EVENT</span><a href="events.html?event=${encodeURIComponent(next.slug)}"><strong>${esc(next.title)}</strong><small>${esc(new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(new Date(next.startDatetime)))} · ${esc(modes[next.eventType] || '')}</small></a>`
        : '<span class="home-next-label">NEXT EVENT</span><strong>New dates are announced soon</strong><small>The calendar shows the kind of events MDI hosts.</small>';
    }
  }

  // Gentle 3D tilt following the pointer (skipped for reduced motion / touch).
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduce && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    let frame = 0;
    stage.addEventListener('pointermove', event => {
      const rect = stage.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - 0.5;
      const y = (event.clientY - rect.top) / rect.height - 0.5;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { stage.style.setProperty('--cal-ry', `${(x * 10).toFixed(2)}deg`); stage.style.setProperty('--cal-rx', `${(-y * 8).toFixed(2)}deg`); });
    }, { passive: true });
    stage.addEventListener('pointerleave', () => { stage.style.setProperty('--cal-ry', '0deg'); stage.style.setProperty('--cal-rx', '0deg'); });
  }
  if ('IntersectionObserver' in window && !reduce) {
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { stage.classList.add('is-in'); observer.disconnect(); } }, { threshold: 0.25 });
    observer.observe(stage);
  } else stage.classList.add('is-in');

  render(examples(), false);
  import('./firebase-client.js?v=20261120-1')
    .then(client => client.firebaseDataConfigured ? client.mdiDataRequest('/api/events') : { events: [] })
    .then(result => { const events = (result.events || []).filter(e => e.status === 'published'); if (events.some(e => Date.parse(e.endDatetime) > Date.now())) render(events, true); else render(examples(), false); })
    .catch(() => render(examples(), false));
}
