const stageOrder = ['idea', 'building', 'validation', 'launch'];
const stageLabels = { idea: 'Idea', building: 'Build', validation: 'MVP', launch: 'Launch' };
const stageDetails = {
  idea: 'Clarify the customer, the problem, and the assumptions your team needs to test.',
  building: 'Turn the idea into a working product and build a steady team rhythm.',
  validation: 'Test with early users, gather evidence, and improve the product from what you learn.',
  launch: 'Prepare the product, team, and customer path for launch.'
};
const plans = { starter: 'Starter', builder: 'Builder', 'builder-pro': 'Builder Pro', startup: 'Startup', 'startup-pro': 'Startup Pro' };
const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const getInitials = value => String(value || 'MDI').trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
const localDateKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

function isDueToday(value, now = new Date()) {
  const raw = String(value || '').trim();
  if (/^today$/i.test(raw)) return true;
  const isoDateOnly = /^(\d{4}-\d{2}-\d{2})$/.exec(raw);
  if (isoDateOnly) return isoDateOnly[1] === localDateKey(now);
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const timestamp = new Date(raw);
    return !Number.isNaN(timestamp.getTime()) && localDateKey(timestamp) === localDateKey(now);
  }
  const monthDay = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:,?\s+(\d{4}))?$/i.exec(raw);
  const parsed = monthDay ? new Date(`${monthDay[1]} ${monthDay[2]}, ${monthDay[3] || now.getFullYear()}`) : new Date(raw);
  return !Number.isNaN(parsed.getTime()) && localDateKey(parsed) === localDateKey(now);
}

function setText(selector, value) { const element = $(selector); if (element) element.textContent = value; }
function setDashboardTitle(value) { $('#teamName').innerHTML = `${escapeHtml(value)}<span>.</span>`; }

function renderStage(stage, canEdit, stageStatus = '') {
  const recognized = stageOrder.includes(stage) ? stage : null;
  const activeIndex = recognized ? stageOrder.indexOf(recognized) : -1;
  const path = $('#journeyPath');
  path.replaceChildren();
  stageOrder.forEach((key, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `journey-stage${index < activeIndex ? ' is-complete' : ''}${key === recognized ? ' is-current' : ''}`;
    button.dataset.stage = key;
    button.setAttribute('aria-label', `${stageLabels[key]}${index < activeIndex ? ', completed stage' : key === recognized ? ', current startup stage' : ''}`);
    if (key === recognized) button.setAttribute('aria-current', 'step');
    button.innerHTML = `<span class="stage-node" aria-hidden="true">${index < activeIndex ? '' : `0${index + 1}`}</span><span>${stageLabels[key]}</span>`;
    button.addEventListener('click', () => {
      setText('#stageInfoTitle', `${stageLabels[key]} stage`);
      setText('#stageInfoText', `${stageDetails[key]}${key === recognized ? ' This is the current stage.' : ''}`);
      $('#stageInfoDialog').showModal();
    });
    path.append(button);
  });
  setText('#stageCounter', recognized ? `STAGE 0${activeIndex + 1} OF 04` : 'STAGE NOT SET');
  setText('#currentStageName', recognized ? `${stageLabels[recognized]} stage` : 'Stage not set');
  setText('#stageDescription', recognized ? stageDetails[recognized] : 'The founder can set the startup’s current stage.');
  const editor = $('#stageEditor');
  editor.hidden = !canEdit;
  if (recognized) $('#stageSelect').value = recognized;
  setText('#stageStatus', stageStatus);
}

function renderRoster(members) {
  const list = $('#rosterList');
  setText('#memberCount', String(members.length));
  $('#memberCountButton').setAttribute('aria-label', `${members.length} verified team ${members.length === 1 ? 'member' : 'members'}. View team roster.`);
  if (!members.length) {
    list.innerHTML = '<p class="today-empty">No verified team members are available to display yet.</p>';
    return;
  }
  list.innerHTML = members.map(member => `<article class="roster-member"><span class="member-avatar" aria-hidden="true">${escapeHtml(getInitials(member.name))}</span><span class="member-details"><strong>${escapeHtml(member.name)}</strong><small>${member.username ? `@${escapeHtml(member.username)}` : 'Verified MDI member'}</small></span><span class="member-role">${escapeHtml(member.role)}</span></article>`).join('');
}

