// Founder verification panel on the profile page.
// The founder submits proof; an MDI admin approves or rejects it in admin-founders.html.
// The status is written only by the trusted Worker, so this panel never decides access itself.
import { getMyFounderVerification, submitFounderVerification } from './firebase-client.js?v=20261119-1';

const ROLES = ['Founder', 'Co-founder', 'Founder & CEO', 'Founder & CTO', 'Other founding role'];
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const day = value => value ? new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(Number(value))) : '';

const STATUS = {
  none: { label: 'NOT VERIFIED', tone: 'is-muted', title: 'Get verified to go live on Founder Connect', copy: 'Only MDI-verified founders appear on Founder Connect and can add applicants to their team. Share your startup’s Instagram and a few details, and an MDI admin will review them.' },
  pending: { label: 'IN REVIEW', tone: 'is-wait', title: 'Your verification is with MDI', copy: 'An MDI admin is reviewing your details. You will get a notification and an email when there is a decision. Your listing stays hidden until then.' },
  approved: { label: 'VERIFIED FOUNDER', tone: 'is-good', title: 'You are a verified founder', copy: 'Your Founder Connect listing is visible (when listing is turned on) and you can add applicants to your team.' },
  rejected: { label: 'NEEDS MORE DETAIL', tone: 'is-bad', title: 'MDI could not verify you yet', copy: 'Update your details using the note below and submit again.' },
  revoked: { label: 'VERIFICATION REMOVED', tone: 'is-bad', title: 'Your verified status was removed', copy: 'Your listing is hidden from Founder Connect. Update your details and submit again.' }
};

function formHtml(profile, record) {
  const value = key => esc(record?.[key] || '');
  const startup = esc(record?.startupName || profile.startupName || '');
  return `<form class="profile-form verify-form" id="founderVerifyForm" novalidate>
    <div class="form-grid">
      <label for="verifyStartup">Startup name<input id="verifyStartup" name="startupName" required minlength="2" maxlength="100" value="${startup}" /></label>
      <label for="verifyRole">Your founding role<select id="verifyRole" name="role" required><option value="">Choose one</option>${ROLES.map(role => `<option ${record?.role === role ? 'selected' : ''}>${role}</option>`).join('')}</select></label>
      <label for="verifyInstagram">Startup's Instagram handle<input id="verifyInstagram" name="instagramHandle" required autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="@yourstartup" value="${record?.instagramHandle ? '@' + esc(record.instagramHandle) : ''}" /><small>Your startup's own Instagram account, so MDI can see it's a real, active startup.</small></label>
      <label for="verifyLinkedin">Your LinkedIn profile <span class="optional">(optional)</span><input id="verifyLinkedin" name="linkedinUrl" type="url" inputmode="url" placeholder="https://www.linkedin.com/in/your-name" value="${value('linkedinUrl')}" /></label>
      <label for="verifyWebsite">Startup website <span class="optional">(optional)</span><input id="verifyWebsite" name="websiteUrl" type="url" inputmode="url" placeholder="https://yourstartup.com" value="${value('websiteUrl')}" /></label>
      <label for="verifyRegistration">Company registration number <span class="optional">(optional)</span><input id="verifyRegistration" name="registrationId" maxlength="40" autocapitalize="characters" placeholder="CIN, LLPIN, Udyam, or GST number" value="${value('registrationId')}" /><small>Only MDI admins see this. Do not upload ID documents.</small></label>
      <label class="form-wide" for="verifyNote">How did you start this company?<textarea id="verifyNote" name="note" required minlength="40" maxlength="800" rows="4" placeholder="When you started, what you have built so far, and who else is on the founding team.">${value('note')}</textarea><small><span id="verifyNoteCount">0</span> / 800 · at least 40 characters</small></label>
    </div>
    <label class="founder-attestation"><input type="checkbox" name="attested" required /><span>I confirm these details are true and that I am a founder of this startup. MDI may remove my listing if they are not.</span></label>
    <div class="form-actions"><button class="button primary" type="submit">${record ? 'Submit again' : 'Request verification'}</button><p class="form-status" id="verifyStatus" role="status" aria-live="polite"></p></div>
  </form>`;
}

