const { firebaseConfigured, emailSignIn, emailSignUp, providerSignIn, sendReset, getOAuthRedirectResult, getFounderProfile, isMdiAdmin, getMdiAccess } = window.mdiAuthClient || {};

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const form = $('#authForm');
const status = $('#formStatus');
const mode = document.body.dataset.authMode;
const email = $('#email');
const password = $('#password');
const name = $('#fullName');
const params = new URLSearchParams(location.search);
let authNavigationStarted = false;
let authContinuationStarted = false;
let authContinuationUserId = '';
let authContinuationPromise = null;
let lastAuthenticatedUser = null;
let authRedirectStarted = false;
const allowedNext = new Set(['index.html', 'dashboard.html', 'workspace.html', 'profile.html', 'events.html', 'founder-connect.html', 'funding.html', 'resources.html', 'pre-register.html', 'my-tickets.html', 'team.html', 'admin.html', 'admin-events.html', 'admin-startups.html', 'admin-founders.html', 'admin-funding.html', 'admin-audit.html']);
const hasExplicitNext = allowedNext.has(params.get('next'));
const next = allowedNext.has(params.get('next')) ? params.get('next') : 'profile.html';
// Events and pre-registration deep links carry one extra, validated query value.
const nextEvent = /^[a-z0-9-]{1,150}$/.test(params.get('event') || '') ? params.get('event') : '';
const allowedPlans = new Set(['starter', 'builder', 'builder-pro', 'startup', 'startup-pro']);
const planOrder = ['starter', 'builder', 'builder-pro', 'startup', 'startup-pro'];

function destinationAfterAuth(access = null) {
  const requestedPlan = params.get('plan');
  const activePlanRank = planOrder.indexOf(access?.planCode);
  const requestedPlanRank = planOrder.indexOf(requestedPlan);
  const planIsUpgrade = next === 'index.html' && allowedPlans.has(requestedPlan)
    && access?.paidMember === true
    && activePlanRank >= 0
    && requestedPlanRank > activePlanRank;
  if (access?.member && !hasExplicitNext && !planIsUpgrade) return 'dashboard.html';
  if (access?.paidMember && next === 'index.html' && allowedPlans.has(requestedPlan) && !planIsUpgrade) return 'dashboard.html';
  const destination = new URL(next, location.href);
  const plan = params.get('plan');
  const founder = params.get('founder');
  if (next === 'founder-connect.html' && founder && /^[a-z0-9][a-z0-9_-]{1,29}$/i.test(founder)) {
    destination.searchParams.set('founder', founder);
  }
  if (next === 'events.html' && nextEvent) destination.searchParams.set('event', nextEvent);
  if (next === 'index.html' && allowedPlans.has(plan)) {
    destination.searchParams.set('plan', plan);
    destination.hash = 'pricing';
  }
  return `${destination.pathname.split('/').pop()}${destination.search}${destination.hash}`;
}

$$('a[href="login.html"], a[href="signup.html"]').forEach(link => {
  const target = link.getAttribute('href');
  const preserved = new URLSearchParams();
  if (hasExplicitNext) preserved.set('next', next);
  for (const key of ['plan', 'teamMode', 'teamMin', 'teamMax']) {
    const value = params.get(key);
    if (value && /^[a-z0-9-]{1,24}$/i.test(value)) preserved.set(key, value);
  }
  const founder = params.get('founder');
  if (next === 'founder-connect.html' && founder && /^[a-z0-9][a-z0-9_-]{1,29}$/i.test(founder)) preserved.set('founder', founder);
  if (next === 'events.html' && nextEvent) preserved.set('event', nextEvent);
  if (preserved.size) link.href = `${target}?${preserved.toString()}`;
});

function onboardingUrl() {
  const query = new URLSearchParams();
  query.set('next', next);
  for (const key of ['plan', 'teamMode', 'teamMin', 'teamMax']) {
    const value = params.get(key);
    if (value && /^[a-z0-9-]{1,24}$/i.test(value)) query.set(key, value);
  }
  const founder = params.get('founder');
  if (next === 'founder-connect.html' && founder && /^[a-z0-9][a-z0-9_-]{1,29}$/i.test(founder)) query.set('founder', founder);
  if (next === 'events.html' && nextEvent) query.set('event', nextEvent);
  return `onboarding.html?${query.toString()}`;
}

