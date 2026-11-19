import { firebaseConfigured, realtimeDatabaseConfigured, subscribeAuth, loadOrCreateWorkspace, watchWorkspace, saveWorkspace, signOutUser, getFounderProfile, hasActiveMdiMembership, getMyTeams, auth } from './firebase-client.js?v=20261029-1';
import { normalizeWorkspaceState } from './workspace-schema.js?v=20261025-2';

const shell = document.querySelector('.app-shell');
const loading = document.querySelector('#workspaceLoading');
const STORE = 'mdi-workspace-v2';
const PENDING_STORE = `${STORE}-pending-cloud`;
let workspaceRef;
let remoteUpdate = false;
let saveTimer;
let retryTimer;
let pendingWorkspaceData = null;
let pendingBaseData = null;
let saveInFlight = false;
let saveErrorNotified = false;
let saveNeedsAttention = false;
let retryDelay = 1000;
const nativeSetItem = Storage.prototype.setItem;
const nativeRemoveItem = Storage.prototype.removeItem;

function cloneWorkspaceData(value) {
  return value ? JSON.parse(JSON.stringify(value)) : null;
}

function persistPendingMarker() {
  if (!workspaceRef || !pendingBaseData) return;
  try {
    nativeSetItem.call(localStorage, PENDING_STORE, JSON.stringify({
      uid: workspaceRef.uid,
      teamId: workspaceRef.teamId || null,
      baseData: pendingBaseData,
      savedAt: Date.now()
    }));
  } catch (error) {
    console.error('Pending workspace sync marker could not be stored.', error);
    setCloudSaveStatus('Cloud save needs attention');
  }
}

function clearPendingMarker() {
  nativeRemoveItem.call(localStorage, PENDING_STORE);
  pendingBaseData = null;
}

function setCloudSaveStatus(message) {
  const status = document.querySelector('#workspaceSaveStatus');
  if (status) {
    status.textContent = message;
    status.dataset.syncState = /offline/i.test(message) ? 'offline' : /attention|interrupted|denied|reload|connection/i.test(message) ? 'error' : /saving|waiting/i.test(message) ? 'saving' : 'saved';
  }
}

function scheduleWorkspaceSave(delay = 250) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushWorkspaceSave, delay);
}

async function flushWorkspaceSave() {
  if (!workspaceRef || !pendingWorkspaceData || saveInFlight) return;
  if (!navigator.onLine) {
    setCloudSaveStatus('Offline · saved on this device');
    return;
  }
  clearTimeout(retryTimer);
  const data = pendingWorkspaceData;
  pendingWorkspaceData = null;
  if (JSON.stringify(data) === JSON.stringify(workspaceRef.baseData)) {
    clearPendingMarker();
    setCloudSaveStatus('All changes saved');
    return;
  }
  saveInFlight = true;
  setCloudSaveStatus('Saving to Firebase…');
  try {
    await saveWorkspace(workspaceRef, data);
    retryDelay = 1000;
    saveErrorNotified = false;
    saveNeedsAttention = false;
    if (pendingWorkspaceData) {
      pendingBaseData = cloneWorkspaceData(workspaceRef.baseData);
      persistPendingMarker();
      setCloudSaveStatus('Saving latest changes…');
    } else {
      clearPendingMarker();
      setCloudSaveStatus('All changes saved');
    }
  } catch (error) {
    pendingWorkspaceData = pendingWorkspaceData || data;
    persistPendingMarker();
    const message = String(error?.message || '').toLowerCase();
    const needsAttention = /permission|not a member|owner does not match|sign in|not active|access has ended|changed in another session/.test(message);
    saveNeedsAttention = needsAttention;
    const denied = /permission|not a member|not active|access has ended/.test(message);
    const conflict = /changed in another session/.test(message);
    setCloudSaveStatus(denied ? 'Firebase access denied · check database rules' : conflict ? 'Workspace changed elsewhere · reload to sync' : needsAttention ? 'Cloud save needs attention' : 'Cloud sync interrupted · retrying');
    if (!saveErrorNotified) {
      saveErrorNotified = true;
      window.dispatchEvent(new CustomEvent('mdi-workspace-save-error', { detail: { message: denied ? 'Firebase denied this save. Check that the deployed database rules allow this workspace member to write.' : conflict ? 'Another session changed this workspace. Reload the page to sync the latest version.' : 'Your edits are saved on this device. Firebase is unavailable, so MDI will retry when it can connect.' } }));
    }
    if (!needsAttention) {
      retryTimer = setTimeout(() => { retryDelay = Math.min(retryDelay * 2, 30000); flushWorkspaceSave(); }, retryDelay);
    }
  } finally {
    saveInFlight = false;
    if (pendingWorkspaceData && !retryTimer && !saveNeedsAttention && navigator.onLine) scheduleWorkspaceSave(0);
  }
}

