// App files (html/js/css) are network-first so updates show up immediately, with the cache as the offline fallback.
// The big, never-changing vendor files (OCR, PDF, RAR) are cache-first and cached the first time they are used.
const CACHE = 'comic-reader-v6';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'source.js', 'ocr.js', 'text.js', 'paddle.js', 'panels.js', 'store.js', 'split.js', 'words.txt', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const store = (res) => {
    if (res.ok && res.status === 200) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  };
  if (url.pathname.includes('/vendor/')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then(store)));
  } else {
    e.respondWith(fetch(req, { cache: 'no-cache' }).then(store).catch(() => caches.match(req)));
  }
});
