const SW_VERSION = 'vacif-picklebeer-v1';

self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

// Network-first pass-through: satisfies Chrome Android PWA installability
// without serving stale Supabase / LiveKit / live scoreboard data.
self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') return;
    event.respondWith(fetch(event.request));
});