function renderApplications(requests, teamId) {
  const panel = $('#applicationPanel');
  const list = $('#applicationList');
  panel.hidden = !teamId;
  if (!teamId) return;
  const applications = requests.filter(item => item.teamId === teamId && item.requestType === 'team_join' && item.direction === 'incoming')
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)).slice(0, 12);
  if (!applications.length) {
    list.innerHTML = '<p class="today-empty">No applications yet. New applicants will appear here for your team to review.</p>';
    return;
  }
  list.innerHTML = applications.map(item => {
    const status = item.status === 'accepted' ? 'Accepted · added to the team' : item.status === 'declined' ? 'Not selected' : 'Waiting for a team decision';
    const profile = item.applicationProfile || {};
    const profileSkills = [...(profile.skills || []), profile.otherSkill || ''].filter(Boolean).join(', ') || 'Not added';
    const sample = item.workSample?.attached ? `<p><button class="application-sample-button" type="button" data-download-sample="${escapeHtml(item.id)}">Open work sample PDF ↗</button></p>` : '<p>No work sample attached.</p>';
    const actions = item.status === 'pending' ? `<div class="application-actions"><button type="button" data-application-action="accepted" data-request-id="${escapeHtml(item.id)}">Accept</button><button type="button" data-application-action="declined" data-request-id="${escapeHtml(item.id)}">Reject</button></div>` : `<div class="application-actions"><span class="member-role">${status}</span></div>`;
    return `<article class="application-row"><div><small>@${escapeHtml(item.fromUsername || 'mdi-member')} · ${escapeHtml(new Date(Number(item.createdAt) || Date.now()).toLocaleDateString())}</small><h3>${escapeHtml(item.fromName || 'MDI applicant')}</h3><p>${escapeHtml((item.applicationSkills || item.fromSkills || []).join(', ') || 'Skills not listed')} · ${escapeHtml(item.experienceYears === undefined ? 'Experience not listed' : `${item.experienceYears} years experience`)}</p><details><summary>View applicant profile and application</summary><p><strong>MDI profile:</strong> ${escapeHtml(profile.displayName || item.fromName || 'MDI applicant')} · @${escapeHtml(profile.username || item.fromUsername || 'member')}</p><p><strong>Profile skills:</strong> ${escapeHtml(profileSkills)}</p><p><strong>Relevant experience:</strong> ${escapeHtml(item.experience || 'No experience description provided.')}</p>${item.message ? `<p><strong>Note:</strong> ${escapeHtml(item.message)}</p>` : ''}${sample}</details></div>${actions}</article>`;
  }).join('');
}

async function loadApplications(teamId = window.mdiDashboardTeamId) {
  const panel = $('#applicationPanel');
  if (!teamId) { panel.hidden = true; return; }
  panel.hidden = false;
  $('#applicationList').innerHTML = '<p class="today-empty">Loading team applications…</p>';
  try {
    const service = await import('./firebase-client.js?v=20261025-2');
    const requests = await service.getConnectionRequests();
    renderApplications(requests, teamId);
  } catch (error) {
    $('#applicationList').innerHTML = `<p class="today-empty">${escapeHtml(error.message || 'Applications could not load. Try refreshing.')}</p>`;
  }
}

