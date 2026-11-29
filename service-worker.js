/* HSF Driver Tool service worker.
   Cache-first for everything we ship, so a driver with no signal still gets
   the full app, the package photos and both QR codes.
   Release marker (changes every deploy so the SW bytes change):
   Driver build 4.52.0 / hsf-driver-v129

   5.0C: the Driver cache never touches the shared-data API or the Operator app.
   Both are live-data surfaces where a cached copy is always wrong, so the fetch
   handler RETURNS before any respondWith() or cache work for those paths. */

importScripts('./precache-manifest.js');

var CACHE = self.HSF_CACHE;
/* order-photos-1: the page's own store of the customers' photos (driver-shared.mjs). Never an app generation. */
var ORDER_PHOTO_CACHE = 'hsf-order-photos';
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

/* ---------------------------------------------------------------------------
   THIS GENERATION IS THE ONLY ONE THAT MATTERS (FR1, 2026-09-25)
   ---------------------------------------------------------------------------
   Field evidence, Conrad's iPhone: the current worker was controlling, its
   generation was complete and the route was on the phone, and the readiness
   screen still said the update had only half finished. Activate had retired the
   old generation correctly; an old page then CREATED it again, because the page
   asked `caches.open(<the name it was loaded with>)` and open() creates. Nothing
   deleted it again until the next deploy, so every check in between counted two
   Driver caches and called it MIXED.

   So the worker, which owns its generation, now does three things itself:
     - answers the page's "which generation, and is it whole?" (the page never
       has to open a cache by name to find out);
     - re-fetches its own missing files when the page asks it to prepare;
     - deletes any OLDER Driver generation it finds, but ONLY once its own is
       proven complete. The only complete working copy is never the one to go,
       and a newer generation that is still installing is never touched.
   --------------------------------------------------------------------------- */
var PREFIX = String(CACHE || '').replace(/\d+$/, '');
var GEN = Number((String(CACHE || '').match(/(\d+)$/) || [])[1]);

/* OLDER generations only. While this worker is active the NEXT one may be
   installing, filling its own cache; deleting "everything that is not mine"
   from here would pull that cache out from under the install. The newer worker
   retires this one in its own activate, as it always has. */
function isOlderDriverCache(k) {
  if (!PREFIX || k === CACHE || String(k).indexOf(PREFIX) !== 0) return false;
  var n = Number(String(k).slice(PREFIX.length));
  return isFinite(GEN) && isFinite(n) && String(k).slice(PREFIX.length) !== '' && n < GEN;
}

/* What the page's OFFLINE READY check needs, measured against THIS worker's
   own critical list. Read-only: a generation that does not exist is reported
   as missing, never created. Either shell key satisfies both, as in app.js. */
function generationReport() {
  var list = self.HSF_CRITICAL || [];
  var all = function () {
    return list.map(function (c) { return { url: c.url, label: c.label || c.url }; });
  };
  return caches.has(CACHE).then(function (has) {
    if (!has) return { type: 'HSF_GENERATION', generation: CACHE, exists: false, complete: false, missing: all() };
    return caches.open(CACHE).then(function (cache) {
      return Promise.all(list.map(function (item) {
        return cache.match(item.url, { ignoreSearch: true }).then(function (hit) {
          if (hit) return null;
          if (item.url === './' || item.url === './index.html') {
            return cache.match(item.url === './' ? './index.html' : './', { ignoreSearch: true })
              .then(function (alt) { return alt ? null : item; });
          }
          return item;
        });
      })).then(function (res) {
        var missing = res.filter(Boolean).map(function (c) { return { url: c.url, label: c.label || c.url }; });
        return { type: 'HSF_GENERATION', generation: CACHE, exists: true,
                 complete: missing.length === 0, missing: missing };
      });
    });
  });
}

/* Retire other Driver generations, only when this one is provably whole. */
function sweepObsolete() {
  return caches.has(CACHE).then(function (has) {
    if (!has) return [];
    return caches.open(CACHE).then(verifyComplete).then(function () {
      return caches.keys();
    }).then(function (keys) {
      var old = keys.filter(isOlderDriverCache);
      return Promise.all(old.map(function (k) { return caches.delete(k); }))
        .then(function () { return old; });
    });
  }).catch(function () { return []; });
}

