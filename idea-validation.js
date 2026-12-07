import {
  firebaseConfigured, subscribeAuth, signOutUser, loadRazorpayCheckout,
  evaluateMdiIdea, listMdiIdeaValidations, createMdiIdeaCreditOrder, verifyMdiIdeaCreditPayment,
} from './firebase-client.js?v=20261126-1';

const $ = selector => document.querySelector(selector);
const FIELDS = ['title', 'oneLiner', 'stage', 'problem', 'problemExample', 'problemFrequency', 'currentWorkaround',
  'talkedToCustomers', 'interviewCount', 'interviewFindings', 'commitments', 'negativeSignals',
  'founderBackground', 'customerAccess', 'teamGaps', 'reachableCustomers', 'whyNow',
  'payer', 'price', 'unitCosts', 'competition', 'switchReason', 'unfairAdvantage', 'customer',
  'solution', 'builtSoFar', 'resources', 'notes'];

const form = $('#ideaForm');
const views = { form: $('#formView'), loading: $('#loadingView'), result: $('#resultView'), saved: $('#savedView') };
let user = null;
let reviews = [];
let allowance = { freeRemainingToday: null, credits: null, pack: { credits: 5, priceInr: 100 } };
let busy = false;

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const draftKey = () => 'mdi-idea-draft:' + (user?.uid || 'anon');

function show(view) {
  for (const [name, node] of Object.entries(views)) node.hidden = name !== view;
  const tab = view === 'saved' ? 'saved' : 'form';
  document.querySelectorAll('.iv-tab').forEach(button => {
    const active = button.dataset.view === tab;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
}

function say(node, message, error = false) {
  node.hidden = !message;
  node.textContent = message || '';
  node.classList.toggle('is-error', Boolean(error));
}

// ---------- Allowance and credit packs ----------

function renderAllowance() {
  const { freeRemainingToday: free, credits, pack } = allowance;
  const text = $('#allowanceText');
  if (free == null) { text.textContent = 'Checking your reviews…'; return; }
  const parts = [free > 0 ? `${free} free review${free === 1 ? '' : 's'} left today` : 'Today’s free review used'];
  parts.push(`${credits} paid review${credits === 1 ? '' : 's'}`);
  text.textContent = parts.join(' · ');
  const buy = $('#buyButton');
  buy.textContent = `Buy ${pack.credits} reviews · ₹${pack.priceInr}`;
  buy.hidden = false;
  buy.classList.toggle('primary', free === 0 && credits === 0);
}

function applyAllowance(data) {
  if (!data) return;
  for (const key of ['freeRemainingToday', 'credits', 'pack']) if (data[key] != null) allowance[key] = data[key];
  renderAllowance();
}

async function buyCredits() {
  const status = $('#buyStatus');
  const button = $('#buyButton');
  button.disabled = true;
  say(status, 'Opening secure Razorpay checkout…');
  try {
    const [order] = await Promise.all([createMdiIdeaCreditOrder(), loadRazorpayCheckout()]);
    const checkout = new window.Razorpay({
      key: order.keyId, order_id: order.orderId, amount: order.amount, currency: order.currency,
      name: 'MILLION DOLLAR IDEA', description: `${order.credits} idea validation reviews`,
      image: new URL('mdi-logo.svg', location.href).href, prefill: order.prefill, theme: { color: '#b9ff3b' },
      modal: { ondismiss: () => { button.disabled = false; say(status, 'Payment window closed. You have not been charged.'); } },
      handler: response => confirmPayment(order.orderId, response),
    });
    checkout.on('payment.failed', response => { button.disabled = false; say(status, response?.error?.description || 'The payment did not go through. You can try again.', true); });
    checkout.open();
  } catch (error) {
    button.disabled = false;
    say(status, error.message || 'Checkout could not start. Please try again.', true);
  }
}

async function confirmPayment(orderId, response = {}) {
  const status = $('#buyStatus');
  say(status, 'Payment received. Confirming with Razorpay…');
  const proof = { orderId, paymentId: response.razorpay_payment_id || '', signature: response.razorpay_signature || '' };
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const result = await verifyMdiIdeaCreditPayment(proof);
      applyAllowance(result);
      say(status, `Done. ${allowance.pack.credits} reviews added to your account.`);
      $('#buyButton').disabled = false;
      return;
    } catch (error) {
      if (error.status === 409 && attempt < 5) { await new Promise(resolve => setTimeout(resolve, 3000)); continue; }
      say(status, (error.message || 'We could not confirm the payment yet.') + ' If you were charged, your reviews will appear when you reload this page.', true);
      $('#buyButton').disabled = false;
      return;
    }
  }
}

