import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js';
import * as firebaseAuth from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js';
import { firebaseConfig } from './firebase-config.js?v=20261024-2';

export { firebaseAuth };

const requiredKeys = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'];
export const firebaseConfigured = requiredKeys.every(key => {
  const value = firebaseConfig?.[key];
  return typeof value === 'string' && value.length > 0 && !value.startsWith('YOUR_');
});
export const realtimeDatabaseUrl = String(firebaseConfig?.databaseURL || '').replace(/\/$/, '');
const databaseUrlIsSafe = (() => {
  try { return new URL(realtimeDatabaseUrl).protocol === 'https:'; }
  catch { return false; }
})();

export const app = firebaseConfigured
  ? (getApps().find(item => item.name === '[DEFAULT]') || initializeApp(firebaseConfig))
  : null;
export const auth = app ? firebaseAuth.getAuth(app) : null;
const persistenceReady = auth
  ? firebaseAuth.setPersistence(auth, firebaseAuth.browserLocalPersistence).catch(error => {
    console.warn('Could not enable durable sign-in persistence; Firebase will use its available default.', error);
  })
  : Promise.resolve();
export const authStateReady = auth ? persistenceReady.then(() => auth.authStateReady()) : Promise.resolve();
export const authReady = authStateReady;

async function requireAuth() {
  if (!firebaseConfigured || !auth) throw new Error('Firebase sign-in is not configured.');
  await authReady;
}

export function subscribeAuth(callback) {
  if (!auth) { callback(null); return () => {}; }
  let unsubscribe = () => {};
  let cancelled = false;
  authReady.then(() => {
    if (!cancelled) unsubscribe = firebaseAuth.onAuthStateChanged(auth, callback);
  });
  return () => { cancelled = true; unsubscribe(); };
}

export async function getOAuthRedirectResult() {
  await requireAuth();
  return firebaseAuth.getRedirectResult(auth);
}
export async function emailSignIn(email, password, remember = true) {
  await requireAuth();
  // "Keep me signed in" off = session only (signed out when the browser closes).
  await firebaseAuth.setPersistence(auth, remember ? firebaseAuth.browserLocalPersistence : firebaseAuth.browserSessionPersistence).catch(() => {});
  return firebaseAuth.signInWithEmailAndPassword(auth, email, password);
}
export async function emailSignUp(email, password, displayName) {
  await requireAuth();
  const result = await firebaseAuth.createUserWithEmailAndPassword(auth, email, password);
  if (displayName) await firebaseAuth.updateProfile(result.user, { displayName });
  // Best effort: confirm the address without blocking the new account.
  firebaseAuth.sendEmailVerification(result.user, { url: `${location.origin}/profile.html` }).catch(error => console.warn('Verification email could not be sent.', error?.code || error));
  return result;
}
export async function sendReset(email) {
  await requireAuth();
  return firebaseAuth.sendPasswordResetEmail(auth, email);
}
// Google (and Apple/GitHub through Google-like checks) refuse OAuth inside app web views such as Instagram's,
// Facebook's or TikTok's browser ("disallowed_useragent"). Detect them and send the user to a real browser instead.
export function inAppBrowser(ua = navigator.userAgent || '') {
  if (/Instagram/i.test(ua)) return 'Instagram';
  if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(ua)) return 'Facebook';
  if (/musical_ly|BytedanceWebview|TikTok/i.test(ua)) return 'TikTok';
  if (/\bLine\//i.test(ua)) return 'LINE';
  if (/Snapchat/i.test(ua)) return 'Snapchat';
  if (/LinkedInApp/i.test(ua)) return 'LinkedIn';
  if (/Twitter/i.test(ua)) return 'X';
  return '';
}

export async function providerSignIn(providerName) {
  const app = inAppBrowser();
  if (app) {
    // On Android, reopen this page in Chrome, where Google sign-in works. iOS apps don't allow that, so explain.
    if (/Android/i.test(navigator.userAgent || '')) {
      location.href = `intent://${location.host}${location.pathname}${location.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(location.href)};end`;
    }
    const error = new Error(`${app}'s built-in browser doesn't allow ${providerName === 'google' ? 'Google' : 'this'} sign-in.`);
    error.code = 'mdi/in-app-browser';
    error.app = app;
    throw error;
  }
  await requireAuth();
  let provider;
  if (providerName === 'google') provider = new firebaseAuth.GoogleAuthProvider();
  else if (providerName === 'apple') provider = new firebaseAuth.OAuthProvider('apple.com');
  else if (providerName === 'github') provider = new firebaseAuth.GithubAuthProvider();
  else throw new Error('Unknown sign-in provider.');
  provider.setCustomParameters?.({ prompt: 'select_account' });
  // Popup first on every device: redirect sign-in breaks on browsers that block
  // third-party storage (Safari, newer Chrome) when authDomain differs from the site.
  try {
    return await firebaseAuth.signInWithPopup(auth, provider);
  } catch (error) {
    if (error?.code !== 'auth/popup-blocked' && error?.code !== 'auth/operation-not-supported-in-this-environment') throw error;
    await firebaseAuth.signInWithRedirect(auth, provider);
    return { redirecting: true };
  }
}

