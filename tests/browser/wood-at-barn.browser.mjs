/* WHICH WOOD IS ON THE TRUCK, AT THE BARN (wood-at-barn-1, Operator 5.0H.146.1 / Driver 4.26.6 / v94)
 *
 * Owner, Sat 2026-10-24 9:40 PM: "When these guys get wood, they're going to need a feature (if they're delivering a
 * Junior) to say if it's Mexican wood or normal wood that they have. This needs to be perfect." The real app on a real
 * synced route (one Junior, normal wood approved), at 390 px, with no signal at the barn:
 *
 *   START TODAY's "loaded" tick asks the wood first, on its own screen: two big buttons, MEXICAN WOOD / NORMAL WOOD,
 *   each with its Junior count from the stop's own revision, the approved (normal) one lit; NORMAL keeps the approved
 *   count target; "Change" asks again, MEXICAN changes the target to ceil(Mexican Junior x 1.05); the answer is kept
 *   on the phone and queued; back online it reaches HSF and the stop is Mexican wood (said at the barn); at the door
 *   the Junior says "Mexican wood · about <Mexican Junior> pieces".
 *
 *     node tests/browser/wood-at-barn.browser.mjs
 *
 * Synthetic ZZ customers, 555-01xx-style numbers, invented streets only. */

import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9741, count: 1 });
const NAME = 'ZZ Barnwood Phone ' + stamp;
const dv = await api('/api/operator/drivers', { body: {
  display_name: NAME, phone: '(555) 018-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = dv.data && dv.data.driver_id, TOKEN = dv.data && dv.data.device_token;
ok('a paired phone exists', !!TOKEN, dv.status);
await api('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'Wood-at-barn fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const o = await api('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'barnwood-ui-' + stamp, customer_name: 'ZZ Barnwood Junior ' + stamp,
  phone: '(555) 019-' + stamp.slice(-4), address: '7 Zzbarnwood ' + stamp + ' Ct, Cumming', service: 'STACKED',
  /* price-calc-1: no wood now means SECONDARY (owner 11/8); this order is set NORMAL, as one a customer asked normal wood for. */
  requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }],
  wood_type: 'NORMAL' } });
const ORDER = o.data && o.data.order_id;
ok('a Junior order exists', !!ORDER, o.data);
const ap = await approveDay((p, x = {}) => api(p, x), DAY);
ok('its day is approved (normal wood, set on the order)', ap.ok, { status: ap.status });
const STOP = sql(`SELECT id FROM route_stops WHERE order_id = ${lit(ORDER)} AND status != 'CANCELED'`);
eq('the stop goes out as normal wood', sql(`SELECT COALESCE(wood_type, '') FROM route_stops WHERE id = ${lit(STOP)}`), 'NORMAL');

const chrome = await Chrome.launch('tests/browser/artifacts');
async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', { offline: !online, latency: online ? 40 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await chrome.eval(`(function(){ try { window.dispatchEvent(new Event(${JSON.stringify(online ? 'online' : 'offline')})); } catch(e){} return navigator.onLine; })()`);
}
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${JSON.stringify(sel)});
  if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const text = async () => String(await js(`(document.getElementById('main') || document.body).innerText`));
const findStop = `(HSFApp.getShift().stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(ORDER)}; })`;
const buttons = async () => JSON.parse(String(await js(`(function(){ return JSON.stringify(Array.prototype.map.call(
  document.querySelectorAll('[data-act="load-wood"]'), function (b) { var r = b.getBoundingClientRect();
  return { v: b.getAttribute('data-v'), primary: b.classList.contains('btn--primary'), text: b.innerText.replace(/\\s+/g, ' ').trim(),
    h: Math.round(r.height), left: r.left, right: r.right, vw: window.innerWidth }; })); })()`)));
const targetPill = async () => String(await js(`(function(){ var c = document.getElementById('barnCount'); var p = c && c.querySelector('.pill');
  return p ? p.textContent : ''; })()`));

