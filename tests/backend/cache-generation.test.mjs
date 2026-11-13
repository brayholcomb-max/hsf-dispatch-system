/* AN INCOMPLETE GENERATION MUST NEVER REPLACE A COMPLETE ONE (5.0H.62, Phase 2).
 *
 * THE FIELD COMPLAINT: "sometimes the Driver app does not load at the barn
 * because there is no internet." That is the worst possible place for it —
 * no signal, a truck to load, and a phone showing nothing.
 *
 * THE CONTRADICTION IN THE SOURCE. `service-worker.js` said, in its own
 * comments, that a Driver cache generation is installed as a complete set. The
 * code did the opposite:
 *
 *     cache.add(req).catch(function () { return null; })     // every file
 *     cacheShell(...).catch(function () { return null; })    // and the shell
 *
 * so install ALWAYS resolved. `skipWaiting()` then activated the new worker and
 * `activate` deleted every other cache. One transient fetch miss during an
 * update — a flaky moment pulling out of the driveway — was therefore enough to
 * throw away a complete working offline generation and replace it with one
 * missing `app.js`. That is a credible root-cause class for the barn failures,
 * and this suite exists so it cannot come back.
 *
 * HOW THIS IS TESTED WITHOUT A BROWSER. The service worker is plain ES5 driven
 * by three globals — `self`, `caches`, `fetch` — so it is loaded here into a
 * fake service-worker scope with a fake Cache Storage. That runs the REAL
 * install and activate handlers, which is the point: a hand-written model of
 * the logic would prove nothing about the file that ships.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* ---- a fake Cache Storage, close enough to the real contract ---- */
function makeCaches() {
  const store = new Map();                       // cacheName -> Map(url -> body)
  const api = {
    _store: store,
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      const c = store.get(name);
      return {
        async add(req) {
          const url = typeof req === 'string' ? req : req.url;
          const res = await api._fetch(url);
          if (!res || !res.ok) throw new Error('add failed: ' + url);
          c.set(url, 'body:' + url);
          return undefined;
        },
        async put(url, res) { c.set(typeof url === 'string' ? url : url.url, 'body'); },
        async match(url) { return c.has(url) ? { ok: true, url } : undefined; }
      };
    },
    async keys() { return [...store.keys()]; },
    async has(name) { return store.has(name); },
    async match(url) { for (const c of store.values()) if (c.has(url)) return { ok: true, url }; return undefined; },
    async delete(name) { return store.delete(name); },
    _fetch: null
  };
  return api;
}

