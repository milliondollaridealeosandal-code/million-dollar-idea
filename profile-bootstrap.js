const loading = document.querySelector('#loadingState');
let finished = false;
window.addEventListener('mdi-profile-finished', () => { finished = true; window.clearTimeout(timeout); }, { once: true });

function showProfileError(title, message) {
  if (loading) loading.hidden = true;
  document.body.innerHTML = `<main class="gate"><section class="gate-card"><span class="label">MILLION DOLLAR IDEA</span><h1>${title}</h1><p>${message}</p><a href="login.html?next=profile.html">Go to sign in ↗</a></section></main>`;
}

const timeout = window.setTimeout(() => {
  if (finished) return;
  showProfileError('Profile is taking too long.', 'The sign-in service or MDI workspace API did not respond. Check your connection and try again.');
}, 9000);

import('./profile.js').then(() => window.clearTimeout(timeout)).catch(error => {
  window.clearTimeout(timeout);
  console.error('Profile could not initialize.', error);
  showProfileError('Profile could not load.', 'MDI could not connect to the profile service. Reload the page or return to sign in.');
});