function continueAfterAuth(user) {
  if (!user || authNavigationStarted) return Promise.resolve();
  if (authContinuationStarted) {
    return authContinuationUserId === user.uid ? authContinuationPromise : Promise.resolve();
  }
  authContinuationStarted = true;
  authContinuationUserId = user.uid;
  lastAuthenticatedUser = user;
  authContinuationPromise = continueAfterAuthOnce(user);
  return authContinuationPromise;
}

function resetAuthContinuation() {
  authContinuationStarted = false;
  authContinuationUserId = '';
  authContinuationPromise = null;
}

function showProfileRetry(user, error) {
  lastAuthenticatedUser = user;
  resetAuthContinuation();
  setBusy(false);
  const detail = error?.status === 401
    ? ' Your sign-in session expired.'
    : error?.status === 403
      ? ' Firebase denied access to your account profile.'
      : error?.status === 503
        ? ' The MDI account database could not be reached.'
        : /timed out/i.test(error?.message || '')
          ? ' The account check took too long.'
          : '';
  setStatus(`You’re signed in, but MDI couldn’t load your account.${detail} Check your connection and retry.`, true);
  const retry = $('#retryAuthContinuation');
  if (retry) retry.hidden = false;
}

async function continueAfterAuthOnce(user) {
  setStatus('You’re signed in. Opening your MDI workspace…');
  setBusy(true, 'Opening workspace…');
  try {
    if (await isMdiAdmin(user)) {
      navigateAfterAuth(next.startsWith('admin-') ? next : 'admin.html');
      return;
    }
    if (next.startsWith('admin')) {
      resetAuthContinuation();
      setBusy(false);
      setStatus('This page could not be found.', true);
      return;
    }
  } catch (error) {
    if (next.startsWith('admin')) {
      showProfileRetry(user, error);
      return;
    }
  }
  let profileTimeout;
  try {
    const profileCheck = Promise.all([getFounderProfile(user), getMdiAccess(user, { refresh: true })]);
    const timeout = new Promise((_, reject) => {
      profileTimeout = setTimeout(() => reject(new Error('The account profile check timed out.')), 6000);
    });
    const [, access] = await Promise.race([profileCheck, timeout]);
    navigateAfterAuth(destinationAfterAuth(access));
  } catch (error) {
    if (error.status === 404) {
      navigateAfterAuth(onboardingUrl());
      return;
    }
    showProfileRetry(user, error);
  } finally {
    clearTimeout(profileTimeout);
  }
}

function navigateAfterAuth(destination) {
  if (authNavigationStarted) return;
  authNavigationStarted = true;
  location.assign(destination);
}

if (firebaseConfigured) {
  // Observe auth once per page. Popup results, redirect results, and restoring
  // the saved Firebase user can all report the same user, so continuation is
  // coalesced above and only one destination can be selected.
  window.mdiAuthClient?.watchAuth?.(user => {
    if (user) continueAfterAuth(user);
  });
  getOAuthRedirectResult().then(result => {
    const user = result?.user || window.mdiAuthClient?.auth?.currentUser;
    if (user) continueAfterAuth(user);
  }).catch(error => {
    if (!authNavigationStarted && !authContinuationStarted) {
      setBusy(false);
      setStatus(authMessage(error), true);
    }
  });
}

