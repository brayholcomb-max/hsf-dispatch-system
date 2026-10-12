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
 * WHAT A NOTIFICATION SAYS AND WHERE IT GOES (notify-deeplink-1). HSF sends a BODILESS push, so on
 * receipt this worker asks HSF for the alert that push was about, proving which phone it is with its
 * own push endpoint. The answer is THAT PUSH'S OWN alert (HSF hands each pushed alert out once, oldest
 * first), with its title, its body, and its target: the screen and the exact place on it, the
 * notification_id (the alert's row) and the task_id (the canonical work it points to). All of it is
 * stored on the notification itself, so a tap opens what THAT notification said, never "the newest
 * alert": two pushes 25 seconds apart open their own places. If the question cannot be answered (no
 * signal, an old server) the fallback below is shown, because a push that shows nothing gets the
 * subscription revoked. */

var SW_VERSION = 'op-sw-3';
var FALLBACK = { title: 'High School Firewood', body: 'Something needs you. Tap to see what.',
                 tag: 'hsf-alert', url: '/operator/#today' };

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (event) {
  /* `userVisibleOnly` was promised at subscribe time, so a notification MUST be shown for every
     push. Every alert has its own tag, so two alerts stack on the lock screen and a repeat of the
     same alert replaces itself instead of adding a second banner. */
  event.waitUntil(
    self.registration.pushManager.getSubscription().then(function (sub) {
      if (!sub) return FALLBACK;
      return fetch('/api/push/latest', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }), cache: 'no-store'
      }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { return (j && j.body) ? j : FALLBACK; });
    }).catch(function () { return FALLBACK; }).then(function (n) {
      /* AN OPEN APP UPDATES ITS OWN LIST IN PLACE. The canonical task (TODAY, the feed) is re-read by
         the app; no second card and no in-app banner is added for the same task. */
      var told = self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
        list.forEach(function (c) {
          if (c.url.indexOf('/operator/') !== -1 && c.postMessage) {
            try { c.postMessage({ type: 'hsf-alert', notification_id: n.notification_id || null, task_id: n.task_id || null }); } catch (e) { /* nothing */ }
          }
        });
      }).catch(function () { /* nothing */ });
      return Promise.resolve(told).then(function () {
        return self.registration.showNotification(n.title || FALLBACK.title, {
          body: n.body || FALLBACK.body,
          tag: n.tag || FALLBACK.tag,
          renotify: true,
          data: { url: n.url || FALLBACK.url, target: n.target || null,
                  notification_id: n.notification_id || null, task_id: n.task_id || null }
        });
      });
    })
  );
});

/* A TAP OPENS WHAT THE TAPPED NOTIFICATION SAID. The address comes from that notification's own
   data. An Operator window that is already open is focused and sent there (client.navigate, which
   fires the app's hashchange; if the browser refuses it, a message the app also understands);
   otherwise a new window opens at the address. */
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var d = event.notification.data || {};
  var url = d.url || '/operator/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (c.url.indexOf('/operator/') !== -1) return goTo(c, url);
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
      return null;
    })
  );
});

function goTo(client, url) {
  var nav;
  try { nav = client.navigate(url); } catch (e) { nav = Promise.reject(e); }
  return Promise.resolve(nav).then(function (c) {
    var w = c || client;
    return 'focus' in w ? w.focus() : null;
  }, function () {
    try { client.postMessage({ type: 'hsf-open', url: url }); } catch (e) { /* nothing */ }
    return 'focus' in client ? client.focus() : null;
  });
}