try {
  await network(true);
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await sleep(900);
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${JSON.stringify(DAY)}, configured: true,
      settingsVersion: 3, driverName: ${JSON.stringify(NAME)}, loadLocation: 'The barn' }));
    return 1; })()`);
  await chrome.goto(API + '/?wb=' + Date.now());
  await sleep(2200);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
  await sleep(3000);
  const seeded = JSON.parse(String(await js(`(function(){ var s = ${findStop}; return JSON.stringify(s ? { wood: s.woodType, approved: s.approvedWood,
    nj: s.woodPricing && s.woodPricing.packages.JUNIOR.count, mj: s.woodPricing && s.woodPricing.woodCounts && s.woodPricing.woodCounts.MEXICAN.JUNIOR.count,
    load: s.loadIndex } : null); })()`)));
  ok('the stop arrives normal, with both woods\' Junior counts', !!seeded && seeded.wood === 'NORMAL' && seeded.approved === 'NORMAL' &&
    seeded.mj > 0 && seeded.nj > seeded.mj, seeded);
  const NJ = seeded.nj, MJ = seeded.mj;
  const T_NORMAL = Math.ceil((NJ * 105) / 100), T_MEX = Math.ceil((MJ * 105) / 100);
  console.log('   (Normal Junior ' + NJ + ', target ' + T_NORMAL + ' / Mexican Junior ' + MJ + ', target ' + T_MEX + ')');

  console.log('\n== at the barn, no signal ==');
  await network(false);
  eq('START TODAY opens', await js(`(function(){ window.location.hash = '#/start'; HSFApp.render(); return 'OK'; })()`), 'OK');
  await sleep(500);
  eq('he ticks "loaded" on the one-load day', await click('[data-act="toggle-start"][data-key="load"]'), 'OK');
  await sleep(600);
  eq('  the wood question opens first, on its own screen', String(await js('location.hash')), '#/loadwood/1/tick');
  let page = await text();
  ok('  "Which wood is on the truck?"', /Which wood is on the truck\?/.test(page), page.slice(0, 300));
  let b = await buttons();
  /* wood-early-1: Normal first, Secondary under it (the same order as the door), and the call hint under Secondary. */
  eq('  two big buttons, NORMAL then SECONDARY, the approved NORMAL lit', b.map((x) => x.v + (x.primary ? '*' : '')).join(','), 'NORMAL*,MEXICAN');
  ok('  each names its Junior count', b.length === 2 && b[1].text.indexOf('SECONDARY WOOD') === 0 && b[1].text.indexOf('Junior = ' + MJ + ' pieces') !== -1 &&
    b[0].text.indexOf('NORMAL WOOD') === 0 && b[0].text.indexOf('Junior = ' + NJ + ' pieces') !== -1, b);
  const help = JSON.parse(String(await js(`JSON.stringify((function(){ var h = document.querySelector('[data-wood-help]'); var a = h && h.querySelector('a');
    var sec = document.querySelector('[data-act="load-wood"][data-v="MEXICAN"]');
    return h ? { text: h.innerText.trim(), href: a && a.getAttribute('href'), under: !!sec && sec.getBoundingClientRect().bottom <= h.getBoundingClientRect().top + 1 } : null; })())`)));
  ok('  wood-early-1: "Not sure which wood? Call ..." under the secondary wood, a call he can tap (works offline: tel:)',
    !!help && /^Not sure which wood\? Call (Bray|the owner)\.$/.test(help.text) && /^tel:/.test(help.href || '') && help.under, help);
  ok('  each at least 44 px tall and on screen at 390 px', b.every((x) => x.h >= 44 && x.left >= 0 && x.right <= x.vw + 0.5), b);
  ok('  nothing else to do on it: no counter, no LOAD READY', String(await js(`String(!!document.querySelector('.rd-counter, [data-act="load-confirm"]'))`)) === 'false');
  await chrome.screenshot('woodbarn-01-question-390');

  eq('he taps NORMAL WOOD', await click('[data-act="load-wood"][data-v="NORMAL"]'), 'OK');
  await sleep(600);
  eq('  back on START TODAY with "loaded" ticked', [String(await js('location.hash')), String(await js(`String(!!HSFApp.getShift().startChecklist.load)`))],
    ['#/start', 'true']);

  eq('he opens what goes on the truck', await js(`(function(){ window.location.hash = '#/load/1'; HSFApp.render(); return 'OK'; })()`), 'OK');
  await sleep(600);
  page = await text();
  ok('  the load says Normal wood on the truck', /Normal wood on the truck\./.test(page), page.slice(0, 400));
  eq('  the count target is the approved one', await targetPill(), 'TARGET ' + T_NORMAL);
  ok('  and no per-package piece number to load to', !new RegExp('\\(' + NJ + ' pieces\\)').test(page), page.slice(0, 600));

  eq('he taps Change', await click('[data-act="load-wood-change"]'), 'OK');
  await sleep(600);
  b = await buttons();
  eq('  the question again, his last answer lit', b.map((x) => x.v + (x.primary ? '*' : '')).join(','), 'NORMAL*,MEXICAN');
  eq('he taps MEXICAN WOOD', await click('[data-act="load-wood"][data-v="MEXICAN"]'), 'OK');
  await sleep(700);
  page = await text();
  ok('  the load says Secondary wood on the truck, a Junior about ' + MJ, /Secondary wood on the truck\./.test(page) && !/Mexican/i.test(page) &&
    page.indexOf('A Junior is about ' + MJ + ' pieces') !== -1, page.slice(0, 400));
  eq('  the count target changes ' + T_NORMAL + ' -> ' + T_MEX, await targetPill(), 'TARGET ' + T_MEX);
  await chrome.screenshot('woodbarn-02-load-mexican-390');

  const kept = JSON.parse(String(await js(`(function(){ var q = []; try { q = JSON.parse(localStorage.getItem('hsfLoadEventQueue_v1') || '[]'); } catch (e) {}
    var sh = JSON.parse(localStorage.getItem('hsf_driver_shift_v1') || 'null') || HSFApp.getShift();
    return JSON.stringify({ wood: ((sh.loads || {})['1'] || {}).wood || '', queued: q.filter(function (x) { return x.event === 'WOOD_LOADED'; })
      .map(function (x) { return x.woodType; }) }); })()`)));
  eq('the answer is kept on the phone and both answers wait in the queue', [kept.wood, kept.queued], ['MEXICAN', ['NORMAL', 'MEXICAN']]);
  eq('  HSF has nothing yet (no signal)', sql(`SELECT COUNT(*) FROM route_load_events WHERE route_id = (SELECT route_id FROM route_stops WHERE id = ${lit(STOP)}) AND event = 'WOOD_LOADED'`), '0');

  console.log('\n== signal back ==');
  await network(true);
  let got = '';
  for (let t = 0; t < 25; t++) {
    await js(`(function(){ try { if (HSF.shared.flushLoadEvents) HSF.shared.flushLoadEvents(); } catch (e) {} return 1; })()`);
    await sleep(1000);
    got = sql(`SELECT COALESCE(wood_type, '') || '|' || COALESCE(wood_source, '') FROM route_stops WHERE id = ${lit(STOP)}`);
    if (got === 'MEXICAN|BARN') break;
  }
  eq('the stop is Mexican wood at HSF, said at the barn', got, 'MEXICAN|BARN');
  eq('  both answers recorded, the latest MEXICAN', sql(`SELECT group_concat(wood_type, ',') FROM (SELECT wood_type FROM route_load_events
    WHERE route_id = (SELECT route_id FROM route_stops WHERE id = ${lit(STOP)}) AND event = 'WOOD_LOADED' ORDER BY COALESCE(client_created_at, created_at), rowid)`), 'NORMAL,MEXICAN');

  console.log('\n== at the door ==');
  eq('he is at the Junior\'s stack and count', await js(`(function(){
    var a = window.HSFApp; var sh = a.getShift();
    if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    var s = ${findStop}; if (!s) return 'NO_STOP';
    s.flow.parked = true; s.flow.present = true; s.flow.cardReviewed = true; s.flow.enoughWood = true;
    s.flow.etaTextSent = true; s.flow.startedDriving = true;
    s.flow.arrivedAt = Date.now() - 900000; s.flow.serviceStartedAt = Date.now() - 900000;
    ['placement','agenda','moisture'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.loads[0] = []; s.flow.adj[0] = 0; s.flow.step = 'count';
    a.saveShift(); window.location.hash = '#/stop/' + s.id; a.render(); return 'OK'; })()`), 'OK');
  await sleep(700);
  /* wood-early-1: a stop that reaches the count without the door's wood question gets it first, the load's wood
     (secondary, said at the barn) pre-selected; one tap and the count is in that wood. */
  ok('  wood-early-1: "Which wood are you stacking?" first, the barn\'s secondary wood pre-selected',
    /Which wood are you stacking\?/.test(await text()) &&
    String(await js(`(document.querySelector('[data-act="rd-wood-door"].btn--primary') || {getAttribute: function(){return ''}}).getAttribute('data-v')`)) === 'MEXICAN');
  eq('  he confirms it', await click('[data-act="rd-wood-door"].btn--primary'), 'OK');
  await sleep(600);
  const door = String(await js(`((document.querySelector('.rd-addr') || {}).innerText || '').replace(/\\s+/g, ' ')`));
  ok('"This trip: Junior · Secondary wood · about ' + MJ + ' pieces."', door.indexOf('Junior · Secondary wood · about ' + MJ + ' pieces') !== -1 && !/Mexican/i.test(door), door);
  await chrome.screenshot('woodbarn-03-door-390');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  try { await network(true); } catch {}
  try { await chrome.close(); } catch {}
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
