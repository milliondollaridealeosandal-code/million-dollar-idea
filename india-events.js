// "More events across India": hackathons and meetups run by other organisers.
// A hand-kept list (last updated 22 Nov 2026). Register buttons go straight to each host's page.
// Events hide themselves once they have ended, so the list never shows past dates.
export const INDIA_EVENTS = [
  { title: 'Build with Mistral AI', host: 'Nikhil Bhima', kind: 'Meetup', city: 'Bengaluru', venue: '1st Sector, HSR Layout, Bengaluru', start: '2026-11-22T17:30:00+05:30', end: '2026-11-22T22:30:00+05:30', price: 'Free', note: 'Host approval needed', url: 'https://luma.com/67yoq2ja' },
  { title: 'SDC AI workshop', host: 'SDC', kind: 'Workshop', city: '', venue: '', start: '2026-11-22T13:00:00+05:30', end: '2026-11-22T17:00:00+05:30', price: '₹199', url: 'https://pages.razorpay.com/sdc-ai-draperu' },
  { title: 'Festive Hacks', host: 'WeMakeDevs', kind: 'Hackathon', city: 'Bengaluru', venue: 'BIEC, Bengaluru', start: '2026-11-25T08:00:00+05:30', end: '2026-11-25T20:00:00+05:30', prize: 'Trip to Berlin + cash prizes', about: 'One-day in-person hackathon with a sponsored trip to Berlin for the winners.', url: 'https://luma.com/festivehacks' },
  { title: 'Beyond Caching: Powering the Agentic Era (Valkey Meetup)', host: 'Valkey India', kind: 'Meetup', city: 'Bengaluru', venue: 'Mahadevapura, Bengaluru', start: '2026-11-25T10:00:00+05:30', end: '2026-11-25T13:00:00+05:30', price: 'Free', note: 'Host approval needed', url: 'https://luma.com/tnyzgfml' },
  { title: 'Nasscom DeepTech Confluence', host: 'Nasscom DeepTech', kind: 'Conference', city: 'Chennai', venue: 'PTK Nagar, Chennai', start: '2026-11-26T09:00:00+05:30', end: '2026-11-26T17:30:00+05:30', price: 'Free', note: 'Host approval needed', url: 'https://luma.com/nasscom-fo4l' },
  { title: 'Google x Nasscom Mixer', host: 'Community host', kind: 'Meetup', city: 'Hyderabad', venue: 'Izzathnagar, Hyderabad', start: '2026-11-27T18:00:00+05:30', end: '2026-11-27T21:00:00+05:30', price: 'Free', note: 'Host approval needed', url: 'https://luma.com/5dgpmvjb' },
  { title: 'n8n Meetup Hyderabad: Solving Real-World Business Problems', host: 'n8n community', kind: 'Meetup', city: 'Hyderabad', venue: 'Nisum, HITEC City', start: '2026-11-28T09:30:00+05:30', price: 'Free', note: 'Open to all', about: 'Talks and live demos on automating business work, from data pipelines to AI agents.', url: 'https://luma.com/n8n-oee6' },
  { title: 'Women in Systems', host: 'Bengaluru Systems Meetup (Hasgeek)', kind: 'Meetup', city: 'Bengaluru', venue: 'Microsoft, Prestige Business Park, Bellandur', start: '2026-11-28T10:00:00+05:30', end: '2026-11-28T13:30:00+05:30', note: 'Open to everyone · travel grants for tier-2/3 cities', about: 'Short talks and a panel by women engineers on databases, distributed systems, cloud and AI workloads.', url: 'https://hasgeek.com/bengalurusystemsmeetup/women-in-systems2/' },
  { title: 'eChai Startup Demo Day', host: 'eChai Ventures', kind: 'Demo day', city: 'Hyderabad', venue: 'CoKarma, Durgam Cheruvu, HITEC City', start: '2026-11-28T18:00:00+05:30', price: 'Free', about: 'Early-stage founders show what they are building and take questions from the room.', url: 'https://echai.ventures/events/echai-startup-demo-day-in-hyderabad-nov-28-2026' },
  { title: 'Protocol Zero: Boot | Hack | CTF', host: 'IIT Madras CySTAR + ISEA (MeitY) and partners', kind: 'Hackathon', city: 'Chennai', venue: 'Online rounds · final at Shiv Nadar University, Chennai', start: '2026-12-05T09:00:00+05:30', end: '2027-03-13T18:00:00+05:30', deadline: '2026-11-30T23:59:00+05:30', price: 'Free', prize: '₹10 lakh in prizes + internships', note: 'UG/PG students · teams of 2–3 · 18+', about: 'National cybersecurity programme: a mini-CTF, an online bootcamp and hackathon, then an in-person final CTF in March 2027.', url: 'https://unstop.com/p/protocol-zero-centre-for-cybersecurity-trust-and-reliability-iit-madras-cystar-1798676' },
  { title: 'Hack With Hyderabad 4.0', host: 'Hack With India x Devnovate', kind: 'Hackathon', city: 'Hyderabad', venue: 'Microsoft office, Hyderabad', start: '2026-12-18T09:00:00+05:30', deadline: '2026-12-12T23:26:00+05:30', price: 'Free', note: 'All skill levels · teams of 2–6', about: '8-hour AI hackathon with workshops, prizes, meals and internship offers.', url: 'https://devnovate.co/event/hack-with-hyderabad-40' }
];

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const IST = 'Asia/Kolkata';
const fmt = (value, options) => new Intl.DateTimeFormat('en-IN', { timeZone: IST, ...options }).format(new Date(value));
const HOUR = 3600000;
// An event without an end time counts as running for 4 hours.
export const dayKey = value => { const d = new Date(value); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const endsAt = event => new Date(event.end || new Date(new Date(event.start).getTime() + 4 * HOUR)).getTime();

function when(event) {
  const start = new Date(event.start);
  const multiDay = event.end && fmt(event.start, { dateStyle: 'medium' }) !== fmt(event.end, { dateStyle: 'medium' });
  if (multiDay) return `${fmt(start, { day: 'numeric', month: 'short' })} – ${fmt(event.end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return `${fmt(start, { weekday: 'short', day: 'numeric', month: 'short' })} · ${fmt(start, { hour: 'numeric', minute: '2-digit' })}${event.end ? ` – ${fmt(event.end, { hour: 'numeric', minute: '2-digit' })}` : ''} IST`;
}

function card(event, now) {
  const live = new Date(event.start).getTime() <= now;
  const closing = event.deadline && new Date(event.deadline).getTime() - now < 3 * 24 * HOUR && new Date(event.deadline).getTime() > now;
  const tag = live ? 'Happening now' : closing ? `Apply by ${fmt(event.deadline, { day: 'numeric', month: 'short' })}` : event.deadline ? `Apply by ${fmt(event.deadline, { day: 'numeric', month: 'short' })}` : '';
  const meta = [event.price, event.prize ? `🏆 ${event.prize}` : ''].filter(Boolean).join(' · ');
  return `<article class="event-card india-event">
    <div class="event-card-top"><span class="event-type offline"><i></i>${esc(event.city || 'India')}</span><span>${esc(event.kind)}</span></div>
    <h2>${esc(event.title)}</h2>
    <p class="india-host">By ${esc(event.host)}</p>
    ${event.about ? `<p>${esc(event.about)}</p>` : ''}
    <div class="event-card-meta"><span>◷ ${esc(when(event))}</span>${event.venue ? `<span>${esc(event.venue)}</span>` : ''}${meta ? `<span class="event-price">${esc(meta)}</span>` : ''}</div>
    ${event.note || tag ? `<p class="india-note">${tag ? `<b${closing || live ? ' class="is-urgent"' : ''}>${esc(tag)}</b>` : ''}${tag && event.note ? ' · ' : ''}${esc(event.note || '')}</p>` : ''}
    <div class="event-card-actions"><a class="primary india-register" href="${esc(event.url)}" target="_blank" rel="noopener noreferrer">Register on host site ↗</a></div>
  </article>`;
}

function mount() {
  const section = document.getElementById('indiaEvents');
  if (!section) return;
  const list = section.querySelector('#indiaEventList');
  const chips = section.querySelector('#indiaCityFilter');
  const dateNote = section.querySelector('#indiaDateNote');
  let city = 'all';
  let date = null;
  const render = () => {
    const now = Date.now();
    const upcoming = INDIA_EVENTS.filter(event => endsAt(event) > now && (!date || dayKey(event.start) === date)).sort((a, b) => new Date(a.start) - new Date(b.start));
    dateNote.hidden = !date;
    if (date) dateNote.querySelector('span').textContent = `Showing ${upcoming.length ? '' : 'no '}events across India on ${new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}.`;
    if (!upcoming.length && !date) { section.hidden = true; return; }
    section.hidden = false;
    if (city !== 'all' && !upcoming.some(event => event.city === city)) city = 'all';
    const cities = [...new Set(upcoming.map(event => event.city).filter(Boolean))].sort();
    const countFor = name => (name === 'all' ? upcoming : upcoming.filter(event => event.city === name)).length;
    const plural = n => `${n} event${n === 1 ? '' : 's'}`;
    chips.innerHTML = ['all', ...cities].map(name => `<button type="button" class="city-tile" data-city="${esc(name)}" aria-pressed="${name === city}"><strong>${name === 'all' ? 'All cities' : esc(name)}</strong><small>${plural(countFor(name))}</small></button>`).join('');
    const shown = upcoming.filter(event => city === 'all' || event.city === city);
    list.innerHTML = shown.map(event => card(event, now)).join('');
  };
  // The calendar on this page tells us which day was picked (null clears it).
  window.addEventListener('mdi-events-date', event => { date = event.detail || null; render(); });
  dateNote.querySelector('button').addEventListener('click', () => { window.dispatchEvent(new CustomEvent('mdi-events-date-clear')); date = null; render(); });
  chips.addEventListener('click', event => {
    const button = event.target.closest('[data-city]');
    if (!button) return;
    city = button.dataset.city;
    render();
  });
  render();
}

mount();
