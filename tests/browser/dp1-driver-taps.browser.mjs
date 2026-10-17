/* DP1 (2026-09-30) — HOW MANY TAPS A NORMAL DELIVERY COSTS, AND THE CHANGED SCREENS AT 320 PX AND 200%.
 *
 * Measured on production (fbdbb52) with this same walk: 30 taps and 3 typed fields per delivery,
 * and the morning asked the same things twice (start list, then departure list). The walk below
 * uses the real controls a driver sees, in the order the screens offer them, and counts every tap.
 *
 * THIS SUITE HOLDS:
 *   a normal delivery (customer home, cash, review scanned) is at most 23 taps (18 + the five agenda points, 4.20.14) and 3 typed fields;
 *     the count at the door, the photo match, SPACE FULL (other suites), the payment method and the
 *     typed amount are all still asked;
 *   the morning asks each departure fact once and the first GO records the departure;
 *   20-22. the screens this pass changed (start list, load GO, home GO, the card-and-question step,
 *     the photo step, the blocked FINISH card) at 320 px wide and at 200% text: no sideways
 *     scroll, no controls overlapping, and the primary action on screen, not hidden or cut off.
 *     NOTE: the Driver's CSS is in px, so a 200% root font changes nothing on this app (design-perf
 *     checkpoint item 14, not in this pass); the check is still run so a later rem change is held.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/dp1-driver-taps.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch('tests/browser/artifacts');
let taps = 0, fields = 0;
const q = (sel) => chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); return !!(b && b.offsetParent!==null && !b.disabled); })()`);
async function tap(sel, why) {
  const r = await chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); if(!b) return 'MISSING'; if(b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
  if (r !== 'OK') throw new Error('tap ' + sel + ' ' + r + ' (' + why + ') at ' + await chrome.eval('location.hash'));
  taps++; await wait(400);
}
async function setBind(bind, v) {
  const r = await chrome.eval(`(function(){ var i=document.querySelector('[data-bind=' + ${J(J(bind))} + ']'); if(!i) return 'MISSING';
    i.value=${J(String(v))}; i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new Event('change',{bubbles:true})); return 'OK'; })()`);
  if (r !== 'OK') throw new Error('no field ' + bind);
  fields++; await wait(300);
}

/* ---- the layout check: 320 px, then 320 px at 200% text ---- */
const LAYOUT = `(function(){
  var vw = window.innerWidth, vh = window.innerHeight;
  function vis(e){ var r=e.getBoundingClientRect(); var cs=getComputedStyle(e); return r.width>0 && r.height>0 && cs.visibility!=='hidden' && cs.display!=='none'; }
  var overlaps = [];
  Array.prototype.forEach.call(document.querySelectorAll('.btn-row, .rowcard-actions, #actionbar, .card-head, .hubgrid, .qtools'), function(g){
    var kids = Array.prototype.filter.call(g.children, function(k){ var p=getComputedStyle(k).position; return vis(k) && (p==='static'||p==='relative'); });
    for (var i=0;i<kids.length;i++) for (var j=i+1;j<kids.length;j++){ var a=kids[i].getBoundingClientRect(), b=kids[j].getBoundingClientRect();
      var ox=Math.min(a.right,b.right)-Math.max(a.left,b.left), oy=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);
      if (ox>3 && oy>3) overlaps.push((kids[i].textContent||'').trim().slice(0,20)+' x '+(kids[j].textContent||'').trim().slice(0,20)); } });
  var prim = Array.prototype.filter.call(document.querySelectorAll('#actionbar .btn--primary, #main .btn--big, #main .btn--primary, #main [data-act="rdy-return"], #main [data-act="rdy-toggle"]'), vis)[0] || null;
  var pr = prim ? prim.getBoundingClientRect() : null;
  var inBar = prim ? !!prim.closest('#actionbar') : false;
  return JSON.stringify({ vw: vw, font: getComputedStyle(document.documentElement).fontSize,
    hScroll: document.documentElement.scrollWidth > vw + 1, overlaps: overlaps,
    primary: prim ? (prim.textContent||'').trim().slice(0,40) : null,
    primaryInside: !!pr && pr.left >= -1 && pr.right <= vw + 1,
    primaryOnScreen: !!pr && (inBar ? (pr.top >= 0 && pr.bottom <= vh + 1) : true),
    primaryClipped: !!prim && prim.scrollWidth > prim.clientWidth + 2 });
})()`;
async function layout(name) {
  const out = {};
  for (const [w, h, font] of [[320, 700, ''], [320, 700, '32px']]) {
    await chrome.setViewport(w, h);
    await chrome.eval(`(function(){ document.documentElement.style.fontSize=${J(font)}; HSFApp.render(); return 1; })()`);
    await wait(500);
    const r = JSON.parse(await chrome.eval(LAYOUT));
    const tag = name + ' at ' + w + 'px' + (font ? ' / 200%' : '');
    ok(tag + ': no sideways scroll', !r.hScroll, r);
    eq(tag + ': no controls overlapping', r.overlaps, []);
    ok(tag + ': the primary action is on screen and not cut off', !!r.primary && r.primaryInside && r.primaryOnScreen && !r.primaryClipped, r);
    if (!font) await chrome.screenshot('dp1-' + name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '-320');
    out[font ? 't200' : 'w320'] = r;
  }
  await chrome.eval(`(function(){ document.documentElement.style.fontSize=''; HSFApp.render(); return 1; })()`);
  await chrome.setViewport(390, 844);
  await wait(300);
  return out;
}

