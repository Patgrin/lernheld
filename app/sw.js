// Service Worker: App-Dateien offline verfügbar, Updates „Netzwerk zuerst“.
// Daten (Supabase) werden nie zwischengespeichert. Laufende Lerneinheiten liegen in IndexedDB und
// überstehen daher jedes Update. Bei Änderungen VERSION erhöhen (räumt alte Caches auf).
const VERSION = 'lernheld-1.0.0';
const ASSETS = [
  './', './index.html', './style.css', './manifest.webmanifest',
  './js/app.js', './js/api.js', './js/config.js', './js/store.js', './js/session.js', './js/photos.js', './js/ui.js',
  './js/lib/dates.js', './js/lib/points.js', './js/lib/timer.js', './js/lib/plan.js',
  './js/views/common.js', './js/views/child.js', './js/views/parent.js', './js/views/proofs.js',
  './js/vendor/supabase.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Supabase & Fotos nie cachen
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok && !url.search) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))));
});
