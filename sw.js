// Offline support. Online: always fetch the latest files (so updates show up
// on the next launch). Offline or slow network: fall back to the saved copy.

const CACHE = 'inkwell-v5';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/core.js',
  './js/db.js',
  './js/dialog.js',
  './js/editor.js',
  './js/export.js',
  './js/ink.js',
  './js/items.js',
  './js/library.js',
  './js/pages-panel.js',
  './js/paper.js',
  './js/pen.js',
  './js/popover.js',
  './js/recorder.js',
  './js/render.js',
  './js/review.js',
  './js/settings.js',
  './js/shapes.js',
  './js/srs.js',
  './js/study.js',
  './js/theme.js',
  './js/util.js',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];
const NETWORK_TIMEOUT = 2500;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const fromNetwork = fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  fromNetwork.catch(() => {});
  const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT));
  try {
    const res = await Promise.race([fromNetwork, timeout]);
    if (res) return res;
  } catch {
    /* offline */
  }
  const cached = await cache.match(req, { ignoreSearch: true });
  if (cached) return cached;
  return fromNetwork; // nothing cached: wait for the network after all
}