/* Load the REAL service worker into a fake scope and return its handlers. */
function loadWorker({ cacheName, fetchImpl }) {
  const listeners = {};
  const cachesApi = makeCaches();
  cachesApi._fetch = fetchImpl;

  const self = {
    addEventListener(type, fn) { listeners[type] = fn; },
    skipWaiting: async () => { self._skipWaiting = true; },
    clients: { claim: async () => { self._claimed = true; } },
    registration: {},
    location: { origin: 'https://sop-20i.pages.dev' },
    _skipWaiting: false,
    _claimed: false,
    importScripts() { /* the manifest is injected below */ }
  };

  /* The manifest the worker importScripts(). Injected directly so this suite
     tests the shipped critical list rather than a copy of it. */
  const manifestSrc = readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8');
  const workerSrc = readFileSync(join(ROOT, 'service-worker.js'), 'utf8');

  const sandbox = {
    self, caches: cachesApi, fetch: fetchImpl,
    /* The worker calls this at the top; the manifest is injected below instead
       so this suite tests the shipped critical list rather than a copy. */
    importScripts() { return undefined; },
    Request: class { constructor(url) { this.url = url; } },
    Response: class { constructor(body, init) { Object.assign(this, init || {}); this.ok = true; this._body = body;
      this.headers = { get: () => 'text/html' }; } },
    console, Promise, Error, JSON, setTimeout, URL
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(manifestSrc, sandbox);
  if (cacheName) sandbox.self.HSF_CACHE = cacheName;
  vm.runInContext(workerSrc, sandbox);

  return { self, caches: cachesApi, listeners, sandbox };
}

/* Run install/activate the way the browser does, and report whether install
   REJECTED — which is the whole question. */
async function runInstall(w) {
  let waited = null;
  const event = { waitUntil(p) { waited = p; } };
  w.listeners.install(event);
  try { await waited; return { installed: true }; }
  catch (e) { return { installed: false, error: String(e.message || e) }; }
}
async function runActivate(w) {
  let waited = null;
  const event = { waitUntil(p) { waited = p; } };
  w.listeners.activate(event);
  try { await waited; return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; }
}

/* A network where named URLs are missing. */
const netMissing = (missing = []) => async (url) => {
  const u = typeof url === 'string' ? url : url.url;
  if (missing.some((m) => u === m || u.endsWith(m))) return { ok: false, status: 404 };
  return {
    ok: true, status: 200, redirected: false,
    headers: { get: () => 'text/html; charset=utf-8' },
    async blob() { return 'blob:' + u; }
  };
};

console.log('\n== a complete generation installs and activates ==');
{
  const w = loadWorker({ cacheName: 'hsf-driver-vTEST', fetchImpl: netMissing([]) });
  const r = await runInstall(w);
  eq('install succeeds when every file is available', r.installed, true, r.error);
  eq('  and only then does it call skipWaiting', w.self._skipWaiting, true);
  const names = await w.caches.keys();
  ok('  the new generation exists', names.indexOf('hsf-driver-vTEST') !== -1, names);
}

console.log('\n== app.js missing: the install must FAIL ==');
{
  const w = loadWorker({ cacheName: 'hsf-driver-vBAD', fetchImpl: netMissing(['./app.js']) });
  const r = await runInstall(w);
  eq('install FAILS rather than shipping a broken generation', r.installed, false);
  ok('  and says which file', /app\.js/.test(r.error || ''), r.error);
  eq('  skipWaiting is never called', w.self._skipWaiting, false);
  const names = await w.caches.keys();
  ok('  and no half-built generation is left behind',
     names.indexOf('hsf-driver-vBAD') === -1, names);
}

console.log('\n== the shell missing: also a failed install ==');
{
  const w = loadWorker({ cacheName: 'hsf-driver-vSHELL', fetchImpl: async (url) => {
    const u = typeof url === 'string' ? url : url.url;
    if (u === './') return { ok: false, status: 500 };
    return { ok: true, status: 200, headers: { get: () => 'text/html' }, async blob() { return 'b'; } };
  } });
  const r = await runInstall(w);
  eq('a shell that will not fetch fails the install', r.installed, false);
  eq('  and does not activate', w.self._skipWaiting, false);
}

console.log('\n== every critical module is genuinely required ==');
{
  /* Walked from the shipped list, so adding a critical file to the manifest
     automatically extends this test rather than needing a new case. */
  const src = readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8');
  const sandbox = { self: {} }; vm.createContext(sandbox); vm.runInContext(src, sandbox);
  const critical = (sandbox.self.HSF_CRITICAL || [])
    .map((c) => c.url).filter((u) => u !== './' && u !== './index.html');

  ok('there is a critical list to walk', critical.length >= 10, critical.length);
  ok('  and driver-location.mjs is on it',
     critical.indexOf('./driver-location.mjs') !== -1, critical);
  /* FR1: app.js reads HSFBusinessDate with no guard (the readiness screen's date), so a phone
     without it cannot show OFFLINE READY honestly. */
  ok('  and business-date-client.js is on it',
     critical.indexOf('./business-date-client.js') !== -1, critical);

  for (const url of critical) {
    const w = loadWorker({ cacheName: 'hsf-driver-vX', fetchImpl: netMissing([url]) });
    const r = await runInstall(w);
    eq('  missing ' + url + ' fails the install', r.installed, false);
  }
}

console.log('\n== an optional asset may fail without stranding the driver ==');
{
  const src = readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8');
  const sandbox = { self: {} }; vm.createContext(sandbox); vm.runInContext(src, sandbox);
  const critical = new Set((sandbox.self.HSF_CRITICAL || []).map((c) => c.url));
  const optional = (sandbox.self.HSF_PRECACHE || [])
    .filter((u) => !critical.has(u) && u !== './' && u !== './index.html');

  ok('there are genuinely optional assets', optional.length > 0, optional.length);
  const w = loadWorker({ cacheName: 'hsf-driver-vOPT', fetchImpl: netMissing([optional[0]]) });
  const r = await runInstall(w);
  eq('a missing optional asset still installs', r.installed, true, r.error);
  ok('  because a missing reference photo is not a reason to strand somebody', true);
}

console.log('\n== the old generation survives a failed upgrade ==');
{
  /* v31 is complete and active. v32 tries to install with app.js unavailable. */
  const shared = makeCaches();
  shared._fetch = netMissing([]);

  const v31 = loadWorker({ cacheName: 'hsf-driver-v31', fetchImpl: netMissing([]) });
  v31.caches._store.set('hsf-driver-v31', new Map());
  await runInstall(v31);
  const afterV31 = await v31.caches.keys();
  ok('v31 installs complete', afterV31.indexOf('hsf-driver-v31') !== -1, afterV31);
  await runActivate(v31);

  /* The upgrade attempt runs against its own scope, but the question is the
     same one the browser asks: does install reject? If it does, the browser
     never activates the new worker and never runs its activate handler, so
     v31's cache is never deleted. */
  const v32 = loadWorker({ cacheName: 'hsf-driver-v32', fetchImpl: netMissing(['./app.js']) });
  const bad = await runInstall(v32);
  eq('v32 install fails', bad.installed, false);
  eq('  so v32 never reaches activate', v32.self._claimed, false);
  eq('  and never claims clients', v32.self._skipWaiting, false);

  /* And prove the deletion is gated even if activate were somehow reached. */
  const half = loadWorker({ cacheName: 'hsf-driver-v33', fetchImpl: netMissing([]) });
  half.caches._store.set('hsf-driver-v31', new Map([['./app.js', 'x']]));
  half.caches._store.set('hsf-driver-v33', new Map());        // deliberately empty
  await runActivate(half);
  const keys = await half.caches.keys();
  ok('an incomplete new cache does not delete the old one on activate',
     keys.indexOf('hsf-driver-v31') !== -1, keys);
}

console.log('\n== a complete upgrade does retire the old generation ==');
{
  const w = loadWorker({ cacheName: 'hsf-driver-v34', fetchImpl: netMissing([]) });
  w.caches._store.set('hsf-driver-v33', new Map([['./app.js', 'x']]));
  const r = await runInstall(w);
  eq('the new generation installs complete', r.installed, true, r.error);
  await runActivate(w);
  const keys = await w.caches.keys();
  ok('  the old generation is retired', keys.indexOf('hsf-driver-v33') === -1, keys);
  ok('  and the new one remains', keys.indexOf('hsf-driver-v34') !== -1, keys);
  eq('  and clients are claimed', w.self._claimed, true);
}

console.log('\n== the comment and the code now agree ==');
{
  const src = readFileSync(join(ROOT, 'service-worker.js'), 'utf8');
  const install = src.slice(src.indexOf("addEventListener('install'"),
                            src.indexOf("addEventListener('activate'"));
  ok('the install handler no longer swallows every add failure',
     !/cache\.add\(req\)\.catch\(function \(\) \{ return null; \}\);\s*\}\)\)\.then\(function \(\) \{ return cacheShell/.test(install));
  ok('  a critical failure throws', /throw new Error\('critical asset missing/.test(install), 'no critical throw');
  ok('  and completeness is verified rather than assumed',
     /verifyComplete/.test(src), 'no verifyComplete');
}

console.log('\n== the privacy policy and support page are never answered with the app (livefix-2) ==');
{
  const w = loadWorker({ cacheName: 'hsf-driver-v88', fetchImpl: netMissing([]) });
  const nav = (path) => {
    let responded = false;
    w.listeners.fetch({ request: { method: 'GET', mode: 'navigate', url: 'https://sop-20i.pages.dev' + path },
      respondWith() { responded = true; }, waitUntil() {} });
    return responded;
  };
  for (const p of ['/privacy.html', '/privacy', '/support.html', '/support', '/privacy/']) {
    eq('a navigation to ' + p + ' goes to the network, not the cached Driver shell', nav(p), false);
  }
  eq('a navigation to the app still gets the shell (offline boot unchanged)', nav('/'), true);
  eq('  and a deep link too', nav('/index.html'), true);
  eq('  and a page that only starts with the word does too', nav('/privacy-old.html'), true);
}

console.log('\n== the release markers agree (Driver 4.40.0 / hsf-driver-v117) ==');
{
  const sw = readFileSync(join(ROOT, 'service-worker.js'), 'utf8');
  const man = readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8');
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('the manifest names v117', /self\.HSF_CACHE = 'hsf-driver-v117'/.test(man));
  ok('the worker marker says 4.40.0 / v117', /Driver build 4\.40\.0 \/ hsf-driver-v117/.test(sw));
  ok('the app says 4.40.0', /var APP_BUILD = 'Driver build 4\.40\.0'/.test(app));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