function render(container, profile, record) {
  const key = record?.status && STATUS[record.status] ? record.status : 'none';
  const info = STATUS[key];
  const canSubmit = key === 'none' || key === 'rejected' || key === 'revoked';
  const reviewNote = (key === 'rejected' || key === 'revoked') && record.reviewNote
    ? `<div class="verify-note"><span class="label">NOTE FROM MDI · ${esc(day(record.reviewedAt))}</span><p>${esc(record.reviewNote)}</p></div>` : '';
  const summary = key === 'pending' || key === 'approved'
    ? `<dl class="verify-summary"><div><dt>Startup</dt><dd>${esc(record.startupName)}</dd></div><div><dt>Role</dt><dd>${esc(record.role)}</dd></div><div><dt>${key === 'approved' ? 'Verified' : 'Submitted'}</dt><dd>${esc(day(key === 'approved' ? record.reviewedAt : record.submittedAt))}</dd></div></dl>` : '';
  container.innerHTML = `<div class="panel-head"><h2 id="verifyTitle">Founder verification</h2><span class="verify-pill ${info.tone}">${key === 'approved' ? '✓ ' : ''}${info.label}</span></div>
    <div class="verify-lead"><span class="verify-mark ${info.tone}" aria-hidden="true">${key === 'approved' ? '✓' : key === 'pending' ? '…' : '!'}</span><div><strong>${info.title}</strong><p>${info.copy}</p></div></div>
    ${summary}${reviewNote}${canSubmit ? formHtml(profile, record) : ''}`;
  container.hidden = false;

  const form = container.querySelector('#founderVerifyForm');
  if (!form) return;
  const note = form.elements.note;
  const count = container.querySelector('#verifyNoteCount');
  const updateCount = () => { count.textContent = String(note.value.length); };
  note.addEventListener('input', updateCount);
  updateCount();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const status = container.querySelector('#verifyStatus');
    const button = form.querySelector('button[type="submit"]');
    const data = Object.fromEntries(new FormData(form));
    status.classList.remove('is-error');
    const fail = (message, field) => { status.textContent = message; status.classList.add('is-error'); if (field) form.elements[field]?.focus(); };
    if (String(data.startupName || '').trim().length < 2) return fail('Enter your startup name.', 'startupName');
    if (!data.role) return fail('Choose your founding role.', 'role');
    const insta = String(data.instagramHandle || '').trim().replace(/^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@+/, '');
    if (!/^[A-Za-z0-9._]{1,30}$/.test(insta)) return fail("Add your startup's Instagram handle, like @yourstartup.", 'instagramHandle');
    if (data.linkedinUrl && !/^https:\/\/([a-z0-9-]+\.)*linkedin\.com\//i.test(String(data.linkedinUrl).trim())) return fail('The LinkedIn link must start with https://www.linkedin.com/ (or leave it empty).', 'linkedinUrl');
    if (data.websiteUrl && !/^https:\/\//i.test(String(data.websiteUrl).trim())) return fail('The website link must start with https://.', 'websiteUrl');
    if (String(data.note || '').trim().length < 40) return fail('Tell MDI how you started the company in at least 40 characters.', 'note');
    if (!form.elements.attested.checked) return fail('Confirm the details are true before submitting.', 'attested');
    button.disabled = true;
    status.textContent = 'Sending your details to MDI…';
    try {
      await submitFounderVerification({ ...data, attested: true });
      render(container, profile, await getMyFounderVerification());
      container.querySelector('.verify-lead')?.focus?.();
    } catch (error) {
      fail(error.message || 'Your verification could not be submitted. Try again.');
      button.disabled = false;
    }
  });
}

export async function mountFounderVerification(container, profile) {
  if (!container || profile?.isFounder !== true) return null;
  container.hidden = false;
  container.innerHTML = '<p class="verify-loading" role="status">Checking your founder verification…</p>';
  try {
    const record = await getMyFounderVerification();
    render(container, profile, record);
    return record;
  } catch (error) {
    container.innerHTML = `<div class="panel-head"><h2 id="verifyTitle">Founder verification</h2></div><p class="form-status is-error" role="alert">${esc(error.message || 'Your verification status could not load.')} Reload to try again.</p>`;
    return null;
  }
}
