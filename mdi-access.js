const isRestrictedRoute = document.body.dataset.memberGate === 'required';
const currentPath = location.pathname.split('/').pop() || 'index.html';
const isLocalDemo = ['localhost', '127.0.0.1'].includes(location.hostname)
  && new URLSearchParams(location.search).get('demo') === '1';
let redirectStarted = false;
const teamMemberRoutePages = new Set(['dashboard.html', 'workspace.html', 'funding.html', 'events.html']);

const homeFundingLink = currentPath === 'index.html' ? [{ href: '#funding', label: 'Funding' }] : [];

const guestNavigation = [
  { href: 'index.html', label: 'Home' },
  { href: 'founder-connect.html', label: 'Founder Connect' },
  ...homeFundingLink,
  { href: 'events.html', label: 'Events' },
  { href: 'about.html', label: 'About Us' }
];
const signedInNavigation = [
  { href: 'index.html', label: 'Home' },
  { href: 'founder-connect.html', label: 'Founder Connect' },
  ...homeFundingLink,
  { href: 'events.html', label: 'Events' },
  { href: 'about.html', label: 'About Us' },
  { href: 'profile.html', label: 'My Profile' }
];
const workspaceNavigation = [
  { href: 'index.html', label: 'Home' },
  { href: 'founder-connect.html', label: 'Founder Connect' },
  ...homeFundingLink,
  { href: 'events.html', label: 'Events' },
  { href: 'about.html', label: 'About Us' },
  { href: 'profile.html', label: 'My Profile' }
];

const navigationCacheKey = 'mdi-navigation-state-v1';

function renderNavigation(member, signedIn, teamMember = false) {
  const role = member ? 'member' : teamMember ? 'team' : signedIn ? 'signed-in' : 'guest';
  const links = member || teamMember ? workspaceNavigation : signedIn ? signedInNavigation : guestNavigation;
  document.querySelectorAll('[data-mdi-navigation]').forEach(nav => {
    if (nav.dataset.mdiLinksRole !== role) {
      const anchors = links.map(item => {
        const anchor = document.createElement('a');
        anchor.href = new URL(item.href, location.href).href;
        anchor.textContent = item.label;
        anchor.dataset.navHref = item.href;
        return anchor;
      });
      // The phone menu also carries the actions that live elsewhere on wide screens.
      if (nav.classList.contains('site-menu')) {
        const extras = role === 'guest'
          ? [{ href: 'pre-register.html', label: 'Get 20% off MDI', cta: true }, { href: 'login.html', label: 'Sign in' }]
          : [{ href: 'my-tickets.html', label: 'My tickets & refunds' }];
        extras.forEach(item => {
          if (links.some(link => link.href === item.href)) return;
          const anchor = document.createElement('a');
          anchor.href = new URL(item.href, location.href).href;
          anchor.textContent = item.label;
          anchor.dataset.navHref = item.href;
          if (item.cta) anchor.className = 'site-menu-cta';
          anchors.push(anchor);
        });
      }
      nav.replaceChildren(...anchors);
      nav.dataset.mdiLinksRole = role;
    }
    nav.querySelectorAll('a[data-nav-href]').forEach(anchor => {
      const item = links.find(link => link.href === anchor.dataset.navHref);
      const targetPage = item?.page || anchor.dataset.navHref.split('#')[0];
      const isMessagesRoute = currentPath === 'workspace.html' && new URLSearchParams(location.search).get('view') === 'Inbox';
      const active = targetPage === currentPath && !(targetPage === 'workspace.html' && isMessagesRoute);
      anchor.classList.toggle('is-active', active);
      if (active) anchor.setAttribute('aria-current', 'page');
      else anchor.removeAttribute('aria-current');
    });
    nav.dataset.mdiReady = 'true';
    nav.setAttribute('aria-busy', 'false');
  });

  const navPill = document.querySelector('header .nav-pill, header.auth-header');
  if (navPill) {
    let notifications = navPill.querySelector('.mdi-notification-trigger');
    if (!notifications) {
      notifications = document.createElement('button');
      notifications.className = 'mdi-notification-trigger';
      notifications.type = 'button';
      notifications.dataset.signedInOnly = '';
      notifications.setAttribute('aria-label', 'Notifications');
      notifications.setAttribute('aria-haspopup', 'dialog');
      notifications.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg><i class="mdi-notification-count" hidden></i>';
      const navRight = navPill.querySelector('.nav-right');
      if (navRight) navRight.insertBefore(notifications, navRight.querySelector('.menu-button'));
      else navPill.append(notifications);
    }
    notifications.hidden = !signedIn;
  }
}

