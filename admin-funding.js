import { firebaseConfigured, firebaseDataConfigured, subscribeAuth, mdiDataRequest } from './firebase-client.js?v=20261025-2';

const $ = selector => document.querySelector(selector);
const status = $('#adminStatus');
const list = $('#applicationList');
const gate = $('#adminGate');
const content = $('#adminContent');
let user = null;

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const humanize = value => String(value).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\w/, char => char.toUpperCase());
const displayValue = value => typeof value === 'boolean' ? (value ? 'Yes' : 'No') : Array.isArray(value) ? value.map(displayValue).join(', ') : typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : String(value ?? '').trim() || '—';
const safeLink = value => {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? `<a href="${escapeHTML(url.href)}" target="_blank" rel="noopener noreferrer">${escapeHTML(value)}</a>` : escapeHTML(value); }
  catch { return escapeHTML(value); }
};
const initials = name => String(name || 'Founder').trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() || '').join('') || 'F';
const dateLabel = value => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Date unavailable';

async function api(path) {
  if (!user) throw new Error('Sign in with your MDI admin account.');
  if (window.MDI_LOCAL_DEMO) return JSON.parse(localStorage.getItem('mdi-local-demo-funding-applications-v1') || 'null') || { applications: [{ id: 'demo-funding-1', mode: 'vc', founderName: 'Demo Founder', email: 'demo@local.mdi', workspaceName: 'Northstar Labs', status: 'draft', step: 1, updatedAt: new Date().toISOString(), values: { startupName: 'Northstar Labs', stage: 'Building', targetMarket: 'Learning communities', vcCurrency: 'INR', raiseAmount: '2500000' } }] };
  return mdiDataRequest(path);
}
function showGate(message,error=false){gate.hidden=false;gate.textContent=message;gate.classList.toggle('is-error',error);content.hidden=true;}
function grantAdmin(){gate.hidden=true;content.hidden=false;}

function renderApplication(application) {
  const mode = application.mode === 'vc' ? 'VC funding' : 'Crowdfunding';
  const values = application.values || {};
  const startup = values.companyName || values.startupName || 'Startup name not provided';
  const fields = Object.entries(values).map(([key, value]) => `<div class="funding-detail"><dt>${escapeHTML(humanize(key))}</dt><dd>${safeLink(displayValue(value))}</dd></div>`).join('');
  const id = `application-${application.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  return `<article class="funding-application"><div class="funding-application-head"><div class="funding-app-founder"><span class="funding-app-avatar" aria-hidden="true">${escapeHTML(initials(application.founderName))}</span><div><h3>${escapeHTML(application.founderName || 'Founder')}</h3><p>${escapeHTML(application.email || 'Email unavailable')} · ${escapeHTML(application.workspaceName || 'MDI workspace')}</p></div></div><div class="funding-app-meta"><span class="funding-app-pill">${escapeHTML(mode)}</span><span class="funding-app-pill private">${escapeHTML(application.status || 'draft')}</span></div></div><div class="funding-app-summary"><span>Startup <strong>${escapeHTML(startup)}</strong></span><span>Last saved <strong>${escapeHTML(dateLabel(application.updatedAt))}</strong></span><span>Step <strong>${Number(application.step) + 1}</strong></span></div><button class="funding-app-toggle" type="button" aria-expanded="false" aria-controls="${escapeHTML(id)}">View all saved details <span aria-hidden="true">＋</span></button><dl class="funding-app-details" id="${escapeHTML(id)}" hidden>${fields || '<div class="funding-detail"><dt>Details</dt><dd>No form values were saved.</dd></div>'}</dl></article>`;
}

async function load() {
  if (!firebaseDataConfigured && !window.MDI_LOCAL_DEMO) { showGate('MDI data is not configured for this site.',true); return; }
  status.textContent = 'Loading private funding drafts…';
  try {
    const result = await api('/api/admin/funding-applications');
    grantAdmin();
    const applications = result.applications || [];
    $('#applicationCount').textContent = String(applications.length).padStart(2, '0');
    status.textContent = window.MDI_LOCAL_DEMO ? `${applications.length} sample funding draft · local demo` : `${applications.length} saved draft${applications.length === 1 ? '' : 's'} · newest first`;
    list.innerHTML = applications.length ? applications.map(renderApplication).join('') : '<p class="funding-admin-empty">No saved funding drafts yet. Founder applications will appear here after they sign in and save a draft.</p>';
  } catch (error) {
    if(error.status===401){location.href=`login.html?next=${encodeURIComponent('admin-funding.html')}`;return;}
    showGate(error.status===403?'This account does not have MDI admin access.':'Funding applications could not be loaded. Try again later.',true);
  }
}

list.addEventListener('click', event => {
  const button = event.target.closest('.funding-app-toggle');
  if (!button) return;
  const details = document.getElementById(button.getAttribute('aria-controls'));
  const expanded = button.getAttribute('aria-expanded') === 'true';
  button.setAttribute('aria-expanded', String(!expanded));
  details.hidden = expanded;
  button.innerHTML = expanded ? 'View all saved details <span aria-hidden="true">＋</span>' : 'Hide saved details <span aria-hidden="true">−</span>';
});
$('#refreshApplications').addEventListener('click', load);

if (window.MDI_LOCAL_DEMO) { user = { uid: 'local-demo-user', email: 'demo-admin@local.mdi' }; $('#adminAccount').href = 'profile.html?demo=1'; $('#adminAccount').textContent = 'Demo admin'; load(); }
else if (firebaseConfigured) subscribeAuth(authUser => {
  user = authUser;
  if (user) { $('#adminAccount').href = 'profile.html'; $('#adminAccount').textContent = 'My profile ↗'; showGate('Checking MDI admin access…'); load(); }
  else { showGate('Sign in with your MDI admin account.'); location.href = `login.html?next=${encodeURIComponent('admin-funding.html')}`; }
});
else showGate('Firebase authentication is not configured.',true);
