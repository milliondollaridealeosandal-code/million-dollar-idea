// "List me on Founder Connect" card for people who want to join a startup (not founders).
// Saving goes through the MDI backend, which validates every field; this card never decides access.
import { getMyTalentListing, saveTalentListing } from './firebase-client.js?v=20261122-1';

const AREAS = ['Engineering', 'Design', 'Product', 'Marketing', 'Sales', 'Operations', 'Finance', 'Content', 'Data & AI', 'Other'];
const EXPERIENCE = [['student', 'Student'], ['early', '0–2 years'], ['mid', '3–6 years'], ['senior', '7+ years']];
const AVAILABILITY = [['full-time', 'Full-time'], ['part-time', 'Part-time'], ['weekends', 'Evenings & weekends'], ['freelance', 'Project / freelance']];
const LOOKING = [['cofounder', 'Co-founder role'], ['early-team', 'Early team member'], ['freelance', 'Freelance work'], ['internship', 'Internship']];
const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const label = (pairs, key) => (pairs.find(([value]) => value === key) || [key, key])[1];

function summary(listing) {
  return `<div class="talent-summary">
    <div class="talent-summary-top"><div><strong>${esc(listing.headline)}</strong><small>${esc(listing.areas.join(' · '))}</small></div><span class="talent-live"><i></i>LISTED</span></div>
    <div class="talent-chips">${listing.skills.map(skill => `<span>${esc(skill)}</span>`).join('')}</div>
    <dl class="talent-facts"><div><dt>Experience</dt><dd>${esc(label(EXPERIENCE, listing.experience))}</dd></div><div><dt>Availability</dt><dd>${esc(label(AVAILABILITY, listing.availability))}</dd></div><div><dt>Looking for</dt><dd>${esc(listing.lookingFor.map(v => label(LOOKING, v)).join(', '))}</dd></div><div><dt>Location</dt><dd>${esc(listing.location || 'Not set')}${listing.remote ? ' · Remote OK' : ''}</dd></div></dl>
    <div class="talent-summary-actions">${listing.moderation ? '' : '<a class="button" href="founder-connect.html#talent">See it on Founder Connect ↗</a>'}<button class="button" type="button" data-talent-edit>Edit listing</button><button class="button talent-hide" type="button" data-talent-hide>Hide listing</button></div>
  </div>`;
}

function form(profile, listing) {
  const v = listing || {};
  const skills = (v.skills || []).join(', ');
  const checks = (name, pairs, chosen = [], type = 'checkbox') => pairs.map(([value, text]) => `<label class="talent-check"><input type="${type}" name="${name}" value="${esc(value)}" ${chosen.includes(value) ? 'checked' : ''}><span>${esc(text)}</span></label>`).join('');
  return `<form class="profile-form talent-form" id="talentForm" novalidate>
    <div class="form-grid">
      <label class="form-wide" for="talentHeadline">Your headline<input id="talentHeadline" name="headline" maxlength="80" required placeholder="e.g. Full-stack developer, Growth marketer, UI designer" value="${esc(v.headline || '')}" /></label>
      <fieldset class="form-wide talent-group"><legend>Areas you work in <span class="optional">(up to 3)</span></legend><div class="talent-options">${checks('areas', AREAS.map(a => [a, a]), v.areas || [])}</div></fieldset>
      <label class="form-wide" for="talentSkills">Skills<input id="talentSkills" name="skills" maxlength="260" required placeholder="React, Figma, SEO, Python… (separate with commas)" value="${esc(skills)}" /><small>Up to 8 skills.</small></label>
      <fieldset class="talent-group"><legend>Experience</legend><div class="talent-options">${checks('experience', EXPERIENCE, [v.experience].filter(Boolean), 'radio')}</div></fieldset>
      <fieldset class="talent-group"><legend>Time you can give</legend><div class="talent-options">${checks('availability', AVAILABILITY, [v.availability].filter(Boolean), 'radio')}</div></fieldset>
      <fieldset class="form-wide talent-group"><legend>Looking for</legend><div class="talent-options">${checks('lookingFor', LOOKING, v.lookingFor || [])}</div></fieldset>
      <label for="talentLocation">City <span class="optional">(optional)</span><input id="talentLocation" name="location" maxlength="60" placeholder="Hyderabad" value="${esc(v.location || '')}" /></label>
      <label class="talent-check talent-remote"><input type="checkbox" name="remote" ${v.remote ? 'checked' : ''}><span>Happy to work remotely</span></label>
      <label class="form-wide" for="talentAbout">About you<textarea id="talentAbout" name="about" maxlength="400" rows="3" required placeholder="What you've built or worked on, and what kind of startup you'd love to join.">${esc(v.about || '')}</textarea><small><span id="talentAboutCount">0</span> / 400</small></label>
      <label for="talentPortfolio">Portfolio <span class="optional">(optional)</span><input id="talentPortfolio" name="portfolioUrl" type="url" inputmode="url" placeholder="https://" value="${esc(v.portfolioUrl || '')}" /></label>
      <label for="talentLinkedin">LinkedIn <span class="optional">(optional)</span><input id="talentLinkedin" name="linkedinUrl" type="url" inputmode="url" placeholder="https://www.linkedin.com/in/…" value="${esc(v.linkedinUrl || '')}" /></label>
      <label for="talentGithub">GitHub <span class="optional">(optional)</span><input id="talentGithub" name="githubUrl" type="url" inputmode="url" placeholder="https://github.com/…" value="${esc(v.githubUrl || '')}" /></label>
    </div>
    <p class="talent-privacy">Your listing shows your name, @${esc(profile.username || 'username')}, and what you enter here. Your email and phone stay private. Founders can invite you to their team; you decide whether to accept.</p>
    <div class="form-actions"><button class="button primary" type="submit">${listing?.listed ? 'Save listing' : 'List me on Founder Connect'}</button>${listing ? '<button class="button" type="button" data-talent-cancel>Cancel</button>' : ''}<p class="form-status" id="talentStatus" role="status" aria-live="polite"></p></div>
  </form>`;
}

