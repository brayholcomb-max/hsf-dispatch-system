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
 * all — and the sentence below is a constant held here. That is what makes the
 * privacy guarantee structural: a lock screen in a coffee shop cannot show a
 * customer's name because the message never carried one. */

var TEXT = 'HSF: a customer follow-up is due';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (event) {
  /* `userVisibleOnly` was promised at subscribe time, so a notification MUST be
     shown for every push — a silent one gets the subscription revoked by the
     browser. The tag collapses several due follow-ups into one line rather than
     stacking a pile of identical alerts. */
  event.waitUntil(
    self.registration.showNotification('High School Firewood', {
      body: TEXT,
      tag: 'hsf-followup',
      renotify: false,
      data: { url: '/operator/#today' }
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