/* A navigation is when an old tab's leftovers are most likely to be found, and
   it costs nothing to look; at most once a minute per worker. */
var lastSweepAt = 0;
function sweepSoon() {
  var now = Date.now();
  if (now - lastSweepAt < 60000) return Promise.resolve([]);
  lastSweepAt = now;
  return sweepObsolete();
}

/* PREPARE FOR OFFLINE USE, done by the owner of the cache. Optional files that
   will not fetch are left for next time, exactly as install treats them. */
function refillOwn() {
  return caches.open(CACHE).then(function (cache) {
    return Promise.all(PRECACHE.map(function (url) {
      if (url === './' || url === './index.html') return null;
      return cache.match(url, { ignoreSearch: true }).then(function (hit) {
        if (hit) return null;
        var req;
        try { req = new Request(url, { cache: 'reload' }); }
        catch (e) { req = url; }
        return cache.add(req).catch(function () { return null; });
      });
    })).then(function () {
      return cache.match('./index.html').then(function (a) {
        return a ? cache.match('./') : null;
      }).then(function (both) {
        return both ? null : cacheShell(cache).catch(function () { return null; });
      });
    });
  });
}

self.addEventListener('message', function (event) {
  var data = (event && event.data) || {};
  if (data.type !== 'HSF_GENERATION' && data.type !== 'HSF_PREPARE') return;
  var port = event.ports && event.ports[0];
  var reply = function (msg) { try { if (port) port.postMessage(msg); } catch (e) { /* page gone */ } };
  var work = (data.type === 'HSF_PREPARE' ? refillOwn().catch(function () { return null; }) : Promise.resolve())
    .then(generationReport)
    .then(function (report) {
      return sweepObsolete().then(function (swept) { report.swept = swept; return report; });
    })
    .then(reply, function () {
      reply({ type: 'HSF_GENERATION', generation: CACHE, exists: false, complete: false,
              missing: [{ label: 'Could not read the offline cache' }] });
    });
  if (event.waitUntil) event.waitUntil(work);
});

self.addEventListener('activate', function (event) {
  /* The old generation is only retired once the new one is proven complete.
     Install already guarantees that — activation cannot happen otherwise — but
     this is the belt to install's braces, because deleting a driver's only
     working offline copy is not a mistake worth making twice. */
  event.waitUntil(
    caches.open(CACHE).then(verifyComplete).then(function () {
      return caches.keys().then(function (keys) {
        return Promise.all(keys.map(function (k) {
          /* The customers' photos saved for no-signal driveways (order-photos-1) are not an app generation: they
             outlive an update, and the page itself deletes a customer's photos once he is off the route. */
          return (k === CACHE || k === ORDER_PHOTO_CACHE) ? null : caches.delete(k);
        }));
      });
    }).catch(function () {
      /* Incomplete: keep every older cache. A stale-but-working Driver app is
         infinitely better than a current-but-blank one. */
      return null;
    }).then(function () { return self.clients.claim(); })
  );
});

/* THIS GENERATION FIRST (FR1). `caches.match` searches EVERY cache, oldest
   first, so a retired generation that an old tab re-created could answer ahead
   of this one. Look in our own generation, then fall back to any (the "stale
   but working beats blank" rule the activate handler already follows). Never
   creates the cache: `has` before `open`. */
