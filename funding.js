import { firebaseConfigured, realtimeDatabaseConfigured, subscribeAuth, loadOrCreateWorkspace, saveWorkspace, watchWorkspace, getMyTeams } from './firebase-client.js?v=20261025-2';

const STORAGE_KEY = 'mdi-funding-hub-v1';
const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const defaults = {
  mode: 'crowdfunding',
  crowdfunding: { step: 0 },
  vc: { step: 0 },
};

let state = defaults;
let currentUser = null;
let workspaceRef = null;
let workspaceData = null;
let workspaceUnsubscribe = () => {};
let saveQueue = Promise.resolve();
const saveTimers = new Map();
let dirtyModes = new Map();
try {
  state = { ...defaults, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') };
  state.crowdfunding = { ...defaults.crowdfunding, ...(state.crowdfunding || {}) };
  state.vc = { ...defaults.vc, ...(state.vc || {}) };
} catch (error) {
  state = defaults;
}

const heroCopy = {
  crowdfunding: {
    lead: 'Prepare your startup story, funding goal, and materials. Save a private draft for your team to review.',
    workspace: 'Prepare a private crowdfunding draft.',
    detailTitle: 'Open your story to early believers.',
    detailText: 'Describe your startup and funding goal in a private draft. Campaign publishing and supporter activity are not connected yet.',
    status: 'Crowdfunding selected',
  },
  vc: {
    lead: 'Organize your company, traction, and round details in a private draft. Investor introductions are not connected yet.',
    workspace: 'Prepare a private VC funding draft.',
    detailTitle: 'Get your funding story ready.',
    detailText: 'Prepare a clear private draft for your team. It is not sent to investors.',
    status: 'VC Funding selected',
  },
};

const saveState = () => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (error) { /* Draft persistence is progressive enhancement. */ }
};

const showSaveState = (message, error = false) => {
  const status = $('#draftStatus');
  if (status) status.textContent = message;
  const badge = $('.draft-status');
  badge?.classList.toggle('is-error', error);
};

function attachApplicationToWorkspace(mode) {
  if (!workspaceData || !currentUser) return;
  const form = $(`[data-funding-form="${mode}"]`);
  const values = formValues(form);
  const displayName = String(values.startupName || values.companyName || '').trim();
  workspaceData.fundingApplications ||= {};
  workspaceData.fundingApplications[mode] = {
    step: state[mode].step,
    values,
    status: 'draft',
    updatedAt: Date.now()
  };

  if (displayName) {
    workspaceData.funding ||= [];
    const recordId = `mdi-funding-${mode}`;
    const existing = workspaceData.funding.find(record => record.id === recordId);
    const currency = values.vcCurrency || values.currency || 'INR';
    const amount = mode === 'vc' ? values.raiseAmount : values.targetAmount;
    const amountLabel = amount ? `${currency} ${Number(amount).toLocaleString('en-IN')}` : '';
    const record = {
      id: recordId,
      name: `${displayName} · ${mode === 'vc' ? 'VC application' : 'Crowdfunding application'}`,
      amount: amountLabel,
      stage: 'Preparing',
      nextStep: 'Continue the private funding draft',
      link: `funding.html#${mode}`,
      updated: new Date().toISOString().slice(0, 10)
    };
    if (existing) Object.assign(existing, record);
    else workspaceData.funding.unshift(record);
  }
}

function saveModeToWorkspace(mode, expectedUid = currentUser?.uid) {
  if (!currentUser || !workspaceRef || !workspaceData) return Promise.reject(new Error('Your MDI workspace is still connecting. Try again in a moment.'));
  if (currentUser.uid !== expectedUid) return Promise.reject(new Error('Account changed before this draft could sync.'));
  attachApplicationToWorkspace(mode);
  const snapshot = structuredClone(workspaceData);
  saveQueue = saveQueue.catch(() => {}).then(() => saveWorkspace(workspaceRef, snapshot));
  return saveQueue;
}

function queueWorkspaceSave(mode, immediate = false) {
  if (!currentUser) {
    showSaveState('Draft is saved in this browser. Sign in to sync it to MDI.');
    return;
  }
  const ownerUid = currentUser.uid;
  window.clearTimeout(saveTimers.get(mode));
  saveTimers.delete(mode);
  const save = () => saveModeToWorkspace(mode, ownerUid).then(() => {
    if (dirtyModes.get(mode) === ownerUid) dirtyModes.delete(mode);
    if (currentUser?.uid === ownerUid) showSaveState('Draft saved to your private MDI workspace.');
  }).catch(error => {
    console.error('Funding draft could not sync to the MDI workspace.', error);
    if (currentUser?.uid === ownerUid) showSaveState('Cloud save failed. Your draft remains in this browser; check Firebase and retry.', true);
    throw error;
  });
  if (immediate) return save();
  showSaveState('Saving to your MDI workspace…');
  saveTimers.set(mode, window.setTimeout(() => { saveTimers.delete(mode); save().catch(() => {}); }, 700));
}

