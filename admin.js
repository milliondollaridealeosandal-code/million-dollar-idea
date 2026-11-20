import { firebaseConfigured, subscribeAuth, ensureMdiAdmin, mdiDataRequest, startMdiAdminIdleTimeout } from './firebase-client.js?v=20261120-4';

const $ = selector => document.querySelector(selector);
const gate = $('#adminGate');
const content = $('#adminContent');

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
    const [eventsResult, startupsResult] = await Promise.all([
      mdiDataRequest('/api/admin/events'),
      mdiDataRequest('/api/admin/startups')
    ]);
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
