import { subscribeAuth, getFounderProfile, saveFounderProfile, joinStartupWithCode, founderReferenceCode } from './firebase-client.js?v=20261207-2';

const form = document.querySelector('#founderProfileForm');
const status = document.querySelector('#profileStatus');
const submit = document.querySelector('#saveFounderProfile');
const founderFields = document.querySelector('#founderFields');
const contributorFields = document.querySelector('#contributorFields');
const investorFields = document.querySelector('#investorFields');
const fundingAskField = document.querySelector('#fundingAskField');
const fundingAsk = document.querySelector('#fundingAsk');
const investRange = document.querySelector('#investRange');
const investSectorsGroup = document.querySelector('#investSectorsGroup');
const MAX_INVEST_SECTORS = 3;
const founderRadios = [...form.querySelectorAll('input[name="isFounder"]')];
const fields = {
  displayName: document.querySelector('#founderName'),
  username: document.querySelector('#founderUsername'),
  startupName: document.querySelector('#startupName'),
  founderStage: document.querySelector('#founderStage'),
  sector: document.querySelector('#founderSector'),
  otherSkill: document.querySelector('#otherSkill')
};
const startupCodeField = document.querySelector('#startupCode');
const founderCodeResult = document.querySelector('#founderCodeResult');
const founderCodeValue = document.querySelector('#founderCodeValue');
const copyFounderCode = document.querySelector('#copyFounderCode');
const continueWithFounderCode = document.querySelector('#continueWithFounderCode');
let signedInUser = null;
const onboardingParams = new URLSearchParams(location.search);
const returnPage = ['index.html', 'profile.html', 'founder-connect.html', 'events.html', 'pre-register.html'].includes(onboardingParams.get('next')) ? onboardingParams.get('next') : '';
const returnEvent = returnPage === 'events.html' && /^[a-z0-9-]{1,150}$/.test(onboardingParams.get('event') || '') ? onboardingParams.get('event') : '';
const requestedFounder = onboardingParams.get('founder');
const returnFounder = returnPage === 'founder-connect.html' && requestedFounder && /^[a-z0-9][a-z0-9_-]{1,29}$/i.test(requestedFounder) ? requestedFounder : '';
const selectedPlan = ['starter', 'builder', 'builder-pro', 'startup', 'startup-pro'].includes(onboardingParams.get('plan')) ? onboardingParams.get('plan') : '';

function message(text, error = false) {
  status.textContent = text;
  status.classList.toggle('is-error', error);
}

// role: 'founder' | 'contributor' | 'investor' | null
function setRole(role) {
  const isFounder = role === 'founder';
  founderFields.hidden = !isFounder;
  contributorFields.hidden = role !== 'contributor';
  investorFields.hidden = role !== 'investor';
  fields.startupName.required = isFounder;
  fields.founderStage.required = isFounder;
  fields.sector.required = isFounder;
  founderFields.inert = !isFounder;
  contributorFields.inert = role !== 'contributor';
  investorFields.inert = role !== 'investor';
  form.querySelectorAll('input[name="skills"]').forEach(input => { input.disabled = role !== 'contributor'; });
  fields.otherSkill.disabled = role !== 'contributor';
  syncFundraising();
  if (status.textContent) message('');
}

function selectedRole() {
  const value = form.querySelector('input[name="isFounder"]:checked')?.value;
  return value === 'yes' ? 'founder' : value === 'no' ? 'contributor' : value === 'investor' ? 'investor' : null;
}

function selectedFounderType() {
  return selectedRole() === 'founder';
}

function syncFundraising() {
  const raising = selectedRole() === 'founder' && form.querySelector('input[name="seekingInvestment"]:checked')?.value === 'yes';
  fundingAskField.hidden = !raising;
  fundingAsk.required = raising;
}

function syncSectorLimit() {
  const boxes = [...form.querySelectorAll('input[name="investSectors"]')];
  const full = boxes.filter(box => box.checked).length >= MAX_INVEST_SECTORS;
  boxes.forEach(box => { box.disabled = full && !box.checked; });
  investSectorsGroup.classList.toggle('is-full', full);
}

form.querySelectorAll('input[name="seekingInvestment"]').forEach(radio => radio.addEventListener('change', syncFundraising));
form.querySelectorAll('input[name="investSectors"]').forEach(box => box.addEventListener('change', syncSectorLimit));
founderRadios.forEach(radio => radio.addEventListener('change', () => setRole(selectedRole())));
setRole(null);

subscribeAuth(async user => {
  if (!user) { location.replace('login.html?next=onboarding.html'); return; }
  signedInUser = user;
  fields.displayName.value = user.displayName || '';
  fields.username.value = (user.displayName || user.email?.split('@')[0] || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);
  try {
    const profile = await getFounderProfile(user);
    fields.displayName.value = profile.displayName || fields.displayName.value;
    fields.username.value = profile.username || fields.username.value;
    const savedRole = profile.isFounder !== false ? 'founder' : profile.accountType === 'investor' ? 'investor' : 'contributor';
    founderRadios.find(radio => radio.value === ({ founder: 'yes', contributor: 'no', investor: 'investor' })[savedRole]).checked = true;
    const seeking = form.querySelector(`input[name="seekingInvestment"][value="${profile.seekingInvestment === true ? 'yes' : 'no'}"]`);
    if (seeking) seeking.checked = true;
    fundingAsk.value = profile.fundingAsk || '';
    const investorType = form.querySelector(`input[name="investorType"][value="${profile.investorType === 'vc' ? 'vc' : 'angel'}"]`);
    if (investorType && profile.investorType) investorType.checked = true;
    investRange.value = profile.investRange || '';
    const sectors = new Set(profile.investSectors || []);
    form.querySelectorAll('input[name="investSectors"]').forEach(input => { input.checked = sectors.has(input.value); });
    setRole(savedRole);
    syncSectorLimit();
    fields.startupName.value = profile.startupName || '';
    fields.founderStage.value = profile.founderStage || 'idea';
    fields.sector.value = profile.sector || '';
    fields.otherSkill.value = profile.otherSkill || '';
    startupCodeField.value = '';
    const selected = new Set(profile.skills || []);
    form.querySelectorAll('input[name="skills"]').forEach(input => { input.checked = selected.has(input.value); });
  } catch (error) {
    if (error.status !== 404) console.warn('Could not load the saved MDI profile; the form remains available.', error);
  }
});