const formValues = (form) => {
  const values = {};
  $$('input, select, textarea', form).forEach((field) => {
    if (!field.name) return;
    if (field.type === 'checkbox') values[field.name] = field.checked;
    else values[field.name] = field.value;
  });
  return values;
};

const restoreForm = (form, values = {}) => {
  $$('input, select, textarea', form).forEach((field) => {
    if (!field.name || values[field.name] === undefined) return;
    if (field.type === 'checkbox') field.checked = Boolean(values[field.name]);
    else field.value = values[field.name];
  });
};

const persistMode = (mode, immediate = false) => {
  const form = $(`[data-funding-form="${mode}"]`);
  if (!form) return;
  state[mode].values = formValues(form);
  dirtyModes.set(mode, currentUser?.uid || 'guest');
  saveState();
  return queueWorkspaceSave(mode, immediate);
};

const modePanel = (mode) => $(`[data-mode-panel="${mode}"]`);

const applyMode = (mode, updateHash = true) => {
  state.mode = mode;
  document.body.dataset.fundingMode = mode;
  $$('[data-mode]').filter((element) => element.classList.contains('funding-mode-button')).forEach((button) => {
    const selected = button.dataset.mode === mode;
    button.classList.toggle('is-active', selected);
    button.setAttribute('aria-selected', String(selected));
  });
  ['crowdfunding', 'vc'].forEach((panelMode) => {
    const panel = modePanel(panelMode);
    if (panel) panel.hidden = panelMode !== mode;
  });
  const copy = heroCopy[mode];
  $('#fundingHeroLead').textContent = copy.lead;
  $('#workspaceTitle').textContent = copy.workspace;
  $('#modeStatus').textContent = copy.status;
  $('#choiceDetail').innerHTML = `<strong>${copy.detailTitle}</strong><span>${copy.detailText}</span>`;
  if (updateHash) history.replaceState(null, '', `#${mode}`);
  saveState();
  window.setTimeout(() => document.querySelector(`[data-mode-panel="${mode}"]`)?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'start' }), 10);
};

const updateStep = (mode, nextStep) => {
  const form = $(`[data-funding-form="${mode}"]`);
  if (!form) return;
  const total = mode === 'crowdfunding' ? 5 : 4;
  const step = Math.max(0, Math.min(nextStep, total - 1));
  state[mode].step = step;
  $$(`[data-mode="${mode}"][data-step-target]`).forEach((button) => {
    const active = Number(button.dataset.stepTarget) === step;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', String(active));
  });
  $$('[data-step-panel]', form).forEach((panel) => {
    const active = Number(panel.dataset.stepPanel) === step;
    panel.hidden = !active;
    panel.classList.toggle('is-active', active);
  });
  const percent = Math.round(((step + 1) / total) * 100);
  const label = mode === 'crowdfunding' ? '#crowdProgressLabel' : '#vcProgressLabel';
  const bar = mode === 'crowdfunding' ? '#crowdProgressBar' : '#vcProgressBar';
  $(label).textContent = `STEP ${step + 1} OF ${total} · ${percent}%`;
  $(bar).style.width = `${percent}%`;
  const nextLabel = mode === 'crowdfunding' ? '#crowdNextLabel' : '#vcNextLabel';
  const finalLabel = 'Save private draft';
  $(nextLabel).textContent = step === total - 1 ? finalLabel : 'Next step';
  saveState();
};

const initials = (name, fallback = 'SN') => {
  const letters = String(name || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase());
  return letters.join('') || fallback;
};

const money = (value, currency = 'USD') => {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return '—';
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount); } catch (error) { return `${currency} ${amount.toLocaleString()}`; }
};

