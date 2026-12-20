const preview = ['localhost', '127.0.0.1'].includes(location.hostname)
  && new URLSearchParams(location.search).get('preview') === 'funding';
const api = preview ? {
  submitMdiFundingApplication: async application => ({
    status: 'awaiting_meet', startupName: application.startupName, founderName: 'Sample founder',
    email: 'founder@example.test', application,
  }),
} : await import('./firebase-client.js?v=20261218-1').catch(() => null);

const card = document.getElementById('faCard');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const SECTORS = ['AI & data', 'Software & SaaS', 'Finance & fintech', 'Healthcare & biotech', 'Education & learning', 'Consumer & retail', 'Climate & energy', 'Food & agriculture', 'Media & entertainment', 'Mobility & logistics', 'Manufacturing & hardware', 'Real estate & construction', 'Professional services', 'Other'];
const STAGES = [['idea', 'Idea'], ['mvp', 'MVP built'], ['early-revenue', 'Early revenue'], ['growing', 'Growing']];
const RANGES = [['under-5l', 'Under ₹5 lakh'], ['5-10l', '₹5–10 lakh'], ['10-25l', '₹10–25 lakh'], ['25-50l', '₹25–50 lakh'], ['50l-1cr', '₹50 lakh–1 crore'], ['1cr-plus', '₹1 crore+']];
const options = (list, placeholder) => `<option value="">${placeholder}</option>` + list.map(item => Array.isArray(item) ? `<option value="${esc(item[0])}">${esc(item[1])}</option>` : `<option value="${esc(item)}">${esc(item)}</option>`).join('');
const when = ms => new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(ms));

function track(state) {
  const order = ['paid', 'submitted', 'meet', 'decided'];
  const reached = { none: 0, awaiting_payment: 0, form_pending: 1, awaiting_meet: 2, meet_scheduled: 3, decided: 4 }[state] ?? 0;
  document.querySelectorAll('[data-track]').forEach(item => {
    const index = order.indexOf(item.dataset.track);
    item.classList.toggle('is-done', index < reached);
    item.classList.toggle('is-current', index === reached);
  });
}

function setStatus(form, message, error = false) {
  const el = form.querySelector('.fa-status');
  el.textContent = message;
  el.classList.toggle('is-error', error);
}

function signedOut() {
  track('none');
  card.innerHTML = `<h3>Sign in to apply</h3><p>Your application, payment and meet date are saved to your MDI account, so you can come back to this page any time.</p>
    <div class="fa-card-actions"><a class="fa-btn fa-btn-primary" href="login.html?next=funding-apply.html%23apply">Sign in</a><a class="fa-btn" href="signup.html?next=funding-apply.html%23apply">Create free account</a></div>`;
}

function payStep(user, saved = {}) {
  track('none');
  card.innerHTML = `<form class="fa-form" novalidate>
    <h3>Step 1 · Pay the ₹500 application fee</h3>
    <p class="fa-help">We'll use these details to send your receipt and meet date.</p>
    <div class="fa-grid">
      <label>Your name<input name="founderName" autocomplete="name" required maxlength="100" value="${esc(saved.founderName || user.displayName || '')}" /></label>
      <label>Email<input name="email" type="email" autocomplete="email" required maxlength="254" value="${esc(saved.email || user.email || '')}" /></label>
      <label>Phone<input name="phone" type="tel" autocomplete="tel" required maxlength="24" placeholder="+91 98765 43210" value="${esc(saved.phone || '')}" /></label>
      <label>Startup name<input name="startupName" required maxlength="120" value="${esc(saved.startupName || '')}" /></label>
    </div>
    <label class="fa-check"><input type="checkbox" name="acceptFee" required /> <span>I understand the ₹500 application fee is <b>non-refundable</b>, and that MDI introduces startups to VC firms but does not guarantee funding.</span></label>
    <button class="fa-btn fa-btn-primary" type="submit">Pay ₹500 with Razorpay ↗</button>
    <p class="fa-status" role="status"></p>
  </form>`;
  const form = card.querySelector('form');
  form.addEventListener('submit', event => { event.preventDefault(); pay(form); });
}