fields.username.addEventListener('input', () => {
  fields.username.value = fields.username.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);
  if (status.textContent) message('');
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!signedInUser) { message('Sign in to finish setting up your MDI profile.', true); return; }
  if (!form.reportValidity()) return;
  const role = selectedRole();
  const isFounder = role === 'founder';
  const isInvestor = role === 'investor';
  const skills = isInvestor ? [] : [...form.querySelectorAll('input[name="skills"]:checked')].map(input => input.value);
  const investorType = form.querySelector('input[name="investorType"]:checked')?.value || '';
  const investSectors = [...form.querySelectorAll('input[name="investSectors"]:checked')].map(input => input.value);
  const seekingInvestment = isFounder && form.querySelector('input[name="seekingInvestment"]:checked')?.value === 'yes';
  if (isInvestor && !investorType) { message('Choose angel investor or VC.', true); return; }
  if (isInvestor && !investRange.value) { message('Choose how much you usually invest in one startup.', true); investRange.focus(); return; }
  if (isInvestor && !investSectors.length) { message('Pick at least one industry you want to invest in.', true); return; }
  if (role === 'contributor' && !skills.length && !fields.otherSkill.value.trim()) {
    message('Choose at least one skill or add another role.', true);
    form.querySelector('#contributorFields legend')?.focus?.();
    return;
  }
  const profile = {
    displayName: fields.displayName.value.trim(),
    username: fields.username.value.trim(),
    isFounder,
    skills,
    otherSkill: fields.otherSkill.value.trim(),
    startupName: isFounder ? fields.startupName.value.trim() : '',
    founderStage: isFounder ? fields.founderStage.value : '',
    sector: isFounder ? fields.sector.value : '',
    founderCode: isFounder ? founderReferenceCode(signedInUser.uid) : '',
    accountType: role,
    seekingInvestment,
    fundingAsk: seekingInvestment ? fundingAsk.value : '',
    investorType: isInvestor ? investorType : '',
    investRange: isInvestor ? investRange.value : '',
    investSectors: isInvestor ? investSectors : []
  };
  submit.disabled = true;
  submit.querySelector('.button-label').textContent = 'Saving…';
  message('');
  let joiningByCode = false;
  try {
    const saved = await saveFounderProfile(signedInUser, profile);
    const startupCode = startupCodeField.value.trim();
    if (!saved.isFounder && startupCode) {
      joiningByCode = true;
      submit.querySelector('.button-label').textContent = 'Joining startup…';
      const joined = await joinStartupWithCode(startupCode);
      location.replace(`workspace.html?team=${encodeURIComponent(joined.teamId)}`);
      return;
    }
    if (saved.isFounder) {
      founderCodeValue.value = saved.founderCode;
      founderCodeValue.textContent = saved.founderCode;
      continueWithFounderCode.href = returnPage === 'index.html' && selectedPlan
        ? `index.html?plan=${encodeURIComponent(selectedPlan)}#pricing`
        : returnFounder ? `founder-connect.html?founder=${encodeURIComponent(returnFounder)}` : 'profile.html';
      founderCodeResult.hidden = false;
      submit.querySelector('.button-label').textContent = 'Profile saved';
      submit.disabled = true;
      message('Your founder profile is saved. Keep this code to share your startup profile.');
      founderCodeResult.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    } else if (returnPage === 'index.html' && selectedPlan) {
      location.replace(`index.html?plan=${encodeURIComponent(selectedPlan)}#pricing`);
    } else {
      location.replace(returnFounder ? `founder-connect.html?founder=${encodeURIComponent(returnFounder)}` : returnEvent ? `events.html?event=${encodeURIComponent(returnEvent)}` : returnPage === 'index.html' ? 'founder-connect.html#startups' : (returnPage || 'founder-connect.html'));
    }
  } catch (error) {
    const permissionDenied = error?.code === 'PERMISSION_DENIED' || /permission[_ ]denied/i.test(error?.message || '');
    message(joiningByCode
      ? error.message || 'We could not join that startup. Check the code and try again.'
      : error.status === 409
      ? error.message || 'That username is taken. Try another one.'
      : permissionDenied
        ? 'We could not save your profile right now. Check that you are still signed in, then try again. If it keeps happening, try another username.'
        : error.message || 'We could not save your profile. Try again.', true);
    submit.disabled = false;
    submit.querySelector('.button-label').textContent = 'Save profile & continue';
  }
});

copyFounderCode?.addEventListener('click', async () => {
  const code = founderCodeValue?.value || founderCodeValue?.textContent || '';
  try {
    await navigator.clipboard.writeText(code);
    copyFounderCode.textContent = 'Copied';
  } catch {
    const fallback = document.createElement('textarea');
    fallback.value = code;
    fallback.setAttribute('readonly', '');
    fallback.style.position = 'fixed';
    fallback.style.opacity = '0';
    document.body.append(fallback);
    fallback.select();
    document.execCommand?.('copy');
    fallback.remove();
    copyFounderCode.textContent = 'Copied';
  }
});
