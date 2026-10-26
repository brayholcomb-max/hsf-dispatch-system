/* FILL MY SPACE ON THE DRIVER'S PHONE AND THE OPERATOR'S SHEET (fill-my-space-2 P0, 2026-09-29)
 *
 * A real fill-my-space order showed the Driver a bare "275 pieces" — a driver can read that as
 * "deliver 275 and stop". The customer asked for their rack to be filled, and is probably not home.
 * This drives the real Driver app at 390 px on a real synced route, and the real Operator sheet:
 *
 *   3  the load list / load screen / barn instruction never present 275 as a count to deliver or load
 *   4  the stop card says FILL MY SPACE, DO NOT STOP AT 275, estimate secondary, photo SENT BY TEXT
 *   5  nobody home: SPACE FULL → confirm the actual count → price → UNPAID, no CUSTOMER SAID STOP
 *   7  an actual count above 275 is the price on the final screen, payment, completion, ledger
 *   8  EXPECTED NEED (the estimate) and LOAD RESERVE (what to bring) are separate lines
 *   9  offline, the fill instruction is on the phone (cached route packet, rendered with no signal)
 *   10 the Operator sheet keeps planning estimate / actual count / final price apart, and SAVE
 *      with a new estimate keeps FILL MY SPACE (2)
 *
 *     node tests/browser/fill-space-driver.browser.mjs
 * Invented ZZ customers, 555 numbers and invented streets only. */

import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
/* A query against a column an older build lacks answers SQL_ERROR, so the assertion fails by name. */
const sql = (q) => { try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'SQL_ERROR'; } };
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dollars = (c) => (c / 100).toFixed(2);
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* "275" may appear only as the planning estimate: "~275", or "DO NOT STOP AT 275". Anything else
   (a bare "275 pieces", "COUNT 275", "TARGET 289" built from it) is the defect. */
const bare275 = (t) => String(t).replace(/~275|STOP AT 275/g, '').match(/\b275\b/g) || [];

const stamp = String(Date.now()).slice(-6);
const ESTIMATE = 275, ACTUAL = 312;
const priceOf = async (pieces) => Number((await api('/api/operator/price', { body: {
  items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service: 'STACKED' } })).data.amount_due_cents);
const [DAY1, DAY2] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9763, count: 2 });

async function driver(tag, i, day, capacity) {
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Fillspace Phone ' + tag + ' ' + stamp,
    phone: '(555) 019-' + String(4100 + i), training_status: 'READY', driver_tier: 1, issue_device: true } });
  await api('/api/operator/trucks', { body: { driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: capacity,
    evidence_note: 'Fill-space fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: day, driver_id: dv.data.driver_id, response: 'YES' } });
  return { id: dv.data.driver_id, token: dv.data.device_token, name: 'ZZ Fillspace Phone ' + tag + ' ' + stamp };
}
async function order(tag, i, day, items, extra = {}) {
  const r = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'zz-fsd-' + tag + '-' + stamp,
    customer_name: 'ZZ Fillspace ' + tag + ' ' + stamp, phone: '(555) 019-' + String(5100 + i),
    address: (910 + i) + ' Zzfillphone Ct, Cumming', service: 'STACKED', requested_date: day, planned_date: day,
    source_timestamp: new Date().toISOString(), items, ...extra } });
  return r.data && r.data.order_id;
}

/* DAY 1: Casey's shape. One fill-my-space stop, nobody home, one load (the final COUNT load). */
const D1 = await driver('One', 1, DAY1, 3);
const CASEY = await order('Casey', 1, DAY1, [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }],
  { fill_mode: 'FILL_SPACE', expected_home: 'NO', placement_access: 'The rack by the back door' });
eq('the fill-my-space order is FILL_SPACE with a planning estimate of 275',
  sql(`SELECT fill_mode FROM orders WHERE id = ${lit(CASEY)}`) + '|' + sql(`SELECT custom_pieces FROM order_items WHERE order_id = ${lit(CASEY)}`), 'FILL_SPACE|275');
const ap1 = await approveDay((p, x = {}) => api(p, x), DAY1);
ok('day 1 is approved', ap1.ok, ap1.data);
const STOP1 = sql(`SELECT id FROM route_stops WHERE order_id = ${lit(CASEY)} AND status != 'CANCELED'`);
const estCents = await priceOf(ESTIMATE), actualCents = await priceOf(ACTUAL);