async function refreshPayment(form, fail) {
  try {
    const app = await api.getMdiFundingApplication();
    if (!form.isConnected) return;
    if (app.status !== 'none' && app.status !== 'awaiting_payment') { render(app); return; }
    fail('Payment window closed. If you paid, check your status before trying again.');
  } catch { if (form.isConnected) fail('We could not check the payment. Refresh the page before trying again.'); }
}

async function pay(form) {
  const button = form.querySelector('button');
  const data = new FormData(form);
  const details = {
    founderName: String(data.get('founderName') || '').trim(), email: String(data.get('email') || '').trim(),
    phone: String(data.get('phone') || '').trim(), startupName: String(data.get('startupName') || '').trim(), acceptFee: data.get('acceptFee') === 'on',
  };
  const fail = message => { setStatus(form, message, true); button.disabled = false; };
  if (details.founderName.length < 2) return fail('Enter your name.');
  if (!/^\S+@\S+\.\S+$/.test(details.email)) return fail('Enter a valid email address.');
  if (!/^\+?[0-9 ().-]{8,24}$/.test(details.phone)) return fail('Enter a valid phone number.');
  if (details.startupName.length < 2) return fail('Enter your startup name.');
  if (!details.acceptFee) return fail('Tick the box to confirm the fee is non-refundable.');
  button.disabled = true;
  setStatus(form, 'Opening secure Razorpay checkout…');
  try {
    const [order] = await Promise.all([api.createMdiFundingApplicationOrder(details), api.loadRazorpayCheckout()]);
    if (!form.isConnected) return;
    if (order.status && order.status !== 'awaiting_payment') { render(order); return; }
    const checkout = new window.Razorpay({
      key: order.keyId, order_id: order.orderId, amount: order.amount, currency: order.currency,
      name: 'MILLION DOLLAR IDEA', description: 'MDI Funding application fee (non-refundable)',
      image: new URL('mdi-logo.svg', location.href).href, prefill: { name: order.founderName, email: order.email, contact: details.phone }, theme: { color: '#b9ff3b' },
      modal: { ondismiss: () => refreshPayment(form, fail) },
      handler: async response => {
        setStatus(form, 'Payment received. Confirming with Razorpay…');
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            const result = await api.verifyMdiFundingApplicationPayment({ orderId: response.razorpay_order_id, paymentId: response.razorpay_payment_id, signature: response.razorpay_signature });
            if (form.isConnected) render(result);
            return;
          } catch (error) {
            if (error.status === 409 && attempt < 4) { await new Promise(resolve => setTimeout(resolve, 3000)); continue; }
            fail(error.message || 'We could not confirm the payment. If you were charged, contact us with your payment ID.');
            return;
          }
        }
      },
    });
    checkout.on('payment.failed', response => fail(response?.error?.description || 'The payment did not go through. You can try again.'));
    checkout.open();
  } catch (error) { fail(error.message || 'Checkout could not start. Please try again.'); }
}

