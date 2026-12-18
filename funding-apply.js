import {
  firebaseConfigured, subscribeAuth, loadRazorpayCheckout,
  getMdiFundingApplication, createMdiFundingApplicationOrder, verifyMdiFundingApplicationPayment, submitMdiFundingApplication,
} from './firebase-client.js?v=20261218-1';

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
      <label>Phone<input name="phone" type="tel" autocomplete="tel" required maxlength="24" placeholder="+91 98765 43210" /></label>
      <label>Startup name<input name="startupName" required maxlength="120" value="${esc(saved.startupName || '')}" /></label>
    </div>
    <label class="fa-check"><input type="checkbox" name="acceptFee" required /> <span>I understand the ₹500 application fee is <b>non-refundable</b>, and that MDI introduces startups to VC firms but does not guarantee funding.</span></label>
    <button class="fa-btn fa-btn-primary" type="submit">Pay ₹500 with Razorpay ↗</button>
    <p class="fa-status" role="status"></p>
  </form>`;
  const form = card.querySelector('form');
  form.addEventListener('submit', event => { event.preventDefault(); pay(form); });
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
    const [order] = await Promise.all([createMdiFundingApplicationOrder(details), loadRazorpayCheckout()]);
    const checkout = new window.Razorpay({
      key: order.keyId, order_id: order.orderId, amount: order.amount, currency: order.currency,
      name: 'MILLION DOLLAR IDEA', description: 'MDI Funding application fee (non-refundable)',
      image: new URL('mdi-logo.svg', location.href).href, prefill: { name: order.founderName, email: order.email, contact: details.phone }, theme: { color: '#b9ff3b' },
      modal: { ondismiss: () => fail('Payment window closed. You have not been charged.') },
      handler: async response => {
        setStatus(form, 'Payment received. Confirming with Razorpay…');
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            const result = await verifyMdiFundingApplicationPayment({ orderId: response.razorpay_order_id, paymentId: response.razorpay_payment_id, signature: response.razorpay_signature });
            render(result);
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

function formStep(app) {
  track('form_pending');
  card.innerHTML = `<form class="fa-form" novalidate>
    <p class="fa-ok">✓ ₹500 fee paid${app.paidAt ? ' on ' + esc(new Date(app.paidAt).toLocaleDateString('en-IN')) : ''}</p>
    <h3>Step 2 · Tell us about ${esc(app.startupName || 'your startup')}</h3>
    <div class="fa-grid">
      <label>Startup name<input name="startupName" required maxlength="120" value="${esc(app.startupName || '')}" /></label>
      <label>City<input name="city" maxlength="80" placeholder="e.g. Hyderabad" /></label>
      <label class="fa-wide">One line about what you do<input name="oneLiner" required maxlength="160" placeholder="We help ___ do ___ by ___" /></label>
      <label>Sector<select name="sector" required>${options(SECTORS, 'Choose a sector')}</select></label>
      <label>Stage<select name="stage" required>${options(STAGES, 'Choose a stage')}</select></label>
      <label>How much are you raising?<select name="raiseRange" required>${options(RANGES, 'Choose a range')}</select></label>
      <label>Pitch deck link <small>(optional)</small><input name="deckUrl" type="url" inputmode="url" placeholder="https://" maxlength="500" /></label>
      <label class="fa-wide">The problem you solve<textarea name="problem" required maxlength="800" rows="3"></textarea></label>
      <label class="fa-wide">Traction so far <small>(users, revenue, pilots, waitlist)</small><textarea name="traction" maxlength="800" rows="3"></textarea></label>
      <label class="fa-wide">Your team<textarea name="team" required maxlength="800" rows="3" placeholder="Who's building this and why you"></textarea></label>
      <label class="fa-wide">How you'll use the funds<textarea name="useOfFunds" required maxlength="800" rows="3"></textarea></label>
      <label class="fa-wide">Website <small>(optional)</small><input name="websiteUrl" type="url" inputmode="url" placeholder="https://" maxlength="500" /></label>
    </div>
    <label class="fa-check"><input type="checkbox" name="consentShare" required /> <span>I agree that MDI may share my startup's profile from this form with VC firms: directly if we're selected, and as a short profile to the VC firms in MDI's network if we're not.</span></label>
    <button class="fa-btn fa-btn-primary" type="submit">Submit application ↗</button>
    <p class="fa-status" role="status"></p>
  </form>`;
  const form = card.querySelector('form');
  form.addEventListener('submit', event => { event.preventDefault(); submit(form); });
}

async function submit(form) {
  const button = form.querySelector('button');
  const data = new FormData(form);
  const value = name => String(data.get(name) || '').trim();
  const details = {
    startupName: value('startupName'), city: value('city'), oneLiner: value('oneLiner'), sector: value('sector'), stage: value('stage'),
    raiseRange: value('raiseRange'), deckUrl: value('deckUrl'), problem: value('problem'), traction: value('traction'), team: value('team'),
    useOfFunds: value('useOfFunds'), websiteUrl: value('websiteUrl'), consentShare: data.get('consentShare') === 'on',
  };
  const fail = (message, field) => { setStatus(form, message, true); button.disabled = false; if (field) form.elements[field]?.focus(); };
  if (details.startupName.length < 2) return fail('Add your startup name.', 'startupName');
  if (details.oneLiner.length < 10) return fail('Add a one-line description (at least 10 characters).', 'oneLiner');
  if (!details.sector) return fail('Choose your sector.', 'sector');
  if (!details.stage) return fail('Choose your stage.', 'stage');
  if (!details.raiseRange) return fail('Choose how much you are raising.', 'raiseRange');
  if (details.deckUrl && !details.deckUrl.startsWith('https://')) return fail('The deck link must start with https://', 'deckUrl');
  if (details.problem.length < 30) return fail('Describe the problem in a little more detail (30+ characters).', 'problem');
  if (details.team.length < 20) return fail('Tell us a little more about your team (20+ characters).', 'team');
  if (details.useOfFunds.length < 20) return fail('Tell us how you will use the funds (20+ characters).', 'useOfFunds');
  if (details.websiteUrl && !details.websiteUrl.startsWith('https://')) return fail('The website link must start with https://', 'websiteUrl');
  if (!details.consentShare) return fail('Tick the box so we can share your profile with VC firms.', 'consentShare');
  button.disabled = true;
  setStatus(form, 'Submitting your application…');
  try { render(await submitMdiFundingApplication(details)); }
  catch (error) { fail(error.message || 'Could not submit. Your answers are still here; please try again.'); }
}

function statusCard(app) {
  const meet = app.meetAt ? `<div class="fa-meet"><span>YOUR SCREENING MEET</span><strong>${esc(when(app.meetAt))}</strong><small>India time</small>${app.meetLink ? `<a class="fa-btn fa-btn-primary" href="${esc(app.meetLink)}" target="_blank" rel="noopener noreferrer">Join the meet ↗</a>` : ''}</div>` : '';
  let body;
  if (app.status === 'awaiting_meet') body = `<h3>Application received</h3><p>Thanks${app.founderName ? ', ' + esc(app.founderName.split(' ')[0]) : ''}. We'll email <b>${esc(app.email)}</b> a date and video link for your screening meet. This page will show it too.</p>`;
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
  track(app.status);
  statusCard(app);
}

let currentUser = null;
if (!firebaseConfigured) card.innerHTML = '<p class="fa-status is-error">Sign-in is not configured for this site yet.</p>';
else subscribeAuth(async user => {
  currentUser = user;
  if (!user) return signedOut();
  try { render(await getMdiFundingApplication()); }
  catch (error) {
    card.innerHTML = `<p class="fa-status is-error">${esc(error.message || 'Could not load your application.')}</p><button class="fa-btn" type="button" id="faRetry">Try again</button>`;
    document.getElementById('faRetry').addEventListener('click', () => location.reload());
  }
});
