/* The Operator's service worker. It exists for ONE reason: to receive a push
   and show a notification. It caches nothing.
 *
 * WHY IT CACHES NOTHING. The Operator app is a live-data surface — orders,
 * routes, money, what a driver is doing right now. A cached copy of any of that
 * is always wrong, and the Driver service worker deliberately returns before
 * touching /operator/ for exactly that reason. This worker keeps that rule:
 * every fetch goes to the network, because a stale price or a stale route is a
 * worse failure than an app that needs signal.
 *
 * WHAT A NOTIFICATION SAYS. HSF sends a BODILESS push — there is no payload at
 * all — so nothing a customer said can ride inside it. On receipt this worker
 * asks HSF what the newest alert for THIS phone was, proving which phone it is
 * with its own push endpoint, and gets back a fixed sentence for the category
 * ("A driver is still needed for Sat Sep 26.") and the screen to open. No
 * customer, driver or amount is ever in that answer (OCP1). If the question
 * cannot be answered — no signal, an old server — the fallback below is shown,
 * because a push that shows nothing gets the subscription revoked. */

var FALLBACK = { title: 'High School Firewood', body: 'HSF: something needs you. Open TODAY.',
                 tag: 'hsf-alert', url: '/operator/#today' };

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (event) {
  /* `userVisibleOnly` was promised at subscribe time, so a notification MUST be
     shown for every push. The tag is the category, so a second alert of the same
     kind replaces the first on the lock screen rather than stacking. */
  event.waitUntil(
    self.registration.pushManager.getSubscription().then(function (sub) {
      if (!sub) return FALLBACK;
      return fetch('/api/push/latest', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }), cache: 'no-store'
      }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { return (j && j.body) ? j : FALLBACK; });
    }).catch(function () { return FALLBACK; }).then(function (n) {
      return self.registration.showNotification(n.title || FALLBACK.title, {
        body: n.body || FALLBACK.body,
        tag: n.tag || FALLBACK.tag,
        renotify: true,
        data: { url: n.url || FALLBACK.url }
      });
    })
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || '/operator/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      /* If the Operator app is already open, go to it rather than opening a
         second copy. */
      for (var i = 0; i < list.length; i++) {
        if (list[i].url.indexOf('/operator/') !== -1 && 'focus' in list[i]) {
          list[i].navigate(url);
          return list[i].focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
      return null;
    })
  );
});
