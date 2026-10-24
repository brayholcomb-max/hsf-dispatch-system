/* MEXICAN WOOD OR NORMAL WOOD, AT THE DOOR (wood-type-1, Operator 5.0H.146.0 / Driver 4.26.5 / v93)
 *
 * Owner, Sat 2026-10-24 9 AM / 11 AM: HSF sells "Mexican wood" (bigger pieces: a Junior is 180 of them, not 210)
 * beside its normal wood, at the same prices. A custom order is priced by the piece in its wood, so the
 * driver says at the door, before counting, which wood is going on the stack. This runs the real app on a
 * real synced route on a day the Operator set to Mexican wood:
 *
 *   the stop arrives MEXICAN; the count page asks "Which wood is this?" with two big buttons (the ordered
 *   wood primary); NORMAL is tapped; the counter says "Normal wood · 210 pieces is a Junior"; 180 pieces
 *   are counted OFFLINE and the payment screen shows the NORMAL price of 180; back online, the server's
 *   finalized amount is that same price and the stop remembers NORMAL. At 390 and 320 px.
 *
 *     node tests/browser/wood-type.browser.mjs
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
const dollars = (c) => (c / 100).toFixed(2);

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

const priceOf = async (pieces, wood) => {
  const p = await api('/api/operator/price', { body: {
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service: 'STACKED', wood_type: wood } });
  return Number(p.data && p.data.amount_due_cents);
};

const stamp = String(Date.now()).slice(-6);
const ESTIMATE = 150, COUNTED = 180;
const RUNS = [{ width: 390, height: 844, tag: 'w390' }, { width: 320, height: 640, tag: 'w320' }];
const DAYS = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9611, count: RUNS.length });

for (const [i, run] of RUNS.entries()) {
  run.day = DAYS[i];
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Woodtype Driver ' + run.tag + ' ' + stamp, phone: '(555) 016-' + String(1000 + i),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  run.driverId = dv.data && dv.data.driver_id;
  run.token = dv.data && dv.data.device_token;
  ok(run.tag + ': a paired phone exists', !!run.token, dv.status);
  await api('/api/operator/trucks', { body: { driver_id: run.driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'Wood-type fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: run.day, driver_id: run.driverId, response: 'YES' } });
  const w = await api('/api/operator/wood-type', { body: { date: run.day, wood_type: 'MEXICAN' } });
  eq(run.tag + ': the Operator sets Mexican wood going out that day', w.data && w.data.day && w.data.day.wood_type, 'MEXICAN');
  const o = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'wood-' + run.tag + '-' + stamp,
    /* Unique per run, so a rerun on the same database is a new customer, never a duplicate of the last one. */
    customer_name: 'ZZ Woodtype ' + run.tag + ' ' + stamp, phone: '(555) 01' + stamp.slice(-1) + '-' + String(1000 + i + Number(stamp.slice(-3))),
    address: (60 + i) + ' Zzcedar Knoll ' + stamp + ' Way, Cumming', service: 'STACKED',
    requested_date: run.day, planned_date: run.day, source_timestamp: new Date().toISOString(),
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }] } });
  run.order = o.data && o.data.order_id;
  ok(run.tag + ': a custom order exists', !!run.order, o.data);
  const ap = await approveDay((p, x = {}) => api(p, x), run.day);
  ok(run.tag + ': its day is approved and sent', ap.ok, { status: ap.status, data: ap.data });
  run.stopId = sql(`SELECT id FROM route_stops WHERE order_id = ${lit(run.order)} AND status != 'CANCELED'`);
  eq(run.tag + ': the stop goes out as Mexican wood', sql(`SELECT wood_type FROM route_stops WHERE id = ${lit(run.stopId)}`), 'MEXICAN');
  run.normalCents = await priceOf(COUNTED, 'NORMAL');
  run.mexicanCents = await priceOf(COUNTED, 'MEXICAN');
  ok(run.tag + ': 180 Mexican pieces is $295, 180 normal pieces is less', run.mexicanCents === 29500 && run.normalCents < 29500,
    { mexican: run.mexicanCents, normal: run.normalCents });
}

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
const findStop = (orderId) => `(HSFApp.getShift().stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; })`;

