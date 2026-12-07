import { firebaseConfigured, subscribeAuth, getFounderProfile, getMyTeams, getFounderStartupCode, updateTeamFounderStage, updateSoloFounderStage, saveFounderProfile, joinStartupWithCode, signOutUser } from './firebase-client.js?v=20261207-1';

const $ = selector => document.querySelector(selector);
const app = $('#profileApp');
const loading = $('#loadingState');
const stageLabels = { idea: 'Idea', building: 'Build', validation: 'MVP', launch: 'Launch' };
const stageNumbers = { idea: '01', building: '02', validation: '03', launch: '04' };
const stageOrder = ['idea', 'building', 'validation', 'launch'];
let signedInUser = null;
let currentProfile = null;
let currentTeam = null;


function initials(name = '') {
  const letters = name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]);
  return (letters.join('') || 'MD').toUpperCase();
}
function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[character]);
}
function setGate(title, message, link = 'login.html') {
  window.dispatchEvent(new Event('mdi-profile-finished'));
  document.body.innerHTML = `<main class="gate"><section class="gate-card"><span class="label">MILLION DOLLAR IDEA</span><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><a href="${link}">${link === 'login.html' ? 'Go to sign in ↗' : 'Back to MDI ↗'}</a></section></main>`;
}
function profileStage(profile) { return stageOrder.includes(profile?.founderStage) ? profile.founderStage : 'building'; }
function renderStage(stage) {
  const track = $('#stageTrack');
  track.innerHTML = stageOrder.map((key, index) => `<div class="stage ${index < stageOrder.indexOf(stage) ? 'complete' : ''} ${key === stage ? 'current' : ''}"><span>${stageLabels[key]}</span></div>`).join('');
  track.setAttribute('aria-label', `Your current founder stage: ${stageLabels[stage]}, stage ${stageNumbers[stage]} of 04`);
  $('#stageName').textContent = stageLabels[stage];
  $('#stageCount').textContent = `STAGE ${stageNumbers[stage]} OF 04`;
  $('#projectStage').textContent = stageLabels[stage];
}
function renderProfile(profile, user, team = null) {
  currentProfile = { ...profile };
  currentTeam = team;
  const displayName = profile.displayName || user.displayName || user.email?.split('@')[0] || 'Founder';
  const username = profile.username || displayName.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20) || 'founder';
  const isFounder = profile.isFounder === true;
  const profileRoles = [...(Array.isArray(profile.skills) ? profile.skills : []), ...(profile.otherSkill ? [profile.otherSkill] : [])];
  const teamRoles = [...new Set([...(team?.memberApplicationSkills || []), ...(team?.memberJobTitle ? String(team.memberJobTitle).split(',').map(role => role.trim()) : [])].filter(Boolean))];
  const roles = teamRoles.length ? teamRoles : profileRoles;
  const startup = isFounder ? (profile.startupName || 'Not added yet') : (team?.name || (roles.join(', ') || 'Add your skills and roles'));
  const stage = team?.founderStage && stageOrder.includes(team.founderStage) ? team.founderStage : profileStage(profile);
  $('#profileTypeLabel').textContent = isFounder ? 'YOUR FOUNDER PROFILE' : 'YOUR CONTRIBUTOR PROFILE';
  $('#profileDetailLabel').textContent = isFounder ? 'STARTUP / IDEA' : (team ? 'YOUR STARTUP TEAM' : 'SKILLS & ROLES');
  $('#directoryFact').hidden = !isFounder;
  $('#stagePanel').hidden = !isFounder && !team;
  $('#stageControl').hidden = !isFounder || Boolean(team && (team.role !== 'owner' || team.status !== 'active'));
  $('#stageReadonlyNote').hidden = isFounder || !team;
  $('#projectDescriptor').textContent = isFounder ? 'WHAT YOU ARE BUILDING' : (team ? 'YOUR ROLE ON THIS TEAM' : 'HOW YOU CAN CONTRIBUTE');
  $('#projectStageLabel').textContent = isFounder ? 'Current stage' : 'Primary role';
  if (!isFounder) $('#projectStage').textContent = roles[0] || 'Contributor';
  const completionFields = [
    ['completionName', Boolean(profile.displayName || user.displayName)],
    ['completionUsername', Boolean(profile.username)],
    ['completionStartup', Boolean(isFounder ? profile.startupName : roles.length)],
    ['completionStage', Boolean(!isFounder || profile.founderStage)],
  ];
  const completion = completionFields.filter(([, complete]) => complete).length * 25;
  $('#profileName').innerHTML = `${escapeHtml(displayName)}<span class="name-period">.</span>`;
  $('#profileUsername').textContent = `@${username}`;
  $('#profileEmail').textContent = user.email || 'Email hidden';
  $('#sideName').textContent = displayName;
  $('#sideEmail').textContent = user.email || 'Signed in to MDI';
  const avatar = $('#avatar');
  avatar.textContent = initials(displayName);
  avatar.setAttribute('aria-label', `${displayName} profile avatar`);
  if (user.photoURL) {
    const photo = document.createElement('img');
    photo.src = user.photoURL;
    photo.alt = '';
    photo.addEventListener('error', () => photo.remove(), { once: true });
    avatar.append(photo);
  }
  $('#profileIntro').textContent = isFounder
    ? (startup === 'Not added yet' ? 'Tell the MDI community what you are building.' : `Building ${startup} with MDI. Keep your profile current so people know what you are building.`)
    : (team ? `You’re part of ${team.name}. Your team role and shared startup progress appear here.` : `You’re here to contribute as ${roles.join(', ') || 'a teammate'}. Keep your profile current so founders can see where you can help.`);
  $('#startupName').textContent = startup;
  $('#directoryVisibility').textContent = profile.listedInFounderConnect ? 'Listed in Founder Connect' : 'Private listing';
  $('#projectTitle').textContent = isFounder ? startup : (roles[0] || 'Your contribution');
  $('#projectCopy').textContent = isFounder
    ? (startup === 'Not added yet' ? 'Your featured project will appear here once you complete your founder profile.' : `Your current MDI build: ${startup}. Keep your progress and next step up to date.`)
    : (team ? `${roles.join(', ') || 'Team member'} at ${team.name}. Your accepted role is part of your MDI profile, and your startup stage follows this team.` : (roles.length ? `Your MDI profile lists these skills and roles: ${roles.join(', ')}.` : 'Add your skills and roles so founders can see how you can contribute.'));
  $('#completionPercent').textContent = `${completion}%`;
  $('#completionBar').style.width = `${completion}%`;
  $('#completionTrack').setAttribute('aria-valuenow', String(completion));
  completionFields.forEach(([id, complete]) => {
    const item = $(`#${id}`);
    item.classList.toggle('is-complete', complete);
    item.querySelector('i').textContent = complete ? '✓' : '·';
  });
  $('#completionNote').textContent = completion === 100 ? 'Your MDI profile has the essentials.' : 'Complete your profile so people can get to know you.';
  $('#completionStartup').lastChild.textContent = isFounder ? ' Startup or idea' : ' Skills and roles';
  $('#completionStage').lastChild.textContent = isFounder ? ' Current stage' : ' Contributor profile';
  if (isFounder) renderStage(stage);
  else if (team) renderStage(stage);
  if (!isFounder) $('#projectStage').textContent = roles[0] || 'Contributor';
  $('#profileStageSelect').value = stage;
  $('#memberStartupName').textContent = team?.name || '';
  $('#memberTeamPlan').textContent = team ? 'Your startup team and progress.' : '';
  $('#startupMembershipPanel').hidden = !team;
  $('#teamStartupCodePanel').hidden = team?.role !== 'owner' || !team?.startupCode;
  if (team?.startupCode) $('#teamStartupCode').textContent = team.startupCode;
  $('#joinStartupPanel').hidden = isFounder || Boolean(team);
  $('#joinStartupCard').hidden = isFounder || Boolean(team);
  if (!isFounder && !team && location.hash === '#joinStartupPanel') {
    requestAnimationFrame(() => $('#joinStartupPanel').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }));
  }
  $('#founderStartupField').hidden = !isFounder;
  $('#founderStageField').hidden = !isFounder;
  $('#founderSectorField').hidden = !isFounder;
  $('#founderLookingForField').hidden = !isFounder;
  $('#founderListingControls').hidden = !isFounder;
  ['#founderProblemField','#founderNeedField','#founderLocationField','#founderCommitmentField'].forEach(selector=>$(selector).hidden=!isFounder);
  $('#editDisplayName').value = profile.displayName || displayName;
  $('#editUsername').value = profile.username || username;
  $('#editStartupName').value = profile.startupName || '';
  $('#editStartupName').required = isFounder;
  $('#editFounderStage').value = stage;
  $('#editSector').value = profile.sector || '';
  const roleValues = [...document.querySelectorAll('input[name="startupNeeds"]')].map(input => input.value);
  const selectedNeeds = String(profile.lookingFor || '').split(',').map(item => item.trim()).filter(Boolean);
  document.querySelectorAll('input[name="startupNeeds"]').forEach(input => { input.checked = selectedNeeds.includes(input.value); });
  $('#editLookingFor').value = selectedNeeds.filter(role => !roleValues.includes(role)).join(', ');
  $('#editFounderStage').disabled = true;
  $('#editSummary').value = profile.summary || '';
  $('#editCustomerProblem').value = profile.customerProblem || '';
  $('#editCurrentNeed').value = profile.currentNeed || '';
  $('#editLocation').value = profile.location || '';
  $('#editCommitment').value = profile.commitment || '';
  $('#listedInFounderConnect').checked = Boolean(profile.listedInFounderConnect);
  $('#founderAttested').checked = Boolean(profile.founderAttested);
}
function showEdit(show = true) { $('#editPanel').hidden = !show; if (show) $('#editDisplayName').focus(); }
function setStatus(message, error = false) { const status = $('#formStatus'); status.textContent = message; status.classList.toggle('is-error', error); }
function setActionStatus(message) { $('#profileActionStatus').textContent = message; }

