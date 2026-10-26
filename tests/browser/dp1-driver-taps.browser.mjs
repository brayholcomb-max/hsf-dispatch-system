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
 * driver-redesign-1 (Driver 4.23.0, owner-approved design 2026-10-18): a delivery is now the design's pages (drive
 * there and park, the five agenda points then Done, the moisture test, placement, the count confirmed, payment,
 * the review). The ETA text, the photo match, cleanup, the completion photo, showing the result and pull away are
 * no longer pages, so they are not asked; the count at the door, the payment method and the amount still are,
 * and the facts the server reads (PARKED, DELIVERED with the count, PAYMENT, REVIEW_STATUS, COMPLETE) are recorded.
 * The morning asks the wheelbarrow and the strap, fresh, and nothing twice; GO records the departure.
 * driver-parity-1 (Driver 4.24.0, owner 2026-10-20): the arrival-time text, knocking at the door, the photo match, the
 * cleanup and after photo, showing the result, what happened after the review ask and pull away are on the path again,
 * so a normal delivery is at most 26 taps and 3 typed fields (the old app measured 30 and 3).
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
  /* Wait for the control to be there and enabled before tapping (release-f gate: under load the next page had not
     painted 400 ms after the previous tap). Waiting changes no verdict: the tap is still counted once, and a control
     that never appears still fails with MISSING after 15 s. */
  for (let t0 = Date.now(); Date.now() - t0 < 15000;) {
    const there = await chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); return !!(b && !b.disabled); })()`);
    if (there) break;
    await wait(150);
  }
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
    await tap('#actionbar .btn--primary', 'home to load');
  }
  /* wood-at-barn-1: the load screen asks which wood is on the truck first (one tap, the approved wood lit). */
  if (await q('[data-act="load-wood"]')) { await tap('[data-act="load-wood"].btn--primary', 'WHICH WOOD'); await wait(600); }
  await tap('[data-act="load-confirm"]', 'LOAD READY'); await wait(600);
  await layout('load 1 ready (GO in the bar)');
  await chrome.eval(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(400);
  await layout('home with GO');
  await tap('#actionbar .btn--primary', 'GO');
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
    if (!seen[st] && (st === 'navigate' || st === 'count' || st === 'payment')) { seen[st] = 1; const t0 = taps; await layout('stop page ' + st); taps = t0; }
    if (st === 'navigate') {
      /* driver-parity-1: Drive there starts with the arrival-time text (the map's time typed, Text, I sent it). */
      if (await q('[data-act="rd-eta-text"]') || await chrome.eval(`!!document.querySelector('[data-eta-page]')`)) {
        await chrome.eval(`(function(){ try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function () { return Promise.resolve(); } } }); } catch (e) {}
          var loc = window.location, hs = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
          try { Object.defineProperty(loc, 'href', { configurable: true, get: function () { return hs.get.call(loc); }, set: function (v) { if (String(v).indexOf('sms:') === 0) return; hs.set.call(loc, v); } }); } catch (e) {}
          return 1; })()`);
        await setBind('stop.' + id + '.flow.mapsArrival', '10:30');
        seen.eta = true;
        await tap('#actionbar [data-act="rd-eta-text"]', 'Text the customer');
        await tap('#actionbar [data-act="start-driving"]', 'I sent it. Start driving');
      } else await tap('[data-act="rd-parked"]', 'I\'m parked');
    } else if (st === 'wood') {
      /* wood-early-1 (owner 2026-10-26): "Which wood are you stacking?" right after parking, one tap on the lit wood. */
      seen.wood = !!(await q('[data-wood-help]'));
      await tap('[data-act="rd-wood-door"].btn--primary', 'the wood he is stacking');
    } else if (st === 'door') await tap('#actionbar [data-act="flow-present"][data-v="yes"]', 'they answered');
    /* Owner round 2: the agenda is shown on the door page; here one question, "Did you say it?". */
    else if (st === 'agenda') await tap('#actionbar [data-act="agenda-said"][data-v="yes"]', 'I said it'); else if (st === 'moisture') await tap('#actionbar .btn--primary[data-act="rd-moisture"]', 'they tested a piece');
    else if (st === 'placement') await tap('#actionbar [data-act="rd-placement"]', 'right spot');
    else if (st === 'count') {
      /* THE COUNT AT THE DOOR: still asked. The counter starts at 0 (owner 2026-10-20); he types what he stacked. */
      seen.countAsked = Number(await chrome.eval(`Number((document.querySelector('.rd-counter input') || {}).value || 0)`)) === 0;
      const tgt = Number(await chrome.eval(`((document.querySelector('[data-of="0"]') || {}).textContent || '0 of 0').split(' of ')[1]`));
      await setBind('stop.' + id + '.flow.countDraft.0', tgt);
      await tap('#actionbar [data-act="rd-count-done"]', 'N stacked');
    } else if (st === 'photomatch') { seen.match = true; await tap('#actionbar [data-act="visual-set"][data-v="MATCHES"]', 'it matches the photo'); }
    else if (st === 'photo') {
      seen.photo = true;
      await tap('[data-key="cleanup"]', 'cleaned up');
      await chrome.eval(`(function(){ var inp = document.querySelector('.rd-cam-input'); var c = document.createElement('canvas'); c.width = 4; c.height = 4;
        return new Promise(function (res) { c.toBlob(function (b) { var dt = new DataTransfer(); dt.items.add(new File([b], 'a.jpg', { type: 'image/jpeg' }));
          inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); res(1); }, 'image/jpeg'); }); })()`);
      taps++; await wait(600);
      await tap('#actionbar [data-act="step-next"]', 'Next');
    } else if (st === 'final') await tap('#actionbar [data-act="rd-shown"]', 'they are happy with it');
    else if (st === 'referral') await tap('#actionbar [data-act="rd-referral"][data-v="no"]', 'no referral');
    else if (st === 'complete') {
      if (await q('#actionbar [data-act="flow-pulledaway"]')) await tap('#actionbar [data-act="flow-pulledaway"]', 'pulled away');
      await tap('#actionbar [data-act="finish-stop"]', 'Finish the stop');
    } else if (st === 'payment') {
      seen.payment = true;
      await tap('[data-act="pay-method"][data-v="CASH"]', 'cash');
      await chrome.eval(`(function(){ var d = document.querySelector('#main details.help'); if (d) d.open = true; return 1; })()`);
      await setBind('stop.' + id + '.result.amountCollected', due);
      await tap('#actionbar .btn--primary', 'paid in cash');
    } else if (st === 'review') {
      /* driver-walkthrough-fixes-1: the referral question (only the answer) ends the review step. */
      if (await q('#actionbar [data-act="rd-referral"][data-v="no"]')) { await tap('#actionbar [data-act="rd-referral"][data-v="no"]', 'no referral'); continue; }
      await tap('#actionbar .btn--primary[data-act="rd-review"]', 'I asked');
      await tap('.rd-choice[data-act="review-agreed"][data-v="scanned"]', 'they scanned the code');
      await wait(600);
    } else throw new Error('unknown step ' + st);
  }
  const s = JSON.parse(await chrome.eval(`JSON.stringify((function(){ var s=HSFApp.stopById(${J(id)}); return { status: s.status,
    pay: s.result.payMethod, amt: s.result.amountCollected, counted: (function(){ var l = s.flow.loads || {}, t = 0; Object.keys(l).forEach(function (k) { (l[k] || []).forEach(function (n) { t += Number(n) || 0; }); }); return t; })(),
    checks: s.flow.checks, parked: s.flow.parked, card: s.flow.cardReviewed, wood: s.flow.enoughWood, review: s.result.reviewOutcome,
    delivered: !!s.flow.deliveredRecordedAt, paid: !!s.flow.paymentRecordedAt }; })())`));
  eq('the delivery is complete', s.status, 'COMPLETE');
  /* driver-flow-next-1 (owner 2026-10-25): with a next customer on this load, finishing opens that customer's page at once
     ("<name> is done" on top); the Done page is for a reload or the end of the day. */
  ok('  and what is next is on screen: the next customer\'s page, or the Done page',
     await chrome.eval(`(location.hash.indexOf('#/done/') === 0) || (location.hash.indexOf('#/stop/') === 0 && !!document.querySelector('[data-just-done="${id}"]') && !!document.querySelector('[data-eta-page]'))`), await chrome.eval('location.hash'));
  console.log('   taps per delivery: ' + taps + ', typed fields: ' + fields);
  /* driver-parity-1 (owner 2026-10-20: the old app's concepts back on the path): open the stop; Text and I sent it;
     I'm parked; they answered; five agenda points and Done; moisture; placement; the count; the photo match; cleanup,
     the camera and Next; they are happy; cash and Paid in cash; I asked and what happened; pulled away; Finish: 25.
     wood-early-1 adds one: the wood he is stacking, right after parking (26). The old app measured 30 taps and 3
     typed fields (fbdbb52). */
  ok('a normal delivery is at most 26 taps (30 measured on the old app, fbdbb52)', taps <= 26, taps);
  ok('  and at most 3 typed fields (the map\'s arrival time, the count, the amount)', fields <= 3, fields);
  ok('the arrival-time text, the photo match and the after photo were on the way', !!seen.eta && !!seen.match && !!seen.photo, seen);
  ok('the count at the door was still asked (from 0)', !!seen.countAsked && s.counted > 0, s);
  ok('wood-early-1: the wood was asked before the stacking, with "Not sure which wood? Call ..."', !!seen.wood, seen);
  ok('the payment method and the amount were still asked', !!seen.payment && s.pay === 'CASH' && String(s.amt) === String(due), s);
  ok('every fact the server reads is still recorded (parked, delivered with the count, payment, the review)', s.parked && s.card && s.wood &&
     s.delivered && s.paid && s.review === 'ASKED' && ['placement', 'agenda', 'moisture', 'delivered', 'neat', 'cleanup', 'photo', 'shown'].every((k) => s.checks[k]), s);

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
