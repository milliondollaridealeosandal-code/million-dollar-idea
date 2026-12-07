const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function applyLivePlanCatalog(catalog) {
  for (const button of document.querySelectorAll('.pricing-grid .plan-link[data-plan]')) {
    const code = button.dataset.plan;
    const plan = catalog?.[code];
    if (!plan) continue;
    const card = button.closest('.price-card');
    if (!card) continue;
    const price = Math.max(0, Number(plan.priceInr) || 0);
    const displayPrice = `₹${price.toLocaleString('en-IN')}`;
    card.querySelector('.plan-summary')?.replaceChildren(document.createTextNode(plan.summary || ''));
    const amount = card.querySelector('.plan-price > span');
    if (amount) amount.textContent = displayPrice;
    const period = card.querySelector('.plan-price > small');
    if (period) period.textContent = plan.billing === 'once' ? 'one time · per founder' : '/ month per team';
    const benefits = card.querySelector('.price-features, ul');
    if (benefits && typeof plan.features === 'string') {
      benefits.replaceChildren(...plan.features.split(/\r?\n/).filter(Boolean).slice(0, 12).map(feature => {
        const item = document.createElement('li'); item.textContent = feature; return item;
      }));
    }
    const daily = card.querySelector('.plan-daily-equivalent');
    if (daily) {
      daily.hidden = plan.billing !== 'monthly';
      if (plan.billing === 'monthly') {
        daily.querySelector('strong').textContent = `About ₹${Math.round(price / 30).toLocaleString('en-IN')}/day for the team`;
        daily.querySelector('small').textContent = `30-day equivalent · ₹${price.toLocaleString('en-IN')} monthly price`;
      }
    }
    button.disabled = plan.enabled === false;
    button.setAttribute('aria-disabled', String(button.disabled));
    const label = [...button.childNodes].find(node => node.nodeType === Node.TEXT_NODE);
    if (label) label.textContent = button.disabled ? 'Currently unavailable ' : `Choose ${button.dataset.planName || plan.name} `;
    card.classList.toggle('is-unavailable', button.disabled);
  }
}

function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-razorpay-checkout]');
    if (existing) {
      existing.addEventListener('load', resolve, { once: true });
      existing.addEventListener('error', reject, { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.dataset.razorpayCheckout = 'true';
    script.onload = resolve;
    script.onerror = () => reject(new Error('Razorpay checkout could not load. Check your connection and retry.'));
    document.head.append(script);
  });
}

import('./firebase-client.js?v=20261025-2').then(({ subscribePlanCatalog }) => {
  subscribePlanCatalog(applyLivePlanCatalog, error => console.warn('The live MDI pricing catalog could not be loaded.', error));
}).catch(error => console.warn('The live MDI pricing catalog is unavailable.', error));

const animatedHeadings = [...document.querySelectorAll('h2, h3')];
animatedHeadings.forEach((heading) => {
  heading.classList.add('heading-reveal');
  const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);
  textNodes.forEach((node) => {
    if (!node.textContent.trim()) return;
    const fragment = document.createDocumentFragment();
    node.textContent.split(/(\s+)/).forEach((piece) => {
      if (/\s+/.test(piece)) fragment.appendChild(document.createTextNode(piece));
      else if (piece) {
        const word = document.createElement('span');
        word.className = 'heading-word';
        word.style.setProperty('--word-index', fragment.childNodes.length);
        word.textContent = piece;
        fragment.appendChild(word);
      }
    });
    node.parentNode.replaceChild(fragment, node);
  });
});

document.querySelectorAll('[data-scroll-to]').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelector(button.dataset.scrollTo)?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
  });
});