function renderTasks(workspace, canOpenWorkspace, teamId) {
  const tasks = (workspace?.tasks || []).filter(task => task && typeof task === 'object');
  const dueToday = tasks.filter(task => isDueToday(task.due));
  const completeCount = dueToday.filter(task => task.done === true).length;
  const totalCount = dueToday.length;
  const percent = totalCount ? Math.round((completeCount / totalCount) * 100) : 0;
  setText('#todayPercent', totalCount ? `${percent}%` : '—');
  setText('#completedTaskCount', String(completeCount));
  setText('#totalTaskCount', String(totalCount));
  const progress = $('#todayProgress');
  progress.setAttribute('aria-valuenow', String(percent));
  progress.setAttribute('aria-valuetext', totalCount ? `${completeCount} of ${totalCount} tasks due today completed` : 'No tasks are due today');
  progress.querySelector('i').style.width = `${percent}%`;
  const taskList = $('#todayTaskList');
  if (!canOpenWorkspace) {
    taskList.innerHTML = '<p class="today-empty">Shared tasks appear once the startup plan is active.</p>';
  } else if (!totalCount) {
    taskList.innerHTML = `<p class="today-empty">${teamId ? 'No tasks due today. Your team has a clear day to plan the next move.' : 'You have no tasks scheduled for today. Add a next step whenever you are ready.'}</p>`;
  } else {
    taskList.innerHTML = dueToday.slice(0, 4).map(task => `<div class="today-task${task.done ? ' is-done' : ''}"><i aria-hidden="true"></i><span>${escapeHtml(task.title || 'Untitled task')}</span></div>`).join('');
  }
  const link = $('#todayWorkspaceLink');
  const target = new URL('workspace.html', location.href);
  if (teamId) target.searchParams.set('team', teamId);
  target.searchParams.set('view', 'My work');
  target.searchParams.set('due', 'today');
  link.href = target.href;
  link.setAttribute('aria-disabled', String(!canOpenWorkspace));
  if (!canOpenWorkspace) link.tabIndex = -1;
  else link.removeAttribute('tabindex');
}

function showLoaded(snapshot) {
  const { teams = [], team, profile = {}, members = [], workspace = null, canOpenWorkspace = true } = snapshot;
  $('#dashboardLoading').hidden = true;
  $('#dashboardError').hidden = true;
  $('#dashboardContent').hidden = false;
  $('#dashboardNotice').hidden = true;
  $('#teamRoster').hidden = !team;
  $('#soloWorkspaceCard').hidden = Boolean(team);
  $('#teamSwitcher').hidden = teams.length < 2;

  const switcher = $('#teamSelect');
  if (teams.length > 1) {
    switcher.replaceChildren(...teams.map(item => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = `${item.name || 'Untitled startup'}${item.status === 'active' ? '' : ' · plan pending'}`;
      option.selected = item.id === team?.id;
      return option;
    }));
  }

  if (team) {
    window.mdiDashboardTeamId = team.id;
    setText('#todayTitle', 'Today’s team focus');
    setText('#dashboardOverline', team.role === 'owner' ? 'YOUR STARTUP, IN ONE VIEW' : 'YOUR TEAM, IN ONE VIEW');
    setDashboardTitle(team.name || 'Your startup');
    setText('#teamDescription', `${team.role === 'owner' ? 'Founder dashboard' : 'Team member dashboard'} · ${members.length} verified ${members.length === 1 ? 'member' : 'members'}`);
    const status = $('#planStatus');
    status.classList.toggle('is-pending', team.status !== 'active');
    setText('#planStatus span', team.status === 'active' ? `${plans[team.planCode] || 'MDI'} plan active` : 'Plan pending');
    renderRoster(members);
    renderStage(team.founderStage || (team.role === 'owner' ? profile.founderStage : ''), team.role === 'owner' && team.status === 'active');
    renderTasks(workspace, canOpenWorkspace, team.id);
    if (team.status !== 'active') {
      $('#dashboardNotice').hidden = false;
      setText('#dashboardNoticeText', 'This team is verified, but its plan is still pending. The shared workspace and today’s tasks stay locked until a trusted active subscription is recorded.');
    }
    setText('#dashboardUpdated', 'PRIVATE TO YOUR VERIFIED TEAM');
  } else {
    setText('#dashboardOverline', 'YOUR PRIVATE MDI SPACE');
    setText('#todayTitle', 'Your work today');
    setDashboardTitle(profile.isFounder ? (profile.startupName || 'Your founder dashboard') : 'Your personal dashboard');
    setText('#teamDescription', profile.isFounder ? 'Your private workspace, startup stage, and work due today.' : 'Your private MDI workspace and next steps.');
    setText('#planStatus span', `${plans[profile.planCode] || 'MDI'} member`);
    $('#planStatus').classList.remove('is-pending');
    setText('#soloTitle', profile.isFounder ? 'Your personal founder workspace' : 'Your private workspace');
    $('#teamRoster').hidden = true;
    $('#soloWorkspaceCard').hidden = false;
    renderStage(profile.isFounder ? profile.founderStage : '', profile.isFounder === true);
    renderTasks(workspace, true, null);
    setText('#dashboardUpdated', 'PRIVATE TO YOUR ACCOUNT');
  }

  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local time';
  setText('#timezoneLabel', `YOUR TIME · ${timezone}`);
  setText('#localDateLabel', new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date()).toUpperCase());
}

