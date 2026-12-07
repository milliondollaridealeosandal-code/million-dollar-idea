document.querySelectorAll('.funding-film').forEach(figure => {
  const video = figure.querySelector('video');
  const pause = figure.querySelector('[data-pause]');
  const sound = figure.querySelector('[data-sound]');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = motion.matches;
  let visible = false;

  function render() {
    pause.textContent = paused ? '▶' : '❚❚';
    pause.setAttribute('aria-pressed', String(paused));
    pause.setAttribute('aria-label', paused ? 'Play the funding reel' : 'Pause the funding reel');
  }

  function sync() {
    render();
    if (paused || !visible || document.hidden) {
      video.pause();
      return;
    }
    video.play().catch(error => {
      if (error.name === 'AbortError') return;
      paused = true;
      render();
    });
  }

  pause.addEventListener('click', () => {
    paused = !paused;
    sync();
  });
  sound.addEventListener('click', () => {
    video.muted = !video.muted;
    sound.textContent = video.muted ? 'Sound on' : 'Mute';
    sound.setAttribute('aria-pressed', String(!video.muted));
  });
  motion.addEventListener('change', () => {
    if (motion.matches) paused = true;
    sync();
  });
  document.addEventListener('visibilitychange', sync);
  new IntersectionObserver(([entry]) => {
    visible = entry.intersectionRatio >= 0.4;
    sync();
  }, { threshold: 0.4 }).observe(video);
  render();
});
