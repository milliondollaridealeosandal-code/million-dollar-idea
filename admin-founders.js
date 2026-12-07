import { firebaseConfigured, subscribeAuth, ensureMdiAdmin, reauthenticateMdiAdmin, adminSignsInWithPassword, startMdiAdminIdleTimeout, adminListFounderVerifications, adminReviewFounderVerification } from './firebase-client.js?v=20261121-1';

const $ = selector => document.querySelector(selector);
const gate = $('#adminGate');
const content = $('#adminContent');
const list = $('#verifyList');
const dialog = $('#verifyDialog');
const form = $('#verifyForm');
let rows = [];
let selected = null;
let decision = 'approve';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const day = value => value ? new Date(Number(value)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const link = url => { try { const parsed = new URL(url); return parsed.protocol === 'https:' ? `<a href="${esc(parsed.href)}" target="_blank" rel="noopener noreferrer">${esc(parsed.hostname + parsed.pathname.replace(/\/$/, ''))} ↗</a>` : '—'; } catch { return '—'; } };
const label = { pending: 'Waiting', approved: 'Verified', rejected: 'Rejected', revoked: 'Revoked' };

function showGate(message, isError = false) {
  gate.hidden = false;
  gate.textContent = message;
  gate.classList.toggle('is-error', isError);
  content.hidden = true;
}

function toast(message) {
  const node = $('#adminToast');
  node.textContent = message;
  node.classList.add('show');
  setTimeout(() => node.classList.remove('show'), 3200);
}

function render() {
  const search = $('#verifySearch').value.trim().toLowerCase();
  const filter = $('#verifyFilter').value;
  const filtered = rows.filter(row => (filter === 'all' || row.status === filter)
    && [row.displayName, row.username, row.startupName, row.registrationId, row.instagramHandle].some(value => String(value || '').toLowerCase().includes(search)));
  if (!filtered.length) {
    list.innerHTML = `<p class="admin-empty">${filter === 'pending' ? 'No founders are waiting for review.' : 'No requests match this view.'}</p>`;
    return;
  }
  list.innerHTML = filtered.map(row => `<article class="admin-event-row startup-row verify-row">
    <div><strong>${esc(row.startupName || 'Untitled startup')}</strong><small>${esc(row.displayName)} · @${esc(row.username)} · ${esc(row.role)}</small><small>Submitted ${esc(day(row.submittedAt))}${Number(row.attempts) > 1 ? ` · attempt ${esc(row.attempts)}` : ''}</small></div>
    <div><small>STARTUP INSTAGRAM</small>${row.instagramHandle ? link(row.instagramUrl || `https://www.instagram.com/${row.instagramHandle}/`).replace(/>[^<]*↗</, `>@${esc(row.instagramHandle)} ↗<`) : '<span>Not given</span>'}<small>LINKEDIN</small>${row.linkedinUrl ? link(row.linkedinUrl) : '<span>Not given</span>'}<small>WEBSITE</small>${row.websiteUrl ? link(row.websiteUrl) : '<span>Not given</span>'}</div>
    <div><small>REGISTRATION NO.</small><code>${esc(row.registrationId || 'Not given')}</code><small>STATUS</small><span class="status-pill status-${esc(row.status)}">${esc(label[row.status] || row.status)}</span>${row.reviewedAt ? `<small>Reviewed ${esc(day(row.reviewedAt))}</small>` : ''}</div>
    <div class="admin-row-actions">${row.status === 'pending'
      ? `<button class="admin-action" data-decision="approve" data-uid="${esc(row.uid)}">Approve</button><button class="admin-action danger-admin" data-decision="reject" data-uid="${esc(row.uid)}">Reject</button>`
      : row.status === 'approved' ? `<button class="admin-action danger-admin" data-decision="revoke" data-uid="${esc(row.uid)}">Revoke</button>` : '<span class="startup-state-note">Founder can resubmit</span>'}</div>
    <p class="verify-story">${esc(row.note || '')}</p>
    ${row.previousDecision?.reviewNote ? `<p class="verify-history">Previously rejected: ${esc(row.previousDecision.reviewNote)}</p>` : ''}
    ${row.reviewNote && row.status !== 'pending' ? `<p class="verify-history">Decision note: ${esc(row.reviewNote)}</p>` : ''}
  </article>`).join('');
}

async function load(user) {
  if (!await ensureMdiAdmin(user)) { showGate('This page could not be found.', true); return; }
  startMdiAdminIdleTimeout('admin-founders.html');
  try {
    const result = await adminListFounderVerifications('all');
    rows = result.verifications || [];
    $('#pendingCount').textContent = String(rows.filter(row => row.status === 'pending').length);
    $('#verifiedCount').textContent = `${rows.filter(row => row.status === 'approved').length} verified`;
    $('#verifyStatus').textContent = `${rows.length} request${rows.length === 1 ? '' : 's'} · registration numbers are visible to admins only`;
    $('#adminAccount').href = 'profile.html';
    $('#adminAccount').textContent = 'My profile ↗';
    gate.hidden = true;
    content.hidden = false;
    render();
  } catch (error) {
    showGate(error.status === 404 || error.status === 403 ? 'This page could not be found.' : 'Verification requests could not be loaded.', true);
  }
}

function openDecision(row, nextDecision) {
  selected = row;
  decision = nextDecision;
  form.reset();
  const titles = { approve: 'Approve founder?', reject: 'Reject request?', revoke: 'Revoke verification?' };
  const descriptions = {
    approve: `Verify ${row.displayName} (@${row.username}) as a founder of “${row.startupName}”. Their Founder Connect listing becomes visible and they can add applicants.`,
    reject: `Tell ${row.displayName} what is missing. They can update their details and submit again.`,
    revoke: `Remove verified status from ${row.displayName}. Their listing is hidden from Founder Connect and they cannot add applicants until verified again.`
  };
  $('#verifyDialogTitle').textContent = titles[decision];
  $('#verifyDialogDescription').textContent = descriptions[decision];
  $('#verifyNoteWrap').firstChild.textContent = decision === 'approve' ? 'Message to the founder (optional)' : 'Message to the founder (required)';
  $('#confirmVerifyAction').textContent = { approve: 'Approve founder', reject: 'Reject request', revoke: 'Revoke verification' }[decision];
  $('#confirmVerifyAction').classList.toggle('danger-admin', decision !== 'approve');
  $('#verifyActionStatus').textContent = '';
  delete $('#verifyPasswordWrap').dataset.google;
  dialog.showModal();
}

list.addEventListener('click', event => {
  const button = event.target.closest('[data-decision]');
  const row = rows.find(item => item.uid === button?.dataset.uid);
  if (row) openDecision(row, button.dataset.decision);
});
$('#verifySearch').addEventListener('input', render);
$('#verifyFilter').addEventListener('change', render);
$('#closeVerifyDialog').addEventListener('click', () => dialog.close());
$('#cancelVerifyDialog').addEventListener('click', () => dialog.close());

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!selected) return;
  const note = form.elements.note.value.trim();
  const status = $('#verifyActionStatus');
  if (decision !== 'approve' && note.length < 10) { status.textContent = 'Write at least 10 characters so the founder knows what to change.'; form.elements.note.focus(); return; }
  const passwordWrap = $('#verifyPasswordWrap');
  const button = $('#confirmVerifyAction');
  button.disabled = true;
  status.textContent = 'Saving decision…';
  try {
    if (!passwordWrap.hidden) {
      if (!form.elements.password.value) { status.textContent = 'Enter your admin password to confirm.'; form.elements.password.focus(); return; }
      await reauthenticateMdiAdmin(form.elements.password.value);
    } else if (passwordWrap.dataset.google) {
      await reauthenticateMdiAdmin('');
      delete passwordWrap.dataset.google;
    }
    await adminReviewFounderVerification(selected.uid, decision, note);
    dialog.close();
    passwordWrap.hidden = true;
    toast({ approve: 'Founder verified and notified.', reject: 'Request rejected and founder notified.', revoke: 'Verification revoked and founder notified.' }[decision]);
    await load(window.mdiCurrentUser);
  } catch (error) {
    if (error.status === 401 && !adminSignsInWithPassword()) {
      passwordWrap.dataset.google = '1';
      status.textContent = 'For safety, click the button again and confirm with your Google account.';
    } else if (error.status === 401) {
      passwordWrap.hidden = false;
      status.textContent = 'For safety, re-enter your admin password to confirm this decision.';
      form.elements.password.focus();
    } else status.textContent = error.message || 'The decision could not be saved.';
  } finally {
    button.disabled = false;
  }
});

if (!firebaseConfigured) showGate('Firebase sign-in is not configured for this site.', true);
else subscribeAuth(user => {
  window.mdiCurrentUser = user;
  if (!user) { location.replace('login.html?next=admin-founders.html'); return; }
  load(user);
});