/* DAY 2: a Junior promised early, then a fill-my-space stop: two loads, the fill on the final one. */
const D2 = await driver('Two', 2, DAY2, 2.4);
const EARLY = await order('Early', 2, DAY2, [{ package: 'JUNIOR', quantity: 1 }], { time_commitment: '8:00-10:00', time_window: '8:00-10:00' });
const LATE = await order('Late', 3, DAY2, [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }], { fill_mode: 'FILL_SPACE' });
const ap2 = await approveDay((p, x = {}) => api(p, x), DAY2);
ok('day 2 is approved', ap2.ok, ap2.data);
const band = (id) => Number(sql(`SELECT load_index FROM route_stops WHERE order_id = ${lit(id)} AND status != 'CANCELED'`));
eq('day 2 is two loads with the fill-my-space stop on the final one', [band(EARLY), band(LATE)], [1, 2]);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', { offline: !online, latency: online ? 30 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await js(`(function(){ try { window.dispatchEvent(new Event(${JSON.stringify(online ? 'online' : 'offline')})); } catch(e){} return 1; })()`);
}
const mainText = () => js(`(function(){ var m = document.getElementById('main') || document.body; return m.innerText; })()`).then(String);
const click = (sel) => js(`(function(){ var b = document.querySelector(${JSON.stringify(sel)});
  if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const overflow = () => js(`(function(){ var vw = document.documentElement.clientWidth, bad = [];
  var scroller = function (e) { for (var p = e.parentElement; p && p.id !== 'main'; p = p.parentElement) {
    var ox = getComputedStyle(p).overflowX; if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') return true; } return false; };
  [].slice.call(document.querySelectorAll('#main *')).forEach(function (e) { if (e.offsetParent === null || scroller(e)) return;
    var r = e.getBoundingClientRect(); if (r.width > 1 && (r.right > vw + 1 || r.left < -1)) bad.push((e.innerText || e.tagName).slice(0, 40)); });
  return JSON.stringify({ vw: vw, sw: document.documentElement.scrollWidth, bad: bad.slice(0, 4) }); })()`).then((t) => JSON.parse(t));
async function phone(d, day) {
  await network(true);
  await chrome.goto(API + '/');
  await sleep(900);
  /* A fresh phone, but the Operator device enrolled on this origin earlier stays enrolled. */
  await js(`(function(){ var keep = localStorage.getItem('hsfOperatorDevice_v1');
    try { localStorage.clear(); } catch (e) {}
    if (keep) localStorage.setItem('hsfOperatorDevice_v1', keep);
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(d.token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${JSON.stringify(day)}, configured: true,
      settingsVersion: 3, driverName: ${JSON.stringify(d.name)}, loadLocation: 'The barn' })); return 1; })()`);
  await chrome.goto(API + '/?fsd=' + Date.now());
  await sleep(2200);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
  await sleep(3000);
  await chrome.setViewport(390, 844);
}
const stopOf = (orderId) => js(`(function(){ var sh = window.HSFApp.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; });
  return s ? JSON.stringify({ id: s.id, fill: !!s.fillMySpace, step: s.flow && s.flow.step, finalBy: s.flow && s.flow.finalBy,
    customFinal: !!(s.flow && s.flow.customFinal), pay: s.result && s.result.payMethod, status: s.status }) : 'null'; })()`)
  .then((t) => JSON.parse(String(t)));
const show = async (hash) => { await js(`(function(){ window.location.hash = ${JSON.stringify(hash)}; window.HSFApp.render(); return 1; })()`); await sleep(700); };
/* wood-at-barn-1: a load screen first asks which wood is on the truck; the approved wood answers it here. */
const showLoad = async (hash) => { await show(hash);
  if (await js(`!!document.querySelector('[data-act="load-wood"]')`)) {
    await js(`(function(){ document.querySelector('[data-act="load-wood"].btn--primary').click(); return 1; })()`); await sleep(700); } };

/* ---------------------------------------------------------------- the Operator, before */
async function operatorSheet(orderId) {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await sleep(1800);
  await js(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
    /* A database with no named phone yet asks "Who's using this phone?" first (name enrolment): Lyle. */
    var nc=document.getElementById('nameCard'), nb=document.querySelector('[data-name-enroll="OPERATOR"]');
    if(nc&&!nc.hidden&&nb){nb.click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='FSD '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(OP)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  await sleep(3500);
  /* The sheet opens through the app's own OPEN ORDER action (the delegated data-act handler every
     ORDERS / TODAY / ROUTES button uses), so a long or filtered ORDERS list cannot hide it. */
  await js(`(function(){var t=document.querySelector('.tab[data-screen="orders"]');if(t)t.click();return 1;})()`);
  await sleep(2500);
  const opened = await js(`(function(){var b=document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(orderId)}]');
    if(!b){b=document.createElement('button');b.type='button';b.setAttribute('data-act','order-edit');
      b.setAttribute('data-id',${JSON.stringify(orderId)});(document.getElementById('main')||document.body).appendChild(b);}
    b.click();return document.querySelector('#opSheet')||1 ? 'OK' : 'MISSING';})()`);
  for (let i = 0; i < 40; i++) { if (await js(`!!document.querySelector('#opSheet #o_lines')`)) break; await sleep(300); }
  await sleep(1500);
  return opened;
}
const sheetState = () => js(`(function(){ var sh = document.querySelector('#opSheet'); if (!sh) return 'null';
  var q = function (s) { var e = sh.querySelector(s); return e ? e.innerText : null; };
  var cb = sh.querySelector('input[data-fill-space]');
  return JSON.stringify({ text: sh.innerText, truth: q('[data-fill-truth]'), estimate: q('[data-truth="estimate"]'),
    actual: q('[data-truth="actual"]'), final: q('[data-truth="final"]'), head: q('#priceBox'), totals: q('[data-totals]'),
    checked: cb ? cb.checked : null, hint: q('#o_lines .pkgline-tbd'),
    label: (function () { var i = sh.querySelector('#o_lines input[data-line-field="custom_pieces"]');
      var l = i && i.closest('label'); var sp = l && l.querySelector('span'); return sp ? sp.innerText : null; })() }); })()`)
  .then((t) => JSON.parse(String(t)));

try {
  console.log('\n== 10 + 2. the Operator sheet at 390: estimate, actual and final are three things ==');
  eq('ORDERS opens Casey\'s sheet', await operatorSheet(CASEY), 'OK');
  const o1 = await sheetState();
  ok('the sheet opened', !!o1, o1);
  if (o1) {
    eq('FILL MY SPACE is ticked on the CUSTOM line', o1.checked, true);
    ok('the piece box is labelled the planning estimate (truck capacity only)', /Planning estimate/i.test(o1.label) && /truck capacity only/i.test(o1.label), o1.label);
    ok('truth box: Planning estimate ~275 (truck capacity only)', /~275 \(truck capacity only\)/.test(o1.estimate || ''), o1.estimate);
    ok('truth box: Actual delivered count TBD', /Actual delivered count/.test(o1.actual || '') && /TBD/.test(o1.actual || ''), o1.actual);
    ok('truth box: Final price TBD', /Final price/.test(o1.final || '') && /TBD/.test(o1.final || ''), o1.final);
    ok('the header says Final price TBD, not the estimate\'s price as the price', /Final price TBD/.test(o1.head || '') && !o1.head.includes(dollars(estCents)), o1.head);
    ok('the totals call the estimate price an estimate (not a quote) and the final TBD',
      /Planning estimate price \(not a quote\)/.test(o1.totals || '') && /Final price\s*TBD/.test(o1.totals || '') && !/Customer pays/.test(o1.totals || ''), o1.totals);
    ok('nowhere on the sheet is 275 the quantity', !/275 pieces\)/.test(o1.text) && !/\(275 pieces/.test(o1.text), o1.text.slice(0, 400));
    const lay = await js(`(function(){ var vw = document.documentElement.clientWidth, bad = [];
      [].slice.call(document.querySelectorAll('#opSheet *')).forEach(function (e) { if (e.offsetParent === null) return;
        var r = e.getBoundingClientRect(); if (r.width > 1 && (r.right > vw + 1 || r.left < -1)) bad.push((e.innerText || e.tagName).slice(0, 30)); });
      return JSON.stringify({ bad: bad.slice(0, 4), sw: document.documentElement.scrollWidth, vw: vw }); })()`).then((t) => JSON.parse(t));
    eq('  nothing on the sheet overflows at 390', lay.bad, []);
    await chrome.screenshot('fill-space-operator-sheet-390');
    /* 2: a new estimate typed on the sheet and SAVED keeps FILL MY SPACE. */
    await js(`(function(){ var i = document.querySelector('#o_lines input[data-line-field="custom_pieces"]'); i.focus(); i.value = '280';
      i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
    await sleep(600);
    await click('#opSheet [data-sheet-ok]');
    for (let i = 0; i < 40; i++) { if (!(await js(`!!document.getElementById('opSheet')`))) break; await sleep(300); }
    eq('SAVE with an estimate of 280 keeps FILL_SPACE', sql(`SELECT fill_mode || '|' || (SELECT custom_pieces FROM order_items WHERE order_id = o.id) FROM orders o WHERE id = ${lit(CASEY)}`), 'FILL_SPACE|280');
    /* Back to 275 (the day was approved at 275; this is the Operator changing it back). */
    const rv = Number(sql(`SELECT revision FROM orders WHERE id = ${lit(CASEY)}`));
    await api('/api/operator/orders/' + CASEY, { method: 'PATCH', body: { expected_revision: rv, items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }] } });
    eq('  and via the API back to 275, still FILL_SPACE', sql(`SELECT fill_mode FROM orders WHERE id = ${lit(CASEY)}`), 'FILL_SPACE');
  }

  console.log('\n== 3 + 8. day 2 at 390: the reload and the final load never ask for 275 ==');
  await phone(D2, DAY2);
  const late = await stopOf(LATE);
  eq('the fill-my-space stop is on the phone as FILL MY SPACE', late && late.fill, true);
  await show('#/stops');
  const list = await mainText();
  ok('the route list names the reload with the fill-my-space load words',
    /BACK TO THE BARN/.test(list) && list.includes('Load for fill my space: bring enough to fill the space; the truck limit is the ceiling.'), list.slice(0, 900));
  ok('  and never COUNT FINAL LOAD with a piece target', !/COUNT FINAL LOAD:\s*\d+/.test(list), list.slice(0, 900));
  eq('  no bare 275 on the route list', bare275(list), []);
  await chrome.screenshot('fill-space-route-list-390');
  await showLoad('#/load/2');
  const load2 = await mainText();
  const need = await js(`(function(){ var e = document.querySelector('[data-fill-need="2"]'); return e ? e.innerText : ''; })()`);
  const reserve = await js(`(function(){ var e = document.querySelector('[data-fill-reserve="2"]'); return e ? e.innerText : ''; })()`);
  ok('LOAD 2: EXPECTED NEED is the planning estimate, said as one', /EXPECTED NEED/.test(need) && /~275 pieces to fill the space \(planning estimate, not what to deliver\)/.test(need), need);
  ok('LOAD 2: LOAD RESERVE is what to bring — never a number to deliver', /LOAD RESERVE/.test(reserve) && /Bring enough to fill the space; the truck limit is the ceiling/.test(reserve) && !/275/.test(reserve), reserve);
  ok('LOAD 2: the final load says load for fill my space, with no TARGET', /FILL MY SPACE/.test(load2) && !/TARGET \d+/.test(load2) && !/COUNT FINAL LOAD/.test(load2), load2.slice(0, 900));
  ok('LOAD 2: the manifest line is FILL MY SPACE (planning estimate ~275, not a limit)', load2.includes('FILL MY SPACE (planning estimate ~275, not a limit)'), load2.slice(0, 900));
  eq('LOAD 2: no bare 275 (and no 289 target built from it)', [bare275(load2), /\b289\b/.test(load2)], [[], false]);
  eq('LOAD 2: LOAD READY is not held back by a count target', await js(`(function(){ var b = [].slice.call(document.querySelectorAll('button')).find(function (x) { return /LOAD READY/.test(x.innerText); }); return b ? b.innerText.trim() : null; })()`), 'LOAD READY');
  const o2 = await overflow();
  eq('  nothing overflows at 390', [o2.bad, o2.sw <= o2.vw + 1], [[], true]);
  await chrome.screenshot('fill-space-load2-390');

  console.log('\n== 4 + 3. day 1 at 390: the stop card and the barn say FILL MY SPACE ==');
  await phone(D1, DAY1);
  const c0 = await stopOf(CASEY);
  eq('Casey\'s stop is on the phone as FILL MY SPACE', c0 && c0.fill, true);
  await show('#/start');
  const start = await mainText();
  ok('the barn card (final load) says load for fill my space, no COUNT number', start.includes('Load for fill my space: bring enough to fill the space; the truck limit is the ceiling.') && !/COUNT \d+/.test(start), start.slice(0, 900));
  eq('  no bare 275 at the barn', bare275(start), []);
  await showLoad('#/load/1');
  const load1 = await mainText();
  ok('the load screen: EXPECTED NEED ~275 (estimate) and LOAD RESERVE (fill; truck limit)', /EXPECTED NEED/.test(load1) && /LOAD RESERVE/.test(load1) && !/Pieces to load/.test(load1), load1.slice(0, 700));
  eq('  no bare 275 and no target on the load screen', [bare275(load1), /TARGET \d+|\b289\b/.test(load1)], [[], false]);
  await chrome.screenshot('fill-space-load1-390');

  /* The stop card, as a driver who has arrived and parked reaches it. */
  await js(`(function(){ var a = window.HSFApp, sh = a.getShift(); if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    var s = sh.stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(CASEY)}; });
    s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.parked = true;
    s.flow.arrivedAt = Date.now() - 900000; s.flow.serviceStartedAt = Date.now() - 900000; s.flow.step = 'agenda';
    /* driver-redesign-1: the whole customer card is one tap from Help (Customer details and notes). */
    a.saveShift(); window.location.hash = '#/stopcard/' + s.id; a.render(); return 1; })()`);
  await sleep(800);
  const card = await mainText();
  const fb = await js(`(function(){ var b = document.querySelector('[data-fill-target]'); if (!b) return 'null';
    var fs = function (sel) { var e = b.querySelector(sel); if (!e) return null; var c = getComputedStyle(e); return { size: parseFloat(c.fontSize), weight: parseInt(c.fontWeight, 10), color: c.color }; };
    return JSON.stringify({ text: b.innerText, imgs: b.querySelectorAll('img').length, goal: fs('.fms-goal strong') || fs('.fms-goal'), est: fs('.fms-est'),
      anyImg: document.querySelectorAll('#main img[src*="photo"], #main img[alt*="customer" i]').length }); })()`).then((t) => JSON.parse(String(t)));
  ok('STOP CARD: FILL MY SPACE', !!fb && /^FILL MY SPACE/m.test(fb.text), fb);
  ok('STOP CARD: Fill the customer’s rack/space completely', !!fb && fb.text.includes('Fill the customer’s rack/space completely'), fb && fb.text);
  ok('STOP CARD: Planning estimate ~275 pieces (truck planning only) · DO NOT STOP AT 275',
    !!fb && fb.text.includes('Planning estimate ~275 pieces (truck planning only) · DO NOT STOP AT 275'), fb && fb.text);
  ok('STOP CARD: Actual delivered: TBD', !!fb && fb.text.includes('Actual delivered: TBD'), fb && fb.text);
  ok('STOP CARD: Customer may not be home', !!fb && fb.text.includes('Customer may not be home'), fb && fb.text);
  ok('STOP CARD: Photo/reference: SENT BY TEXT (no in-app photo)', !!fb && fb.text.includes('Photo/reference: SENT BY TEXT — no in-app photo on this order'), fb && fb.text);
  eq('  no image claims a customer photo — honest fallback only (R2 is unbound)', [fb && fb.imgs, fb && fb.anyImg], [0, 0]);
  ok('  the estimate is visibly secondary (smaller and lighter than the target)',
    !!fb && fb.est && fb.goal && fb.est.size < fb.goal.size && fb.est.weight < fb.goal.weight, fb);
  ok('STOP CARD: the amount reads Final price TBD, never the estimate price', card.includes('Final price: TBD') && !card.includes(dollars(estCents)), card.slice(0, 900));
  eq('STOP CARD: no bare 275 anywhere on the screen', bare275(card), []);
  const oc = await overflow();
  eq('  nothing overflows at 390', [oc.bad, oc.sw <= oc.vw + 1], [[], true]);
  await chrome.screenshot('fill-space-stop-card-390');

  console.log('\n== 9. offline: the fill instruction is on the phone with no signal ==');
  await network(false);
  const cached = await js(`(function(){ try { var sh = JSON.parse(localStorage.getItem('hsf_driver_shift_v1') || '{}');
    var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(CASEY)}; });
    return s ? JSON.stringify({ fill: s.fillMySpace, items: s.items }) : 'null'; } catch (e) { return 'null'; } })()`).then((t) => JSON.parse(String(t)));
  eq('the cached route packet on the phone carries FILL MY SPACE and the estimate', cached && [cached.fill, (cached.items || []).map((i) => i.customPieces)], [true, [ESTIMATE]]);
  await chrome.goto(API + '/?offline=' + Date.now());
  await sleep(2500);
  const reloaded = await js(`!!(window.HSFApp && window.HSFApp.getShift)`);
  if (reloaded) {
    await chrome.setViewport(390, 844);
    await js(`(function(){ var s = window.HSFApp.getShift().stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(CASEY)}; });
      window.location.hash = '#/stopcard/' + s.id; window.HSFApp.render(); return 1; })()`);
    await sleep(800);
    const off = await mainText();
    ok('reloaded with NO signal (served by the app cache), the stop card still says FILL MY SPACE and DO NOT STOP AT 275',
      off.includes('FILL MY SPACE') && off.includes('DO NOT STOP AT 275') && off.includes('Photo/reference: SENT BY TEXT'), off.slice(0, 600));
  } else {
    /* No service worker in this browser: prove the render with no signal on the live page instead. */
    await network(true); await phone(D1, DAY1); await network(false);
    await js(`(function(){ var s = window.HSFApp.getShift().stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(CASEY)}; });
      window.location.hash = '#/stopcard/' + s.id; window.HSFApp.render(); return 1; })()`);
    await sleep(800);
    const off = await mainText();
    ok('with NO signal, the stop card still says FILL MY SPACE and DO NOT STOP AT 275 (no app cache in this browser)',
      off.includes('FILL MY SPACE') && off.includes('DO NOT STOP AT 275'), off.slice(0, 600));
  }
  await chrome.screenshot('fill-space-offline-390');

  console.log('\n== 5 + 7. nobody home, offline: fill the rack, SPACE FULL, confirm 312, UNPAID ==');
  /* wood-early-1 (owner 2026-10-26): parked, nobody home, offline: the wood is still asked before the stacking. */
  await js(`(function(){ var a = window.HSFApp, sh = a.getShift();
    var s = sh.stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(CASEY)}; });
    s.flow.etaTextSent = true; s.flow.enoughWood = true; s.flow.present = false; s.flow.step = 'navigate';
    a.saveShift(); window.location.hash = '#/stop/' + s.id; a.render(); return 1; })()`);
  await sleep(600);
  eq('wood-early-1: he taps I\'m parked', await click('#actionbar [data-act="rd-parked"]'), 'OK');
  await sleep(600);
  const wq = await mainText();
  ok('  "Which wood are you stacking?" before the fill, with what a Junior is in each wood and the call hint',
    /Which wood are you stacking\?/.test(wq) && /A Junior is about \d+ pieces/.test(wq) && /Not sure which wood\? Call/.test(wq) && !/Mexican/i.test(wq), wq.slice(0, 500));
  eq('  he confirms the lit wood; nobody is home, so the not-home page is next', await click('[data-act="rd-wood-door"].btn--primary'), 'OK');
  await sleep(500);
  eq('  on to the not-home page', (await stopOf(CASEY)).step, 'absent');
  await js(`(function(){ var a = window.HSFApp, sh = a.getShift();
    var s = sh.stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(CASEY)}; });
    s.flow.cardReviewed = true; s.flow.enoughWood = true; s.flow.present = false;
    s.flow.infoSufficient = true; s.flow.expectedAbsence = true;
    ['delivered', 'neat'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.loads[0] = [60, 60, 60, 60, 72]; s.flow.adj[0] = 0; s.flow.customFinal = false; s.flow.step = 'count';
    a.saveShift(); window.location.hash = '#/stop/' + s.id; a.render(); return 1; })()`);
  await sleep(800);
  const cnt = await mainText();
  ok('the count page leads with the fill target, and SPACE FULL is the primary button',
    cnt.includes('Fill the customer’s rack/space completely') &&
    (await js(`(function(){ var b = document.querySelector('#actionbar [data-act="rd-count-done"][data-v="SPACE_FULL"]'); return !!b && b.classList.contains('btn--primary'); })()`)), cnt.slice(0, 700));
  ok('  the counter shows what is stacked (312), never the planning estimate',
    Number(await js(`(document.querySelector('.rd-counter input') || {}).value`)) === ACTUAL);
  ok('  CUSTOMER SAID STOP is still there for a customer who is present, as the secondary choice',
    await js(`(function(){ var b = document.querySelector('#actionbar [data-act="rd-count-done"][data-v="CUSTOMER_SAID_STOP"]'); return !!b && !b.classList.contains('btn--primary'); })()`));
  eq('  no bare 275 on the count page', bare275(cnt), []);
  const bar = String(await js(`document.getElementById('actionbar').innerText`));
  ok('  the button repeats the actual count he confirms: Space full: 312 stacked', /Space full: 312 stacked/.test(bar), bar);
  await chrome.screenshot('fill-space-count-390');
  eq('  and nothing is final until he confirms', (await stopOf(CASEY)).customFinal, false);
  eq('he confirms SPACE FULL with the actual count', await click('#actionbar [data-act="rd-count-done"][data-v="SPACE_FULL"]'), 'OK');
  await sleep(600);
  /* pay-wood-1: the wood is asked after the final count, before the total; SPACE FULL is kept through the answer. */
  eq('  "Which wood did you stack?" comes next, nothing final yet', (await stopOf(CASEY)).customFinal, false);
  eq('  he confirms the pre-selected wood', await click('[data-act="rd-wood"].btn--primary'), 'OK');
  await sleep(600);
  const st1 = await stopOf(CASEY);
  eq('the count is final, set by SPACE FULL — not by a customer', [st1.customFinal, st1.finalBy], [true, 'SPACE_FULL']);

  /* The rest of an absent delivery, then the payment screen. */
  await js(`(function(){ var a = window.HSFApp, sh = a.getShift();
    var s = sh.stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(CASEY)}; });
    s.flow.checks.cleanup = true; s.flow.checks.photo = true; s.flow.photoSent = true;
    (window.HSF.VIDEO_STEPS || []).forEach(function (v) { s.flow.videoChecks[v.id] = true; }); s.flow.videoSent = true;
    s.flow.step = 'video'; a.saveShift(); a.render(); return 1; })()`);
  await sleep(600);
  eq('he moves on to payment', await click('#actionbar [data-act="step-next"]'), 'OK');
  await sleep(700);
  eq('  the payment screen is open', (await stopOf(CASEY)).step, 'payment');
  const pay = await js(`(function(){ var v = document.querySelector('.rd-money'); return v ? v.textContent.trim() : null; })()`);
  eq('PAYMENT: amount due is price(312)', pay, '$' + dollars(actualCents));
  eq('nobody home to pay: he picks UNPAID (the existing follow-up path)', await click('[data-act="pay-method"][data-v="UNPAID"]'), 'OK');
  await sleep(500);
  eq('he continues', await click('#actionbar .btn--primary'), 'OK');
  await sleep(700);
  await js(`(function(){ var a = window.HSFApp, sh = a.getShift();
    var s = sh.stops.find(function (x) { return x.sharedOrderId === ${JSON.stringify(CASEY)}; });
    s.result.reviewOutcome = 'NOT ASKED'; s.result.issue = 'Customer not home'; s.flow.pulledAway = true; s.flow.step = 'complete';
    a.saveShift(); a.render(); return 1; })()`);
  await sleep(600);
  const closeout = await mainText();
  ok('CLOSEOUT on the phone: UNPAID $' + dollars(actualCents), closeout.includes('UNPAID $' + dollars(actualCents)), closeout.slice(0, 600));
  eq('he finishes the stop', await click('[data-act="finish-stop"]'), 'OK');
  await sleep(800);
  const msg = await js(`(function(){ try { var ob = JSON.parse(localStorage.getItem('hsf_driver_outbox_v1') || '[]');
    var c = ob.filter(function (e) { return e.type === 'COMPLETE'; }).pop(); return c ? c.text : ''; } catch (e) { return ''; } })()`);
  ok('COMPLETION message: UNPAID $' + dollars(actualCents) + ', no customer-said-stop claim', String(msg).includes('$' + dollars(actualCents)) && !/said stop/i.test(msg), msg);
  eq('nothing reached the server while offline', Number(sql(`SELECT COUNT(*) FROM revenue_entries WHERE route_stop_id = ${lit(STOP1)}`)), 0);

  console.log('\n-- signal back: the server agrees with the phone, field for field --');
  await network(true);
  await js(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
  let ledger = '';
  for (let t = 0; t < 30 && !ledger; t++) {
    await sleep(1000);
    if (t % 5 === 4) await js(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
    ledger = sql(`SELECT amount_cents FROM revenue_entries WHERE route_stop_id = ${lit(STOP1)} AND status <> 'VOID'`);
  }
  eq('LEDGER = price(312)', Number(ledger), actualCents);
  eq('STOP final price = price(312)', Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(STOP1)}`)), actualCents);
  eq('ORDER amount = price(312)', Number(sql(`SELECT amount_due_cents FROM orders WHERE id = ${lit(CASEY)}`)), actualCents);
  eq('PAYMENT recorded UNPAID, the Operator is asked to follow up',
    [sql(`SELECT UPPER(method) FROM payment_status WHERE route_stop_id = ${lit(STOP1)}`),
     Number(sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(STOP1)} AND type = 'UNPAID' AND resolved = 0`))], ['UNPAID', 1]);
  const pls = sql(`SELECT group_concat(event_type || '=' || COALESCE(json_extract(event_payload_json, '$.custom_pieces'), '') || '/' || COALESCE(json_extract(event_payload_json, '$.count_basis'), ''), ' ') FROM completion_events WHERE route_stop_id = ${lit(STOP1)} AND event_type IN ('DELIVERED', 'COMPLETE')`);
  ok('COMPLETION events carry 312 / SPACE_FULL', /DELIVERED=312\/SPACE_FULL/.test(pls) && /COMPLETE=312\/SPACE_FULL/.test(pls), pls);
  const allPl = sql(`SELECT group_concat(event_payload_json, ' ') FROM completion_events WHERE route_stop_id = ${lit(STOP1)}`);
  ok('NO customer-approval event: nothing says CUSTOMER_SAID_STOP or approval', !/CUSTOMER_SAID_STOP|said stop|approv/i.test(allPl), allPl.slice(0, 500));
  eq('the planning estimate is still 275 and never became a quote',
    sql(`SELECT (SELECT custom_pieces FROM order_items WHERE order_id = o.id) || '|' || COALESCE(quoted_amount_cents, 'NULL') FROM orders o WHERE id = ${lit(CASEY)}`), '275|NULL');
  const rv = (await api('/api/operator/day-review?date=' + DAY1)).data || {};
  ok('CLOSEOUT (day review) carries price(312)', JSON.stringify(rv).includes(dollars(actualCents)) || JSON.stringify(rv).includes(String(actualCents)));

  console.log('\n== 10. the Operator sheet after the delivery ==');
  eq('ORDERS opens Casey\'s sheet again', await operatorSheet(CASEY), 'OK');
  const o3 = await sheetState();
  if (!o3) console.log('  (no sheet) screen: ' + JSON.stringify(String(await js(`document.body.innerText`)).slice(0, 700)));
  ok('truth box: Planning estimate ~275 (truck capacity only)', /~275 \(truck capacity only\)/.test((o3 && o3.estimate) || ''), o3 && o3.estimate);
  ok('truth box: Actual delivered count 312 (SPACE FULL)', /312/.test((o3 && o3.actual) || '') && /SPACE FULL/.test(o3.actual), o3 && o3.actual);
  ok('truth box: Final price $' + dollars(actualCents), ((o3 && o3.final) || '').includes('$' + dollars(actualCents)), o3 && o3.final);
  ok('  and the header is the final price, not TBD, not the estimate', ((o3 && o3.head) || '').includes('$' + dollars(actualCents)) && !/TBD/.test(o3.head), o3 && o3.head);
  await chrome.screenshot('fill-space-operator-after-390');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.stack || e).slice(0, 600)));
} finally {
  try { await network(true); } catch {}
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
