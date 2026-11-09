/* LIVE DISPATCH, ON THE REAL APPS (live-dispatch-1, Operator 5.0H.169.0 / Driver 4.37.0 / hsf-driver-v114; owner 2026-11-07).
 *
 *   DRIVER (390 px)  on a Junior stop after "I'm parked": "Goal: 50 min for a Junior" and the minutes so far; "Start
 *                    unloading" is one tap (UNLOAD_STARTED reaches HSF); past the goal the words change, gently (no red,
 *                    no buzzer). Before the wood is stacked, "Customer canceled or refused" opens one short screen
 *                    (canceled / refused, why, did wood come off); "Close this stop at $0" is grey until all three are
 *                    answered, then closes it: on HSF the stop is CANCELED, $0, CANCELED_AT_DOOR, with the reason.
 *   OPERATOR (390)   TODAY has the place for "Add to a driver now". The flow is one task per screen: which order (the
 *                    same-day order on no phone), which driver, then where in his route with every stop still to come,
 *                    its new time and the promise it keeps (a window by the ARRIVAL); a slot can be chosen; SEND puts it
 *                    on his phone (a new route version, a snapshot) and nobody else moves. The New order sheet has
 *                    "Deliver today". The order sheet of a stop on a sent route has "CANCELED OR REFUSED AT THE DOOR".
 *
 * Screenshots (believable made-up names): tests/browser/artifacts/live-dispatch-01-goal-390.png, -02-goal-past-390,
 * -03-door-cancel-390, -04-pick-order-390, -05-pick-driver-390, -06-preview-390, -07-new-order-today-390.
 *
 *     node tests/browser/live-dispatch.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const J = JSON.stringify;
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + J(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + J(a), J(a) === J(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' }, body: opts.body ? J(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined ? d.data : d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const DRIVER = 'Bowman Ashworth ' + stamp;
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 12107, count: 1 });
const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 016-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRV = dv.data && dv.data.driver_id, TOKEN = dv.data && dv.data.device_token;
ok('the world: a paired phone', !!TOKEN, dv.status);
await api('/api/operator/trucks', { body: { driver_id: DRV, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'live-dispatch fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DRV, response: 'YES' } });
const order = async (name, street, extra = {}) => {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'ld-' + stamp + '-' + street.slice(0, 4),
    customer_name: name, phone: '(555) 017-' + String(1000 + Math.floor(Math.random() * 8999)).slice(-4), address: street + ', Cumming',
    service: 'STACKED', payment_preference: 'CASH', requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  return o.data && o.data.order_id;
};
const A = await order('Grant Whitfield', '14 Invented Maple Run');
const B = await order('Dana Kessler', '88 Invented Creek Bend');
const C = await order('Mara Lindqvist', '52 Invented Orchard Way');
const ap = await approveDay((p, x = {}) => api(p, x), DAY);
ok('the world: the day is approved and sent', ap.ok, { status: ap.status });
const stopOf = (oid) => sql(`SELECT id FROM route_stops WHERE order_id = ${lit(oid)}`);
const SA = stopOf(A), SB = stopOf(B), SC = stopOf(C);
/* The same-day order that comes in after the day is out (Verity, 11/7). */
const N = await order('Paul Verrett', '305 Invented Ridge Rd', { time_window: '6:30pm-8:00pm', time_commitment: '6:30pm-8:00pm', hard_time: true });
ok('the world: a same-day order on no phone', !!N && !stopOf(N), N);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${J(sel)}); if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const has = (sel) => js(`!!document.querySelector(${J(sel)})`);
const waitFor = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`!!(${expr})`)) return true; await sleep(250); } return false; };
const screenText = () => js(`(function(){ var s = document.getElementById('opSheet'); return ((s || document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' '); })()`).then(String);
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
const stopJs = (oid, body) => js(`(function(){ var a = window.HSFApp; var sh = a.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${J(oid)}; }); if (!s) return 'NO_STOP'; ${body} })()`);
const shot = async (name) => { await waitFor(`(document.getElementById('toast') || {}).hidden !== false`, 7000); await sleep(250); await chrome.screenshot(name); };
const sync = () => js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);

