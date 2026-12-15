// Service Worker: hält die App-Dateien offline bereit.
// Strategie: aus dem Cache antworten, im Hintergrund aktualisieren -> Updates greifen beim nächsten Start.
const VERSION = 'karteikasten-v1.3.0';
const FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/db.js',
  'js/proto.js',
  'js/util.js',
  'js/scheduler.js',
  'js/importer.js',
  'js/collection.js',
  'js/render.js',
  'js/backup.js',
  'js/claude.js',
  'lib/ts-fsrs.js',
  'lib/sql-wasm.js',
  'lib/sql-wasm.wasm',
  'lib/jszip.min.js',
  'lib/fzstd.js',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' umgeht den HTTP-Cache, damit wirklich die neue Version gespeichert wird
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const update = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => null);
      if (cached) {
        e.waitUntil(update);
        return cached;
      }
      return (await update) || new Response('Offline', { status: 503 });
    }),
  );
});
