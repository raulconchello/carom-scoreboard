// Network first, cache as fallback: the scoreboard keeps loading even if the
// connection drops in the middle of a game. All language pages are cached up
// front so switching language also works offline.
const CACHE = 'carom-v2';
const PRECACHE = /*@PRECACHE@*/[];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.allSettled(PRECACHE.map(u => c.add(u)))));
  self.skipWaiting();
});

self.addEventListener('activate', e => e.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));

self.addEventListener('fetch', e => {
  const req = e.request;
  // Only same-origin GETs: analytics and other third-party requests go straight to the network.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000));
  e.respondWith(
    Promise.race([fetch(req), timeout])
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true })
        .then(r => r || (req.mode === 'navigate' ? caches.match('./') : Response.error())))
  );
});
