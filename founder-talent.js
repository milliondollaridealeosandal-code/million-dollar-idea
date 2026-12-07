// Founder Connect: "Talent ready to join" — people (not founders) who listed their role and skills.
import { listTalent, subscribeAuth, sendTalentIntro } from './firebase-client.js?v=20261122-3';

const $ = selector => document.querySelector(selector);
const grid = $('#talentGrid');
const statusNode = $('#talentStatus');
const empty = $('#talentEmpty');
const LABELS = {
  experience: { student: 'Student', early: '0–2 yrs', mid: '3–6 yrs', senior: '7+ yrs' },
  availability: { 'full-time': 'Full-time', 'part-time': 'Part-time', weekends: 'Evenings & weekends', freelance: 'Project / freelance' },
  looking: { cofounder: 'Co-founder role', 'early-team': 'Early team', freelance: 'Freelance', internship: 'Internship' },
};
const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = name => String(name || '?').trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
const safeLink = url => { try { const u = new URL(url); return u.protocol === 'https:' ? u.href : ''; } catch { return ''; } };
let talent = [];
let signedIn = false;

function card(person) {
  const links = [['Portfolio', person.portfolioUrl], ['LinkedIn', person.linkedinUrl], ['GitHub', person.githubUrl]]
    .map(([name, url]) => [name, safeLink(url)]).filter(([, url]) => url)
    .map(([name, url]) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow">${name} ↗</a>`).join('');
  const invite = signedIn ? `workspace.html?view=Team&invite=${encodeURIComponent(person.username)}` : `login.html?next=founder-connect.html`;
  return `<article class="fc-startup-card fc-talent-card">
    <div class="fc-card-meta"><span>${esc(person.areas.join(' · ').toUpperCase())}</span><span class="fc-stage-pill">${esc(LABELS.availability[person.availability] || '')}</span></div>
    <div class="fc-founder-line fc-talent-person"><span class="fc-founder-avatar" aria-hidden="true">${esc(initials(person.displayName))}</span><div><strong>${esc(person.displayName)}</strong><small>@${esc(person.username)}${person.location ? ` · ${esc(person.location)}` : ''}${person.remote ? ' · Remote OK' : ''}</small></div></div>
    <h3>${esc(person.headline)}</h3>
    <p class="fc-idea">${esc(person.about)}</p>
    <div class="fc-talent-skills">${person.skills.map(skill => `<span>${esc(skill)}</span>`).join('')}</div>
    <p class="fc-talent-wants"><small>LOOKING FOR</small>${esc(person.lookingFor.map(v => LABELS.looking[v] || v).join(', '))}${person.experience ? ` · ${esc(LABELS.experience[person.experience] || '')} experience` : ''}</p>
    ${links ? `<div class="fc-talent-links">${links}</div>` : ''}
    <div class="fc-card-actions">${signedIn
      ? `<button class="fc-card-action fc-intro-button" type="button" data-intro="${esc(person.username)}"><span>Send an intro</span><span aria-hidden="true">✉</span></button><a class="fc-talent-invite" href="${invite}">Already talked? Invite to my team ↗</a>`
      : `<a class="fc-card-action" href="${invite}"><span>Sign in to send an intro</span><span aria-hidden="true">↗</span></a>`}</div>
  </article>`;
}

function render() {
  const query = $('#talentSearch').value.trim().toLowerCase();
  const area = $('#talentArea').value;
  const availability = $('#talentAvailability').value;
  const looking = $('#talentLooking').value;
  const visible = talent.filter(person =>
    (area === 'all' || person.areas.includes(area))
    && (availability === 'all' || person.availability === availability)
    && (looking === 'all' || person.lookingFor.includes(looking))
    && (!query || [person.headline, person.displayName, person.username, person.about, ...person.skills].join(' ').toLowerCase().includes(query)));
  grid.innerHTML = visible.map(card).join('');
  grid.classList.toggle('has-single-card', visible.length === 1);
  statusNode.querySelector('span:last-child').textContent = talent.length
    ? `${talent.length} ${talent.length === 1 ? 'person' : 'people'} ready to join a startup${visible.length !== talent.length ? ` · ${visible.length} shown` : ''}`
    : 'Talent listings are opening now.';
  empty.hidden = visible.length > 0;
  empty.innerHTML = talent.length
    ? 'No one matches these filters yet. Try a different area, availability or skill.'
    : `<strong>Be one of the first people listed.</strong><span>Verified founders can invite you to their team. Your email and phone stay private.</span><ol class="fc-talent-steps"><li><b>1</b><span><em>Create a free profile</em>Takes about a minute.</span></li><li><b>2</b><span><em>Add your role and skills</em>What you do and how much time you have.</span></li><li><b>3</b><span><em>Get invited</em>Founders send you an invite to join their team.</span></li></ol><span class="fc-empty-actions"><a href="profile.html#talentPanel">List myself ↗</a><a href="signup.html?next=profile.html">Create a free profile ↗</a></span>`;
  empty.classList.toggle('fc-empty-rich', !talent.length);
}

['#talentSearch', '#talentArea', '#talentAvailability', '#talentLooking'].forEach(id => $(id)?.addEventListener('input', render));
subscribeAuth(user => { signedIn = Boolean(user); if (talent.length) render(); });
listTalent()
  .then(list => { talent = list.filter(p => p && p.username && Array.isArray(p.skills) && Array.isArray(p.areas) && Array.isArray(p.lookingFor)); window.mdiTalentCount = talent.length; const heroCount = document.getElementById('heroTalentCount'); if (heroCount) heroCount.textContent = String(talent.length); render(); })
  .catch(error => { statusNode.querySelector('span:last-child').textContent = error.message || 'Talent listings could not load.'; empty.hidden = true; });

// ---- Send an intro (verified founders; the backend checks everything) ----
const ROLE_OPTIONS = [['cofounder', 'Co-founder'], ['early-team', 'Early team member'], ['freelance', 'Freelance project'], ['internship', 'Internship']];
const introDialog = document.createElement('dialog');
introDialog.className = 'fc-intro-dialog';
introDialog.setAttribute('aria-labelledby', 'introTitle');
introDialog.innerHTML = `<form id="introForm" novalidate>
  <button class="fc-intro-close" type="button" data-intro-close aria-label="Close">×</button>
  <p class="fc-intro-kicker">FOUNDER CONNECT · INTRO</p>
  <h2 id="introTitle">Send an intro</h2>
  <p class="fc-intro-lead" id="introLead"></p>
  <fieldset class="fc-intro-roles"><legend>What are you offering?</legend>${ROLE_OPTIONS.map(([value, label], i) => `<label><input type="radio" name="role" value="${value}"${i === 1 ? ' checked' : ''}><span>${label}</span></label>`).join('')}</fieldset>
  <label class="fc-intro-field" for="introMessage">Your note<textarea id="introMessage" name="message" rows="5" maxlength="600" required placeholder="Who you are, what your startup does, and why you think they'd be a great fit."></textarea><small><span id="introCount">0</span> / 600 · at least 30 characters</small></label>
  <p class="fc-intro-privacy">Your email is shared only if they accept. Verified founders can send up to 10 intros a day.</p>
  <p class="fc-intro-status" id="introStatus" role="status" aria-live="polite"></p>
  <div class="fc-intro-actions"><button type="button" class="fc-intro-cancel" data-intro-close>Cancel</button><button type="submit" class="fc-intro-send">Send intro</button></div>
</form>`;
document.body.append(introDialog);
const introForm = introDialog.querySelector('#introForm');
const introStatus = introDialog.querySelector('#introStatus');
let introTarget = null;
const introMessage = introForm.elements.message;
introMessage.addEventListener('input', () => { introDialog.querySelector('#introCount').textContent = String(introMessage.value.length); });
introDialog.querySelectorAll('[data-intro-close]').forEach(button => button.addEventListener('click', () => introDialog.close()));
grid.addEventListener('click', event => {
  const button = event.target.closest('[data-intro]');
  if (!button) return;
  introTarget = talent.find(person => person.username === button.dataset.intro);
  if (!introTarget) return;
  introForm.reset();
  introStatus.textContent = ''; introStatus.className = 'fc-intro-status';
  introForm.querySelector('.fc-intro-send').hidden = false;
  introForm.querySelector('.fc-intro-cancel').textContent = 'Cancel';
  introForm.querySelector('.fc-intro-send').disabled = false;
  introDialog.querySelector('#introCount').textContent = '0';
  introDialog.querySelector('#introTitle').textContent = `Send ${introTarget.displayName} an intro`;
  introDialog.querySelector('#introLead').textContent = `${introTarget.headline} · looking for ${introTarget.lookingFor.map(v => LABELS.looking[v] || v).join(', ').toLowerCase()}. They'll get your note by email and can accept or pass.`;
  const preferred = ROLE_OPTIONS.find(([value]) => introTarget.lookingFor.includes(value));
  if (preferred) introForm.querySelector(`input[name="role"][value="${preferred[0]}"]`).checked = true;
  introDialog.showModal();
  introMessage.focus();
});
introForm.addEventListener('submit', async event => {
  event.preventDefault();
  const message = introMessage.value.trim();
  if (message.length < 30) { introStatus.textContent = 'Write a little more (at least 30 characters).'; introStatus.className = 'fc-intro-status is-error'; introMessage.focus(); return; }
  const send = introForm.querySelector('.fc-intro-send');
  send.disabled = true; introStatus.textContent = 'Sending…'; introStatus.className = 'fc-intro-status';
  try {
    await sendTalentIntro(introTarget.username, introForm.elements.role.value, message);
    introStatus.textContent = `✓ Sent. We'll email you when ${introTarget.displayName} replies. Track it on your profile.`;
    introStatus.className = 'fc-intro-status is-good';
    send.hidden = true;
    introForm.querySelector('.fc-intro-cancel').textContent = 'Done';
  } catch (error) {
    introStatus.innerHTML = esc(error.message || 'Your intro could not be sent. Try again.') + (/verified/i.test(error.message || '') ? ' <a href="profile.html#founderVerifyPanel">Get verified ↗</a>' : '');
    introStatus.className = 'fc-intro-status is-error';
    send.disabled = false;
  }
});
