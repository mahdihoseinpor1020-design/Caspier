/* Caspier service worker — keeps the app opening instantly and offline.
   • HTML: network first (4 s), then the cached copy. A new deploy therefore shows up on the next open, never stale for long.
     The server marks what it sent in x-caspier-doc: only the real app ("app") is ever cached; the gate page is never stored, and
     receiving it (not approved / signed out / suspended) deletes the cached app, so an account that lost access cannot reopen it offline.
   • Icons / manifest: cache first.
   • /api/* and anything that is not a same-origin GET is NEVER touched: no session, answer or account data is ever cached here.
   BUILD is replaced at build time with a hash of index.html, so every release gets its own cache and the old one is deleted. */
'use strict';
const BUILD = '__BUILD__';
const CACHE = 'caspier-' + BUILD;
const SHELL = ['/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/icons/favicon-64.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k.indexOf('caspier-') === 0 && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function pageFallback() { return caches.match('/', { ignoreSearch: true }); }
function networkFirst(req) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r) => { if (!settled && r) { settled = true; resolve(r); } };
    const timer = setTimeout(() => { pageFallback().then(finish); }, 4000);
    fetch(req).then((r) => {
      clearTimeout(timer);
      if (r.ok && r.type === 'basic') {
        const kind = r.headers.get('x-caspier-doc');
        if (kind === 'app') { const copy = r.clone(); caches.open(CACHE).then((c) => c.put('/', copy)).catch(() => {}); }
        else if (kind === 'gate') caches.open(CACHE).then((c) => c.delete('/')).catch(() => {});
        finish(r); return;
      }
      if (r.type === 'opaqueredirect') { finish(r); return; }
      pageFallback().then((c) => finish(c || r));
    }).catch(() => { clearTimeout(timer); pageFallback().then((c) => finish(c || Response.error())); });
  });
}
function cacheFirst(req) {
  return caches.match(req).then((hit) => hit || fetch(req).then((r) => {
    if (r.ok && r.type === 'basic') { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}); }
    return r;
  }));
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.indexOf('/api/') === 0) return;
  if (req.mode === 'navigate') { e.respondWith(networkFirst(req)); return; }
  if (/^\/(icons\/|manifest\.webmanifest$)/.test(url.pathname)) e.respondWith(cacheFirst(req));
});