const STEPS = [
  { title: 'Startup', heading: 'Explain your startup', description: 'Give the review team a clear picture of what you are building, for whom, and why it matters.', fields: [
    { name: 'startupName', label: 'Startup name', max: 120, min: 2 },
    { name: 'city', label: 'City / location', max: 80, placeholder: 'Hyderabad, India' },
    { name: 'oneLiner', label: 'Describe your startup in one sentence', max: 160, min: 10, wide: true, placeholder: 'We help [customer] achieve [outcome] through [product].' },
    { name: 'sector', label: 'Industry', choices: SECTORS, required: true },
    { name: 'stage', label: 'Current stage', choices: STAGES, required: true },
    { name: 'problem', label: 'What problem are you solving?', max: 800, min: 30, multiline: true, placeholder: 'Who experiences this problem? How do they handle it today?' },
    { name: 'solution', label: 'Your product or solution', max: 1200, multiline: true, placeholder: 'Describe how your product works and why it is better for your users.' },
    { name: 'customer', label: 'Who is your first customer?', max: 800, multiline: true, placeholder: 'Describe the specific customer or business you are targeting.' },
    { name: 'websiteUrl', label: 'Website or product URL', max: 500, url: true, wide: true },
  ] },
  { title: 'Founders', heading: 'Meet the people building it', description: 'Tell us about your team, experience, and commitment.', fields: [
    { name: 'team', label: 'Founders and their roles', max: 800, min: 20, multiline: true, placeholder: 'Names, roles, backgrounds and how you met.' },
    { name: 'founderFit', label: 'Why are you the right team?', max: 1200, multiline: true, placeholder: 'Relevant expertise, accomplishments or insights from experience.' },
    { name: 'commitment', label: 'Founder commitment', max: 120, choices: ['Full-time', 'Part-time, moving full-time', 'Part-time / exploring'], },
    { name: 'companyStatus', label: 'Company registration', max: 120, choices: ['Not incorporated', 'Private limited company', 'LLP', 'Other'] },
    { name: 'ownership', label: 'Ownership and equity', max: 800, multiline: true, help: 'An approximate founder equity split and any existing investors or commitments.' },
  ] },
  { title: 'Market & traction', heading: 'Show what you have learned', description: 'Evidence can include interviews, prototypes, pilots, paying customers or growth. Early-stage founders can describe their validation work.', fields: [
    { name: 'market', label: 'Market opportunity', max: 1200, multiline: true, placeholder: 'Target market, estimated size and why this is the right time.' },
    { name: 'competitors', label: 'Competitors and your advantage', max: 1000, multiline: true, placeholder: 'What alternatives exist and what do you understand that others miss?' },
    { name: 'businessModel', label: 'How do you make money?', max: 1000, multiline: true, placeholder: 'Pricing, customer acquisition and revenue model.' },
    { name: 'traction', label: 'Traction and validation', max: 800, multiline: true, placeholder: 'Users, revenue, pilots, waitlist, retention or interviews. Include time periods.' },
    { name: 'metrics', label: 'Current key numbers', max: 800, multiline: true, help: 'Include current monthly revenue, growth or active users if available.' },
  ] },
  { title: 'Funding & pitch', heading: 'Tell us what comes next', description: 'Explain your raise and give reviewers material to understand your product.', fields: [
    { name: 'raiseRange', label: 'Target raise', choices: RANGES, required: true, wide: true },
    { name: 'priorFunding', label: 'Previous funding', max: 800, multiline: true, placeholder: 'Bootstrapped, grants, investment, or no prior funding.' },
    { name: 'useOfFunds', label: 'How will you use the funds?', max: 800, min: 20, multiline: true, placeholder: 'Hiring, product, distribution, operations or other priorities.' },
    { name: 'milestones', label: 'What will this raise help you achieve?', max: 1000, multiline: true, placeholder: 'Milestones, approximate timeline and runway.' },
    { name: 'deckUrl', label: 'Pitch deck', max: 500, url: true, wide: true, help: 'Paste a viewable HTTPS link to your PDF or slides. Include problem, product, market, team, traction and your raise.' },
    { name: 'demoUrl', label: 'Product demo link', max: 500, url: true, wide: true, help: 'A working product or a short walkthrough video.' },
    { name: 'founderVideoUrl', label: 'Founder introduction video', max: 500, url: true, wide: true, help: 'A one-minute video introducing the founders and what you are building.' },
  ] },
  { title: 'Review', heading: 'Review your application', description: 'Check your answers and confirm how your startup profile may be shared.', fields: [] },
];
const required = field => Boolean(field.required || field.min);
const allFields = STEPS.flatMap(step => step.fields);
function draftKey(uid = currentUser.uid) { return 'mdi-funding-draft-v2:' + uid; }
function loadDraft() {
  try { return JSON.parse(sessionStorage.getItem(draftKey()) || '{}'); } catch { return {}; }
}
function saveDraft(draft, step) {
  try { sessionStorage.setItem(draftKey(), JSON.stringify({ draft, step })); return true; } catch { return false; }
}
function clearDraft(uid) {
  try { sessionStorage.removeItem(draftKey(uid)); } catch {}
}
function fieldError(field, value) {
  value = String(value || '').trim();
  if (!value && required(field)) return 'This field is required.';
  if (field.min && value.length < field.min) return 'Please enter at least ' + field.min + ' characters.';
  if (field.max && value.length > field.max) return 'Please stay within ' + field.max + ' characters.';
  if (field.choices && value && !field.choices.some(choice => (Array.isArray(choice) ? choice[0] : choice) === value)) return 'Choose an option from the list.';
  if (field.url && value) {
    try { if (new URL(value).protocol !== 'https:') return 'Enter a valid HTTPS link.'; }
    catch { return 'Enter a valid HTTPS link.'; }
  }
  return '';
}
function renderField(field, draft) {
  const value = String(draft[field.name] || '');
  const id = 'fa-' + field.name;
  const attrs = `id="${id}" name="${field.name}" ${required(field) ? 'required' : ''} ${field.max ? 'maxlength="' + field.max + '"' : ''} aria-describedby="${id}-hint ${id}-error"`;
  let control;
  if (field.choices) control = `<select ${attrs}>${options(field.choices, 'Select an option')}</select>`;
  else if (field.multiline) control = `<textarea ${attrs} rows="4" placeholder="${esc(field.placeholder || '')}">${esc(value)}</textarea>`;
  else control = `<input ${attrs} type="${field.url ? 'url' : 'text'}" placeholder="${esc(field.placeholder || (field.url ? 'https://' : ''))}" value="${esc(value)}" />`;
  return `<div class="fa-field ${field.wide || field.multiline ? 'fa-wide' : ''}"><label for="${id}">${esc(field.label)} ${required(field) ? '<span class="fa-required">*</span>' : '<small>Optional</small>'}</label>${control}<div class="fa-field-meta"><span id="${id}-hint">${esc(field.help || '')}</span>${field.max && !field.choices ? `<span data-count="${field.name}">${value.length}/${field.max}</span>` : ''}</div><p class="fa-field-error" id="${id}-error" hidden></p></div>`;
}
function reviewSection(draft) {
  return STEPS.slice(0, -1).map((step, index) => `<section class="fa-review-section"><div><h4>${step.title}</h4><button type="button" class="fa-edit" data-edit="${index}">Edit</button></div><dl>${step.fields.map(field => {
    const value = draft[field.name];
    if (!value) return '';
    const choice = field.choices?.find(item => Array.isArray(item) && item[0] === value);
    return `<div><dt>${esc(field.label)}</dt><dd>${esc(choice ? choice[1] : value)}</dd></div>`;
  }).join('')}</dl></section>`).join('');
}

