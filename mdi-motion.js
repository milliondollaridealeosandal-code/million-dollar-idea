// MDI shared motion layer. Purely decorative: no data access, no auth, no network.
// Loaded with `defer` on public pages; does nothing beyond the ticker pause button
// when the visitor prefers reduced motion.
(() => {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  // "Sound familiar?" ticker pause control (WCAG 2.2.2) — works in every motion mode.
  document.querySelectorAll('[data-mdi-familiar]').forEach((ticker) => {
    const button = ticker.querySelector('.mdi-familiar-pause');
    if (!button) return;
    button.addEventListener('click', () => {
      const paused = ticker.classList.toggle('is-paused');
      button.setAttribute('aria-pressed', String(paused));
      button.setAttribute('aria-label', paused ? 'Play the founder ticker' : 'Pause the founder ticker');
      button.textContent = paused ? '▶' : '❚❚';
    });
  });

  if (reduceMotion) return;

  const REVEAL = [
    '.journey-step', '.journey-support-grid > div', '.signal-ribbon > article', '.time-value',
    '.network-option', '.workflow-grid > article', '.relay-capabilities > article', '.principle-card',
    '.fc-steps > li', '.fc-journey-card', '.fc-startup-card', '.fc-founder-rule', '.fc-bottom-cta',
    '.event-card', '.calendar-panel', '.events-empty',
    '.about-principles > *', '.about-people > *', '.about-note',
    '[data-reveal]'
  ].join(',');
  const SPOTLIGHT = [
    '.network-option', '.workflow-grid > article', '.relay-capabilities > article', '.principle-card',
    '.journey-support-grid > div', '.fc-startup-card', '.fc-journey-card', '.event-card', '.about-people > *',
    '[data-spotlight]'
  ].join(',');
  const MAGNETIC = '.primary-button, .fc-list-button, [data-magnetic]';

  // ---- Scroll progress bar + journey line, one rAF per frame ----
  const bar = document.createElement('div');
  bar.className = 'mdi-scroll-progress';
  bar.setAttribute('aria-hidden', 'true');
  document.body.appendChild(bar);

  const track = document.querySelector('.journey-track');
  const steps = track ? [...track.querySelectorAll('.journey-step')] : [];
  let ticking = false;
  const update = () => {
    ticking = false;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    bar.style.setProperty('--mdi-progress', max > 0 ? Math.min(window.scrollY / max, 1).toFixed(4) : '0');
    if (track) {
      const rect = track.getBoundingClientRect();
      const vh = window.innerHeight;
      const progress = Math.max(0, Math.min(1, (vh * 0.82 - rect.top) / Math.max(rect.height, vh * 0.45)));
      track.style.setProperty('--journey-progress', progress.toFixed(4));
      steps.forEach((step, index) => step.classList.toggle('is-passed', progress >= (index + 0.35) / steps.length));
    }
  };
  const requestUpdate = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
  window.addEventListener('scroll', requestUpdate, { passive: true });
  window.addEventListener('resize', requestUpdate, { passive: true });
  update();

  // ---- Staggered reveal for cards, including ones rendered later (events, startups) ----
  const revealObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-in');
      revealObserver.unobserve(entry.target);
      entry.target.addEventListener('animationend', () => {
        entry.target.classList.remove('mdi-reveal', 'is-in');
        entry.target.style.removeProperty('--mdi-reveal-delay');
      }, { once: true });
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' }) : null;

  const registerReveal = (element) => {
    if (!revealObserver || element.dataset.mdiReveal) return;
    element.dataset.mdiReveal = '1';
    // Leave anything already on screen alone so the first paint never flashes.
    if (element.getBoundingClientRect().top < window.innerHeight * 0.92) return;
    const siblings = element.parentElement ? [...element.parentElement.children].filter((node) => node.matches(REVEAL)) : [element];
    const index = Math.max(0, siblings.indexOf(element));
    element.style.setProperty('--mdi-reveal-delay', `${(index % 7) * 70}ms`);
    element.classList.add('mdi-reveal');
    revealObserver.observe(element);
  };

  // ---- Cursor spotlight ----
  const registerSpotlight = (element) => {
    if (!finePointer || element.querySelector(':scope > .mdi-spot')) return;
    if (getComputedStyle(element).position === 'static') element.style.position = 'relative';
    const spot = document.createElement('span');
    spot.className = 'mdi-spot';
    spot.setAttribute('aria-hidden', 'true');
    element.prepend(spot);
    element.classList.add('mdi-spot-host');
    element.addEventListener('pointermove', (event) => {
      const rect = element.getBoundingClientRect();
      element.style.setProperty('--mdi-spot-x', `${event.clientX - rect.left}px`);
      element.style.setProperty('--mdi-spot-y', `${event.clientY - rect.top}px`);
    }, { passive: true });
  };

  // ---- Magnetic buttons ----
  const registerMagnetic = (element) => {
    if (!finePointer || element.classList.contains('mdi-magnetic')) return;
    element.classList.add('mdi-magnetic');
    element.addEventListener('pointermove', (event) => {
      const rect = element.getBoundingClientRect();
      const x = (event.clientX - (rect.left + rect.width / 2)) * 0.18;
      const y = (event.clientY - (rect.top + rect.height / 2)) * 0.3;
      element.classList.add('is-pulling');
      element.style.setProperty('--mdi-mag-x', `${Math.max(-8, Math.min(8, x)).toFixed(1)}px`);
      element.style.setProperty('--mdi-mag-y', `${Math.max(-6, Math.min(6, y)).toFixed(1)}px`);
    }, { passive: true });
    element.addEventListener('pointerleave', () => {
      element.classList.remove('is-pulling');
      element.style.setProperty('--mdi-mag-x', '0px');
      element.style.setProperty('--mdi-mag-y', '0px');
    });
  };

  // ---- 3D card tilt ----
  const TILT = [
    '.network-option', '.workflow-grid > article', '.relay-capabilities > article', '.principle-card',
    '.journey-support-grid > div', '.journey-growth', '.fc-startup-card', '.event-card', '.about-people > *',
    '[data-tilt]'
  ].join(',');
  const registerTilt = (element) => {
    if (!finePointer || element.classList.contains('mdi-tilt')) return;
    element.classList.add('mdi-tilt');
    const max = Number(element.dataset.tilt) || (element.offsetWidth > 520 ? 3 : 7);
    element.addEventListener('pointermove', (event) => {
      const rect = element.getBoundingClientRect();
      const nx = (event.clientX - rect.left) / rect.width - 0.5;
      const ny = (event.clientY - rect.top) / rect.height - 0.5;
      element.classList.add('is-tilting');
      element.style.setProperty('--mdi-tilt-x', `${(-ny * max).toFixed(2)}deg`);
      element.style.setProperty('--mdi-tilt-y', `${(nx * max).toFixed(2)}deg`);
    }, { passive: true });
    element.addEventListener('pointerleave', () => {
      element.classList.remove('is-tilting');
      element.style.setProperty('--mdi-tilt-x', '0deg');
      element.style.setProperty('--mdi-tilt-y', '0deg');
    });
  };

  // ---- Charts draw only once they are on screen ----
  document.documentElement.classList.add('mdi-js');
  const drawObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-drawn');
      drawObserver.unobserve(entry.target);
    });
  }, { threshold: 0.35 }) : null;
  const registerDraw = (element) => {
    if (element.dataset.mdiDraw) return;
    element.dataset.mdiDraw = '1';
    if (drawObserver) drawObserver.observe(element); else element.classList.add('is-drawn');
  };

  const scan = (root = document) => {
    root.querySelectorAll(REVEAL).forEach(registerReveal);
    root.querySelectorAll(SPOTLIGHT).forEach(registerSpotlight);
    root.querySelectorAll(MAGNETIC).forEach(registerMagnetic);
    root.querySelectorAll(TILT).forEach(registerTilt);
    root.querySelectorAll('[data-draw]').forEach(registerDraw);
  };

  // ---- Home hero: eased 3D tilt + parallax chips + scroll tilt-back ----
  const heroStage = document.querySelector('.workspace-stage');
  if (heroStage) {
    const hero = heroStage.closest('.hero') || heroStage;
    const target = { rx: 0, ry: 0, px: 0, py: 0 };
    const current = { rx: 0, ry: 0, px: 0, py: 0 };
    let running = false;
    const step = () => {
      let moving = false;
      for (const key of Object.keys(target)) {
        current[key] += (target[key] - current[key]) * 0.09;
        if (Math.abs(target[key] - current[key]) > 0.001) moving = true;
      }
      heroStage.style.setProperty('--hero-rx', `${current.rx.toFixed(3)}deg`);
      heroStage.style.setProperty('--hero-ry', `${current.ry.toFixed(3)}deg`);
      heroStage.style.setProperty('--hero-px', current.px.toFixed(4));
      heroStage.style.setProperty('--hero-py', current.py.toFixed(4));
      running = moving;
      if (moving) requestAnimationFrame(step);
    };
    const kick = () => { if (!running) { running = true; requestAnimationFrame(step); } };
    if (finePointer) {
      hero.addEventListener('pointermove', (event) => {
        const rect = hero.getBoundingClientRect();
        const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width - 0.5) * 2));
        const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height - 0.5) * 2));
        target.rx = -ny * 4.5; target.ry = nx * 6.5; target.px = nx; target.py = ny;
        kick();
      }, { passive: true });
      hero.addEventListener('pointerleave', () => { target.rx = target.ry = target.px = target.py = 0; kick(); });
    }
    const heroScroll = () => {
      const progress = Math.max(0, Math.min(1, window.scrollY / (window.innerHeight * 0.9)));
      heroStage.style.setProperty('--hero-scroll', progress.toFixed(4));
    };
    window.addEventListener('scroll', heroScroll, { passive: true });
    heroScroll();
  }

  // ---- Home journey: put the line through the centre of the stage dots ----
  if (track) {
    const alignJourneyLine = () => {
      const node = track.querySelector('.step-node');
      if (!node) return;
      const nodeRect = node.getBoundingClientRect();
      const trackRect = track.getBoundingClientRect();
      const vertical = window.matchMedia('(max-width: 650px)').matches;
      track.style.setProperty('--journey-line-y', `${Math.round(vertical ? nodeRect.top - trackRect.top + nodeRect.height / 2 : nodeRect.top - trackRect.top + nodeRect.height / 2)}px`);
    };
    alignJourneyLine();
    window.addEventListener('resize', alignJourneyLine, { passive: true });
    if (document.fonts?.ready) document.fonts.ready.then(alignJourneyLine);
  }
  scan();

  let scanQueued = false;
  new MutationObserver((mutations) => {
    if (scanQueued || !mutations.some((mutation) => [...mutation.addedNodes].some((node) => node.nodeType === 1 && !node.classList.contains('mdi-spot')))) return;
    scanQueued = true;
    requestAnimationFrame(() => { scanQueued = false; scan(); requestUpdate(); });
  }).observe(document.body, { childList: true, subtree: true });
})();
