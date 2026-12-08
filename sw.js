// Alpha HUD service worker: app shell offline, map tiles and libraries cached as they are used.
const SHELL = 'hud-shell-v1.12.0';
const RUNTIME = 'hud-runtime-v1';
const FILES = ['./', 'index.html', 'js/app.js', 'js/route.js', 'js/ble.js', 'js/map.js', 'js/physics.js', 'data/route.json', 'data/demo.json', 'data/demo_pm.json', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('hud-shell-') && k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // the tile index changes weekly: network first, cached copy when offline
  if (u.hostname === 'tiles.openfreemap.org' && u.pathname === '/planet') { e.respondWith(netFirst(e.request)); return; }
  // tiles, fonts, map library: cache first
  if (u.hostname.endsWith('openfreemap.org') || u.hostname.endsWith('gstatic.com') || u.hostname.endsWith('googleapis.com') || u.hostname === 'cdn.jsdelivr.net') { e.respondWith(cacheFirst(e.request)); return; }
  // own files: cache first, refresh in the background
  if (u.origin === location.origin) e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => { const net = fetch(e.request).then(r => { if (r.ok) caches.open(SHELL).then(c => c.put(e.request, r.clone())); return r; }).catch(() => hit); return hit || net; }));
});
async function cacheFirst(req) { const hit = await caches.match(req); if (hit) return hit; const r = await fetch(req); if (r.ok || r.type === 'opaque') (await caches.open(RUNTIME)).put(req, r.clone()); return r; }
async function netFirst(req) { try { const r = await fetch(req); if (r.ok) (await caches.open(RUNTIME)).put(req, r.clone()); return r; } catch (e) { const hit = await caches.match(req); if (hit) return hit; throw e; } }