try {
  for (const run of RUNS) {
    console.log('\n== ' + run.width + ' px ==');
    await network(true);
    await chrome.goto(API + '/');
    await sleep(900);
    await js(`(function(){ try { localStorage.clear(); } catch (e) {}
      localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(run.token)});
      localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${JSON.stringify(run.day)}, configured: true,
        settingsVersion: 3, driverName: ${JSON.stringify('ZZ Woodtype Driver ' + run.tag + ' ' + stamp)}, loadLocation: 'The barn' }));
      return 1; })()`);
    await chrome.goto(API + '/?wt=' + Date.now());
    await sleep(2200);
    await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
    await sleep(3000);
    await chrome.setViewport(run.width, run.height);

    const seeded = JSON.parse(String(await js(`(function(){ var s = ${findStop(run.order)}; return JSON.stringify(s ? { wood: s.woodType,
      matters: !!(s.woodPricing && s.woodPricing.woodMatters), mx: s.woodPricing && s.woodPricing.woodCounts && s.woodPricing.woodCounts.MEXICAN.JUNIOR.count } : null); })()`)));
    eq('the stop arrives as Mexican wood, with both woods to price by', JSON.stringify(seeded), JSON.stringify({ wood: 'MEXICAN', matters: true, mx: 180 }));

    await network(false);
    /* At the door, nothing counted yet. */
    eq('he stands at the count, nothing stacked yet', await js(`(function(){
      var a = window.HSFApp; var sh = a.getShift();
      if (!sh.startedAt) sh.startedAt = Date.now();
      (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
      sh.startRouteSent = true; sh.truckConfirmed = true;
      var s = ${findStop(run.order)}; if (!s) return 'NO_STOP';
      s.flow.parked = true; s.flow.present = true; s.flow.cardReviewed = true; s.flow.enoughWood = true;
      s.flow.etaTextSent = true; s.flow.startedDriving = true;
      s.flow.arrivedAt = Date.now() - 900000; s.flow.serviceStartedAt = Date.now() - 900000;
      ['placement','agenda','moisture'].forEach(function (k) { s.flow.checks[k] = true; });
      s.flow.loads[0] = []; s.flow.adj[0] = 0; s.flow.customFinal = false; s.flow.step = 'count';
      a.saveShift(); window.location.hash = '#/stop/' + s.id; a.render(); return 'OK'; })()`), 'OK');
    await sleep(700);
    const page = String(await js(`(document.getElementById('main') || document.body).innerText`));
    ok('the page asks "Which wood is this?" and says the order is Mexican wood', /Which wood is this\?/.test(page) && /Mexican wood/.test(page), page.slice(0, 400));
    const btns = JSON.parse(String(await js(`(function(){ return JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-act="rd-wood"]'),
      function (b) { var r = b.getBoundingClientRect(); return { v: b.getAttribute('data-v'), primary: b.classList.contains('btn--primary'),
        h: Math.round(r.height), left: r.left, right: r.right, vw: window.innerWidth }; })); })()`)));
    eq('two big buttons, Mexican (the order\'s) first and primary', btns.map((b) => b.v + (b.primary ? '*' : '')).join(','), 'MEXICAN*,NORMAL');
    ok('  each at least 44 px tall and on screen', btns.length === 2 && btns.every((b) => b.h >= 44 && b.left >= 0 && b.right <= b.vw + 0.5), btns);
    ok('  no counter yet: one question on the screen', String(await js(`String(!!document.querySelector('.rd-counter'))`)) === 'false');
    await chrome.screenshot('wood-01-which-wood-' + run.width);

    eq('he taps NORMAL WOOD', await click('[data-act="rd-wood"][data-v="NORMAL"]'), 'OK');
    await sleep(600);
    const line = String(await js(`((document.querySelector('[data-wood]') || {}).innerText || '')`));
    ok('the counter says "Normal wood · 210 pieces is a Junior"', /Normal wood/.test(line) && /210 pieces is a Junior/.test(line), line);
    ok('  and now shows the counter', String(await js(`String(!!document.querySelector('.rd-counter'))`)) === 'true');

    /* He stacks 180 and the customer says stop. */
    await js(`(function(){ var a = window.HSFApp; var s = ${findStop(run.order)};
      s.flow.loads[0] = [${COUNTED}]; s.flow.checks.delivered = true; s.flow.checks.neat = true; a.saveShift(); a.render(); return 1; })()`);
    await sleep(500);
    await chrome.screenshot('wood-02-count-normal-' + run.width);
    eq('he taps CUSTOMER SAID STOP', await click('#actionbar [data-act="rd-count-done"][data-v="CUSTOMER_SAID_STOP"]'), 'OK');
    await sleep(600);
    eq('  on to the after photo', await js(`(function(){ var a = window.HSFApp; var s = ${findStop(run.order)};
      if (s.flow.step !== 'photo') return 'AT_' + s.flow.step;
      s.flow.checks.cleanup = true; s.flow.checks.photo = true; s.flow.photoSent = true; s.flow.step = 'final';
      a.saveShift(); a.render(); var b = document.querySelector('#actionbar [data-act="rd-shown"]'); if (!b) return 'NO_SHOWN'; b.click(); return 'OK'; })()`), 'OK');
    await sleep(700);
    const money = String(await js(`((document.querySelector('.rd-money') || {}).textContent || '').trim()`));
    eq('PAYMENT: 180 pieces at the NORMAL price, worked out offline', money, '$' + dollars(run.normalCents));
    ok('  not the Mexican $295.00', money !== '$295.00', money);
    await chrome.screenshot('wood-03-payment-' + run.width);

    console.log('-- signal back: the server prices the same count with the same wood --');
    await network(true);
    let fin = '';
    for (let t = 0; t < 30; t++) {
      await js(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
      await sleep(1000);
      fin = sql(`SELECT finalized_basis || '|' || finalized_amount_cents || '|' || COALESCE(wood_type, '') FROM route_stops WHERE id = ${lit(run.stopId)}`);
      if (/^CORRECTION:driver-custom-count/.test(fin)) break;
    }
    eq('the server finalized it at the phone\'s NORMAL price and the stop remembers NORMAL', fin,
      'CORRECTION:driver-custom-count|' + run.normalCents + '|NORMAL');
  }

  console.log('\n== the Operator: WOOD GOING OUT on the plan heading, a sheet with the two woods ==');
  const wait = sleep;
  const waitFor = async (expr, ms = 20000) => { const end = Date.now() + ms;
    while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await sleep(250); } return false; };
  await network(true);
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Woodtype '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(OP)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  await wait(800);
  const day = RUNS[0].day;
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}
    var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(day)};d.dispatchEvent(new Event('change'));return 1;})()`);
  ok('the day opens with its wood on the plan heading', await waitFor(`document.getElementById('planRegion') &&
    document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(day)} &&
    document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#planWood [data-act="wood-open"]')`, 30000));
  const tag = JSON.parse(String(await js(`(function(){ var b=document.querySelector('#planWood [data-act="wood-open"]'), h=document.getElementById('planH'),
    row=document.querySelector('.wsp-hrow'); var rb=b.getBoundingClientRect(), rh=h.getBoundingClientRect(), rr=row.getBoundingClientRect();
    return JSON.stringify({ text: b.textContent, wood: b.getAttribute('data-wood-day'), heading: h.textContent, tapH: Math.round(rb.height),
      sameLine: Math.abs((rb.top + rb.bottom) / 2 - (rh.top + rh.bottom) / 2) < 14, rowH: Math.round(rr.height), headH: Math.round(rh.height),
      right: rb.right, vw: window.innerWidth }); })()`)));
  eq('  it says MEXICAN WOOD', [tag.text.replace(/\s*▾$/, ''), tag.wood], ['MEXICAN WOOD', 'MEXICAN']);
  ok('  the heading itself is unchanged', /^(HSF’s plan|Your plan|Sent to the drivers)$/.test(tag.heading), tag.heading);
  ok('  on the heading\'s own line, a full tap target, adding no row', tag.sameLine && tag.tapH >= 44 && tag.right <= tag.vw + 0.5 &&
    tag.rowH <= tag.headH + 12, tag);
  await chrome.screenshot('wood-04-operator-day-390');
  eq('Lyle taps it', await click('#planWood [data-act="wood-open"]'), 'OK');
  ok('  a sheet with two big buttons, Mexican lit', await waitFor(`document.querySelectorAll('#opSheet [data-act="wood-day"]').length === 2`) &&
    String(await js(`(document.querySelector('#opSheet [data-act="wood-day"].btn--primary') || {}).getAttribute ? document.querySelector('#opSheet [data-act="wood-day"].btn--primary').getAttribute('data-wood') : ''`)) === 'MEXICAN');
  await chrome.screenshot('wood-05-operator-sheet-390');
  eq('he picks NORMAL WOOD', await click('#opSheet [data-act="wood-day"][data-wood="NORMAL"]'), 'OK');
  ok('  the heading now says NORMAL WOOD', await waitFor(`/NORMAL WOOD/.test((document.querySelector('#planWood [data-act="wood-open"]') || {}).textContent || '')`, 20000));
  const g = await api('/api/operator/wood-type?date=' + day);
  eq('  and the server has the day as normal wood, set for the day', [g.data && g.data.day.wood_type, g.data && g.data.day.source], ['NORMAL', 'DAY']);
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