try {
  await chrome.setViewport(390, 844);
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 9187, count: 1 });
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Dptap ' + tail, phone: '(555) 019-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const token = dv.data.device_token, driverId = dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 2, evidence_note: 'DP1 tap fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES' } });
  for (let i = 0; i < 3; i++) {
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dptap-' + stamp + i,
      customer_name: 'ZZ Dptap Cust ' + i + ' ' + tail, phone: '(555) 01' + (70 + i) + '-' + tail,
      address: (40 + i) + ' Invented Tap Ln, Cumming', service: 'STACKED', requested_date: DAY, payment_preference: 'CASH',
      expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date: DAY } });
  }
  const offered = await api('/api/operator/plan?date=' + DAY);
  const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'dptap-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('a two-load day is sent', sent.status === 200, sent.data);

  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1500);
  await chrome.eval(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, driverName: 'ZZ Dptap',
      truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2200);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); })()`);
  await wait(2500);

  console.log('\n== the morning: each departure fact asked once, GO records the departure ==');
  await chrome.eval(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(400);
  await tap('[data-act="goto-start"]', 'START TODAY'); await wait(1200);
  await layout('start list');
  if (await q('[data-act="truck-confirm"]')) await tap('[data-act="truck-confirm"]', 'truck');
  const asked = [];
  for (let i = 0; i < 40; i++) {
    const sel = '[data-act="toggle-start"][aria-pressed="false"]:not([disabled]), [data-act="rdy-toggle"][aria-pressed="false"]';
    if (!(await q(sel))) { await wait(600); if (!(await q(sel))) break; }
    asked.push(await chrome.eval(`document.querySelector(${J(sel)}).getAttribute('data-key')`));
    await tap(sel, 'start item');
  }
  eq('no fact is asked twice on the start screen', asked.length, new Set(asked).size);
  const opened = await chrome.eval(`!!document.querySelector('[data-act="goto-readiness"].btn--primary')`);
  eq('there is no second departure list to open', opened, false);
  await wait(1500);
  const morningTaps = taps;
  await tap('[data-act="start-route-now"]', 'LOAD THE TRUCK'); await wait(900);
  if ((await chrome.eval('location.hash')).indexOf('#/load/1') !== 0) {
    await chrome.eval(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(400);
    await tap('#main .btn--big', 'home to load');
  }
  await tap('[data-act="load-confirm"]', 'LOAD READY'); await wait(600);
  await layout('load 1 ready (GO in the bar)');
  await chrome.eval(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(400);
  await layout('home with GO');
  await tap('#main .btn--big', 'GO');
  await wait(3000);
  const dep = await api('/api/driver/readiness?date=' + DAY, { token });
  eq('GO recorded the departure', dep.data.departed, true);
  ok('the morning, start to GO, is at most 20 taps (was 37 measured on fbdbb52: start 18, departure list 16, load 3)', taps <= 20, { morning: morningTaps, total: taps });
  console.log('   morning taps: ' + taps + ' (start list ' + morningTaps + ')');

  console.log('\n== one normal delivery, through the real controls ==');
  const stops = JSON.parse(await chrome.eval(`JSON.stringify(HSFApp.getShift().stops.map(function(s){ return { id: s.id, load: s.loadIndex }; }))`));
  const id = stops.filter((s) => Number(s.load) === 1)[0].id;
  taps = 0; fields = 0;
  const stepOf = () => chrome.eval(`(function(){ var s=HSFApp.stopById(${J(id)}); return s && s.flow ? s.flow.step : null; })()`);
  const still = async (st) => (await stepOf()) === st;
  await chrome.eval(`(function(){ location.hash='#/stops'; HSFApp.render(); return 1; })()`); await wait(400);
  await tap(`[data-act="goto-stop"][data-id="${id}"]`, 'open stop');
  const due = await chrome.eval(`HSFApp.stopById(${J(id)}).amountDue`);
  const seen = {};
  for (let guard = 0; guard < 40 && (await chrome.eval(`HSFApp.stopById(${J(id)}).status`)) !== 'COMPLETE'; guard++) {
    const st = await stepOf();
    if (!seen[st] && (st === 'card' || st === 'photo')) { seen[st] = 1; const t0 = taps; await layout('stop step ' + st); taps = t0; }
    if (st === 'navigate') {
      await setBind('stop.' + id + '.flow.mapsArrival', '09:40');
      if (await q('[data-act="flow-absent-check"][data-key="etaTextSent"][aria-pressed="false"]')) await tap('[data-act="flow-absent-check"][data-key="etaTextSent"]', 'eta');
      await tap('[data-act="start-driving"]', 'start driving');
    } else if (st === 'parked') await tap('[data-act="flow-park"]', 'park');
    else if (st === 'card') {
      for (const k of ['cardReviewed', 'enoughWood']) if (await q('[data-act="flow-check"][data-key="' + k + '"][aria-pressed="false"]')) await tap('[data-act="flow-check"][data-key="' + k + '"]', k);
      if ((await still('card')) && await q('[data-act="flow-present"][data-v="yes"]')) await tap('[data-act="flow-present"][data-v="yes"]', 'here');
    } else if (st === 'presentQ') {
      await tap('[data-act="flow-present"][data-v="yes"]', 'here');
      if (await still(st)) await tap('[data-act="step-next"]', 'next');
    } else if (['agenda', 'placement', 'moisture', 'cleanup', 'final', 'count'].indexOf(st) > -1) {
      if (st === 'count' && !(await chrome.eval(`(function(){ var l = HSFApp.stopById(${J(id)}).flow.loads || {}; return Object.keys(l).some(function (k) { return (l[k] || []).length > 0; }); })()`))) {
        /* THE COUNT AT THE DOOR: still asked, still typed. */
        const target = await chrome.eval(`(function(){ var m=(document.querySelector('.counter-target')||{}).innerText||''; var x=/target (\\d+)/i.exec(m); return x?Number(x[1]):0; })()`);
        await chrome.eval(`(function(){ var b=document.querySelector('[data-act="load-add"]'); var i=document.getElementById(b.getAttribute('data-input')); i.value=${J(String(target || 1))}; b.click(); return 1; })()`);
        taps++; fields++; await wait(500);
        seen.countAsked = target > 0;
      }
      for (let k = 0; k < 7 && (await still(st)) && await q('[data-act="flow-work-check"][aria-pressed="false"]'); k++) await tap('[data-act="flow-work-check"][aria-pressed="false"]', st);
      if (await still(st)) await tap('[data-act="step-next"]', 'next');
    } else if (st === 'photomatch') {
      seen.photomatch = true;
      await tap('[data-act="visual-set"][data-v="MATCHES"]', 'matches');
      if ((await still(st)) && await q('[data-act="visual-confirm"]')) await tap('[data-act="visual-confirm"]', 'recheck');
      if (await still(st)) await tap('[data-act="step-next"]', 'next');
    } else if (st === 'photo') {
      if (await q('[data-act="flow-photo"][data-v="sent"]')) await tap('[data-act="flow-photo"][data-v="sent"]', 'photo');
      else {
        await tap('[data-act="flow-work-check"][data-key="photo"]', 'photo');
        if (await q('[data-act="flow-absent-check"][data-key="photoSent"][aria-pressed="false"]')) await tap('[data-act="flow-absent-check"][data-key="photoSent"]', 'sent');
      }
      if (await still(st)) await tap('[data-act="step-next"]', 'next');
    } else if (st === 'payment') {
      seen.payment = true;
      await tap('[data-act="pay-method"][data-v="CASH"]', 'cash');
      await setBind('stop.' + id + '.result.amountCollected', due);
      await tap('[data-act="step-next"]', 'next');
    } else if (st === 'review') {
      await tap('[data-act="review-outcome"][data-v="ASKED"]', 'asked');
      await tap('[data-act="review-agreed"][data-v="scanned"]', 'scanned');
      if (await still(st)) await tap('[data-act="step-next"]', 'next');
    } else if (st === 'pullaway') await tap('[data-act="flow-pulledaway"]', 'pulled away');
    else if (st === 'complete') { await tap('[data-act="finish-stop"]', 'finish'); await wait(600); }
    else throw new Error('unknown step ' + st);
  }
  const s = JSON.parse(await chrome.eval(`JSON.stringify((function(){ var s=HSFApp.stopById(${J(id)}); return { status: s.status,
    pay: s.result.payMethod, amt: s.result.amountCollected, counted: (function(){ var l = s.flow.loads || {}, t = 0; Object.keys(l).forEach(function (k) { (l[k] || []).forEach(function (n) { t += Number(n) || 0; }); }); return t; })(),
    checks: s.flow.checks, photoSent: s.flow.photoSent, eta: s.flow.etaTextSent, card: s.flow.cardReviewed, wood: s.flow.enoughWood,
    review: s.result.reviewDetail }; })())`));
  eq('the delivery is complete', s.status, 'COMPLETE');
  console.log('   taps per delivery: ' + taps + ', typed fields: ' + fields);
  /* 4.20.14 (owner 2026-10-15): the agenda is five key points, each ticked, where it was one tap shared with
     placement, so the door costs five more taps on purpose. 18 + 5. */
  ok('a normal delivery is at most 23 taps (was 30; 18 before the five agenda points)', taps <= 23, taps);
  ok('  and at most 3 typed fields (unchanged: arrival time, count, amount)', fields <= 3, fields);
  ok('the count at the door was still asked', !!seen.countAsked && s.counted > 0, s);
  ok('the photo match was still asked', !!seen.photomatch);
  ok('the payment method and the amount were still asked', !!seen.payment && s.pay === 'CASH' && String(s.amt) === String(due), s);
  ok('every fact the merged taps stand for is still recorded', s.eta && s.card && s.wood && s.photoSent &&
     ['placement', 'agenda', 'moisture', 'delivered', 'neat', 'cleanup', 'photo', 'shown'].every((k) => s.checks[k]), s);

  console.log('\n== the blocked FINISH card ==');
  await chrome.eval(`(function(){ var sh = HSFApp.getShift(); sh.stops.forEach(function (x) { if (x.status !== 'COMPLETE') { x.status = 'COMPLETE'; x.result.completedAt = Date.now(); } });
    HSFApp.saveShift(); location.hash = '#/endroute'; HSFApp.render(); return 1; })()`);
  await wait(1200);
  await tap('[data-act="confirm-return-barn"]', 'back at the barn'); await wait(800);
  await layout('FINISH card, blocked');
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
