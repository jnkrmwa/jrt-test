// Service worker: caches the app shell so the app installs and opens fast. Data always comes live from the API.
const CACHE = 'jrt-shell-v166';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'config.js', 'manifest.webmanifest', 'icons/icon-192.png'];

// the API address for the popup buttons (config.js sets window.JRT_API_URL; there is no window in a service worker)
self.window = self;
try { importScripts('config.js'); } catch (e) { /* no config: popup buttons open the app instead */ }

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// same-origin GET: network first (so updates show at once), cache as fallback when offline
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // cache: 'no-cache' = always ask GitHub whether the file changed (GitHub lets phones keep files 10 min otherwise)
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
});

// push popup (sent by the phone sender): {title, body, url}
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'JRT App', {
    body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url: d.url || '', reply: d.reply || null }, tag: d.tag,
    actions: d.actions || [], requireInteraction: !!d.urgent, vibrate: d.urgent ? [300, 150, 300, 150, 300] : undefined, renotify: !!d.tag
  }).then(() => d.reply ? self.clients.matchAll({ type: 'window', includeUncontrolled: true })     // gate delivery: an open app shows
    .then(list => list.forEach(c => c.postMessage({ ask: d.reply.id }))) : null));                  // its full-screen answer screen now
});

// a popup button (gate delivery: Allow / Leave at gate): answer straight to the API, then confirm with a small popup
async function replyFromPopup(n, answer) {
  const r = n.data.reply;
  const labels = { up: '✅ Allow', gate: '📦 Leave at gate', back: '⛔ Send back' };
  try {
    const res = await fetch(self.JRT_API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'gateReply', id: r.id, key: r.key, login: r.login, answer }) });
    const j = await res.json();
    if (!j.ok) throw new Error(j.error || 'failed');
    await self.registration.showNotification('Told the gate: ' + labels[j.data.reply || answer], {
      body: j.data.already ? 'Someone in your flat already answered.' : 'The guard sees your answer now.',
      icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'ask-' + r.id, data: { url: '#gate' } });
  } catch (err) {
    await self.registration.showNotification('⚠️ Could not reach the gate', { body: String(err.message || err) + ' - open the app to answer.',
      icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'ask-' + r.id, data: { url: '#gate' } });
  }
}

// tap on the popup: bring the open app forward (on that tab), or open it
self.addEventListener('notificationclick', e => {
  e.notification.close();
  if (e.action && e.notification.data && e.notification.data.reply && self.JRT_API_URL) {
    e.waitUntil(replyFromPopup(e.notification, e.action));
    return;
  }
  const target = new URL('./' + (e.notification.data.url || ''), self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const link = String(e.notification.data.url || '').replace(/^#/, '');
    for (const c of list) if (c.url.startsWith(self.registration.scope)) {     // app already open: tell it which page to show
      c.postMessage({ open: link });
      return c.focus();
    }
    return self.clients.openWindow(target);
  }));
});
