// Admin: paid MDI Funding applications — schedule the screening meet and record the decision.
// Every action is authorised by the Worker (requireMdiAdmin, recent sign-in); this page only renders.
import { firebaseConfigured, subscribeAuth, adminListFundingApplications, adminFundingApplicationAction } from './firebase-client.js?v=20261218-1';

const list = document.getElementById('paidList');
const status = document.getElementById('paidStatus');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const RANGES = { 'under-5l': 'Under ₹5 lakh', '5-10l': '₹5–10 lakh', '10-25l': '₹10–25 lakh', '25-50l': '₹25–50 lakh', '50l-1cr': '₹50 lakh–1 crore', '1cr-plus': '₹1 crore+' };
const STATUS = { form_pending: 'Paid · form not submitted', awaiting_meet: 'Submitted · needs a meet date', meet_scheduled: 'Meet scheduled', decided: 'Decided' };
const when = ms => ms ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(ms)) : '—';
const safeLink = url => /^https:\/\//.test(url || '') ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>` : '—';

function render(app) {
  const a = app.application || {};
  const rows = [
    ['Founder', `${esc(app.founderName)} · ${esc(app.email)} · ${esc(app.phone)}`], ['One-liner', esc(a.oneLiner)], ['Sector / stage', `${esc(a.sector)} · ${esc(a.stage)}`],
    ['Raising', esc(RANGES[a.raiseRange] || a.raiseRange)], ['City', esc(a.city)], ['Problem', esc(a.problem)], ['Traction', esc(a.traction)], ['Team', esc(a.team)],
    ['Solution', esc(a.solution)], ['Target customer', esc(a.customer)], ['Founder fit', esc(a.founderFit)],
    ['Commitment', esc(a.commitment)], ['Registration', esc(a.companyStatus)], ['Ownership', esc(a.ownership)],
    ['Market', esc(a.market)], ['Competitors', esc(a.competitors)], ['Business model', esc(a.businessModel)],
    ['Key metrics', esc(a.metrics)], ['Prior funding', esc(a.priorFunding)], ['Milestones', esc(a.milestones)],
    ['Product demo', safeLink(a.demoUrl)], ['Founder video', safeLink(a.founderVideoUrl)],
    ['Use of funds', esc(a.useOfFunds)], ['Deck', safeLink(a.deckUrl)], ['Website', safeLink(a.websiteUrl)], ['Paid', when(app.paidAt)], ['Submitted', when(app.submittedAt)], ['Meet', app.meetAt ? `${when(app.meetAt)} · ${safeLink(app.meetLink)}` : '—'],
  ].filter(([, v]) => v && v !== '—');
  const schedule = ['awaiting_meet', 'meet_scheduled'].includes(app.status) ? `
    <form class="paid-action" data-op="schedule_meet" data-uid="${esc(app.id)}">
      <label>Meet date and time (India)<input type="datetime-local" name="meetAt" required /></label>
      <label>Video link<input type="url" name="meetLink" placeholder="https://meet.google.com/…" required /></label>
      <button class="close-admin" type="submit">${app.status === 'meet_scheduled' ? 'Reschedule and email' : 'Schedule and email'}</button>
    </form>` : '';
  const decide = app.status === 'meet_scheduled' ? `
    <form class="paid-action" data-op="decide" data-uid="${esc(app.id)}">
      <label>Decision<select name="decision" required><option value="">Choose…</option><option value="selected">Selected → introduce to VCs</option><option value="not_selected">Not selected → share profile with VC network</option></select></label>
      <label class="paid-wide">Notes for the founder (optional, sent by email)<textarea name="decisionNote" rows="2" maxlength="1200"></textarea></label>
      <button class="close-admin" type="submit">Record decision and email</button>
    </form>` : '';
  const result = app.status === 'decided' ? `<p class="paid-result"><b>${app.decision === 'selected' ? 'Selected' : 'Not selected'}</b>${app.decisionNote ? ' · ' + esc(app.decisionNote) : ''}</p>` : '';
  return `<article class="funding-application paid-app">
    <div class="funding-application-head"><div><h3>${esc(a.startupName || app.startupName)}</h3><p class="paid-badge">${esc(STATUS[app.status] || app.status)}</p></div></div>
    <dl class="paid-details">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    ${result}${schedule}${decide}
    <p class="paid-msg" role="status"></p>
  </article>`;
}

async function load() {
  status.textContent = 'Loading paid applications…';
  try {
    const { applications = [] } = await adminListFundingApplications();
    status.textContent = `${applications.length} paid application${applications.length === 1 ? '' : 's'} · newest first`;
    list.innerHTML = applications.length ? applications.map(render).join('') : '<p class="funding-admin-empty">No paid applications yet.</p>';
  } catch (error) {
    status.textContent = error.status === 404 ? 'This account does not have MDI admin access.' : (error.message || 'Paid applications could not be loaded.');
  }
}

list.addEventListener('submit', async event => {
  const form = event.target.closest('.paid-action');
  if (!form) return;
  event.preventDefault();
  const msg = form.closest('.paid-app').querySelector('.paid-msg');
  const data = new FormData(form);
  const payload = { applicantUid: form.dataset.uid, operation: form.dataset.op };
  if (payload.operation === 'schedule_meet') {
    const local = String(data.get('meetAt') || '');
    payload.meetAt = local ? new Date(local + ':00+05:30').getTime() : NaN;
    payload.meetLink = String(data.get('meetLink') || '').trim();
  } else {
    payload.decision = String(data.get('decision') || '');
    payload.decisionNote = String(data.get('decisionNote') || '').trim();
    const label = payload.decision === 'selected' ? 'SELECTED' : 'NOT SELECTED';
    if (!payload.decision || !confirm(`Record ${label} and email the founder? This can't be undone from here.`)) return;
  }
  form.querySelector('button').disabled = true;
  msg.textContent = 'Saving and emailing the founder…';
  try { await adminFundingApplicationAction(payload); await load(); }
  catch (error) {
    msg.textContent = error.status === 401 ? 'For safety, sign out and sign in again, then retry within 5 minutes.' : (error.message || 'Could not save.');
    form.querySelector('button').disabled = false;
  }
});
document.getElementById('refreshPaid').addEventListener('click', load);

if (firebaseConfigured) subscribeAuth(user => { if (user) load(); });
