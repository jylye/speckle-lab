// Speckle Lab push worker. A push carries no data: ask the server what happened, then show it.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => e.waitUntil((async () => {
  let shown = false;
  try {
    const sub = await self.registration.pushManager.getSubscription();
    if (sub) {
      const r = await fetch('/api/push/pending', { method: 'POST', credentials: 'same-origin', headers: { 'X-SL': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      if (r.ok) for (const ev of (await r.json()).events || []) { shown = true; await self.registration.showNotification(ev.title, { body: ev.body, tag: 'sl-' + ev.id, data: { url: ev.url } }); }
    }
  } catch (err) { /* fall through */ }
  if (!shown) await self.registration.showNotification('Speckle Lab', { body: 'Something new in the lab.', tag: 'sl-generic', data: { url: '/' } });
})()));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) { await c.focus(); if ('navigate' in c) c.navigate(url).catch(() => {}); return; } }
    await self.clients.openWindow(url);
  })());
});