const updateCrowdfundingPreview = () => {
  const form = $('#crowdfundingForm');
  if (!form) return;
  const data = Object.fromEntries(new FormData(form).entries());
  const name = data.startupName || 'Your startup';
  const category = data.category || 'Not selected';
  const stage = data.stage || 'Stage not selected';
  const currency = data.currency || 'USD';
  $('#crowdPreviewLogo').textContent = initials(name);
  $('#crowdPreviewName').textContent = name;
  $('#crowdPreviewTagline').textContent = data.tagline || 'Your one-line startup summary will appear here.';
  $('#crowdPreviewCategory').textContent = `CATEGORY / ${category.toUpperCase()}`;
  $('#crowdPreviewStage').textContent = stage;
  $('#crowdPreviewAmount').textContent = data.targetAmount ? money(data.targetAmount, currency) : 'Not set';
  const story = data.story?.trim();
  $('#crowdPreviewName').closest('.campaign-preview-card')?.classList.toggle('has-story', Boolean(story));
};

const updateVcPreview = () => {
  const form = $('#vcForm');
  if (!form) return;
  const data = Object.fromEntries(new FormData(form).entries());
  const name = data.companyName || 'Your company';
  $('#vcPreviewMark').textContent = initials(name);
  $('#vcPreviewName').textContent = name;
  $('#vcPreviewIndustry').textContent = (data.industry || 'INDUSTRY NOT SELECTED').toUpperCase();
  $('#vcPreviewRound').textContent = `${data.round || 'Round not selected'} · Raising ${data.raiseAmount ? money(data.raiseAmount, data.vcCurrency || 'INR') : 'amount not set'}`;
  const complete = ['companyName', 'industry', 'raiseAmount', 'round', 'milestones', 'whyNow', 'vision', 'whyRaise'].filter(key => String(data[key] || '').trim()).length;
  const readiness = Math.round(complete / 8 * 100);
  $('#vcReadinessValue').textContent = `${readiness}%`;
  $('#vcReadinessBar').style.width = `${readiness}%`;
  $('#vcReadinessHint').textContent = `${complete} of 8 key details added · private draft only`;
  $('#vcPreviewCustomers').textContent = data.customers || '—';
  $('#vcPreviewGrowth').textContent = data.growth || '—';
  $('#vcPreviewRunway').textContent = data.runway || '—';
};

const updateAllocation = () => {
  const inputs = $$('.allocation-input');
  const total = inputs.reduce((sum, input) => sum + (Number(input.value) || 0), 0);
  const totalElement = $('#allocationTotal');
  totalElement.textContent = `${total}%`;
  totalElement.classList.toggle('is-invalid', total !== 100);
  inputs.forEach((input) => {
    const row = input.closest('.allocation-row');
    row?.querySelector('i')?.style.setProperty('--allocation', `${Math.max(0, Math.min(100, Number(input.value) || 0))}%`);
  });
  return total;
};

const validateStep = (mode) => {
  const form = $(`[data-funding-form="${mode}"]`);
  const step = state[mode].step;
  const panel = $(`[data-step-panel="${step}"]`, form);
  if (!panel) return true;
  const required = $$('[required]', panel);
  const invalid = required.find((field) => field.type === 'checkbox' ? !field.checked : !field.value.trim());
  if (invalid) {
    invalid.focus();
    const label = invalid.closest('label')?.querySelector('span')?.textContent.replace('*', '').trim() || invalid.closest('label')?.textContent.trim() || 'this field';
    const status = $(`#${mode === 'crowdfunding' ? 'crowd' : 'vc'}FormStatus`);
    status.textContent = `Please complete ${label.toLowerCase()} before continuing.`;
    status.classList.add('is-error');
    return false;
  }
  if (mode === 'crowdfunding' && step === 3 && updateAllocation() !== 100) {
    const status = $('#crowdFormStatus');
    status.textContent = 'Your funding allocation must equal 100%.';
    status.classList.add('is-error');
    return false;
  }
  const status = $(`#${mode === 'crowdfunding' ? 'crowd' : 'vc'}FormStatus`);
  status.textContent = '';
  status.classList.remove('is-error');
  return true;
};

const setupMenu = () => {
  const button = $('.funding-menu-button');
  const menu = $('#fundingMenu');
  if (!button || !menu) return;
  const setOpen = (open) => {
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', open ? 'Close funding menu' : 'Open funding menu');
  };
  button.addEventListener('click', () => setOpen(menu.hidden));
  menu.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => setOpen(false)));
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') setOpen(false); });
};

