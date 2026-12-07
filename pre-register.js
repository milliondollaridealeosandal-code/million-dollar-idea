import { firebaseConfigured, subscribeAuth, loadRazorpayCheckout, getMdiEarlyAccessStatus, createMdiEarlyAccessOrder, verifyMdiEarlyAccessPayment } from './firebase-client.js?v=20261121-1';

const card = document.getElementById('preCard');
const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FEATURES = [
  ['founder-connect', 'Founder Connect', 'Find co-founders and early team members'],
  ['team-applications', 'Team applications', 'Let people apply to join your startup'],
  ['workspace', 'Startup workspace', 'Tasks, projects, pages and meetings'],
  ['messaging', 'Team messaging', 'Chat with your team and founders'],
  ['events-mentoring', 'Events & mentoring', 'Workshops, meetups and demo days'],
  ['mentor-sessions', '1:1 mentor sessions', 'Time with experienced founders'],
  ['mvp-support', 'MVP build support', 'Help turning the idea into a product'],
  ['funding-resources', 'Funding resources', 'Pitch prep and investor intros'],
];
const OPTIONAL = [['notion-workspace', 'Notion workspace templates'], ['coworking-space', 'Co-working space access']];
const STAGES = [['idea', 'I have an idea'], ['building', 'Building the product'], ['launched', 'Launched with users']];

function signedOut() {
  card.innerHTML = `<div class="pre-signin"><div class="pre-signin-copy"><span class="pre-signin-kicker"><i></i> STEP 1 OF 3</span><h2>Sign in to pre-register</h2><p>Your 20% discount is saved to your MDI account, so sign in or create a free account first.</p><div class="pre-signin-actions"><a class="pre-primary" href="login.html?next=${encodeURIComponent('pre-register.html')}">Sign in ↗</a><a class="pre-secondary" href="signup.html?next=${encodeURIComponent('pre-register.html')}">Create free account</a></div></div><ol class="pre-steps"><li class="is-now"><b>1</b><span><strong>Sign in</strong>Or create a free account</span></li><li><b>2</b><span><strong>Tell us about your startup</strong>A short form, about a minute</span></li><li><b>3</b><span><strong>Pay ₹2</strong>Your 20% off is locked in</span></li></ol></div>`;
}

function done(status) {
  card.innerHTML = `<div class="pre-done"><span class="pre-done-mark" aria-hidden="true">✓</span><h2>You're pre-registered</h2><p>20% off your first MDI subscription is saved to <b>${esc(status.email || 'your account')}</b>. We'll email you as soon as plans open.</p>${status.paidAt ? `<small>Confirmed ${esc(new Date(status.paidAt).toLocaleDateString(undefined, { dateStyle: 'long' }))}</small>` : ''}<div class="pre-done-actions"><a class="pre-primary" href="events.html">Explore MDI events ↗</a><a class="pre-secondary" href="founder-connect.html">Visit Founder Connect</a></div></div>`;
}

function form(user) {
  card.innerHTML = `<form id="preForm" class="pre-form" novalidate>
    <div class="pre-form-head"><h2>Reserve your 20% off</h2><span class="pre-price">₹2</span></div>
    <div class="pre-grid">
      <label>Full name<input name="name" required minlength="2" maxlength="100" autocomplete="name" value="${esc(user.displayName || '')}"></label>
      <label>Email<input name="email" type="email" required maxlength="254" autocomplete="email" value="${esc(user.email || '')}"></label>
      <label>Phone number<input name="phone" type="tel" required maxlength="24" autocomplete="tel" placeholder="+91 98765 43210"></label>
      <label>What is your startup about?<input name="startupCategory" required maxlength="60" placeholder="e.g. EdTech, D2C, SaaS for clinics"></label>
    </div>
    <fieldset class="pre-stage"><legend>Where are you right now?</legend>${STAGES.map(([value, label], index) => `<label><input type="radio" name="stage" value="${value}" ${index === 0 ? 'checked' : ''}><span>${label}</span></label>`).join('')}</fieldset>
    <fieldset class="pre-features"><legend>Which MDI features do you want most? <span>Pick at least one</span></legend>${FEATURES.map(([value, label, hint]) => `<label><input type="checkbox" name="features" value="${value}"><span><strong>${label}</strong><small>${hint}</small></span></label>`).join('')}</fieldset>
    <fieldset class="pre-optional"><legend>Also interested in <span>(optional)</span></legend>${OPTIONAL.map(([value, label]) => `<label><input type="checkbox" name="optionalFeatures" value="${value}"><span>${label}</span></label>`).join('')}</fieldset>
    <label class="pre-wide">Anything else you'd want from MDI? <span class="pre-optional-tag">(optional)</span><textarea name="extraFeatures" maxlength="1600" rows="3"></textarea></label>
    <button class="pre-primary pre-submit" type="submit">Pay ₹2 &amp; lock in 20% off</button>
    <p class="pre-status" id="preStatus" role="status" aria-live="polite"></p>
  </form>`;
  const formNode = document.getElementById('preForm');
  formNode.addEventListener('submit', event => { event.preventDefault(); submit(formNode); });
}

