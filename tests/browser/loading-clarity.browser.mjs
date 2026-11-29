/* WHERE AND HOW MUCH, ON THE PHONE AND ON TODAY (loading-clarity-1, Driver 4.52.0 / v129, Operator 5.0H.189.0)
 *
 * Owner Bray, Tue 2026-11-24 noon: "It's many times unclear what pile they should be pulling from ... they should
 * always be pulling from a trailer if it's in there ... They should always have secondary, by the way, unless we
 * explicitly tell them." and "it's not clear when they should just be loading as much as possible and when they
 * should be counting." Warrick was told a Junior at a Senior customer.
 *
 * The real app on a real synced route at 390 px: one driver, one load, four customers:
 *   a Junior (no wood said = secondary), a Senior (set up as three deliveries), a fill-my-space custom, and a
 *   Sophomore the customer asked PRIMARY (normal) wood for.
 *   1. The load screen opens with "Where and how much": COUNT 165 from the SENIOR pile / COUNT 160 from SECONDARY /
 *      COUNT 70 from PRIMARY / FILL the truck from SECONDARY, count what you stack. The Senior row says "Senior
 *      delivery 1 of 3 — 165 pieces from the SENIOR pile". Start (a one-load day) says the same steps short.
 *   2. The office marks THE TRAILER HAS WOOD on TODAY: the next route check turns the secondary rows into "from the
 *      TRAILER"; the Senior stays on its pile and primary stays primary.
 *   3. At the Senior's door the stacking target is 165, not 160.
 *
 *     node tests/browser/loading-clarity.browser.mjs
 *
 * Synthetic ZZ customers, 555 numbers, invented streets, a far-future fixture day. The trailer is set back to NO. */

