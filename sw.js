const V = 'live-room-1';
const FILES = [
    './',
    'index.html',
    'manifest.webmanifest',
    'css/style.css',
    'js/engine.js',
    'js/state.js',
    'js/band.js',
    'js/store.js',
    'js/controls.js',
    'js/app.js',
    'fonts/barlow-semi-condensed-500.woff2',
    'fonts/barlow-semi-condensed-700.woff2',
    'fonts/courier-prime-400.woff2',
    'fonts/courier-prime-700.woff2',
    'fonts/covered-by-your-grace-400.woff2',
    'img/walnut.webp',
    'img/metal.webp',
    'img/brass.webp',
    'img/hammer.webp',
    'img/icon-192.png',
    'img/icon-512.png',
    'img/apple-touch-icon.png',
    'img/favicon.png',
  ];
self.addEventListener('install', (e) =>
    e.waitUntil(
          caches
            .open(V)
            .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
            .then(() => self.skipWaiting()),
        ),
                      );
self.addEventListener('activate', (e) =>
    e.waitUntil(
          caches
            .keys()
            .then((k) =>
                      Promise.all(k.filter((x) => x.startsWith('live-room-') && x !== V).map((x) => caches.delete(x))),
                        )
            .then(() => self.clients.claim()),
        ),
                      );
self.addEventListener('fetch', (e) => {
    if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
    e.respondWith(
          caches
            .match(e.request, { ignoreSearch: true })
            .then(
                      (r) =>
                                  r ||
                                  fetch(e.request).catch(() =>
                                                e.request.mode === 'navigate' ? caches.match('index.html') : Response.error(),
                                                                   ),
                    ),
        );
});