function formStep(app) {
  track('form_pending');
  const ownerUid = currentUser.uid;
  const restored = loadDraft();
  const draft = { startupName: app.startupName || '', ...(restored.draft || {}) };
  let stepIndex = Math.max(0, Math.min(STEPS.length - 1, Number(restored.step) || 0));
  let busy = false;

  function showStep(focus = false) {
    const step = STEPS[stepIndex];
    const review = stepIndex === STEPS.length - 1;
    card.innerHTML = `<div class="fa-form-shell">
      <aside class="fa-form-sidebar">
        <p class="fa-ok">✓ ${preview ? 'Sample fee paid' : '₹500 fee paid'}</p>
        <h3>${esc(app.startupName || 'Your startup')}</h3>
        <div class="fa-progress-label"><span>Application progress</span><span>${stepIndex + 1} / ${STEPS.length}</span></div>
        <progress value="${stepIndex + 1}" max="${STEPS.length}" aria-label="Application progress"></progress>
        <ol class="fa-form-steps" aria-label="Form sections">${STEPS.map((item, i) => `<li><button type="button" data-step="${i}" ${i === stepIndex ? 'aria-current="step"' : ''} ${i > stepIndex ? 'disabled' : ''}><span>${i < stepIndex ? '✓' : i + 1}</span>${item.title}</button></li>`).join('')}</ol>
        <div class="fa-side-note"><strong>Your pitch at a glance</strong><p>Be specific. Share what you have built and what you learned from real customers.</p></div>
        <p class="fa-draft-status" role="status">Draft saved in this tab as you type.</p>
      </aside>
      <form class="fa-form fa-wizard" novalidate>
        <div class="fa-step-heading"><span>STEP ${stepIndex + 1} OF ${STEPS.length}</span><h3 tabindex="-1">${step.heading}</h3><p>${step.description}</p></div>
        ${review ? reviewSection(draft) + `<label class="fa-check"><input type="checkbox" name="consentShare" required ${draft.consentShare ? 'checked' : ''} /> <span>I agree that MDI may share my startup profile with VC firms, directly if selected and as a short profile if not selected.</span></label>` : '<div class="fa-grid">' + step.fields.map(field => renderField(field, draft)).join('') + '</div>'}
        <p class="fa-status" role="status"></p>
        <div class="fa-form-footer"><button type="button" class="fa-btn" data-back ${stepIndex === 0 ? 'disabled' : ''}>← Back</button><button type="submit" class="fa-btn fa-btn-primary">${review ? 'Submit application ↗' : 'Continue →'}</button></div>
      </form></div>`;
    const form = card.querySelector('form');
    for (const field of step.fields.filter(field => field.choices)) form.elements[field.name].value = draft[field.name] || '';
    const status = card.querySelector('.fa-draft-status');
    function persist() { status.textContent = saveDraft(draft, stepIndex) ? 'Draft saved in this tab.' : 'Draft available while this page is open.'; }
    function storeInput(event) {
      const control = event.target;
      if (!control.name || busy) return;
      draft[control.name] = control.type === 'checkbox' ? control.checked : control.value;
      const count = form.querySelector(`[data-count="${control.name}"]`);
      if (count) count.textContent = control.value.length + '/' + control.maxLength;
      const error = document.getElementById('fa-' + control.name + '-error');
      if (error) { error.hidden = true; control.removeAttribute('aria-invalid'); }
      persist();
    }
    function navigate(index) { if (!busy) { stepIndex = index; saveDraft(draft, stepIndex); showStep(true); } }
    form.addEventListener('input', storeInput);
    form.addEventListener('change', storeInput);
    card.querySelectorAll('[data-step], [data-edit]').forEach(button => button.addEventListener('click', () => navigate(Number(button.dataset.step ?? button.dataset.edit))));
    form.querySelector('[data-back]').addEventListener('click', () => navigate(stepIndex - 1));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      const fields = review ? allFields : step.fields;
      const invalid = fields.find(field => fieldError(field, draft[field.name]));
      if (invalid) {
        if (review) navigate(STEPS.findIndex(item => item.fields.includes(invalid)));
        const input = document.getElementById('fa-' + invalid.name);
        const error = document.getElementById('fa-' + invalid.name + '-error');
        error.textContent = fieldError(invalid, draft[invalid.name]);
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
      if (!review) { navigate(stepIndex + 1); return; }
      if (!draft.consentShare) { setStatus(form, 'Please confirm consent before submitting.', true); form.elements.consentShare.focus(); return; }
      busy = true;
      card.querySelectorAll('button, input, select, textarea').forEach(control => control.disabled = true);
      setStatus(form, 'Submitting your application…');
      const details = Object.fromEntries(allFields.map(field => [field.name, String(draft[field.name] || '').trim()]));
      details.consentShare = true;
      try {
        const result = await api.submitMdiFundingApplication(details);
        clearDraft(ownerUid);
        if (currentUser?.uid === ownerUid && form.isConnected) render(result);
      } catch (error) {
        if (currentUser?.uid !== ownerUid || !form.isConnected) return;
        busy = false;
        showStep();
        setStatus(card.querySelector('form'), error.message || 'Could not submit. Your draft is saved in this tab. Please try again.', true);
      }
    });
    if (focus) card.querySelector('.fa-step-heading h3').focus({ preventScroll: true });
    if (focus && card.getBoundingClientRect().top < 100) card.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  showStep();
}