export async function readAccountDatabaseValue(path, user) {
  if (!databaseUrlIsSafe) {
    const error = new Error('The MDI account database is not configured.');
    error.status = 503;
    throw error;
  }
  if (!user) throw new Error('Sign in before accessing your MDI account.');
  const safePath = path.split('/').map(segment => encodeURIComponent(segment)).join('/');
  const url = new URL(`${safePath}.json`, `${realtimeDatabaseUrl}/`);

  // Firebase Realtime Database REST evaluates this ID token against the same
  // per-user security rules as the browser SDK.
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await user.getIdToken(attempt > 0);
    url.searchParams.set('auth', token);
    let response;
    try {
      response = await fetch(url, { method: 'GET', cache: 'no-store', headers: { Accept: 'application/json' } });
    } catch {
      const error = new Error('The MDI account database could not be reached.');
      error.status = 503;
      throw error;
    }
    const payload = await response.json().catch(() => ({}));
    if (response.ok) return payload;
    const permissionDenied = /permission denied/i.test(String(payload.error || ''));
    if (response.status === 401 && attempt === 0 && !permissionDenied) continue;
    const error = new Error(response.status === 401
      ? permissionDenied
        ? 'Firebase blocked access to this account record. Check the database access rules.'
        : 'Your sign-in session expired. Sign in again to continue.'
      : response.status === 403 || permissionDenied
        ? 'Firebase blocked access to this account record. Check the database access rules.'
        : response.status === 404
          ? 'The configured MDI account database could not be found.'
          : String(payload.error || 'The MDI account database returned an error.'));
    error.status = permissionDenied ? 403 : response.status === 404 ? 503 : response.status;
    throw error;
  }
}

export async function getFounderProfile(user) {
  const profile = await readAccountDatabaseValue(`mdiProfiles/${user?.uid || ''}`, user);
  if (!profile) {
    const error = new Error('Your MDI profile has not been set up yet.');
    error.status = 404;
    throw error;
  }
  return profile;
}

export async function isMdiAdmin(user) {
  if (!user) return false;
  const token = await user.getIdTokenResult().catch(() => null);
  if (token?.claims?.mdiAdmin === true) return true;
  return (await readAccountDatabaseValue(`mdiAdmins/${user.uid}`, user)) === true;
}

export async function getMdiAccess(user, { refresh = false } = {}) {
  if (!user) return { signedIn: false, paidMember: false, teamMember: false, member: false, planCode: null, teamIds: [] };
  const token = await user.getIdTokenResult(refresh).catch(() => null);
  const paidMember = token?.claims?.mdiPaidMember === true && (!Number(token.claims.mdiPaidUntil) || Number(token.claims.mdiPaidUntil) > Date.now());
  const planCode = paidMember ? token.claims.mdiPaidPlan || null : null;
  if (paidMember) return { signedIn: true, paidMember: true, teamMember: false, member: true, planCode, teamIds: [] };

  const linkedTeams = await readAccountDatabaseValue(`mdiUserTeams/${user.uid}`, user);
  const teamIds = Object.keys(linkedTeams || {});
  const activeTeamIds = (await Promise.all(teamIds.map(async teamId => {
    try {
      const status = await readAccountDatabaseValue(`mdiTeams/${teamId}/status`, user);
      return status === 'active' ? teamId : null;
    } catch (error) {
      if (error?.status === 403) return null;
      throw error;
    }
  }))).filter(Boolean);
  return {
    signedIn: true,
    paidMember: false,
    teamMember: activeTeamIds.length > 0,
    member: activeTeamIds.length > 0,
    planCode: null,
    teamIds: activeTeamIds
  };
}

// Share the same Firebase Auth instance and persistence promise with the
// workspace SDK when a member page loads both modules.
if (auth && !globalThis.mdiAuthClient?.auth) {
  globalThis.mdiAuthClient = Object.freeze({ auth, authReady, authStateReady });
}