function setError(input, message) {
  if (!input) return;
  const field = input.closest('.field-group');
  const error = field?.querySelector('.field-error');
  input.setAttribute('aria-invalid', message ? 'true' : 'false');
  field?.querySelector('.input-wrap')?.classList.toggle('has-error', Boolean(message));
  if (error) { error.textContent = message || ''; error.classList.toggle('is-visible', Boolean(message)); }
}
function setStatus(message, isError = false) {
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('is-error', isError);
}
function authMessage(error) {
  if (error?.code === 'mdi/in-app-browser') {
    return /Android/i.test(navigator.userAgent || '')
      ? `${error.app}'s built-in browser blocks Google sign-in. We're opening this page in Chrome; if it doesn't open, tap ⋮ and choose Open in Chrome, or sign up with your email below.`
      : `${error.app}'s built-in browser blocks Google sign-in. Tap ••• and choose Open in external browser (Safari), or sign up with your email below.`;
  }
  const messages = {
    'auth/invalid-credential': 'That email and password combination wasn’t recognized.',
    'auth/user-not-found': 'No account was found for that email.',
    'auth/wrong-password': 'That email and password combination wasn’t recognized.',
    'auth/email-already-in-use': 'An account already uses this email. Try signing in instead.',
    'auth/weak-password': 'Choose a stronger password with at least 8 characters.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/popup-closed-by-user': 'The sign-in window was closed before finishing.',
    'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.',
    'auth/cancelled-popup-request': 'Another sign-in window is already open. Finish or close it, then try again.',
    'auth/web-storage-unsupported': 'Your browser is blocking the storage needed to finish sign-in. Allow site storage and try again.',
    'auth/account-exists-with-different-credential': 'An account already exists with this email. Sign in with its original method first.',
    'auth/operation-not-allowed': 'This sign-in option isn’t available yet. Use email or another option.',
    'auth/unauthorized-domain': 'Sign-in isn’t available on this web address. Open milliondollaridea.online and try again.',
    'auth/network-request-failed': 'Connection issue. Check your internet and try again.',
    'auth/too-many-requests': 'Too many attempts. Wait a few minutes, or reset your password.',
    'auth/user-disabled': 'This account has been turned off. Contact MDI support for help.',
    'auth/missing-password': 'Enter your password.'
  };
  return messages[error?.code] || 'Something went wrong on our side. Please try again in a moment.';
}
function validEmail(value) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()); }
function validateEmail(input) {
  const error = !validEmail(input.value) ? 'Enter a valid email address.' : '';
  setError(input, error);
  return !error;
}
function validatePassword(input) {
  const error = input.value.length < 8 ? 'Use at least 8 characters.' : '';
  setError(input, error);
  return !error;
}
function setBusy(busy, action = '') {
  form?.querySelectorAll('button').forEach(button => { button.disabled = busy; });
  form?.classList.toggle('is-busy', busy);
  form?.setAttribute('aria-busy', String(busy));
  $$('.provider-button').forEach(button => { button.disabled = busy; });
  const submit = form?.querySelector('.auth-submit span:first-child');
  const submitButton = form?.querySelector('.auth-submit');
  if (!submit || !submitButton) return;
  if (busy) {
    submitButton.dataset.idleLabel ||= submit.textContent;
    submit.textContent = action || 'Working…';
  } else if (submitButton.dataset.idleLabel) {
    submit.textContent = submitButton.dataset.idleLabel;
  }
}

$('#retryAuthContinuation')?.addEventListener('click', () => {
  const user = lastAuthenticatedUser || window.mdiAuthClient?.auth?.currentUser;
  if (user) continueAfterAuth(user);
  else setStatus('Your sign-in has expired. Choose a provider to try again.', true);
});

$$('.password-toggle').forEach(button => button.addEventListener('click', () => {
  const input = button.closest('.input-wrap')?.querySelector('input');
  if (!input) return;
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  button.textContent = reveal ? 'Hide' : 'Show';
  button.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
  button.setAttribute('aria-pressed', String(reveal));
  input.focus();
}));

$$('.input-wrap input').forEach(input => {
  const wrap = input.closest('.input-wrap');
  const update = () => wrap.classList.toggle('has-value', Boolean(input.value));
  input.addEventListener('input', () => { update(); if (input.type === 'email' && input.value) validateEmail(input); });
  input.addEventListener('blur', () => { update(); if (input.type === 'email' && input.value) validateEmail(input); });
  update();
});

