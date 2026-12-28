/* Service worker: push notifications + offline app shell. Never caches /api. */
const CACHE = 'jr-shell-v4';
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/offline.html', '/icon-192.png']).catch(() => {}))); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request; const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') { // network first, fall back to cached shell when offline
    e.respondWith(fetch(req).then((r) => { const c = r.clone(); caches.open(CACHE).then((x) => x.put('/', c)); return r; }).catch(() => caches.match('/').then((r) => r || caches.match('/offline.html'))));
    return;
  }
  if (url.pathname.startsWith('/assets/') || /\.(png|svg|webmanifest)$/.test(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => { const c = r.clone(); caches.open(CACHE).then((x) => x.put(req, c)); return r; })));
  }
});

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { title: 'Job Reminder', body: event.data ? event.data.text() : '' }; }
  const actions = [{ action: 'open', title: 'View details' }];
  if (d.applyUrl) actions.unshift({ action: 'apply', title: 'Open apply page' });
  event.waitUntil(self.registration.showNotification(d.title || 'Job Reminder', {
    body: d.body || '', tag: d.tag || 'job-reminder', renotify: true,
    icon: '/icon-192.png', badge: '/icon-192.png', actions,
    requireInteraction: !!d.urgent, silent: !!d.silent,
    vibrate: d.vibrate === false ? undefined : (d.urgent ? [300, 120, 300, 120, 600] : [200, 100, 200]),
    data: { url: d.url || '/', applyUrl: d.applyUrl || null, notificationId: d.notificationId || null, ring: !!d.urgent },
  }));
  if (d.urgent) event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => all.forEach((c) => { if (c.visibilityState === 'visible') c.postMessage({ type: 'ring', url: d.url || '/', title: d.title || '', body: d.body || '' }); })));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const ringUrl = '/ring?' + new URLSearchParams({ u: data.url || '/', t: event.notification.title || '', b: event.notification.body || '' });
  const target = event.action === 'apply' && data.applyUrl ? data.applyUrl : (data.ring ? ringUrl : (data.url || '/'));
  event.waitUntil((async () => {
    if (/^https?:\/\//.test(target) && new URL(target).origin !== location.origin) { await clients.openWindow(target); return; }
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) { await c.focus(); c.postMessage({ type: 'navigate', url: target }); return; } }
    await clients.openWindow(target);
  })());
});
