/* AN OLD PAGE MUST NOT MAKE THE CURRENT APP "NOT READY" (FR1, 2026-09-25).
 *
 * THE FIELD EVIDENCE. Conrad's iPhone, 2026-09-25. The home-screen app went
 * hsf-driver-v44 -> v46 at 23:32Z and from then on reported cache_complete=1,
 * sw_controlling=1, the server's route v1 on the phone with 2 of 2 stops,
 * storage persisted. Its only complaint was MIXED_GENERATION, and the readiness
 * screen told him in red "An app update only half finished". At 23:42Z an old
 * Safari tab on the same phone, paired on 5 September, was still running the
 * v45 page.
 *
 * THE ROOT CAUSE, in the shipped code at 226b3b0:
 *   - service-worker.js activate() deletes every cache but its own, once its
 *     own is proven complete. Correct.
 *   - app.js checkOfflineReady() (line 1795) and prepareOffline() (line 9986),
 *     and driver-shared.mjs cacheState() (line 260), all ran
 *     `caches.open(self.HSF_CACHE)` FROM THE PAGE. `self.HSF_CACHE` is the name
 *     baked into the document, so an old page carries the OLD name, and
 *     `caches.open` CREATES a cache it does not find. The old page re-created
 *     the generation the new worker had just retired; prepareOffline refilled it.
 *   - driver-shared.mjs cacheState() (line 258) called the phone MIXED whenever
 *     more than one `hsf-driver-v*` cache existed, and only the NEXT worker's
 *     activate ever deletes anything. So the current app said NOT READY until
 *     the next deploy, whatever it did.
 *
 * WHAT THIS SUITE PROVES, against the files that ship (the real worker and the
 * real precache-manifest.js, run in fake scopes sharing one fake Cache Storage,
 * the way cache-generation.test.mjs does it; and the real driver-shared.mjs
 * phoneReadiness, imported):
 *   1. the old page pattern really does resurrect the retired cache (the bug);
 *   2. the new page code never creates a cache, from a stale tab or otherwise;
 *   3. OFFLINE READY is about the generation the phone boots, so a stale tab's
 *      check and the current app's check both say complete;
 *   4. a leftover old generation is tolerated, and the worker deletes it once
 *      its own is proven whole (and never when it is not);
 *   5. PREPARE from a stale tab fills the worker's generation, not the tab's;
 *   6. phoneReadiness never raises MIXED_GENERATION for any of this.
 *
 *   node tests/backend/stale-page-cache.test.mjs
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const MANIFEST = readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8');
const WORKER = readFileSync(join(ROOT, 'service-worker.js'), 'utf8');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b }); }

const OLD = 'hsf-driver-v45';
const NEW = 'hsf-driver-v46';
const manifestFor = (gen) => MANIFEST.replace(/self\.HSF_CACHE = '[^']+'/, "self.HSF_CACHE = '" + gen + "'");

/* ---- one fake Cache Storage, shared by every scope on the "phone" ---- */
function makeStorage(fetchImpl) {
  const store = new Map();                                    // name -> Map(url -> body)
  const opened = [];                                          // every open() call, by name
  const cacheObj = (c) => ({
    async add(req) {
      const url = typeof req === 'string' ? req : req.url;
      const res = await fetchImpl(url);
      if (!res || !res.ok) throw new Error('add failed: ' + url);
      c.set(url, 'body:' + url);
    },
    async put(req, res) { c.set(typeof req === 'string' ? req : req.url, res || 'body'); },
    async match(req) {
      const url = typeof req === 'string' ? req : req.url;
      return c.has(url) ? { ok: true, url } : undefined;
    },
    async keys() { return [...c.keys()]; }
  });
  const api = {
    _store: store, _opened: opened,
    async open(name) {
      opened.push(name);
      if (!store.has(name)) store.set(name, new Map());      // the platform rule: open CREATES
      return cacheObj(store.get(name));
    },
    async has(name) { return store.has(name); },
    async keys() { return [...store.keys()]; },
    async delete(name) { return store.delete(name); },
    async match(req) {                                        // every cache, oldest first
      const url = typeof req === 'string' ? req : req.url;
      for (const c of store.values()) if (c.has(url)) return { ok: true, url };
      return undefined;
    }
  };
  return api;
}

const network = async (url) => ({
  ok: true, status: 200, redirected: false,
  headers: { get: () => 'text/html; charset=utf-8' },
  async blob() { return 'blob:' + url; }
});