function showGate(title, detail, { retry = false, href = 'index.html', label = 'Back to MDI ↗' } = {}) {
  document.body.innerHTML = '<main class="firebase-gate"><section class="gate-card" role="alert" aria-live="assertive"><span class="gate-mark">MDI</span><p class="gate-kicker">WORKSPACE CONNECTION</p><h1></h1><p class="gate-message"></p><div class="gate-actions"></div></section></main>';
  const card = document.querySelector('.gate-card');
  card.querySelector('h1').textContent = title;
  card.querySelector('.gate-message').textContent = detail;
  const actions = card.querySelector('.gate-actions');
  if (retry) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Retry workspace';
    button.addEventListener('click', () => location.reload());
    actions.append(button);
    const profileLink = document.createElement('a');
    profileLink.href = 'profile.html';
    profileLink.textContent = 'Open my profile ↗';
    actions.append(profileLink);
  } else {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = label;
    actions.append(link);
  }
}

if (!firebaseConfigured || !realtimeDatabaseConfigured) {
  showGate('Workspace is not configured.', 'Connect Firebase sign-in and Realtime Database to open your private workspace.');
} else {
  if (shell) shell.hidden = true;
  subscribeAuth(async user => {
    if (!user) {
      const next = `workspace.html${location.search}${location.hash}`;
      location.replace(`login.html?next=${encodeURIComponent(next)}`);
      return;
    }
    try {
      const teams = await getMyTeams();
      const requestedTeamId = new URLSearchParams(location.search).get('team');
      let team = null;
      if (requestedTeamId) {
        team = teams.find(item => item.id === requestedTeamId) || null;
        if (!team) {
          showGate('This startup workspace is not linked to your account.', 'Switch to a startup you belong to, or ask its founder to invite you.', { href: 'profile.html', label: 'View my profile ↗' });
          return;
        }
      } else if (teams.length) {
        team = teams.find(item => item.status === 'active') || teams[0];
      }
      if (team && team.status !== 'active') {
        showGate('This startup workspace is waiting for an active plan.', 'The founder needs to activate or renew the team plan before its shared workspace opens.', { href: 'index.html#pricing', label: 'View plans ↗' });
        return;
      }
      if (!team && !(await hasActiveMdiMembership(user))) {
        location.replace('founder-connect.html?access=members');
        return;
      }
      window.mdiWorkspaceTeams = teams;
      window.mdiActiveTeam = team;
      let profile;
      try {
        profile = await getFounderProfile(user);
      } catch (error) {
        if (error.status === 404) {
          location.replace('onboarding.html');
          return;
        }
        // Workspace data is now Firebase-backed. Keep an existing workspace
        // usable during Pi profile-service downtime using the signed-in name.
        console.warn('Founder profile service is unavailable; opening the Firebase workspace with account details.', error);
        profile = { displayName: user.displayName || user.email?.split('@')[0] || 'Founder' };
      }
      window.mdiCurrentUserName = profile.displayName || user.displayName || user.email?.split('@')[0] || 'Founder';
      window.mdiFounderProfile = profile;
      window.mdiCanEditFounderStage = profile.isFounder === true || team?.role === 'owner';
      const record = await loadOrCreateWorkspace(user, team);
      let pendingMarker = null;
      let savedLocalDraft = null;
      try { pendingMarker = JSON.parse(localStorage.getItem(PENDING_STORE) || 'null'); } catch {}
      try { savedLocalDraft = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch {}
      const restoredPending = pendingMarker?.uid === user.uid
        && (pendingMarker.teamId || null) === (team?.id || null)
        && pendingMarker.baseData && savedLocalDraft && typeof savedLocalDraft === 'object';
      const localDraft = restoredPending ? normalizeWorkspaceState(savedLocalDraft, team?.id || user.uid, Boolean(team?.id)) : null;
      if (restoredPending) {
        record.ref.baseData = pendingMarker.baseData;
        pendingBaseData = cloneWorkspaceData(pendingMarker.baseData);
        pendingWorkspaceData = localDraft;
      } else {
        if (!team && profile.username) record.data.username = profile.username;
        if (!team && profile.founderStage) record.data.founderStage = profile.founderStage;
        if (!team && (!record.data.user || record.data.user === 'Founder') && profile.displayName) record.data.user = profile.displayName;
        if (pendingMarker) clearPendingMarker();
      }
      remoteUpdate = true;
      nativeSetItem.call(localStorage, STORE, JSON.stringify(restoredPending ? localDraft : record.data));
      remoteUpdate = false;
      workspaceRef = record.ref;
      if (loading) loading.hidden = true;
      if (shell) shell.hidden = false;
      setCloudSaveStatus(restoredPending ? 'Changes waiting to sync…' : 'All changes saved');
      await import('./workspace.js?v=20261119-1');

      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        original.call(this, key, value);
        if (key === STORE && workspaceRef && !remoteUpdate) {
          try {
            if (!pendingWorkspaceData) pendingBaseData = cloneWorkspaceData(workspaceRef.baseData);
            pendingWorkspaceData = JSON.parse(value);
            persistPendingMarker();
            saveErrorNotified = false;
            saveNeedsAttention = false;
            setCloudSaveStatus(navigator.onLine ? 'Changes waiting to sync…' : 'Offline · saved on this device');
            scheduleWorkspaceSave();
          } catch (error) {
            console.error('Workspace data could not be prepared for saving.', error);
            setCloudSaveStatus('Cloud save needs attention');
          }
        }
      };
      if (pendingWorkspaceData) scheduleWorkspaceSave(0);
      watchWorkspace(workspaceRef, data => {
        if (pendingWorkspaceData || saveInFlight) {
          if (!pendingWorkspaceData) pendingWorkspaceData = JSON.parse(localStorage.getItem(STORE) || 'null');
          pendingBaseData = pendingBaseData || cloneWorkspaceData(workspaceRef.baseData);
          persistPendingMarker();
          if (pendingWorkspaceData) scheduleWorkspaceSave(0);
          return;
        }
        remoteUpdate = true;
        nativeSetItem.call(localStorage, STORE, JSON.stringify(data));
        remoteUpdate = false;
        window.dispatchEvent(new CustomEvent('mdi-workspace-updated'));
      }, error => {
        console.error('Workspace sync failed.', error);
        setCloudSaveStatus(/permission/i.test(String(error?.code || error?.message || '')) ? 'Firebase access denied · check database rules' : 'Firebase connection interrupted');
      });
    } catch (error) {
      console.error('Workspace could not be opened.', error);
      if (error.status === 404) {
        location.replace('onboarding.html');
        return;
      }
      showGate('Your sign-in is still active, but workspace data could not load.', error?.message || 'Check the Firebase database connection and try again.', { retry: true });
    }
  });
}

window.addEventListener('online', () => {
  saveErrorNotified = false;
  saveNeedsAttention = false;
  if (pendingWorkspaceData) scheduleWorkspaceSave(0);
});
window.addEventListener('pagehide', () => {
  if (pendingWorkspaceData) flushWorkspaceSave();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && pendingWorkspaceData && navigator.onLine) scheduleWorkspaceSave(0);
});

document.addEventListener('click', event => {
  if (event.target.closest('#signOutButton')) signOutUser().then(() => location.replace('login.html'));
});
