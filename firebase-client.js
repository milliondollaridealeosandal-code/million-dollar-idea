import { firebaseAuth, firebaseConfigured, app, auth, authReady as authStateReady } from './mdi-auth-core.js?v=20261207-1';
const { GoogleAuthProvider, GithubAuthProvider, OAuthProvider, signInWithPopup, signInWithRedirect,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, EmailAuthProvider, reauthenticateWithCredential,
  updateProfile, onAuthStateChanged, signOut, getRedirectResult } = firebaseAuth;
import { getFirestore, doc, getDoc } from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js';
import { getDatabase, ref as databaseRef, get, set, onValue, push, remove, update, runTransaction, query, orderByChild, equalTo } from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-database.js';
import { getStorage, ref as storageRef, uploadBytes, getDownloadURL } from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-storage.js';
import { firebaseConfig } from './firebase-config.js?v=20261024-2';
import { cloudflareConfig } from './cloudflare-config.js?v=20261120-1';
import { assertWorkspaceState, createWorkspaceSeed, normalizeWorkspaceState } from './workspace-schema.js?v=20261025-2';

export function founderReferenceCode(uid) {
  // This is only a candidate. The Worker reserves it against a unique index
  // before it is stored on a profile, so the public code never reveals a UID.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const code = [...bytes].map(byte => alphabet[byte % alphabet.length]).join('');
  return `MDI-${code}`;
}

/** @typedef {import('./types/workspace.d.ts').WorkspaceState} WorkspaceState */
/** @typedef {{uid: string, displayName?: string|null, email?: string|null, photoURL?: string|null}} AuthUser */

export const realtimeDatabaseUrl = (firebaseConfig.databaseURL || '').replace(/\/$/, '');
let databaseUrlIsSafe = false;
if (realtimeDatabaseUrl) {
  try {
    const databaseUrl = new URL(realtimeDatabaseUrl);
    databaseUrlIsSafe = databaseUrl.protocol === 'https:';
  } catch (error) {
    console.error('Firebase Realtime Database URL is invalid.', error);
  }
}
export const realtimeDatabaseConfigured = Boolean(firebaseConfigured && databaseUrlIsSafe);
export const firebaseDataConfigured = realtimeDatabaseConfigured;
export { firebaseConfigured, app, auth };
export const db = app ? getFirestore(app) : null;
export const realtimeDb = app && databaseUrlIsSafe ? getDatabase(app, realtimeDatabaseUrl) : null;
export const storage = app && firebaseConfig.storageBucket && !String(firebaseConfig.storageBucket).startsWith('YOUR_') ? getStorage(app) : null;
// Persistence being configured does not mean Firebase has finished restoring
// the saved user from browser storage. Wait for that first auth state before
// reading auth.currentUser on page entry (for example, when opening a plan after
// OAuth returns to the pricing page).
export { authStateReady };
// Keep the established name consistent: callers that already wait for
// `authReady` must also wait until the persisted user has been restored.
export const authReady = authStateReady;

async function callMdiBackend(action, data = {}) {
  const user = auth?.currentUser;
  if (!user) throw new Error('Sign in before using this MDI feature.');
  if (!cloudflareConfig.backendUrl) {
    throw new Error('The MDI Cloudflare backend URL has not been configured yet.');
  }
  const token = await user.getIdToken();
  let response;
  try {
    response = await fetch(cloudflareConfig.backendUrl.replace(/\/$/, ''), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ action, data })
    });
  } catch (error) {
    console.error('MDI secure backend is unreachable.', error);
    throw new Error('The MDI Cloudflare backend is not deployed or is temporarily unreachable. Please retry after its Worker is available.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = workspaceApiError(result.error || 'The MDI secure backend could not complete that action.', response.status);
    error.code = 'mdi-backend/' + response.status;
    throw error;
  }
  return result.data;
}

// Random, non-identifying ID kept in this browser only, so an event's unique visitors can be counted.
function mdiVisitorId() {
  try {
    let id = localStorage.getItem('mdi-visitor-id');
    if (!/^[a-z0-9]{16,32}$/.test(id || '')) { id = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(36).padStart(2, '0')).join('').slice(0, 20); localStorage.setItem('mdi-visitor-id', id); }
    return id;
  } catch { return ''; }
}

async function fetchPublicMdiEvent(slug, countView = false) {
  await authReady;
  if (!cloudflareConfig.backendUrl) throw new Error('The MDI event service is not configured.');
  const user = auth?.currentUser;
  const headers = {};
  if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  const endpoint = `${cloudflareConfig.backendUrl.replace(/\/$/, '')}/public/events/${encodeURIComponent(slug)}${countView ? `?view=1&vid=${mdiVisitorId()}` : ''}`;
  let response;
  try {
    response = await fetch(endpoint, { headers, cache: 'no-store' });
    const result = await response.json().catch(() => ({}));
    if (response.ok) return result;
    if (response.status !== 404 && response.status < 500) throw workspaceApiError(result.error || 'This event could not be loaded.', response.status);
  } catch (error) {
    if (error?.status && error.status < 500) throw error;
  }
  // The public mirror contains no meeting link; use it as a safe display-only
  // fallback until the Worker is reachable.
  const snapshot = await get(query(databaseRef(realtimeDb, 'mdiPublicEvents'), orderByChild('slug'), equalTo(slug)));
  const event = Object.values(snapshot.val() || {})[0];
  if (!event) throw workspaceApiError('This event is not available.', 404);
  const registered = Boolean(auth?.currentUser && (await get(databaseRef(realtimeDb, `mdiEventRegistrations/${auth.currentUser.uid}/${event.id}`))).val()?.status === 'registered');
  let count = 0;
  try { count = eventCountValue((await get(databaseRef(realtimeDb, `mdiEventCounts/${event.id}`))).val()); } catch { count = 0; }
  return { event: { ...event, registrationCount: count, isFull: event.capacity != null && count >= Number(event.capacity), registered }, registered };
}

// Founder Connect talent listings (people who want to join a startup).
export const getMyTalentListing = () => callMdiBackend('getMyTalentListing');
export const saveTalentListing = listing => callMdiBackend('saveMdiTalentListing', listing);
export async function listTalent() {
  if (!cloudflareConfig.backendUrl) throw new Error('Talent listings are not available right now.');
  let response;
  try { response = await fetch(`${cloudflareConfig.backendUrl.replace(/\/$/, '')}/public/talent`, { cache: 'no-store' }); }
  catch { throw new Error('Talent listings could not load. Check your connection.'); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw workspaceApiError(result.error || 'Talent listings could not load.', response.status);
  return result.talent || [];
}

// Event registration without an account: free sign-up, Razorpay order and payment check.
// The backend identifies a guest by the email they enter; signed-in visitors use their account instead.
export async function guestEventAction(action, data) {
  if (!cloudflareConfig.backendUrl) throw new Error('Event registration is not available right now.');
  let response;
  try {
    response = await fetch(`${cloudflareConfig.backendUrl.replace(/\/$/, '')}/public/event-action`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, data }),
    });
  } catch (error) {
    throw new Error('Connection issue. Check your internet and try again.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw workspaceApiError(result.error || 'Registration could not be completed.', response.status);
  return result.data;
}

// ₹2 pre-registration for 20% off a future MDI subscription.
export const getMdiEarlyAccessStatus = () => callMdiBackend('getMdiEarlyAccessStatus');
export const createMdiEarlyAccessOrder = details => callMdiBackend('createMdiEarlyAccessOrder', details);
export const verifyMdiEarlyAccessPayment = details => callMdiBackend('verifyMdiEarlyAccessPayment', details);
export const getMdiFundingApplication = () => callMdiBackend('getMdiFundingApplication');
export const createMdiFundingApplicationOrder = details => callMdiBackend('createMdiFundingApplicationOrder', details);
export const verifyMdiFundingApplicationPayment = details => callMdiBackend('verifyMdiFundingApplicationPayment', details);
export const submitMdiFundingApplication = details => callMdiBackend('submitMdiFundingApplication', details);
export const adminListFundingApplications = () => callMdiBackend('adminListFundingApplications');
export const adminFundingApplicationAction = details => callMdiBackend('adminFundingApplicationAction', details);

// Loads Razorpay Checkout on demand (no card data ever touches MDI code).
export function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Razorpay checkout could not load. Check your connection and retry.'));
    document.head.append(script);
  });
}

export function subscribeAuth(callback) {
  if (!auth) return () => {};
  let unsubscribe = () => {};
  let cancelled = false;
  authReady.then(() => {
    if (!cancelled) unsubscribe = onAuthStateChanged(auth, callback);
  });
  return () => { cancelled = true; unsubscribe(); };
}

// This custom claim must only be granted by trusted server-side code after a
// paid plan is verified. Never infer paid membership from sign-in or a profile.
export async function hasActiveMdiMembership(user, { refresh = true } = {}) {
  if (!user) return false;
  try {
    const token = await user.getIdTokenResult(refresh);
    return token.claims.mdiPaidMember === true && (!Number(token.claims.mdiPaidUntil) || Number(token.claims.mdiPaidUntil) > Date.now());
  } catch (error) {
    console.warn('Could not verify MDI membership.', error);
    return false;
  }
}

export async function hasActiveMdiTeamMembership(user = auth?.currentUser) {
  if (!user || auth?.currentUser?.uid !== user.uid) return false;
  try {
    return (await getMyTeams()).some(team => team.status === 'active');
  } catch (error) {
    console.warn('Could not verify MDI team membership.', error);
    return false;
  }
}

export async function hasMdiEcosystemAccess(user = auth?.currentUser, { refresh = true } = {}) {
  return await hasActiveMdiMembership(user, { refresh }) || await hasActiveMdiTeamMembership(user);
}

export async function isMdiAdmin(user = auth?.currentUser, { refresh = true } = {}) {
  if (!user) return false;
  try {
    const token = await user.getIdTokenResult(refresh);
    return token.claims.mdiAdmin === true;
  } catch (error) {
    console.warn('Could not verify MDI admin access.', error);
    return false;
  }
}

const PLAN_CATALOG_DEFAULTS = {
  'startup-pro': { name: 'Startup Pro', priceInr: 3000, billing: 'monthly', summary: 'Get a deeper roadmap and dedicated monthly mentorship.', features: 'Everything in Builder Pro\nPersonalized + Pro roadmap\nPilot test, hosting, funding, and VC support\nFree 3-hour monthly mentorship\n40% off offline networking events', enabled: true },
  startup: { name: 'Startup', priceInr: 2000, billing: 'monthly', summary: 'Test with people, prepare the product, and launch.', features: 'Everything in Builder Pro\nPersonalized roadmap and pilot test\nHosting and VC funding support\nFunding guidance\n30% off mentor hours\n40% off offline networking events', enabled: true },
  'builder-pro': { name: 'Builder Pro', priceInr: 700, billing: 'monthly', summary: 'Add founder access and systems that save time.', features: 'Co-founder connections\nMonthly startup meetings\nMonthly top-founder connection\nRoadmaps and team workspace\nFree resources and skills\nWorkflow automation and funding\n40% off offline networking events', enabled: true },
  builder: { name: 'Builder', priceInr: 500, billing: 'monthly', summary: 'Find your people and build a working rhythm.', features: 'Co-founder connections\nMonthly startup meetings\nRoadmap and team workspace\nFree resources and skills\n40% off offline networking events', enabled: true },
  starter: { name: 'Starter', priceInr: 100, billing: 'once', summary: 'A founder-only plan to turn an early idea into a researched direction.', features: 'Idea validation\nHow to research the market\nRoadmap\nBusiness model basics\nBusiness terms', enabled: true }
};

