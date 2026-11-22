/* THE OWNER'S REAL-DELIVERY WALKTHROUGH, ROUND 2 (driver-walkthrough-fixes-1, Driver 4.26.1 / v89, 2026-10-22).
 *
 * Bray ran a real delivery with the drivers on 4.25.0 and found:
 *   1  NAVIGATION: not every driver has Google Maps or Waze. Apple Maps is a choice (maps.apple.com/?daddr=), the
 *      driver's choice is remembered, Apple Maps is the default on an iPhone, and changing it is one tap.
 *   2  HELP, PHOTOS AND QR CODES: "the writing is really weird". Clean headings, one item per row, the codes in a grid
 *      with a short label under each, nothing overflowing at 320, 390, 430 or 200%.
 *   3  PREPARE: the whole checklist in front of him on Prepare and on Start today, every item tap-to-check, Help just
 *      points to it; the required gear still holds the route (unchanged).
 *   4  No "stop a couple houses before" with the hand-off to the map app.
 *   5  THE DOOR: the one agenda statement, big, before he walks up; then "Did you say it?" Yes / No, recorded.
 *   6  REFER FRIENDS only for a customer who reviewed (his latest word).
 *   7  VENMO / ZELLE: the code full screen at once, no button to pick or open it; cash keeps "I have the $X"; one small
 *      "Paying another way?".
 *   8  No "Show the customer" wrapper: the code screen is the customer's (QR, amount, handle, "Paid, continue").
 *
 * Screenshots (390 unless named) go to HSF_SHOTS as r2-NN-*.png.
 *
 *   API=http://127.0.0.1:8818 HSF_CHROME_PREFIX=hsf-drvfix- node tests/browser/driver-walkthrough-round2.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { mkdirSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.HSF_SHOTS || 'tests/browser/artifacts';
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
mkdirSync(SHOTS, { recursive: true });
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch(SHOTS);
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
const text = () => js(`((document.getElementById('main') || {}).innerText || '') + '\\n' + ((document.getElementById('actionbar') || {}).innerText || '')`);
const h1 = () => js(`((document.querySelector('#main h1') || {}).textContent || '').trim()`);
let shot = 0;
const snap = async (name) => { shot++; await chrome.screenshot('r2-' + String(shot).padStart(2, '0') + '-' + name); };
/* Nothing on the page sticks out of the screen or out of its own box (the materials page check). */
const layoutOk = () => js(`JSON.stringify((function(){
  var vw = document.documentElement.clientWidth, bad = [];
  Array.prototype.forEach.call(document.querySelectorAll('#main *'), function (e) {
    if (e.closest('details:not([open])')) return;
    var r = e.getBoundingClientRect(); if (!r.width) return;
    if (r.right > vw + 1 || r.left < -1) bad.push((e.className || e.tagName) + ':' + Math.round(r.left) + '-' + Math.round(r.right) + ':' + String(e.textContent || '').trim().slice(0, 30) + ':' + (e.getAttribute('data-act') || '') + ':' + (e.parentElement ? e.parentElement.className : ''));
    if (e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX === 'visible' && e.children.length === 0 && /\\S/.test(e.textContent)) bad.push('overflow:' + (e.className || e.tagName));
  });
  return { side: document.documentElement.scrollWidth > vw + 1, bad: bad.slice(0, 6) }; })())`).then((x) => JSON.parse(x));

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, settingsVersion: 3, driverName: 'Jake Turner' }));
    localStorage.setItem('hsf_driver_gear_v1', JSON.stringify({ driver: '', items: { barrow: true, strap: true }, on: '', 'for': '', setup: true }));
    return 1; })()`);
  await chrome.goto(API + '/?r2=' + stamp + '#/home'); await wait(1600);

  /* ==================================================================================================== 2 */
  console.log('\n== 2. Help: package photos and QR codes ==');
  await render('#/help'); await wait(400);
  eq('  Help opens it', await click('[data-act="goto-resources"]'), 'OK'); await wait(600);
  ok('  clean headings: Package photos, QR codes, Zelle recipient', /Package photos/.test(await text()) && /QR codes/.test(await text()) && /Zelle recipient/.test(await text()));
  const rows = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-res-photo]'), function (r) { return r.getAttribute('data-res-photo'); }))`));
  eq('  one item per row: Freshman, Sophomore, Junior, Senior', rows, ['Freshman', 'Sophomore', 'Junior', 'Senior']);
  const grid = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('.rd-qr-grid [data-res-qr]'), function (f) {
    var i = f.querySelector('img').getBoundingClientRect(), c = f.querySelector('figcaption');
    return { label: c.textContent, w: Math.round(i.width), capBelow: c.getBoundingClientRect().top >= i.bottom - 1 }; }))`));
  ok('  the three codes in a grid, each with a short label under it', grid.length === 3 && grid.map((g) => g.label).join() === 'Google review,Venmo,Zelle' && grid.every((g) => g.capBelow && g.w >= 120), grid);
  for (const [w, hgt, z] of [[320, 700, ''], [390, 844, ''], [430, 932, ''], [390, 844, '2']]) {
    await chrome.setViewport(w, hgt);
    await js(`(function(){ document.documentElement.style.zoom = ${J(z)}; HSFApp.render(); return 1; })()`); await wait(500);
    const l = await layoutOk();
    ok('  at ' + w + (z ? ' and 200%' : '') + ': no sideways scroll, nothing overflows its box', !l.side && l.bad.length === 0, l);
    if (!z && w !== 390) await snap('help-qr-' + w);
    if (z) await snap('help-qr-390-200pct');
  }
  await js(`(function(){ document.documentElement.style.zoom = ''; return 1; })()`);
  await chrome.setViewport(390, 844); await render(); await wait(300);
  await snap('help-qr-390');
  await js(`window.scrollTo(0, document.querySelector('.rd-qr-grid').getBoundingClientRect().top + window.pageYOffset - 80)`); await wait(200);
  await snap('help-qr-390-codes');
  await js(`window.scrollTo(0, 0)`);

  /* ==================================================================================================== 5, 4, 1 */
  console.log('\n== 5. the door: the agenda statement, then "Did you say it?" (practice) ==');
  await render('#/practice'); await wait(500);
  eq('  the typical practice delivery', await click('[data-act="practice-start"][data-scenario="typical"]'), 'OK'); await wait(700);
  await click('#actionbar [data-act="rd-eta-text"]'); await wait(400);
  await click('#actionbar [data-act="start-driving"]'); await wait(700);
  const drive = await text();
  ok('4: no "2-3 houses" line with the hand-off to the map app', !/2–3 houses|houses away/.test(drive) && /Check the order before you pull up\./.test(drive), drive.slice(0, 400));
  ok('1: the map: one button for his map app, Apple Maps, Google Maps and Waze all there', await js(`(function(){ var n = document.querySelector('.rd-nav'); return !!n && /Apple Maps/.test(n.innerText) && /Google Maps/.test(n.innerText) && /Waze/.test(n.innerText); })()`));
  await snap('drive-there-no-houses');
  await js(`(function(){ var b = document.querySelector('[data-key="enoughWood"]'); if (b) b.click(); return 1; })()`); await wait(300);
  await click('#actionbar [data-act="rd-parked"]'); await wait(600);
  /* wood-practice-1 (owner 2026-10-30): Practice asks the wood after I'm parked, like a real stop. */
  eq('  then: Which wood are you stacking?', await h1(), 'Which wood are you stacking?');
  await click('[data-act="rd-wood-door"].btn--primary'); await wait(500);
  const door = JSON.parse(await js(`JSON.stringify((function(){ var b = document.querySelector('[data-agenda-statement]'); if (!b) return null; var r = b.getBoundingClientRect();
    return { text: b.textContent, size: parseFloat(getComputedStyle(b).fontSize), inSight: r.bottom <= document.getElementById('actionbar').getBoundingClientRect().top + 1,
      bottom: Math.round(r.bottom), barTop: Math.round(document.getElementById('actionbar').getBoundingClientRect().top) }; })())`));
  ok('  the door page: the owner\'s agenda statement, big, in sight before he walks up', !!door && /^“In order to make the best use of your time/.test(door.text) &&
    /we.ll collect payment/.test(door.text) && /Does that work for you\?”$/.test(door.text) && door.size >= 24 && door.inSight, door);
  await snap('door-agenda-statement');
  await click('#actionbar [data-act="flow-present"][data-v="yes"]'); await wait(500);
  eq('  then one question', await h1(), 'Did you say it?');
  ok('  Yes / No only (no script, no ticks)', await js(`!!document.querySelector('#actionbar [data-act="agenda-said"][data-v="yes"]') && !!document.querySelector('#actionbar [data-act="agenda-said"][data-v="no"]') && document.querySelectorAll('#main .rd-tick').length === 0`));
  await snap('did-you-say-it');
  await click('#actionbar [data-act="agenda-said"][data-v="no"]'); await wait(500);
  eq('  "No" is recorded and the stop goes on', await js(`JSON.stringify([HSFApp.getShift().stops[0].flow.agendaSaid, HSFApp.getShift().stops[0].flow.step])`), J(['NO', 'moisture']));

  console.log('\n== 6. refer friends: only for a customer who reviewed (practice) ==');
  await js(`(function(){ var s = HSFApp.getShift().stops[0]; var f = s.flow; ['placement','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (k) { f.checks[k] = true; });
    f.loads[0] = [70]; f.visual = ['MATCHES']; f.photoSent = true; s.result.payMethod = 'CASH'; s.result.amountCollected = s.amountDue;
    s.result.reviewOutcome = 'ASKED'; s.result.reviewDetail = ''; f.step = 'review'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  await click('[data-act="review-agreed"][data-v="link"]'); await wait(500);
  ok('  wants the link texted (no review yet): no referral question', (await h1()) !== 'Ask Sam to refer friends' && (await js(`HSFApp.getShift().stops[0].flow.step`)) === 'complete');
  await js(`(function(){ var s = HSFApp.getShift().stops[0]; s.result.reviewDetail = ''; s.flow.step = 'review'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(300);
  await click('[data-act="review-agreed"][data-v="scanned"]'); await wait(500);
  eq('  scanned the code (reviewed): the referral question at the door', await h1(), 'Ask Sam to refer friends');
  await snap('referral-reviewer');
  await click('#actionbar [data-act="rd-referral"][data-v="yes"]'); await wait(500);
  await click('#actionbar [data-act="flow-pulledaway"]'); await wait(500);
  ok('  after pulling away: the referral text with the thank-you', !!(await js(`!!document.querySelector('[data-referral-text]')`)) && /Text Sam thank you/.test(await h1()));
  await snap('referral-text-after-pull-away');
  await click('#actionbar [data-act="practice-exit"]').catch(() => null);
  await render('#/practice'); await wait(300); await click('[data-act="practice-exit"]'); await wait(400);

  /* ==================================================================================================== 7, 8 (practice) */
  console.log('\n== 7, 8. Zelle: the code full screen at once (practice) ==');
  await render('#/practice'); await wait(400);
  eq('  the Zelle practice (the customer pays by Zelle)', await click('[data-act="practice-start"][data-scenario="zelle"]'), 'OK'); await wait(700);
  await js(`(function(){ var s = HSFApp.getShift().stops[0]; var f = s.flow; f.parked = true; f.present = true; f.etaTextSent = true;
    ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (k) { f.checks[k] = true; });
    f.loads[0] = [20]; f.visual = ['MATCHES']; f.step = 'payment'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(600);
  const code = JSON.parse(await js(`JSON.stringify((function(){ var c = document.querySelector('[data-pay-code]'); if (!c) return null; var r = c.getBoundingClientRect(), q = c.querySelector('img.paycode-qr').getBoundingClientRect();
    return { kind: c.getAttribute('data-pay-code'), full: r.left <= 0 && r.top <= 0 && r.width >= document.documentElement.clientWidth - 1 && r.height >= document.documentElement.clientHeight - 1, box: [r.left, r.top, r.width, r.height, innerWidth, innerHeight, document.documentElement.clientWidth, document.documentElement.clientHeight, getComputedStyle(c).position, getComputedStyle(document.documentElement).overflow].join(), qrW: Math.round(q.width), vw: innerWidth,
      amount: (c.querySelector('[data-pay-code-amount]') || {}).textContent, handle: (c.querySelector('[data-pay-code-handle]') || {}).textContent,
      buttons: Array.prototype.map.call(c.querySelectorAll('button'), function (b) { return b.textContent.trim(); }), primaries: c.querySelectorAll('.btn--primary').length,
      showCustomer: !!document.querySelector('#main [data-show-customer]'), showCode: !!document.querySelector('[data-act="qt-qrshow"]') }; })())`));
  const zdue = await js(`HSFApp.getShift().stops[0].amountDue`);
  ok('  the Zelle code is up at once, full screen, with no button to pick or open it', !!code && code.kind === 'ZELLE' && code.full && !code.showCode, code);
  ok('  the big QR (most of the width), the amount, the handle', !!code && code.qrW >= code.vw * 0.8 && code.amount === '$' + zdue && /HIGH SCHOOL FIREWOOD LLC/.test(code.handle || ''), code);
  /* pay-wood-1: a Zelle code also has "Copy the email" under the email (Zelle goes to the email, never our phone number). */
  eq('  "Copy the email", one "Paid, continue" for the driver, and the small "Paying another way?"', code && code.buttons, ['Copy the email', 'Paid, continue', 'Paying another way?']);
  ok('  no "Show customer" on the payment page', !!code && !code.showCustomer, code);
  await snap('zelle-code-full-screen');
  await chrome.setViewport(320, 700); await render(); await wait(300);
  ok('  at 320: the code, amount and both buttons fit, nothing sideways', await js(`(function(){ var c = document.querySelector('[data-pay-code]'); var b = c.querySelector('[data-act="pay-code-paid"]').getBoundingClientRect();
    return document.documentElement.scrollWidth <= innerWidth + 1 && b.right <= innerWidth + 1 && b.left >= -1; })()`));
  await chrome.setViewport(390, 844); await render(); await wait(300);
  eq('  "Paying another way?"', await click('[data-act="pay-method-change"]'), 'OK'); await wait(500);
  ok('  the choices come back, the code is gone', !(await js(`!!document.querySelector('[data-pay-code]')`)) && (await js(`document.querySelectorAll('[data-act="pay-method"]').length`)) === 5);
  await click('[data-act="pay-method"][data-v="CASH"]'); await wait(500);
  ok('  cash keeps "I have the $X" (no code)', !(await js(`!!document.querySelector('[data-pay-code]')`)) && new RegExp('I have the \\$' + zdue.replace('.', '\\.')).test(await text()));
  await snap('cash-i-have-the-amount');
  await click('[data-act="pay-method-change"]'); await wait(300);
  await click('[data-act="pay-method"][data-v="ZELLE"]'); await wait(500);
  ok('  picking Zelle by hand opens the code at once too', await js(`!!document.querySelector('[data-pay-code="ZELLE"]')`));
  eq('  Paid, continue', await click('[data-act="pay-code-paid"]'), 'OK'); await wait(500);
  const after = JSON.parse(await js(`JSON.stringify((function(){ var r = HSFApp.getShift().stops[0].result; return { amt: r.amountCollected, llc: !!r.zelleNameConfirmed,
    code: !!document.querySelector('[data-pay-code]'), payer: !!document.querySelector('input[data-bind$=".result.payerName"]'),
    main: (document.querySelector('#actionbar .btn--primary') || {}).disabled }; })())`));
  ok('  Paid, continue: the amount and the LLC recipient recorded, the payer\'s name to type, and the payment can be said', after.amt === zdue && after.llc && !after.code && after.payer && after.main === false, after);
  await snap('zelle-after-paid');
  await render('#/practice'); await wait(300); await click('[data-act="practice-exit"]'); await wait(400);

  /* ==================================================================================================== real route: 3, 1, 7 */
  console.log('\n== a real route on an iPhone: Prepare, Start today, the map, the Venmo customer ==');
  await chrome.send('Emulation.setUserAgentOverride', { userAgent: IPHONE });
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 22209, count: 1 });
  const EVE = await js(`HSFBusinessDate.addDays(${J(DAY)}, -1)`);
  const DRIVER = 'Warrick Zzround ' + tail;
  const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 047-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 2, evidence_note: 'Round 2 fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES', requested_start: '09:00' } });
  const ADDR = '14 Invented Orchard Way, Dawsonville, GA 30534';
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'r2-' + stamp, customer_name: 'Dana Zzround' + tail,
    phone: '(555) 048-' + tail, address: ADDR, service: 'STACKED', requested_date: DAY, payment_preference: 'VENMO', expected_home: 'YES',
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: { order_id: o.data && o.data.order_id, driver_id: driverId, date: DAY } });
  const offered = await api('/api/operator/plan?date=' + DAY);
  const sent = await api('/api/operator/plan', { body: { date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'r2-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  ok('the fixture day is sent', sent.status === 200, sent.data);
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(driverId)}, name: ${J(DRIVER)} })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2500);
  await setToday(EVE);
  await syncNow();
  eq('  the phone knows the customer pays by Venmo', await js(`HSFApp.getShift().stops[0].payMethodKnown`), 'VENMO');

  console.log('\n== 3. Prepare: the whole checklist, tap to check ==');
  await render('#/checkapp'); await wait(1500); await render(); await wait(500);
  const list = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-checklist] .rd-tick'), function (b) { return [b.getAttribute('data-key'), b.innerText.trim()]; }))`));
  ok('  Prepare shows the rest of HSF\'s checklist, every item tap-to-check (' + list.length + ')', list.length >= 6 &&
    ['FUEL', 'PHONE', 'WATER', 'GLOVES_BOOTS', 'HSF_SHIRT'].every((k) => list.some((x) => x[0] === k)), list);
  /* release-m-2 (owner 2026-10-24): the blower or broom is the third must item, not on the optional list. */
  ok('  with the three must items (wheelbarrow, strap, blower or broom) above it', (await js(`document.querySelectorAll('[data-gear="youbring"] [data-gear-item]').length`)) === 3 &&
    !list.some((x) => x[0] === 'BLOWER_BROOM'), list);
  await snap('prepare-checklist');
  await click('[data-checklist] .rd-tick[data-key="FUEL"]'); await wait(1500);
  const rdy = await api('/api/driver/readiness?date=' + DAY, { token });
  eq('  a tap is recorded on HSF\'s list', ((rdy.data.items || []).find((i) => i.key === 'FUEL') || {}).state, 'CONFIRMED');
  ok('  "I\'m ready" still waits for the wheelbarrow, the strap and the blower or broom only', await js(`!!document.querySelector('#actionbar [data-act="rd-ready"][disabled]')`));
  await render('#/help'); await wait(300);
  ok('  Help points to it', /It is on Prepare and on Start today/.test(await text()));
  await click('[data-act="goto-checklist"]'); await wait(500);
  eq('  and the night before it opens Prepare', await js('location.hash'), '#/checkapp');

  console.log('\n== 3. Start today: the checklist in front of him, the required gear still holds the route ==');
  await setToday(DAY);
  await render('#/start'); await wait(1500); await render(); await wait(400);
  /* barn-checkin-1 (Driver 4.46.0): on the route's own morning Start asks "At the barn?" first; he taps in, then the gear. */
  eq('  on the route morning Start asks "At the barn?" first', [await h1(), await click('#actionbar [data-act="barn-checkin"]')], ['At the barn?', 'OK']);
  await wait(900); await render('#/start'); await wait(700);
  ok('  Start today shows the checklist inline, tap to check', (await js(`document.querySelectorAll('[data-checklist] .rd-tick').length`)) >= 6 &&
    !(await js(`!!document.querySelector('[data-act="goto-readiness"] .rd-row-txt') && /The rest of the checklist/.test(document.querySelector('[data-start-more]').innerText)`)));
  for (const k of ['PHONE', 'WATER', 'GLOVES_BOOTS', 'HSF_SHIRT']) { await click('[data-checklist] .rd-tick[data-key="' + k + '"]'); await wait(700); }
  ok('  every optional item ticked: the route still cannot start without the wheelbarrow, strap, blower or broom and meter', await js(`!!document.querySelector('#actionbar [data-act="start-route-now"][disabled]')`));
  await snap('start-today-checklist');
  const must = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main [data-gear="barn"] .rd-tick'), function (b) { return b.getAttribute('data-key'); }))`));
  for (const k of must) { await click('#main [data-gear="barn"] .rd-tick[data-key="' + k + '"]'); await wait(900);
    /* wood-at-barn-1: the one-load day's "loaded" tick asks which wood is on the truck first; the approved wood answers. */
    if (await js(`!!document.querySelector('[data-act="load-wood"]')`)) { await click('[data-act="load-wood"].btn--primary'); await wait(900); } }
  ok('  ticked: the route can start', await js(`!!document.querySelector('#actionbar [data-act="start-route-now"]:not([disabled])')`));
  await click('#actionbar [data-act="start-route-now"]'); await wait(2500);

  console.log('\n== 1. the map: Apple Maps on an iPhone, remembered, one tap to change ==');
  const sid = await js(`HSFApp.getShift().stops[0].id`);
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.flow.mapsArrival = '10:00'; s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.step = 'navigate'; HSFApp.saveShift(); location.hash = '#/stop/' + s.id; HSFApp.render(); return 1; })()`); await wait(600);
  const nav = JSON.parse(await js(`JSON.stringify((function(){ var n = document.querySelector('.rd-nav'); var a = n && n.querySelector('a.rd-quiet');
    return { now: n && n.getAttribute('data-nav'), label: a && a.textContent, href: a && a.getAttribute('href'),
      others: Array.prototype.map.call(n.querySelectorAll('.rd-nav-other a'), function (x) { return x.textContent; }) }; })())`));
  ok('  nothing picked, an iPhone: Apple Maps, maps.apple.com with daddr= the address', nav.now === 'APPLE' && nav.label === 'Open Apple Maps' &&
    nav.href === 'https://maps.apple.com/?daddr=' + encodeURIComponent(ADDR) + '&dirflg=d', nav);
  eq('  the other two, one tap away', nav.others, ['Google Maps', 'Waze']);
  ok('  and still no "2-3 houses" line', !/2–3 houses/.test(await text()));
  await snap('map-apple-default');
  /* A tap on Waze (the navigation itself is stopped here; the choice is what is tested). */
  await js(`(function(){ document.addEventListener('click', function (e) { var a = e.target.closest && e.target.closest('a[data-nav-app]'); if (a) e.preventDefault(); }, false);
    document.querySelector('.rd-nav-other a[data-nav-app="WAZE"]').click(); return 1; })()`); await wait(300);
  eq('  one tap on Waze remembers it', await js(`JSON.parse(localStorage.getItem('hsf_driver_settings_v1')).navApp`), 'WAZE');
  await render(); await wait(300);
  eq('  and Waze is now his button', await js(`(document.querySelector('.rd-nav a.rd-quiet') || {}).textContent`), 'Open Waze');
  await snap('map-waze-remembered');

  console.log('\n== 7. the Venmo customer: the code full screen at once (real route) ==');
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); var f = s.flow; f.parked = true; f.present = true; f.agendaSaid = 'YES';
    ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (k) { f.checks[k] = true; });
    f.loads[0] = [210]; f.visual = ['MATCHES']; f.photoSent = true; f.step = 'payment'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(600);
  const vdue = await js(`HSFApp.stopById(${J(sid)}).amountDue`);
  const v = JSON.parse(await js(`JSON.stringify((function(){ var c = document.querySelector('[data-pay-code]'); if (!c) return null;
    return { kind: c.getAttribute('data-pay-code'), amount: (c.querySelector('[data-pay-code-amount]') || {}).textContent, qr: !!c.querySelector('img[src*="qr-venmo"]'),
      buttons: Array.prototype.map.call(c.querySelectorAll('button'), function (b) { return b.textContent.trim(); }) }; })())`));
  ok('  the order says Venmo: the Venmo code at once, full screen, with the amount', !!v && v.kind === 'VENMO' && v.qr && v.amount === '$' + vdue, v);
  eq('  one "Paid, continue" and "Paying another way?"', v && v.buttons, ['Paid, continue', 'Paying another way?']);
  await snap('venmo-code-real-route');
  await click('[data-act="pay-code-paid"]'); await wait(500);
  ok('  Paid, continue: recorded, the payer\'s name to type, Paid by Venmo ready', (await js(`HSFApp.stopById(${J(sid)}).result.amountCollected`)) === vdue &&
    (await js(`!!document.querySelector('input[data-bind$=".result.payerName"]')`)) && (await js(`(document.querySelector('#actionbar .btn--primary') || {}).textContent.trim()`)) === 'Paid by Venmo');
  await chrome.send('Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => null);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