function problem(f) {
  if (f.elements.name.value.trim().length < 2) return ['Enter your full name.', 'name'];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.elements.email.value.trim())) return ['Enter a valid email address.', 'email'];
  if (!/^\+?[0-9 ().-]{8,24}$/.test(f.elements.phone.value.trim())) return ['Enter a valid phone number.', 'phone'];
  if (!f.elements.startupCategory.value.trim()) return ['Tell us what your startup is about.', 'startupCategory'];
  if (!f.querySelector('input[name="features"]:checked')) return ['Pick at least one MDI feature.', null];
  return null;
}

async function submit(f) {
  const status = document.getElementById('preStatus');
  const button = f.querySelector('.pre-submit');
  const fail = message => { status.textContent = message; status.classList.add('is-error'); button.disabled = false; };
  status.classList.remove('is-error');
  const issue = problem(f);
  if (issue) { fail(issue[0]); if (issue[1]) f.elements[issue[1]].focus(); return; }
  const data = new FormData(f);
  const details = { name: data.get('name').trim(), email: data.get('email').trim(), phone: data.get('phone').trim(), startupCategory: data.get('startupCategory').trim(), stage: data.get('stage'), features: data.getAll('features'), optionalFeatures: data.getAll('optionalFeatures'), extraFeatures: String(data.get('extraFeatures') || '').trim() };
  button.disabled = true;
  status.textContent = 'Opening secure Razorpay checkout…';
  try {
    const [order] = await Promise.all([createMdiEarlyAccessOrder(details), loadRazorpayCheckout()]);
    const checkout = new window.Razorpay({
      key: order.keyId, order_id: order.orderId, amount: order.amount, currency: order.currency,
      name: 'MILLION DOLLAR IDEA', description: 'Early access · 20% off your first subscription',
      image: new URL('mdi-logo.svg', location.href).href, prefill: { name: order.name, email: order.email, contact: details.phone }, theme: { color: '#b9ff3b' },
      modal: { ondismiss: () => fail('Payment window closed. You have not been charged.') },
      handler: async response => {
        status.textContent = 'Payment received. Confirming with Razorpay…';
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            await verifyMdiEarlyAccessPayment({ registrationId: order.registrationId, orderId: response.razorpay_order_id, paymentId: response.razorpay_payment_id, signature: response.razorpay_signature });
            done({ email: details.email, paidAt: Date.now() });
            return;
          } catch (error) {
            if (error.status === 409 && attempt < 4) { await new Promise(resolve => setTimeout(resolve, 3000)); continue; }
            fail(error.message);
            return;
          }
        }
      },
    });
    checkout.on('payment.failed', response => fail(response?.error?.description || 'The payment did not go through. You can try again.'));
    checkout.open();
  } catch (error) { fail(error.message || 'Pre-registration could not start.'); }
}

if (!firebaseConfigured) card.innerHTML = '<p class="pre-status is-error">Sign-in is not configured for this site yet.</p>';
else subscribeAuth(async user => {
  if (!user) { signedOut(); return; }
  try {
    const status = await getMdiEarlyAccessStatus();
    if (status.status === 'paid') done(status); else form(user);
  } catch {
    form(user);
  }
});
