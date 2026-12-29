// Keeps the whole page on the phone, so it opens at once. tools/build_web.mjs fills in the version and the file list;
// new board software has a new version, which replaces the stored copy as a whole.
const CACHE = 'remote-__VERSION__', FILES = __FILES__;
self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(CACHE);
  for (const f of FILES) {   // one after the other: each connection costs the board memory
    const r = await fetch(f, { cache: 'reload' });
    if (!r.ok) throw new Error(f);
    await c.put(f, r);
  }
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  const key = e.request.mode === 'navigate' || u.pathname === '/' ? '/index.html' : u.pathname;
  e.respondWith(caches.open(CACHE).then(c => c.match(key)).then(hit => hit ?? fetch(e.request)));
});
