const VERSION = 6; // raise together with APP_VERSION in js/core.js: it tells open windows to update
/* Offline support. The app's own files come from the network when there is one,
   so updates arrive by themselves; the large libraries come from the cache.
   Raise VENDOR when anything in vendor/ changes. */
const VENDOR = 'mypdf-vendor-1', SHELL = 'mypdf-shell';
const vendor = ['pdf.js', 'pdf.worker.js', 'pdf-lib.js', 'fontkit.js', 'pdf-fonts.js', 'pdf-cmaps.js', 'ocr.js', 'sign-fonts.js'].map((f) => `vendor/${f}`);
const shell = ['./', 'index.html', 'manifest.webmanifest', 'css/style.css', 'icons/icon.svg', 'icons/icon-192.png',
  ...['icons', 'core', 'items', 'export', 'certificate', 'viewer', 'detect', 'tables', 'pages', 'panel', 'dialogs', 'main'].map((f) => `js/${f}.js`)];

self.addEventListener('install', (e) => {
  e.waitUntil(Promise.all([caches.open(SHELL).then((c) => c.addAll(shell.map((u) => new Request(u, { cache: 'reload' })))), caches.open(VENDOR).then(async (c) => { for (const u of vendor) if (!(await c.match(u))) await c.add(u); })]).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('mypdf-') && k !== VENDOR && k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  if (url.pathname.includes('/vendor/')) {
    e.respondWith(caches.open(VENDOR).then(async (c) => (await c.match(e.request)) || fetch(e.request)));
    return;
  }
  // Always check for a newer copy, or an update could take ten minutes to show.
  e.respondWith(fetch(url.href, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(SHELL).then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});