if (window.MDI_LOCAL_DEMO) {
  const profile = JSON.parse(localStorage.getItem('mdi-local-demo-profile-v1') || '{}');
  const plan = JSON.parse(localStorage.getItem('mdi-local-demo-plan-v1') || 'null');
  signedInUser = { uid: 'local-demo-user', displayName: profile.displayName || 'Demo Founder', email: 'demo@local.mdi' };
  const team = plan && plan.code !== 'starter' ? {
    id: 'local-demo-northstar', name: profile.startupName || 'Northstar Labs', role: 'owner', status: 'active',
    planCode: plan.code, startupCode: plan.startupCode || 'MDI-DEMO-TEAM', founderStage: profile.founderStage || 'building'
  } : null;
  renderProfile(profile, signedInUser, team);
  if (team) $('#teamStartupCode').textContent = team.startupCode;
  loading.hidden = true;
  app.hidden = false;
  window.dispatchEvent(new Event('mdi-profile-finished'));
} else if (!firebaseConfigured) {
  setGate('Connect your account first.', 'Firebase sign-in is not configured for this MDI preview.');
} else {
  subscribeAuth(async user => {
    if (!user) { location.replace('login.html?next=profile.html'); return; }
    signedInUser = user;
    try {
      const [profile, teams] = await Promise.all([getFounderProfile(user), getMyTeams().catch(() => [])]);
      let team = teams.find(item => item.status === 'active') || teams[0] || null;
      if (team?.role === 'owner' && team.status === 'active') {
        try {
          const codeRecord = await getFounderStartupCode(team.id);
          team = { ...team, startupCode: codeRecord.startupCode };
        } catch (error) {
          console.warn('The founder startup code is not available yet.', error);
        }
      }
      renderProfile(profile, user, team);
          if (profile.isFounder === true) {
        import('./founder-verification.js?v=20261122-1')
          .then(({ mountFounderVerification }) => mountFounderVerification($('#founderVerifyPanel'), profile))
          .then(record => {
            if (profile.listedInFounderConnect && record?.status !== 'approved') $('#directoryVisibility').textContent = 'Hidden until you are verified';
          })
          .catch(error => console.warn('Founder verification could not load.', error));
      } else {
        import('./talent-listing.js?v=20261122-2')
          .then(({ mountTalentListing }) => mountTalentListing($('#talentPanel'), profile))
          .catch(error => console.warn('Talent listing could not load.', error));
      }
      import('./talent-intros.js?v=20261122-1')
        .then(({ mountTalentIntros }) => mountTalentIntros($('#intros'), profile))
        .catch(error => console.warn('Intros could not load.', error));
      loading.hidden = true;
      app.hidden = false;
      window.dispatchEvent(new Event('mdi-profile-finished'));
    } catch (error) {
      if (error.status === 404) location.replace('onboarding.html');
      else {
              renderProfile({ displayName: user.displayName || '', username: '', startupName: '', founderStage: 'building' }, user);
        $('#profileIntro').textContent = 'Your account is signed in. Complete your founder profile to add your startup, username, and current stage.';
        setActionStatus('You’re signed in, but Firebase could not load your saved profile. Check your connection and reload to sync it.');
        loading.hidden = true;
        app.hidden = false;
        window.dispatchEvent(new Event('mdi-profile-finished'));
      }
    }
  });
}