// ---------- Form and draft ----------

function readForm() {
  const input = Object.fromEntries(FIELDS.map(key => [key, String(form.elements[key]?.value || '').trim()]));
  if (input.talkedToCustomers !== 'yes') { input.interviewCount = ''; input.interviewFindings = ''; }
  return input;
}

function fillForm(input = {}) {
  for (const key of FIELDS) {
    const field = form.elements[key];
    if (!field) continue;
    if (field instanceof RadioNodeList) for (const radio of field) radio.checked = radio.value === input[key];
    else field.value = input[key] || '';
  }
  syncTalked();
  updateCounts();
}

// Only ask for interview details once the founder says they've talked to customers.
function syncTalked() {
  $('#talkedDetail').hidden = form.elements.talkedToCustomers.value !== 'yes';
}

function saveDraft() {
  try { localStorage.setItem(draftKey(), JSON.stringify(readForm())); } catch { /* storage full or blocked */ }
}

function loadDraft() {
  try { fillForm(JSON.parse(localStorage.getItem(draftKey()) || '{}')); } catch { /* ignore a broken draft */ }
}

function updateCounts() {
  document.querySelectorAll('.iv-count').forEach(node => {
    const field = document.getElementById(node.dataset.for);
    const used = field.value.length;
    node.textContent = used > field.maxLength * 0.7 ? `${used} / ${field.maxLength}` : '';
  });
}

function validate(input) {
  form.querySelectorAll('[aria-invalid]').forEach(node => node.removeAttribute('aria-invalid'));
  if (!input.title) return ['title', 'Give your idea a name.'];
  if (input.problem.length < 20) return ['problem', 'Describe the problem in at least a sentence (20 characters or more).'];
  if (!input.talkedToCustomers) return ['talkedToCustomers', 'Tell us whether you’ve talked to potential customers yet.'];
  if (!input.customer) return ['customer', 'Describe your very first customer.'];
  return null;
}

async function submit(event) {
  event.preventDefault();
  if (busy) return;
  const input = readForm();
  const status = $('#formStatus');
  const problem = validate(input);
  if (problem) {
    const field = form.elements[problem[0]];
    const target = field instanceof RadioNodeList ? $('#talkedGroup') : field;
    target.setAttribute('aria-invalid', 'true');
    say(status, problem[1], true);
    (field instanceof RadioNodeList ? field[0] : field).focus();
    return;
  }
  if (allowance.freeRemainingToday === 0 && allowance.credits === 0) {
    say(status, `You’ve used today’s free review. Buy ${allowance.pack.credits} reviews for ₹${allowance.pack.priceInr}, or come back tomorrow. Your draft is saved.`, true);
    $('#buyButton').focus();
    return;
  }
  saveDraft();
  say(status, '');
  busy = true;
  show('loading');
  views.loading.scrollIntoView({ block: 'start', behavior: 'smooth' });
  try {
    const review = await evaluateMdiIdea(input);
    applyAllowance(review);
    reviews = [review, ...reviews.filter(item => item.id !== review.id)];
    renderSaved();
    try { localStorage.removeItem(draftKey()); } catch { /* ignore */ }
    renderResult(review);
  } catch (error) {
    show('form');
    const message = error.status === 402
      ? `You’ve used today’s free review. Buy ${allowance.pack.credits} reviews for ₹${allowance.pack.priceInr}, or come back tomorrow. Your draft is saved.`
      : `${error.message || 'The review could not be completed.'} Your draft is saved, so you can try again.`;
    say(status, message, true);
    if (error.status === 402) applyAllowance({ freeRemainingToday: 0, credits: 0 });
    status.scrollIntoView({ block: 'center' });
  } finally {
    busy = false;
  }
}

// ---------- Result ----------