function mergePlanCatalog(value) {
  const rows = value && typeof value === 'object' ? value : {};
  return Object.fromEntries(Object.entries(PLAN_CATALOG_DEFAULTS).map(([code, defaults]) => {
    const saved = rows[code] && typeof rows[code] === 'object' ? rows[code] : {};
    return [code, { ...defaults, ...saved, code }];
  }));
}

export function subscribePlanCatalog(callback, onError = () => {}) {
  if (!realtimeDb) { onError(new Error('Firebase Realtime Database is not configured.')); return () => {}; }
  return onValue(databaseRef(realtimeDb, 'mdiPlanCatalog'), snapshot => callback(mergePlanCatalog(snapshot.val())), onError);
}

// Admin pages: true if this account is an MDI admin. If it isn't flagged yet, ask the
// backend once; it grants admin only to verified emails on its own ADMIN_EMAILS list.
export async function ensureMdiAdmin(user) {
  if (!user) return false;
  if (await isMdiAdmin(user)) return true;
  try {
    await claimMdiAdminAccess();
    return await isMdiAdmin(user);
  } catch (error) {
    if (error?.status && error.status !== 404 && error.status !== 403) console.warn('Admin access check failed.', error.message);
    return false;
  }
}

export async function claimMdiAdminAccess() {
  if (!auth?.currentUser) throw workspaceApiError('Sign in before opening MDI administration.', 401);
  const result = await callMdiBackend('claimMdiAdminAccess');
  await auth.currentUser.getIdToken(true);
  return result;
}

// True when the signed-in admin has an MDI password; Google-only admins confirm with a Google popup instead.
export function adminSignsInWithPassword() {
  return Boolean(auth?.currentUser?.providerData?.some(provider => provider.providerId === 'password'));
}

export async function reauthenticateMdiAdmin(password) {
  await authReady;
  const user = auth?.currentUser;
  if (user && !adminSignsInWithPassword()) {
    if (!user.providerData.some(provider => provider.providerId === 'google.com')) throw new Error('Sign out and sign in again to confirm this change.');
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ login_hint: user.email || '' });
    await firebaseAuth.reauthenticateWithPopup(user, provider);
    await user.getIdToken(true);
    return;
  }
  if (!user?.email || !password) throw new Error('Enter the password for your admin account.');
  const credential = EmailAuthProvider.credential(user.email, password);
  await reauthenticateWithCredential(user, credential);
  await user.getIdToken(true);
}

export function startMdiAdminIdleTimeout(next = 'admin.html') {
  let timer;
  const finish = async () => {
    await signOutUser().catch(() => {});
    location.replace(`login.html?next=${encodeURIComponent(next)}`);
  };
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(finish, 60 * 60 * 1000);
  };
  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach(type => document.addEventListener(type, reset, { passive: true }));
  reset();
}

export async function uploadAdminEventCover(file) {
  await authReady;
  const user = auth?.currentUser;
  const allowed = new Set(['image/png', 'image/jpeg', 'image/webp']);
  if (!user || !await isMdiAdmin(user)) throw workspaceApiError('This page could not be found.', 404);
  if (!storage || !file || !allowed.has(file.type) || file.size > 2 * 1024 * 1024) throw new Error('Choose a PNG, JPG, or WebP image under 2 MB.');
  const safeName = String(file.name || 'cover').replace(/[^A-Za-z0-9._-]/g, '-').slice(-100);
  const path = `event-covers/${user.uid}/${crypto.randomUUID()}-${safeName}`;
  const uploaded = await uploadBytes(storageRef(storage, path), file, { contentType: file.type, cacheControl: 'public,max-age=31536000,immutable' });
  return getDownloadURL(uploaded.ref);
}

export function subscribePublicResources(callback, onError = () => {}) {
  if (!realtimeDb) { onError(new Error('Firebase Realtime Database is not configured.')); return () => {}; }
  return onValue(databaseRef(realtimeDb, 'mdiPublicResources'), snapshot => {
    callback(asObjects(snapshot).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)));
  }, onError);
}

export async function redeemMdiCoupon(planCode, couponCode) {
  await authReady;
  if (!auth?.currentUser) throw new Error('Sign in to apply a coupon to your plan.');
  if (!firebaseConfigured) throw new Error('Firebase is not configured for plan checkout.');
  const result = await callMdiBackend('redeemMdiCoupon', { planCode, couponCode });
  await auth.currentUser.getIdToken(true);
  return result;
}

export async function startMdiRazorpaySubscription(planCode) {
  await authReady;
  if (!auth?.currentUser) throw new Error('Sign in before subscribing to an MDI plan.');
  return callMdiBackend('startMdiRazorpaySubscription', { planCode });
}

export async function verifyMdiRazorpaySubscription({ subscriptionId, paymentId, signature }) {
  await authReady;
  if (!auth?.currentUser) throw new Error('Sign in again to finish your MDI subscription.');
  const result = await callMdiBackend('verifyMdiRazorpaySubscription', { subscriptionId, paymentId, signature });
  if (result.active) await auth.currentUser.getIdToken(true);
  return result;
}

export async function getMdiRazorpaySubscriptionStatus(subscriptionId) {
  await authReady;
  if (!auth?.currentUser) throw new Error('Sign in again to check your MDI subscription.');
  return callMdiBackend('getMdiRazorpaySubscriptionStatus', { subscriptionId });
}

export async function getMdiRazorpayReadiness() {
  await authReady;
  if (!auth?.currentUser) throw new Error('Sign in to check MDI checkout.');
  return callMdiBackend('getMdiRazorpayReadiness');
}

export async function getMdiBillingStatus() {
  await authReady;
  if (!auth?.currentUser) throw new Error('Sign in to view your MDI billing details.');
  return callMdiBackend('getMdiBillingStatus');
}

export async function cancelMdiRazorpaySubscription() {
  await authReady;
  if (!auth?.currentUser) throw new Error('Sign in to manage your MDI subscription.');
  return callMdiBackend('cancelMdiRazorpaySubscription');
}

export async function getOAuthRedirectResult() {
  if (!auth) return null;
  await authStateReady;
  return getRedirectResult(auth);
}

export async function emailSignIn(email, password) {
  await authReady;
  return signInWithEmailAndPassword(auth, email, password);
}

export async function emailSignUp(email, password, displayName) {
  await authReady;
  const result = await createUserWithEmailAndPassword(auth, email, password);
  if (displayName) await updateProfile(result.user, { displayName });
  return result;
}

export async function sendReset(email) {
  await authReady;
  return sendPasswordResetEmail(auth, email);
}

export async function providerSignIn(providerName) {
  await authReady;
  let provider;
  if (providerName === 'google') provider = new GoogleAuthProvider();
  else if (providerName === 'apple') provider = new OAuthProvider('apple.com');
  else if (providerName === 'github') provider = new GithubAuthProvider();
  else throw new Error('Unknown sign-in provider.');
  provider.setCustomParameters?.({ prompt: 'select_account' });
  if (window.matchMedia('(max-width: 760px)').matches) {
    await signInWithRedirect(auth, provider);
    return { redirecting: true };
  }
  return signInWithPopup(auth, provider);
}

export async function signOutUser() {
  await authReady;
  if (auth) await signOut(auth);
}

function workspaceApiError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function requireRealtimeDatabase(user, workspace = null) {
  if (!realtimeDatabaseConfigured || !realtimeDb) throw new Error('Firebase Realtime Database is not configured. Add its Database URL to the local Firebase settings.');
  if (!user) throw new Error('Sign in before accessing workspace data.');
  if (workspace?.teamId) return databaseRef(realtimeDb, `mdiTeamWorkspaces/${workspace.teamId}`);
  return databaseRef(realtimeDb, `mdiWorkspaces/${user.uid}`);
}

async function readFirebaseWorkspace(user, workspace = null) {
  const target = requireRealtimeDatabase(user, workspace);
  const snapshot = await get(target);
  if (!snapshot.exists()) return null;
  const record = snapshot.val();
  const ownerUid = workspace?.teamId || user.uid;
  const normalized = normalizeWorkspaceState(record?.data, ownerUid, Boolean(workspace?.teamId));
  assertWorkspaceState(normalized, ownerUid);
  if (JSON.stringify(normalized) !== JSON.stringify(record?.data)) {
    // Older records can lack collections now required by the workspace UI.
    // Add only safe defaults in a transaction so concurrent edits are retained.
    const migrated = await runTransaction(target, current => {
      if (!current || !current.data || typeof current.data !== 'object') return current;
      const repaired = normalizeWorkspaceState(current.data, ownerUid, Boolean(workspace?.teamId));
      if (JSON.stringify(repaired) === JSON.stringify(current.data)) return current;
      return { ...current, data: repaired, updatedAt: Math.max(Date.now(), Number(current.updatedAt || 0) + 1) };
    }, { applyLocally: false });
    const saved = migrated.snapshot.val();
    if (!saved?.data) throw new Error('Your workspace changed while it was being repaired. Reload and try again.');
    const savedData = normalizeWorkspaceState(saved.data, ownerUid, Boolean(workspace?.teamId));
    assertWorkspaceState(savedData, ownerUid);
    return { data: savedData, updatedAt: Number(saved.updatedAt) || 0 };
  }
  return { data: normalized, updatedAt: Number(record.updatedAt) || 0 };
}

async function writeFirebaseWorkspace(user, data, workspace = null) {
  const workspaceId = workspace?.teamId || user.uid;
  assertWorkspaceState(data, workspaceId);
  const { createdAt, updatedAt, ...payload } = data;
  const target = requireRealtimeDatabase(user, { teamId: workspace?.teamId });
  const result = await runTransaction(target, current => {
    const nextUpdatedAt = Math.max(Date.now(), Number(current?.updatedAt || 0) + 1);
    if (!current) return { data: payload, updatedAt: nextUpdatedAt };
    const base = workspace?.baseData;
    if (!base) return current;
    const remote = current.data || {};
    const merged = mergeWorkspaceChanges(base, payload, remote);
    return { ...current, data: merged, updatedAt: nextUpdatedAt };
  }, { applyLocally: false });
  const saved = result.snapshot.val();
  if (!saved?.data) throw new Error('The workspace could not be saved. Reload and try again.');
  assertWorkspaceState(saved.data, workspaceId);
  return saved;
}

function sameWorkspaceValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mergeWorkspaceRecords(baseList = [], localList = [], remoteList = []) {
  const base = new Map((Array.isArray(baseList) ? baseList : []).filter(item => item?.id).map(item => [item.id, item]));
  const local = new Map((Array.isArray(localList) ? localList : []).filter(item => item?.id).map(item => [item.id, item]));
  const remote = new Map((Array.isArray(remoteList) ? remoteList : []).filter(item => item?.id).map(item => [item.id, item]));
  const merged = new Map(remote);
  for (const [id, before] of base) {
    const localItem = local.get(id);
    const remoteItem = remote.get(id);
    if (!localItem) {
      if (remoteItem && sameWorkspaceValue(remoteItem, before)) merged.delete(id);
      continue;
    }
    if (!sameWorkspaceValue(localItem, before) && (!remoteItem || sameWorkspaceValue(remoteItem, before))) merged.set(id, localItem);
  }
  for (const [id, item] of local) if (!base.has(id) && !remote.has(id)) merged.set(id, item);
  return [...merged.values()];
}

function mergeWorkspaceObject(baseValue, localValue, remoteValue) {
  const base = baseValue && typeof baseValue === 'object' ? baseValue : {};
  const local = localValue && typeof localValue === 'object' ? localValue : {};
  const remote = remoteValue && typeof remoteValue === 'object' ? remoteValue : {};
  const merged = { ...remote };
  for (const key of new Set([...Object.keys(base), ...Object.keys(local)])) {
    if (!Object.hasOwn(local, key)) {
      if (Object.hasOwn(remote, key) && sameWorkspaceValue(remote[key], base[key])) delete merged[key];
    } else if (!sameWorkspaceValue(local[key], base[key]) && (!Object.hasOwn(remote, key) || sameWorkspaceValue(remote[key], base[key]))) {
      merged[key] = local[key];
    }
  }
  return merged;
}

function mergeWorkspaceSpaces(baseList = [], localList = [], remoteList = []) {
  const base = new Set(Array.isArray(baseList) ? baseList : []);
  const local = new Set(Array.isArray(localList) ? localList : []);
  const remote = new Set(Array.isArray(remoteList) ? remoteList : []);
  for (const value of base) if (!local.has(value) && remote.has(value)) remote.delete(value);
  for (const value of local) if (!base.has(value)) remote.add(value);
  return [...remote];
}

function mergeWorkspaceChanges(base, local, remote) {
  const merged = { ...remote };
  const serverOwnedFields = new Set(['name', 'user', 'username', 'founderStage', 'ownerUid', 'teamId']);
  for (const key of new Set([...Object.keys(base || {}), ...Object.keys(local || {})])) {
    if (serverOwnedFields.has(key)) continue;
    if (['tasks', 'meetings', 'pages', 'projects', 'funding'].includes(key)) {
      merged[key] = mergeWorkspaceRecords(base?.[key], local?.[key], remote?.[key]);
    } else if (key === 'spaces') {
      merged[key] = mergeWorkspaceSpaces(base?.[key], local?.[key], remote?.[key]);
    } else if (key === 'activity') {
      merged.activity = mergeWorkspaceRecords(base?.activity, local?.activity, remote?.activity)
        .sort((a, b) => String(b.time || '').localeCompare(String(a.time || ''))).slice(0, 100);
    } else if (key === 'fundingApplications' || key === 'notifications') {
      merged[key] = mergeWorkspaceObject(base?.[key], local?.[key], remote?.[key]);
    } else if (!sameWorkspaceValue(local?.[key], base?.[key]) && sameWorkspaceValue(remote?.[key], base?.[key])) {
      merged[key] = local[key];
    }
  }
  return merged;
}

async function syncProfileToMemberships(user, profile) {
  const teamsRef = databaseRef(realtimeDb, 'mdiTeams');
  const userTeamsRef = databaseRef(realtimeDb, `mdiUserTeams/${user.uid}`);
  const [ownedSnapshot, membershipsSnapshot] = await Promise.all([
    get(query(teamsRef, orderByChild('ownerUid'), equalTo(user.uid))), get(userTeamsRef)
  ]);
  const teamIds = new Set([
    ...Object.keys(ownedSnapshot.val() || {}),
    ...Object.keys(membershipsSnapshot.val() || {})
  ]);
  const changes = {};
  const jobTitle = [...(profile.skills || []), profile.otherSkill || ''].filter(Boolean).join(', ').slice(0, 300);
  for (const teamId of teamIds) {
    const [teamSnapshot, memberSnapshot] = await Promise.all([
      get(databaseRef(realtimeDb, `mdiTeams/${teamId}`)),
      get(databaseRef(realtimeDb, `mdiTeamMembers/${teamId}/${user.uid}`))
    ]);
    const team = teamSnapshot.val();
    const member = memberSnapshot.val();
    if (!team || !member || member.teamId !== teamId) continue;
    changes[`mdiTeamMembers/${teamId}/${user.uid}/username`] = profile.username;
    changes[`mdiTeamMembers/${teamId}/${user.uid}/displayName`] = profile.displayName;
    if (member.role === 'member') changes[`mdiTeamMembers/${teamId}/${user.uid}/jobTitle`] = jobTitle;
    if (team.ownerUid !== user.uid || profile.isFounder !== true) continue;

    const startupName = profile.startupName || `${profile.displayName} startup`;
    changes[`mdiTeams/${teamId}/name`] = startupName;
    changes[`mdiTeams/${teamId}/ownerName`] = profile.displayName;
    changes[`mdiTeams/${teamId}/ownerUsername`] = profile.username;
    changes[`mdiTeams/${teamId}/founderStage`] = profile.founderStage;
    changes[`mdiTeams/${teamId}/updatedAt`] = profile.updatedAt;
    if (profile.founderStage !== team.founderStage) {
      const rosterSnapshot = await get(databaseRef(realtimeDb, `mdiTeamMembers/${teamId}`));
      rosterSnapshot.forEach((rosterMember) => {
        changes[`mdiTeamMembers/${teamId}/${rosterMember.key}/founderStage`] = profile.founderStage;
      });
    }
    if (team.status === 'active') {
      const workspaceRef = databaseRef(realtimeDb, `mdiTeamWorkspaces/${teamId}`);
      if ((await get(workspaceRef)).exists()) {
        changes[`mdiTeamWorkspaces/${teamId}/data/name`] = startupName;
        changes[`mdiTeamWorkspaces/${teamId}/data/user`] = profile.displayName;
        changes[`mdiTeamWorkspaces/${teamId}/data/username`] = profile.username;
        changes[`mdiTeamWorkspaces/${teamId}/data/founderStage`] = profile.founderStage;
        changes[`mdiTeamWorkspaces/${teamId}/updatedAt`] = profile.updatedAt;
      }
    }
  }
  if (!teamIds.size && await hasActiveMdiMembership(user)) {
    const workspaceRef = databaseRef(realtimeDb, `mdiWorkspaces/${user.uid}`);
    if ((await get(workspaceRef)).exists()) {
      changes[`mdiWorkspaces/${user.uid}/data/name`] = profile.isFounder ? profile.startupName : profile.displayName;
      changes[`mdiWorkspaces/${user.uid}/data/user`] = profile.displayName;
      changes[`mdiWorkspaces/${user.uid}/data/username`] = profile.username;
      if (profile.isFounder) changes[`mdiWorkspaces/${user.uid}/data/founderStage`] = profile.founderStage;
      changes[`mdiWorkspaces/${user.uid}/updatedAt`] = profile.updatedAt;
    }
  }
  if (Object.keys(changes).length) await update(databaseRef(realtimeDb), changes);
}

// Realtime Database reports refusals as code PERMISSION_DENIED on writes but as a plain "Permission denied" on get().
export const isPermissionDenied = error => error?.code === 'PERMISSION_DENIED' || /permission[_ ]denied/i.test(error?.message || '');

