const V = 'glyco-direct-v3';
const FILES = ['./', './index.html', './app.js', './style.css', './relay.gs', './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './fonts/poppins-medium.woff2', './fonts/poppins-bold.woff2',
  ...['present','wave','sit','think','oops','thumbs','cheer','cool','love','ear','clap'].map((n) => './img/' + n + '.webp')];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.location.origin)) return;
  e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(V).then((ch) => ch.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
});