if (mode === 'signup' && password) {
  const strength = $('.password-strength');
  const label = $('#strengthLabel');
  password.addEventListener('input', () => {
    const value = password.value;
    let score = 0;
    if (value.length >= 8) score++;
    if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score++;
    if (/\d/.test(value)) score++;
    if (/[^A-Za-z0-9]/.test(value)) score++;
    strength.dataset.level = value ? String(Math.max(1, score)) : '0';
    label.textContent = !value ? 'Add a password' : ['','Getting started','Fair','Good','Strong'][Math.max(1, score)];
    if (value) validatePassword(password);
  });
}

if (form) form.addEventListener('submit', async event => {
  event.preventDefault();
  setStatus('');
  let valid = true;
  if (mode === 'signup' && name) {
    const nameError = name.value.trim().length < 2 ? 'Enter your name.' : '';
    setError(name, nameError);
    valid = !nameError && valid;
  }
  if (!validateEmail(email)) valid = false;
  if (!validatePassword(password)) valid = false;
  if (!valid) { setStatus('Check the highlighted fields and try again.', true); form.querySelector('[aria-invalid="true"]')?.focus(); return; }
  if (!firebaseConfigured) { setStatus('Sign-in is temporarily unavailable. Please try again shortly.', true); return; }
  setBusy(true, mode === 'signup' ? 'Creating account…' : 'Signing in…');
  try {
    let result;
    if (mode === 'signup') result = await emailSignUp(email.value.trim(), password.value, name.value.trim());
    else result = await emailSignIn(email.value.trim(), password.value, form.elements.remember?.checked !== false);
    await continueAfterAuth(result.user);
  } catch (error) {
    setStatus(authMessage(error), true);
  } finally { setBusy(false); }
});

$$('.provider-button').forEach(button => button.addEventListener('click', async () => {
  setStatus('');
  const retryButton = $('#retryAuthContinuation');
  if (retryButton) retryButton.hidden = true;
  if (!firebaseConfigured) { setStatus('Sign-in is temporarily unavailable. Please try again shortly.', true); return; }
  setBusy(true, 'Connecting…');
  const providerLabel = button.querySelector('span:last-child');
  const idleProviderLabel = providerLabel?.textContent || '';
  const providerName = { google: 'Google', github: 'GitHub', apple: 'Apple' }[button.dataset.provider] || 'provider';
  if (providerLabel) providerLabel.textContent = `Connecting ${providerName}…`;
  try {
    const result = await providerSignIn(button.dataset.provider);
    if (result?.redirecting) {
      authRedirectStarted = true;
      return;
    }
    if (result?.user) await continueAfterAuth(result.user);
  }
  catch (error) {
    if (!authContinuationStarted && !authNavigationStarted) setStatus(authMessage(error), true);
  }
  finally {
    if (!authContinuationStarted && !authNavigationStarted && !authRedirectStarted) {
      setBusy(false);
      if (providerLabel) providerLabel.textContent = idleProviderLabel;
    }
  }
}));

const forgotLink = $('#forgotLink');
const recoveryDialog = $('#recoveryDialog');
if (forgotLink && recoveryDialog) {
  forgotLink.addEventListener('click', event => {
    event.preventDefault();
    recoveryDialog.showModal();
    $('#recoveryEmail').value = email.value;
    $('#recoveryEmail').focus();
  });
  $('#recoveryForm').addEventListener('submit', async event => {
    event.preventDefault();
    const input = $('#recoveryEmail');
    const error = $('#recoveryError');
    const recoveryStatus = $('#recoveryStatus');
    error.textContent = validEmail(input.value) ? '' : 'Enter a valid email address.';
    error.classList.toggle('is-visible', Boolean(error.textContent));
    if (error.textContent) return;
    if (!firebaseConfigured) { recoveryStatus.textContent = 'Password reset is temporarily unavailable. Please try again shortly.'; recoveryStatus.classList.add('is-error'); return; }
    try {
      await sendReset(input.value.trim());
      recoveryStatus.textContent = 'If an account exists for this email, a password reset link is on its way.';
      recoveryStatus.classList.remove('is-error');
    } catch (err) {
      recoveryStatus.textContent = authMessage(err);
      recoveryStatus.classList.add('is-error');
    }
  });
}

// Terms and Privacy now link to their published pages (terms.html, privacy.html).