function fromOwnGeneration(req) {
  return caches.has(CACHE).then(function (has) {
    if (!has) return undefined;
    return caches.open(CACHE).then(function (c) { return c.match(req, { ignoreSearch: true }); });
  }).catch(function () { return undefined; });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;

  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;   // leave third-party requests alone

  /* Never intercept the API or the Operator app: return before respondWith(). */
  if (url.pathname.indexOf('/api/') === 0 || url.pathname.indexOf('/operator/') === 0) return;

  /* THE PRIVACY POLICY AND THE SUPPORT PAGE ARE DOCUMENTS, NOT THE APP (livefix-2).
     Every navigation below answers with the cached Driver shell, so without this a phone that had ever
     opened HSF would be shown the Driver app instead of the policy App Review links to. Pages also 308s
     /privacy.html to /privacy, so both spellings go straight to the network. */
  if (/^\/(privacy|support)(\.html)?\/?$/.test(url.pathname)) return;

  /* Navigations always resolve to the cached shell so the app opens offline
     even at a URL that was never visited before (e.g. a deep hash link). */
  if (req.mode === 'navigate') {
    /* FR1: an old tab may have re-created a retired generation since the last
       look. Opening HSF is a good moment to tidy it away (never blocking the
       page, and never before this generation is proven whole). */
    if (event.waitUntil) { try { event.waitUntil(sweepSoon()); } catch (e) { /* fine */ } }
    event.respondWith(
      fromOwnGeneration('./index.html').then(function (hit) {
        return hit || fromOwnGeneration('./');
      }).then(function (hit) {
        return hit || caches.match('./index.html', { ignoreSearch: true });
      }).then(function (hit) {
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
    fromOwnGeneration(req).then(function (hit) {
      return hit || caches.match(req, { ignoreSearch: true });
    }).then(function (cached) {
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

/* ALERTS ON THE DRIVER'S PHONE (driver-push-1, owner 2026-10-17: "make sure the app can send notifications to the
   drivers. Make it easy for them.").

   HSF SENDS A BODILESS PUSH (functions/_lib/web-push.mjs): there is nothing in it, so nothing about a customer can
   ever be in it. On receipt this worker asks HSF what the push was, proving which phone it is with its own push
   endpoint, and is told the words of this driver's own oldest alert it has not shown yet ("Your route for Sunday is
   ready", "Tomorrow: be at the barn by 6:30 AM"). If the question cannot be answered (no signal, an old server),
   the plain fallback is shown: `userVisibleOnly` was promised at subscribe time, so every push MUST show
   something, and iOS stops delivering to a web app that receives pushes and shows nothing.

   NEVER CACHED. /api/ is a live-data path the fetch handler above returns from before any cache work. */
var ALERT_FALLBACK = { title: 'High School Firewood', body: 'Open HSF to see what changed.',
  tag: 'hsf-driver-alert', url: '#/home' };

self.addEventListener('push', function (event) {
  event.waitUntil(
    self.registration.pushManager.getSubscription().then(function (sub) {
      if (!sub) return ALERT_FALLBACK;
      return fetch(new URL('api/driver/push-latest', self.registration.scope).href, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }), cache: 'no-store'
      }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { return (j && j.title) ? j : ALERT_FALLBACK; });
    }).catch(function () { return ALERT_FALLBACK; }).then(function (n) {
      /* An open app re-reads its route on its own; this only nudges it to look now. */
      var told = self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
        list.forEach(function (c) {
          if (c.url.indexOf('/operator/') === -1 && c.postMessage) {
            try { c.postMessage({ type: 'hsf-driver-alert', kind: n.kind || null }); } catch (e) { /* nothing */ }
          }
        });
      }).catch(function () { /* nothing */ });
      return Promise.resolve(told).then(function () {
        return self.registration.showNotification(n.title || ALERT_FALLBACK.title, {
          body: n.body || ALERT_FALLBACK.body,
          tag: n.tag || ALERT_FALLBACK.tag,
          icon: new URL('assets/icons/icon-192.png', self.registration.scope).href,
          data: { url: n.url || ALERT_FALLBACK.url }
        });
      });
    })
  );
});

/* A TAP OPENS THE DRIVER APP WHERE THE ALERT SAID: Home, Stops, or Ready for tomorrow. An open Driver window is
   focused and moved there; otherwise the app opens at that screen. Never the Operator app. */
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var d = event.notification.data || {};
  var hash = String(d.url || '#/home');
  if (hash.charAt(0) !== '#') hash = '#/home';
  var target = new URL(hash, self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (c.url.indexOf('/operator/') !== -1) continue;
        var nav;
        try { nav = c.navigate ? c.navigate(target) : Promise.reject(new Error('no navigate')); } catch (e) { nav = Promise.reject(e); }
        return Promise.resolve(nav).then(function (w) { var x = w || c; return 'focus' in x ? x.focus() : null; },
          function () {
            try { c.postMessage({ type: 'hsf-open', hash: hash }); } catch (e2) { /* nothing */ }
            return 'focus' in c ? c.focus() : null;
          });
      }
      return self.clients.openWindow ? self.clients.openWindow(target) : null;
    })
  );
});
