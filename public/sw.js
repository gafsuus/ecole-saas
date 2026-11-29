/* Service worker : rend l'application installable (PWA) et réactive hors-ligne pour la coque.
   Les données (/api) ne sont JAMAIS mises en cache : elles sont personnelles. */
const V = 'ecole-v3';
const SHELL = ['/', '/style.css', '/core.js', '/app.js', '/bi.js', '/plateforme.js', '/vendor/chart.umd.js', '/manifest.webmanifest', '/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(V).then(c => c.put(e.request, cp)); return r; })
    .catch(() => caches.match(e.request).then(m => m || caches.match('/'))));
});
