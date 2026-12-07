// Relay feature tour on the home page: steps through each feature with its real screen.
// Auto-plays, pauses on hover/focus, and never auto-plays for reduced motion.
const tour = document.getElementById('relayTour');
if (tour) {
  const steps = [...tour.querySelectorAll('.relay-step')];
  const screens = [...tour.querySelectorAll('.relay-screen')];
  const stage = tour.querySelector('.relay-stage');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const STEP_MS = 5200;
  tour.style.setProperty('--relay-step-ms', `${STEP_MS}ms`);
  let current = 0;
  let timer = 0;
  let userPaused = reduce;
  let hoverPaused = false;
  let inView = false;

  const show = (index) => {
    current = (index + steps.length) % steps.length;
    steps.forEach((step, i) => { step.classList.toggle('is-active', i === current); step.setAttribute('aria-pressed', String(i === current)); });
    screens.forEach((screen, i) => screen.classList.toggle('is-active', i === current));
    // On phones the steps are a horizontal row: bring the active card into view without moving the page.
    const list = steps[current].closest('.relay-steps');
    if (list && list.scrollWidth > list.clientWidth + 4) list.scrollTo({ left: list.scrollLeft + steps[current].getBoundingClientRect().left - list.getBoundingClientRect().left, behavior: reduce ? 'auto' : 'smooth' });
    const next = screens[(current + 1) % screens.length]?.querySelector('img');
    if (next && next.loading === 'lazy') next.loading = 'eager';
    restart();
  };
  const playing = () => !userPaused && !hoverPaused && inView;
  function restart() {
    clearTimeout(timer);
    // Re-trigger the progress bar animation.
    tour.classList.remove('is-playing');
    void tour.offsetWidth;
    tour.classList.toggle('is-playing', playing());
    tour.classList.toggle('is-paused', !playing());
    if (playing()) timer = setTimeout(() => show(current + 1), STEP_MS);
  }
  steps.forEach((step, i) => step.addEventListener('click', () => show(i)));
  tour.addEventListener('keydown', (event) => {
    if (!event.target.closest('.relay-step')) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); show(current + 1); steps[current].focus(); }
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); show(current - 1); steps[current].focus(); }
  });
  tour.addEventListener('pointerenter', () => { hoverPaused = true; restart(); });
  tour.addEventListener('pointerleave', () => { hoverPaused = false; restart(); });
  tour.addEventListener('focusin', () => { hoverPaused = true; restart(); });
  tour.addEventListener('focusout', (event) => { if (!tour.contains(event.relatedTarget)) { hoverPaused = false; restart(); } });

  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => { inView = entries.some((entry) => entry.isIntersecting); restart(); }, { threshold: 0.35 }).observe(tour);
  } else { inView = true; }

  if (!reduce && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    let frame = 0;
    stage.addEventListener('pointermove', (event) => {
      const rect = stage.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - 0.5;
      const y = (event.clientY - rect.top) / rect.height - 0.5;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { stage.style.setProperty('--relay-ry', `${(x * 9).toFixed(2)}deg`); stage.style.setProperty('--relay-rx', `${(-y * 6).toFixed(2)}deg`); });
    }, { passive: true });
    stage.addEventListener('pointerleave', () => { stage.style.setProperty('--relay-ry', '0deg'); stage.style.setProperty('--relay-rx', '0deg'); });
  }
  show(0);
}

// Relay product film: plays muted only while on screen; pausable; no autoplay for reduced motion.
const film = document.getElementById('relayFilmVideo');
const filmToggle = document.getElementById('relayFilmToggle');
if (film && filmToggle) {
  const reduceFilm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let filmPaused = reduceFilm;
  let filmVisible = false;
  const sync = () => {
    filmToggle.setAttribute('aria-pressed', String(filmPaused));
    filmToggle.setAttribute('aria-label', filmPaused ? 'Play the Relay film' : 'Pause the Relay film');
    filmToggle.textContent = filmPaused ? '▶' : '❚❚';
    if (!filmPaused && filmVisible) film.play().catch(() => {}); else film.pause();
  };
  filmToggle.addEventListener('click', () => { filmPaused = !filmPaused; sync(); });
  film.addEventListener('click', () => { filmPaused = !filmPaused; sync(); });
  if ('IntersectionObserver' in window) new IntersectionObserver((entries) => { filmVisible = entries.some((e) => e.isIntersecting); sync(); }, { threshold: 0.4 }).observe(film);
  else { filmVisible = true; }
  sync();
}
