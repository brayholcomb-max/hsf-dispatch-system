/* CUSTOMER PROMISE 2 — THE FRIDAY TEXT AND THE WIDEST HONEST WINDOW (2026-09-25).
 *
 * The owner's rules, each proved here:
 *   - A delivery's day-before text is owed on the CALENDAR day before (Friday for a Saturday),
 *     from the first minute of that day, never "delivery minus twenty-four hours", and derived:
 *     nothing has to have happened earlier for it to appear.
 *   - Before the day is approved, HSF promises nobody a time — but Friday still says the texts
 *     are waiting on Saturday's plan. The moment the plan is approved they are ready.
 *   - The day-before promise is the widest honest window: inside what the customer gave us, around
 *     the approved arrival, service-contained, about six hours at most. A customer with no window
 *     keeps the canonical range. A one-hour customer stays one hour.
 *   - After it is sent, the texted window is a promise the day-of check measures against; moving
 *     inside it raises nothing.
 *   - The exact window sent is recorded; a delivery is texted once; finished or cancelled
 *     deliveries owe nothing.
 *
 * The first half is pure and always runs. The second half needs the dev server:
 *
 *     npx wrangler pages dev --port 8788
 *     node tests/backend/customer-promise-2.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { promiseWindow, arrivalRange, dayBeforeDeliveryDate, materialChanges,
         dayBeforeRouteText } from '../../functions/_lib/day-before.mjs';
import { businessDate } from '../../functions/_lib/business-date.mjs';
import { dayBeforePromiseSlack, worseSlack, closeSlack, nextLevel, rawLevel,
         customerUpdateDraft } from '../../functions/_lib/promise-risk.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck, approveDay } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }
const H = (h, m = 0) => h * 60 + m;

/* ======================================================================== pure: the time rule */
console.log('== the day-before text is owed on the calendar day before ==');
{
  /* 2026-10-03 is a Saturday. Eastern daylight time is UTC-4 in October. */
  const SAT = '2026-10-03';
  const fri0001 = businessDate('2026-10-02T04:01:00Z');
  eq('1. Friday 12:01 AM in Georgia is Friday', fri0001, '2026-10-02');
  eq('   and Friday owes Saturday’s texts from that minute', dayBeforeDeliveryDate(fri0001), SAT);
  const thu2359 = businessDate('2026-10-02T03:59:00Z');
  eq('2. Thursday 11:59 PM is still Thursday', thu2359, '2026-10-01');
  ok('   and Thursday does not owe Saturday’s texts', dayBeforeDeliveryDate(thu2359) !== SAT,
     dayBeforeDeliveryDate(thu2359));
  eq('3. Friday afternoon still owes them', dayBeforeDeliveryDate(businessDate('2026-10-02T19:30:00Z')), SAT);
  /* A delivery planned for 3 PM Saturday: Friday 4 PM is under 24 h before it, Friday 9 AM over. */
  eq('4. no 24-hour rule: Friday 4 PM (under 24 h before a 3 PM delivery) owes it',
     dayBeforeDeliveryDate(businessDate('2026-10-02T20:00:00Z')), SAT);
  eq('   and so does Friday 9 AM (over 24 h before it)',
     dayBeforeDeliveryDate(businessDate('2026-10-02T13:00:00Z')), SAT);
  /* 5: nothing is stored or scheduled — the answer is a function of the date alone. */
  eq('5. derived from the date alone, so a phone opened for the first time on Friday sees it',
     dayBeforeDeliveryDate('2026-10-02'), SAT);
  eq('   a malformed date owes nothing rather than guessing', dayBeforeDeliveryDate('Friday'), null);
}

