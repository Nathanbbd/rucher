// Garde les deux jeux en mémoire pour pouvoir jouer sans réseau.
const CACHE = 'jeux-v72';
const FILES = [
  './', './index.html', './manifest.webmanifest',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
  './quai/', './quai/index.html', './quai/manifest.webmanifest',
  './quai/icons/icon-180.png', './quai/icons/icon-192.png', './quai/icons/icon-512.png',
  './s2/', './s2/index.html', './s2/manifest.webmanifest', './s2/icons/icon-192.png', './s2/icons/icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Pages : le réseau d'abord (pour recevoir les mises à jour), la copie en cache sinon.
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res; })
        .catch(() => caches.match(req, { ignoreSearch: true })
          .then(r => r || caches.match(url.pathname.includes('/quai') ? './quai/index.html' : './index.html')))
    );
    return;
  }

  // Polices Google : gardées en cache dès la première fois.
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res;
      }).catch(() => new Response('', { status: 503 })))
    );
    return;
  }

  // Le reste : le cache d'abord.
  if (url.origin === location.origin) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req)));
  }
});
