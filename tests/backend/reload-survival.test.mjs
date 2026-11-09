/* Kill-and-reload survival for the Driver wizard.

   The pass makes a specific promise: the app can die at essentially any point
   and come back to the exact safe place, and a crash one second after ADD TO
   TOTAL must not lose the count. That is not something to assert by reading the
   source — so this harness actually runs app.js.

   How: a small DOM/localStorage stand-in loads the real app.js, drives real
   actions through the real dispatcher, then THROWS THE WHOLE WORLD AWAY except
   localStorage and boots a second, completely fresh instance from it. Whatever
   survives that is what a driver would actually get back.

   No server, no network. FAKE DATA ONLY.
     node tests/backend/reload-survival.test.mjs */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* ---------- the smallest DOM that app.js will boot against ---------- */
function makeElement(tag = 'div') {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [], attributes: {}, style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, type: '',
    dataset: {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
    removeAttribute(k) { delete this.attributes[k]; },
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.unshift(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); },
    remove() {},
    addEventListener() {}, removeEventListener() {},
    querySelector: () => null, querySelectorAll: () => [],
    closest() { return null; },
    focus() {}, blur() {}, scrollIntoView() {}, click() {}
  };
  return el;
}

function makeWorld(store) {
  const listeners = {};
  const byId = new Map();

  const document = {
    readyState: 'complete',
    body: makeElement('body'),
    documentElement: makeElement('html'),
    activeElement: null,
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, makeElement('div'));
      return byId.get(id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (t) => makeElement(t),
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
    /* the harness's way in */
    __fire(type, ev) { (listeners[type] || []).forEach((fn) => fn(ev)); },
    __listenerCount(type) { return (listeners[type] || []).length; }
  };

  const localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
    clear: () => { for (const k of Object.keys(store)) delete store[k]; }
  };

  /* In a browser `window` IS the global object, so `window.HSF = {}` followed by
     a bare `HSF.PACKAGE_DEFAULTS` works. The sandbox has to behave the same way
     or sop-data.js does not load — so the sandbox object is itself the window. */
  const sandbox = {
    localStorage, document,
    location: {
      hash: '', href: 'http://localhost/',
      reload() {}, replace(h) { this.hash = String(h).replace(/^.*#/, '#'); },
      assign(h) { this.replace(h); }
    },
    navigator: { onLine: true, userAgent: 'node', storage: undefined },
    addEventListener(type, fn) { (listeners['w:' + type] = listeners['w:' + type] || []).push(fn); },
    removeEventListener() {},
    /* Real enough for the boot guard: it listens for 'error' and expects the
       browser to deliver one when a script throws while being evaluated. */
    dispatchEvent(ev) {
      (listeners['w:' + (ev && ev.type)] || []).forEach((fn) => { try { fn(ev); } catch (e) {} });
      return true;
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    setTimeout, clearTimeout, setInterval, clearInterval, console,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    scrollTo() {}, alert() {}, confirm: () => true, prompt: () => null,
    crypto: {
      getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 37 + 11) % 256; return a; },
      randomUUID: () => 'uuid-' + Math.random().toString(16).slice(2)
    },
    Date, Math, JSON, parseInt, parseFloat, isFinite, isNaN,
    String, Number, Boolean, Array, Object, Error, RegExp, Promise,
    encodeURIComponent, decodeURIComponent,
    fetch: async () => { throw new Error('offline in this harness'); }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const window = sandbox;
  return { sandbox, document, window, store };
}

function boot(store) {
  const world = makeWorld(store);
  const ctx = vm.createContext(world.sandbox);
  /* sop-data.js first: app.js reads SOP off the global. */
  new vm.Script(readFileSync(join(root, 'sop-data.js'), 'utf8'), { filename: 'sop-data.js' }).runInContext(ctx);
  new vm.Script(readFileSync(join(root, 'pricing.js'), 'utf8'), { filename: 'pricing.js' }).runInContext(ctx);
  new vm.Script(readFileSync(join(root, 'app.js'), 'utf8'), { filename: 'app.js' }).runInContext(ctx);
  return { ...world, ctx, app: world.sandbox.window.HSFApp };
}

/* A click, the way the real dispatcher sees one.

   The dispatcher walks `target.attributes` as a live NodeList of {name,value}
   to build its data map, so the stand-in has to be array-like — an object of
   key/value pairs silently produces an empty payload. */
function click(world, attrs) {
  const target = makeElement('button');
  Object.entries(attrs).forEach(([k, v]) => target.setAttribute(k, String(v)));
  target.attributes = Object.entries(target.attributes).map(([name, value]) => ({ name, value }));
  target.getAttribute = (k) => {
    const hit = target.attributes.find((a) => a.name === k);
    return hit ? hit.value : null;
  };
  target.closest = () => target;
  world.document.__fire('click', {
    target: { closest: () => target },
    preventDefault() {}
  });
}

function typeInto(world, attrs, value) {
  const target = makeElement('input');
  Object.entries(attrs).forEach(([k, v]) => target.setAttribute(k, String(v)));
  target.value = value;
  world.document.__fire('input', { target });
}

/* ============================ the tests ============================ */
const store = {};

console.log('\n== the app boots and exposes its bridge ==');
let world = boot(store);
ok('app.js runs headless', !!world.app, Object.keys(world.sandbox.window || {}).length);
ok('and registers a click dispatcher', world.document.__listenerCount('click') >= 1);
ok('and an input handler', world.document.__listenerCount('input') >= 1);

/* Build a stop to work on, exactly as the app models one. */
const shift = world.app.getShift();
const stop = world.app.newStop();
stop.name = 'Fake Reload Customer';
stop.pkg = 'SOPHOMORE';
stop.service = 'STACKED';
world.app.replaceStops([stop], null);
const stopId = stop.id;

console.log('\n== a half-typed load count survives a crash ==');
/* The number is typed but ADD TO TOTAL is never tapped — the phone dies here. */
const inputId = 'loadin-stop-' + stopId + '-0';
typeInto(world, { 'data-loaddraft': inputId }, '23');

let reborn = boot(store);                     // <- everything except storage is gone
let s2 = reborn.app.getShift();
eq('the typed load count is still there after a reload',
  (s2.loadDrafts || {})[inputId], '23');

console.log('\n== an added load survives a crash one second later ==');
world = reborn;
click(world, { 'data-act': 'load-adj', 'data-scope': 'stop', 'data-id': stopId, 'data-sec': '0', 'data-n': '10' });
click(world, { 'data-act': 'load-adj', 'data-scope': 'stop', 'data-id': stopId, 'data-sec': '0', 'data-n': '5' });

reborn = boot(store);
const after = reborn.app.getShift().stops.find((x) => x.id === stopId);
eq('the +10 and +5 are both still counted', after.flow.adj[0], 15);

console.log('\n== the wizard step and branch survive a crash ==');
world = reborn;
/* Driven through the app's own actions, not by poking the object. */
click(world, { 'data-act': 'flow-park', 'data-id': stopId });
/* DP1: the card screen asks the question itself, once enough wood is settled. This hand-made stop
   has no confirmed load behind it, so the driver says so first, as he would at the door. */
click(world, { 'data-act': 'flow-check', 'data-id': stopId, 'data-key': 'enoughWood' });
click(world, { 'data-act': 'flow-present', 'data-id': stopId, 'data-v': 'yes' });

reborn = boot(store);
const s4 = reborn.app.getShift().stops.find((x) => x.id === stopId);
eq('the parked confirmation is restored', s4.flow.parked, true);
eq('the customer-present branch is restored', s4.flow.present, true);
ok('and the wizard moved off the first step', s4.flow.step !== 'navigate', s4.flow.step);

console.log('\n== payment and review answers survive ==');
world = reborn;
click(world, { 'data-act': 'pay-method', 'data-id': stopId, 'data-v': 'VENMO' });
click(world, { 'data-act': 'review-outcome', 'data-id': stopId, 'data-v': 'ASKED' });
/* A typed amount goes through the bound-input path, not a click. */
typeInto(world, { 'data-bind': 'stop.' + stopId + '.result.amountCollected' }, '109.00');

reborn = boot(store);
const s6 = reborn.app.getShift().stops.find((x) => x.id === stopId);
eq('payment method survives', s6.result.payMethod, 'VENMO');
eq('review outcome survives', s6.result.reviewOutcome, 'ASKED');
eq('a typed amount survives', s6.result.amountCollected, '109.00');

console.log('\n== identity and the progress stamp ==');
eq('the shift records when it last changed', typeof reborn.app.getShift().lastProgressAt, 'string');
ok('and that stamp is a real timestamp',
  !Number.isNaN(Date.parse(reborn.app.getShift().lastProgressAt)));

console.log('\n== a cache/build change does not wipe the driver ==');
/* A new build is exactly this: same storage, fresh code. */
const beforeStops = reborn.app.getShift().stops.length;
const afterUpgrade = boot(store);
eq('the route is still on the phone after an app update',
  afterUpgrade.app.getShift().stops.length, beforeStops);
eq('and so is the work done on it',
  afterUpgrade.app.getShift().stops.find((x) => x.id === stopId).result.payMethod, 'VENMO');
eq('and the count is intact',
  afterUpgrade.app.getShift().stops.find((x) => x.id === stopId).flow.adj[0], 15);

console.log('\n== storage that refuses writes does not white-screen ==');
const hostile = {};
Object.defineProperty(hostile, 'hsfShift_v1', {
  get() { return undefined; },
  set() { throw new Error('QuotaExceededError'); },
  enumerable: true, configurable: true
});
let survived = true;
try {
  const w = boot(hostile);
  const st = w.app.newStop();
  w.app.replaceStops([st], null);
  click(w, { 'data-act': 'flow-park', 'data-id': st.id });
} catch (e) { survived = false; console.log('  (threw: ' + e.message + ')'); }
ok('a storage write failure is caught rather than fatal', survived);

/* ===================== 5.0F COLD BOOT ===================== */
console.log('\n== the app boots with the network hung ==');
/* The exact iPhone situation: Wi-Fi associated, nothing actually passing. A
   fetch that never settles must not stop the screen from being drawn. */
{
  const hung = { ...store };
  const world = makeWorld(hung);
  world.sandbox.fetch = () => new Promise(() => {});      // never resolves, never rejects
  const ctx = vm.createContext(world.sandbox);
  new vm.Script(readFileSync(join(root, 'sop-data.js'), 'utf8'), { filename: 'sop-data.js' }).runInContext(ctx);
  new vm.Script(readFileSync(join(root, 'pricing.js'), 'utf8'), { filename: 'pricing.js' }).runInContext(ctx);
  new vm.Script(readFileSync(join(root, 'app.js'), 'utf8'), { filename: 'app.js' }).runInContext(ctx);

  const main = world.document.getElementById('main');
  ok('the home screen is drawn even though the network never answers',
    !!(main && main.innerHTML && main.innerHTML.length > 40), (main && main.innerHTML || '').length);
  ok('and the app bridge is up', !!world.sandbox.window.HSFApp);
}

console.log('\n== the app boots with no network at all ==');
{
  const offline = { ...store };
  const world = makeWorld(offline);
  world.sandbox.navigator.onLine = false;
  world.sandbox.fetch = () => Promise.reject(new Error('offline'));
  const ctx = vm.createContext(world.sandbox);
  new vm.Script(readFileSync(join(root, 'sop-data.js'), 'utf8'), { filename: 'sop-data.js' }).runInContext(ctx);
  new vm.Script(readFileSync(join(root, 'pricing.js'), 'utf8'), { filename: 'pricing.js' }).runInContext(ctx);
  new vm.Script(readFileSync(join(root, 'app.js'), 'utf8'), { filename: 'app.js' }).runInContext(ctx);
  const main = world.document.getElementById('main');
  ok('cold offline boot still renders', !!(main && main.innerHTML.length > 40));
  ok('and the saved route is still there',
    world.sandbox.window.HSFApp.getShift().stops.length >= 1);
}

console.log('\n== a malformed storage key does not stop the app ==');
{
  const broken = { ...store, hsf_driver_settings_v1: '{not json at all' };
  const world = makeWorld(broken);
  const ctx = vm.createContext(world.sandbox);
  let threw = null;
  try {
    new vm.Script(readFileSync(join(root, 'sop-data.js'), 'utf8'), { filename: 'sop-data.js' }).runInContext(ctx);
    new vm.Script(readFileSync(join(root, 'pricing.js'), 'utf8'), { filename: 'pricing.js' }).runInContext(ctx);
    new vm.Script(readFileSync(join(root, 'app.js'), 'utf8'), { filename: 'app.js' }).runInContext(ctx);
  } catch (e) { threw = e; }
  ok('boot survives corrupted settings', !threw, threw && threw.message);
  const main = world.document.getElementById('main');
  ok('and still draws something', !!(main && main.innerHTML.length > 20));
}

console.log('\n== the 11/9 price list reaches a phone installed with the old one (price-change-1) ==');
{
  /* A phone set up before 11/9 holds $39 / $109 / $295 in its own settings (Practice, Help's counter, the standards
     line read them). The one-time v4 step moves a price that is still the old list, and nothing a person typed. */
  const old = { settingsVersion: 3, configured: true, driverName: 'ZZ Sample Driver',
    packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 115 }, JUNIOR: { count: 210, price: 295 } } };
  const w1 = boot({ hsf_driver_settings_v1: JSON.stringify(old) });
  const s1 = JSON.parse(w1.store.hsf_driver_settings_v1);
  eq('the Freshman takes the new $49', s1.packages.FRESHMAN.price, 49);
  eq('the Junior takes the new $345', s1.packages.JUNIOR.price, 345);
  eq('a Sophomore price somebody typed ($115) is left alone', s1.packages.SOPHOMORE.price, 115);
  ok('counts are not touched', s1.packages.FRESHMAN.count === 20 && s1.packages.SOPHOMORE.count === 70 && s1.packages.JUNIOR.count === 210, s1.packages);
  eq('the step is recorded once (settings v4)', s1.settingsVersion, 4);
  /* After the step, a price set back to $295 by hand is the person's choice: a second boot does not move it again. */
  s1.packages.JUNIOR.price = 295;
  const w2 = boot({ hsf_driver_settings_v1: JSON.stringify(s1) });
  eq('  and never runs again over a price set by hand', JSON.parse(w2.store.hsf_driver_settings_v1).packages.JUNIOR.price, 295);
  const fresh = boot({});
  ok('a new phone starts on the 11/9 list', !!fresh.app && fresh.window.HSF.PACKAGE_DEFAULTS.JUNIOR.price === 345 &&
    fresh.window.HSF.PACKAGE_DEFAULTS.SOPHOMORE.price === 145 && fresh.window.HSF.PACKAGE_DEFAULTS.FRESHMAN.price === 49);
  /* A door upgrade is priced from the stop's own revision (stdPk), never the phone's list (pkgPriceCents ignored pk). */
  const src = readFileSync(join(root, 'app.js'), 'utf8');
  ok('pkgPriceCents prices from the packages it is handed', /function pkgPriceCents\(k, pk\) \{\s*if \(k === 'SENIOR'\) return seniorPriceCentsNow\(pk\);\s*var p = \(pk && pk\[k\]\) \|\| settings\.packages\[k\];/.test(src));
  ok('  and every door change hands it the stop\'s packages', (src.match(/pkgPriceCents\([^)]*, pk\)/g) || []).length >= 4);
}