function render(container, profile, listing, editing = false) {
  const listed = listing?.listed === true;
  const hidden = listing?.moderation?.status === 'hidden';
  const pill = hidden ? '<span class="verify-pill is-bad">HIDDEN BY MDI</span>' : `<span class="verify-pill ${listed ? 'is-good' : 'is-muted'}">${listed ? '✓ VISIBLE TO FOUNDERS' : 'NOT LISTED'}</span>`;
  container.innerHTML = `<div class="panel-head"><h2 id="talentTitle">Founder Connect: talent listing</h2>${pill}</div>
    ${hidden ? `<div class="talent-moderation" role="status"><strong>MDI has hidden your listing from Founder Connect.</strong><p>Reason: ${esc(listing.moderation.reason)}</p><small>${listing.moderation.editedSince ? 'Thanks for updating it. We will review it again soon.' : 'Edit your listing to fix this and we will take another look. Questions? Reply to any MDI email or use the Contact page.'}</small></div>` : ''}
    <p class="talent-lead">${hidden ? 'Founders can’t see your listing right now.' : listed ? 'Founders browsing Founder Connect can find you and invite you to their team.' : 'Want to join a startup? List your role and skills so verified founders can find you and invite you to their team.'}</p>
    ${listed && !editing ? summary(listing) : form(profile, listing)}`;
  container.hidden = false;

  container.querySelector('[data-talent-edit]')?.addEventListener('click', () => render(container, profile, listing, true));
  container.querySelector('[data-talent-cancel]')?.addEventListener('click', () => render(container, profile, listing, false));
  container.querySelector('[data-talent-hide]')?.addEventListener('click', async event => {
    if (!confirm('Hide your listing from Founder Connect? You can list yourself again any time.')) return;
    event.currentTarget.disabled = true;
    try { const result = await saveTalentListing({ ...listing, listed: false }); render(container, profile, result.listing); }
    catch (error) { alert(error.message || 'Your listing could not be hidden. Try again.'); event.currentTarget.disabled = false; }
  });

  const formNode = container.querySelector('#talentForm');
  if (!formNode) return;
  const about = formNode.elements.about;
  const count = container.querySelector('#talentAboutCount');
  const updateCount = () => { count.textContent = String(about.value.length); };
  about.addEventListener('input', updateCount); updateCount();
  formNode.addEventListener('change', event => {
    if (event.target.name !== 'areas') return;
    const chosen = [...formNode.querySelectorAll('input[name="areas"]:checked')];
    if (chosen.length > 3) event.target.checked = false;
  });
  formNode.addEventListener('submit', async event => {
    event.preventDefault();
    const status = container.querySelector('#talentStatus');
    const fail = (message, field) => { status.textContent = message; status.classList.add('is-error'); if (field) formNode.querySelector(`[name="${field}"]`)?.focus(); };
    status.classList.remove('is-error');
    const data = new FormData(formNode);
    const payload = {
      listed: true, headline: String(data.get('headline') || '').trim(), areas: data.getAll('areas'),
      skills: String(data.get('skills') || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 8),
      experience: data.get('experience') || '', availability: data.get('availability') || '', lookingFor: data.getAll('lookingFor'),
      location: String(data.get('location') || '').trim(), remote: formNode.elements.remote.checked, about: String(data.get('about') || '').trim(),
      portfolioUrl: String(data.get('portfolioUrl') || '').trim(), linkedinUrl: String(data.get('linkedinUrl') || '').trim(), githubUrl: String(data.get('githubUrl') || '').trim(),
    };
    if (payload.headline.length < 3) return fail('Add a headline, like “Full-stack developer”.', 'headline');
    if (!payload.areas.length) return fail('Choose at least one area you work in.', 'areas');
    if (!payload.skills.length) return fail('Add at least one skill.', 'skills');
    if (!payload.experience) return fail('Choose your experience level.', 'experience');
    if (!payload.availability) return fail('Choose how much time you can give.', 'availability');
    if (!payload.lookingFor.length) return fail("Choose what kind of role you're looking for.", 'lookingFor');
    if (payload.about.length < 20) return fail('Write a short line about yourself (at least 20 characters).', 'about');
    for (const key of ['portfolioUrl', 'linkedinUrl', 'githubUrl']) if (payload[key] && !/^https:\/\//i.test(payload[key])) return fail('Links must start with https://', key);
    const button = formNode.querySelector('button[type="submit"]');
    button.disabled = true;
    status.textContent = 'Saving…';
    try {
      const result = await saveTalentListing(payload);
      render(container, profile, result.listing);
      container.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) { fail(error.message || 'Your listing could not be saved. Try again.'); button.disabled = false; }
  });
}

export async function mountTalentListing(container, profile) {
  if (!container || profile?.isFounder === true) return null;
  container.hidden = false;
  container.innerHTML = '<p class="verify-loading" role="status">Loading your Founder Connect listing…</p>';
  try {
    const { listing } = await getMyTalentListing();
    render(container, profile, listing);
    return listing;
  } catch (error) {
    container.innerHTML = `<div class="panel-head"><h2 id="talentTitle">Founder Connect: talent listing</h2></div><p class="form-status is-error" role="alert">${esc(error.message || 'Your listing could not load.')} Reload to try again.</p>`;
    return null;
  }
}
