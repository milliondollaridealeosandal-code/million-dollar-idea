// Workspace film: plays muted only while on screen; pausable; no autoplay for reduced motion.
(() => {
  const film = document.getElementById('wsFilmVideo');
  const toggle = document.getElementById('wsFilmToggle');
  if (!film || !toggle) return;
  let paused = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let visible = false;
  const sync = () => {
    toggle.setAttribute('aria-pressed', String(paused));
    toggle.setAttribute('aria-label', paused ? 'Play the workspace film' : 'Pause the workspace film');
    toggle.textContent = paused ? '▶' : '❚❚';
    if (!paused && visible) film.play().catch(() => {}); else film.pause();
  };
  const flip = () => { paused = !paused; sync(); };
  toggle.addEventListener('click', flip);
  film.addEventListener('click', flip);
  if ('IntersectionObserver' in window) new IntersectionObserver((e) => { visible = e.some((x) => x.isIntersecting); sync(); }, { threshold: 0.4 }).observe(film);
  else visible = true;
  sync();
})();
