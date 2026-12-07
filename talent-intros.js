// Profile panel: intros between verified founders and people listed on Founder Connect.
// Talent accept or pass here; founders see what they sent. The backend decides who sees what.
import { listTalentIntros, respondTalentIntro } from './firebase-client.js?v=20261122-3';

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = value => value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
const STATUS = { pending: ['is-wait', 'WAITING FOR REPLY'], accepted: ['is-good', '✓ CONNECTED'], declined: ['is-muted', 'PASSED'] };

function receivedCard(intro) {
  const [cls, label] = STATUS[intro.status] || ['is-muted', intro.status];
  const f = intro.founder;
  return `<article class="intro-card${intro.status === 'pending' ? ' is-new' : ''}" data-intro-id="${esc(intro.id)}">
    <div class="intro-top"><div><strong>${esc(f.name)}</strong><small>@${esc(f.username)} · ${esc(f.startupName)} · ${esc(day(intro.createdAt))}</small></div><span class="verify-pill ${cls}">${intro.status === 'pending' ? 'NEW' : label}</span></div>
    <p class="intro-role">Role: <b>${esc(intro.roleLabel)}</b></p>
    <blockquote class="intro-message">${esc(intro.message)}</blockquote>
    ${intro.status === 'pending' ? `<label class="intro-reply">Reply <span class="optional">(optional, sent with your answer)</span><input maxlength="300" placeholder="e.g. Sounds great, happy to chat this week." data-reply></label>
      <div class="intro-actions"><button class="button primary" type="button" data-answer="accept">Accept & share my email</button><button class="button" type="button" data-answer="decline">Pass</button></div><p class="form-status" role="status" aria-live="polite"></p>`
      : intro.status === 'accepted' ? `<p class="intro-contact">Reach ${esc(f.name)} at <a href="mailto:${esc(f.email)}">${esc(f.email)}</a>. They have your email too.</p>` : '<p class="intro-muted">You passed on this intro.</p>'}
  </article>`;
}

function sentCard(intro) {
  const [cls, label] = STATUS[intro.status] || ['is-muted', intro.status];
  const t = intro.talent;
  return `<article class="intro-card">
    <div class="intro-top"><div><strong>${esc(t.name)}</strong><small>@${esc(t.username)} · ${esc(t.headline)} · sent ${esc(day(intro.createdAt))}</small></div><span class="verify-pill ${cls}">${label}</span></div>
    <p class="intro-role">Role: <b>${esc(intro.roleLabel)}</b></p>
    ${intro.status === 'accepted' ? `<p class="intro-contact">Email <a href="mailto:${esc(t.email)}">${esc(t.email)}</a>${intro.reply ? ` · “${esc(intro.reply)}”` : ''}. <a href="workspace.html?view=Team&invite=${encodeURIComponent(t.username)}">Invite to my team ↗</a></p>`
      : intro.status === 'declined' ? `<p class="intro-muted">${intro.reply ? `“${esc(intro.reply)}”` : 'They passed for now.'}</p>` : '<p class="intro-muted">We emailed them your note. You will get an email when they reply.</p>'}
  </article>`;
}

function render(container, data, profile) {
  const { received = [], sent = [] } = data;
  const pending = received.filter(intro => intro.status === 'pending').length;
  if (!received.length && !sent.length) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  container.innerHTML = `<div class="panel-head"><h2 id="introsTitle">Founder Connect intros</h2>${pending ? `<span class="verify-pill is-wait">${pending} NEW</span>` : ''}</div>
    <p class="talent-lead">${profile.isFounder ? 'Intros you sent to people on Founder Connect. When someone accepts, you both get each other’s email.' : 'Verified founders who want to talk to you. Your email is shared only if you accept.'}</p>
    ${received.length ? `<div class="intro-list">${received.map(receivedCard).join('')}</div>` : ''}
    ${sent.length ? `${received.length ? '<h3 class="intro-subhead">Intros you sent</h3>' : ''}<div class="intro-list">${sent.map(sentCard).join('')}</div>` : ''}`;
  container.querySelectorAll('[data-answer]').forEach(button => button.addEventListener('click', async () => {
    const card = button.closest('[data-intro-id]');
    const accept = button.dataset.answer === 'accept';
    if (!accept && !confirm('Pass on this intro? The founder will be told politely.')) return;
    const status = card.querySelector('.form-status');
    card.querySelectorAll('[data-answer]').forEach(b => { b.disabled = true; });
    status.textContent = accept ? 'Connecting you…' : 'Sending your answer…';
    try {
      const result = await respondTalentIntro(card.dataset.introId, accept, card.querySelector('[data-reply]')?.value.trim() || '');
      const index = data.received.findIndex(intro => intro.id === result.intro.id);
      if (index >= 0) data.received[index] = result.intro;
      render(container, data, profile);
    } catch (error) {
      status.textContent = error.message || 'That did not work. Try again.';
      status.classList.add('is-error');
      card.querySelectorAll('[data-answer]').forEach(b => { b.disabled = false; });
    }
  }));
}

export async function mountTalentIntros(container, profile) {
  if (!container) return;
  try {
    const data = await listTalentIntros();
    render(container, data, profile || {});
    if (location.hash === '#intros' && !container.hidden) container.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    console.warn('Intros could not load.', error);
  }
}
