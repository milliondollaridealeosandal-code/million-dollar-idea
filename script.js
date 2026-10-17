const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const headline = document.querySelector('#headlineText');
const headlineAccent = document.querySelector('#headlineAccent');
const stage = document.querySelector('#heroStage');
const scene = document.querySelector('#barScene');
const cursor = document.querySelector('.cursor-orb');
const bars = [...document.querySelectorAll('.bar')];
const signalValue = document.querySelector('#signalValue');
const signalTitle = document.querySelector('#signalTitle');
const signalDetail = document.querySelector('#signalDetail');
const modeSwitch = document.querySelector('#modeSwitch');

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

const animateHeadlinePart = (element, startIndex = 0) => {
  if (!element) return;
  const text = element.textContent;
  element.textContent = '';
  [...text].forEach((character, index) => {
    const glyph = document.createElement('span');
    glyph.className = 'glyph';
    glyph.textContent = character === ' ' ? '\u00a0' : character;
    glyph.style.transitionDelay = prefersReducedMotion ? '0ms' : `${(startIndex + index) * 28}ms`;
    element.appendChild(glyph);
  });
};

if (headline) {
  headline.setAttribute('aria-label', `ecosystem built for ${headlineAccent?.textContent || ''}`.trim());
  animateHeadlinePart(headline);
  animateHeadlinePart(headlineAccent, headline.textContent.length + 1);
  requestAnimationFrame(() => {
    document.querySelectorAll('.glyph').forEach((glyph) => glyph.classList.add('is-visible'));
  });
}

const setSignal = (bar) => {
  bars.forEach((item) => item.classList.toggle('is-active', item === bar));
  if (!bar) return;
  signalValue.textContent = bar.dataset.value;
  signalTitle.textContent = bar.dataset.title;
  signalDetail.textContent = bar.dataset.detail;
};

bars.forEach((bar) => {
  bar.addEventListener('click', () => setSignal(bar));
  bar.addEventListener('pointerenter', () => setSignal(bar));
});

if (modeSwitch) {
  modeSwitch.addEventListener('click', () => {
    document.body.classList.toggle('focus-mode');
    modeSwitch.textContent = document.body.classList.contains('focus-mode') ? '✦' : '↯';
    modeSwitch.style.transform = 'rotate(180deg)';
    window.setTimeout(() => { modeSwitch.style.transform = ''; }, 420);
  });
}

if (stage && !prefersReducedMotion) {
  stage.addEventListener('pointermove', (event) => {
    const rect = stage.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    stage.style.setProperty('--mx', x.toFixed(3));
    stage.style.setProperty('--my', y.toFixed(3));
    stage.style.setProperty('--tilt-x', `${(x * 10).toFixed(2)}deg`);
    stage.style.setProperty('--tilt-y', `${(-y * 8).toFixed(2)}deg`);
  });
  stage.addEventListener('pointerleave', () => {
    stage.style.setProperty('--mx', 0);
    stage.style.setProperty('--my', 0);
    stage.style.setProperty('--tilt-x', '0deg');
    stage.style.setProperty('--tilt-y', '0deg');
  });
}

if (cursor && !prefersReducedMotion) {
  window.addEventListener('pointermove', (event) => {
    cursor.style.left = `${event.clientX}px`;
    cursor.style.top = `${event.clientY}px`;
  });
  document.querySelectorAll('button, a').forEach((interactive) => {
    interactive.addEventListener('pointerenter', () => {
      cursor.style.width = '24px';
      cursor.style.height = '24px';
    });
    interactive.addEventListener('pointerleave', () => {
      cursor.style.width = '11px';
      cursor.style.height = '11px';
    });
  });
}

document.querySelectorAll('[data-scroll-to]').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelector(button.dataset.scrollTo)?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
  });
});

const revealTargets = document.querySelectorAll('.signal-section, .journey-section, .network-section, .lift-section, .principles, .principle-card, .signal-ribbon > div, .journey-step, .journey-support-grid > div, .network-node, .heading-reveal');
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
  if (scene && scrollY < window.innerHeight) {
    scene.style.setProperty('--scroll-tilt', `${Math.min(scrollY * 0.012, 6)}deg`);
  }
}, { passive: true });