async function profileRequest(user, method = 'GET', profile) {
  if (!realtimeDatabaseConfigured || !realtimeDb) throw new Error('Firebase Realtime Database is not configured.');
  if (!user) throw new Error('Sign in before accessing your MDI profile.');
  const profileRef = databaseRef(realtimeDb, `mdiProfiles/${user.uid}`);
  if (method === 'GET') {
    const snapshot = await get(profileRef);
    if (!snapshot.exists()) throw workspaceApiError('Your MDI profile has not been set up yet.', 404);
    return snapshot.val();
  }
  const displayName = String(profile?.displayName || '').trim();
  const username = String(profile?.username || '').trim().toLowerCase();
  const isFounder = profile?.isFounder === undefined || profile.isFounder === true || profile.isFounder === 'true';
  const skills = Array.isArray(profile?.skills) ? [...new Set(profile.skills.map(item => String(item).trim()).filter(item => item && item.length <= 80))].slice(0, 32) : [];
  const otherSkill = String(profile?.otherSkill || '').trim();
  const startupName = String(profile?.startupName || '').trim();
  const founderStage = String(profile?.founderStage || '').trim();
  const currentSnapshot = await get(profileRef);
  const currentProfile = currentSnapshot.exists() ? currentSnapshot.val() : null;
  if (currentProfile && currentProfile.isFounder !== isFounder) throw workspaceApiError('Your founder or contributor account type cannot be changed from profile settings.', 403);
  let founderCode = isFounder ? String(profile?.founderCode || currentProfile?.founderCode || founderReferenceCode(user.uid)).trim() : '';
  if (isFounder) {
    const reservedCode = await callMdiBackend('reserveMdiFounderCode', { preferred: founderCode });
    founderCode = String(reservedCode?.founderCode || '').trim();
  }
  const listedInFounderConnect = isFounder && (profile?.listedInFounderConnect === undefined ? currentProfile?.listedInFounderConnect === true : profile.listedInFounderConnect === true);
  const founderAttested = isFounder && (profile?.founderAttested === undefined ? currentProfile?.founderAttested === true : profile.founderAttested === true);
  const lookingFor = isFounder ? String(profile?.lookingFor ?? currentProfile?.lookingFor ?? '').trim() : '';
  const sector = isFounder ? String(profile?.sector ?? currentProfile?.sector ?? '').trim() : '';
  const summary = isFounder ? String(profile?.summary ?? currentProfile?.summary ?? '').trim() : '';
  const customerProblem = isFounder ? String(profile?.customerProblem ?? currentProfile?.customerProblem ?? '').trim() : '';
  const currentNeed = isFounder ? String(profile?.currentNeed ?? currentProfile?.currentNeed ?? '').trim() : '';
  const location = isFounder ? String(profile?.location ?? currentProfile?.location ?? '').trim() : '';
  const commitmentOptions = ['Equity-based','Paid','Trial','Open to discussing'];
  const commitmentValue = isFounder ? String(profile?.commitment ?? currentProfile?.commitment ?? '').trim() : '';
  const commitment = commitmentOptions.includes(commitmentValue) ? commitmentValue : '';
  // Investor role (stored as a non-founder) and founder fundraising. Values are checked against fixed lists.
  const moneyRanges = ['under-5l', '5-10l', '10-25l', '25-50l', '50l-1cr', '1cr-plus'];
  const investSectorOptions = ['AI & data', 'Software & SaaS', 'Finance & fintech', 'Healthcare & biotech', 'Education & learning', 'Consumer & retail', 'Climate & energy', 'Food & agriculture', 'Media & entertainment', 'Mobility & logistics', 'Manufacturing & hardware', 'Real estate & construction', 'Professional services', 'Other'];
  const requestedType = String(profile?.accountType ?? currentProfile?.accountType ?? '').trim();
  const accountType = isFounder ? 'founder' : requestedType === 'investor' ? 'investor' : 'contributor';
  const isInvestor = accountType === 'investor';
  const seekingInvestment = isFounder && (profile?.seekingInvestment ?? currentProfile?.seekingInvestment) === true;
  const fundingAsk = seekingInvestment ? String(profile?.fundingAsk ?? currentProfile?.fundingAsk ?? '').trim() : '';
  const investorType = isInvestor ? String(profile?.investorType ?? currentProfile?.investorType ?? '').trim() : '';
  const investRange = isInvestor ? String(profile?.investRange ?? currentProfile?.investRange ?? '').trim() : '';
  const rawSectors = isInvestor ? (Array.isArray(profile?.investSectors) ? profile.investSectors : currentProfile?.investSectors || []) : [];
  const investSectors = [...new Set(rawSectors.map(item => String(item).trim()))].filter(item => investSectorOptions.includes(item));
  if (seekingInvestment && !moneyRanges.includes(fundingAsk)) throw new Error('Choose how much you are raising.');
  if (isInvestor && !['angel', 'vc'].includes(investorType)) throw new Error('Choose angel investor or VC.');
  if (isInvestor && !moneyRanges.includes(investRange)) throw new Error('Choose how much you usually invest in one startup.');
  if (isInvestor && (investSectors.length < 1 || investSectors.length > 3)) throw new Error('Pick one to three industries you want to invest in.');
  if (!/^[a-z0-9_]{3,20}$/.test(username)) throw new Error('Username must be 3–20 characters using letters, numbers, or underscores.');
  if (displayName.length < 2 || displayName.length > 80) throw new Error('Enter your name (2–80 characters).');
  if (isFounder && (startupName.length < 2 || startupName.length > 100)) throw new Error('Enter your startup or idea name (2–100 characters).');
  if (isFounder && !['idea', 'validation', 'building', 'launch'].includes(founderStage)) throw new Error('Choose your current founder stage.');
  if (isFounder && sector.length > 60) throw new Error('Keep the startup industry under 60 characters.');
  if (isFounder && (founderCode.length < 8 || founderCode.length > 180)) throw new Error('Your unique startup code could not be created. Please retry.');
  if (accountType === 'contributor' && !skills.length && !otherSkill) throw new Error('Choose at least one skill or add another role.');
  if (otherSkill.length > 80 || sector.length > 60 || lookingFor.length > 500 || summary.length > 500 || customerProblem.length > 500 || currentNeed.length > 300 || location.length > 100) throw new Error('Keep the role, sector, and startup listing details within their character limits.');
  if (listedInFounderConnect && !founderAttested) throw new Error('Confirm you are a founder before listing your startup.');
  if (listedInFounderConnect) {
    const missingListingDetails = [customerProblem.length < 10 && 'problem statement (at least 10 characters)', !lookingFor && 'at least one open role', !commitment && 'team commitment', !location && 'location'].filter(Boolean);
    if (missingListingDetails.length) throw new Error(`Your startup draft is still private. Add ${missingListingDetails.join(', ')} before listing it.`);
  }
  const saved = {
    username, displayName, isFounder, skills, otherSkill,
    startupName: isFounder ? startupName : '',
    founderStage: isFounder ? founderStage : '',
    sector: isFounder ? sector : '',
    founderCode,
    listedInFounderConnect, founderAttested, lookingFor, sector, summary, customerProblem, currentNeed, location, commitment,
    accountType, seekingInvestment, fundingAsk, investorType, investRange, investSectors,
    ...(currentProfile?.adminStartupStatus ? { adminStartupStatus: currentProfile.adminStartupStatus, adminStartupRemovedAt: currentProfile.adminStartupRemovedAt } : {}),
    ...(user.email ? { email: user.email } : {}),
    onboardingComplete: true,
    updatedAt: Date.now()
  };
  const oldUsername = currentProfile?.username || '';
  const changingUsername = Boolean(oldUsername && oldUsername !== username);
  const newClaimRef = databaseRef(realtimeDb, `mdiUsernameClaims/${username}`);
  const oldClaimRef = oldUsername ? databaseRef(realtimeDb, `mdiUsernameClaims/${oldUsername}`) : null;
  const newDirectoryRef = databaseRef(realtimeDb, `mdiUsernameDirectory/${username}`);
  const oldDirectoryRef = oldUsername ? databaseRef(realtimeDb, `mdiUsernameDirectory/${oldUsername}`) : null;
  const newPublicRef = databaseRef(realtimeDb, `mdiFounderDirectory/${username}`);
  const oldPublicRef = oldUsername ? databaseRef(realtimeDb, `mdiFounderDirectory/${oldUsername}`) : null;
  // A Founder Connect listing is only readable once its username is claimed by this user (or the founder is verified).
  // For a username nobody has claimed yet the read is refused, but no listing can exist there, so treat it as empty.
  const emptySnapshot = { exists: () => false, val: () => null };
  const readListing = ref => get(ref).catch(error => {
    if (isPermissionDenied(error)) return emptySnapshot;
    throw error;
  });
  const [newClaimBefore, oldClaimBefore, newDirectoryBefore, oldDirectoryBefore, newPublicBefore, oldPublicBefore] = await Promise.all([
    get(newClaimRef), oldClaimRef ? get(oldClaimRef) : Promise.resolve(null),
    get(newDirectoryRef), oldDirectoryRef ? get(oldDirectoryRef) : Promise.resolve(null),
    readListing(newPublicRef), oldPublicRef && changingUsername ? readListing(oldPublicRef) : Promise.resolve(null)
  ]);
  const newClaimValue = newClaimBefore.val();
  if (newClaimValue && newClaimValue !== user.uid) throw workspaceApiError('That username is already taken. Try another one.', 409);
  const coreChanges = {
    [`mdiProfiles/${user.uid}`]: saved,
    [`mdiUsernameDirectory/${username}`]: { uid: user.uid, displayName, username }
  };
  if (changingUsername) {
    coreChanges[`mdiUsernameDirectory/${oldUsername}`] = null;
    coreChanges[`mdiUsernameClaims/${oldUsername}`] = null;
  }
  try {
    // Reserve first so the profile and directory can be committed together.
    await set(newClaimRef, user.uid);
    await update(databaseRef(realtimeDb), coreChanges);
    if (listedInFounderConnect && founderAttested && saved.adminStartupStatus !== 'removed') {
      const ownedTeams = await get(query(databaseRef(realtimeDb, 'mdiTeams'), orderByChild('ownerUid'), equalTo(user.uid)));
      const activeTeam = Object.entries(ownedTeams.val() || {}).map(([id, team]) => ({ id, ...team })).find(team => team.status === 'active');
      await set(newPublicRef, { username, displayName, startupName, founderStage, founderCode, lookingFor, sector, summary, customerProblem, currentNeed, location, commitment, teamId: activeTeam?.id || '', updatedAt: saved.updatedAt });
    } else {
      await remove(newPublicRef);
    }
    if (changingUsername) await remove(oldPublicRef);
    if (changingUsername) {
      const verifiedIndex = databaseRef(realtimeDb, `mdiVerifiedFounders/${user.uid}/username`);
      if ((await get(verifiedIndex).catch(() => null))?.exists()) await set(verifiedIndex, username).catch(error => console.warn('Verified founder index could not be updated.', error));
    }
    await syncProfileToMemberships(user, saved);
  } catch (error) {
    try {
      if (changingUsername && oldClaimBefore?.val() === user.uid) await set(oldClaimRef, user.uid);
      await update(databaseRef(realtimeDb), {
        [`mdiProfiles/${user.uid}`]: currentProfile,
        [`mdiUsernameDirectory/${username}`]: newDirectoryBefore.val(),
        ...(changingUsername ? {
          [`mdiUsernameDirectory/${oldUsername}`]: oldDirectoryBefore.val(),
          [`mdiUsernameClaims/${oldUsername}`]: oldClaimBefore?.val() ?? null
        } : {}),
        [`mdiUsernameClaims/${username}`]: newClaimValue ?? null
      });
      await (newPublicBefore.exists() ? set(newPublicRef, newPublicBefore.val()) : remove(newPublicRef));
      if (changingUsername && oldPublicBefore?.exists()) await set(oldPublicRef, oldPublicBefore.val());
    } catch (rollbackError) {
      console.error('Could not restore the previous MDI profile after a failed save.', rollbackError);
    }
    if (isPermissionDenied(error)) {
      throw workspaceApiError('That username is already taken, or Firebase rejected one of the profile updates. Check your profile permissions and try again.', 409);
    }
    throw error;
  }
  return saved;
}

export async function getFounderProfile(user) {
  return profileRequest(user);
}

export async function saveFounderProfile(user, profile) {
  return profileRequest(user, 'PUT', profile);
}

export async function lookupFounder(username) {
  const user = auth?.currentUser;
  if (!user) throw new Error('Sign in to search MDI profiles.');
  const normalized = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(normalized)) throw new Error('Enter a valid MDI username.');
  const snapshot = await get(databaseRef(realtimeDb, `mdiUsernameDirectory/${normalized}`));
  if (!snapshot.exists()) throw workspaceApiError('No MDI account uses that username.', 404);
  return snapshot.val();
}

function requireSignedIn() {
  const user = auth?.currentUser;
  if (!user) throw new Error('Sign in before using this MDI feature.');
  if (!realtimeDatabaseConfigured || !realtimeDb) throw new Error('Connect MDI to Firebase Realtime Database first.');
  return user;
}

const asObjects = snapshot => Object.entries(snapshot.val() || {}).map(([id, value]) => ({ id, ...value }));
const eventCountValue = value => typeof value === 'object' && value !== null ? Number(value.count) || 0 : Number(value) || 0;
async function byUser(path, field, uid) {
  const snap = await get(query(databaseRef(realtimeDb, path), orderByChild(field), equalTo(uid)));
  return asObjects(snap);
}
const serviceError = (message, status = 400) => workspaceApiError(message, status);

