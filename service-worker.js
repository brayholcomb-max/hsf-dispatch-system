/* HSF Driver Tool service worker.
   Cache-first for everything we ship, so a driver with no signal still gets
   the full app, the package photos and both QR codes.
   Release marker (changes every deploy so the SW bytes change):
   Driver build 4.8.6 / hsf-driver-v23

   5.0C: the Driver cache never touches the shared-data API or the Operator app.
   Both are live-data surfaces where a cached copy is always wrong, so the fetch
   handler RETURNS before any respondWith() or cache work for those paths. */

importScripts('./precache-manifest.js');

var CACHE = self.HSF_CACHE;
var PRECACHE = self.HSF_PRECACHE || [];

/* THE SHELL, and the bug that made this its own function.

   The host 308-redirects /index.html to /. `cache.add()` refuses to store a
   redirected response — it throws — and install() swallows per-file failures so
   one 404 cannot wipe the precache. The two together meant './index.html' was
   NEVER in the cache, silently, on every build. The navigation handler looks up
   './index.html', found nothing, and fell through to the network: fine on
   Wi-Fi, "Not cached yet" with no signal, and blank or stuck whenever the
   network was reachable-but-dead. Toggling Safari to Desktop and back forced a
   fresh navigation, which is why that appeared to "fix" it.

   So the shell is fetched once, followed through its redirect deliberately, and
   stored under BOTH keys the app can ask for. */
function cacheShell(cache) {
  return fetch('./', { cache: 'reload' }).then(function (res) {
    if (!res || !res.ok) return null;
    /* res may be `redirected`; building a fresh Response from its body drops
       that flag, which is what makes it storable. */
    return res.blob().then(function (body) {
      var copy = function () {
        return new Response(body, {
          status: 200,
          statusText: 'OK',
          headers: { 'Content-Type': res.headers.get('Content-Type') || 'text/html; charset=utf-8' }
        });
      };
      return Promise.all([
        cache.put('./', copy()),
        cache.put('./index.html', copy())
      ]);
    });
  }).catch(function () { return null; });
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      /* Added one at a time: a single 404 must not throw away the whole
         precache the way cache.addAll() would. */
      return Promise.all(PRECACHE.map(function (url) {
        /* The shell is handled separately, below — see cacheShell. */
        if (url === './' || url === './index.html') return null;
        var req;
        try { req = new Request(url, { cache: 'reload' }); }
        catch (e) { req = url; }
        return cache.add(req).catch(function () { return null; });
      })).then(function () { return cacheShell(cache); });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;

  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;   // leave third-party requests alone

  /* Never intercept the API or the Operator app: return before respondWith(). */
  if (url.pathname.indexOf('/api/') === 0 || url.pathname.indexOf('/operator/') === 0) return;

  /* Navigations always resolve to the cached shell so the app opens offline
     even at a URL that was never visited before (e.g. a deep hash link). */
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html', { ignoreSearch: true }).then(function (hit) {
        /* Either key is a valid shell. Asking for only one is what hid the
           missing-shell bug for so long. */
        return hit || caches.match('./', { ignoreSearch: true });
      }).then(function (cached) {
        if (cached) {
          /* Deliberately NOT refreshed in the background. The shell must match
             the scripts in this cache generation; replacing it underneath them
             is exactly the skew that broke cold boots. A new shell arrives with
             the next cache version, which is installed as a complete set. */
          return cached;
        }
        /* No shell cached. Serve from the network and repair the cache so the
           next cold open works offline instead of failing the same way. */
        return fetch(req).then(function (res) {
          caches.open(CACHE).then(cacheShell).catch(function () {});
          return res;
        }).catch(function () {
          return new Response(
            '<!DOCTYPE html><meta charset="utf-8"><title>Offline</title>' +
            '<body style="font:17px -apple-system,sans-serif;padding:24px">' +
            '<h1>Not cached yet</h1>' +
            '<p>Open this tool once with a signal and tap “Prepare for offline use”.</p>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8' }, status: 200 }
          );
        });
      })
    );
    return;
  }

  /* 5.0F — code is served STRICTLY from one cache generation.

     This used to be stale-while-revalidate: serve the cached copy, then quietly
     write the network copy back into the SAME cache. That is what produced the
     bug the owner hit on his iPhone. Each file refreshed on its own schedule,
     so a phone could end up running a new index.html against a
     still-cached old app.js — or a new app.js against old sop-data.js. Mixed
     generations throw during boot, and a throw during boot is a blank screen.
     Toggling Safari to Desktop and back "fixed" it only because that forces a
     fresh navigation that happens to re-pull the whole set.

     Now: every deploy bumps HSF_CACHE, install() fills the new cache
     completely, activate() switches over, and within a generation the bytes
     never change. All-or-nothing, which is the only version of this that is
     actually safe. The deploy script refuses to ship changed driver code
     without a cache bump, so updates still reach phones. */
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (cached) {
      if (cached) return cached;
      return fetch(req).then(function (res) {
        /* Something we ship but did not precache (or a first-run miss): store
           it in the CURRENT generation so the next cold boot has it. */
        if (res && res.ok && res.type === 'basic') {
          var copy = res.clone();
          var key = url.origin + url.pathname;
          caches.open(CACHE).then(function (c) { c.put(key, copy); }).catch(function () {});
        }
        return res;
      }).catch(function () {
        /* Never let an offline fetch surface as an uncaught error. */
        return new Response('', { status: 504, statusText: 'Offline' });
      });
    })
  );
});
