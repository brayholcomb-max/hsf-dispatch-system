/* DRIVER FIXES 2 (Driver 4.24.1 / v85, owner and Lyle 2026-10-20).
 *
 *   BOLLINGHAM   a Junior with an ACCEPTED $20 long-distance fee, on a HAND-APPROVED (source MANUAL) route. Every amount
 *           the driver sees is the same total, wood plus the fee, and says the fee: Drive there's order check, the
 *           payment page, the order shown to the customer, the last page. The amount received is asked in sight
 *           again, and "I have the $X" records it (Bollingham's CASH reached the books with no amount).
 *   PARK    Drive there says the old PARK FIRST words ("Drive until you are about 2–3 houses away. Pull over and
 *           park safely, out of the road.") and checks the order there: package and count, stacked, what they owe.
 *   REFER   a customer who reviewed is asked, in the owner's words, "Would you be willing to refer us to your
 *           friends? If so, we can send you our contact information." Yes: HSF's contact information to share
 *           (nothing about the driver, never a discount); it is sent and recorded (NOTE REFERRAL_ASK). Not offered
 *           to a customer who did not say yes to the review. Nobody home with a review on file: the note by text.
 *   DONE    pull away in the old words, then the thank-you, then the route: after the last stop the map to the barn.
 *   START   Start today has the old weather check again (it never blocks).
 *
 *   node tests/browser/driver-fixes-2.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { TICK_GEAR_JS } from './_gear.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const dbFile = (globSync(join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite')) || []).find((f) => !/metadata/.test(f));
const sql = (q) => dbFile ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', dbFile, q], { encoding: 'utf8' }).trim() : '';
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch('tests/browser/artifacts');

/* barn-checkin-1 (Driver 4.46.0) asks "I'm at the barn" first on the route's own morning. This suite is about what comes
   after it, so the phone holds his check-in for that day, as it does once he has tapped it (barn-checkin.browser covers
   the tap itself). move-stop-1 gate: these suites still expected Start today first. */
const checkedIn = (day) => chrome.eval(`(function(){ var st = null; try { st = HSF.shared.status(); } catch (e) { st = null; }
  var id = (st && st.driver && st.driver.id) || (JSON.parse(localStorage.getItem('hsfDriverIdentity_v1') || 'null') || {}).id || null;
  var d = ${JSON.stringify(day || '')} || (window.HSFApp && HSFApp.routeShape && (HSFApp.routeShape().routeDate || HSFApp.routeShape().route_date)) || '';
  if (!d) return 'NO_DAY';
  var s = JSON.parse(localStorage.getItem('hsfBarnCheckin_v1') || 'null') || { days: {}, outbox: [] }; s.days = s.days || {};
  s.days[d] = { driver: id, route_id: null, at: new Date().toISOString(), verdict: 'ON_SITE', synced: true };
  localStorage.setItem('hsfBarnCheckin_v1', JSON.stringify(s)); if (window.HSFApp) HSFApp.render(); return 1; })()`);
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
const screen = async () => JSON.parse(await js(`JSON.stringify((function(){
  var bar = document.getElementById('actionbar');
  var mains = Array.prototype.filter.call(document.querySelectorAll('#main .btn--primary, #actionbar .btn--primary'), function (b) { return b.offsetParent !== null; });
  return { hash: location.hash, h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
    main: mains.map(function (b) { return { label: b.innerText.replace(/\\s+/g, ' ').trim(), off: !!b.disabled, act: b.getAttribute('data-act') }; }),
    text: ((document.getElementById('main') || {}).innerText || '') + '\\n' + ((bar && !bar.hidden && bar.innerText) || '') }; })())`));
const mainLabel = (s) => (s.main[s.main.length - 1] || {}).label || '';
const stopNow = (sid) => js(`JSON.stringify(HSFApp.stopById(${J(sid)}))`).then((x) => JSON.parse(x));
const setStep = (sid, step, extra) => js(`(function(){ var s = HSFApp.stopById(${J(sid)}); ${extra || ''} s.flow.step = ${J(step)}; HSFApp.saveShift(); location.hash = '#/stop/${sid}'; HSFApp.render(); return 1; })()`);
const SPY = `(function(){
  window.__sms = []; window.__clip = [];
  try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__clip.push(t); return Promise.resolve(); } } }); } catch (e) {}
  var loc = window.location, hs = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
  try { Object.defineProperty(loc, 'href', { configurable: true, get: function () { return hs.get.call(loc); },
    set: function (v) { var s = String(v); if (s.indexOf('sms:') === 0) { window.__sms.push(s); return; } hs.set.call(loc, s); } }); } catch (e) {}
  return 1; })()`;