async function createConnection(username, message = '', experience = '', application = {}) {
  const user = requireSignedIn();
  const senderSnap = await get(databaseRef(realtimeDb, `mdiProfiles/${user.uid}`));
  const sender = senderSnap.val();
  if (!sender?.onboardingComplete) throw serviceError('Complete your MDI profile before sending requests.', 403);
  const target = await lookupFounder(username);
  if (target.uid === user.uid) throw serviceError('You cannot send a connection request to yourself.');
  const publicSnap = await get(databaseRef(realtimeDb, `mdiFounderDirectory/${String(username).toLowerCase()}`)).catch(() => null);
  if (!publicSnap?.exists()) throw serviceError('That founder is not currently listed in Founder Connect. Only MDI-verified founders accept applications.', 404);
  if (String(message).length > 500) throw serviceError('Keep your note under 500 characters.');
  const listing = publicSnap.val();
  const teamId = String(listing.teamId || '');
  experience = String(experience || '').trim();
  if (experience.length < 50 || experience.length > 1200) throw serviceError('Describe your relevant experience in at least 50 characters (up to 1,200).');
  const applicationSkills = [...new Set((Array.isArray(application.skills) ? application.skills : []).map(value => String(value).trim()).filter(Boolean))].slice(0, 8);
  const experienceYears = Number(application.experienceYears);
  if (!applicationSkills.length || applicationSkills.some(skill => skill.length > 80)) throw serviceError('Choose at least one relevant skill from the list.');
  if (!Number.isFinite(experienceYears) || experienceYears < 0 || experienceYears > 60) throw serviceError('Enter your relevant experience in years.');
  const applicationRole = String(application.role || '').trim().slice(0, 120);
  if (!applicationRole) throw serviceError('Choose the role you are applying for.');
  const applicationUrl = (value, label) => {
    const input = String(value || '').trim();
    if (!input) return '';
    let parsed;
    try { parsed = new URL(input); } catch { throw serviceError(`Enter a valid ${label} link.`); }
    if (parsed.protocol !== 'https:' || input.length > 500) throw serviceError(`${label} links must use HTTPS and be under 500 characters.`);
    return parsed.href;
  };
  const portfolioUrl = applicationUrl(application.portfolioUrl, 'portfolio');
  const linkedinUrl = applicationUrl(application.linkedinUrl, 'LinkedIn');
  const githubUrl = applicationUrl(application.githubUrl, 'GitHub');
  const hoursPerWeek = application.hoursPerWeek === null || application.hoursPerWeek === undefined || application.hoursPerWeek === '' ? null : Number(application.hoursPerWeek);
  if (hoursPerWeek !== null && (!Number.isInteger(hoursPerWeek) || hoursPerWeek < 1 || hoursPerWeek > 80)) throw serviceError('Availability must be between 1 and 80 hours per week.');
  const startDate = String(application.startDate || '').trim();
  if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw serviceError('Enter a valid earliest start date.');
  const workSample = application.workSample && typeof application.workSample === 'object' ? application.workSample : null;
  if (workSample && (typeof workSample.dataUri !== 'string' || workSample.dataUri.length > 2800000 || !/^data:application\/pdf;base64,[A-Za-z0-9+/=]+$/.test(workSample.dataUri))) {
    throw serviceError('Upload a PDF work sample smaller than 2 MB.');
  }
  const previous = await byUser('mdiConnectionRequests', 'senderUid', user.uid);
  const alreadyRequested = previous.some(row => row.status === 'pending' && (teamId ? row.teamId === teamId : row.requestType === 'team_interest' && row.toUsername === target.username));
  if (alreadyRequested) throw serviceError('You already have a pending request to this startup.', 409);
  if (teamId) {
    const userTeams = await get(databaseRef(realtimeDb, `mdiUserTeams/${user.uid}`));
    if (userTeams.child(teamId).exists()) throw serviceError('You are already a member of this startup.', 409);
  }
  const requestsRef = databaseRef(realtimeDb, 'mdiConnectionRequests');
  const requestRef = push(requestsRef);
  const now = Date.now();
  const requestType = teamId ? 'team_join' : 'team_interest';
  const applicantSkills = [...new Set([...(sender.skills || []), ...(sender.otherSkill ? [sender.otherSkill] : [])])].slice(0, 32);
  const record = { requestType, teamId, senderUid: user.uid, recipientUid: target.uid, fromUsername: sender.username, fromName: sender.displayName, fromStartup: sender.startupName || '', fromSkills: applicantSkills, applicationProfile: { displayName: sender.displayName, username: sender.username, isFounder: sender.isFounder === true, skills: Array.isArray(sender.skills) ? sender.skills.slice(0, 32) : [], otherSkill: String(sender.otherSkill || '').slice(0, 80) }, applicationSkills, applicationRole, application: { role: applicationRole, portfolioUrl, linkedinUrl, githubUrl, hoursPerWeek, startDate }, experienceYears, workSample: workSample ? { fileName: String(workSample.fileName || 'work-sample.pdf').slice(0, 120), attached: true } : null, experience, toUsername: target.username, toName: target.displayName, toStartup: listing.startupName || '', message: String(message || '').trim(), status: 'pending', createdAt: now, updatedAt: now };
  await set(requestRef, record);
  if (workSample) {
    const sampleRef = databaseRef(realtimeDb, `mdiApplicationSamples/${requestRef.key}`);
    try { await set(sampleRef, { ownerUid: user.uid, fileName: record.workSample.fileName, dataUri: workSample.dataUri, createdAt: now }); }
    catch (error) { await remove(requestRef).catch(() => {}); throw error; }
  }
  return { requestType, message: teamId ? 'Join request sent to the founder.' : 'Your application was saved. The founder can approve it after activating a team plan.' };
}

async function createTeamRecord(planCode) {
  const user = requireSignedIn();
  if (!await hasActiveMdiMembership(user)) throw serviceError('An active MDI plan is required to create a team.', 403);
  const token = await user.getIdTokenResult(true);
  if (token.claims.mdiPaidPlan !== planCode) throw serviceError('This team plan is not active on your account yet. Finish checkout, then create the team.', 403);
  return callMdiBackend('createMdiTeam', { planCode });
}

async function createTeamInvite(username, planCode, teamId) {
  const user = requireSignedIn();
  if (!await hasActiveMdiMembership(user)) throw serviceError('An active MDI plan is required to invite teammates.', 403);
  const recipient = await lookupFounder(username);
  if (recipient.uid === user.uid) throw serviceError('You cannot invite yourself.');
  const senderSnap = await get(databaseRef(realtimeDb, `mdiProfiles/${user.uid}`));
  const sender = senderSnap.val();
  const teamSnap = await get(databaseRef(realtimeDb, `mdiTeams/${teamId}`));
  const team = teamSnap.val();
  if (!team || team.ownerUid !== user.uid || team.planCode !== planCode) throw serviceError('This team is not available for that plan. Create it again and retry.', 404);
  if (team.status !== 'active') throw serviceError('The team plan must be active before inviting teammates.', 403);
  const token = await user.getIdTokenResult(true);
  if (token.claims.mdiPaidMember !== true || (Number(token.claims.mdiPaidUntil) > 0 && Number(token.claims.mdiPaidUntil) <= Date.now()) || token.claims.mdiPaidPlan !== planCode) throw serviceError('This team plan is not active on your account yet. Finish checkout before inviting teammates.', 403);
  const membersSnap = await get(databaseRef(realtimeDb, `mdiTeamMembers/${teamId}`));
  const sentInvites = await byUser('mdiTeamInvitations', 'senderUid', user.uid);
  if (membersSnap.child(recipient.uid).exists()) throw serviceError('This person is already on your team.', 409);
  if (sentInvites.some(row => row.teamId === teamId && row.recipientUid === recipient.uid && row.status === 'pending')) throw serviceError('An invitation is already waiting for this person.', 409);
  const seats = Object.keys(membersSnap.val() || {}).length + sentInvites.filter(row => row.teamId === teamId && row.status === 'pending').length;
  const limits = { builder: 5, 'builder-pro': 7, startup: 8, 'startup-pro': 10 };
  if (seats >= limits[planCode]) throw serviceError(`This plan allows up to ${limits[planCode]} people, including you.`, 409);
  const inviteRef = push(databaseRef(realtimeDb, 'mdiTeamInvitations'));
  const now = Date.now();
  await set(inviteRef, { id: inviteRef.key, teamId, senderUid: user.uid, recipientUid: recipient.uid, senderUsername: sender.username, senderName: sender.displayName || sender.username, recipientUsername: recipient.username, recipientName: recipient.displayName || recipient.username, startupName: team.name, planCode, status: 'pending', createdAt: now, updatedAt: now });
  return { sent: true, recipient: { username: recipient.username, displayName: recipient.displayName } };
}