const ensureCrowdTeamCards = (values = {}, form = $('#crowdfundingForm')) => {
  const container = $('#crowdTeamList');
  if (!container || !form) return;
  const savedCounts = Object.keys(values).map(name => name.match(/^teamMember(\d+)(?:Name|Role|Bio)$/)?.[1]).filter(Boolean).map(Number);
  for (const count of [...new Set(savedCounts)].sort((a, b) => a - b)) {
    if ($(`[name="teamMember${count}Name"]`, form)) continue;
    const card = document.createElement('div');
    card.className = 'team-card';
    card.innerHTML = `<div class="team-avatar" aria-hidden="true">${count.toString().padStart(2, '0')}</div><div class="team-card-fields"><label class="funding-field"><span>Full name</span><input name="teamMember${count}Name" placeholder="Team member name" /></label><label class="funding-field"><span>Role</span><input name="teamMember${count}Role" placeholder="Role on the team" /></label><label class="funding-field funding-field-wide"><span>Short biography</span><textarea name="teamMember${count}Bio" rows="3" placeholder="Relevant experience or context"></textarea></label></div>`;
    container.appendChild(card);
  }
};

const setupTeamButton = () => {
  const addTeamCard = (count) => {
    const card = document.createElement('div');
    card.className = 'team-card';
    card.innerHTML = `<div class="team-avatar" aria-hidden="true">${count.toString().padStart(2, '0')}</div><div class="team-card-fields"><label class="funding-field"><span>Full name</span><input name="teamMember${count}Name" placeholder="Team member name" /></label><label class="funding-field"><span>Role</span><input name="teamMember${count}Role" placeholder="Role on the team" /></label><label class="funding-field funding-field-wide"><span>Short biography</span><textarea name="teamMember${count}Bio" rows="3" placeholder="Relevant experience or context"></textarea></label></div>`;
    $('#crowdTeamList').appendChild(card);
    return card;
  };
  ensureCrowdTeamCards(state.crowdfunding.values || {});
  $('#addCrowdTeam')?.addEventListener('click', () => {
    const count = Math.max(0, ...$$('#crowdTeamList .team-card input, #crowdTeamList .team-card textarea').map(field => Number(field.name.match(/^teamMember(\d+)/)?.[1] || 0))) + 1;
    addTeamCard(count);
    persistMode('crowdfunding');
    $('#crowdFormStatus').textContent = 'A new team member card was added.';
  });
};

const setupActions = () => {
  $$('[data-mode]').filter((element) => element.classList.contains('funding-mode-button')).forEach((button) => button.addEventListener('click', () => applyMode(button.dataset.mode)));
  $$('[data-step-target]').forEach((button) => button.addEventListener('click', () => {
    const mode = button.dataset.mode;
    updateStep(mode, Number(button.dataset.stepTarget));
    persistMode(mode);
  }));
  $$('[data-action="next"]').forEach((button) => button.addEventListener('click', async () => {
    const mode = button.dataset.mode;
    if (!validateStep(mode)) return;
    if (state[mode].step < (mode === 'crowdfunding' ? 4 : 3)) {
      updateStep(mode, state[mode].step + 1);
      persistMode(mode);
    }
    else {
      button.disabled = true;
      const status = $(`#${mode === 'crowdfunding' ? 'crowd' : 'vc'}FormStatus`);
      try {
        await persistMode(mode, true);
        status.textContent = currentUser
          ? 'Your draft is saved in your private MDI workspace. It has not been shared with investors or supporters.'
          : 'Your draft is saved in this browser only. Sign in to sync it to your private MDI workspace.';
        status.classList.remove('is-error');
      } catch (error) {
        status.textContent = error.message || 'Could not save your funding draft.';
        status.classList.add('is-error');
      } finally { button.disabled = false; }
    }
  }));
  $$('[data-action="back"]').forEach((button) => button.addEventListener('click', () => {
    updateStep(button.dataset.mode, state[button.dataset.mode].step - 1);
    persistMode(button.dataset.mode);
  }));
  $$('[data-action="save"]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try { await persistMode(button.dataset.mode, true); }
    catch (error) { showSaveState(error.message || 'Could not save your funding draft.', true); }
    finally { button.disabled = false; }
  }));
  $$('[data-scroll-to]').forEach((button) => button.addEventListener('click', () => document.getElementById(button.dataset.scrollTo)?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'center' })));
};

const setupForms = () => {
  ['crowdfunding', 'vc'].forEach((mode) => {
    const form = $(`[data-funding-form="${mode}"]`);
    if (mode === 'crowdfunding') ensureCrowdTeamCards(state.crowdfunding.values || {}, form);
    restoreForm(form, state[mode].values);
    form.addEventListener('input', () => {
      if (mode === 'crowdfunding') { updateCrowdfundingPreview(); updateAllocation(); }
      else updateVcPreview();
      persistMode(mode);
    });
    form.addEventListener('change', () => {
      if (mode === 'crowdfunding') { updateCrowdfundingPreview(); updateAllocation(); }
      else updateVcPreview();
      persistMode(mode);
    });
    form.addEventListener('submit', (event) => event.preventDefault());
    updateStep(mode, state[mode].step || 0);
  });
};

