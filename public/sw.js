// Network first, cache as fallback: the scoreboard keeps loading even if the
// server is unreachable in the middle of a game.
const CACHE = 'carambola-v1';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./'])));
  self.skipWaiting();
});

self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000));
  e.respondWith(
    Promise.race([fetch(e.request), timeout])
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match('./')))
  );
});