/** Firebase-backed replacement for the retired Pi API. */
export async function mdiDataRequest(path, method = 'GET', body) {
  const user = auth?.currentUser;
  const url = new URL(path, 'https://mdi.local');
  const pathname = url.pathname;
  const data = body || {};
  if (pathname === '/api/directory' && method === 'GET') {
    // Only MDI-verified founders are listed. Listing reads are also enforced by database rules.
    let verified;
    try { verified = (await get(databaseRef(realtimeDb, 'mdiVerifiedFounders'))).val() || {}; }
    catch (error) {
      console.error('Verified founder index is unavailable. Deploy database.rules.json before this site version.', error);
      throw serviceError('Founder listings are being updated. Please check back shortly.', 503);
    }
    const usernames = [...new Set(Object.values(verified).map(row => String(row?.username || '')).filter(name => /^[a-z0-9_]{3,20}$/.test(name)))];
    const listings = await Promise.allSettled(usernames.map(username => get(databaseRef(realtimeDb, `mdiFounderDirectory/${username}`))));
    const profiles = listings.flatMap(result => result.status === 'fulfilled' && result.value.exists() ? [{ id: result.value.key, ...result.value.val(), founderVerified: true }] : []);
    return { profiles };
  }
  if (pathname === '/api/events' && method === 'GET') {
    const snap = await get(query(databaseRef(realtimeDb, 'mdiPublicEvents'), orderByChild('status'), equalTo('published')));
    // A counter that can't be read (for example older live rules) must not hide the events themselves.
    const readCount = async id => { try { return eventCountValue((await get(databaseRef(realtimeDb, `mdiEventCounts/${id}`))).val()); } catch { return 0; } };
    const events = await Promise.all(asObjects(snap).map(async event => ({ ...event, registrationCount: await readCount(event.id) })));
    if (url.searchParams.get('mine') === '1' && user) {
      const regs = (await get(databaseRef(realtimeDb, `mdiEventRegistrations/${user.uid}`))).val() || {};
      return { events: events.filter(event => regs[event.id]?.status === 'registered').map(event => ({ ...event, registered: true })) };
    }
    return { events: events.map(event => ({ ...event, registered: false })) };
  }
  if (pathname === '/api/resources' && method === 'GET') {
    const snap = await get(query(databaseRef(realtimeDb, 'mdiPublicResources'), orderByChild('status'), equalTo('published')));
    return { resources: asObjects(snap).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)) };
  }
  if (pathname.startsWith('/api/admin/')) {
    requireSignedIn();
    if (pathname === '/api/admin/overview' && method === 'GET') return callMdiBackend('adminOverview');
    const eventPath = /^\/api\/admin\/events(?:\/([A-Za-z0-9_-]+)(?:\/(publish|cancel|complete|registrations|broadcast|stats|refund-decision|checkin))?)?$/.exec(pathname);
    if (eventPath) {
      const [, eventId = '', suffix = ''] = eventPath;
      if (!eventId && method === 'GET') return callMdiBackend('adminListEvents');
      if (!eventId && method === 'POST') return callMdiBackend('adminSaveEvent', data);
      if (eventId && !suffix && method === 'PUT') return callMdiBackend('adminSaveEvent', { ...data, eventId });
      if (eventId && suffix === 'registrations' && method === 'GET') return callMdiBackend('adminEventAction', { eventId, operation: 'registrations' });
      if (eventId && suffix && ['publish', 'cancel', 'complete'].includes(suffix) && method === 'POST') return callMdiBackend('adminEventAction', { eventId, operation: suffix });
      if (eventId && suffix === 'broadcast' && method === 'POST') return callMdiBackend('adminEventAction', { ...data, eventId, operation: 'broadcast' });
      if (eventId && suffix === 'stats' && method === 'GET') return callMdiBackend('adminEventAction', { eventId, operation: 'stats' });
      if (eventId && suffix === 'refund-decision' && method === 'POST') return callMdiBackend('adminEventAction', { ...data, eventId, operation: 'refund_decision' });
      if (eventId && suffix === 'checkin' && method === 'POST') return callMdiBackend('adminEventAction', { ...data, eventId, operation: 'checkin' });
      if (eventId && !suffix && method === 'DELETE') return callMdiBackend('adminEventAction', { eventId, operation: 'delete' });
      throw serviceError('This event action is not available.', 404);
    }
    if (pathname === '/api/admin/startups' && method === 'GET') return callMdiBackend('adminListStartups');
    const startupAction = /^\/api\/admin\/startups\/([A-Za-z0-9_-]+)\/(remove|restore)$/.exec(pathname);
    if (startupAction && method === 'POST') {
      const [, startupId, operation] = startupAction;
      return callMdiBackend(operation === 'remove' ? 'adminRemoveStartup' : 'adminRestoreStartup', { ...data, startupId });
    }
    if (pathname === '/api/admin/audit' && method === 'GET') return callMdiBackend('adminListAudit', { limit: Number(url.searchParams.get('limit')) || 100 });
    throw serviceError('This admin route is not available.', 404);
  }
  if (!user && !pathname.startsWith('/api/events/')) throw new Error('Sign in before using this MDI feature.');
  if (pathname === '/api/connections' && method === 'GET') {
    const [sent, received] = await Promise.all([byUser('mdiConnectionRequests', 'senderUid', user.uid), byUser('mdiConnectionRequests', 'recipientUid', user.uid)]);
    const userTeams = (await get(databaseRef(realtimeDb, `mdiUserTeams/${user.uid}`))).val() || {};
    const teamRequests = await Promise.all(Object.keys(userTeams).map(teamId => callMdiBackend('listMdiTeamJoinRequests', { teamId }).catch(() => ({ requests: [] }))));
    const requests = new Map();
    for (const row of [...sent.map(item => ({ ...item, direction: 'outgoing' })), ...received.map(item => ({ ...item, direction: 'incoming' })), ...teamRequests.flatMap(result => result.requests || []).map(item => ({ ...item, direction: 'incoming' }))]) requests.set(row.id, row);
    return { requests: [...requests.values()] };
  }
  const applicationSample = /^\/api\/application-samples\/([A-Za-z0-9_-]+)$/.exec(pathname);
  if (applicationSample && method === 'GET') {
    if (!user) throw serviceError('Sign in to view an applicant work sample.', 401);
    const request = (await get(databaseRef(realtimeDb, `mdiConnectionRequests/${applicationSample[1]}`))).val();
    if (!request) throw serviceError('This application could not be found.', 404);
    let member = false;
    if (request.teamId) member = (await get(databaseRef(realtimeDb, `mdiTeamMembers/${request.teamId}/${user.uid}`))).exists();
    if (request.senderUid !== user.uid && request.recipientUid !== user.uid && !member) throw serviceError('Only this applicant and current startup members can view the work sample.', 403);
    const sample = (await get(databaseRef(realtimeDb, `mdiApplicationSamples/${applicationSample[1]}`))).val();
    if (!sample?.dataUri) throw serviceError('No work sample was attached to this application.', 404);
    return { fileName: sample.fileName, dataUri: sample.dataUri };
  }
  if (pathname === '/api/connections' && method === 'POST') return createConnection(data.username, data.message, data.experience, data.application);
  const connection = /^\/api\/connections\/([^/]+)$/.exec(pathname);
  if (connection && method === 'PATCH') {
    if (!['accepted', 'declined'].includes(data.status)) throw serviceError('Choose accept or decline.');
    try {
      return await callMdiBackend('respondMdiTeamJoinRequest', { requestId: connection[1], status: data.status });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    const requestRef = databaseRef(realtimeDb, `mdiConnectionRequests/${connection[1]}`);
    const snap = await get(requestRef); const row = snap.val();
    if (!row || row.recipientUid !== user.uid) throw serviceError('That incoming request could not be found.', 404);
    if (row.status !== 'pending') throw serviceError('This request has already been answered.', 409);
    if (row.requestType === 'team_join' && data.status === 'accepted') {
      return callMdiBackend('approveMdiTeamJoinRequest', { requestId: connection[1] });
    }
    await update(requestRef, { status: data.status, updatedAt: Date.now() }); return { status: data.status };
  }
  if (pathname === '/api/teams' && method === 'GET') {
    const rows = await byUser('mdiTeams', 'ownerUid', user.uid);
    return { teams: rows.filter(row => !url.searchParams.get('plan') || row.planCode === url.searchParams.get('plan')) };
  }
  if (pathname === '/api/teams' && method === 'POST') return callMdiBackend('createMdiTeam', { planCode: data.planCode });
  if (pathname === '/api/team-invitations' && method === 'GET') {
    const [incoming, outgoing] = await Promise.all([byUser('mdiTeamInvitations', 'recipientUid', user.uid), byUser('mdiTeamInvitations', 'senderUid', user.uid)]);
    return { invitations: [...incoming.map(row => ({ ...row, direction: 'incoming' })), ...outgoing.map(row => ({ ...row, direction: 'outgoing' }))] };
  }
  if (pathname === '/api/team-invitations' && method === 'POST') return createTeamInvite(data.username, data.planCode, data.teamId);
  const invitation = /^\/api\/team-invitations\/([^/]+)$/.exec(pathname);
  if (invitation && method === 'PATCH') {
    if (!['accepted', 'declined'].includes(data.status)) throw serviceError('Choose accept or decline.');
    if (data.status === 'accepted') {
      return callMdiBackend('acceptMdiTeamInvitation', { invitationId: invitation[1] });
    }
    const inviteRef = databaseRef(realtimeDb, `mdiTeamInvitations/${invitation[1]}`);
    const snap = await get(inviteRef); const row = snap.val();
    if (!row || row.recipientUid !== user.uid) throw serviceError('That incoming invitation could not be found.', 404);
    if (row.status !== 'pending') throw serviceError('This invitation has already been answered.', 409);
    await update(inviteRef, { status: 'declined', updatedAt: Date.now() });
    return { status: 'declined' };
  }
  const eventSlug = /^\/api\/events\/([a-z0-9-]+)$/.exec(pathname);
  if (eventSlug && method === 'GET') {
    return fetchPublicMdiEvent(eventSlug[1], url.searchParams.get('view') === '1');
  }
  if (pathname === '/api/me/tickets' && method === 'GET') {
    if (!user) throw serviceError('Sign in to see your tickets.', 401);
    return callMdiBackend('listMyEventTickets');
  }
  const refundRequest = /^\/api\/events\/([^/]+)\/refund$/.exec(pathname);
  if (refundRequest && method === 'POST') {
    if (!user) throw serviceError('Sign in to request a refund.', 401);
    return callMdiBackend('requestMdiEventRefund', { ...data, eventId: decodeURIComponent(refundRequest[1]) });
  }
  const payment = /^\/api\/events\/([^/]+)\/(order|payment)$/.exec(pathname);
  if (payment && method === 'POST') {
    if (!user) throw serviceError('Sign in before buying a ticket.', 401);
    return callMdiBackend(payment[2] === 'order' ? 'createMdiEventOrder' : 'verifyMdiEventPayment', { ...data, eventId: decodeURIComponent(payment[1]) });
  }
  const register = /^\/api\/events\/([^/]+)\/register$/.exec(pathname);
  if (register) {
    if (!user) throw serviceError('Sign in before changing an event registration.', 401);
    if (!['POST', 'DELETE'].includes(method)) throw serviceError('This event registration action is not available.', 405);
    const action = method === 'DELETE' ? 'cancelMdiEventRegistration' : 'registerMdiEvent';
    return callMdiBackend(action, { eventId: decodeURIComponent(register[1]), ...data });
  }
  throw serviceError('This Firebase data action is not available.', 404);
}