/* ====================================================================== pure: the window rule */
console.log('\n== the widest honest window ==');
{
  const w = (P, S, txt) => promiseWindow({ plannedArrivalMin: P, plannedDepartureMin: P + S, commitmentText: txt });

  const a = w(H(9, 40), 20, '8:00am-4:00pm');
  ok('9. a customer who gave 8 to 4 gets a broad promise, not the two-hour canonical range',
     !a.needs_review && a.minutes_wide >= 300, a);
  ok('   inside their window', a.start >= H(8) && a.end <= H(16), a);
  ok('   around the approved arrival', a.start <= H(9, 40) && a.end >= H(9, 40), a);
  eq('   capped at six hours', a.minutes_wide <= 360, true);

  const late = w(H(13, 10), 20, '8:00am-4:00pm');
  ok('   the six hours move with the plan (1:10 PM arrival)', late.start <= H(13, 10) &&
     H(13, 10) + 20 <= late.end && late.end <= H(16) && late.minutes_wide === 360, late);

  const t = w(H(10, 50), 20, 'between 10:45 and 11:45');
  ok('10. a 10:45 to 11:45 customer is promised exactly 10:45 to 11:45, never wider', !t.needs_review &&
     t.start === H(10, 45) && t.end === H(11, 45), t);
  /* The real 2026-09-19 customer: a one-hour window and a fifty-five-minute stack, planned for 10:45.
     The plan keeps their window, so they get it, not a refusal. */
  const real = w(H(10, 45), 55, '10:45am-11:45am');
  ok('    a one-hour window with a 55-minute stack that the plan keeps is promised, not refused',
     !real.needs_review && real.start === H(10, 45) && real.end === H(11, 45), real);

  const wide = w(H(14, 15), 20, '8:00am-6:00pm');
  const old = arrivalRange({ plannedArrivalMin: H(14, 15), commitmentText: '8:00am-6:00pm' });
  ok('11. a broad window and an approved arrival give about five to six hours',
     wide.minutes_wide >= 300 && wide.minutes_wide <= 360, wide);
  ok('    where the canonical range gives at most two and a half hours (operator-walkthrough-fixes-1)', old.minutes_wide <= 150, old);

  const none = w(H(10, 37), 20, null);
  const canon = arrivalRange({ plannedArrivalMin: H(10, 37) });
  ok('12. no customer window keeps the canonical range', none.policy === 'CANONICAL_RANGE' &&
     none.start === canon.start && none.end === canon.end, { none, canon });
  const pref = w(H(10, 37), 20, 'morning');
  eq('    a preference word is not availability either', pref.policy, 'CANONICAL_RANGE');

  const breaks = w(H(11, 40), 25, '9:00am-12:00pm');
  ok('13. an arrival that cannot finish inside the window is a decision, not a text',
     breaks.needs_review && breaks.basis === 'PLAN_BREAKS_COMMITMENT', breaks);
  const fits = w(H(10, 5), 20, '9:00am-12:00pm');
  ok('    service-contained: the approved delivery finishes inside the promise',
     fits.planned_arrival_min + fits.service_minutes <= fits.end && fits.end <= H(12), fits);
  const two = w(H(16, 10), 20, '8-9am or 4-5pm');
  ok('    two windows: only the one the plan is in', two.start >= H(16) && two.end <= H(17), two);

  const text = dayBeforeRouteText({ customerName: 'Pat Smith', driverFirstName: 'Lowell',
    when: 'tomorrow', rangeStart: a.start, rangeEnd: a.end });
  ok('    the message says the window, not a planner minute', /between 8:00 AM and 2:00 PM/.test(text), text);
  ok('    and has no em dash', !/—/.test(text), text);
}