import { Chrome } from './_chrome.mjs';
import { readFileSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
{
  const stale = [['app.js', 'deploy/app.js'], ['pricing.js', 'deploy/pricing.js'], ['operator/operator.js', 'deploy/operator/operator.js']]
    .filter(([a, b]) => { try { return readFileSync(a, 'utf8') !== readFileSync(b, 'utf8'); } catch { return true; } });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/ is behind the source for ' + stale.map((x) => x[0]).join(', ')); process.exit(1); }
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9824, count: 1 });
const NAME = 'ZZ Loadclear Phone ' + stamp;
const dv = await api('/api/operator/drivers', { body: {
  display_name: NAME, phone: '(555) 016-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = dv.data && dv.data.driver_id, TOKEN = dv.data && dv.data.device_token;
ok('a paired phone exists', !!TOKEN, dv.status);
await api('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 5, evidence_note: 'loading-clarity fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
async function order(i, who, items, extra = {}) {
  const o = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'loadclear-' + stamp + '-' + i, customer_name: 'ZZ ' + who + ' ' + stamp,
    phone: '(555) 017-' + i + stamp.slice(-3), address: (i + 3) + ' Zzloadclear ' + stamp + ' Ct, Cumming', service: 'STACKED',
    requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(), items, ...extra } });
  return o.data && o.data.order_id;
}
const JR = await order(1, 'Junior', [{ package: 'JUNIOR', quantity: 1 }]);
const SEN = await order(2, 'Senior', [{ package: 'SENIOR', quantity: 1 }]);
const FILL = await order(3, 'Fillspace', [{ package: 'CUSTOM', quantity: 1, custom_pieces: 100 }], { fill_mode: 'FILL_SPACE' });
const PRI = await order(4, 'Primary', [{ package: 'SOPHOMORE', quantity: 1 }], { wood_type: 'NORMAL' });
ok('four orders: Junior, Senior, fill my space, primary Sophomore', !!(JR && SEN && FILL && PRI), [JR, SEN, FILL, PRI]);
const setup = await api('/api/operator/senior-loads', { body: { order_id: SEN } });
ok('the Senior is set up as three deliveries', setup.status === 200, setup.data);
await api('/api/operator/settings', { body: { key: 'loading', value: { trailer_has_wood: false } } });
const ap = await approveDay((p, x = {}) => api(p, x), DAY);
ok('the day is approved', ap.ok, { status: ap.status });

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const text = async () => String(await js(`(document.getElementById('main') || document.body).innerText`));
const steps = async () => JSON.parse(String(await js(`JSON.stringify([].map.call(document.querySelectorAll('#loadSteps .load-step'),
  function (e) { return (e.querySelector('.load-step-head strong') || {}).textContent; }))`)));
const sync = () => js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
const open = (hash) => js(`(function(){ window.location.hash = ${JSON.stringify(hash)}; HSFApp.render(); return 'OK'; })()`);
const shots = [];

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await sleep(900);
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${JSON.stringify(DAY)}, configured: true,
      settingsVersion: 3, driverName: ${JSON.stringify(NAME)}, loadLocation: 'The barn' }));
    return 1; })()`);
  await chrome.goto(API + '/?lc=' + Date.now());
  await sleep(2200);
  await sync();
  await sleep(3000);
  const seeded = JSON.parse(String(await js(`JSON.stringify((HSFApp.getShift().stops || []).map(function (s) {
    return { o: s.sharedOrderId, senior: s.seniorDelivery || null, load: s.loadIndex }; }))`)));
  eq('four stops on the phone, one load', seeded.length + '|' + [...new Set(seeded.map((s) => s.load))].join(), '4|1');
  eq('  the Senior stop knows: delivery 1 of 3, 165 pieces', (seeded.find((s) => s.o === SEN) || {}).senior, { load: 1, of: 3, pieces: 165 });

  console.log('\n== 1. the load screen: where and how much ==');
  eq('the load opens', await open('#/load/1'), 'OK');
  await sleep(700);
  if (/Which wood is on the truck\?/.test(await text())) {
    /* wood-at-barn-1 still asks first on a two-wood revision: secondary, as HSF says. */
    await js(`(function(){ var b = document.querySelector('[data-act="load-wood"][data-v="MEXICAN"]'); if (b) b.click(); return 1; })()`);
    await sleep(700);
  }
  let st = await steps();
  /* Counts keep the route's stop order; the Senior always first, the fill always last. */
  const norm = (a) => a.length === 4 ? [a[0], ...a.slice(1, 3).sort(), a[3]] : a;
  eq('four steps, Senior first, counts, then the fill', norm(st), ['COUNT 165 from the SENIOR pile', 'COUNT 160 from SECONDARY',
    'COUNT 70 from PRIMARY', 'FILL the truck from SECONDARY, count what you stack']);
  const page = await text();
  ok('  the Senior row says "Senior delivery 1 of 3 — 165 pieces from the SENIOR pile"', /Senior delivery 1 of 3 — 165 pieces from the SENIOR pile/.test(page), page.slice(0, 1400));
  ok('  each step names its customer', /ZZ Senior/.test(page) && /ZZ Junior/.test(page) && /ZZ Fillspace/.test(page) && /ZZ Primary/.test(page));
  ok('  the steps are the first thing on the screen', String(await js(`(function(){ var s = document.getElementById('loadSteps');
    var f = document.querySelector('#main .note, #main #barnCount'); return !!s && (!f || (s.compareDocumentPosition(f) & 4) !== 0); })()`)) === 'true');
  ok('  nothing sideways at 390 px', String(await js(`String(document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)`)) === 'true');
  shots.push(await chrome.screenshot('loadclear-01-load-steps-390'));

  eq('Start (a one-load day) says the same steps, short', await open('#/start'), 'OK');
  await sleep(700);
  const shortSteps = JSON.parse(String(await js(`JSON.stringify([].map.call(document.querySelectorAll('.load-steps--short li strong'), function (e) { return e.textContent; }))`)));
  if (shortSteps.length) {
    eq('  the four headlines', shortSteps, st);
    shots.push(await chrome.screenshot('loadclear-02-start-short-390'));
  } else {
    /* barn-checkin-1: on the route's morning Start asks "At the barn?" first; far-future fixture days skip it. */
    ok('  (Start is at the barn check-in first)', /At the barn\?/.test(await text()), (await text()).slice(0, 300));
  }

  console.log('\n== 2. the office: THE TRAILER HAS WOOD ==');
  const op = await Chrome.launch('tests/browser/artifacts');
  const ojs = (src) => op.eval(src);
  try {
    await op.setViewport(390, 844);
    await op.goto(API + '/operator/');
    await ojs(`(function(){
      var e = document.getElementById('enrollCard');
      if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
        var s=document.getElementById('identitySel'); if(s) s.value='OPERATOR';
        document.getElementById('deviceLabel').value='Loading rules ' + Date.now();
        document.getElementById('secretInput').value=${JSON.stringify(OP)};
        document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
      return 'OPEN'; })()`);
    let up = false;
    for (let t = 0; t < 80 && !up; t++) { await sleep(500); up = String(await ojs(`String(!!document.getElementById('tabs') && !document.getElementById('tabs').hidden)`)) === 'true'; }
    ok('the Operator opens', up);
    ok('  Operator 5.0H.189.0', /OPERATOR_BUILD = 'Operator 5\.0H\.189\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));
    await ojs(`(function(){ var b = document.querySelector('.tab[data-screen="today"]'); if (b) b.click(); return 1; })()`);
    let card = false;
    for (let t = 0; t < 60 && !card; t++) { await sleep(500); card = String(await ojs(`String(!!document.querySelector('[data-load-rules]'))`)) === 'true'; }
    ok('TODAY shows "Loading rules"', card);
    const rules = String(await ojs(`((document.querySelector('[data-load-rules]') || {}).innerText || '')`));
    ok('  Trailer has wood: NO, and the rules line with 165 from the SENIOR pile', /Trailer has wood: NO/.test(rules) &&
      /Seniors: 165 pieces from the SENIOR pile/.test(rules) && /Secondary wood unless the order says primary/.test(rules), rules);
    await ojs(`(function(){ var c = document.querySelector('[data-load-rules]'); if (c) c.scrollIntoView(); return 1; })()`);
    shots.push(await op.screenshot('loadclear-03-today-rules-no-390'));
    await ojs(`(function(){ var b = document.querySelector('[data-act="loadrule-trailer"]'); if (b) b.click(); return 1; })()`);
    let yes = false;
    for (let t = 0; t < 40 && !yes; t++) { await sleep(400); yes = String(await ojs(`String(!!document.querySelector('[data-trailer-state="YES"]'))`)) === 'true'; }
    ok('one tap: Trailer has wood: YES, with when', yes && /since /.test(String(await ojs(`(document.querySelector('[data-load-rules]') || {}).innerText`))));
    await ojs(`(function(){ var c = document.querySelector('[data-load-rules]'); if (c) c.scrollIntoView(); return 1; })()`);
    shots.push(await op.screenshot('loadclear-04-today-rules-yes-390'));
  } finally { try { await op.close(); } catch {} }

  await sync();
  await sleep(2500);
  eq('the phone hears it on its next route check', String(await js(`String(!!(HSFApp.getShift().sharedRoute.loading || {}).trailerHasWood)`)), 'true');
  await open('#/load/1');
  await sleep(700);
  st = await steps();
  eq('the secondary rows now come from the TRAILER; the Senior and primary do not', norm(st), ['COUNT 165 from the SENIOR pile',
    'COUNT 160 from the TRAILER', 'COUNT 70 from PRIMARY', 'FILL the truck from the TRAILER, count what you stack']);
  ok('  "TRAILER HAS WOOD" and "finish from SECONDARY" are said', /TRAILER HAS WOOD/.test(await text()) && /When the trailer is empty, finish from SECONDARY/.test(await text()));
  shots.push(await chrome.screenshot('loadclear-05-load-trailer-390'));

  console.log('\n== 3. at the Senior\'s door: 165 ==');
  eq('he is at the Senior\'s count', await js(`(function(){
    var a = window.HSFApp; var sh = a.getShift();
    if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(SEN)}; }); if (!s) return 'NO_STOP';
    s.flow.parked = true; s.flow.present = true; s.flow.cardReviewed = true; s.flow.enoughWood = true;
    s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.woodDoor = 'MEXICAN';
    s.flow.arrivedAt = Date.now() - 900000; s.flow.serviceStartedAt = Date.now() - 900000;
    ['placement','agenda','moisture'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.loads[0] = []; s.flow.adj[0] = 0; s.flow.step = 'count';
    a.saveShift(); window.location.hash = '#/stop/' + s.id; a.render(); return 'OK'; })()`), 'OK');
  await sleep(800);
  const door = await text();
  ok('the stacking target is 165, never 160', /\b165\b/.test(door) && !/about 160 pieces/.test(door), door.slice(0, 900));
  ok('  "This trip: Senior delivery 1 of 3 \u2014 165 pieces from the SENIOR pile"', /This trip: Senior delivery 1 of 3 \u2014 165 pieces from the SENIOR pile\./.test(door), door.slice(0, 400));
  shots.push(await chrome.screenshot('loadclear-06-senior-door-390'));
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  await api('/api/operator/settings', { body: { key: 'loading', value: { trailer_has_wood: false } } }).catch(() => null);
  try { await chrome.close(); } catch {}
}
console.log('\nscreenshots: ' + shots.filter(Boolean).join(', '));
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