function eventObject(event, includeMeet = false) {
  const registrationCount = Number(event.registrationCount) || 0;
  const isFull = event.capacity !== null && event.capacity !== undefined && registrationCount >= Number(event.capacity);
  if (includeMeet) return { ...event, registrationCount, isFull };
  const {
    id, slug, title, shortDescription, fullDescription, eventType, category,
    startDatetime, endDatetime, timezone, venueName, venueAddress,
    googleMapsUrl, registrationUrl, registrationDeadline, hostName, capacity,
    cost, agenda, status, publishedAt, coverPath, updatedAt, plans, contactName, contactEmail, contactPhone
  } = event;
  return Object.fromEntries(Object.entries({
    id, slug, title, shortDescription, fullDescription, eventType, category,
    startDatetime, endDatetime, timezone, venueName, venueAddress,
    googleMapsUrl, registrationUrl, registrationDeadline, hostName, capacity,
    cost, agenda, instructions, status, publishedAt, coverPath, updatedAt,
    plans, contactName, contactEmail, contactPhone, registrationCount, isFull
  }).filter(([, value]) => value !== undefined));
}
function validateEvent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw serviceError('Event details are required.');
  const str = key => String(value[key] || '').trim();
  const event = {
    title: str('title'), slug: str('slug').toLowerCase(), shortDescription: str('shortDescription'), fullDescription: str('fullDescription'),
    eventType: str('eventType'), category: str('category'), startDatetime: str('startDatetime'), endDatetime: str('endDatetime'), timezone: str('timezone'),
    venueName: str('venueName'), venueAddress: str('venueAddress'), googleMapsUrl: str('googleMapsUrl'), googleMeetUrl: str('googleMeetUrl'), registrationUrl: str('registrationUrl'), hostName: str('hostName'),
    coverPath: str('coverPath'),
    capacity: value.capacity === '' || value.capacity === null || value.capacity === undefined ? null : Number(value.capacity),
    registrationDeadline: str('registrationDeadline'), cost: str('cost') || 'Free', agenda: str('agenda'), instructions: str('instructions'), status: str('status') || 'draft'
  };
  if (event.title.length < 2 || event.title.length > 120) throw serviceError('Event title must be 2–120 characters.');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(event.slug) || event.slug.length > 150) throw serviceError('Use a simple URL slug with lowercase letters, numbers, and hyphens.');
  if (!event.shortDescription || event.shortDescription.length > 160 || !event.fullDescription || event.fullDescription.length > 1600) throw serviceError('Add a short description under 160 characters and full details under 1,600 characters.');
  if (!['online','offline','hybrid'].includes(event.eventType)) throw serviceError('Choose online, offline, or hybrid.');
  if (!['draft','published','cancelled','completed'].includes(event.status)) throw serviceError('Choose a valid event status.');
  if (!['networking','workshop','showcase','mentorship','demo-day','investor','community','other'].includes(event.category)) throw serviceError('Choose a valid event category.');
  if (!Number.isFinite(Date.parse(event.startDatetime)) || !Number.isFinite(Date.parse(event.endDatetime)) || Date.parse(event.endDatetime) <= Date.parse(event.startDatetime)) throw serviceError('Enter a valid event start and end time.');
  if (!event.timezone || event.timezone.length > 80 || event.hostName.length > 120) throw serviceError('Add a valid event time zone and host name.');
  if (event.capacity !== null && (!Number.isInteger(event.capacity) || event.capacity < 1 || event.capacity > 100000)) throw serviceError('Capacity must be a positive whole number.');
  const startAt = Date.parse(event.startDatetime);
  const endAt = Date.parse(event.endDatetime);
  const deadlineAt = event.registrationDeadline ? Date.parse(event.registrationDeadline) : null;
  if (deadlineAt !== null && (!Number.isFinite(deadlineAt) || deadlineAt >= startAt)) throw serviceError('The registration deadline must be before the event starts.');
  if (event.googleMapsUrl && !/^https:\/\//i.test(event.googleMapsUrl)) throw serviceError('Map links must use HTTPS.');
  if (event.registrationUrl && !/^https:\/\//i.test(event.registrationUrl)) throw serviceError('Registration links must use HTTPS.');
  if (event.googleMeetUrl && !/^https:\/\/meet\.google\.com\//i.test(event.googleMeetUrl)) throw serviceError('Use a Google Meet link over HTTPS.');
  if (event.status === 'published' && !event.hostName) throw serviceError('Add the event host before publishing.');
  if (event.status === 'published' && ['offline','hybrid'].includes(event.eventType) && (!event.venueName || !event.venueAddress)) throw serviceError('Add the venue name and address before publishing.');
  if (event.status === 'published' && ['online','hybrid'].includes(event.eventType) && !event.googleMeetUrl) throw serviceError('Add the Google Meet link before publishing an online or hybrid event.');
  return event;
}
async function writePublicEvent(event) {
  const ref = databaseRef(realtimeDb, `mdiPublicEvents/${event.id}`);
  if (!['published','cancelled','completed'].includes(event.status)) { await remove(ref); return; }
  await set(ref, eventObject(event, false));
}
/** The signed-in founder's own verification record, or null if they have not applied. */
export async function getMyFounderVerification() {
  const user = requireSignedIn();
  const snapshot = await get(databaseRef(realtimeDb, `mdiFounderVerifications/${user.uid}`));
  return snapshot.exists() ? snapshot.val() : null;
}

/** Public check used for badges: is this account an MDI-verified founder? */
export async function isVerifiedFounder(uid) {
  if (!uid || !realtimeDb) return false;
  const snapshot = await get(databaseRef(realtimeDb, `mdiVerifiedFounders/${uid}`)).catch(() => null);
  return Boolean(snapshot?.exists());
}

export async function submitFounderVerification(details) {
  requireSignedIn();
  return callMdiBackend('submitMdiFounderVerification', details);
}

export async function sendTalentIntro(username, role, message) {
  requireSignedIn();
  return callMdiBackend('sendMdiTalentIntro', { username, role, message });
}

export async function listTalentIntros() {
  requireSignedIn();
  return callMdiBackend('listMdiTalentIntros');
}

export async function respondTalentIntro(introId, accept, reply = '') {
  requireSignedIn();
  return callMdiBackend('respondMdiTalentIntro', { introId, accept, reply });
}

export async function adminTalentAction(operation, data = {}) {
  requireSignedIn();
  return callMdiBackend('adminTalentAction', { ...data, operation });
}

export async function adminListFounderVerifications(status = 'pending') {
  requireSignedIn();
  return callMdiBackend('adminListFounderVerifications', { status });
}

export async function adminReviewFounderVerification(uid, decision, note = '') {
  requireSignedIn();
  return callMdiBackend('adminReviewFounderVerification', { uid, decision, note });
}

export async function listFounderProfiles() {
  const result = await mdiDataRequest('/api/directory');
  return result.profiles || [];
}

export async function sendConnectionRequest(username, message = '', experience = '', application = {}) {
  return mdiDataRequest('/api/connections', 'POST', { username, message, experience, application });
}

export async function getConnectionWorkSample(requestId) {
  return mdiDataRequest(`/api/application-samples/${encodeURIComponent(requestId)}`);
}

export async function getConnectionRequests() {
  const result = await mdiDataRequest('/api/connections');
  return result.requests || [];
}

export async function respondToConnectionRequest(id, status) {
  return mdiDataRequest(`/api/connections/${encodeURIComponent(id)}`, 'PATCH', { status });
}

export async function getTeamInvitations() {
  const result = await mdiDataRequest('/api/team-invitations');
  return result.invitations || [];
}

export async function createTeam(planCode) {
  return mdiDataRequest('/api/teams', 'POST', { planCode });
}

/** The join code is returned only by a backend check for the active team owner. */
export async function getFounderStartupCode(teamId) {
  requireSignedIn();
  return callMdiBackend('getMdiFounderStartupCode', { teamId });
}

export async function joinStartupWithCode(startupCode) {
  requireSignedIn();
  return callMdiBackend('joinMdiStartupWithCode', { startupCode });
}

export async function createMdiConversation(teamId, recipientUid = null) {
  const user = requireSignedIn();
  const teams = await getMyTeams();
  if (!await hasActiveMdiMembership(user) && !teams.some(team => team.id === teamId && team.status === 'active')) {
    throw workspaceApiError('An active MDI plan or verified team membership is required to message teammates.', 403);
  }
  return callMdiBackend('createMdiConversation', { teamId, recipientUid });
}

export async function sendMdiMessage(conversationId, body, messageId = crypto.randomUUID().replace(/-/g, '')) {
  requireSignedIn();
  const message = String(body || '').trim();
  if (!message) throw workspaceApiError('Write a message before sending.', 400);
  if (message.length > 4000) throw workspaceApiError('Messages can be up to 4,000 characters.', 400);
  return callMdiBackend('sendMdiMessage', { conversationId, messageId, body: message });
}

export async function markMdiConversationRead(conversationId) {
  requireSignedIn();
  return callMdiBackend('markMdiConversationRead', { conversationId });
}

export function subscribeMdiInbox(callback, onError = () => {}) {
  const user = auth?.currentUser;
  if (!user || !realtimeDb) { onError(workspaceApiError('Sign in to load your MDI inbox.', 401)); return () => {}; }
  return onValue(databaseRef(realtimeDb, `mdiUserConversations/${user.uid}`), snapshot => {
    const rows = Object.entries(snapshot.val() || {}).map(([id, value]) => ({ id, ...value }));
    callback(rows.sort((a, b) => Number(b.lastMessageAt || b.createdAt || 0) - Number(a.lastMessageAt || a.createdAt || 0)));
  }, onError);
}

export function subscribeMdiMessages(conversationId, callback, onError = () => {}) {
  const user = auth?.currentUser;
  if (!user || !realtimeDb) { onError(workspaceApiError('Sign in to open this conversation.', 401)); return () => {}; }
  return onValue(databaseRef(realtimeDb, `mdiConversationMessages/${conversationId}`), snapshot => {
    const rows = Object.entries(snapshot.val() || {}).map(([id, value]) => ({ id, ...value }));
    callback(rows.sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0)));
  }, onError);
}

export async function getTeams(planCode) {
  const query = planCode ? `?plan=${encodeURIComponent(planCode)}` : '';
  const result = await mdiDataRequest(`/api/teams${query}`);
  return result.teams || [];
}