const teamPlanDialog = document.querySelector('#teamPlanDialog');
if (teamPlanDialog) {
  const closeButton = teamPlanDialog.querySelector('.team-dialog-close');
  const summary = teamPlanDialog.querySelector('#teamPlanSummary');
  const founderChoices = teamPlanDialog.querySelector('#founderTeamChoices');
  const contributorChoices = teamPlanDialog.querySelector('#contributorTeamChoices');
  const starterFounderState = teamPlanDialog.querySelector('#starterFounderState');
  const starterContributorState = teamPlanDialog.querySelector('#starterContributorState');
  const note = teamPlanDialog.querySelector('#teamPlanNote');
  const couponForm = teamPlanDialog.querySelector('#planCouponForm');
  const couponInput = teamPlanDialog.querySelector('#planCouponCode');
  const couponButton = teamPlanDialog.querySelector('#applyPlanCoupon');
  const couponStatus = teamPlanDialog.querySelector('#planCouponStatus');
  const checkoutPanel = teamPlanDialog.querySelector('#razorpayCheckoutPanel');
  const checkoutButton = teamPlanDialog.querySelector('#razorpayCheckoutButton');
  const checkoutAmount = teamPlanDialog.querySelector('#razorpayCheckoutAmount');
  const checkoutStatus = teamPlanDialog.querySelector('#razorpayCheckoutStatus');
  const creationStatus = teamPlanDialog.querySelector('#teamCreationStatus');
  const teamStartupCodeRow = teamPlanDialog.querySelector('#teamStartupCodeRow');
  const teamStartupCodeText = teamPlanDialog.querySelector('#teamStartupCodeText');
  const inviteInput = teamPlanDialog.querySelector('#teamInviteUsername');
  const inviteButton = teamPlanDialog.querySelector('#sendTeamInviteButton');
  let selectedTeamPlan = null;
  let selectedTeamId = null;
  let selectedIsFounder = false;
  let selectedProfile = null;
  let selectedUser = null;
  let selectedPlanIsLive = false;
  const planNames = { starter: 'Starter', builder: 'Builder', 'builder-pro': 'Builder Pro', startup: 'Startup', 'startup-pro': 'Startup Pro' };
  function showTeamCode(team) {
    const code = team?.startupCode || '';
    teamStartupCodeRow.hidden = !code;
    teamStartupCodeText.textContent = code;
  }
  async function ensureFounderTeam() {
    const { createTeam } = await import('./firebase-client.js?v=20261025-2');
    const result = await createTeam(selectedTeamPlan.plan);
    selectedTeamId = result.team.id;
    showTeamCode(result.team);
    creationStatus.textContent = `${result.team.name} is active. Your team code is ready to share.`;
    creationStatus.classList.remove('is-error');
    return result.team;
  }
  document.querySelectorAll('.pricing-grid [data-plan]').forEach((button) => {
    button.addEventListener('click', async () => {
      const { plan, planName, teamMin, teamMax } = button.dataset;
      selectedTeamPlan = { plan, planName, teamMin, teamMax };
      selectedTeamId = null;
      teamStartupCodeRow.hidden = true;
      teamStartupCodeText.textContent = '';
      selectedIsFounder = false;
      selectedPlanIsLive = false;
      couponInput.value = '';
      couponInput.disabled = false;
      couponButton.disabled = false;
      couponStatus.textContent = '';
      couponStatus.classList.remove('is-error');
      checkoutPanel.hidden = true;
      checkoutButton.disabled = false;
      checkoutButton.hidden = false;
      checkoutStatus.textContent = '';
      checkoutStatus.classList.remove('is-error');
      couponForm.hidden = false;
      founderChoices.hidden = true;
      contributorChoices.hidden = true;
      starterFounderState.hidden = true;
      starterContributorState.hidden = true;
      note.hidden = true;
      if (creationStatus) {
        creationStatus.textContent = 'Checking for your existing team…';
        creationStatus.classList.remove('is-error');
      }
      inviteInput.disabled = false;
      inviteButton.disabled = false;
      teamPlanDialog.querySelector('#teamInviteStatus').textContent = '';
      let firebase;
      try {
        firebase = await import('./firebase-client.js?v=20261025-2');
        await firebase.authStateReady;
      } catch {
        location.assign(`login.html?next=index.html&plan=${encodeURIComponent(plan)}`);
        return;
      }
      const user = firebase.auth?.currentUser;
      if (!user) {
        location.assign(`login.html?next=index.html&plan=${encodeURIComponent(plan)}`);
        return;
      }
      let profile;
      try {
        profile = await firebase.getFounderProfile(user);
      } catch (error) {
        if (error.status === 404) {
          location.assign(`onboarding.html?next=index.html&plan=${encodeURIComponent(plan)}`);
          return;
        }
        couponForm.hidden = true;
        summary.textContent = error.message || 'We could not check your founder profile. Try again shortly.';
        founderChoices.hidden = true;
        contributorChoices.hidden = true;
        starterFounderState.hidden = true;
        starterContributorState.hidden = true;
        teamPlanDialog.showModal();
        return;
      }

      const isFounder = profile.isFounder === true || profile.isFounder === 'true';
      selectedIsFounder = isFounder;
      selectedProfile = profile;
      selectedUser = user;
      const isStarter = plan === 'starter';
      checkoutPanel.hidden = !isFounder || isStarter;
      const planCard = [...document.querySelectorAll('.pricing-grid [data-plan]')].find(item => item.dataset.plan === plan)?.closest('.price-card');
      const displayedPrice = planCard?.querySelector('.plan-price > span')?.textContent?.trim() || 'Monthly price shown';
      checkoutAmount.textContent = `${displayedPrice}/month · recurring team billing`;
      summary.textContent = isStarter
        ? 'Starter is only available to people with a founder profile.'
        : `${planName} supports ${teamMin}–${teamMax} people total, including the founder. Only founders can activate team plans.`;
      founderChoices.hidden = true;
      contributorChoices.hidden = true;
      starterFounderState.hidden = true;
      starterContributorState.hidden = true;
      starterFounderState.textContent = 'Starter is active. Team setup is available with a team plan.';
      starterContributorState.textContent = 'Your profile is set as a contributor, so Starter checkout is unavailable. You can join a founder’s team through Founder Connect.';
      note.hidden = true;
      if (isStarter && !isFounder) {
        couponForm.hidden = true;
        starterContributorState.hidden = false;
        note.hidden = false;
        note.textContent = 'Starter is available only to founders. Choose a team plan to continue as a contributor.';
      }
      let activePlan = null;
      try {
        const token = await user.getIdTokenResult(true);
        if (token.claims.mdiPaidMember === true && (!Number(token.claims.mdiPaidUntil) || Number(token.claims.mdiPaidUntil) > Date.now())) {
          activePlan = token.claims.mdiPaidPlan;
          selectedPlanIsLive = token.claims.mdiPaidPlan === plan;
        }
      } catch {}
      if (isFounder && !isStarter && !selectedPlanIsLive) {
        try {
          const { getMdiRazorpayReadiness } = await import('./firebase-client.js?v=20261025-3');
          const readiness = await getMdiRazorpayReadiness();
          if (readiness.configured === false) {
            checkoutButton.hidden = true;
            checkoutStatus.textContent = 'Online checkout is being configured. You can still apply a valid MDI coupon below.';
          }
        } catch {}
      }
      summary.textContent = selectedPlanIsLive
        ? `${planName} is active on your MDI account. Create your startup team or invite a teammate.`
        : `${planName} supports ${teamMin}–${teamMax} people total, including the founder. Only founders can activate team plans.`;
      const planOrder = ['starter', 'builder', 'builder-pro', 'startup', 'startup-pro'];
      if (planOrder.indexOf(activePlan) >= 0 && planOrder.indexOf(plan) <= planOrder.indexOf(activePlan)) {
        checkoutPanel.hidden = true;
        couponForm.hidden = true;
        founderChoices.hidden = true;
        contributorChoices.hidden = true;
        starterFounderState.hidden = true;
        starterContributorState.hidden = true;
        couponStatus.textContent = activePlan === plan
          ? `${planName} is already active on your account.`
          : `Your ${planNames[activePlan] || activePlan} plan is higher. MDI plans can only be upgraded, not downgraded.`;
        note.hidden = false;
        if (activePlan !== plan) {
          note.textContent = 'Choose your current plan or a higher plan from the pricing page.';
        } else if (isStarter) {
          starterFounderState.hidden = !isFounder;
          starterContributorState.hidden = isFounder;
        } else {
          founderChoices.hidden = !isFounder;
          contributorChoices.hidden = isFounder;
          note.textContent = isFounder
            ? 'Your plan is active. Create a team or invite a teammate using their MDI username.'
            : 'Your plan is active. Browse founder-led startups and request to join a team.';
        }
      }
      if (!isFounder) {
        checkoutPanel.hidden = true;
        couponForm.hidden = true;
        founderChoices.hidden = true;
        contributorChoices.hidden = false;
        starterFounderState.hidden = true;
        starterContributorState.hidden = true;
        note.hidden = false;
        note.textContent = isStarter
          ? 'Starter is for founders. Contributors can join a startup for free with a code or through Founder Connect.'
          : 'Only founders can activate a team plan. You can join a startup for free with its code or apply through Founder Connect.';
        teamPlanDialog.showModal();
        return;
      }
      if (isFounder && !isStarter && selectedPlanIsLive) {
        checkoutPanel.hidden = true;
        try {
          await ensureFounderTeam();
        } catch (error) {
          creationStatus.textContent = error.message || 'Your plan is active, but the startup team could not be set up yet.';
          creationStatus.classList.add('is-error');
        }
      }
      teamPlanDialog.showModal();
    });
  });
  checkoutButton?.addEventListener('click', async () => {
    if (!selectedTeamPlan || selectedTeamPlan.plan === 'starter' || !selectedIsFounder || !selectedUser) return;
    checkoutButton.disabled = true;
    checkoutStatus.classList.remove('is-error');
    checkoutStatus.textContent = 'Preparing secure monthly checkout…';
    try {
      const client = await import('./firebase-client.js?v=20261025-2');
      await loadRazorpayCheckout();
      const checkout = await client.startMdiRazorpaySubscription(selectedTeamPlan.plan);
      if (checkout.alreadyActive) {
        await selectedUser.getIdToken(true);
        selectedPlanIsLive = true;
        checkoutStatus.textContent = 'This plan is already active on your account.';
        await ensureFounderTeam();
        window.dispatchEvent(new CustomEvent('mdi-local-plan-updated'));
        return;
      }
      const checkoutUI = new window.Razorpay({
        key: checkout.keyId,
        subscription_id: checkout.subscriptionId,
        name: checkout.name,
        description: checkout.description,
        image: new URL('mdi-logo.svg', location.href).href,
        prefill: checkout.prefill,
        theme: { color: '#b9ff3b' },
        modal: { ondismiss: () => {
          checkoutButton.disabled = false;
          checkoutStatus.textContent = 'Checkout closed. Your plan is unchanged.';
        } },
        handler: async (response) => {
          checkoutStatus.textContent = 'Verifying with Razorpay…';
          try {
            await client.verifyMdiRazorpaySubscription({
              subscriptionId: response.razorpay_subscription_id,
              paymentId: response.razorpay_payment_id,
              signature: response.razorpay_signature,
            });
            checkoutStatus.textContent = 'Payment method verified. Waiting for Razorpay to confirm subscription activation…';
            let active = false;
            for (let attempt = 0; attempt < 20; attempt += 1) {
              const status = await client.getMdiRazorpaySubscriptionStatus(checkout.subscriptionId);
              if (status.status === 'active') { active = true; break; }
              if (['halted', 'cancelled', 'completed', 'paused'].includes(status.status)) {
                throw new Error(`Razorpay reports this subscription as ${status.status}. No plan access was granted.`);
              }
              await new Promise(resolve => setTimeout(resolve, 2500));
            }
            if (!active) {
              checkoutStatus.textContent = 'Razorpay is still confirming the subscription. Your access will appear automatically when it activates; you can safely close this window.';
              checkoutButton.disabled = false;
              return;
            }
            await selectedUser.getIdToken(true);
            selectedPlanIsLive = true;
            couponForm.hidden = true;
            checkoutButton.hidden = true;
            founderChoices.hidden = false;
            contributorChoices.hidden = true;
            await ensureFounderTeam();
            checkoutStatus.textContent = `${selectedTeamPlan.planName} is active. Your startup code is ready below.`;
            window.dispatchEvent(new CustomEvent('mdi-local-plan-updated'));
          } catch (error) {
            checkoutStatus.textContent = error.message || 'We could not verify the subscription. No access was granted; contact support if payment was taken.';
            checkoutStatus.classList.add('is-error');
            checkoutButton.disabled = false;
          }
        },
      });
      checkoutUI.on('payment.failed', event => {
        checkoutStatus.textContent = event?.error?.description || 'Razorpay could not authorize this payment method. No plan access was granted.';
        checkoutStatus.classList.add('is-error');
        checkoutButton.disabled = false;
      });
      checkoutUI.open();
    } catch (error) {
      checkoutStatus.textContent = error.message || 'We could not start Razorpay checkout. Please retry.';
      checkoutStatus.classList.add('is-error');
      checkoutButton.disabled = false;
    }
  });
  couponForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!selectedTeamPlan || !couponForm.reportValidity()) return;
    couponButton.disabled = true;
    couponInput.disabled = true;
    couponStatus.classList.remove('is-error');
    couponStatus.textContent = 'Checking your coupon…';
    try {
      const couponCode = couponInput.value.trim().toUpperCase();
      const planName = selectedTeamPlan.planName;
      const { redeemMdiCoupon } = await import('./firebase-client.js?v=20261025-3');
      let activationResult;
      for (let attempt = 0; ; attempt += 1) {
        try {
          activationResult = await redeemMdiCoupon(selectedTeamPlan.plan, couponCode);
          break;
        } catch (error) {
          const isProcessing = /already being processed/i.test(error.message || '');
          if (!isProcessing || attempt >= 3) throw error;
          couponStatus.textContent = 'Finishing the first activation request…';
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }
      selectedPlanIsLive = true;
      couponStatus.textContent = activationResult?.alreadyActive
        ? `${planName} is already active at no cost with coupon MJ.`
        : `${planName} is active at no cost with coupon MJ.`;
      couponForm.hidden = true;
      note.hidden = selectedTeamPlan.plan === 'starter';
      if (selectedTeamPlan.plan === 'starter') {
        starterFounderState.textContent = 'Starter is active at no cost. Your private workspace is ready.';
        starterFounderState.hidden = false;
      } else {
        founderChoices.hidden = !selectedIsFounder;
        contributorChoices.hidden = selectedIsFounder;
        if (selectedIsFounder) {
          note.textContent = 'Your plan is active. Your startup code is ready below; share it with contributors or invite them by username.';
          try { await ensureFounderTeam(); }
          catch (error) {
            creationStatus.textContent = error.message || 'Your plan is active, but the startup code could not be created yet. Use Create a team to retry.';
            creationStatus.classList.add('is-error');
          }
        } else {
          note.textContent = 'Your startup team plan is managed by its founder. Join for free with a startup code or browse Founder Connect.';
        }
      }
    } catch (error) {
      couponStatus.textContent = /already being processed/i.test(error.message || '')
        ? 'Your earlier request may still be finishing. No payment was taken. Wait about one minute, then apply the code again.'
        : error.message || 'We could not apply that coupon. Please try again.';
      couponStatus.classList.add('is-error');
      couponInput.disabled = false;
      couponButton.disabled = false;
    }
  });
  const createTeamButton = teamPlanDialog.querySelector('#createTeamLink');
  createTeamButton?.addEventListener('click', async () => {
    if (!selectedTeamPlan || createTeamButton.disabled) return;
    if (!selectedIsFounder) {
      creationStatus.textContent = 'Only founder profiles can create a team. Contributors can request to join a listed startup.';
      creationStatus.classList.add('is-error');
      return;
    }
    createTeamButton.disabled = true;
    creationStatus.classList.remove('is-error');
    creationStatus.textContent = 'Creating your team…';
    try {
      await ensureFounderTeam();
      inviteInput.disabled = false;
      inviteButton.disabled = false;
      note.hidden = false;
      note.textContent = 'Share your startup code for direct enrollment, or invite someone by MDI username.';
    } catch (error) {
      creationStatus.textContent = error.message || 'We could not create your team right now.';
      creationStatus.classList.add('is-error');
    } finally {
      createTeamButton.disabled = false;
    }
  });
  const inviteForm = teamPlanDialog.querySelector('#teamInviteForm');
  inviteForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!selectedTeamPlan || selectedTeamPlan.plan === 'starter') return;
    if (!selectedIsFounder) {
      const status = teamPlanDialog.querySelector('#teamInviteStatus');
      status.textContent = 'Only founders can invite teammates. Choose a founder profile to create a team.';
      status.classList.add('is-error');
      return;
    }
    const input = inviteForm.elements.username;
    const status = teamPlanDialog.querySelector('#teamInviteStatus');
    const inviteButton = teamPlanDialog.querySelector('#sendTeamInviteButton');
    // Accept both the displayed MDI handle (@name) and the plain username.
    // Store and send the canonical username without the leading @.
    const username = input.value.trim().replace(/^@+/, '').toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      status.textContent = 'Enter an MDI username with 3–20 letters, numbers, or underscores.';
      status.classList.add('is-error');
      input.focus();
      return;
    }
    input.value = username;
    inviteButton.disabled = true;
    status.classList.remove('is-error');
    status.textContent = 'Sending invitation…';
    try {
      const { sendTeamInvitation } = await import('./firebase-client.js?v=20261025-2');
      if (!selectedTeamId) {
        creationStatus.classList.remove('is-error');
        creationStatus.textContent = 'Creating your team…';
        await ensureFounderTeam();
      }
      const result = await sendTeamInvitation(username, selectedTeamPlan.plan, selectedTeamId);
      status.textContent = `Notification sent to ${result.recipient.displayName} (@${result.recipient.username}).`;
      input.value = '';
      document.dispatchEvent(new CustomEvent('mdi-notifications-refresh'));
    } catch (error) {
      status.textContent = error.message || 'The invitation could not be sent.';
      status.classList.add('is-error');
    } finally {
      inviteButton.disabled = false;
    }
  });
  closeButton?.addEventListener('click', () => teamPlanDialog.close());
  teamPlanDialog.querySelector('#copyTeamStartupCodeButton')?.addEventListener('click', async () => {
    const code = teamStartupCodeText.textContent;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      creationStatus.textContent = 'Startup code copied. Share it with your contributors.';
    } catch {
      creationStatus.textContent = `Copy this startup code: ${code}`;
    }
  });
  teamPlanDialog.addEventListener('click', (event) => {
    if (event.target === teamPlanDialog) teamPlanDialog.close();
  });
  const pendingPlan = new URLSearchParams(location.search).get('plan');
  if (pendingPlan) {
    const pendingButton = [...document.querySelectorAll('.pricing-grid [data-plan]')].find(button => button.dataset.plan === pendingPlan);
    if (pendingButton) window.setTimeout(() => {
      pendingButton.click();
      const cleanUrl = new URL(location.href);
      cleanUrl.searchParams.delete('plan');
      history.replaceState(history.state, '', cleanUrl);
    }, 0);
  }
}

