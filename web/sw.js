// Guarda la app para que abra rápido y sin conexión. Siempre intenta antes la
// red, así que las mejoras llegan solas. Los datos los guarda movil.js.
const BOX = 'tft-app-1';
const FILES = ['./', 'app.js', 'core.js', 'movil.js', 'coach.json', 'style.css', 'icon.svg', 'manifest.webmanifest'];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(BOX).then((c) => c.addAll(FILES))); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const box = await caches.open(BOX);
    try {
      const r = await fetch(e.request, { cache: 'no-cache' });
      if (r.ok) await box.put(e.request, r.clone());
      return r;
    } catch (err) {
      const hit = await box.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