const verdictClass = verdict => 'verdict-' + (['strong', 'promising', 'rethink'].includes(verdict) ? verdict : 'rethink');
const dateLabel = time => new Date(Number(time) || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

function experimentHtml(item, index) {
  // Reviews saved before the stricter format used { name, how, successSignal }.
  const rows = item.assumption
    ? [['Assumption', item.assumption], ['What to do', item.action], ['With whom', item.targetCustomer], ['Time', item.timeBox], ['Pass if', item.passCriterion, true]]
    : [['What to do', item.how], ['Pass if', item.successSignal, true]];
  const title = item.assumption ? `Test ${index + 1}` : (item.name || `Test ${index + 1}`);
  return `<article class="iv-experiment"><h4>${esc(title)}</h4><dl>${rows.map(([label, value, pass]) => `<dt>${label}</dt><dd${pass ? ' class="iv-pass"' : ''}>${esc(value)}</dd>`).join('')}</dl></article>`;
}

const TOPIC_LABELS = { market: 'Market size', customers: 'Customers', competitors: 'Competitors', prices: 'Prices', timing: 'Why now' };

// Turn [S1] citations into links to the source list below.
const cite = text => esc(text).replace(/\[(S\d+(?:,\s*S\d+)*)\]/g, (_, ids) => ids.split(/,\s*/).map(id => `<a class="iv-cite" href="#src-${id}">${id}</a>`).join(''));

function researchHtml(research) {
  if (!research) return '';
  if (research.status !== 'done' || !research.findings?.length) {
    return `<section class="iv-section"><h3>Market research</h3><p class="iv-empty">We couldn’t find reliable public sources for this market, so the scores use only your answers.</p></section>`;
  }
  const byTopic = Object.keys(TOPIC_LABELS).map(topic => [topic, research.findings.filter(item => item.topic === topic)]).filter(([, items]) => items.length);
  return `<section class="iv-section" id="research"><h3>Market research</h3>
    <p class="iv-research-note">Public information found on Google${research.retrievedAt ? ' on ' + esc(dateLabel(research.retrievedAt)) : ''}. It informs the market, money and competition scores, but never counts as proof that customers want your idea.</p>
    <div class="iv-research">${byTopic.map(([topic, items]) => `<div class="iv-research-group"><h4>${TOPIC_LABELS[topic]}</h4><ul>${items.map(item => `<li>${esc(item.fact)} ${item.sources.map(id => `<a class="iv-cite" href="#src-${esc(id)}">${esc(id)}</a>`).join('')}</li>`).join('')}</ul></div>`).join('')}</div>
    <ol class="iv-sources">${research.sources.map(source => `<li id="src-${esc(source.id)}"><span>${esc(source.id)}</span><a href="${esc(source.url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(source.title || source.domain)} ↗</a></li>`).join('')}</ol>
    ${research.queries?.length ? `<p class="iv-queries">Searched for: ${research.queries.map(query => `“${esc(query)}”`).join(', ')}</p>` : ''}
    ${research.searchSuggestions ? `<iframe class="iv-suggestions" title="Google search suggestions" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc="${esc(research.searchSuggestions)}"></iframe>` : ''}
  </section>`;
}

function renderResult(review) {
  const result = review.result || {};
  const metrics = result.metrics || [];
  const capped = metrics.filter(metric => metric.modelScore != null && metric.modelScore !== metric.score);
  views.result.innerHTML = `
    <div class="iv-score">
      <div class="iv-score-number ${verdictClass(result.verdict)}" aria-label="Score ${result.overall} out of 100"><span>${esc(result.overall)}<small>/ 100</small></span></div>
      <div><span class="label">${esc(review.input?.title || 'Your idea')}</span><h2 id="resultTitle" tabindex="-1" class="${verdictClass(result.verdict)}">${esc(result.verdictLabel || result.verdict)}</h2><p>${esc(result.verdictMeaning)}</p></div>
    </div>
    <p class="iv-summary">${esc(result.summary)}</p>
    ${(result.rulesApplied || []).length ? `<div class="iv-rules"><strong>MDI rules applied</strong><ul>${result.rulesApplied.map(rule => `<li>${esc(rule.detail)}</li>`).join('')}</ul></div>` : ''}
    ${(result.warnings || []).length ? `<div class="iv-rules"><strong>Watch out</strong><ul>${result.warnings.map(item => `<li>${esc(item)}</li>`).join('')}</ul></div>` : ''}
    ${(result.boosts || []).length ? `<section class="iv-section"><h3>How to raise your score</h3><div class="iv-boosts">${result.boosts.map((boost, index) => `<div class="iv-boost${index === 0 && review.input?.talkedToCustomers === 'no' ? ' is-primary' : ''}"><b>+${esc(boost.points)}</b><strong>${esc(boost.metric)}: ${esc(boost.from)} → ${esc(boost.to)}</strong><p>${esc(boost.tip)}</p></div>`).join('')}</div></section>` : ''}
    <section class="iv-section"><h3>The eight scores</h3>
      ${metrics.map(metric => `<div class="iv-metric">
        <div class="iv-metric-head"><strong>${esc(metric.name)}</strong><span>${Math.round(metric.weight * 100)}% of total · <b>${esc(metric.score)}/10</b></span></div>
        <div class="iv-bar" aria-hidden="true"><i style="width:${Math.max(0, Math.min(10, Number(metric.score) || 0)) * 10}%"></i></div>
        ${capped.includes(metric) ? `<p class="iv-capped">Capped from ${esc(metric.modelScore)} by an MDI rule.</p>` : ''}
        <p>${cite(metric.reason)}</p>
        <p><b>To raise it:</b> ${esc(metric.improve)}</p>
      </div>`).join('')}
      ${result.calculation ? `<p class="iv-calc">${esc(result.calculation)}</p>` : ''}
    </section>
    ${researchHtml(review.research)}
    <section class="iv-section"><h3>Biggest risks</h3><ol class="iv-list">${(result.risks || []).map(item => `<li>${esc(item)}</li>`).join('')}</ol></section>
    <section class="iv-section"><h3>Three tests to run next</h3><div class="iv-experiments">${(result.experiments || []).map(experimentHtml).join('')}</div></section>
    ${(result.questions || []).length ? `<section class="iv-section"><h3>Questions to answer</h3><ul class="iv-list">${result.questions.map(item => `<li>${esc(item)}</li>`).join('')}</ul></section>` : ''}
    <div class="iv-result-actions"><button class="button primary" type="button" data-action="revise">Edit and review again</button><button class="button" type="button" data-action="new">Start a new idea</button></div>
    <p class="iv-meta">Reviewed ${esc(dateLabel(review.createdAt))} · rubric ${esc(review.rubricVersion || result.rubricVersion || '')}${review.model ? ' · ' + esc(review.model) : ''}</p>`;
  views.result.dataset.reviewId = review.id || '';
  show('result');
  views.result.scrollIntoView({ block: 'start', behavior: 'smooth' });
  $('#resultTitle').focus({ preventScroll: true });
}

views.result.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (!action) return;
  const review = reviews.find(item => item.id === views.result.dataset.reviewId);
  fillForm(action === 'revise' ? review?.input || {} : {});
  saveDraft();
  say($('#formStatus'), '');
  show('form');
  form.elements.title.focus();
});

// ---------- Saved reviews ----------

function renderSaved() {
  $('#savedCount').textContent = reviews.length ? `(${reviews.length})` : '';
  const list = $('#savedList');
  if (!reviews.length) {
    list.innerHTML = '<p class="iv-empty">No reviews yet. Your reviewed ideas will appear here.</p>';
    return;
  }
  list.innerHTML = reviews.map(review => `<button type="button" class="iv-saved-item" data-id="${esc(review.id)}">
      <strong>${esc(review.input?.title || 'Untitled idea')}</strong>
      <span class="iv-saved-score ${verdictClass(review.result?.verdict)}">${esc(review.result?.overall)}<small>${esc(review.result?.verdictLabel || review.result?.verdict || '')}</small></span>
      <small>${esc(dateLabel(review.createdAt))}</small>
    </button>`).join('');
}

$('#savedList').addEventListener('click', event => {
  const id = event.target.closest('[data-id]')?.dataset.id;
  const review = reviews.find(item => item.id === id);
  if (review) renderResult(review);
});

async function loadReviews() {
  try {
    const data = await listMdiIdeaValidations();
    reviews = Array.isArray(data.reviews) ? data.reviews : [];
    applyAllowance(data);
    renderSaved();
  } catch (error) {
    $('#allowanceText').textContent = error.message || 'Your reviews could not be loaded.';
    renderSaved();
  }
}

// ---------- Wiring ----------

document.querySelectorAll('.iv-tab').forEach(button => button.addEventListener('click', () => {
  if (busy) return;
  show(button.dataset.view === 'saved' ? 'saved' : 'form');
}));
form.addEventListener('submit', submit);
let draftTimer;
form.addEventListener('change', event => { if (event.target.name === 'talkedToCustomers') { syncTalked(); $('#talkedGroup').removeAttribute('aria-invalid'); } });
form.addEventListener('input', () => { updateCounts(); clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 400); });
$('#buyButton').addEventListener('click', buyCredits);
$('#signOutButton').addEventListener('click', async () => { await signOutUser().catch(() => {}); location.replace('login.html'); });

if (!firebaseConfigured) $('#allowanceText').textContent = 'Sign-in is temporarily unavailable.';
else subscribeAuth(signedIn => {
  if (!signedIn) { location.replace('login.html?next=idea-validation.html'); return; }
  user = signedIn;
  $('#sideName').textContent = user.displayName || 'Signed in';
  $('#sideEmail').textContent = user.email || 'MDI account';
  loadDraft();
  loadReviews();
});
