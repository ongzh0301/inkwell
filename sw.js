// Offline support. Online: always fetch the latest files (so updates show up
// on the next launch). Offline or slow network: fall back to the saved copy.

const CACHE = 'inkwell-v18';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/core.js',
  './js/db.js',
  './js/diag.js',
  './js/dialog.js',
  './js/editor.js',
  './js/fullscreen.js',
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
  // Skip the browser's own cache so the saved copy never mixes old and new files.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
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
  let res = null;
  try {
    res = await Promise.race([fromNetwork, timeout]);
    // Only a good answer wins. A server hiccup (e.g. GitHub's brief "503" while it
    // publishes an update) falls back to the saved copy instead of breaking the app.
    if (res && res.ok) return res;
  } catch {
    /* offline */
  }
  const cached = await cache.match(req, { ignoreSearch: true });
  if (cached) return cached;
  return res || fromNetwork; // nothing saved yet: use whatever the network gives
}