function statusCard(app) {
  const meet = app.meetAt ? `<div class="fa-meet"><span>YOUR SCREENING MEET</span><strong>${esc(when(app.meetAt))}</strong><small>India time</small>${app.meetLink ? `<a class="fa-btn fa-btn-primary" href="${esc(app.meetLink)}" target="_blank" rel="noopener noreferrer">Join the meet ↗</a>` : ''}</div>` : '';
  let body;
  if (preview) body = '<h3>Sample application submitted</h3><p>All form steps are complete. This preview did not submit anything to MDI.</p>';
  else if (app.status === 'awaiting_meet') body = `<h3>Application received</h3><p>Thanks${app.founderName ? ', ' + esc(app.founderName.split(' ')[0]) : ''}. We'll email <b>${esc(app.email)}</b> a date and video link for your screening meet. This page will show it too.</p>`;
  else if (app.status === 'meet_scheduled') body = `<h3>Your meet is booked</h3><p>Come ready with a short walkthrough of the problem, your traction and what you're raising.</p>${meet}`;
  else if (app.decision === 'selected') body = `<h3>You've been selected 🎉</h3><p>We'll introduce ${esc(app.startupName)} to VC firms that match your sector, stage and raise, and email you about each introduction.</p>`;
  else body = `<h3>Not selected this time</h3><p>Thank you for pitching. As promised, we're sharing a short profile of ${esc(app.startupName)} with the VC firms in our network, so it stays on their radar.</p>`;
  const note = app.decisionNote ? `<div class="fa-note"><span>NOTES FROM THE MEET</span><p>${esc(app.decisionNote)}</p></div>` : '';
  const summary = app.application ? `<dl class="fa-summary"><div><dt>Startup</dt><dd>${esc(app.application.startupName)}</dd></div><div><dt>Sector</dt><dd>${esc(app.application.sector)}</dd></div><div><dt>Raising</dt><dd>${esc((RANGES.find(r => r[0] === app.application.raiseRange) || [, app.application.raiseRange])[1])}</dd></div></dl>` : '';
  card.innerHTML = body + note + summary;
}

