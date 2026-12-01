// Oflayn işləmək üçün tətbiq faylları keşlənir
const CACHE = 'skaner-v3';
const FILES = [
  './', 'index.html', 'css/style.css', 'js/app.js', 'js/scanner.js', 'js/pdf.js', 'js/store.js', 'js/detect-worker.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Əvvəlcə şəbəkə (yeniləmələr dərhal gəlsin), internet yoxdursa keş
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    // no-cache: brauzerin HTTP keşini keçib həmişə serverdən təzə versiyanı yoxla
    fetch(e.request, { cache: 'no-cache' })
      .then(r => {
        if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
