// Oflayn işləmək üçün tətbiq faylları keşlənir
const CACHE = 'skaner-v11';
const FILES = [
  './', 'index.html', 'css/style.css', 'js/app.js', 'js/scanner.js', 'js/pdf.js', 'js/store.js', 'js/detect-worker.js', 'js/ai.js', 'js/ai-worker.js', 'js/ocr.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

// Böyük AI faylları ayrıca, versiyadan asılı olmayan keşdə saxlanır (hər yeniləmədə yenidən yüklənməsin)
const BIG = 'skaner-ai-v1';

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== BIG).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Əvvəlcə şəbəkə (yeniləmələr dərhal gəlsin), internet yoxdursa keş
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/models/') || url.pathname.includes('/vendor/')) {
    // Keş əvvəl: model və AI mühərriki bir dəfə yüklənir, sonra oflayn işləyir
    e.respondWith(caches.open(BIG).then(c => c.match(e.request, { ignoreSearch: true }).then(hit => hit ||
      fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }))));
    return;
  }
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