class FakeRequest { constructor(url) { this.url = url; } }
class FakeResponse {
  constructor(body, init) { Object.assign(this, init || {}); this.ok = true; this._body = body;
    this.headers = { get: () => 'text/html' }; }
}

/* A MessageChannel good enough for one request and one reply. */
class FakeChannel {
  constructor() {
    const p1 = { onmessage: null };
    const p2 = { postMessage: (data) => setTimeout(() => { if (p1.onmessage) p1.onmessage({ data }); }, 0) };
    this.port1 = p1; this.port2 = p2;
  }
}

/* Load the REAL worker, for generation `gen`, onto the shared storage. */
function loadWorker(gen, caches) {
  const listeners = {};
  const self = {
    addEventListener(type, fn) { listeners[type] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
    registration: {}, location: { origin: 'https://hsf.test' }
  };
  const sb = { self, caches, fetch: network, importScripts() {}, Request: FakeRequest,
    Response: FakeResponse, console, Promise, Error, JSON, setTimeout, clearTimeout, Date, URL };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(manifestFor(gen), sb);
  vm.runInContext(WORKER, sb);
  const run = async (type, extra) => {
    let waited = null;
    listeners[type]({ ...(extra || {}), waitUntil(p) { waited = p; } });
    await waited;
  };
  /* What the page sees as navigator.serviceWorker.controller. */
  const controller = {
    postMessage(msg, ports) {
      let waited = null;
      listeners.message({ data: msg, ports: ports || [], waitUntil(p) { waited = p; } });
      controller._last = waited;
    }
  };
  return { gen, listeners, run, controller, install: () => run('install'), activate: () => run('activate') };
}

/* Load the NEW page code (precache-manifest.js as it ships) as a document that
   was loaded from generation `gen`, controlled by `controller` (or not). */
function loadPage(gen, caches, controller) {
  const self = { navigator: { serviceWorker: controller === undefined ? undefined : { controller } } };
  const sb = { self, caches, Request: FakeRequest, MessageChannel: FakeChannel, setTimeout, clearTimeout,
    Promise, console, String, Array };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(manifestFor(gen), sb);
  return self;
}

/* THE OLD PAGE CODE, as it shipped at 226b3b0, reduced to what it did to the
   cache: app.js:1795 and driver-shared.mjs:256-260. */
async function legacyPageCheck(pageGen, caches) {
  const keys = await caches.keys();
  const mixed = keys.filter((k) => /^hsf-driver-v/.test(k)).length > 1;   // driver-shared.mjs:258
  await caches.open(pageGen);                                             // app.js:1795 / :9986
  return { mixed };
}

async function upgradedPhone() {
  const caches = makeStorage(network);
  const v45 = loadWorker(OLD, caches);
  await v45.install(); await v45.activate();
  const v46 = loadWorker(NEW, caches);
  await v46.install(); await v46.activate();
  return { caches, v45, v46 };
}

console.log('\n== the lifecycle: v46 activates and retires v45 ==');
{
  const { caches } = await upgradedPhone();
  eq('after activate only the new generation exists', await caches.keys(), [NEW]);
}

console.log('\n== ROOT CAUSE: the old page brings the retired generation back ==');
{
  const { caches } = await upgradedPhone();
  await legacyPageCheck(OLD, caches);                     // the v45 tab runs its offline check
  const keys = await caches.keys();
  ok('the 226b3b0 page code re-creates hsf-driver-v45 from an old tab', keys.includes(OLD), keys);
  const next = await legacyPageCheck(NEW, caches);        // the CURRENT app checks later
  eq('  and the current app then reads MIXED for good', next.mixed, true);
}

console.log('\n== FIX: a stale tab (new code) under the new worker creates nothing ==');
{
  const { caches, v46 } = await upgradedPhone();
  const staleTab = loadPage(OLD, caches, v46.controller);
  const opensBefore = caches._opened.length;
  const g = await staleTab.HSF_offlineGeneration();
  await v46.controller._last;
  eq('no cache is created by the stale page', await caches.keys(), [NEW]);
  ok('  and the page itself never opened a cache', caches._opened.slice(opensBefore).every((n) => n === NEW),
     caches._opened.slice(opensBefore));
  eq('the answer is about the generation the phone boots', g.generation, NEW);
  eq('  asked of the worker, not guessed from the tab', g.source, 'WORKER');
  eq('  which is complete', g.complete, true);
  eq('  so this tab reports OFFLINE READY truthfully', g.missing.length, 0);
  eq('  and knows it is an old tab', g.page_stale, true);
  eq('  with nothing obsolete lying around', g.obsolete, []);
}

console.log('\n== FIX: prepare from a stale tab fills the worker\'s generation, never the tab\'s ==');
{
  const { caches, v46 } = await upgradedPhone();
  /* Knock a photo out of v46 so there is something to prepare. */
  caches._store.get(NEW).delete('./assets/img/ref-junior.jpg');
  const staleTab = loadPage(OLD, caches, v46.controller);
  const before = await staleTab.HSF_offlineGeneration();
  await v46.controller._last;
  eq('the missing photo is reported by name', before.missing.map((m) => m.label), ['Junior package photo']);
  eq('  and the phone is not offline ready', before.complete, false);
  const after = await staleTab.HSF_offlineGeneration({ prepare: true });
  await v46.controller._last;
  eq('PREPARE puts it back in v46', after.complete, true);
  eq('  and v45 was not re-created', await caches.keys(), [NEW]);
}

console.log('\n== an old tab on OLD code re-created v45: the current app shrugs, the worker cleans ==');
{
  const { caches, v46 } = await upgradedPhone();
  await legacyPageCheck(OLD, caches);                     // the real Safari tab, running v45 code
  caches._store.get(OLD).set('./app.js', 'v46 bytes the tab re-cached');
  ok('the leftover exists', (await caches.keys()).includes(OLD));
  const app = loadPage(NEW, caches, v46.controller);      // the home-screen app, current
  const g = await app.HSF_offlineGeneration();
  await v46.controller._last;
  eq('the current app is complete', g.complete, true);
  eq('  and not an old tab', g.page_stale, false);
  eq('  the leftover is counted, not blamed', g.obsolete, [OLD]);
  eq('the worker retired it while answering', await caches.keys(), [NEW]);
  const again = await app.HSF_offlineGeneration();
  await v46.controller._last;
  eq('  so the next check sees nothing obsolete', again.obsolete, []);
}

console.log('\n== the sweep never deletes when the current generation is not whole ==');
{
  const { caches, v46 } = await upgradedPhone();
  await legacyPageCheck(OLD, caches);
  caches._store.get(OLD).set('./app.js', 'x');
  caches._store.get(NEW).delete('./app.js');              // v46 is now broken
  const app = loadPage(NEW, caches, v46.controller);
  const g = await app.HSF_offlineGeneration();
  await v46.controller._last;
  eq('a broken current generation is NOT READY, honestly', g.complete, false);
  ok('  and names what is missing', g.missing.some((m) => m.label === 'App logic'), g.missing);
  ok('  and the older copy is kept: it may be the only working one',
     (await caches.keys()).includes(OLD), await caches.keys());
}

console.log('\n== a NEWER generation still installing is never touched by the older worker ==');
{
  const { caches, v46 } = await upgradedPhone();
  /* v47 is mid-install: its cache exists and is half full. */
  caches._store.set('hsf-driver-v47', new Map([['./app.js', 'v47']]));
  await legacyPageCheck(OLD, caches);                     // and an old tab's leftover too
  const app = loadPage(NEW, caches, v46.controller);
  const g = await app.HSF_offlineGeneration();
  await v46.controller._last;
  eq('only the older leftover is obsolete', g.obsolete, [OLD]);
  eq('the installing v47 survives the sweep; v45 does not', (await caches.keys()).sort(),
     [NEW, 'hsf-driver-v47'].sort());
}

console.log('\n== a navigation tidies leftovers too ==');
{
  const { caches, v46 } = await upgradedPhone();
  await legacyPageCheck(OLD, caches);
  let responded = null;
  let waited = null;
  v46.listeners.fetch({
    request: { method: 'GET', url: 'https://hsf.test/', mode: 'navigate' },
    respondWith(p) { responded = p; }, waitUntil(p) { waited = p; }
  });
  const res = await responded; await waited;
  ok('the shell is served from the current generation', !!res, res);
  eq('  and the old tab\'s leftover is gone', await caches.keys(), [NEW]);
}

console.log('\n== fetches prefer this generation over any leftover ==');
{
  const { caches, v46 } = await upgradedPhone();
  /* A leftover created BEFORE v46 would win a plain caches.match (oldest first). */
  const store = caches._store;
  const newMap = store.get(NEW); store.delete(NEW);
  store.set(OLD, new Map([['https://hsf.test/app.js', 'OLD']]));
  store.set(NEW, newMap); newMap.set('https://hsf.test/app.js', 'NEW');
  const mine = [];
  const realOpen = caches.open.bind(caches);
  caches.open = async (n) => { mine.push(n); return realOpen(n); };
  let responded = null;
  v46.listeners.fetch({
    request: { method: 'GET', url: 'https://hsf.test/app.js', mode: 'no-cors' },
    respondWith(p) { responded = p; }, waitUntil() {}
  });
  await responded;
  ok('the worker looked in its own generation first', mine[0] === NEW, mine);
  caches.open = realOpen;
}

console.log('\n== with no worker to ask, the page reads and never creates ==');
{
  const caches = makeStorage(network);
  const orphan = loadPage(OLD, caches, null);             // SW supported, nothing controlling
  const g = await orphan.HSF_offlineGeneration();
  eq('nothing is created', await caches.keys(), []);
  eq('  and nothing is claimed', g.complete, false);
  eq('  it says it could only read the page', g.source, 'PAGE');
  const prep = await orphan.HSF_offlineGeneration({ prepare: true });
  eq('PREPARE with no worker and no cache still creates nothing', await caches.keys(), []);
  eq('  and says so', prep.complete, false);
}

console.log('\n== phoneReadiness (driver-shared.mjs, as shipped) never says MIXED for this ==');
{
  const { caches, v46 } = await upgradedPhone();
  await legacyPageCheck(OLD, caches);                     // the leftover the field phone had
  const ls = new Map();
  const define = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  define('localStorage', {
    getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)),
    removeItem: (k) => ls.delete(k), key: (i) => [...ls.keys()][i] || null, get length() { return ls.size; }
  });
  define('navigator', { serviceWorker: { controller: v46.controller }, onLine: false });
  define('caches', caches);
  define('MessageChannel', FakeChannel);
  define('self', globalThis);
  vm.runInThisContext(manifestFor(NEW));
  const shared = await import('../../driver-shared.mjs');

  const r = await shared.phoneReadiness();
  await v46.controller._last;
  ok('MIXED_GENERATION is not raised', !r.reason_codes.includes('MIXED_GENERATION'), r.reason_codes);
  ok('  nor CACHE_INCOMPLETE', !r.reason_codes.includes('CACHE_INCOMPLETE'), r.reason_codes);
  ok('  nor NO_SERVICE_WORKER', !r.reason_codes.includes('NO_SERVICE_WORKER'), r.reason_codes);
  eq('the cache is complete', r.cache_complete, true);
  eq('  for the generation the phone boots', r.cache_generation, NEW);
  eq('  this document is current', r.page_stale, false);
  eq('  and the leftover was counted', r.obsolete_caches, 1);
  eq('  and then retired', await caches.keys(), [NEW]);

  /* The same module, loaded by an out-of-date document. */
  globalThis.HSF_CACHE = OLD;
  const stale = await shared.phoneReadiness();
  await v46.controller._last;
  ok('a stale tab is not NOT READY for being old', !stale.reason_codes.includes('MIXED_GENERATION'), stale.reason_codes);
  eq('  it reports the current generation complete', stale.cache_complete, true);
  eq('  and says it is stale', stale.page_stale, true);
  eq('  and it created nothing', await caches.keys(), [NEW]);
}

console.log('\n== the page never opens a cache by its own name any more ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  ok('app.js has no caches.open at all', !/caches\.open\(/.test(app));
  ok('driver-shared.mjs checks the cache exists before any open',
     /caches\.has\(out\.generation\)/.test(shared) && (shared.match(/caches\.open\((?!PHOTO_CACHE\))/g) || []).length === 1);
  /* order-photos-1: the one other open is the customers' photo store, by its own fixed name, which is not an app
     generation (the worker keeps it); a read asks caches.has first, so looking never creates it. */
  ok('  the only other open is the photo store by its fixed name, and a read checks it exists first',
     (shared.match(/caches\.open\(PHOTO_CACHE\)/g) || []).length === 1 && /const PHOTO_CACHE = 'hsf-order-photos'/.test(shared) &&
     /!create && caches\.has && !\(await caches\.has\(PHOTO_CACHE\)\)/.test(shared));
  ok('driver-shared.mjs no longer counts caches to call a phone MIXED',
     !/driverCaches\.length > 1/.test(shared));
  ok('and no longer pushes MIXED_GENERATION', !/push\('MIXED_GENERATION'\)/.test(shared));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