/* ======================================================= pure: after it is sent, the promise */
console.log('\n== the texted window is the promise the day is measured against ==');
{
  const stop = { planned_arrival_min: H(10, 40), planned_departure_min: H(11) };
  const told = { range_start_min: H(8), range_end_min: H(14) };
  const inside = dayBeforePromiseSlack(stop, H(12, 5), told);
  eq('14. a forecast that moves inside the texted window raises nothing', rawLevel(inside.slack), 'NORMAL');
  eq('    and a replan inside it is not a material change', materialChanges(
    { driver_id: 'd', delivery_date: 'D', range_start_min: H(8), range_end_min: H(14), commitment: null },
    { driver_id: 'd', delivery_date: 'D', planned_arrival_min: H(12, 5), commitment: null }).length, 0);
  /* OWNER CYCLE DEFECT 2: an unknown time is unknown, never midnight; a delivery that happened
     is owed no update. */
  const sentRange = { driver_id: 'd', delivery_date: 'D', range_start_min: H(9, 5), range_end_min: H(10, 35), commitment: null };
  for (const unknown of [null, undefined, '']) {
    eq('    an erased or missing planned arrival (' + JSON.stringify(unknown) + ') is not "now 12:00 AM"', materialChanges(sentRange,
      { driver_id: 'd', delivery_date: 'D', planned_arrival_min: unknown, commitment: null }).map((c) => c.what).join(), '');
  }
  eq('    a real move outside the texted window still is one', materialChanges(sentRange,
    { driver_id: 'd', delivery_date: 'D', planned_arrival_min: H(12), commitment: null }).map((c) => c.what).join(), 'OUTSIDE_SENT_RANGE');
  for (const done of [{ stop_status: 'COMPLETE' }, { stop_status: 'delivered' }, { order_status: 'COMPLETED' }]) {
    eq('    a delivered order (' + JSON.stringify(done) + ') is owed no "your delivery changed" text', materialChanges(sentRange,
      { driver_id: 'd2', delivery_date: 'D', planned_arrival_min: H(15), commitment: 'x', ...done }).length, 0);
  }
  const past = dayBeforePromiseSlack(stop, H(14, 25), told);
  eq('15. a forecast past the texted window is a miss', rawLevel(past.slack), 'MISS');
  const draft = customerUpdateDraft({ customerName: 'Pat Doe', forecastArrivalMin: H(14, 25), minutesOver: 25 });
  ok('    with one prepared update HSF does not send', draft.needed && !!draft.text && !draft.sends_itself, draft);
  ok('    the card names the texted window', /8:00 AM to 2:00 PM window from the day-before text/.test(past.promise), past.promise);
  const hard = closeSlack({ ...stop, time_commitment: '8:00am-6:00pm' }, H(14, 25));
  eq('    the tighter of the two promises speaks for the stop', worseSlack(hard, past).promise_basis, 'DAY_BEFORE_TEXT');
  /* promise-arrival-1 (production 2026-10-24): the texted window is an ARRIVAL window even when it was built from
     the customer's own window, because the text says "arriving between". This assertion used to expect the finish
     (-10); the customer's own window is still judged on finish, by closeSlack, beside it. */
  const contained = { range_start_min: H(8), range_end_min: H(14), commitment: '8:00am-6:00pm' };
  eq('    a texted window built from their own window is still an ARRIVAL window: arriving 1:50 keeps 2:00',
     dayBeforePromiseSlack(stop, H(13, 50), contained).slack, H(14) - H(13, 50));
  eq('      and says so', dayBeforePromiseSlack(stop, H(13, 50), contained).measures, 'ARRIVAL');
  /* "We will be there before it": a customer with something on after the window. That one IS a done-by. */
  const beforeIt = { range_start_min: H(8), range_end_min: H(10), commitment: '8:00am-10:30am or 1:00pm-6:00pm' };
  const bi = dayBeforePromiseSlack(stop, H(9, 55), beforeIt);
  eq('    "we will be there before it": arriving 9:55 (by 10:00) and done 10:15 (before 10:30), the arrival is closer',
     JSON.stringify([bi.measures, bi.slack]), JSON.stringify(['ARRIVAL', 5]));
  const bi2 = dayBeforePromiseSlack({ planned_arrival_min: H(9), planned_departure_min: H(9, 50) }, H(9, 50), beforeIt);
  eq('      a 50-minute stack arriving 9:50 finishes 10:40, after the 10:30 appointment: a finish miss',
     JSON.stringify([bi2.measures, bi2.slack, bi2.window_end]), JSON.stringify(['FINISH', -10, H(10, 30)]));
  const canonical = { range_start_min: H(12, 40), range_end_min: H(14, 10), commitment: null };
  const longStack = { planned_arrival_min: H(13, 11), planned_departure_min: H(14, 51) };
  eq('    the canonical range is an arrival range: the real 12:58 arrival kept it despite a long stack',
     rawLevel(dayBeforePromiseSlack(longStack, H(12, 58), canonical).slack), 'NORMAL');
  /* 16: the level comes from the forecast against the promise. An earlier day-of update record
     cannot hold a level up or push one down: nextLevel never reads it. */
  eq('16. a recovered forecast eases the level, whatever was texted on the day',
     nextLevel('MISS', dayBeforePromiseSlack(stop, H(11), told).slack), 'NORMAL');
  eq('    and nothing texted makes a quiet forecast into a card', nextLevel('NORMAL', inside.slack), 'NORMAL');
}

