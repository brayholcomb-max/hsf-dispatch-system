/* HSF Driver Tool service worker.
   Cache-first for everything we ship, so a driver with no signal still gets
   the full app, the package photos and both QR codes.
   Release marker (changes every deploy so the SW bytes change):
   Driver build 4.9.10 / hsf-driver-v35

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
    /* 5.0H.62 — a shell that did not arrive is a FAILED INSTALL, not a null.
       See the install handler below for why swallowing this was the bug. */
    if (!res || !res.ok) throw new Error('shell fetch failed');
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
  });
}

/* Which files a cold, signal-less Driver boot cannot do without. Read from the
   critical list the app itself checks, so the two can never disagree about what
   "ready" means. */
function criticalUrls() {
  var out = [];
  var list = self.HSF_CRITICAL || [];
  for (var i = 0; i < list.length; i++) {
    var u = list[i] && list[i].url;
    if (u && u !== './' && u !== './index.html') out.push(u);
  }
  return out;
}

self.addEventListener('install', function (event) {
  /* AN INCOMPLETE GENERATION MUST NEVER REPLACE A COMPLETE ONE (5.0H.62).
   *
   * THE CONTRADICTION THIS RESOLVES. The comments in this file said a Driver
   * cache generation is installed as a complete set. The code did the opposite:
   * every `cache.add()` failure was caught and turned into `null`, `cacheShell`
   * caught its own failure and resolved `null`, so install ALWAYS succeeded.
   * `skipWaiting()` then activated the new worker and `activate` deleted every
   * older cache.
   *
   * So one transient fetch miss during an update — a flaky moment on the way
   * out of the driveway — was enough to throw away a complete, working offline
   * generation and replace it with one that is missing app.js. The phone then
   * gets to the barn, has no signal, and does not load. That is a credible
   * explanation class for the field complaint, and it is the reason this is now
   * genuinely all-or-nothing.
   *
   * The rule the platform gives us for free: IF INSTALL REJECTS, THE BROWSER
   * DISCARDS THE NEW WORKER AND THE OLD ONE STAYS ACTIVE WITH ITS CACHE INTACT.
   * So the correct implementation of "all or nothing" is to let a critical
   * failure throw.
   *
   * Non-critical assets keep the old forgiving behaviour, because a missing
   * reference photo is a worse reason to strand a driver on an old build than
   * it is a reason to ship without the photo. */
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      var critical = criticalUrls();
      var isCritical = {};
      critical.forEach(function (u) { isCritical[u] = true; });

      /* CRITICAL: any rejection propagates and fails the whole install. */
      var mustHave = Promise.all(critical.map(function (url) {
        var req;
        try { req = new Request(url, { cache: 'reload' }); }
        catch (e) { req = url; }
        return cache.add(req).catch(function (err) {
          throw new Error('critical asset missing: ' + url + ' (' + err + ')');
        });
      }));

      /* OPTIONAL: a single 404 must not throw away the whole precache. */
      var niceToHave = Promise.all(PRECACHE.map(function (url) {
        if (url === './' || url === './index.html') return null;
        if (isCritical[url]) return null;                 // already required above
        var req;
        try { req = new Request(url, { cache: 'reload' }); }
        catch (e) { req = url; }
        return cache.add(req).catch(function () { return null; });
      }));

      /* The shell last, and it is critical: a missing shell is a blank screen. */
      return mustHave
        .then(function () { return niceToHave; })
        .then(function () { return cacheShell(cache); })
        .then(function () { return verifyComplete(cache); })
        .catch(function (err) {
          /* LEAVE NOTHING HALF-BUILT BEHIND. The browser will discard this
             worker; delete the partial cache too so a later install starts
             clean and `checkOfflineReady` can never find a half-generation. */
          return caches.delete(CACHE).catch(function () { return null; })
            .then(function () { throw err; });
        });
    }).then(function () { return self.skipWaiting(); })
  );
});

/* Prove it rather than assume it: every critical URL, plus both shell keys,
   must actually answer from the cache before this generation is installed. */
function verifyComplete(cache) {
  var urls = criticalUrls().concat(['./', './index.html']);
  return Promise.all(urls.map(function (u) {
    return cache.match(u).then(function (hit) {
      if (!hit) throw new Error('critical asset did not store: ' + u);
      return true;
    });
  }));
}

self.addEventListener('activate', function (event) {
  /* The old generation is only retired once the new one is proven complete.
     Install already guarantees that — activation cannot happen otherwise — but
     this is the belt to install's braces, because deleting a driver's only
     working offline copy is not a mistake worth making twice. */
  event.waitUntil(
    caches.open(CACHE).then(verifyComplete).then(function () {
      return caches.keys().then(function (keys) {
        return Promise.all(keys.map(function (k) {
          return k === CACHE ? null : caches.delete(k);
        }));
      });
    }).catch(function () {
      /* Incomplete: keep every older cache. A stale-but-working Driver app is
         infinitely better than a current-but-blank one. */
      return null;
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
