// Keeps the app's screens on the phone, so it can still open and say "PC unreachable".
// It never stores status data and never queues commands.
const CACHE = 'vatsim-remote-shell';
const HOME = new URL('./', location.href).href; // works on GitHub Pages and on your PC
async function saveShell() {
  const cache = await caches.open(CACHE);
  const page = await fetch(HOME, { cache: 'no-store' });
  if (!page.ok) return;
  const html = await page.clone().text();
  const assets = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)].map((m) => HOME + m[1]);
  await cache.addAll(assets);
  await cache.put(HOME, page);
  for (const k of await cache.keys()) {
    if (k.url !== HOME && !assets.includes(k.url)) await cache.delete(k);
  }
}
self.addEventListener('install', (e) => e.waitUntil(saveShell().then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    e.respondWith((async () => {
      const cached = await caches.match(HOME);
      if (!cached) return fetch(e.request);
      e.waitUntil(saveShell().catch(() => {}));
      return cached;
    })());
  } else if (url.href.startsWith(HOME + 'assets/')) {
    e.respondWith(caches.match(url.href).then((r) => r ?? fetch(e.request)));
  }
});

// ATC alerts. The message was encrypted by your PC for this phone only.
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* still show something: iOS requires it */ }
  e.waitUntil(self.registration.showNotification(m.title || 'VATSIM Remote', { body: m.body || '', tag: m.tag, icon: HOME + 'icon-192.png' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((all) => all[0] ? all[0].focus() : self.clients.openWindow(HOME)));
});