const initializeFundingWorkspace = () => {
  subscribeAuth(async (user) => {
    workspaceUnsubscribe();
    workspaceUnsubscribe = () => {};
    currentUser = user;
    workspaceRef = null;
    workspaceData = null;
    if (!user) {
      showSaveState('Draft is saved in this browser. Sign in to sync it to MDI.');
      return;
    }
    if (!firebaseConfigured || !realtimeDatabaseConfigured) {
      showSaveState('Firebase is not connected. Your draft is saved in this browser.', true);
      return;
    }
    showSaveState('Connecting to your private MDI workspace…');
    try {
      const teams = await getMyTeams();
      const requestedTeamId = new URLSearchParams(location.search).get('team');
      const team = requestedTeamId
        ? teams.find(item => item.id === requestedTeamId)
        : teams.find(item => item.status === 'active') || null;
      if (requestedTeamId && !team) throw new Error('You do not have access to that startup’s funding workspace.');
      if (team && team.status !== 'active') throw new Error('The startup workspace is waiting for an active plan.');
      const loaded = await loadOrCreateWorkspace(user, team);
      if (currentUser?.uid !== user.uid) return;
      workspaceRef = loaded.ref;
      workspaceData = loaded.data;
      const localOnlyModes = [];
      ['crowdfunding', 'vc'].forEach((mode) => {
        if (dirtyModes.get(mode) === user.uid || dirtyModes.get(mode) === 'guest') {
          localOnlyModes.push(mode);
          return;
        }
        const saved = workspaceData.fundingApplications?.[mode];
        if (!saved) {
          const hasLocalDraft = Object.values(state[mode].values || {}).some(value => value !== '' && value !== false);
          if (hasLocalDraft && dirtyModes.get(mode) === 'guest') localOnlyModes.push(mode);
          return;
        }
        state[mode] = { ...state[mode], step: saved.step, values: saved.values };
        if (mode === 'crowdfunding') ensureCrowdTeamCards(saved.values, $(`[data-funding-form="${mode}"]`));
        restoreForm($(`[data-funding-form="${mode}"]`), saved.values);
        updateStep(mode, saved.step);
      });
      updateCrowdfundingPreview();
      updateVcPreview();
      updateAllocation();
      for (const mode of localOnlyModes) {
        dirtyModes.set(mode, user.uid);
        await saveModeToWorkspace(mode, user.uid);
        dirtyModes.delete(mode);
      }
      showSaveState('Connected · drafts save to your private MDI workspace.');
      workspaceUnsubscribe = watchWorkspace(workspaceRef, (remoteData) => {
        workspaceData = remoteData;
        ['crowdfunding', 'vc'].forEach((mode) => {
          if (dirtyModes.get(mode) === user.uid) return;
          const saved = remoteData.fundingApplications?.[mode];
          if (!saved) return;
          state[mode] = { ...state[mode], step: saved.step, values: saved.values };
          if (mode === 'crowdfunding') ensureCrowdTeamCards(saved.values, $(`[data-funding-form="${mode}"]`));
          restoreForm($(`[data-funding-form="${mode}"]`), saved.values);
          updateStep(mode, saved.step);
        });
        updateCrowdfundingPreview();
        updateVcPreview();
        updateAllocation();
        showSaveState('Your private funding drafts are up to date.');
      }, (error) => {
        console.error('Funding workspace sync failed.', error);
        showSaveState('Workspace sync paused. Your browser draft is still available.', true);
      });
    } catch (error) {
      console.error('Could not connect funding drafts to the MDI workspace.', error);
      showSaveState(`Could not load your private workspace: ${error?.message || 'check your sign-in and database connection, then try again.'}`, true);
    }
  });
};

setupMenu();
setupTeamButton();
setupActions();
setupForms();
initializeFundingWorkspace();
updateCrowdfundingPreview();
updateVcPreview();
updateAllocation();
const initialMode = window.location.hash === '#vc' || state.mode === 'vc' ? 'vc' : 'crowdfunding';
applyMode(initialMode, false);
window.addEventListener('hashchange', () => applyMode(window.location.hash === '#vc' ? 'vc' : 'crowdfunding', false));
