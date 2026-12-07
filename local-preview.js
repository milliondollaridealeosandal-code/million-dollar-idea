// Local showcase helpers. They are enabled only for file previews or an
// explicit ?demo=1 on localhost; hosted visitors never enter demo mode.
(() => {
  const localHost = ['localhost', '127.0.0.1'].includes(location.hostname);
  const demoMode = localHost && new URLSearchParams(location.search).get('demo') === '1';
  const filePreview = location.protocol === 'file:';
  if (!demoMode && !filePreview) return;

  window.MDI_LOCAL_DEMO = demoMode;
  document.documentElement.dataset.localPreview = 'true';
  document.body.dataset.localPreview = 'true';
  if (demoMode) {
    document.body.dataset.mdiLocalDemo = 'true';
    document.body.removeAttribute('data-member-gate');
  }

  const current = location.pathname.split('/').pop() || 'index.html';
  const guestLinks = [
    ['index.html', 'Home'], ['founder-connect.html', 'Founder Connect'],
    ...(current === 'index.html' ? [['#funding', 'Funding']] : []),
    ['events.html', 'Events'], ['about.html', 'About Us']
  ];
  const signedInLinks = [...guestLinks, ['profile.html', 'My Profile']];
  const pageLinks = demoMode ? signedInLinks : guestLinks;
  const workspaceLinks = pageLinks;

  document.querySelectorAll('[data-mdi-navigation]').forEach(nav => {
    const items = current === 'workspace.html' || current === 'dashboard.html' ? workspaceLinks : pageLinks;
    nav.replaceChildren(...items.map(([href, label]) => {
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.textContent = label;
      const target = href.split(/[?#]/)[0];
      const isInbox = href.includes('view=Inbox') && new URLSearchParams(location.search).get('view') === 'Inbox';
      if (target === current && (!href.includes('view=Inbox') || isInbox)) anchor.setAttribute('aria-current', 'page');
      return anchor;
    }));
    nav.setAttribute('aria-busy', 'false');
  });

  if (demoMode) {
    const pill = document.querySelector('header .nav-pill, header.auth-header');
    if (pill && !pill.querySelector('.mdi-notification-trigger')) {
      const button = document.createElement('button');
      button.className = 'mdi-notification-trigger';
      button.type = 'button';
      button.setAttribute('aria-label', 'Notifications');
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg>';
      const right = pill.querySelector('.nav-right');
      if (right) right.insertBefore(button, right.querySelector('.menu-button'));
      else pill.append(button);
      button.addEventListener('click', () => window.alert('You have no new notifications.'));
    }
  }

  // Keep every local link in the same demo session.
  if (demoMode) document.querySelectorAll('a[href]').forEach(anchor => {
    try {
      const url = new URL(anchor.href, location.href);
      if (url.origin === location.origin && /\.html$/.test(url.pathname)) {
        url.searchParams.set('demo', '1');
        anchor.href = `${url.pathname.split('/').pop()}${url.search}${url.hash}`;
      }
    } catch {}
  });

  if (demoMode) {
    document.body.removeAttribute('data-member-gate');
    document.querySelectorAll('[data-guest-only]').forEach(node => { node.hidden = true; });
    document.querySelectorAll('[data-member-only], [data-signed-in-only]').forEach(node => { node.hidden = false; });
    document.body.classList.add('mdi-signed-in');

    // Seed a small, editable founder workspace in browser storage.
    const workspaceKey = 'mdi-workspace-v2';
    if (!localStorage.getItem(workspaceKey)) {
      const today = new Date();
      const due = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      localStorage.setItem(workspaceKey, JSON.stringify({
        name: 'Northstar Labs', user: 'Demo Founder', founderStage: 'building', username: 'demo_founder',
        tasks: [
          { id: 'demo-task-1', title: 'Interview 5 early customers', project: 'Customer discovery', due, category: 'RESEARCH', done: false },
          { id: 'demo-task-2', title: 'Review onboarding flow', project: 'Northstar launch', due, category: 'TASK', done: true },
          { id: 'demo-task-3', title: 'Share launch brief', project: 'Northstar launch', due: 'Tomorrow', category: 'DECISION', done: false }
        ],
        projects: [{ id: 'demo-project-1', title: 'Northstar launch', description: 'Move from idea to first users.', status: 'In progress', progress: 33, due }],
        meetings: [], pages: [], funding: [], spaces: ['Company HQ', 'Product', 'Research room', 'Meeting room'],
        activity: [{ id: 'demo-activity-1', text: 'created the Northstar launch project', area: 'Projects', at: Date.now() }]
      }));
    }
    const demoProfileKey = 'mdi-local-demo-profile-v1';
    if (!localStorage.getItem(demoProfileKey)) localStorage.setItem(demoProfileKey, JSON.stringify({
      displayName: 'Demo Founder', username: 'demo_founder', startupName: 'Northstar Labs',
      isFounder: true, founderStage: 'building', planCode: 'builder-pro',
      skills: ['Product management', 'Customer research'], listedInFounderConnect: true
    }));

    const defaultPrices = { starter: 100, builder: 500, 'builder-pro': 700, startup: 2000, 'startup-pro': 3000 };
    const savedPrices = JSON.parse(localStorage.getItem('mdi-local-demo-prices-v1') || 'null');
    const planPrices = Object.fromEntries(Object.entries(defaultPrices).map(([code, price]) => [code, Number(savedPrices?.[code]?.priceInr) || price]));
    const planNames = { starter: 'Starter', builder: 'Builder', 'builder-pro': 'Builder Pro', startup: 'Startup', 'startup-pro': 'Startup Pro' };
    const seats = { starter: 1, builder: 5, 'builder-pro': 7, startup: 8, 'startup-pro': 10 };
    document.addEventListener('click', event => {
      const provider = event.target.closest('.provider-button');
      if (!provider) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const status = document.querySelector('#formStatus');
      if (status) status.textContent = 'Local demo sign-in is ready. No provider or live account was contacted.';
      const next = new URLSearchParams(location.search).get('next') || 'dashboard.html';
      setTimeout(() => { location.href = `${next.split('?')[0]}?demo=1`; }, 250);
    }, true);
    document.addEventListener('submit', event => {
      if (!event.target.matches('#authForm')) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const enteredName = document.querySelector('#fullName')?.value.trim();
      const profile = JSON.parse(localStorage.getItem(demoProfileKey) || '{}');
      if (enteredName) profile.displayName = enteredName;
      profile.displayName ||= 'Demo Founder';
      profile.username ||= 'demo_founder';
      profile.startupName ||= 'Northstar Labs';
      profile.isFounder = true;
      localStorage.setItem(demoProfileKey, JSON.stringify(profile));
      const status = document.querySelector('#formStatus');
      if (status) status.textContent = 'Local demo sign-in ready. Your data stays in this browser.';
      const next = new URLSearchParams(location.search).get('next') || 'dashboard.html';
      setTimeout(() => { const url = new URL(next, location.href); url.searchParams.set('demo', '1'); location.href = `${url.pathname.split('/').pop()}${url.search}${url.hash}`; }, 250);
    }, true);
    if (current === 'index.html' && savedPrices) Object.entries(savedPrices).forEach(([code, item]) => {
      const button = document.querySelector(`.pricing-grid [data-plan="${code}"]`);
      const price = button?.closest('.price-card')?.querySelector('.plan-price > span');
      if (price && Number.isFinite(Number(item.priceInr))) price.textContent = `₹${Number(item.priceInr).toLocaleString('en-IN')}`;
      if (button) button.closest('.price-card')?.classList.toggle('demo-plan-hidden', item.enabled === false);
    });
    document.addEventListener('click', event => {
      if (event.target.closest('[data-demo-reset]')) {
        Object.keys(localStorage).filter(key => key.startsWith('mdi-')).forEach(key => localStorage.removeItem(key));
        location.href = 'index.html?demo=1';
        return;
      }
      const planButton = event.target.closest('.pricing-grid [data-plan]');
      if (!planButton) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const code = planButton.dataset.plan;
      const data = {
        code, name: planNames[code] || planButton.dataset.planName,
        amountInr: planPrices[code] || 0,
        billing: code === 'starter' ? 'one-time' : 'monthly',
        teamLimit: seats[code] || 1,
        startupCode: code === 'starter' ? '' : `MDI-${Math.random().toString(36).slice(2, 6).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        activatedAt: new Date().toISOString(), demo: true
      };
      localStorage.setItem('mdi-local-demo-plan-v1', JSON.stringify(data));
      const dialog = document.createElement('dialog');
      dialog.className = 'local-demo-dialog';
      const amount = code === 'starter' ? `₹${data.amountInr} one-time` : `₹${data.amountInr.toLocaleString('en-IN')} / month per team`;
      dialog.innerHTML = `<button type="button" aria-label="Close">×</button><p class="demo-kicker">LOCAL PLAN PREVIEW</p><h2>${data.name} selected</h2><p><strong>${amount}</strong></p><p>Displayed amount only. This demo does not charge a card or activate a live subscription.</p>${data.startupCode ? `<div class="demo-code"><small>DEMO STARTUP CODE · UP TO ${data.teamLimit} PEOPLE</small><b>${data.startupCode}</b></div>` : '<p>Founder-only plan.</p>'}<button class="demo-confirm" type="button">Save plan in this browser</button><p class="demo-saved" role="status"></p>`;
      document.body.append(dialog);
      dialog.querySelector('[aria-label="Close"]').onclick = () => dialog.close();
      dialog.querySelector('.demo-confirm').onclick = () => {
        dialog.querySelector('.demo-saved').textContent = 'Saved locally. You can view this demo plan on My profile.';
        dialog.querySelector('.demo-confirm').textContent = 'Saved';
        dialog.querySelector('.demo-confirm').disabled = true;
      };
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      dialog.showModal();
    }, true);
  }

  document.querySelectorAll('.menu-button[aria-controls], .funding-menu-button[aria-controls]').forEach(button => {
    const menu = document.getElementById(button.getAttribute('aria-controls'));
    if (!menu) return;
    button.addEventListener('click', () => {
      menu.hidden = !menu.hidden;
      button.setAttribute('aria-expanded', String(!menu.hidden));
    });
    menu.addEventListener('click', event => { if (event.target.closest('a')) menu.hidden = true; });
  });
})();