$('#editProfileButton').addEventListener('click', () => showEdit(true));
$('#cancelEditButton').addEventListener('click', () => { showEdit(false); setStatus(''); });
$('#shareProfileButton').addEventListener('click', async () => {
  const pageUrl = new URL(location.href);
  pageUrl.search = '';
  pageUrl.hash = '';
  if (currentProfile?.listedInFounderConnect) {
    pageUrl.pathname = pageUrl.pathname.replace(/profile\.html$/, 'founder-connect.html');
    pageUrl.searchParams.set('founder', currentProfile.username);
    pageUrl.hash = 'startups';
  }
  const url = pageUrl.href;
  try {
    await navigator.clipboard.writeText(url);
    setActionStatus(currentProfile?.listedInFounderConnect ? 'Your public Founder Connect listing link was copied.' : 'Your MDI profile link was copied. It remains private to your account.');
  } catch {
    setActionStatus('Could not copy automatically. You can copy the page address from your browser.');
  }
});
$('#signOutButton').addEventListener('click', async () => { await signOutUser(); location.replace('login.html'); });
$('#copyStartupCodeButton').addEventListener('click', async () => {
  if (!currentTeam?.startupCode) return;
  try {
    await navigator.clipboard.writeText(currentTeam.startupCode);
    setActionStatus('Startup code copied. Share it with people you want to join your team.');
  } catch {
    setActionStatus(`Copy this startup code: ${currentTeam.startupCode}`);
  }
});
$('#joinStartupPanel').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('#joinStartupCode');
  const button = $('#joinStartupButton');
  const status = $('#joinStartupStatus');
  const code = input.value.trim();
  if (!code) { input.focus(); return; }
  button.disabled = true;
  status.classList.remove('is-error');
  status.textContent = 'Checking the code and available team seats…';
  try {
    const result = await joinStartupWithCode(code);
    status.textContent = `You joined ${result.teamName}. Updating your profile…`;
    location.reload();
  } catch (error) {
    status.textContent = error.message || 'We could not join that startup. Check the code and try again.';
    status.classList.add('is-error');
    button.disabled = false;
  }
});
$('#saveStageButton').addEventListener('click', async () => {
  if (!signedInUser || currentProfile?.isFounder !== true) return;
  const button = $('#saveStageButton');
  button.disabled = true;
  $('#stageStatus').classList.remove('is-error');
  $('#stageStatus').textContent = 'Saving startup stage…';
  try {
    const stage = $('#profileStageSelect').value;
    if (window.MDI_LOCAL_DEMO) {
      const savedProfile = JSON.parse(localStorage.getItem('mdi-local-demo-profile-v1') || '{}');
      savedProfile.founderStage = stage;
      localStorage.setItem('mdi-local-demo-profile-v1', JSON.stringify(savedProfile));
    } else if (currentTeam?.role === 'owner') await updateTeamFounderStage(currentTeam.id, stage);
    else await updateSoloFounderStage(stage);
    currentProfile.founderStage = stage;
    if (currentTeam) currentTeam.founderStage = stage;
    renderStage(stage);
    if (currentProfile?.isFounder !== true) $('#projectStage').textContent = currentProfile.skills?.[0] || currentProfile.otherSkill || 'Contributor';
    $('#editFounderStage').value = stage;
    $('#stageStatus').textContent = 'Startup stage saved.';
  } catch (error) {
    $('#stageStatus').textContent = error.message || 'Could not save the stage.';
    $('#stageStatus').classList.add('is-error');
  } finally { button.disabled = false; }
});
$('#profileForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!signedInUser || !event.currentTarget.reportValidity()) return;
  const profile = { ...currentProfile, ...Object.fromEntries(new FormData(event.currentTarget).entries()) };
  profile.isFounder = currentProfile?.isFounder === true;
  profile.founderStage = currentProfile?.founderStage || 'building';
  profile.skills = Array.isArray(currentProfile?.skills) ? currentProfile.skills : [];
  profile.otherSkill = currentProfile?.otherSkill || '';
  profile.lookingFor = [
    ...[...document.querySelectorAll('input[name="startupNeeds"]:checked')].map(input => input.value),
    ...$('#editLookingFor').value.split(',').map(item => item.trim()).filter(Boolean)
  ].join(', ');
  profile.listedInFounderConnect = $('#listedInFounderConnect').checked;
  profile.founderAttested = $('#founderAttested').checked;
  const listingMissing = [String(profile.customerProblem || '').trim().length < 10 && 'problem statement (at least 10 characters)', !String(profile.lookingFor || '').trim() && 'at least one open role', !String(profile.commitment || '').trim() && 'team commitment', !String(profile.location || '').trim() && 'location'].filter(Boolean);
  const listingSavedPrivately = profile.listedInFounderConnect && listingMissing.length > 0;
  if (listingSavedPrivately) profile.listedInFounderConnect = false;
  const button = $('#saveProfileButton');
  button.disabled = true; button.textContent = 'Saving…'; setStatus('');
  try {
    const saved = window.MDI_LOCAL_DEMO ? profile : await saveFounderProfile(signedInUser, profile);
    if (window.MDI_LOCAL_DEMO) localStorage.setItem('mdi-local-demo-profile-v1', JSON.stringify(saved));
    renderProfile(saved, signedInUser, currentTeam); showEdit(false); setStatus(''); setActionStatus(listingSavedPrivately ? `Profile saved privately. Add ${listingMissing.join(', ')} before your startup can appear in Founder Connect.` : 'Profile saved.');
  } catch (error) {
    const permissionDenied = error?.code === 'PERMISSION_DENIED' || /permission[_ ]denied/i.test(error?.message || '');
    setStatus(error.status === 409
      ? 'That username is already taken.'
      : permissionDenied
        ? 'We could not save your profile right now. Check that you are still signed in, then try again.'
        : error.message || 'Could not save your profile.', true);
  } finally { button.disabled = false; button.textContent = 'Save changes'; }
});