function render(app) {
  if (!app || app.status === 'none' || app.status === 'awaiting_payment') return payStep(currentUser, app || {});
  if (app.status === 'form_pending') return formStep(app);
  clearDraft(currentUser.uid);
  track(app.status);
  statusCard(app);
}

let currentUser = null;
if (preview) {
  const banner = document.createElement('p');
  banner.className = 'fa-preview-banner';
  banner.textContent = 'Local application preview · sample data · no payment or live submission';
  card.before(banner);
  currentUser = { uid: 'local-funding-preview' };
  render({ status: 'form_pending', startupName: 'Sample startup' });
} else if (!api) card.innerHTML = '<p class="fa-status is-error">Could not load the sign-in service. Check your connection and refresh the page.</p>';
else if (!api.firebaseConfigured) card.innerHTML = '<p class="fa-status is-error">Sign-in is not configured for this site yet.</p>';
else api.subscribeAuth(async user => {
  currentUser = user;
  if (!user) return signedOut();
  try { const app = await api.getMdiFundingApplication(); if (currentUser === user) render(app); }
  catch (error) {
    if (currentUser !== user) return;
    card.innerHTML = `<p class="fa-status is-error">${esc(error.message || 'Could not load your application.')}</p><button class="fa-btn" type="button" id="faRetry">Try again</button>`;
    document.getElementById('faRetry').addEventListener('click', () => location.reload());
  }
});