function showError(error) {
  $('#dashboardLoading').hidden = true;
  $('#dashboardContent').hidden = true;
  $('#dashboardError').hidden = false;
  const denied = error?.status === 403 || error?.code === 'permission-denied' || /verified access|access to that startup/i.test(error?.message || '');
  setText('#dashboardErrorTitle', denied ? 'You don’t have access to this startup.' : 'We couldn’t load this startup.');
  setText('#dashboardErrorText', denied ? 'We could not verify your membership for the selected team. No other team or personal workspace data has been shown.' : error?.message || 'Check your connection and retry. This page will not substitute another team’s information.');
}

async function loadDashboard() {
  $('#dashboardLoading').hidden = false;
  $('#dashboardContent').hidden = true;
  $('#dashboardError').hidden = true;
  if (window.MDI_LOCAL_DEMO) {
    const profile = JSON.parse(localStorage.getItem('mdi-local-demo-profile-v1') || '{}');
    const workspace = JSON.parse(localStorage.getItem('mdi-workspace-v2') || '{}');
    const team = {
      id: 'local-demo-northstar', name: profile.startupName || 'Northstar Labs', role: 'owner',
      status: 'active', planCode: 'builder-pro', founderStage: profile.founderStage || 'building',
      startupCode: JSON.parse(localStorage.getItem('mdi-local-demo-plan-v1') || '{}').startupCode || 'MDI-DEMO-TEAM'
    };
    const requestsKey = 'mdi-local-demo-requests-v1';
    if (!localStorage.getItem(requestsKey)) localStorage.setItem(requestsKey, JSON.stringify([
      { id: 'demo-request-1', teamId: team.id, requestType: 'team_join', direction: 'incoming', status: 'pending', fromName: 'Aarav Mehta', fromUsername: 'aarav_mehta', createdAt: Date.now(), applicationSkills: ['Product management', 'Research'], experienceYears: 2, experience: 'Built onboarding flows for two early-stage products.', message: 'I would love to help validate the customer journey.', applicationProfile: { displayName: 'Aarav Mehta', username: 'aarav_mehta', skills: ['Product management', 'Research'] } }
    ]));
    showLoaded({ teams: [team], team, profile: { ...profile, planCode: 'builder-pro' }, members: [
      { name: 'Demo Founder', username: 'demo_founder', role: 'Founder' },
      { name: 'Maya Kapoor', username: 'maya_k', role: 'Product' },
      { name: 'Rohan Patel', username: 'rohan_p', role: 'Research' }
    ], workspace, canOpenWorkspace: true });
    const loadDemoRequests = () => {
      const requests = JSON.parse(localStorage.getItem(requestsKey) || '[]');
      renderApplications(requests.map(item => ({ ...item, direction: 'incoming' })), team.id);
    };
    loadDemoRequests();
    $('#refreshApplications').onclick = loadDemoRequests;
    $('#applicationList').addEventListener('click', event => {
      const button = event.target.closest('[data-application-action]');
      if (!button) return;
      const requests = JSON.parse(localStorage.getItem(requestsKey) || '[]');
      const request = requests.find(item => item.id === button.dataset.requestId);
      if (request) { request.status = button.dataset.applicationAction; localStorage.setItem(requestsKey, JSON.stringify(requests)); loadDemoRequests(); }
    });
    document.body.classList.add('mdi-local-demo');
    return;
  }
  try {
    const { firebaseConfigured, subscribeAuth, getTeamDashboardSnapshot } = await import('./firebase-client.js?v=20261025-2');
    if (!firebaseConfigured) throw new Error('Firebase is not configured for this dashboard.');
    const user = await new Promise(resolve => {
      let unsubscribe = () => {};
      unsubscribe = subscribeAuth(currentUser => { unsubscribe(); resolve(currentUser); });
    });
    if (!user) throw new Error('Sign in to open your MDI dashboard.');
    const params = new URLSearchParams(location.search);
    const snapshot = await getTeamDashboardSnapshot(params.get('team'));
    showLoaded(snapshot);
    if (snapshot.team?.status === 'active') loadApplications(snapshot.team.id);
    else $('#applicationPanel').hidden = true;
    if (!document.body.dataset.dashboardAuthReady) {
      document.body.dataset.dashboardAuthReady = 'true';
      subscribeAuth(nextUser => { if (!nextUser) location.replace('login.html?next=dashboard.html'); });
    }
  } catch (error) {
    console.error('MDI dashboard could not be loaded.', error);
    showError(error);
  }
}