const preview = document.querySelector('.workspace-preview');
if (preview) {
  const previewContent = preview.querySelector('.preview-content');
  const previewTabs = [...preview.querySelectorAll('[data-preview-tab]')];
  const tabHighlight = preview.querySelector('.preview-tab-highlight');
  const moveTabHighlight = (tab = preview.querySelector('[data-preview-tab].is-selected')) => {
    if (!tab || !tabHighlight) return;
    // Layout sizes, not screen rects: the preview is tilted in 3D, which skews getBoundingClientRect.
    tabHighlight.style.width = `${tab.offsetWidth}px`;
    tabHighlight.style.setProperty('--tab-offset', `${tab.offsetLeft}px`);
  };
  moveTabHighlight();
  previewTabs.forEach((tab) => {
    tab.addEventListener('pointerenter', () => moveTabHighlight(tab));
    tab.addEventListener('focus', () => moveTabHighlight(tab));
  });
  tabHighlight?.parentElement.addEventListener('pointerleave', () => moveTabHighlight());
  tabHighlight?.parentElement.addEventListener('focusout', () => moveTabHighlight());
  document.fonts?.ready.then(() => moveTabHighlight());
  previewTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const view = tab.dataset.previewTab;
      previewContent.dataset.view = view;
      previewTabs.forEach((item) => {
        const selected = item === tab;
        item.classList.toggle('is-selected', selected);
        item.setAttribute('aria-pressed', String(selected));
      });
      moveTabHighlight(tab);
    });
  });
  window.addEventListener('resize', () => moveTabHighlight());

  preview.querySelectorAll('.task-check').forEach((checkbox) => {
    checkbox.addEventListener('click', () => {
      const completed = checkbox.getAttribute('aria-pressed') !== 'true';
      const task = checkbox.closest('.preview-task');
      checkbox.setAttribute('aria-pressed', String(completed));
      checkbox.setAttribute('aria-label', `Mark ${task.querySelector('span').firstChild.textContent.trim()} ${completed ? 'incomplete' : 'complete'}`);
      checkbox.textContent = completed ? '✓' : '';
      checkbox.classList.toggle('is-done', completed);
      task.querySelector('b').textContent = completed ? 'DONE' : 'UP NEXT';
    });
  });

  const codexCursor = preview.querySelector('.workspace-codex-cursor');
  const taskTab = preview.querySelector('[data-preview-tab="tasks"]');
  const meetingTab = preview.querySelector('[data-preview-tab="meetings"]');
  const taskToComplete = preview.querySelectorAll('.task-check')[1];
  if (codexCursor && taskTab && meetingTab && taskToComplete && !prefersReducedMotion) {
    let animationStarted = false;
    const wait = milliseconds => new Promise(resolve => window.setTimeout(resolve, milliseconds));
    const moveAndClick = async target => {
      const box = preview.getBoundingClientRect();
      const targetBox = target.getBoundingClientRect();
      const scaleX = box.width / preview.offsetWidth || 1;
      const scaleY = box.height / preview.offsetHeight || 1;
      const x = (targetBox.left + targetBox.width * .55 - box.left) / scaleX;
      const y = (targetBox.top + targetBox.height * .55 - box.top) / scaleY;
      codexCursor.style.setProperty('--cursor-x', `${x}px`);
      codexCursor.style.setProperty('--cursor-y', `${y}px`);
      codexCursor.style.setProperty('--lens-x', `${x}px`);
      codexCursor.style.setProperty('--lens-y', `${y}px`);
      codexCursor.classList.add('is-visible');
      const zoomTarget = target.matches('.task-check') ? target.closest('.preview-task').querySelector('span') : target;
      zoomTarget.classList.add('workspace-cursor-zoomed');
      codexCursor.classList.add('is-zooming');
      await wait(820);
      codexCursor.classList.add('is-clicking');
      target.click();
      await wait(180);
      codexCursor.classList.remove('is-clicking');
      codexCursor.classList.remove('is-zooming');
      zoomTarget.classList.remove('workspace-cursor-zoomed');
      await wait(360);
    };
    const playWorkspaceDemo = async () => {
      if (animationStarted) return;
      animationStarted = true;
      await wait(900);
      await moveAndClick(taskTab);
      await moveAndClick(taskToComplete);
      await moveAndClick(meetingTab);
      codexCursor.classList.add('is-finished');
    };
    if ('IntersectionObserver' in window) {
      const cursorObserver = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          cursorObserver.disconnect();
          playWorkspaceDemo();
        }
      }, { threshold: .28 });
      cursorObserver.observe(preview);
    } else {
      playWorkspaceDemo();
    }
  }
}

// Cards and steps are revealed with a stagger by mdi-motion.js; only headings animate here.
// Whole sections are no longer faded, so fast scrolling never shows an empty screen.
const revealTargets = document.querySelectorAll('.heading-reveal');
if ('IntersectionObserver' in window && !prefersReducedMotion) {
  revealTargets.forEach((target) => {
    if (!target.classList.contains('heading-reveal')) target.classList.add('will-reveal');
  });
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add(entry.target.classList.contains('heading-reveal') ? 'heading-revealed' : 'is-revealed');
        observer.unobserve(entry.target);
      }
    });
  }, { threshold: 0.14 });
  revealTargets.forEach((target) => observer.observe(target));
}

window.addEventListener('scroll', () => {
  if (prefersReducedMotion) return;
  const scrollY = window.scrollY;
  document.documentElement.style.setProperty('--scroll', scrollY);
  const scene = document.querySelector('.hero-stage');
  if (scene && scrollY < window.innerHeight) {
    scene.style.setProperty('--scroll-tilt', `${Math.min(scrollY * 0.012, 6)}deg`);
  }
}, { passive: true });


