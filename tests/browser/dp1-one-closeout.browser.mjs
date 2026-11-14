/* DP1 (2026-09-30) — ONE CLOSEOUT STATE, AND A BLOCKED FINISH DAY THAT SAYS WHAT TO DO.
 *
 * WHAT WAS WRONG, measured on production (fbdbb52): the end of the day had two lists for the same
 * things (the server's return list, and a nine-item closeout list kept only on the phone). FINISH
 * DAY was disabled by the phone-only one, which sat about three screens below the button, with the
 * reason "Finish the closeout checklist"; tapping FINISH DAY did nothing visible. A driver who had
 * answered the whole return list still could not finish.
 *
 * THIS SUITE HOLDS:
 *   9.  one closeout state: what FINISH DAY says is still out is exactly what the server's return
 *       list says is still out, and there is no second list on the screen;
 *   10. a blocked FINISH DAY names the exact missing item, with a one-tap answer on that card;
 *   11. answering that item enables FINISH DAY, with nothing else to tick, and the close carries the
 *       answers (cash handed over, and a property problem as an EXCEPTION with the driver's words);
 *   and a PROBLEM on the return list reaches the server as a return item (it was sent as a
 *   departure item, which the server refuses).
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/dp1-one-closeout.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const tap = (sel) => chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); if(!b) return 'MISSING'; if(b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const text = () => chrome.eval(`document.getElementById('main').innerText`);

try {
  await chrome.setViewport(390, 844);
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 8123, count: 1 });
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Dpclose ' + tail, phone: '(555) 017-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const token = dv.data.device_token, driverId = dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 6, evidence_note: 'DP1 closeout fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dpclose-' + stamp,
    customer_name: 'ZZ Dpclose Customer ' + tail, phone: '(555) 018-' + tail, address: '31 Invented Close Rd, Cumming',
    service: 'STACKED', requested_date: DAY, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date: DAY } });
  const offered = await api('/api/operator/plan?date=' + DAY);
  const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'dpclose-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('the day is sent', sent.status === 200, sent.data);

  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1500);
  await chrome.eval(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, driverName: 'ZZ Dpclose',
      truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2200);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); })()`);
  await wait(2500);
  /* FIXTURE: the delivery itself is other suites' subject. The stop is settled on this phone. */
  const stops = await chrome.eval(`(function(){ var sh = HSFApp.getShift(); sh.startRouteSent = true; sh.startedAt = sh.startedAt || Date.now();
    sh.stops.forEach(function (s) { s.status = 'COMPLETE'; s.result.payMethod = 'CASH'; s.result.amountCollected = s.amountDue; s.result.completedAt = Date.now(); });
    HSFApp.saveShift(); return sh.stops.length; })()`);
  eq('the phone holds the one stop, settled', stops, 1);
  /* AND SETTLED ON HSF (driver-close-1). A stop finished only on this phone is exactly the day HSF refuses to close, and
     the phone now says so ("Your day is NOT closed") instead of "Day closed"; this suite is about the return list, so the
     delivery reaches HSF the way the phone sends it. */
  const sid = await chrome.eval(`HSFApp.getShift().stops[0].sharedStopId`);
  for (const type of ['PARKED', 'DELIVERED', 'PAYMENT', 'COMPLETE']) {
    await api('/api/driver/events', { token, body: { route_stop_id: sid, event_type: type, event_id: 'dpclose-' + stamp + '-' + type,
      payload: type === 'PAYMENT' ? { method: 'CASH' } : {}, client_created_at: new Date().toISOString() } });
  }
  await chrome.eval(`(function(){ location.hash = '#/endroute'; HSFApp.render(); return 1; })()`); await wait(1500);
  eq('the driver says he is back at the barn', await tap('[data-act="confirm-return-barn"]'), 'OK');
  await wait(800);

  /* Everything handed over earlier except the cash: answered on the return list (the server copy). */
  for (const key of ['HSF_SHIRT', 'MOISTURE_METER', 'ELECTRONIC', 'PHOTOS', 'PROBLEMS']) {
    await api('/api/driver/readiness', { token, body: { date: DAY, item_key: key, state: 'CONFIRMED', phase: 'RETURN', write_key: 'dpclose-' + key + stamp } });
  }
  /* The extra wood is a problem, reported on the return list through the real PROBLEM button. */
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.loadReadiness(${J(DAY)})).then(function(){ return 1; }); })()`);
  await wait(1200);
  /* driver-walkthrough-fixes-1: the whole return list is the gear page's "Something else did not come back" (driver-readiness
     holds that link); with the cash still out the day is on the cash page, so the list is opened by its address here. */
  await chrome.eval(`(function(){ if (HSF.shared.loadReadiness) HSF.shared.loadReadiness(${J(DAY)}); location.hash = '#/readiness/return'; HSFApp.render(); return 1; })()`);
  ok('the whole return list opens', /#\/readiness\/return/.test(await chrome.eval('location.hash')));
  await wait(1500);
  eq('PROBLEM on the extra wood', await tap('[data-act="rdy-problem"][data-item="EXTRA_WOOD"]'), 'OK');
  await wait(400);
  await chrome.eval(`(function(){ document.getElementById('rdyProblemNote').value = 'Half a Junior left in the truck, dropping it Monday'; document.querySelector('[data-modal="confirm"]').click(); return 1; })()`);
  await wait(2500);
  const server1 = await api('/api/driver/readiness?date=' + DAY, { token });
  const wood = (server1.data.return_items || []).find((i) => i.key === 'EXTRA_WOOD');
  eq('the problem reached the server as a RETURN item', wood && wood.state, 'PROBLEM');
  ok('  with the driver\'s words', /Monday/.test((wood && wood.note) || ''), wood);
  const outServer = (server1.data.return_items || []).filter((i) => !i.optional && i.state !== 'CONFIRMED' && i.state !== 'PROBLEM').map((i) => i.label);
  eq('the server return list has exactly one thing still out', outServer, ['Cash and checks handed over']);

  await chrome.eval(`(function(){ location.hash = '#/endroute'; HSFApp.render(); return 1; })()`); await wait(1200);
  /* driver-walkthrough-fixes-1 (owner 2026-10-22): Finish the day is one task per page (where, cash, gear, time). With
     the cash still out, the day is on page 2, the cash: FINISH DAY is not offered yet, and what is out is named. */
  const blocked = JSON.parse(await chrome.eval(`(function(){
    var list = document.getElementById('finishBlockers');
    return JSON.stringify({ finish: !!document.querySelector('[data-act="finish-day"]'), step: (document.querySelector('[data-finish-step]') || {}).textContent || '',
      blockers: list ? list.textContent : '',
      parts: Array.prototype.map.call(document.querySelectorAll('#main [data-handover]'), function (x) { return x.getAttribute('data-handover'); }),
      oneTap: !!document.querySelector('#actionbar [data-act="finish-cash"]'),
      localList: document.querySelectorAll('[data-act="toggle-end"]').length,
      text: document.getElementById('main').innerText }); })()`));
  console.log('\n== 10. a blocked FINISH DAY names the exact missing item ==');
  ok('FINISH DAY waits: the day is on page 2, the cash', !blocked.finish && blocked.step === 'Step 2 of 4', blocked);
  ok('  and says exactly what is missing: the cash', /Still to hand over: Cash and checks handed over\./.test(blocked.blockers), blocked.blockers);
  ok('  and nothing already answered', !/HSF shirt|Moisture meter|Extra firewood|Venmo and Zelle payments/.test(blocked.blockers), blocked.blockers);
  eq('  the page shows the cash to hand in', blocked.parts, ['cash']);
  ok('  with the one-tap answer right there', blocked.oneTap);
  console.log('\n== 9. one closeout state ==');
  eq('no second, phone-only closeout list on the screen', blocked.localList, 0);
  ok('  and no "Closeout checklist" heading', !/Closeout checklist/.test(blocked.text));
  ok('what FINISH DAY says is out is what the server says is out',
     blocked.blockers.indexOf('Still to hand over: ' + outServer.join(', ') + '.') !== -1, { blockers: blocked.blockers, outServer });
  await chrome.screenshot('dp1-finish-blocked-390');

  console.log('\n== 11. answering it enables FINISH DAY, and nothing else is asked ==');
  eq('one tap: the cash is handed over (to Mr. Ashcroft, in person)', await tap('#actionbar [data-act="finish-cash"][data-v="handed"]'), 'OK');
  await wait(1500);
  /* The gear page shows what the return list already says (shirt and meter back, the wood reported), then Next. */
  const gearSeen = JSON.parse(await chrome.eval(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-gear-row]'), function (r) {
    var on = r.querySelector('[aria-pressed="true"]'); return r.getAttribute('data-gear-row') + ':' + (on ? on.getAttribute('data-v') : ''); }))`));
  eq('the gear page already holds the answers from the return list', gearSeen, ['HSF_SHIRT:RETURNED', 'MOISTURE_METER:RETURNED', 'EXTRA_WOOD:MISSING']);
  eq('  Next', await tap('#actionbar [data-act="finish-gear-next"]'), 'OK');
  await wait(1000);
  const ready = JSON.parse(await chrome.eval(`(function(){ var b = document.querySelector('[data-act="finish-day"]');
    return JSON.stringify({ disabled: !!(b && b.disabled), blockers: (document.getElementById('finishBlockers')||{}).innerText || '' }); })()`));
  eq('FINISH DAY is enabled', ready.disabled, false);
  eq('  with no blocker left', ready.blockers, '');
  eq('FINISH DAY', await tap('[data-act="finish-day"]'), 'OK');
  await wait(2500);
  const rec = JSON.parse(await chrome.eval(`localStorage.getItem('hsfDayClose_v1') || 'null'`));
  ok('the day is closed', !!(rec && rec.closed_at), rec);
  eq('  carrying the cash as handed over', rec && rec.money_handoff, 'DONE');
  eq('  and the property as an exception, not a tick', rec && rec.property_handoff, 'EXCEPTION');
  ok('  in the driver\'s own words', /Monday/.test((rec && rec.property_note) || ''), rec);
  const server2 = await api('/api/driver/readiness?date=' + DAY, { token });
  eq('the server has the cash handed over', ((server2.data.return_items || []).find((i) => i.key === 'CASH_CHECKS') || {}).state, 'CONFIRMED');
  ok('the screen says the day is closed', /Day closed/.test(await text()));
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