$('#closeStageInfo').addEventListener('click', () => $('#stageInfoDialog').close());
$('#stageInfoDialog').addEventListener('click', event => { if (event.target === $('#stageInfoDialog')) $('#stageInfoDialog').close(); });
$('#retryDashboard').addEventListener('click', loadDashboard);
$('#teamSelect').addEventListener('change', event => {
  const id = event.currentTarget.value;
  if (id) location.assign(`dashboard.html?team=${encodeURIComponent(id)}`);
});
$('#memberCountButton').addEventListener('click', () => $('#teamRoster').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }));
$('#refreshApplications').addEventListener('click', () => loadApplications());
$('#applicationList').addEventListener('click', async event => {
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
    } catch (error) {
      $('#applicationList').insertAdjacentHTML('afterbegin', `<p class="today-empty">${escapeHtml(error.message || 'The work sample could not be opened.')}</p>`);
    } finally { sampleButton.disabled = false; }
    return;
  }
  const button = event.target.closest('[data-application-action]');
  if (!button) return;
  button.disabled = true;
  try {
    const service = await import('./firebase-client.js?v=20261025-2');
    await service.respondToConnectionRequest(button.dataset.requestId, button.dataset.applicationAction);
    await loadApplications();
    if (button.dataset.applicationAction === 'accepted') await loadDashboard();
  } catch (error) {
    button.disabled = false;
    $('#applicationList').insertAdjacentHTML('afterbegin', `<p class="today-empty">${escapeHtml(error.message || 'Your decision could not be saved.')}</p>`);
  }
});
$('#stageEditor').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    setText('#stageStatus', 'Saving the startup stage…');
    $('#stageStatus').classList.remove('is-error');
    try {
      if (window.MDI_LOCAL_DEMO) {
        const stageKey = $('#stageSelect').value;
        const profile = JSON.parse(localStorage.getItem('mdi-local-demo-profile-v1') || '{}');
        profile.founderStage = stageKey;
        localStorage.setItem('mdi-local-demo-profile-v1', JSON.stringify(profile));
        setText('#stageStatus', 'Stage saved in this browser.');
        renderStage(stageKey, true, 'Stage saved in this browser.');
        return;
      }
      const params = new URLSearchParams(location.search);
      const client = await import('./firebase-client.js?v=20261025-2');
      const teamId = params.get('team') || window.mdiDashboardTeamId || '';
      const result = teamId
        ? await client.updateTeamFounderStage(teamId, $('#stageSelect').value)
        : await client.updateSoloFounderStage($('#stageSelect').value);
      setText('#stageStatus', 'Startup stage saved.');
      const stageKey = $('#stageSelect').value;
      renderStage(stageKey, true, 'Startup stage saved.');
      document.dispatchEvent(new CustomEvent('mdi-team-stage-updated', { detail: result }));
    } catch (error) {
      setText('#stageStatus', error.message || 'The stage could not be saved.');
      $('#stageStatus').classList.add('is-error');
    } finally {
      button.disabled = false;
    }
});
loadDashboard();
