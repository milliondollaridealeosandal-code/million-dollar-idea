// Firebase auth is stored per browser origin. Keep the live site on its
// canonical hostname so navigation never silently switches auth sessions.
(() => {
  const host = location.hostname.toLowerCase();
  const canonicalHost = 'milliondollaridea.online';
  if (host !== 'www.milliondollaridea.online' && host !== 'milliondollaridea-96f8c.web.app') return;
  const target = new URL(location.href);
  target.protocol = 'https:';
  target.hostname = canonicalHost;
  target.port = '';
  location.replace(target.href);
})();