try {
  await chrome.setViewport(390, 844);
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 12101, count: 1 });
  const NAME = 'Richard Zzboone' + tail;
  const DRIVER = 'Gunnar Zzmiley ' + tail;
  const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 021-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Fixes-2 fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES', requested_start: '06:45' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'fx2-' + stamp, customer_name: NAME,
    phone: '(555) 0211-' + tail, address: '3626 Invented Lamplighter Cove Rd, Gainesville, GA 30504', service: 'STACKED', requested_date: DAY,
    payment_preference: 'CASH', expected_home: 'YES', placement_access: 'Lower veranda, near the fire pit.',
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const orderId = o.data && o.data.order_id;
  ok('the fixture order exists', !!orderId, o.data);
  /* The fee the customer accepted, as the Operator records it (delivery-fee OUTCOME ACCEPTED writes these two fields). */
  sql(`UPDATE orders SET distance_state = 'FEE_ACCEPTED', distance_fee_cents = 2000 WHERE id = ${lit(orderId)}`);
  const wood = Number(sql(`SELECT COALESCE(amount_override_cents, amount_due_cents) FROM orders WHERE id = ${lit(orderId)}`));
  const total = wood + 2000;
  const $ = (c) => '$' + (c / 100).toFixed(2);
  /* HAND-APPROVED: the order placed on the driver by hand, and the arranged day sent as MANUAL (the Bollingham route had no
     planned times). */
  const asg = await api('/api/operator/assign', { body: { order_id: orderId, driver_id: driverId, date: DAY } });
  ok('the order is placed on the driver by hand', asg.status === 200, asg.data);
  const plan = await api('/api/operator/plan?date=' + DAY + '&source=MANUAL');
  ok('the arranged day is offered', !!(plan.data && plan.data.plan), plan.data && (plan.data.reason || plan.data.error));
  const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', source: 'MANUAL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash, plan_fingerprint: plan.data.plan_fingerprint,
    idempotency_key: 'fx2-' + stamp, assignments: plan.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  ok('the day is hand-approved (source MANUAL)', sent.status === 200, sent.data);
  const snap = JSON.parse(sql(`SELECT s.operational_snapshot_json FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ${lit(orderId)} AND r.route_date = ${lit(DAY)}`) || '{}');
  eq('the approved stop carries wood + the accepted fee (' + $(total) + ')', [snap.amount_due_cents, snap.surcharge_cents], [total, 2000]);

  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(driverId)}, name: ${J(DRIVER)} })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2500);
  await setToday(DAY); await checkedIn(DAY);
  await syncNow();
  await js(SPY);

  console.log('\n== START: the weather check is back ==');
  await render('#/start'); await wait(1200);
  let s = await screen();
  ok('  Check the weather (it never stops the route)', /Check the weather/.test(s.text) && await js(`!!document.querySelector('a[data-weather][href^="https://weather.com"]')`), s.text.slice(0, 600));
  const startTicks = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main [data-gear="barn"] .rd-tick'), function (b) { return b.getAttribute('data-key'); }))`));
  for (const k of startTicks) { await click('#main [data-gear="barn"] .rd-tick[data-key="' + k + '"]'); await wait(900);
    /* wood-at-barn-1: the one-load day's "loaded" tick asks which wood is on the truck first; the approved wood answers. */
    if (await js(`!!document.querySelector('[data-act="load-wood"]')`)) { await click('[data-act="load-wood"].btn--primary'); await wait(900); } }
  await click('#actionbar [data-act="start-route-now"]'); await wait(2500);
  await render('#/home'); await wait(600);
  const sid = await js(`HSFApp.getShift().stops[0].id`);
  const sharedStop = await js(`HSFApp.getShift().stops[0].sharedStopId || ''`);
  eq('  the phone holds the same total', await js(`HSFApp.stopById(${J(sid)}).amountDue`), (total / 100).toFixed(2));

  console.log('\n== PARK + BOLLINGHAM: Drive there checks the order, with the fee ==');
  await click('#actionbar [data-act="rd-go"]'); await wait(700);
  await js(`(function(){ var i = document.querySelector('input[data-bind="stop.${sid}.flow.mapsArrival"]'); i.value = '16:40'; i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`); await wait(500);
  await click('#actionbar [data-act="rd-eta-text"]'); await wait(700);
  await click('#actionbar [data-act="start-driving"]'); await wait(900);
  s = await screen();
  eq('  Drive to <name>', s.h1, 'Drive to ' + NAME);
  /* Owner round 2: the "2-3 houses away" line is gone from the hand-off to the map app; the order check stays. */
  ok('  no "2-3 houses" line with the map; check the order before you pull up', !/2–3 houses/.test(s.text) && /Check the order before you pull up\./.test(s.text), s.text.slice(0, 500));
  ok('  one map button (his map app) and the other two one tap away, Apple Maps among them',
    await js(`!!document.querySelector('.rd-nav [data-nav-app]') && /Apple Maps/.test(document.querySelector('.rd-nav').innerText) && /Google Maps/.test(document.querySelector('.rd-nav').innerText) && /Waze/.test(document.querySelector('.rd-nav').innerText)`));
  const check = await js(`(document.querySelector('[data-order-check]') || {}).innerText || ''`);
  ok('  the order check: the package and count, stacked, where', /Deliver:\s*1×? ?Junior, about \d+ pieces/.test(check) && /How:\s*Stacked/.test(check) && /Where:\s*Lower veranda/.test(check), check);
  eq('  and what they owe, the fee said', await js(`(document.querySelector('[data-owes-line]') || {}).textContent`),
    $(total) + ' (' + $(wood) + ' wood + $20.00 delivery fee)');
  await chrome.screenshot('fixes2-1-drive-there-order-check');

  console.log('\n== BOLLINGHAM: the payment page ==');
  await setStep(sid, 'payment', 's.flow.parked = true; s.flow.present = true;'); await wait(400);
  s = await screen();
  eq('  he owes the total', await js(`(document.querySelector('.rd-money') || {}).textContent`), $(total));
  ok('  the fee line says what it is', new RegExp('\\' + $(wood) + ' for the wood \\+ \\$20\\.00 delivery fee').test(s.text), s.text.slice(0, 400));
  await click('.rd-choice[data-v="CASH"]'); await wait(400);
  s = await screen();
  ok('  Cash: the amount received is asked in sight, not folded', await js(`(function(){ var i = document.querySelector('input[data-bind$=".result.amountCollected"]'); return !!i && i.offsetParent !== null && !i.closest('details'); })()`));
  ok('  "I have the ' + $(total) + '" is one tap', new RegExp('I have the \\' + $(total)).test(s.text), s.text.slice(0, 600));
  /* Owner 2026-10-22 (Mr. Bollingham): the one tap is the frozen customer total, and the line under it says what is in it. */
  const split = await js(`(document.querySelector('[data-pay-exact] [data-pay-breakdown]') || {}).textContent || ''`);
  ok('  under "I have the ' + $(total) + '": "' + split + '" (the product + the accepted long-distance fee)',
    new RegExp('^\\' + $(wood) + ' .*Junior.* \\+ \\$20\\.00 long-distance fee$').test(split), split);
  await chrome.screenshot('fixes2-2-payment');
  await click('[data-act="rd-pay-exact"]'); await wait(400);
  eq('  and fills in exactly what is owed', await js(`HSFApp.stopById(${J(sid)}).result.amountCollected`), (total / 100).toFixed(2));
  await click('#actionbar [data-act="step-next"]'); await wait(1500);
  if (sharedStop) {
    await wait(1500);
    const pay = sql(`SELECT json_extract(event_payload_json, '$.verified_amount_cents') || '|' || json_extract(event_payload_json, '$.due_cents') FROM completion_events WHERE route_stop_id = ${lit(sharedStop)} AND event_type = 'PAYMENT' LIMIT 1`);
    eq('  the server has CASH with the amount seen, and the same amount due', pay, total + '|' + total);
  }

  console.log('\n== BOLLINGHAM: the order shown to the customer ==');
  await click('#main [data-show-customer]'); await wait(400);
  await click('[data-show-material="order"]'); await wait(400);
  const shown = await js(`(document.querySelector('#zoomView [data-zoom-order-view]') || {}).innerText || ''`);
  ok('  Amount due is the same total, and the fee is listed', new RegExp('Delivery fee\\s*\\$20\\.00', 'i').test(shown) && new RegExp('Amount due\\s*\\' + $(total), 'i').test(shown), shown);
  await click('#zoomView'); await wait(300);

  console.log('\n== REFER: asked only after a yes to the review; the answer at the door, the note after pulling away ==');
  /* driver-walkthrough-fixes-1 (owner walkthrough 2026-10-22): the referral note opened Messages at the door, one screen
     before "pull away before you touch the phone". The question is now the end of the review step (Yes / No, and who),
     and the note is offered on the last page, after pulling away, with the thank-you text. */
  await setStep(sid, 'review'); await wait(300);
  await click('#actionbar .btn--primary[data-act="rd-review"]'); await wait(400);
  const seqs = JSON.parse(await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); var p = s.flow.present, rs = s.reviewStatus;
    s.flow.present = false; s.reviewStatus = 'ALREADY'; var a = HSFApp.stepSequenceForTest(s); s.flow.present = p; s.reviewStatus = rs;
    var b = HSFApp.stepSequenceForTest(s); return JSON.stringify([a, b]); })()`));
  ok('  never a referral PAGE (the step count is known before the stop starts)', seqs.every((q) => q.indexOf('referral') === -1), seqs);
  /* Owner round 2 (his latest word): the referral question only for a customer who REVIEWED, at the door, after the
     review; only the answer is recorded there. The text goes with the thank-you, after pulling away. */
  await click('.rd-choice[data-act="review-agreed"][data-v="link"]'); await wait(600);
  ok('  they want the review link (not reviewed yet): no referral question', (await screen()).h1 !== 'Ask Richard to refer friends' && (await stopNow(sid)).flow.step === 'complete');
  await setStep(sid, 'review', 's.result.reviewOutcome = "ASKED"; s.result.reviewDetail = "";'); await wait(300);
  await click('.rd-choice[data-act="review-agreed"][data-v="scanned"]'); await wait(600);
  let st = await stopNow(sid);
  eq('  they scanned the review code: the referral question, inside the review step', st.flow.step, 'review');
  s = await screen();
  eq('  Ask <name> to refer friends', s.h1, 'Ask Richard to refer friends');
  ok('  in the owner\'s words', /“Would you be willing to refer us to your friends\? If so, we can send you our contact information\.”/.test(s.text), s.text.slice(0, 400));
  ok('  Yes / No, and who they named (optional)', mainLabel(s) === 'Yes' && /\bNo\b/.test(s.text) && await js(`!!document.querySelector('input[data-bind$=".flow.referralWho"]')`));
  ok('  no note and no Text button at the door', !(await js(`!!document.querySelector('textarea[data-bind$=".flow.referralText"], [data-act="rd-referral-text"]')`)));
  await chrome.screenshot('fixes2-3-referral-ask');
  const smsAtDoor = await js(`(window.__sms || []).length`);
  await click('#actionbar [data-act="rd-referral"][data-v="yes"]'); await wait(800);
  st = await stopNow(sid);
  ok('  Yes: recorded, nothing opened, on to pulling away', st.flow.referralAnswer === 'YES' && st.flow.step === 'complete' && (await js(`(window.__sms || []).length`)) === smsAtDoor, st.flow);

  console.log('\n== DONE: pull away, thank them (and the referral note), then the route ==');
  s = await screen();
  ok('  Pull away first, in the old words', /Pull a few houses away and park safely, out of the customer’s direct view, before you touch the phone\./.test(s.text) &&
    mainLabel(s) === 'I have pulled away and parked safely', s.text.slice(0, 300));
  await click('#actionbar [data-act="flow-pulledaway"]'); await wait(400);
  s = await screen();
  ok('  then the thank-you, with the payment recorded', s.h1 === 'Text Richard thank you' && new RegExp('Payment recorded: CASH \\' + $(total)).test(s.text), s.text.slice(0, 400));
  const note = await js(`(document.querySelector('[data-referral-text] textarea[data-bind="stop.${sid}.flow.referralText"]') || {}).value || ''`);
  ok('  and the referral note on the same page: our contact information to share, what HSF is, the website and the phone, nothing about the driver',
    /Here’s our contact information\. Would you be willing to share this with a couple friends\?/.test(note) &&
    /high school students delivering seasoned firewood, stacked/.test(note) && /highschoolfirewood\.com/.test(note) && /\(404\) 698-1463/.test(note) &&
    !/Gunnar|Zzmiley|referred|mention/i.test(note) && !/discount|% off|percent/i.test(note) && note.indexOf('—') === -1 && !/barn/i.test(note), note);
  await chrome.screenshot('fixes2-4-referral-note');
  await click('[data-referral-text] [data-act="rd-referral-text"]'); await wait(800);
  const refSms = await js(`JSON.stringify([(window.__sms || []).slice(-1)[0] || '', HSFApp.lastSmsUrl ? HSFApp.lastSmsUrl() : ''])`);
  ok('  Text opens Messages with the note filled in', JSON.parse(refSms).some((u) => /^sms:\d+[?&]body=Hi%20/.test(u || '')), refSms.slice(0, 300));
  await click('[data-key="referralSent"]'); await wait(800);
  st = await stopNow(sid);
  ok('  "I sent our information": recorded, still on the last page', st.flow.referralAnswer === 'SENT' && st.flow.step === 'complete', st.flow);
  if (sharedStop) {
    await wait(2500);
    const n = sql(`SELECT group_concat(x, ',') FROM (SELECT json_extract(event_payload_json, '$.kind') || '|' || json_extract(event_payload_json, '$.answer') || '|' || json_extract(event_payload_json, '$.sent') AS x FROM completion_events WHERE route_stop_id = ${lit(sharedStop)} AND event_type = 'NOTE' ORDER BY server_received_at, rowid)`);
    eq('  the server holds the answer at the door, then the note sent', n, 'REFERRAL_ASK|YES|0,REFERRAL_ASK|YES|1');
  }
  /* No review, no referral text (owner round 2). */
  const reviewed = JSON.parse(await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); var keep = JSON.stringify({ d: s.result.reviewDetail, ra: s.flow.referralAnswer });
    s.result.reviewDetail = 'NEEDS_LINK'; s.flow.referralAnswer = 'YES'; HSFApp.render();
    var out = { note: !!document.querySelector('[data-referral-text]') };
    var k = JSON.parse(keep); s.result.reviewDetail = k.d; s.flow.referralAnswer = k.ra; HSFApp.saveShift(); HSFApp.render(); return JSON.stringify(out); })()`));
  ok('  a customer who has not reviewed gets no referral text', !reviewed.note, reviewed);
  await click('#actionbar [data-act="finish-stop"]'); await wait(1500);
  s = await screen();
  ok('  the last stop done: head back to the barn, with the map', /Head back to the barn/.test(s.text) &&
    await js(`!!document.querySelector('#main a[href*="Timber%20Ridge"], #main a[href*="Timber+Ridge"]')`), s.text.slice(0, 400));
  eq('  and Finish the day', mainLabel(s), 'Finish the day');
  await chrome.screenshot('fixes2-5-done-barn');
  /* Finish the day's cash page (owner 2026-10-22): the exact cash, the fee included, and what is in it. */
  await click('#actionbar [data-act="goto-endroute"]'); await wait(1200);
  await click('#actionbar [data-act="confirm-return-barn"]'); await wait(1800);
  const cashPage = JSON.parse(await js(`JSON.stringify({ h1: (document.querySelector('#main h1') || {}).textContent,
    total: (document.querySelector('[data-cash-total]') || { getAttribute: function () { return ''; } }).getAttribute('data-cash-total'),
    split: (document.querySelector('[data-handover-split]') || {}).textContent || '' })`));
  ok('  Finish the day, cash: the total to hand in is ' + $(total) + ', with "' + cashPage.split + '"', cashPage.h1 === 'Cash to hand in' &&
    '$' + cashPage.total === $(total) && /\+ \$20\.00 long-distance fee$/.test(cashPage.split), cashPage);
  console.log('\n== PRACTICE: the on-my-way text is shown and required (practice-eta-1) ==');
  await setToday(null);
  await js(TICK_GEAR_JS);
  await render('#/practice'); await wait(600);
  await click('[data-act="practice-start"][data-scenario="typical"]'); await wait(700);
  s = await screen();
  eq('  practice opens on Text <name> your arrival time', s.h1, 'Text Sam your arrival time');
  /* practice-eta-1: Practice shows the on-my-way text at once (a sample map time) and requires it before I'm parked. */
  const pEta = JSON.parse(await js(`JSON.stringify((function(){ var t = document.querySelector('textarea[data-bind$=".flow.prearrivalText"]');
    return { text: t ? t.value : '', practiceLine: !!document.querySelector('[data-practice-time]') }; })())`));
  ok('  Practice shows the on-my-way text at once, with the sample map time', /I am headed your way now and expect to arrive around \d{1,2}:\d{2} (AM|PM)\./.test(pEta.text) && pEta.practiceLine, pEta);
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'rd-parked'); b.setAttribute('data-id', HSFApp.getShift().stops[0].id); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  await wait(400);
  ok('  and I\'m parked is refused until the text is sent, in Practice too', await js(`!HSFApp.getShift().stops[0].flow.parked`));
  await render('#/practice'); await wait(300);
  await click('[data-act="practice-exit"]'); await wait(500);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
