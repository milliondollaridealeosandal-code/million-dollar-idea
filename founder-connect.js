import {
  firebaseConfigured, firebaseDataConfigured, subscribeAuth, listFounderProfiles, getFounderProfile,
  sendConnectionRequest, getConnectionRequests, respondToConnectionRequest, saveFounderProfile
} from './firebase-client.js?v=20261025-5';

(() => {
  'use strict';
  const stages = ['idea', 'building', 'validation', 'launch'];
  const stageLabels = { idea: 'Idea', building: 'Build', validation: 'MVP', launch: 'Launch' };
  const grid = document.querySelector('#startupGrid');
  const heroGrid = document.querySelector('#heroStartupGrid');
  const search = document.querySelector('#startupSearch');
  const sharedStartupCode = new URLSearchParams(location.search).get('code') || '';
  if (sharedStartupCode) search.value = sharedStartupCode.slice(0, 180);
  const stageFilter = document.querySelector('#stageFilter');
  const emptyState = document.querySelector('#emptyState');

// Shown in the hero card while no verified startup is listed yet: what Founder Connect does,
// with real counts only (verified startups from this page, talent from founder-talent.js).
function heroNetworkGraph() {
  const roles = [
    { label: 'Developer', icon: 'M8 8l-4 4 4 4M16 8l4 4-4 4', tone: '#c5f277' }, { label: 'Designer', icon: 'M4 20l4-1L19 8l-3-3L5 16l-1 4zM14 7l3 3', tone: '#eab9a2' },
    { label: 'Marketer', icon: 'M4 10v4h3l6 4V6l-6 4H4zM17 9a4 4 0 0 1 0 6', tone: '#a9c6da' }, { label: 'Sales', icon: 'M4 16l5-5 4 4 7-7M15 8h5v5', tone: '#f2d37a' },
    { label: 'Operations', icon: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1', tone: '#b9a9e8' },
  ];
  const talent = Number.isFinite(window.mdiTalentCount) ? window.mdiTalentCount : null;
  // One drawing, two layouts: wide (laptop card) and compact (narrow card / phones).
  const graph = ({ w, h, cx, cy, rx, ry, pill, font, core, compact }) => {
    const nodes = roles.map((r, i) => {
      const angle = -Math.PI / 2 + i * (2 * Math.PI / roles.length);
      return { ...r, i, x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
    });
    const curve = n => { const mx = (cx + n.x) / 2, my = (cy + n.y) / 2; const bend = (n.x < cx ? -1 : 1) * 18; return `M${cx} ${cy} Q ${(mx + bend).toFixed(1)} ${(my - 14).toFixed(1)} ${n.x.toFixed(1)} ${n.y.toFixed(1)}`; };
    const id = compact ? 'c' : 'w';
    return `<svg class="fc-net-graph${compact ? ' fc-net-compact' : ''}" viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="fcGlow${id}"><stop offset="0" stop-color="#b9ff3b" stop-opacity=".32"/><stop offset=".55" stop-color="#b9ff3b" stop-opacity=".07"/><stop offset="1" stop-color="#b9ff3b" stop-opacity="0"/></radialGradient>
        <linearGradient id="fcCore${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e2ff9e"/><stop offset=".55" stop-color="#b9ff3b"/><stop offset="1" stop-color="#7fc21e"/></linearGradient>
        ${nodes.map(n => `<linearGradient id="fcLink${id}${n.i}" gradientUnits="userSpaceOnUse" x1="${cx}" y1="${cy}" x2="${n.x.toFixed(1)}" y2="${n.y.toFixed(1)}"><stop offset="0" stop-color="#b9ff3b" stop-opacity=".85"/><stop offset="1" stop-color="${n.tone}" stop-opacity=".35"/></linearGradient>`).join('')}
      </defs>
      <ellipse class="fc-net-orbit" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/>
      <ellipse class="fc-net-orbit is-inner" cx="${cx}" cy="${cy}" rx="${(rx * .55).toFixed(1)}" ry="${(ry * .55).toFixed(1)}"/>
      <circle cx="${cx}" cy="${cy}" r="${core * 2.3}" fill="url(#fcGlow${id})"/>
      ${nodes.map(n => `<path class="fc-net-link" d="${curve(n)}" stroke="url(#fcLink${id}${n.i})"/>`).join('')}
      ${nodes.map(n => `<circle class="fc-net-pulse" r="3" fill="${n.tone}"><animateMotion dur="2.6s" begin="${(n.i * 0.45).toFixed(2)}s" repeatCount="indefinite" path="${curve(n)}"/></circle>`).join('')}
      <g class="fc-net-core">
        <circle class="fc-net-ring" cx="${cx}" cy="${cy}" r="${core + 10}"/>
        <rect x="${cx - core}" y="${cy - core}" width="${core * 2}" height="${core * 2}" rx="${core * .42}" fill="url(#fcCore${id})"/>
        <text x="${cx}" y="${cy - 2}" text-anchor="middle" class="fc-net-core-title">Your</text><text x="${cx}" y="${cy + 13}" text-anchor="middle" class="fc-net-core-title">startup</text>
      </g>
      ${nodes.map(n => { const x = n.x - pill / 2, y = n.y - 18; return `<g class="fc-net-node" style="--d:${(0.15 + n.i * 0.1).toFixed(2)}s;--tone:${n.tone}"><rect class="fc-net-pill" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pill}" height="36" rx="18"/><circle cx="${(x + 18).toFixed(1)}" cy="${n.y.toFixed(1)}" r="12" fill="${n.tone}" fill-opacity=".16" stroke="${n.tone}" stroke-opacity=".6"/><path class="fc-net-icon" d="${n.icon}" stroke="${n.tone}" transform="translate(${(x + 11).toFixed(1)} ${(n.y - 7).toFixed(1)}) scale(.5833)"/><text x="${(x + 37).toFixed(1)}" y="${(n.y + 5).toFixed(1)}" style="font-size:${font}px">${n.label}</text></g>`; }).join('')}
    </svg>`;
  };
  return `<div class="fc-net" role="img" aria-label="Founder Connect links a verified startup with the people it needs: developers, designers, marketers, sales and operations.">
    ${graph({ w: 600, h: 270, cx: 300, cy: 138, rx: 220, ry: 100, pill: 132, font: 14, core: 34 })}
    ${graph({ w: 340, h: 310, cx: 170, cy: 158, rx: 108, ry: 112, pill: 120, font: 13, core: 30, compact: true })}
    <div class="fc-net-stats">
      <div><strong>${profiles.length}</strong><span>verified startups listed</span></div>
      <div><strong id="heroTalentCount">${talent === null ? '—' : talent}</strong><span>people ready to join</span></div>
      <div><strong>Free</strong><span>to browse and apply</span></div>
    </div>
    <p class="fc-net-note">The first verified startups are being reviewed by MDI now.</p>
    <div class="fc-net-actions"><a class="fc-net-primary" href="profile.html">Founder? Get verified ↗</a><a class="fc-net-secondary" href="#talent">Browse talent ↓</a></div>
  </div>`;
}
  const directoryStatus = document.querySelector('#directoryStatus');
  const dialog = document.querySelector('#startupDialog');
  const dialogContent = document.querySelector('#dialogContent');
  const toast = document.querySelector('#toast');
  const requestPanel = document.querySelector('#requestPanel');
  const requestList = document.querySelector('#requestList');
  let profiles = [];
  let currentUser = null;
  let currentProfile = null;
  let toastTimer;
  let directoryLoaded = false;
  let directoryFailed = false;
  let allRequests = [];
  let requestFilter = 'pending';
  let requestLoadInFlight = false;

  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const stageTitle = key => stageLabels[key] || 'Building';
  const sectorTitle = value => String(value || 'STARTUP').trim().replace(/^sevice$/i, 'SERVICE');
  const roleList = value => String(value || '').split(',').map(item => item.trim()).filter(Boolean);
  const safeHttpsUrl = value => { try { const url = new URL(String(value || '')); return url.protocol === 'https:' ? url.href : ''; } catch { return ''; } };
  const roleChips = value => roleList(value).map(role => `<span class="fc-role-chip">${escapeHTML(role)}</span>`).join('') || '<span class="fc-role-chip is-muted">Open to a conversation</span>';
  function relativeTime(value) {
    const time = Number(value); if (!Number.isFinite(time) || time <= 0) return 'Recently posted';
    const days = Math.max(0, Math.floor((Date.now() - time) / 86400000));
    return days < 1 ? 'Posted today' : days === 1 ? 'Posted 1 day ago' : `Posted ${days} days ago`;
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const stage = stageFilter?.value || 'all';
    const visible = profiles.filter(profile => {
      const matchesStage = stage === 'all' || stageTitle(profile.founderStage) === stage;
      const haystack = [profile.startupName, profile.founderStage, profile.founderCode, profile.sector, profile.summary, profile.customerProblem, profile.currentNeed, profile.commitment, profile.location, profile.displayName, profile.username, profile.lookingFor].join(' ').toLowerCase();
      const roles = roleList(profile.lookingFor);
      const roleFilter = document.querySelector('#roleFilter')?.value || 'all';
      const commitmentFilter = document.querySelector('#commitmentFilter')?.value || 'all';
      const locationFilter = document.querySelector('#locationFilter')?.value.trim().toLowerCase() || '';
      const matchesRole = roleFilter === 'all' || roles.some(role => role.toLowerCase() === roleFilter.toLowerCase());
      const matchesCommitment = commitmentFilter === 'all' || profile.commitment === commitmentFilter;
      const matchesLocation = !locationFilter || String(profile.location || '').toLowerCase().includes(locationFilter);
      return matchesStage && matchesRole && matchesCommitment && matchesLocation && (!query || haystack.includes(query));
    });
    const founderSetup = currentProfile?.isFounder === true;
    const listingTile = `<article class="fc-listing-tile"><span class="fc-listing-tile-mark" aria-hidden="true">＋</span><p class="fc-mono">YOUR NEXT STEP</p><h3>${founderSetup ? 'Complete your listing' : 'Have a startup idea?'}</h3><p>${founderSetup ? 'Add the details people need before your startup can appear in Founder Connect.' : 'Share your startup and invite the right people to build it with you.'}</p><a href="profile.html#founder-profile">${founderSetup ? 'Complete your listing' : 'List your startup'} <span aria-hidden="true">↗</span></a></article>`;
    const cards = visible.map(profile => {
      const stageIndex = stages.indexOf(profile.founderStage);
      const stage = stageTitle(profile.founderStage);
      const initials = profile.displayName.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
      const roles = roleList(profile.lookingFor);
      const isOwner = currentProfile?.username === profile.username;
      const missing = !String(profile.customerProblem || '').trim().length < 10 || !roles.length || !profile.commitment?.trim() || !profile.location?.trim();
      const problem = profile.customerProblem?.trim() || 'Not shared yet';
      const commitment = profile.commitment?.trim() || 'Not shared yet';
      const location = profile.location?.trim() || 'Not shared yet';
      const posted = profile.updatedAt ? relativeTime(profile.updatedAt) : 'Recently posted';
      return `<article class="fc-startup-card ${isOwner && missing ? 'is-incomplete' : ''}">
        <div class="fc-card-meta"><span>Industry · ${escapeHTML(sectorTitle(profile.sector) || 'Not shared yet')}</span><span class="fc-stage-pill">Stage ${Math.max(1, stageIndex + 1)} of 4 · ${escapeHTML(stage)}</span></div>
        <h3>${escapeHTML(profile.startupName)}</h3>
        <p class="fc-idea">${escapeHTML(profile.summary || 'Not shared yet')}</p>
        <div class="fc-founder-line"><span class="fc-founder-avatar" aria-hidden="true">${escapeHTML(initials || 'F')}</span><div><strong>${escapeHTML(profile.displayName)}</strong><small>Founder · ${escapeHTML(posted)}</small></div>${profile.founderVerified ? '<span class="fc-founder-verified is-verified" title="Founder identity checked by MDI"><span aria-hidden="true">✓</span> VERIFIED FOUNDER</span>' : '<span class="fc-founder-verified">FOUNDER</span>'}</div>
        <div class="fc-listing-details"><div><small>PROBLEM TO SOLVE</small><p>${escapeHTML(problem)}</p></div><div class="fc-listing-facts"><span><small>STAGE</small><strong><span class="fc-sr-only">Stage ${Math.max(1, stageIndex + 1)} of 4: </span>${escapeHTML(stage)}</strong></span><span><small>COMMITMENT</small><strong>${escapeHTML(commitment)}</strong></span><span><small>LOCATION</small><strong>${escapeHTML(location)}</strong></span></div></div>
        <div class="fc-cofounder-need"><small>OPEN ROLES</small><div class="fc-role-chips">${roles.length ? roleChips(profile.lookingFor) : '<span class="fc-role-chip is-muted">Not shared yet</span>'}</div></div>
        ${isOwner && missing ? '<p class="fc-listing-private-note" role="status">This listing is incomplete. It stays private until all required details are added.</p>' : ''}
        <div class="fc-card-actions"><button class="fc-card-action" type="button" data-startup="${escapeHTML(profile.username)}" ${missing && !isOwner ? 'disabled aria-disabled="true"' : ''}><span>${isOwner && missing ? 'Complete your listing' : isOwner ? 'View your listing' : missing ? 'Details needed' : 'View and apply'}</span><span aria-hidden="true">↗</span></button>${isOwner && !missing ? `<button class="fc-remove-listing" type="button" data-remove-listing="${escapeHTML(profile.username)}">Remove listing</button>` : ''}</div>
      </article>`;
    }).join('');
    grid.innerHTML = `${cards}${listingTile}`;
    if (heroGrid) {
      const featured = visible.slice(0, 2);
      heroGrid.innerHTML = featured.length ? featured.map(profile => {
        const stage = stageTitle(profile.founderStage);
        const roles = roleList(profile.lookingFor).slice(0, 2);
        return `<article class="fc-hero-startup-card"><div class="fc-hero-card-meta"><span>INDUSTRY · ${escapeHTML(sectorTitle(profile.sector))}</span><span class="fc-stage-pill">${escapeHTML(stage)}</span></div><h2>${escapeHTML(profile.startupName)}</h2><p>${escapeHTML(profile.summary || profile.customerProblem || 'A founder-led team looking for people to build together.')}</p><div class="fc-hero-card-bottom"><span>${roles.map(escapeHTML).join(' · ') || 'Open to a conversation'}</span><button type="button" data-hero-startup="${escapeHTML(profile.username)}" aria-label="Explore ${escapeHTML(profile.startupName)}">Explore ↗</button></div></article>`;
      }).join('') : (directoryLoaded && !directoryFailed && !profiles.length)
        ? heroNetworkGraph()
        : `<p class="fc-hero-listing-state">${!directoryLoaded ? 'Finding founder-approved teams…' : directoryFailed ? 'Startup listings are unavailable right now.' : 'No teams match those filters. Try another stage or search.'}</p>`;
    }
    document.querySelectorAll('[data-stage-chip]').forEach(button => {
      const active = button.dataset.stageChip === stage;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    grid.classList.toggle('has-single-card', visible.length === 1);
    if (profiles.length && !visible.length) {
      emptyState.classList.remove('fc-empty-rich');
      emptyState.textContent = 'No startup teams match these filters. Try a different role, commitment, location, idea, or stage.';
    } else {
      emptyState.classList.add('fc-empty-rich');
      emptyState.innerHTML = `<strong>Founder Connect is just opening.</strong><span>Every startup here is checked by MDI before it's listed, so the first teams are being verified now.</span><span class="fc-empty-actions"><a href="profile.html">I'm a founder: get verified ↗</a><a href="signup.html?next=founder-connect.html">I want to join a team: create a free profile ↗</a><a href="events.html">Meet founders at an event ↗</a></span>`;
    }
    emptyState.hidden = !directoryLoaded || directoryFailed || visible.length > 0;
  }

  function showStartup(username) {
    const profile = profiles.find(item => item.username === username);
    if (!profile) return;
    const stage = stageTitle(profile.founderStage);
    const hasLiveTeam = Boolean(profile.teamId);
    const isOwnListing = currentProfile?.username === profile.username;
    const needs = roleList(profile.lookingFor);
    const detailEntries = [
      ['PROBLEM & CUSTOMER', profile.customerProblem || 'Not shared yet'],
      ['OPEN ROLES', needs.join(', ') || 'Not shared yet'],
      ['LOCATION', profile.location || 'Not shared yet'],
      ['COMMITMENT', profile.commitment || 'Not shared yet']
    ];
    const profileSkills = [...(currentProfile?.skills || []), currentProfile?.otherSkill].filter(Boolean);
    const skills = [...new Set([...profileSkills, ...needs, 'Software developer', 'Product designer', 'Marketing / growth', 'Sales', 'Operations', 'Research', 'Finance', 'Content / communications', 'Data / analytics', 'Customer success'])];
    const profileValue = (...keys) => keys.map(key => currentProfile?.[key]).find(value => typeof value === 'string' && value.trim()) || '';
    const summaryLine = profile.summary || 'A founder-led startup looking for people who want to build together.';
    const detailsHTML = detailEntries.map(([label, value]) => `<div class="fc-dialog-detail"><small>${escapeHTML(label)}</small><strong>${escapeHTML(value)}</strong></div>`).join('');
    const rolesHTML = needs.length ? needs.map(role => `<label class="fc-role-choice"><input type="radio" name="applicationRole" value="${escapeHTML(role)}" required><span>${escapeHTML(role)}</span></label>`).join('') : '<label class="fc-role-choice"><input type="radio" name="applicationRole" value="General application" required><span>General application</span></label>';
    const missingDetails = [['problem statement (at least 10 characters)', String(profile.customerProblem || '').trim().length >= 10 ? profile.customerProblem : ''], ['at least one open role', needs.join(', ')], ['location', profile.location], ['commitment', profile.commitment]].filter(([, value]) => !String(value || '').trim()).map(([label]) => label);
    const startupSummary = `<section class="fc-dialog-summary" aria-label="Startup overview"><p class="fc-dialog-summary-copy">${escapeHTML(summaryLine)}</p>${detailsHTML ? `<div class="fc-dialog-details">${detailsHTML}</div>` : ''}${missingDetails.length ? `<p class="fc-listing-incomplete">${isOwnListing ? 'Complete your listing with' : 'The founder hasn’t shared'} ${escapeHTML(missingDetails.join(', '))}${isOwnListing ? ' so applicants can decide if this team is a fit.' : ' yet. Ask the founder for details before deciding.'}</p>` : ''}${isOwnListing && missingDetails.length ? '<a class="fc-founder-nudge" href="profile.html#founder-profile">Complete your Founder Connect listing ↗</a>' : ''}</section>`;
    const yearsNumber = Number(currentProfile?.experienceYears);
    const prefillYears = Number.isFinite(yearsNumber) && yearsNumber > 0 ? yearsNumber : '';
    const formHTML = isOwnListing ? '<p class="fc-dialog-note">This is your own startup listing.</p>' : missingDetails.length ? '<p class="fc-listing-incomplete">This startup is not accepting applications yet because key details have not been shared. Please check back later.</p>' : `<form id="joinApplicationForm" class="fc-application-form" novalidate data-founder="${escapeHTML(profile.username)}" data-startup="${escapeHTML(profile.startupName)}" data-live-team="${hasLiveTeam}">
      <div class="fc-form-error-summary" id="applicationValidationSummary" role="alert" tabindex="-1" hidden></div>
      <section class="fc-application-section"><div class="fc-application-heading"><h3>Your application</h3><div class="fc-application-progress"><span id="applicationProgressText">0 of 4 required fields done</span><span class="fc-progress-track"><i id="applicationProgressFill"></i></span></div></div>
        <fieldset class="fc-application-field fc-role-field"><legend>Which role would you like to take?</legend><div class="fc-role-options">${rolesHTML}</div><small class="fc-field-error" data-error-for="applicationRole" hidden>Choose the role that best fits you.</small></fieldset>
        <fieldset class="fc-application-field fc-application-skills"><legend>Skills you bring</legend><div class="fc-skill-chip-grid" role="group" aria-describedby="applicationSkillsHint">${skills.map(skill => { const selected = profileSkills.some(item => item.toLowerCase() === skill.toLowerCase()); return `<button type="button" class="fc-skill-toggle" data-application-skill="${escapeHTML(skill)}" aria-pressed="${selected}">${escapeHTML(skill)}</button>`; }).join('')}</div><small id="applicationSkillsHint">Choose at least one skill. Your profile skills are preselected when available.</small><small class="fc-field-error" data-error-for="applicationSkills" hidden>Choose at least one skill you bring.</small></fieldset>
        <div class="fc-application-field"><label for="joinExperienceYears">Relevant experience</label><div class="fc-years-control"><input id="joinExperienceYears" type="number" min="0.5" max="60" step="0.5" inputmode="decimal" list="experienceYearOptions" placeholder="Years, for example 2" value="${escapeHTML(prefillYears)}" aria-describedby="yearsError"><datalist id="experienceYearOptions"><option value="0.5" label="Less than 1 year"></option></datalist><span>For less than 1 year, enter 0.5.</span></div><small class="fc-field-error" id="yearsError" hidden>Enter a value from 0.5 to 60 years.</small></div>
      </section>
        <section class="fc-application-section"><div class="fc-application-heading"><h3>Your experience</h3></div><label class="fc-application-field" for="joinExperience"><span>What have you built or worked on?</span><textarea id="joinExperience" minlength="50" maxlength="1200" rows="4" required aria-describedby="experienceError experienceCountHint" placeholder="Share relevant work, projects, or experience and what you could contribute."></textarea><span class="fc-experience-meta"><small class="fc-field-error" id="experienceError" hidden></small><small id="experienceCountHint" aria-live="polite"><span id="experienceCount">0</span> / 1,200 characters · 50 minimum</small></span></label><details class="fc-optional-details"><summary>Add optional details</summary><div class="fc-optional-fields"><label class="fc-application-field" for="joinPortfolio">Portfolio <small class="fc-optional-label">Optional</small><input id="joinPortfolio" type="url" inputmode="url" placeholder="https://your-portfolio.com" value="${escapeHTML(profileValue('portfolioUrl', 'portfolio', 'website'))}"></label><label class="fc-application-field" for="joinLinkedIn">LinkedIn <small class="fc-optional-label">Optional</small><input id="joinLinkedIn" type="url" inputmode="url" placeholder="https://linkedin.com/in/you" value="${escapeHTML(profileValue('linkedinUrl', 'linkedin'))}"></label><label class="fc-application-field" for="joinGitHub">GitHub <small class="fc-optional-label">Optional</small><input id="joinGitHub" type="url" inputmode="url" placeholder="https://github.com/you" value="${escapeHTML(profileValue('githubUrl', 'github'))}"></label><label class="fc-application-field" for="joinHours">Hours per week <small class="fc-optional-label">Optional</small><input id="joinHours" type="number" min="1" max="80" step="1" placeholder="e.g. 8" value="${escapeHTML(currentProfile?.availabilityHours ?? '')}"></label><label class="fc-application-field" for="joinStartDate">Earliest start date <small class="fc-optional-label">Optional</small><input id="joinStartDate" type="date" value="${escapeHTML(currentProfile?.startDate || '')}"></label><div class="fc-application-field fc-upload-field"><span>Work sample PDF <small class="fc-optional-label">Optional · up to 2 MB</small></span><label class="fc-upload-drop" id="joinUploadDrop" for="joinWorkSample" role="button" tabindex="0" aria-label="Choose a PDF work sample"><span aria-hidden="true">⇧</span><span id="uploadFileName">Choose or drop a PDF work sample</span><small>PDF only · maximum 2 MB</small></label><input class="fc-file-input" id="joinWorkSample" type="file" accept="application/pdf,.pdf"><button class="fc-remove-file" id="removeWorkSample" type="button" hidden>Remove file</button></div><label class="fc-application-field fc-optional-note" for="connectMessage">Note to the startup team <small class="fc-optional-label">Optional</small><textarea id="connectMessage" maxlength="500" rows="2" placeholder="Tell the team why this startup interests you."></textarea></label></div></details><p class="fc-next-step-copy">The founder sees your name, skills, role and application message. Your phone and email stay private.</p></section>
      <footer class="fc-application-footer"><span id="applicationSubmitReason" role="status" aria-live="polite">Complete the required fields to send your application.</span><div><button class="fc-application-cancel" type="button" data-dismiss-dialog>Save draft &amp; close</button><button class="fc-dialog-cta" type="submit">${hasLiveTeam ? 'Send request to founder' : 'Send application'}</button></div></footer>
    </form>`;
    dialogContent.innerHTML = `<div class="fc-dialog-content ${isOwnListing ? 'is-listing-view' : ''}"><header class="fc-dialog-header"><div><div class="fc-dialog-badges"><span class="fc-dialog-sector">${escapeHTML(sectorTitle(profile.sector))}</span><span class="fc-stage-pill">${escapeHTML(stage)}</span></div><h2 id="dialogTitle">${escapeHTML(profile.startupName)}</h2><p class="fc-dialog-founder">${escapeHTML(profile.displayName)} · @${escapeHTML(profile.username)}</p></div><button class="fc-dialog-close" type="button" aria-label="Close application" data-dismiss-dialog>×</button></header><div class="fc-dialog-scroll">${startupSummary}${formHTML}</div></div>`;
    const form = dialog.querySelector('#joinApplicationForm');
    if (form) {
      restoreApplicationDraft(form, profile.username);
      refreshApplicationForm(form);
    }
    dialog.showModal();
    document.body.classList.add('fc-dialog-open');
  }

  function showToast(message, error = false) {
    toast.textContent = message;
    toast.classList.toggle('is-error', error);
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 4500);
  }

  function applicationDraftKey(founder) { return `mdi:founder-connect-draft:${currentUser?.uid || 'guest'}:${founder}`; }
  function persistApplicationDraft(form) {
    if (!form) return;
    const value = id => form.querySelector(`#${id}`)?.value || '';
    const draft = {
      role: form.querySelector('input[name="applicationRole"]:checked')?.value || '',
      skills: [...form.querySelectorAll('[data-application-skill][aria-pressed="true"]')].map(button => button.dataset.applicationSkill),
      years: value('joinExperienceYears'), experience: value('joinExperience'), portfolio: value('joinPortfolio'),
      linkedin: value('joinLinkedIn'), github: value('joinGitHub'), hours: value('joinHours'), startDate: value('joinStartDate'), message: value('connectMessage')
    };
    try { localStorage.setItem(applicationDraftKey(form.dataset.founder), JSON.stringify(draft)); } catch {}
  }

  function restoreApplicationDraft(form, founder) {
    let draft;
    try {
      let saved = localStorage.getItem(applicationDraftKey(founder));
      if (!saved && currentUser) saved = localStorage.getItem(`mdi:founder-connect-draft:guest:${founder}`);
      draft = JSON.parse(saved || 'null');
    } catch { draft = null; }
    if (!draft || !form) return;
    const put = (id, value) => { const input = form.querySelector(`#${id}`); if (input && value !== undefined && value !== '') input.value = value; };
    put('joinExperienceYears', draft.years); put('joinExperience', draft.experience); put('joinPortfolio', draft.portfolio);
    put('joinLinkedIn', draft.linkedin); put('joinGitHub', draft.github); put('joinHours', draft.hours); put('joinStartDate', draft.startDate); put('connectMessage', draft.message);
    if (draft.role) { const role = [...form.querySelectorAll('input[name="applicationRole"]')].find(input => input.value === draft.role); if (role) role.checked = true; }
    if (Array.isArray(draft.skills)) form.querySelectorAll('[data-application-skill]').forEach(button => button.setAttribute('aria-pressed', String(draft.skills.includes(button.dataset.applicationSkill))));
    if (Object.values(draft).some(value => Array.isArray(value) ? value.length : Boolean(value)) && form.querySelector('.fc-optional-details')) form.querySelector('.fc-optional-details').open = true;
    const savedNote = document.createElement('div');
    savedNote.className = 'fc-draft-notice';
    savedNote.innerHTML = `<span>Your saved draft was restored on this device.</span><button type="button" data-discard-application-draft="${escapeHTML(founder)}">Discard draft</button>`;
    form.querySelector('.fc-application-heading')?.after(savedNote);
  }

  function refreshApplicationForm(form) {
    if (!form) return;
    const selected = [...form.querySelectorAll('[data-application-skill][aria-pressed="true"]')];
    const years = Number(form.querySelector('#joinExperienceYears')?.value);
    const yearsValid = form.querySelector('#joinExperienceYears')?.value !== '' && Number.isFinite(years) && years >= 0.5 && years <= 60;
    const experience = form.querySelector('#joinExperience')?.value.trim() || '';
    const role = form.querySelector('input[name="applicationRole"]:checked');
    const complete = [Boolean(role), selected.length > 0, yearsValid, experience.length >= 50];
    const count = complete.filter(Boolean).length;
    form.querySelector('#applicationProgressText').textContent = `${count} of 4 required fields done`;
    form.querySelector('#applicationProgressFill').style.width = `${count * 25}%`;
    const reason = form.querySelector('#applicationSubmitReason');
    if (count === 4) reason.textContent = 'Ready to send. Your contact details stay private.';
    else reason.textContent = `${count} of 4 required fields complete. You can send when you’re ready.`;
    form.querySelector('#experienceCount').textContent = String(experience.length);
  }

  async function loadRequests() {
    if (!currentUser || requestLoadInFlight) return;
    requestLoadInFlight = true;
    try {
      requestPanel.setAttribute('aria-busy', 'true');
      document.querySelector('#refreshRequests').disabled = true;
      document.querySelector('#requestLiveStatus').textContent = 'Updating Founder Connect requests…';
      let requests;
      if (window.MDI_LOCAL_DEMO) requests = JSON.parse(localStorage.getItem('mdi-local-demo-requests-v1') || '[]').map(item => ({ ...item, direction: item.direction || 'outgoing', toStartup: item.toStartup || 'Northstar Labs', toUsername: item.toUsername || 'northstar_founder', requestType: 'team_join' }));
      else {
        if (!firebaseDataConfigured) throw new Error('Connect to MDI to load join requests.');
        requests = await getConnectionRequests();
      }
      requests = requests.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
      allRequests = requests;
      requestPanel.hidden = !(currentProfile?.isFounder || requests.some(item => item.direction === 'incoming'));
      renderApplicantApplications();
      renderRequests();
      const pending = requests.filter(item => item.direction === 'incoming' && item.status === 'pending').length;
      document.querySelector('#requestLiveStatus').textContent = requests.length
        ? `${pending} pending request${pending === 1 ? '' : 's'} · updated just now.`
        : 'Your Founder Connect requests are up to date.';
    } catch (error) {
      requestPanel.hidden = !currentProfile?.isFounder;
      document.querySelector('#requestLiveStatus').textContent = 'Founder Connect requests could not refresh. Try again.';
      if (!allRequests.length) requestList.innerHTML = '<p class="fc-no-requests">Your applications could not load right now. Select Refresh to try again.</p>';
      showToast(error.message || 'Could not load requests.', true);
    } finally {
      requestPanel.setAttribute('aria-busy', 'false');
      document.querySelector('#refreshRequests').disabled = false;
      requestLoadInFlight = false;
    }
  }

  function renderRequests() {
      const pendingCount = allRequests.filter(item => item.direction === 'incoming' && item.status === 'pending').length;
      document.querySelector('#pendingRequestCount').textContent = String(pendingCount);
      const requests = allRequests.filter(request => request.direction === 'incoming' && (requestFilter === 'pending'
        ? request.status === 'pending'
        : request.status !== 'pending'));
      requestList.innerHTML = requests.length ? requests.map(request => {
        const incoming = request.direction === 'incoming';
        const person = incoming ? request.fromName : request.toName;
        const startup = incoming ? (request.requestType === 'team_join' || request.requestType === 'team_interest' ? request.toStartup : request.fromStartup) : request.toStartup;
        const username = incoming ? request.fromUsername : request.toUsername;
        const isJoin = request.requestType === 'team_join' || request.requestType === 'team_interest';
        const canApprove = request.requestType === 'team_join' && Boolean(request.teamId);
        const canReview = incoming && request.status === 'pending' && canApprove;
        const statusLabel = request.status === 'accepted' ? 'Accepted' : request.status === 'declined' ? 'Declined' : 'Needs review';
        const actions = canReview ? `<div class="fc-request-actions"><button type="button" data-respond="accepted" data-request-id="${escapeHTML(request.id)}"><span aria-hidden="true">✓</span> Accept teammate</button><button type="button" data-respond="declined" data-request-id="${escapeHTML(request.id)}">Decline</button></div>` : '';
        const sample = request.workSample?.attached ? `<p><button class="fc-sample-button" type="button" data-download-sample="${escapeHTML(request.id)}">Open work sample PDF ↗</button></p>` : '';
        const applicantProfile = request.applicationProfile || {};
        const initials = String(person || 'MDI').trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
        const appliedSkills = request.applicationSkills || request.fromSkills || [];
        const profileSkills = [...(applicantProfile.skills || []), applicantProfile.otherSkill || ''].filter(Boolean);
        const joinedDate = request.createdAt ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(Number(request.createdAt))) : 'Recently';
        const stateCopy = request.status === 'accepted' ? (isJoin ? 'Accepted · teammate added to the startup workspace' : 'Connection accepted')
          : request.status === 'declined' ? 'Declined · applicant notified' : request.requestType === 'team_interest'
            ? 'Application received · activate a team plan to add a teammate' : canReview
              ? 'Review this application and choose whether to add them to your team' : 'Waiting for the founder’s response';
        const requestLabel = request.requestType === 'team_interest' ? 'APPLICATION' : isJoin ? 'JOIN REQUEST' : 'CONNECTION REQUEST';
        const skills = appliedSkills.length ? appliedSkills.map(skill => `<span class="fc-request-skill">${escapeHTML(skill)}</span>`).join('') : '<span class="fc-request-skill is-muted">Skills not listed</span>';
        const app = request.application || {};
        const applicationLinks = [['Portfolio', app.portfolioUrl], ['LinkedIn', app.linkedinUrl], ['GitHub', app.githubUrl]].map(([label, url]) => [label, safeHttpsUrl(url)]).filter(([, url]) => url).map(([label, url]) => `<a href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`).join(' · ');
        const availability = [app.hoursPerWeek ? `${escapeHTML(app.hoursPerWeek)} hours/week` : '', app.startDate ? `Available ${escapeHTML(app.startDate)}` : ''].filter(Boolean).join(' · ');
        const applicantDetails = isJoin ? `<div class="fc-request-details"><div class="fc-request-detail"><small>ROLE APPLIED FOR</small><strong>${escapeHTML(app.role || request.applicationRole || 'Not specified')}</strong></div><div class="fc-request-detail"><small>APPLIED SKILLS</small><div class="fc-request-skills">${skills}</div></div><div class="fc-request-detail"><small>EXPERIENCE</small><strong>${escapeHTML(request.experienceYears === undefined ? 'Not provided' : `${request.experienceYears} ${Number(request.experienceYears) === 1 ? 'year' : 'years'}`)}</strong><p>${escapeHTML(request.experience || 'No experience summary provided.')}</p></div>${availability ? `<div class="fc-request-detail"><small>AVAILABILITY</small><strong>${availability}</strong></div>` : ''}${applicationLinks ? `<div class="fc-request-detail"><small>PROFILE LINKS</small><p>${applicationLinks}</p></div>` : ''}${request.message ? `<div class="fc-request-detail fc-request-detail-wide"><small>NOTE TO YOUR TEAM</small><p>${escapeHTML(request.message)}</p></div>` : ''}<details class="fc-joiner-profile fc-request-profile"><summary>View full MDI profile</summary><p><strong>Profile skills:</strong> ${escapeHTML(profileSkills.join(', ') || 'Not added')}</p><p><strong>Founder status:</strong> ${applicantProfile.isFounder === true ? 'Founder' : 'Contributor'}</p></details>${sample}</div>` : `<p class="fc-request-message">${escapeHTML(request.message || 'No introduction note was added.')}</p>`;
        const reviewHint = request.status === 'pending' && request.requestType === 'team_interest' ? '<p class="fc-request-guidance">This founder has not activated a team plan yet. You can review the application now; membership can be approved after activation.</p>' : '';
        return `<article class="fc-request-item ${canReview ? 'is-pending' : ''}"><div class="fc-request-topline"><span class="fc-request-type">${requestLabel}</span><span class="fc-request-status ${request.status === 'accepted' ? 'is-accepted' : request.status === 'declined' ? 'is-declined' : 'is-pending-status'}">${statusLabel}</span><span class="fc-request-date">${escapeHTML(joinedDate)}</span></div><div class="fc-request-person"><span class="fc-request-avatar" aria-hidden="true">${escapeHTML(initials || 'M')}</span><div><h4>${escapeHTML(person || 'MDI member')}</h4><p>@${escapeHTML(username || 'member')} <span aria-hidden="true">·</span> applied to <strong>${escapeHTML(startup || 'your startup')}</strong></p></div></div><p class="fc-request-state">${escapeHTML(stateCopy)}</p>${applicantDetails}${reviewHint}${actions}</article>`;
      }).join('') : `<p class="fc-no-requests">${requestFilter === 'pending' ? 'You’re all caught up. New join requests will appear here.' : 'No reviewed applications yet.'}</p>`;
  }

  function renderApplicantApplications() {
    const panel = document.querySelector('#myApplicationsPanel');
    const list = document.querySelector('#myApplicationsList');
    if (!panel || !list) return;
    const outgoing = allRequests.filter(item => item.direction === 'outgoing' && ['team_join', 'team_interest'].includes(item.requestType)).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    panel.hidden = !currentUser || outgoing.length === 0;
    const acceptedCount = outgoing.filter(item => item.status === 'accepted').length;
    const summary = document.querySelector('#myApplicationsSummaryCount');
    if (summary) summary.textContent = `${acceptedCount ? `${acceptedCount} accepted` : `${outgoing.length} application${outgoing.length === 1 ? '' : 's'}`} · ${outgoing.length} total`;
    list.innerHTML = outgoing.length ? outgoing.map(request => {
      const status = request.status === 'accepted' ? 'Accepted' : request.status === 'declined' ? 'Declined' : request.status === 'viewed' ? 'Viewed' : 'Pending';
      const appliedAt = request.createdAt ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(Number(request.createdAt))) : 'Recently';
      const application = request.application || {};
      return `<article class="fc-request-item"><div class="fc-request-topline"><span class="fc-request-type">YOUR APPLICATION</span><span class="fc-request-status ${request.status === 'accepted' ? 'is-accepted' : request.status === 'declined' ? 'is-declined' : 'is-pending-status'}">${status}</span><span class="fc-request-date">${escapeHTML(appliedAt)}</span></div><div class="fc-request-person"><div><h4>${escapeHTML(request.toStartup || 'Startup team')}</h4><p>Founder: ${escapeHTML(request.toName || request.toDisplayName || 'Startup founder')} · ${escapeHTML(application.role || 'Role not specified')}</p></div></div><p class="fc-request-state">${request.status === 'accepted' ? 'You were accepted. Continue building with your startup team.' : request.status === 'declined' ? 'This application was declined. You can still explore other founder-led teams.' : request.status === 'viewed' ? 'The founder has viewed your application and is reviewing it.' : 'The founder has your request and will review your profile.'}</p>${request.status === 'accepted' ? '<a class="fc-team-workspace-button" href="workspace.html?view=Network">Open team workspace ↗</a>' : ''}</article>`;
    }).join('') : '';
  }

  function showVerifyNotice() {
    if (!directoryLoaded || directoryFailed || directoryStatus.querySelector('.fc-verify-notice')) return;
    if (currentProfile?.isFounder === true && currentProfile.listedInFounderConnect && !profiles.some(profile => profile.username === currentProfile.username)) {
      directoryStatus.insertAdjacentHTML('beforeend', '<span class="fc-verify-notice">Your listing is hidden until MDI verifies you. <a href="profile.html#founderVerifyPanel">Get verified ↗</a></span>');
    }
  }

  async function loadDirectory() {
    if (window.MDI_LOCAL_DEMO) {
      profiles = [{
        displayName: 'Maya Kapoor', username: 'northstar_founder', startupName: 'Northstar Labs',
        founderStage: 'building', sector: 'SERVICE', summary: 'A lightweight planning workspace for independent learning communities.',
        customerProblem: 'Small learning communities need a clear way to plan sessions and keep members engaged.',
        currentNeed: 'Test the first onboarding flow with five community organizers.', commitment: 'Trial', location: 'Hyderabad · Remote',
        lookingFor: 'Product manager, Software developer, Marketing / growth', teamId: 'local-demo-northstar'
      }];
      directoryLoaded = true; directoryFailed = false;
      directoryStatus.innerHTML = '<span class="fc-preview-dot"></span><span>Local demo · sample founder listing</span>';
      render();
      return;
    }
    if (!firebaseDataConfigured) {
      directoryStatus.innerHTML = '<span class="fc-preview-dot"></span><span>Connect to MDI to load founder listings.</span>';
      directoryLoaded = true;
      directoryFailed = true;
      render();
      return;
    }
    try {
      profiles = await listFounderProfiles();
      directoryLoaded = true;
      directoryFailed = false;
      directoryStatus.innerHTML = `<span class="fc-preview-dot"></span><span><strong>${profiles.length} verified founder listing${profiles.length === 1 ? '' : 's'}</strong> · Only founders verified by MDI appear here.</span>`;
      render();
      showVerifyNotice();
      const requestedFounder = new URLSearchParams(location.search).get('founder');
      if (requestedFounder && profiles.some(profile => profile.username === requestedFounder)) showStartup(requestedFounder);
    } catch (error) {
      directoryLoaded = true;
      directoryFailed = true;
      directoryStatus.innerHTML = `<span class="fc-preview-dot"></span><span>${escapeHTML(error.message || 'Founder listings could not load.')}</span>`;
      render();
    }
  }

  search.addEventListener('input', render);
  stageFilter?.addEventListener('change', render);
  document.querySelectorAll('[data-stage-chip]').forEach(button => button.addEventListener('click', () => {
    if (stageFilter) stageFilter.value = button.dataset.stageChip;
    render();
  }));
  ['#roleFilter', '#commitmentFilter', '#locationFilter'].forEach(selector => document.querySelector(selector)?.addEventListener('change', render));
  const filterDetails = document.querySelector('#directoryFilters');
  const filterSummary = document.querySelector('#directoryFilterCount');
  if (filterDetails) filterDetails.open = innerWidth > 720;
  const updateFilterCount = () => { const count = ['#roleFilter','#commitmentFilter','#locationFilter'].filter(selector => { const el=document.querySelector(selector); return el && el.value && el.value !== 'all'; }).length; if (filterSummary) filterSummary.textContent = `${count} active`; };
  ['#roleFilter','#commitmentFilter','#locationFilter'].forEach(selector => document.querySelector(selector)?.addEventListener('change', updateFilterCount));
  updateFilterCount();
  filterDetails?.addEventListener('toggle', () => { if (innerWidth <= 720) document.body.classList.toggle('fc-filter-open', filterDetails.open); });
  filterDetails?.addEventListener('click', event => { if (event.target === filterDetails && filterDetails.open) { filterDetails.open = false; document.body.classList.remove('fc-filter-open'); } });
  window.addEventListener('resize', () => { if (filterDetails && innerWidth > 720) { filterDetails.open = true; document.body.classList.remove('fc-filter-open'); } else if (filterDetails && !document.body.classList.contains('fc-filter-open')) filterDetails.open = false; });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && filterDetails?.open) { filterDetails.open = false; document.body.classList.remove('fc-filter-open'); filterDetails.querySelector('summary')?.focus(); } });
  document.addEventListener('pointerdown', event => { if (filterDetails?.open && innerWidth <= 720 && !filterDetails.contains(event.target)) { filterDetails.open = false; document.body.classList.remove('fc-filter-open'); } });
  document.querySelector('#locationFilter')?.addEventListener('input', render);
  grid.addEventListener('click', event => {
    const button = event.target.closest('[data-startup]');
    if (button) showStartup(button.dataset.startup);
  });
  heroGrid?.addEventListener('click', event => {
    const button = event.target.closest('[data-hero-startup]');
    if (button) showStartup(button.dataset.heroStartup);
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog) { const form = dialog.querySelector('#joinApplicationForm'); persistApplicationDraft(form); dialog.close(); return; }
    const dismiss = event.target.closest('[data-dismiss-dialog]');
    if (dismiss) { persistApplicationDraft(dialog.querySelector('#joinApplicationForm')); dialog.close(); return; }
    const skillToggle = event.target.closest('[data-application-skill]');
    if (skillToggle) {
      skillToggle.setAttribute('aria-pressed', String(skillToggle.getAttribute('aria-pressed') !== 'true'));
      const form = dialog.querySelector('#joinApplicationForm');
      const skillError = form?.querySelector('[data-error-for="applicationSkills"]');
      if (skillError && form.querySelectorAll('[data-application-skill][aria-pressed="true"]').length) skillError.hidden = true;
      form?.querySelector('#applicationValidationSummary')?.setAttribute('hidden', '');
      refreshApplicationForm(form);
      persistApplicationDraft(form);
      return;
    }
    const discardDraft = event.target.closest('[data-discard-application-draft]');
    if (discardDraft) {
      const form = dialog.querySelector('#joinApplicationForm');
      const founder = discardDraft.dataset.discardApplicationDraft;
      try { localStorage.removeItem(applicationDraftKey(founder)); localStorage.removeItem(`mdi:founder-connect-draft:guest:${founder}`); } catch {}
      form.querySelectorAll('input[name="applicationRole"]').forEach(input => { input.checked = false; });
      const ownSkills = [...(currentProfile?.skills || []), currentProfile?.otherSkill].filter(Boolean);
      form.querySelectorAll('[data-application-skill]').forEach(button => button.setAttribute('aria-pressed', String(ownSkills.some(skill => skill.toLowerCase() === button.dataset.applicationSkill.toLowerCase()))));
      ['joinExperience', 'joinPortfolio', 'joinLinkedIn', 'joinGitHub', 'joinHours', 'joinStartDate', 'connectMessage'].forEach(id => { const input = form.querySelector(`#${id}`); if (input) input.value = ''; });
      form.querySelector('#joinExperienceYears').value = Number(currentProfile?.experienceYears) > 0 ? currentProfile.experienceYears : '';
      form.querySelector('#joinWorkSample').value = '';
      form.querySelector('#uploadFileName').textContent = 'Choose a PDF work sample';
      form.querySelector('#removeWorkSample').hidden = true;
      form.querySelector('.fc-optional-details').open = false;
      form.querySelector('.fc-draft-notice')?.remove();
      form.querySelector('#applicationValidationSummary').hidden = true;
      refreshApplicationForm(form);
      return;
    }
    const continueExplore = event.target.closest('[data-explore-more]');
    if (continueExplore) { dialog.close(); document.querySelector('#startups')?.scrollIntoView({ behavior: 'smooth' }); return; }
    const viewApplications = event.target.closest('[data-open-applications]');
    if (viewApplications) { dialog.close(); const panel = document.querySelector('#myApplicationsPanel'); if (panel) { panel.open = true; panel.scrollIntoView({ behavior: 'smooth', block: 'start' }); panel.querySelector('summary')?.focus({ preventScroll: true }); } return; }
    const suggestion = event.target.closest('[data-startup-suggestion]');
    if (suggestion) { showStartup(suggestion.dataset.startupSuggestion); return; }
    const removeFile = event.target.closest('#removeWorkSample');
    if (removeFile) { const input = dialog.querySelector('#joinWorkSample'); input.value = ''; dialog.querySelector('#uploadFileName').textContent = 'Choose or drop a PDF work sample'; removeFile.hidden = true; }
  });

  dialog.addEventListener('keydown', event => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('#joinUploadDrop')) {
      event.preventDefault(); dialog.querySelector('#joinWorkSample')?.click();
    }
  });

  dialog.addEventListener('input', event => {
    const form = event.target.closest('#joinApplicationForm');
    if (!form) return;
    if (event.target.id === 'joinExperience') {
      const error = form.querySelector('#experienceError');
      const invalid = event.target.value.trim().length > 0 && event.target.value.trim().length < 50;
      error.textContent = `Add at least 50 characters; you have ${event.target.value.trim().length}.`;
      error.hidden = !invalid;
      event.target.setAttribute('aria-invalid', String(invalid));
    }
    refreshApplicationForm(form);
    persistApplicationDraft(form);
  });
  dialog.addEventListener('change', event => {
    const form = event.target.closest('#joinApplicationForm');
    if (!form) return;
    if (event.target.matches('input[name="applicationRole"]')) {
      form.querySelector('[data-error-for="applicationRole"]').hidden = Boolean(form.querySelector('input[name="applicationRole"]:checked'));
    }
    if (event.target.matches('[data-application-skill]')) {
      const error = form.querySelector('[data-error-for="applicationSkills"]');
      error.hidden = form.querySelectorAll('[data-application-skill][aria-pressed="true"]').length > 0;
    }
    if (event.target.id === 'joinWorkSample') {
      const file = event.target.files?.[0];
      form.querySelector('#uploadFileName').textContent = file?.name || 'Choose or drop a PDF work sample';
      form.querySelector('#removeWorkSample').hidden = !file;
    }
    refreshApplicationForm(form);
    persistApplicationDraft(form);
  });

  dialog.addEventListener('dragover', event => { if (event.target.closest('#joinUploadDrop')) event.preventDefault(); });
  dialog.addEventListener('drop', event => {
    const drop = event.target.closest('#joinUploadDrop');
    if (!drop) return;
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    const input = dialog.querySelector('#joinWorkSample');
    const transfer = new DataTransfer(); transfer.items.add(file); input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  });

  dialog.addEventListener('submit', async event => {
    if (!event.target.matches('#joinApplicationForm')) return;
    event.preventDefault();
    const form = event.target;
    const founder = form.dataset.founder;
    const skills = [...form.querySelectorAll('[data-application-skill][aria-pressed="true"]')].map(button => button.dataset.applicationSkill);
    const experience = form.querySelector('#joinExperience');
    const years = form.querySelector('#joinExperienceYears');
    const role = form.querySelector('input[name="applicationRole"]:checked')?.value;
    const yearsValue = Number(years.value);
    const experienceLength = experience.value.trim().length;
    const skillError = form.querySelector('[data-error-for="applicationSkills"]');
    const roleError = form.querySelector('[data-error-for="applicationRole"]');
    const yearsError = form.querySelector('#yearsError');
    const experienceError = form.querySelector('#experienceError');
    const missing = [];
    roleError.hidden = Boolean(role);
    skillError.hidden = skills.length > 0;
    yearsError.hidden = Boolean(years.value && Number.isFinite(yearsValue) && yearsValue >= 0.5 && yearsValue <= 60);
    years.setAttribute('aria-invalid', String(!yearsError.hidden));
    experienceError.textContent = `Add at least 50 characters; you have ${experienceLength}.`;
    experienceError.hidden = experienceLength >= 50;
    experience.setAttribute('aria-invalid', String(experienceLength < 50));
    if (!role) missing.push({ target: form.querySelector('input[name="applicationRole"]'), message: 'Choose the role you want to take.' });
    if (!skills.length) missing.push({ target: form.querySelector('[data-application-skill]'), message: 'Choose at least one skill you bring.' });
    if (yearsError.hidden === false) missing.push({ target: years, message: 'Enter your experience in years. Use 0.5 for less than one year.' });
    if (experienceLength < 50) missing.push({ target: experience, message: `Add at least 50 characters; you have ${experienceLength}.` });
    const validationSummary = form.querySelector('#applicationValidationSummary');
    if (missing.length) {
      validationSummary.textContent = missing[0].message;
      validationSummary.hidden = false;
      const first = missing[0].target;
      first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      first.focus({ preventScroll: true });
      refreshApplicationForm(form);
      return;
    }
    validationSummary.hidden = true;
    if (!currentUser) {
      persistApplicationDraft(form);
      const query = new URLSearchParams({ next: 'founder-connect.html', founder });
      location.href = `login.html?${query.toString()}`;
      return;
    }
    const file = form.querySelector('#joinWorkSample')?.files?.[0];
    if (file && ((file.type && file.type !== 'application/pdf') || !file.name.toLowerCase().endsWith('.pdf') || file.size > 2 * 1024 * 1024)) { showToast('Choose a PDF work sample smaller than 2 MB.', true); return; }
    if (file && await file.slice(0, 5).text() !== '%PDF-') { showToast('That file is not a readable PDF. Choose a valid PDF work sample.', true); return; }
    const readUrl = id => {
      const value = form.querySelector(`#${id}`)?.value.trim() || '';
      if (!value) return '';
      try { const url = new URL(value); return url.protocol === 'https:' ? url.href : null; } catch { return null; }
    };
    const portfolioUrl = readUrl('joinPortfolio'), linkedinUrl = readUrl('joinLinkedIn'), githubUrl = readUrl('joinGitHub');
    if ([portfolioUrl, linkedinUrl, githubUrl].includes(null)) { showToast('Profile links must be complete HTTPS URLs.', true); return; }
    const button = form.querySelector('[type="submit"]');
    button.disabled = true; button.textContent = 'Sending…';
    try {
      const workSample = file ? { fileName: file.name, dataUri: await readFileAsDataUri(file) } : null;
      const application = {
        skills, role, experienceYears: yearsValue, workSample, portfolioUrl, linkedinUrl, githubUrl,
        hoursPerWeek: Number(form.querySelector('#joinHours').value) || null,
        startDate: form.querySelector('#joinStartDate').value || ''
      };
      const message = form.querySelector('#connectMessage').value || '';
      let result;
      if (window.MDI_LOCAL_DEMO) {
        const requests = JSON.parse(localStorage.getItem('mdi-local-demo-requests-v1') || '[]');
        const existing = requests.find(item => item.toUsername === founder && item.fromUsername === currentProfile?.username);
        const request = { id: existing?.id || `demo-application-${Date.now()}`, teamId: 'local-demo-northstar', requestType: 'team_join', direction: 'outgoing', status: 'pending', fromName: currentProfile?.displayName || 'Demo Founder', fromUsername: currentProfile?.username || 'demo_founder', toStartup: 'Northstar Labs', toUsername: founder, createdAt: Date.now(), message, experience: experience.value, experienceYears: yearsValue, applicationSkills: skills, applicationProfile: currentProfile, application };
        if (existing) Object.assign(existing, request); else requests.unshift(request);
        localStorage.setItem('mdi-local-demo-requests-v1', JSON.stringify(requests));
        result = { message: 'Your demo application was saved in this browser.' };
      } else result = await sendConnectionRequest(founder, message, experience.value, application);
      try { localStorage.removeItem(applicationDraftKey(founder)); localStorage.removeItem(`mdi:founder-connect-draft:guest:${founder}`); } catch {}
      showApplicationSuccess(form.dataset.startup, role, result.message || 'Your application was sent to the founder.');
      await loadRequests();
    } catch (error) {
      if (error.status === 403 && /complete your MDI profile/i.test(error.message || '')) {
        const query = new URLSearchParams({ next: 'founder-connect.html', founder });
        dialog.close(); location.href = `onboarding.html?${query.toString()}`; return;
      }
      button.disabled = false; button.textContent = form.dataset.liveTeam === 'true' ? 'Send request to founder' : 'Send application';
      showToast(error.message || 'The request could not be sent. Your draft is still saved.', true);
    }
  });

  function showApplicationSuccess(startupName, role, message) {
    const suggestions = profiles.filter(item => item.username !== currentProfile?.username).slice(0, 3);
    dialogContent.innerHTML = `<div class="fc-dialog-content"><header class="fc-dialog-header"><div><div class="fc-dialog-badges"><span class="fc-dialog-sector">APPLICATION SENT</span></div><h2 id="dialogTitle">The founder has your request.</h2><p class="fc-dialog-founder">We saved your application.</p></div><button class="fc-dialog-close" type="button" aria-label="Close confirmation" data-dismiss-dialog>×</button></header><div class="fc-dialog-scroll"><section class="fc-application-success"><span class="fc-success-mark" aria-hidden="true">✓</span><p>${escapeHTML(message)}</p><div class="fc-success-summary"><span>STARTUP<strong>${escapeHTML(startupName)}</strong></span><span>ROLE<strong>${escapeHTML(role)}</strong></span><span>STATUS<strong>Pending</strong></span></div><p class="fc-next-step-copy">You can track its status in My applications. The founder will review your profile and application.</p><div class="fc-success-actions"><a class="fc-dialog-cta" href="#startups" data-explore-more>Explore more startups</a><button class="fc-success-secondary" type="button" data-open-applications>Track My applications ↗</button></div>${suggestions.length ? `<div class="fc-success-suggestions"><small>MORE TEAMS TO EXPLORE</small><div>${suggestions.map(item => `<button type="button" data-startup-suggestion="${escapeHTML(item.username)}">${escapeHTML(item.startupName)} <span>↗</span></button>`).join('')}</div></div>` : ''}</section></div></div>`;
  }

  function readFileAsDataUri(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('The work sample could not be read.'));
      reader.readAsDataURL(file);
    });
  }
  requestList.addEventListener('click', async event => {
    const sampleButton = event.target.closest('[data-download-sample]');
    if (sampleButton) {
      sampleButton.disabled = true;
      try { await downloadApplicationSample(sampleButton.dataset.downloadSample); }
      catch (error) { showToast(error.message || 'The work sample could not be opened.', true); }
      finally { sampleButton.disabled = false; }
      return;
    }
    const button = event.target.closest('[data-respond]');
    if (!button) return;
    button.disabled = true;
    try {
      const idleLabel = button.innerHTML;
      button.dataset.idleLabel = idleLabel;
      button.innerHTML = button.dataset.respond === 'accepted' ? 'Adding teammate…' : 'Declining…';
      requestPanel.setAttribute('aria-busy', 'true');
      await respondToConnectionRequest(button.dataset.requestId, button.dataset.respond);
      showToast(button.dataset.respond === 'accepted' ? 'Accepted. They are now a teammate and can open the startup workspace.' : 'Application declined. The applicant has been notified.');
      await loadRequests();
    } catch (error) { showToast(error.message || 'Could not update the request.', true); button.disabled = false; button.innerHTML = button.dataset.idleLabel || button.innerHTML; requestPanel.setAttribute('aria-busy', 'false'); }
  });

  grid.addEventListener('click', async event => {
    const button = event.target.closest('[data-remove-listing]');
    if (!button || !currentUser || !currentProfile || currentProfile.isFounder !== true) return;
    if (!window.confirm('Remove this venture from Founder Connect? Your startup, team, and startup code will stay in your workspace.')) return;
    button.disabled = true;
    button.textContent = 'Removing…';
    try {
      currentProfile = await saveFounderProfile(currentUser, { ...currentProfile, listedInFounderConnect: false });
      profiles = profiles.filter(profile => profile.username !== button.dataset.removeListing);
      render();
      directoryStatus.innerHTML = '<span class="fc-preview-dot"></span><span>Your startup has been removed from public Founder Connect listings. Your startup and team are unchanged.</span>';
      showToast('Listing removed. Your startup and team are still in your workspace.');
    } catch (error) {
      showToast(error.message || 'The listing could not be removed.', true);
      button.disabled = false;
      button.textContent = 'Remove listing';
    }
  });

  async function downloadApplicationSample(requestId) {
    const { getConnectionWorkSample } = await import('./firebase-client.js?v=20261025-5');
    const sample = await getConnectionWorkSample(requestId);
    const bytes = Uint8Array.from(atob(sample.dataUri.split(',')[1]), character => character.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url; link.download = sample.fileName || 'work-sample.pdf'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  document.querySelector('#refreshRequests').addEventListener('click', loadRequests);
  document.querySelectorAll('[data-request-filter]').forEach(button => button.addEventListener('click', () => {
    requestFilter = button.dataset.requestFilter;
    document.querySelectorAll('[data-request-filter]').forEach(item => {
      const active = item === button;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    renderRequests();
  }));
  setInterval(() => { if (currentUser && !document.hidden) loadRequests(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (currentUser && !document.hidden) loadRequests(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && dialog.open) dialog.close(); });
  dialog.addEventListener('close', () => document.body.classList.remove('fc-dialog-open'));

  if (window.MDI_LOCAL_DEMO) {
    currentUser = { uid: 'local-demo-user', displayName: 'Demo Founder', email: 'demo@local.mdi' };
    currentProfile = JSON.parse(localStorage.getItem('mdi-local-demo-profile-v1') || '{}');
    render();
    loadRequests();
  } else if (firebaseConfigured) subscribeAuth(async user => {
    currentUser = user;
    if (user) {
      try { currentProfile = await getFounderProfile(user); } catch { currentProfile = null; }
      render();
      showVerifyNotice();
      await loadRequests();
    } else { currentProfile = null; requestPanel.hidden = true; }
  });
  loadDirectory();
  render();
})();