function readCachedNavigation() {
  try {
    const cached = JSON.parse(localStorage.getItem(navigationCacheKey) || 'null');
    if (!cached || !['member', 'team', 'signed-in', 'guest'].includes(cached.role)) return null;
    return {
      member: cached.role === 'member',
      teamMember: cached.role === 'team',
      signedIn: cached.role === 'member' || cached.role === 'team' || cached.role === 'signed-in'
    };
  } catch {
    return null;
  }
}

// Keep the last verified navigation visible while Firebase restores the session.
// This cache only controls presentation; route gates and database rules still verify access.
const cachedNavigation = readCachedNavigation();
if (cachedNavigation) {
  document.body.classList.toggle('mdi-signed-in', cachedNavigation.signedIn);
  renderNavigation(cachedNavigation.member, cachedNavigation.signedIn, cachedNavigation.teamMember);
  document.body.dataset.mdiNavigationCache = 'ready';
}

function teamAccessibleRoute() {
  return teamMemberRoutePages.has(currentPath);
}

document.querySelectorAll('.menu-button[aria-controls]').forEach(button => {
  if (button.dataset.mdiMenuReady) return;
  const menu = document.getElementById(button.getAttribute('aria-controls'));
  if (!menu) return;
  button.dataset.mdiMenuReady = 'true';
  const setOpen = open => {
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  };
  button.addEventListener('click', () => setOpen(menu.hidden));
  menu.addEventListener('click', event => { if (event.target.closest('a')) setOpen(false); });
  document.addEventListener('click', event => {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') setOpen(false); });
});

function applyMembership(member, signedIn = false, teamMember = false) {
  renderNavigation(member, signedIn, teamMember);
  document.body.classList.toggle('mdi-signed-in', signedIn);
  const teamMemberAllowed = teamMember && teamAccessibleRoute();
  document.querySelectorAll('[data-member-only]').forEach(link => { link.hidden = !(member || (teamMember && /(?:workspace|dashboard|funding|events)\.html/.test(link.getAttribute('href') || ''))); });
  document.querySelectorAll('[data-guest-only]').forEach(link => {
    link.hidden = signedIn;
    link.setAttribute('aria-hidden', String(signedIn));
    link.tabIndex = signedIn ? -1 : 0;
  });
  document.querySelectorAll('[data-signed-in-only]').forEach(link => { link.hidden = !signedIn; });
  document.body.dataset.membershipReady = 'true';
  if (member || teamMemberAllowed || !isRestrictedRoute) document.body.removeAttribute('data-member-gate');
}

function showMembershipNotice() {
  if (currentPath === 'founder-connect.html' && new URLSearchParams(location.search).get('access') === 'members') {
    const notice = document.createElement('aside');
    notice.className = 'mdi-membership-notice';
    notice.setAttribute('role', 'status');
    notice.textContent = 'That area is for MDI plan holders and active startup teammates. Founder Connect and plans are open to everyone.';
    document.querySelector('main')?.prepend(notice);
  }
}

let currentMembership = { member: false, signedIn: false, user: null, teamMember: false };
function finish(member, signedIn = false, user = null, teamMember = false) {
  currentMembership = { member, signedIn, user, teamMember };
  try {
    localStorage.setItem(navigationCacheKey, JSON.stringify({
      role: member ? 'member' : teamMember ? 'team' : signedIn ? 'signed-in' : 'guest'
    }));
  } catch {}
  document.body.dataset.mdiNavigationCache = 'ready';
  applyMembership(member, signedIn, teamMember);
  if (signedIn && user) initializeNotifications(user);
  showMembershipNotice();
  if (isRestrictedRoute && !member && !(teamMember && teamAccessibleRoute()) && !redirectStarted) {
    redirectStarted = true;
    location.replace('founder-connect.html?access=members');
  }
}

window.addEventListener('mdi-local-plan-updated', async () => {
  const user = currentMembership.user;
  if (!user) return;
  try {
    const access = await getMdiAccess(user, { refresh: true });
    finish(access.paidMember, true, user, access.teamMember);
  } catch (error) {
    console.warn('The updated MDI membership could not be refreshed.', error);
  }
});

if (isLocalDemo) {
  // The demo switch is host- and query-scoped. It grants local page access
  // without creating a Firebase session or writing to the live backend.
  document.body.removeAttribute('data-member-gate');
  applyMembership(true, true, false);
} else import('./mdi-auth-core.js?v=20261207-1').then(({ firebaseConfigured, subscribeAuth, getMdiAccess }) => {
  if (!firebaseConfigured) { finish(false); return; }
  subscribeAuth(async user => {
    if (!user) { finish(false); return; }
    try {
      const access = await getMdiAccess(user, { refresh: true });
      finish(access.paidMember, true, user, access.teamMember);
    } catch (error) {
      console.warn('MDI membership status could not be checked.', error);
      finish(false, true, user, false);
    }
  });
}).catch(error => {
  console.error('MDI membership status could not be checked.', error);
  if (!cachedNavigation) finish(false);
});

let notificationsController = null;
function initializeNotifications(user) {
  notificationsController?.abort();
  const controller = new AbortController();
  notificationsController = controller;
  const { signal } = controller;
  let dialog = document.querySelector('#mdiNotificationsDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'mdiNotificationsDialog';
    dialog.className = 'mdi-notifications-dialog';
    dialog.setAttribute('aria-labelledby', 'mdiNotificationsTitle');
    dialog.innerHTML = '<button class="mdi-notifications-close" type="button" aria-label="Close notifications">×</button><p class="mdi-notifications-kicker">YOUR INBOX</p><div class="mdi-notifications-heading"><h2 id="mdiNotificationsTitle">Notifications</h2><button type="button" class="mdi-mark-all-read">Mark all as read</button></div><div class="mdi-notifications-list" aria-live="polite" aria-relevant="additions text">Loading notifications…</div>';
    document.body.append(dialog);
    dialog.querySelector('.mdi-notifications-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  }

  const list = dialog.querySelector('.mdi-notifications-list');
  let invitations = [];
  let connectionRequests = [];
  let loadWarning = '';
  let loadSequence = 0;
  let seenNotifications = {};
  const notificationsSeenKey = `mdi-seen-notifications:${user.uid}`;
  try { seenNotifications = JSON.parse(localStorage.getItem(notificationsSeenKey) || '{}') || {}; } catch { seenNotifications = {}; }
  const allItems = () => [
    ...invitations.map(item => ({ ...item, kind: 'invitation' })),
    ...connectionRequests.map(item => ({ ...item, kind: 'join' }))
  ].sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  const stampFor = item => Number(item.updatedAt || item.createdAt || 0);
  const keyFor = item => `${item.kind}:${item.id}`;
  const isUnread = item => Number(seenNotifications[keyFor(item)] || 0) !== stampFor(item);
  const markAllRead = () => {
    allItems().forEach(item => { seenNotifications[keyFor(item)] = stampFor(item); });
    try { localStorage.setItem(notificationsSeenKey, JSON.stringify(seenNotifications)); } catch {}
  };
  const relativeTime = stamp => {
    const minutes = Math.max(0, Math.floor((Date.now() - Number(stamp || Date.now())) / 60000));
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hr${hours === 1 ? '' : 's'} ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days === 1 ? '' : 's'} ago`;
  };
  const updateBadge = () => {
    const count = allItems().filter(isUnread).length;
    document.querySelectorAll('.mdi-notification-trigger').forEach(button => {
      const badge = button.querySelector('.mdi-notification-count');
      badge.textContent = count > 9 ? '9+' : String(count);
      badge.hidden = count === 0;
      button.setAttribute('aria-label', count ? `Notifications, ${count} unread` : 'Notifications, all caught up');
    });
  };
  const render = () => {
    list.replaceChildren();
    if (loadWarning) {
      const warning = document.createElement('p');
      warning.className = 'mdi-notifications-warning';
      warning.textContent = loadWarning;
      const retry = document.createElement('button');
      retry.type = 'button'; retry.textContent = 'Retry';
      retry.addEventListener('click', load, { signal });
      list.append(warning, retry);
    }
    const items = allItems();
    const markAllButton = dialog.querySelector('.mdi-mark-all-read');
    if (markAllButton) markAllButton.hidden = !items.some(isUnread);
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'mdi-notifications-empty';
      empty.textContent = loadWarning ? 'Your inbox is temporarily unavailable.' : 'You’re all caught up.';
      list.append(empty);
      updateBadge();
      return;
    }
    let currentGroup = '';
    items.forEach(item => {
      const group = Date.now() - stampFor(item) < 86400000 ? 'Today' : 'Earlier';
      if (group !== currentGroup) {
        const heading = document.createElement('h3');
        heading.className = 'mdi-notification-group';
        heading.textContent = group;
        list.append(heading);
        currentGroup = group;
      }
      const row = document.createElement('article');
      const unread = isUnread(item);
      row.className = `mdi-notification-item${unread ? ' is-unread' : ''}`;
      const icon = document.createElement('span');
      icon.className = `mdi-notification-icon is-${item.kind}`;
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = item.kind === 'join' ? '↗' : '✳';
      const copy = document.createElement('div');
      copy.className = 'mdi-notification-copy';
      const title = document.createElement('strong');
      const joinApplication = item.kind === 'join' && ['team_join', 'team_interest'].includes(item.requestType);
      const joinRequest = item.kind === 'join' && item.requestType === 'team_join';
      title.textContent = joinApplication
        ? item.direction === 'incoming'
          ? item.requestType === 'team_interest' ? `${item.fromName} applied to join ${item.toStartup || 'your startup'}` : `${item.fromName} wants to join ${item.toStartup || 'your startup'}`
          : item.status === 'accepted' ? `You’re now part of ${item.toStartup || 'the MDI team'}` : item.status === 'declined' ? `Your application to ${item.toStartup || item.toName || 'the startup'} was declined` : item.requestType === 'team_interest' ? `Application sent to ${item.toName}` : `Join request sent to ${item.toName}`
        : item.kind === 'join'
          ? item.direction === 'incoming' ? `${item.fromName} sent you a Founder Connect request` : `Founder Connect request to @${item.toUsername}`
          : item.direction === 'incoming' ? `${item.senderName} invited you to join ${item.startupName || 'their team'}` : `Invite sent to ${item.recipientName}`;
      const detail = document.createElement('p');
      const planNames = { builder: 'Builder', 'builder-pro': 'Builder Pro', startup: 'Startup', 'startup-pro': 'Startup Pro' };
      const requestCopy = item.status === 'accepted'
        ? item.direction === 'incoming' ? 'You approved this teammate. They can open the shared workspace.' : 'You’re now part of the team. Open the shared workspace to continue.'
        : item.status === 'declined'
          ? item.direction === 'incoming' ? 'You declined this request.' : 'The founder declined this application.'
          : item.requestType === 'team_interest'
            ? item.direction === 'incoming' ? 'A founder is interested in joining your team.' : 'Your application is saved for the founder.'
            : item.direction === 'incoming' ? 'Review this founder’s request to join your team.' : 'Your request is waiting for the founder.';
      detail.textContent = item.kind === 'join'
        ? `${requestCopy} ${item.message || ''}`.trim()
        : `${planNames[item.planCode] || 'Team plan'} · ${item.status}.`;
      const meta = document.createElement('div');
      meta.className = 'mdi-notification-meta';
      const time = document.createElement('time');
      time.dateTime = new Date(stampFor(item) || Date.now()).toISOString();
      time.textContent = relativeTime(stampFor(item));
      const unreadDot = document.createElement('i');
      unreadDot.className = 'mdi-notification-unread-dot';
      unreadDot.hidden = !unread;
      unreadDot.setAttribute('aria-label', unread ? 'Unread' : 'Read');
      meta.append(time, unreadDot);
      copy.append(title, detail, meta);
      row.append(icon, copy);
      if (joinApplication && item.direction === 'incoming') {
        const profile = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'View applicant';
        const identity = document.createElement('p');
        const snapshot = item.applicationProfile || {};
        identity.textContent = `MDI profile: ${snapshot.displayName || item.fromName || 'MDI applicant'} · @${snapshot.username || item.fromUsername || 'member'}`;
        const skills = document.createElement('p');
        skills.textContent = `Profile skills: ${[...(snapshot.skills || []), snapshot.otherSkill || ''].filter(Boolean).join(', ') || (item.fromSkills || []).join(', ') || 'Not added'}`;
        const appliedSkills = document.createElement('p');
        appliedSkills.textContent = `Applied skills: ${(item.applicationSkills || item.fromSkills || []).join(', ') || 'Not added'}`;
        const experience = document.createElement('p');
        experience.textContent = `Relevant experience: ${item.experienceYears === undefined ? 'Not provided' : `${item.experienceYears} years`} · ${item.experience || 'No details added'}`;
        profile.append(summary, identity, skills, appliedSkills, experience);
        if (item.workSample?.attached) {
          const sample = document.createElement('button');
          sample.type = 'button'; sample.className = 'application-sample-button';
          sample.dataset.downloadSample = item.id;
          sample.textContent = 'Open work sample PDF ↗';
          profile.append(sample);
        }
        copy.append(profile);
      }
      if (joinApplication && item.direction === 'outgoing' && item.status === 'accepted') {
        const workspace = document.createElement('a');
        workspace.className = 'mdi-notification-workspace-link';
        workspace.href = 'workspace.html?view=Network';
        workspace.textContent = 'Open team workspace ↗';
        copy.append(workspace);
      }
      if (item.direction === 'incoming' && item.status === 'pending') {
        const actions = document.createElement('div');
        actions.className = 'mdi-notification-actions';
        const availableActions = item.kind === 'join' && item.requestType === 'team_interest' ? ['declined'] : ['accepted', 'declined'];
        for (const status of availableActions) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = status === 'accepted' ? (joinRequest ? 'Approve teammate' : 'Accept') : 'Decline';
          button.dataset[item.kind === 'join' ? 'connectionId' : 'invitationId'] = item.id;
          button.dataset.invitationStatus = status;
          actions.append(button);
        }
        if (item.kind === 'join' && item.requestType === 'team_interest') {
          const note = document.createElement('p');
          note.className = 'mdi-notifications-warning';
          note.textContent = 'Activate a team plan to approve this application as a member.';
        copy.append(note);
        }
        copy.append(actions);
      }
      list.append(row);
    });
    updateBadge();
  };
  const load = async () => {
    const sequence = ++loadSequence;
    if (!user) {
      list.textContent = 'Sign in to view invitations and updates.';
      updateBadge();
      return;
    }
    list.textContent = 'Loading notifications…';
    try {
      const service = await import('./firebase-client.js?v=20261025-2');
      const [inviteResult, requestResult] = await Promise.allSettled([
        service.getTeamInvitations(), service.getConnectionRequests()
      ]);
      if (signal.aborted || sequence !== loadSequence) return;
      loadWarning = [inviteResult, requestResult].some(result => result.status === 'rejected')
        ? 'Some updates could not be loaded. Check your connection and retry.' : '';
      invitations = inviteResult.status === 'fulfilled' ? inviteResult.value : [];
      connectionRequests = requestResult.status === 'fulfilled' ? requestResult.value : [];
      render();
      updateBadge();
    } catch (error) {
      list.textContent = error.message || 'Notifications could not be loaded right now.';
      updateBadge();
    }
  };
  document.querySelectorAll('.mdi-notification-trigger').forEach(button => {
    button.addEventListener('click', () => {
      if (!dialog.open) {
        if (window.matchMedia('(max-width: 700px)').matches) {
          dialog.style.removeProperty('--mdi-popover-top');
          dialog.style.removeProperty('--mdi-popover-right');
          dialog.classList.add('is-bottom-sheet');
        } else {
          const rect = button.getBoundingClientRect();
          dialog.classList.remove('is-bottom-sheet');
          dialog.style.setProperty('--mdi-popover-top', `${Math.min(rect.bottom + 10, window.innerHeight - 540)}px`);
          dialog.style.setProperty('--mdi-popover-right', `${Math.max(12, window.innerWidth - rect.right)}px`);
        }
        dialog.showModal();
      }
      load();
    }, { signal });
  });
  dialog.querySelector('.mdi-mark-all-read')?.addEventListener('click', () => { markAllRead(); render(); }, { signal });
  {
    dialog.addEventListener('click', async event => {
      const sampleButton = event.target.closest('[data-download-sample]');
      if (sampleButton) {
        sampleButton.disabled = true;
        try {
          const service = await import('./firebase-client.js?v=20261025-2');
          const sample = await service.getConnectionWorkSample(sampleButton.dataset.downloadSample);
          const bytes = Uint8Array.from(atob(sample.dataUri.split(',')[1]), character => character.charCodeAt(0));
          const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
          const link = document.createElement('a'); link.href = url; link.download = sample.fileName || 'work-sample.pdf'; link.click();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
        } catch (error) { loadWarning = error.message || 'The work sample could not be opened.'; render(); }
        finally { sampleButton.disabled = false; }
        return;
      }
      const button = event.target.closest('[data-invitation-id][data-invitation-status], [data-connection-id][data-invitation-status]');
      if (!button) return;
      button.disabled = true;
      try {
        if (button.dataset.connectionId) {
          const { respondToConnectionRequest } = await import('./firebase-client.js?v=20261025-2');
          await respondToConnectionRequest(button.dataset.connectionId, button.dataset.invitationStatus);
        } else {
          const { respondToTeamInvitation } = await import('./firebase-client.js?v=20261025-2');
          await respondToTeamInvitation(button.dataset.invitationId, button.dataset.invitationStatus);
        }
        await load();
      } catch (error) {
        list.textContent = error.message || 'Your response could not be saved.';
        button.disabled = false;
      }
    }, { signal });
    document.addEventListener('mdi-notifications-refresh', load, { signal });
  }
  load();
  const refreshTimer = setInterval(() => {
    if (user && document.visibilityState === 'visible') load();
  }, 60000);
  signal.addEventListener('abort', () => clearInterval(refreshTimer), { once: true });
  document.addEventListener('visibilitychange', () => {
    if (user && document.visibilityState === 'visible') load();
  }, { signal });
}