/** Return only teams where the signed-in account has a current membership record. */
export async function getMyTeams() {
  const user = requireSignedIn();
  const [ownedResult, invitationsResult, userTeamsResult] = await Promise.allSettled([
    byUser('mdiTeams', 'ownerUid', user.uid),
    byUser('mdiTeamInvitations', 'recipientUid', user.uid),
    get(databaseRef(realtimeDb, `mdiUserTeams/${user.uid}`))
  ]);
  // A stale/missing optional query rule must not lock an existing teammate
  // out of their workspace when their authoritative userTeams index loads.
  if (userTeamsResult.status === 'rejected') throw userTeamsResult.reason;
  const owned = ownedResult.status === 'fulfilled' ? ownedResult.value : [];
  const invitations = invitationsResult.status === 'fulfilled' ? invitationsResult.value : [];
  if (ownedResult.status === 'rejected') console.warn('Owned startup lookup failed; continuing with verified team links.', ownedResult.reason);
  if (invitationsResult.status === 'rejected') console.warn('Invitation lookup failed; continuing with verified team links.', invitationsResult.reason);
  const userTeamsSnapshot = userTeamsResult.value;
  const linkedTeamIds = Object.keys(userTeamsSnapshot.val() || {});
  const teamIds = new Set([
    ...owned.map(team => team.id),
    ...invitations.filter(invite => invite.status === 'accepted').map(invite => invite.teamId),
    ...linkedTeamIds
  ].filter(Boolean));
  const teams = await Promise.all([...teamIds].map(async teamId => {
    let teamSnap, memberSnap;
    try { [teamSnap, memberSnap] = await Promise.all([
      get(databaseRef(realtimeDb, `mdiTeams/${teamId}`)),
      get(databaseRef(realtimeDb, `mdiTeamMembers/${teamId}/${user.uid}`))
    ]); } catch (error) {
      if (String(error.code || error.message).toLowerCase().includes('permission')) return null;
      throw error;
    }
    const team = teamSnap.val();
    const member = memberSnap.val();
    if (!team || !member || member.teamId !== teamId) return null;
    if (team.status === 'cancelled') return null;
    const role = member.role === 'owner' ? 'owner' : 'member';
    const { startupCode: _privateStartupCode, ...memberVisibleTeam } = team;
    return {
      ...memberVisibleTeam,
      id: teamId,
      role,
      memberJobTitle: String(member.jobTitle || ''),
      memberApplicationSkills: Array.isArray(member.applicationSkills) ? member.applicationSkills : [],
      memberExperienceYears: Number(member.experienceYears) || 0,
      memberJoinedAt: Number(member.joinedAt) || 0,
    };
  }));
  return teams.filter(Boolean).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

export async function getTeamDashboardSnapshot(teamId = null) {
  const user = requireSignedIn();
  const teams = await getMyTeams();
  const profile = await getFounderProfile(user);
  const team = teamId ? teams.find(item => item.id === teamId) : teams.find(item => item.status === 'active') || teams[0] || null;
  if (teamId && !team) throw workspaceApiError('You do not have verified access to that startup.', 403);

  if (!team) {
    if (!await hasActiveMdiMembership(user)) throw workspaceApiError('An active MDI plan or verified team membership is required.', 403);
    const workspaceSnapshot = await get(databaseRef(realtimeDb, `mdiWorkspaces/${user.uid}`));
    return { teams, team: null, profile, members: [], workspace: workspaceSnapshot.val()?.data || null, canOpenWorkspace: true };
  }

  const membersSnapshot = await get(databaseRef(realtimeDb, `mdiTeamMembers/${team.id}`));
  const membersData = membersSnapshot.val() || {};
  const members = Object.entries(membersData).map(([uid, member]) => {
    return {
      uid,
      name: member.displayName || (member.role === 'owner' ? team.ownerName : '') || 'MDI member',
      username: member.username || '',
      role: member.role === 'owner' ? 'Founder' : (member.jobTitle || 'Teammate'),
      joinedAt: Number(member.joinedAt) || 0
    };
  }).sort((a, b) => (a.role === 'Founder' ? -1 : b.role === 'Founder' ? 1 : a.name.localeCompare(b.name)));

  const isActive = team.status === 'active';
  let workspace = null;
  if (isActive) {
    const workspaceSnapshot = await get(databaseRef(realtimeDb, `mdiTeamWorkspaces/${team.id}`));
    workspace = workspaceSnapshot.val()?.data || null;
  }
  return { teams, team, profile, members, workspace, canOpenWorkspace: isActive };
}

export async function updateTeamFounderStage(teamId, stage) {
  const user = requireSignedIn();
  const allowedStages = ['idea', 'building', 'validation', 'launch'];
  if (!allowedStages.includes(stage)) throw new Error('Choose one of the four startup stages.');
  const teams = await getMyTeams();
  const team = teams.find(item => item.id === teamId);
  if (!team || team.role !== 'owner') throw workspaceApiError('Only this startup’s founder can change its stage.', 403);
  if (team.status !== 'active') throw workspaceApiError('The startup plan must be active before changing its stage.', 403);
  const now = Date.now();
  const workspaceRef = databaseRef(realtimeDb, `mdiTeamWorkspaces/${teamId}`);
  const [workspaceSnap, memberSnap] = await Promise.all([
    get(workspaceRef), get(databaseRef(realtimeDb, `mdiTeamMembers/${teamId}`))
  ]);
  const changes = {
    [`mdiTeams/${teamId}/founderStage`]: stage,
    [`mdiTeams/${teamId}/updatedAt`]: now,
    [`mdiProfiles/${user.uid}/founderStage`]: stage,
    [`mdiProfiles/${user.uid}/updatedAt`]: now
  };
  if (workspaceSnap.exists()) {
    changes[`mdiTeamWorkspaces/${teamId}/data/founderStage`] = stage;
    changes[`mdiTeamWorkspaces/${teamId}/updatedAt`] = now;
  }
  Object.keys(memberSnap.val() || {}).forEach(uid => { changes[`mdiTeamMembers/${teamId}/${uid}/founderStage`] = stage; });
  if (team.ownerUsername) {
    const listing = await get(databaseRef(realtimeDb, `mdiFounderDirectory/${team.ownerUsername}`));
    if (listing.exists()) {
      changes[`mdiFounderDirectory/${team.ownerUsername}/founderStage`] = stage;
      changes[`mdiFounderDirectory/${team.ownerUsername}/updatedAt`] = now;
    }
  }
  await update(databaseRef(realtimeDb), changes);
  return { stage, updatedAt: now };
}

export async function updateSoloFounderStage(stage) {
  const user = requireSignedIn();
  if (!['idea', 'building', 'validation', 'launch'].includes(stage)) throw new Error('Choose one of the four startup stages.');
  const profile = await getFounderProfile(user);
  if (profile.isFounder !== true) throw workspaceApiError('Only a founder can change a startup stage.', 403);
  const teams = await getMyTeams();
  const ownedTeam = teams.find(team => team.role === 'owner');
  if (ownedTeam) return updateTeamFounderStage(ownedTeam.id, stage);
  if (teams.length) throw workspaceApiError('Only the founder can change this startup’s shared stage.', 403);
  const saved = await saveFounderProfile(user, { ...profile, founderStage: stage });
  if (await hasActiveMdiMembership(user)) {
    const workspaceRef = databaseRef(realtimeDb, `mdiWorkspaces/${user.uid}`);
    const workspaceSnap = await get(workspaceRef);
    if (workspaceSnap.exists()) await update(workspaceRef, { 'data/founderStage': stage, updatedAt: Date.now() });
  }
  return saved;
}

export async function getVerifiedPlan(user = auth?.currentUser) {
  if (!user) return null;
  const token = await user.getIdTokenResult(true);
  return token.claims.mdiPaidMember === true && (!Number(token.claims.mdiPaidUntil) || Number(token.claims.mdiPaidUntil) > Date.now()) ? token.claims.mdiPaidPlan || null : null;
}

export async function sendTeamInvitation(username, planCode, teamId) {
  return mdiDataRequest('/api/team-invitations', 'POST', { username, planCode, teamId });
}

export async function respondToTeamInvitation(id, status) {
  return mdiDataRequest(`/api/team-invitations/${encodeURIComponent(id)}`, 'PATCH', { status });
}

/** @param {AuthUser} user @returns {Promise<{ref: unknown, data: WorkspaceState, isNew: boolean}>} */
export async function loadOrCreateWorkspace(user, team = null) {
  const workspace = team ? { teamId: team.id } : null;
  const workspaceId = team?.id || user.uid;
  if (team) {
    const myTeams = await getMyTeams();
    if (!myTeams.some(item => item.id === team.id)) throw workspaceApiError('You are not a member of this startup workspace.', 403);
  }
  const existing = await readFirebaseWorkspace(user, workspace);
  if (existing) return { ref: { uid: user.uid, teamId: team?.id || null, updatedAt: existing.updatedAt, baseData: existing.data }, data: existing.data, isNew: false };

  if (team) {
    const owner = { ...user, uid: team.id, displayName: team.ownerName || team.name || user.displayName };
    const data = createWorkspaceSeed(owner);
    data.ownerUid = workspaceId;
    data.name = team.name || 'Startup workspace';
    data.teamId = team.id;
    data.username = team.ownerUsername || '';
    data.founderStage = team.founderStage || '';
    const createdAt = Date.now();
    const record = { data, updatedAt: createdAt };
    const result = await runTransaction(requireRealtimeDatabase(user, workspace), current => current || record, { applyLocally: false });
    const saved = result.snapshot.val();
    assertWorkspaceState(saved?.data, workspaceId);
    return { ref: { uid: user.uid, teamId: team.id, updatedAt: Number(saved.updatedAt) || 0, baseData: saved.data }, data: saved.data, isNew: result.committed && saved.updatedAt === createdAt };
  }

  let legacyData = null;

  try {
    if (!legacyData && db) {
      const legacy = await getDoc(doc(db, 'users', user.uid, 'workspace', 'state'));
      if (legacy.exists()) {
        legacyData = legacy.data();
        assertWorkspaceState(legacyData, user.uid);
      }
    }
  } catch (error) {
    console.warn('Legacy Firestore migration check was unavailable; creating a fresh Firebase workspace.', error);
  }

  const data = legacyData || createWorkspaceSeed(user);
  const created = await writeFirebaseWorkspace(user, data, workspace);
  return {
    ref: { uid: user.uid, teamId: null, updatedAt: created.updatedAt, baseData: created.data },
    data: created.data,
    isNew: !legacyData
  };
}

/** @param {{uid: string, updatedAt: number}} ref @param {(data: WorkspaceState) => void} callback @param {(error: Error) => void} [onError] */
export function watchWorkspace(ref, callback, onError) {
  const user = auth?.currentUser;
  try {
    const target = requireRealtimeDatabase(user, { teamId: ref.teamId });
    if (ref.uid !== user.uid) throw new Error('Workspace owner does not match the signed-in account.');
    return onValue(target, snapshot => {
      try {
        if (!snapshot.exists()) return;
        const record = snapshot.val();
        assertWorkspaceState(record?.data, ref.teamId || user.uid);
        const updatedAt = Number(record.updatedAt) || 0;
        if (updatedAt === ref.updatedAt) return;
        ref.updatedAt = updatedAt;
        ref.baseData = record.data;
        callback(record.data);
      } catch (error) {
        if (onError) onError(error);
        else console.error('Workspace sync failed.', error);
      }
    }, error => {
      if (onError) onError(error);
      else console.error('Workspace sync failed.', error);
    });
  } catch (error) {
    if (onError) onError(error);
    else console.error('Workspace sync failed.', error);
    return () => {};
  }
}

/** @param {{uid: string, updatedAt: number}} ref @param {WorkspaceState} data @returns {Promise<void>} */
export async function saveWorkspace(ref, data) {
  const user = auth?.currentUser;
  if (!user) throw new Error('Sign in before saving workspace changes.');
  if (ref.uid !== user.uid) throw new Error('Workspace owner does not match the signed-in account.');
  const workspaceId = ref.teamId || user.uid;
  assertWorkspaceState(data, workspaceId);
  if (ref.teamId && !(await getMyTeams()).some(team => team.id === ref.teamId)) throw new Error('You are no longer a member of this startup workspace.');
  const result = await writeFirebaseWorkspace(user, data, { teamId: ref.teamId, baseData: ref.baseData });
  if (!result.committed) throw workspaceApiError('Workspace changed in another session. Reload the page, then try your change again.', 409);
  ref.updatedAt = result.updatedAt;
  ref.baseData = result.data;
}

// ---------- Idea validation (scored server-side by the MDI Worker) ----------

async function ideaAction(action, data = {}) {
  await authReady;
  if (!auth?.currentUser) throw new Error('Sign in to validate your idea.');
  return callMdiBackend(action, data);
}

export const evaluateMdiIdea = idea => ideaAction('evaluateMdiIdea', idea);
export const listMdiIdeaValidations = () => ideaAction('listMdiIdeaValidations');
export const createMdiIdeaCreditOrder = () => ideaAction('createMdiIdeaCreditOrder');
export const verifyMdiIdeaCreditPayment = proof => ideaAction('verifyMdiIdeaCreditPayment', proof);