try {
  /* ================================================================ DRIVER */
  console.log('\n== Driver: the Junior goal ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/'); await sleep(900);
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${J(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${J(DAY)}, configured: true, settingsVersion: 3,
      driverName: ${J(DRIVER)}, loadLocation: 'Ball Ground' })); return 1; })()`);
  await chrome.goto(API + '/?ld=' + Date.now()); await sleep(2200);
  await sync(); await sleep(3000);
  eq('the stop is on the phone', await stopJs(A, `return s.sharedStopId || 'NO_SHARED_ID';`), SA);
  ok('Driver build 4.40.0', /APP_BUILD = 'Driver build 4\.40\.0'/.test(await (await fetch(API + '/app.js')).text()));
  const setup = (oid, minutesAgo, step) => stopJs(oid, `if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.enoughWood = true; s.flow.parked = true; s.flow.present = true;
    s.flow.cardReviewed = true; s.flow.arrivedAt = Date.now() - ${minutesAgo * 60000}; s.flow.serviceStartedAt = Date.now() - ${minutesAgo * 60000};
    s.flow.woodDoor = String(s.woodType || 'NORMAL').toUpperCase(); s.flow.step = ${J(step)};
    a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 'OK';`);
  eq('parked 12 minutes ago, on the placement page', await setup(A, 12, 'placement'), 'OK');
  await sleep(700);
  const goal = String(await js(`(document.querySelector('[data-junior-goal]') || {}).innerText || ''`)).replace(/\s+/g, ' ');
  ok('"Goal: 50 min for a Junior" and the minutes so far', /Goal: 50 min for a Junior/.test(goal) && /12 min so far/.test(goal), goal);
  ok('  calm: not past the goal', !(await has('.rd-goal--past')));
  ok('  "Start unloading" is one tap', await has('[data-junior-goal] [data-act="rd-unload-start"]'));
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('live-dispatch-01-goal-390');
  eq('he taps Start unloading', await click('[data-act="rd-unload-start"]'), 'OK'); await sleep(600);
  ok('  the button gives way to "Unloading since ..."', !(await has('[data-act="rd-unload-start"]')) && await has('[data-unloading-since]'), await screenText());
  await sync(); await sleep(2500);
  eq('  HSF has the START UNLOAD tap', sql(`SELECT COUNT(*) FROM completion_events WHERE route_stop_id = ${lit(SA)} AND event_type = 'UNLOAD_STARTED'`), '1');
  eq('  and the stop is still open (coaching changes nothing)', sql(`SELECT status FROM route_stops WHERE id = ${lit(SA)}`), 'PENDING');
  await stopJs(A, `s.flow.serviceStartedAt = Date.now() - 55 * 60000; a.saveShift(); a.render(); return 'OK';`); await sleep(600);
  const past = String(await js(`(document.querySelector('[data-junior-goal]') || {}).innerText || ''`)).replace(/\s+/g, ' ');
  ok('past the goal: gentle words, no alarm', /55 min so far\. Past the goal: keep it steady and safe, and finish strong\./.test(past) &&
    await has('.rd-goal--past') && !(await has('.rd-goal .alarm, .rd-goal .danger')), past);
  await shot('live-dispatch-02-goal-past-390');

  console.log('\n== Driver: customer canceled or refused at the door ==');
  eq('parked at the next customer, at the door', await setup(B, 3, 'door'), 'OK'); await sleep(700);
  ok('"Customer canceled or refused" is on the door page', await has('[data-act="rd-doorcx-open"]'));
  eq('he taps it', await click('[data-act="rd-doorcx-open"]'), 'OK'); await sleep(700);
  ok('one short screen: what happened at Dana\'s door?', await has('[data-doorcx]') && /What happened at Dana’s door\?/.test(await js(`document.getElementById('main').innerText`)));
  ok('  "Close this stop at $0" is grey until the three answers', await js(`!!(document.querySelector('[data-act="rd-doorcx-confirm"]') || {}).disabled`));
  await click('[data-act="rd-doorcx-pick"][data-k="outcome"][data-v="CANCELED_AT_DOOR"]'); await sleep(300);
  await click('[data-act="rd-doorcx-pick"][data-k="code"][data-v="CHANGED_MIND"]'); await sleep(300);
  await click('[data-act="rd-doorcx-pick"][data-k="after"][data-v="no"]'); await sleep(300);
  ok('  answered: the button is live', await js(`!(document.querySelector('[data-act="rd-doorcx-confirm"]') || {}).disabled`));
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('live-dispatch-03-door-cancel-390');
  eq('Close this stop at $0', await click('[data-act="rd-doorcx-confirm"]'), 'OK'); await sleep(500);
  ok('  a confirm says what happens', await waitFor(`document.getElementById('modalBackdrop') && !document.getElementById('modalBackdrop').hidden`, 3000));
  await js(`(function(){ var b = document.querySelector('#modalBackdrop [data-modal="confirm"]'); if (b) b.click(); return 1; })()`);
  await sleep(800);
  eq('  the phone closed it', await stopJs(B, `return s.status;`), 'CANCELED');
  await sync(); await sleep(3000);
  const row = sql(`SELECT status || '|' || COALESCE(door_outcome,'') || '|' || COALESCE(door_outcome_by,'') || '|' || COALESCE(finalized_amount_cents,'') FROM route_stops WHERE id = ${lit(SB)}`);
  eq('  on HSF: CANCELED, CANCELED_AT_DOOR, by the DRIVER, $0', row, 'CANCELED|CANCELED_AT_DOOR|DRIVER|0');
  ok('  with the reason', /Changed their mind/.test(sql(`SELECT door_outcome_reason FROM route_stops WHERE id = ${lit(SB)}`)));

  console.log('\n== Driver: a whole stop, every optional prompt skipped (never stuck) ==');
  /* Office handles this customer's contact (Barrett 11/7): set by the Operator, read live by the phone. */
  const ocSet = await api('/api/operator/orders/' + C + '/office-contact', { body: { on: true, reason: 'TEXTING_WITH_LYLE' } });
  ok('the Operator marks Mara "Office handles customer contact"', ocSet.status === 200, ocSet.data);
  await sync(); await sleep(2500);
  eq('  the phone has it', await stopJs(C, `return s.officeContact || 'NONE';`), 'Texting with the office');
  await stopJs(C, `if (!sh.startedAt) sh.startedAt = Date.now(); sh.startRouteSent = true; sh.truckConfirmed = true;
    s.flow.step = 'navigate'; s.flow.enoughWood = true; a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 'OK';`);
  await sleep(700);
  const officeTxt = String(await js(`(document.getElementById('main') || document.body).innerText`)).replace(/\s+/g, ' ');
  ok('  the drive page says "Office is in touch with Mara. Just deliver." and asks for no text or call',
    /Office is in touch with Mara\. Just deliver\./.test(officeTxt) && !(await has('[data-act="rd-eta-text"]')) && !(await has('a[href^="tel:"].rd-main')), officeTxt.slice(0, 400));
  await shot('live-dispatch-08-office-contact-390');
  const seen = [];
  let stuck = null, guard = 0, last = '', same = 0;
  const modalConfirm = async () => { if (await waitFor(`document.getElementById('modalBackdrop') && !document.getElementById('modalBackdrop').hidden`, 2000)) {
    await js(`(function(){ var b = document.querySelector('#modalBackdrop [data-modal="confirm"]'); if (b) b.click(); return 1; })()`); await sleep(500); } };
  while (guard++ < 60) {
    const st = String(await stopJs(C, `return s.status + '|' + s.flow.step + '|' + (s.flow.startedDriving ? 1 : 0);`));
    const [status, step] = st.split('|');
    if (status !== 'PENDING') break;
    if (st === last) { if (++same >= 4) { stuck = st; break; } } else { same = 0; last = st; seen.push(step); }
    if (await has('[data-act="rd-skip-step"]')) {
      await click('[data-act="rd-skip-step"]'); await sleep(400);
      await js(`(function(){ var r = document.querySelector('input[name="skipWhy"]'); if (r) r.checked = true; return 1; })()`);
      await modalConfirm(); continue;
    }
    if (await has('[data-act="rd-skip-call"]')) { await click('[data-act="rd-skip-call"]'); await sleep(400); continue; }
    if (await has('[data-act="rd-office-go"]')) { await click('[data-act="rd-office-go"]'); await sleep(600); continue; }
    if (step === 'wood' && await has('[data-act="rd-wood-door"]')) { await click('[data-act="rd-wood-door"]'); await sleep(500); continue; }
    if (step === 'count' && !(await stopJs(C, `return s.flow.checks.delivered ? 1 : 0;`))) {
      /* He types what he stacked into the counter, as a driver does. */
      await js(`(function(){ var i = document.querySelector('[data-bind$=".flow.countDraft.0"]'); if (!i) return 0; i.value = '210';
        i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
      await sleep(500);
    }
    if (step === 'payment') {
      if (!(await stopJs(C, `return s.result.payMethod || '';`))) { await click('[data-act="pay-method"][data-v="CASH"]'); await sleep(400); }
      if (await has('[data-act="rd-pay-exact"]')) { await click('[data-act="rd-pay-exact"]'); await sleep(400); }
    }
    if (step === 'review') {
      /* "I didn't ask", then one of the one-tap reasons (no typing), then Next. */
      if (!(await stopJs(C, `return s.result.reviewOutcome || '';`)) && await has('[data-act="rd-review"][data-v="not"]')) {
        await click('[data-act="rd-review"][data-v="not"]'); await sleep(500); continue;
      }
      if (await has('[data-act="rd-review-why"]') && !(await stopJs(C, `return String(s.result.issue || '').trim();`))) {
        await click('[data-act="rd-review-why"]'); await sleep(500); continue;
      }
    }
    if (await has('[data-act="rd-referral"][data-v="no"]')) { await click('[data-act="rd-referral"][data-v="no"]'); await sleep(500); continue; }
    if (await has('[data-act="rd-moisture"][data-v="declined"]')) { await click('[data-act="rd-moisture"][data-v="declined"]'); await sleep(500); continue; }
    const r = await js(`(function(){ var bs = [].slice.call(document.querySelectorAll('#actionbar button, #actionbar a')).filter(function (b) { return !b.disabled; });
      var m = bs.filter(function (b) { return /rd-main/.test(b.className); })[0] || bs[bs.length - 1]; if (!m) return 'NONE'; m.click(); return m.textContent.trim(); })()`);
    if (r === 'NONE') await js(`(function(){ var m = document.querySelector('#main .rd-main:not([disabled])'); if (m) m.click(); return 1; })()`);
    await sleep(700);
    await modalConfirm();
  }
  ok('the whole stop goes through to the end with nothing stuck', !stuck && await stopJs(C, `return s.status;`) === 'COMPLETE',
    { stuck, seen, status: await stopJs(C, `return s.status + ' ' + s.flow.step;`) });
  console.log('   (steps walked: ' + seen.join(' > ') + ')');
  await sync(); await sleep(3000);
  const skips = Number(sql(`SELECT COUNT(*) FROM completion_events WHERE route_stop_id = ${lit(SC)} AND event_type = 'NOTE' AND event_payload_json LIKE '%STEP_SKIPPED%'`));
  ok('  every skip reached HSF, with why (NOTE STEP_SKIPPED), and the Operator sees them (INFO problems)', skips >= 1 &&
    Number(sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(SC)} AND type = 'STEP_SKIPPED'`)) === skips, { skips });
  eq('  and the delivery is recorded COMPLETE on HSF', sql(`SELECT status FROM route_stops WHERE id = ${lit(SC)}`), 'COMPLETE');

  /* ================================================================ OPERATOR */
  console.log('\n== Operator: Add to a driver now ==');
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){ var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = 'OPERATOR';
    document.getElementById('deviceLabel').value = 'Live dispatch ' + ${J(stamp)};
    var np = document.getElementById('newPin'); if (np) np.value = '3131';
    document.getElementById('secretInput').value = ${J(OP)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 30000));
  ok('Operator 5.0H.173.0', /OPERATOR_BUILD = 'Operator 5\.0H\.173\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));
  ok('TODAY has the place for "Add to a driver now"', await waitFor(`!!document.getElementById('liveAddBody')`, 20000));
  /* The fixture day is not today, so the flow is opened for it the way TODAY's button opens it for today. */
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'live-add'); b.setAttribute('data-date', ${J(DAY)});
    b.id = 'laTestOpen'; document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('step 1 of 3: which order?', await waitFor(`!!document.querySelector('[data-la-step="order"]')`, 15000));
  const orders = String(await screenText());
  ok('  the same-day order on no phone is there; the ones on his phone are not', /Paul Verrett/.test(orders) && !/Grant Whitfield/.test(orders), orders.slice(0, 400));
  ok('  and "a new order that came in by phone or text"', await has('#opSheet [data-act="la-new-order"]'));
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('live-dispatch-04-pick-order-390');
  eq('pick Paul Verrett', await click('#opSheet [data-act="la-order"][data-id="' + N + '"]'), 'OK');
  ok('step 2 of 3: which driver?', await waitFor(`!!document.querySelector('[data-la-step="driver"]')`, 8000));
  ok('  Bowman is there with his stops left', new RegExp(DRIVER.split(' ')[0]).test(await screenText()), await screenText());
  await shot('live-dispatch-05-pick-driver-390');
  /* PAST HIS STATED END IS A REFUSAL (owner hard rule 10/30): he said he must be done by 6:00 AM, so any add is past it. */
  sql(`UPDATE driver_availability SET estimated_end = '06:00', end_is_hard = 1, end_basis = 'STATED' WHERE driver_id = ${lit(DRV)} AND delivery_date = ${lit(DAY)}`);
  eq('pick Bowman', await click('#opSheet [data-act="la-driver"][data-id="' + DRV + '"]'), 'OK');
  ok('past his stated end: the sheet says so and will not send', await waitFor(`!!document.querySelector('[data-la-blocked="PAST_DRIVER_END"]')`, 20000) &&
    /Past Bowman\u2019s stated end 6:00 AM/.test(String(await screenText())) && await js(`!!(document.querySelector('#opSheet [data-sheet-ok]') || {}).disabled`),
    String(await screenText()).slice(0, 400));
  await shot('live-dispatch-06a-past-end-390');
  /* The box already holds his last delivery, rounded up to the quarter hour: the end to ask him for. */
  const offered = String(await js(`(document.getElementById('laNewEnd') || {}).value || ''`));
  ok('  it offers the end he would need (his last delivery, to the quarter hour)', /^\d\d:(00|15|30|45)$/.test(offered), offered);
  eq('he agreed: SAVE HIS NEW END', await click('#opSheet [data-act="la-extend"]'), 'OK');
  /* Uses the real clock (the Operator sends no test time): run before ~22:00 ET, as every gate round is, or a delivery
     today cannot finish before 11:45 PM and stays refused (rightly). */
  ok('  the times are worked out again, and it can be sent', await waitFor(`!document.querySelector('[data-la-blocked]') && !!document.querySelector('[data-la-step="preview"]') &&
    !(document.querySelector('#opSheet [data-sheet-ok]') || {}).disabled`, 20000), String(await screenText()).slice(0, 300));
  ok('  his new end is on file, hard', sql(`SELECT estimated_end || '|' || end_is_hard FROM driver_availability WHERE driver_id = ${lit(DRV)} AND delivery_date = ${lit(DAY)}`) === offered + '|1');
  ok('step 3 of 3: the times', await waitFor(`!!document.querySelector('[data-la-step="preview"]')`, 20000));
  const pv = String(await screenText());
  ok('  where he is now, in words', await has('[data-la-anchor]'), pv.slice(0, 300));
  ok('  the slots, one suggested', await has('#opSheet .la-slot') && /\(suggested\)/.test(pv), pv.slice(0, 600));
  ok('  every stop still to come with its time; the new one marked NEW', await has('#opSheet .la-stop--new') && /about \d{1,2}:\d\d [AP]M/.test(pv), pv.slice(0, 600));
  ok('  his closed stop (Dana) is not one of them', !(await has('#opSheet [data-la-stop="' + B + '"]')));
  ok('  the evening window is kept by the arrival', /promised 6:30pm-8:00pm \(arrival\)/.test(pv), pv.slice(0, 800));
  ok('  when he is done', await has('[data-la-finish]'));
  const slots = Number(await js(`document.querySelectorAll('#opSheet .la-slot').length`));
  if (slots > 1) {
    await click('#opSheet .la-slot:not(.la-slot--on)'); await sleep(1500);
    ok('  another slot re-times the route in place', await waitFor(`!!document.querySelector('#opSheet [data-la-step="preview"]')`, 8000));
  }
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('live-dispatch-06-preview-390');
  const needs = await has('#laReason');
  if (needs) {
    eq('a warning asks for a reason: SEND without one is refused', await click('#opSheet [data-sheet-ok]'), 'OK'); await sleep(800);
    ok('  in words', /Say why it is OK to send it anyway/.test(String(await js(`(document.querySelector('#opSheet [data-sheet-err]') || {}).textContent || ''`))));
    await js(`(function(){ var r = document.getElementById('laReason'); r.value = 'Bowman said yes by phone'; r.dispatchEvent(new Event('input')); return 1; })()`);
  }
  const vBefore = Number(sql(`SELECT version FROM routes WHERE route_date = ${lit(DAY)} AND driver_id = ${lit(DRV)}`));
  eq('SEND TO BOWMAN\'S PHONE', await click('#opSheet [data-sheet-ok]'), 'OK');
  ok('  sent: the sheet closes', await waitFor(`!document.getElementById('opSheet')`, 20000));
  const nrow = sql(`SELECT s.version || '|' || (s.operational_snapshot_json IS NOT NULL) || '|' || r.version FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ${lit(N)}`);
  ok('  on HSF: his route has a new version, the stop a snapshot', nrow.split('|')[1] === '1' && Number(nrow.split('|')[2]) === vBefore + 1, nrow);
  ok('  and it is recorded (live_adds)' + (needs ? ' with the reason' : ''), sql(`SELECT COUNT(*) FROM live_adds WHERE order_id = ${lit(N)}`) === '1' &&
    (!needs || /phone/.test(sql(`SELECT override_reason FROM live_adds WHERE order_id = ${lit(N)}`))));
  await sync();

  console.log('\n== Operator: a phone order for today ==');
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'new-order'); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('the New order sheet has "Deliver today"', await waitFor(`!!document.querySelector('#opSheet [data-order-today]')`, 8000));
  await click('#opSheet [data-order-today]'); await sleep(300);
  const today = String(await js(`HSFBusinessDate.today()`));
  eq('  one tap puts today\'s date in', String(await js(`document.getElementById('n_requested').value`)), today);
  await shot('live-dispatch-07-new-order-today-390');
  await js(`(function(){ var c = document.querySelector('#opSheet [data-sheet-cancel]'); if (c) c.click(); return 1; })()`);

  console.log('\n== Operator: canceled or refused at the door, from the order ==');
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'order-edit'); b.setAttribute('data-id', ${J(A)});
    document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('the order sheet of a stop on a sent route has "CANCELED OR REFUSED AT THE DOOR"', await waitFor(`!!document.querySelector('#opSheet [data-act="door-outcome"]')`, 10000));
  await click('#opSheet [data-act="door-outcome"]');
  ok('  its sheet asks what they did and why', await waitFor(`!!document.getElementById('dx_outcome') && !!document.getElementById('dx_reason')`, 5000));
  await js(`(function(){ document.getElementById('dx_reason').value = 'NO_ROOM'; return 1; })()`);
  await click('#opSheet [data-sheet-ok]');
  ok('  CLOSE THE STOP AT $0: on HSF, CANCELED_AT_DOOR by the OPERATOR', await (async () => {
    for (let i = 0; i < 40; i++) { if (sql(`SELECT COALESCE(door_outcome_by,'') FROM route_stops WHERE id = ${lit(SA)}`) === 'OPERATOR') return true; await sleep(250); }
    return false; })(), sql(`SELECT status, door_outcome FROM route_stops WHERE id = ${lit(SA)}`));
} catch (e) {
  failures++;
  console.log('FAIL the suite threw: ' + ((e && e.stack) || e));
} finally {
  try { await chrome.close(); } catch (e) { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