console.log('\n== a broken screen renders the recovery card, never a blank page ==');
{
  const world = makeWorld({ ...store });
  const ctx = vm.createContext(world.sandbox);
  new vm.Script(readFileSync(join(root, 'sop-data.js'), 'utf8'), { filename: 'sop-data.js' }).runInContext(ctx);
  new vm.Script(readFileSync(join(root, 'pricing.js'), 'utf8'), { filename: 'pricing.js' }).runInContext(ctx);
  /* The inline guard from index.html, run first exactly as the browser does. */
  const guard = readFileSync(join(root, 'index.html'), 'utf8')
    .match(/<script>\n\(function \(\) \{[\s\S]*?\n<\/script>/)[0]
    .replace(/^<script>\n/, '').replace(/<\/script>$/, '');
  new vm.Script(guard, { filename: 'boot-guard.js' }).runInContext(ctx);

  /* Break the SOP data the way a half-downloaded script would. */
  vm.runInContext('window.HSF.PACKAGE_DEFAULTS = null;', ctx);
  try {
    new vm.Script(readFileSync(join(root, 'app.js'), 'utf8'), { filename: 'app.js' }).runInContext(ctx);
  } catch (err) {
    /* A browser turns a top-level throw into a window error event; vm just
       throws. Fire the event the guard is listening for. */
    world.sandbox.dispatchEvent({ type: 'error', message: err.message, error: err });
  }
  const main = world.document.getElementById('main');
  const html = (main && main.innerHTML) || '';
  ok('something is on screen', html.length > 20, html.slice(0, 80));
  ok('and it is either the app or the honest failure card, never blank',
    html.length > 20 && (html.indexOf('did not start') !== -1 || html.indexOf('card') !== -1));
}

console.log('\n' + (failures
  ? 'RELOAD-SURVIVAL FAILURES: ' + failures
  : 'RELOAD SURVIVAL VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