/* ================================================================= the server, on a fixture day */
async function req(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(API + path, {
    method: body && method === 'GET' ? 'POST' : method,
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const health = await fetch(API + '/api/health').then((r) => r.json()).catch(() => null);
if (!health || !health.ok || !health.test_controls) {
  console.log('\n(server half not run: ' + (health ? 'test controls are off' : 'no dev server on ' + API) + ')');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(failures ? 1 : 0);
}

const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => { try {
  return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite').filter((f) => !/metadata/.test(f))[0] || null;
} catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();

const runStamp = 5902 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
const stamp = String(runStamp).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data).catch(() => null), { seed: 5902, count: 1 });
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const FRI = addDays(DAY, -1), THU = addDays(DAY, -2);
const dueFor = async (asOf) => {
  const r = await req('/api/operator/messages-due?as_of=' + asOf);
  return ((r.data && r.data.due) || []).filter((m) => /^DAY_BEFORE/.test(String(m.kind || '')) && m.delivery_date === DAY);
};
const preflight = async (asOf) =>
  ((await req('/api/operator/saturday-preflight?date=' + DAY + '&as_of=' + asOf)).data || {}).preflight || {};

console.log('\n== a fixture Saturday (' + DAY + '), before it is approved ==');
const AREA = ['215 Valley St, Ball Ground, GA 30107', '110 Academy St, Canton, GA 30114',
              '7735 Main St, Woodstock, GA 30188'];
const WINDOWS = ['8:00am-4:00pm', '10:00am-12:00pm', null];
const orders = [];
{
  const d = await req('/api/operator/drivers', { body: {
    display_name: 'CP2 Driver ' + stamp, phone: '(555) 059-' + String(runStamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = d.data && d.data.driver_id;
  await giveTruck(req, driverId);
  await req('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES' } });
  for (let i = 0; i < 3; i++) {
    const r = await req('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'cp2-' + stamp + '-' + i,
      customer_name: 'Promise Customer ' + i + ' ' + stamp,
      phone: '(555) 060-' + String(runStamp + i * 7).slice(-4),
      address: AREA[i], service: 'STACKED', requested_date: DAY, expected_home: 'YES',
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    const id = r.data && r.data.order_id;
    if (id && WINDOWS[i]) await req('/api/operator/orders/' + id, { method: 'PATCH', body: { time_commitment: WINDOWS[i] } });
    orders.push(id);
  }
  ok('three orders on the day', orders.filter(Boolean).length === 3, orders);

  eq('6. before approval, no customer is promised a time', (await dueFor(FRI)).length, 0);
  const pf = await preflight(FRI);
  eq('7. but Friday says the texts are waiting on Saturday’s plan',
     pf.customer_messages && pf.customer_messages.state, 'WAITING_ON_PLAN');
  eq('   all three of them', pf.customer_messages && pf.customer_messages.waiting, 3);
  ok('   said in the sentence Lyle reads', /waiting on Saturday/.test(pf.detail || ''), pf.detail);
  ok('   with the button that moves the day on', !!(pf.primary_action && pf.primary_action.label), pf.primary_action);
  const pfThu = await preflight(THU);
  ok('   and Thursday does not say it yet', !pfThu.customer_messages, pfThu.customer_messages);
}

console.log('\n== approved: the texts are ready at once, each with an honest window ==');
let items = [];
{
  const ap = await approveDay(req, DAY, { idempotency_key: 'cp2_ap_' + stamp });
  ok('the day is approved', ap && ap.ok !== false && (ap.status === undefined || ap.status === 200), ap && ap.reason);
  eq('2. (server) Thursday still owes nothing for Saturday', (await dueFor(THU)).length, 0);
  items = await dueFor(FRI);
  eq('8. Friday: all three texts ready the moment the plan is approved', items.length, 3);
  const pf = await preflight(FRI);
  eq('   and the Saturday card says so', pf.customer_messages && pf.customer_messages.state, 'READY');

  const byOrder = new Map(items.map((m) => [m.order_id, m]));
  const broad = byOrder.get(orders[0]), twoHour = byOrder.get(orders[1]), noWin = byOrder.get(orders[2]);
  ok('9. 8 to 4: a broad promise inside their window', broad && !broad.needs_review &&
     broad.range_start_min >= H(8) && broad.range_end_min <= H(16) &&
     broad.range_end_min - broad.range_start_min >= 300, broad && { s: broad.range_start_min, e: broad.range_end_min, p: broad.planned_arrival_min });
  ok('   that contains the approved arrival', broad && broad.range_start_min <= broad.planned_arrival_min &&
     broad.range_end_min >= broad.planned_arrival_min, broad && broad.planned_arrival_min);
  eq('   and shows their own window beside it', broad && broad.customer_window_start_min, H(8));
  ok('11. 10 to 12: the whole of their window, service-contained', twoHour && !twoHour.needs_review &&
     twoHour.range_start_min === H(10) && twoHour.range_end_min <= H(12), twoHour && { s: twoHour.range_start_min, e: twoHour.range_end_min });
  ok('12. no window: the canonical range, at most two and a half hours', noWin && noWin.range_policy === 'CANONICAL_RANGE' &&
     noWin.range_end_min - noWin.range_start_min <= 150, noWin && { policy: noWin.range_policy, s: noWin.range_start_min, e: noWin.range_end_min });
  ok('   every draft gives a window and never a planner minute', items.every((m) =>
     !m.suggested_text || /between .+ and .+\./.test(m.suggested_text)), items.map((m) => m.suggested_text));
  ok('   and no draft has an em dash', items.every((m) => !/—/.test(m.suggested_text || '')));
}

console.log('\n== sent once, recorded exactly, and nothing owed for finished work ==');
{
  const broad = items.find((m) => m.order_id === orders[0]);
  const sent = await req('/api/operator/messages-due', { body: {
    order_id: broad.order_id, type: 'DAY_BEFORE_SENT', route_stop_id: broad.route_stop_id,
    body_text: broad.suggested_text, range_start_min: broad.range_start_min,
    range_end_min: broad.range_end_min, confirm_sent: true, channel: 'SMS' } });
  eq('Lyle records that he sent it', sent.data && sent.data.recorded, true);
  if (DB_FILE) {
    const snap = sql(`SELECT range_start_min || '-' || range_end_min FROM customer_message_snapshots
                        WHERE route_stop_id = '${broad.route_stop_id}' ORDER BY sent_at DESC LIMIT 1`);
    eq('17. the exact window he sent is what HSF holds', snap, broad.range_start_min + '-' + broad.range_end_min);
  } else ok('17. (database file not found)', false);
  const after = await dueFor(FRI);
  ok('18. a delivery that was texted is not asked for again', !after.some((m) => m.order_id === orders[0]),
     after.map((m) => m.order_id));

  const twoHour = items.find((m) => m.order_id === orders[1]);
  const noWin = items.find((m) => m.order_id === orders[2]);
  if (DB_FILE) {
    sql(`UPDATE route_stops SET status = 'COMPLETE' WHERE id = '${noWin.route_stop_id}'`);
    sql(`UPDATE route_stops SET status = 'CANCELED' WHERE id = '${twoHour.route_stop_id}'`);
  }
  const end = await dueFor(FRI);
  ok('19. a finished delivery owes no day-before text', !end.some((m) => m.order_id === orders[2]), end.map((m) => m.order_id));
  ok('    nor a cancelled one', !end.some((m) => m.order_id === orders[1]), end.map((m) => m.order_id));
}

/* ============ FIELD RELIABILITY SPRINT 1: THE PROMISE ACTUALLY SENT IS THE PROMISE STORED ============
 *
 * The sheet lets Lyle edit the words. Whatever window is IN the words when he taps I SENT IT is
 * the promise HSF holds; the generated range is never stored on its own say-so; a second I SENT IT
 * cannot overwrite a wider window with a narrower one; and he may say when it really went. These
 * run on the two stops above after the due-list checks, because the send endpoint records what
 * happened whatever state the stop is in now. */
console.log('\n== the window in the words sent is the window HSF holds ==');
{
  const twoHour = items.find((m) => m.order_id === orders[1]);
  const noWin = items.find((m) => m.order_id === orders[2]);
  const snapOf = (stopId) => DB_FILE ? sql(`SELECT range_start_min || '-' || range_end_min || '|' || sent_at
      FROM customer_message_snapshots WHERE route_stop_id = '${stopId}' ORDER BY sent_at DESC LIMIT 1`) : '';
  const commsOf = (stopId) => DB_FILE ? Number(sql(`SELECT COUNT(*) FROM communication_events
      WHERE route_stop_id = '${stopId}' AND type = 'DAY_BEFORE_SENT'`)) : -1;

  ok('20. the generated draft names a window', noWin && /between .+ and .+\./.test(noWin.suggested_text || ''),
     noWin && noWin.suggested_text);
  /* owner rule 2026-10-06: no title recorded -> first name, never a guessed Mr. */
  ok('    addressed by first name (no title recorded), never a guessed Mr.', noWin && /^Hi Promise, /.test(noWin.suggested_text || ''),
     noWin && noWin.suggested_text);
  /* Lyle widens it by hand to 7 to 3 before sending, and the client still carries the generated
     numbers: the words win. */
  const widened = String(noWin.suggested_text).replace(/between .+? and .+?\./, 'between 7:00 AM and 3:00 PM.');
  /* A moment between the route's approval and now: sent a little before it was recorded. */
  const approvedAt = DB_FILE ? sql(`SELECT r.approved_at FROM routes r JOIN route_stops s ON s.route_id = r.id
      WHERE s.id = '${noWin.route_stop_id}'`) : '';
  const tenMinAgo = new Date(Math.max(Date.now() - 10 * 60000,
    (Date.parse(approvedAt) || 0) + Math.floor((Date.now() - (Date.parse(approvedAt) || 0)) / 2))).toISOString();
  const r1 = await req('/api/operator/messages-due', { body: {
    order_id: noWin.order_id, type: 'DAY_BEFORE_SENT', route_stop_id: noWin.route_stop_id,
    body_text: widened, range_start_min: noWin.range_start_min, range_end_min: noWin.range_end_min,
    occurred_at: tenMinAgo } });
  eq('21. an edited text is recorded', r1.data && r1.data.recorded, true);
  eq('    and the window stored is the one in the words, not the generated one',
     r1.data && r1.data.window && (r1.data.window.start_min + '-' + r1.data.window.end_min + ' ' + r1.data.window.source),
     '420-900 SENT_TEXT');
  if (DB_FILE) {
    eq('    the snapshot holds 7 AM to 3 PM', snapOf(noWin.route_stop_id).split('|')[0], '420-900');
    eq('22. the sent time is when it went, not when it was recorded',
       snapOf(noWin.route_stop_id).split('|')[1], tenMinAgo);
    eq('    on the communication too', sql(`SELECT occurred_at FROM communication_events
       WHERE route_stop_id = '${noWin.route_stop_id}' AND type = 'DAY_BEFORE_SENT'`), tenMinAgo);
    eq('    and the sender is who was signed in', sql(`SELECT actor_id FROM communication_events
       WHERE route_stop_id = '${noWin.route_stop_id}' AND type = 'DAY_BEFORE_SENT'`), r1.data && r1.data.by);
  }

  /* A stale tab taps I SENT IT again with the plan's narrower generated text. */
  const r2 = await req('/api/operator/messages-due', { body: {
    order_id: noWin.order_id, type: 'DAY_BEFORE_SENT', route_stop_id: noWin.route_stop_id,
    body_text: noWin.suggested_text, range_start_min: noWin.range_start_min, range_end_min: noWin.range_end_min } });
  eq('23. a second I SENT IT for the same delivery is already recorded', r2.data && r2.data.already, true);
  if (DB_FILE) {
    eq('    and it cannot replace the wider window the customer really has',
       snapOf(noWin.route_stop_id).split('|')[0], '420-900');
    eq('    one communication, not two', commsOf(noWin.route_stop_id), 1);
  }

  /* Words with no window in them: nothing is recorded until Lyle says which window he gave. */
  const bare = 'Hi Mr. Customer, this is Lyle with High School Firewood. Lowell will text you tomorrow.';
  const r3 = await req('/api/operator/messages-due', { body: {
    order_id: twoHour.order_id, type: 'DAY_BEFORE_SENT', route_stop_id: twoHour.route_stop_id,
    body_text: bare, range_start_min: twoHour.range_start_min, range_end_min: twoHour.range_end_min } });
  eq('24. a text with no window is not recorded on the generated range', r3.status, 400);
  eq('    the answer asks which window was given', r3.data && r3.data.error && r3.data.error.window_needed, true);
  if (DB_FILE) eq('    and nothing was written', commsOf(twoHour.route_stop_id), 0);

  const future = await req('/api/operator/messages-due', { body: {
    order_id: twoHour.order_id, type: 'DAY_BEFORE_SENT', route_stop_id: twoHour.route_stop_id,
    body_text: bare, range_start_min: 600, range_end_min: 720, range_confirmed: true,
    occurred_at: new Date(Date.now() + 3600000).toISOString() } });
  eq('25. a sent time in the future is refused', future.status, 400);
  const ancient = await req('/api/operator/messages-due', { body: {
    order_id: twoHour.order_id, type: 'DAY_BEFORE_SENT', route_stop_id: twoHour.route_stop_id,
    body_text: bare, range_start_min: 600, range_end_min: 720, range_confirmed: true,
    occurred_at: '2001-01-01T12:00:00.000Z' } });
  eq('    and so is one before the order (or its approval) existed', ancient.status, 400);
  if (DB_FILE) eq('    neither wrote anything', commsOf(twoHour.route_stop_id), 0);

  const r4 = await req('/api/operator/messages-due', { body: {
    order_id: twoHour.order_id, type: 'DAY_BEFORE_SENT', route_stop_id: twoHour.route_stop_id,
    body_text: bare, range_start_min: 600, range_end_min: 720, range_confirmed: true } });
  eq('26. with the window Lyle confirmed, it is recorded', r4.data && r4.data.recorded, true);
  eq('    as the window he confirmed', r4.data && r4.data.window &&
     (r4.data.window.start_min + '-' + r4.data.window.end_min + ' ' + r4.data.window.source), '600-720 OPERATOR_CONFIRMED');
  if (DB_FILE) eq('    in the snapshot', snapOf(twoHour.route_stop_id).split('|')[0], '600-720');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
