/* ON TIME AT THE BARN (on-time-1, Operator 5.0H.166.0 / Driver 4.34.0 / hsf-driver-v111, migration 0118; owner 2026-11-06).
 *
 * Bray: "we need to make it so the drivers have to be more on time so we force them to do better. this needs to be saved
 * in and the software updated." Friday 11/6 Milo was told 2:00 PM at the barn, got there about 3:00, and three customers
 * were pushed late in their windows. Everything here runs against every migration in memory:
 *
 *   1. one driver-day judged: told time against the first barn tap; a day with no barn tap is NEVER late
 *   2. the customers a delay moves: planned arrival + the delay past the plan's barn start, against the window texted the
 *      night before (else the order's promise); past it = LATE with Lyle's update text, close to its end = TIGHT, no text
 *   3. TODAY on the business today (barnWatch + the real /api/operator/today handler on the test clock): nothing before the
 *      told time + 10; then "has not checked in" (said as such, a call); "I'm running late" from the phone (the real
 *      /api/driver/on-time) re-times the customers; a late check-in that has not left; gone once he leaves. One card,
 *      standing in for the not-left card on the same route and answering to its key, on Lyle's TODAY.
 *   4. the phone's two taps: RUNNING_LATE and GAP_REASON validated, his own route only, a replay is one row
 *   5. the scorecard: on time at the barn (scored, reliability), the last 30 days on the card, the "why" answers, and two
 *      15+ min late arrivals hold USE FIRST
 *
 *   node tests/backend/on-time.test.mjs */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday, businessMinutes, addDays } from '../../functions/_lib/business-date.mjs';
import { barnLateness, barnWatch, barnDays, barnSummary, customersAtRisk, windowOf, lateBarnCardWords, planStartMin,
  BARN_GRACE_MIN, ALERT_AFTER_MIN } from '../../functions/_lib/barn-on-time.mjs';
import { senderPhrase } from '../../functions/_lib/sender-identity.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestPost as onTimePost } from '../../functions/api/driver/on-time.js';
import { driverScorecard, driverMeasures, METRICS } from '../../functions/_lib/driver-scorecard.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 900) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* An instant at hh:mm on `date`, on the business clock (Eastern), whatever the machine's zone and the season. */
function eastern(date, hh, mm) {
  let t = Date.parse(date + 'T12:00:00Z');
  for (let i = 0; i < 3; i++) t += ((hh * 60 + mm) - businessMinutes(t)) * 60000;
  return t;
}
const iso = (t) => new Date(t).toISOString();
const TODAY = businessToday();
const TS = '2026-09-01T16:00:00.000Z';
const ADMIN = 'test-admin';
const MILO_TOKEN = 'tok_ontime_' + Math.random().toString(36).slice(2);
const OTHER_TOKEN = 'tok_ontime_other_' + Math.random().toString(36).slice(2);
const sha = (t) => createHash('sha256').update(t).digest('hex');

const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN, HSF_TEST_CONTROLS: '1' };

ins(raw, 'drivers', { id: 'drv_milo', display_name: 'Milo McBride', phone: '(555) 010-0141', active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
ins(raw, 'drivers', { id: 'drv_other', display_name: 'Owen Price', phone: '(555) 010-0142', active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
ins(raw, 'driver_devices', { id: 'dev_milo', driver_id: 'drv_milo', device_token_hash: sha(MILO_TOKEN), active: 1, created_at: TS });
ins(raw, 'driver_devices', { id: 'dev_other', driver_id: 'drv_other', device_token_hash: sha(OTHER_TOKEN), active: 1, created_at: TS });

let n = 0;
/* A sent day: the plan starts at the barn at 2:15 PM, so he is TOLD 2:00 PM (told-barn-time.mjs), frozen with the route. */
function day(id, driver, date, { start = '2:15 PM', told = '2:00 PM' } = {}) {
  ins(raw, 'routes', { id, route_date: date, driver_id: driver, status: 'APPROVED', version: 1, data_mode: 'PRODUCTION', load_count: 1,
    approved_at: TS, created_at: TS, updated_at: TS,
    planned_schedule_json: JSON.stringify({ starts_at_barn: start, told_barn_at: told, load_segments: [{ segment: 1, leaves_barn: '14:45' }] }) });
  ins(raw, 'driver_availability', { id: 'av_' + id, driver_id: driver, delivery_date: date, response: 'YES', created_at: TS, updated_at: TS });
}
function customer(rte, date, name, seq, arrive, win, extra = {}) {
  const oid = 'ord_' + rte + '_' + seq, sid = 'stp_' + rte + '_' + seq;
  ins(raw, 'orders', { id: oid, canonical_key: oid, customer_name: name, phone: '(555) 011-' + String(1000 + (++n)),
    address: (100 + n) + ' Invented Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
    requested_date: date, planned_date: date, order_status: 'ASSIGNED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS, ...extra });
  ins(raw, 'route_stops', { id: sid, route_id: rte, order_id: oid, stop_sequence: seq, status: 'PENDING', load_index: 1,
    planned_arrival_min: arrive, planned_departure_min: arrive + 55, created_at: TS, updated_at: TS });
  if (win) ins(raw, 'customer_message_snapshots', { communication_id: 'com_' + sid, order_id: oid, route_stop_id: sid, route_id: rte,
    route_version: 1, driver_id: 'drv_milo', driver_first_name: 'Milo', delivery_date: date, range_start_min: win[0], range_end_min: win[1],
    planned_arrival_min: arrive, sent_at: TS, created_at: TS });
  return sid;
}
const call = async (fn, path, { token = ADMIN, body = null, nowAt = null } = {}) => {
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  if (nowAt) headers['X-HSF-Test-Now'] = iso(nowAt);
  const res = await fn({ request: new Request('https://hsf.test' + path, { method: body ? 'POST' : 'GET', headers,
    body: body ? JSON.stringify(body) : undefined }), env, params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, body: j, data: (j && (j.data || j)) || null };
};

console.log('\n== 1. one driver-day: the told time against the first barn tap ==');
{
  const told = iso(eastern(TODAY, 14, 0));
  const row = (arrival, dep = null) => ({ route_date: TODAY, told_barn_at: told, departed_at: dep, shift_arrival_at: arrival, load_arrival_at: null });
  const milo = barnLateness(row(iso(eastern(TODAY, 15, 0))));
  eq('told 2:00 PM, at the barn 3:00 PM: 60 min late, not on time', [milo.judged, milo.minutes_late, milo.on_time], [true, 60, false]);
  eq('  at 2:04 PM: inside the ' + BARN_GRACE_MIN + '-minute grace, on time', [barnLateness(row(iso(eastern(TODAY, 14, 4)))).on_time,
    barnLateness(row(iso(eastern(TODAY, 14, 4)))).minutes_late], [true, 4]);
  eq('  at 1:50 PM: early is on time and 0 late', [barnLateness(row(iso(eastern(TODAY, 13, 50)))).minutes_late,
    barnLateness(row(iso(eastern(TODAY, 13, 50)))).early_minutes], [0, 10]);
  eq('  NO BARN TAP IS NOT LATE: not judged at all', [barnLateness(row(null)).judged, barnLateness(row(null)).why], [false, 'NO_BARN_TAP']);
  eq('  no told time: nothing to be late against', barnLateness({ route_date: TODAY, told_barn_at: null }).why, 'NO_TOLD_TIME');
  eq('  a tap after the truck left is not an arrival', barnLateness(row(iso(eastern(TODAY, 15, 0)), iso(eastern(TODAY, 14, 30)))).why, 'NO_BARN_TAP');
  eq('the plan start reads both clock shapes', [planStartMin('{"starts_at_barn":"2:15 PM"}'), planStartMin('{"starts_at_barn":"14:15"}'),
    planStartMin('{}')], [855, 855, null]);
}

console.log('\n== 2. the customers a delay moves, against the window each was texted ==');
{
  const stops = [
    { id: 's1', order_id: 'o1', customer_name: 'Silas McFarrow', planned_arrival_min: 900, snapshot: { range_start_min: 810, range_end_min: 930 } },
    { id: 's2', order_id: 'o2', customer_name: 'Karen Holt', planned_arrival_min: 990, snapshot: { range_start_min: 900, range_end_min: 1020 } },
    { id: 's3', order_id: 'o3', customer_name: 'Ruth Lowe', planned_arrival_min: 1065, snapshot: { range_start_min: 990, range_end_min: 1140 } },
    { id: 's4', order_id: 'o4', customer_name: 'Warrick Dean', planned_arrival_min: 1100, snapshot: null, time_commitment: null },
    { id: 's5', order_id: 'o5', customer_name: 'Pat Long', planned_arrival_min: 700, snapshot: { range_start_min: 600, range_end_min: 900 } }];
  const r = customersAtRisk(stops, { shift: 45, actor: 'OPERATOR' });
  eq('45 min of delay: two past their window, one close to its end, nobody else', r.map((c) => [c.name, c.level, c.minutes_over]),
    [['Silas McFarrow', 'LATE', 15], ['Karen Holt', 'LATE', 15], ['Ruth Lowe', 'TIGHT', 0]]);
  const j = r.find((c) => c.name === 'Silas McFarrow');
  eq('  Mr. McFarrow’s text is Lyle’s, with the time rounded up to five minutes', j.text,
    'Hi Mr. McFarrow, ' + senderPhrase('OPERATOR') + ' We’re running a little behind the window we gave you. Our current estimate is around 3:45 PM. ' +
    'I wanted to keep you updated, and I appreciate your patience.');
  ok('  no em dash, no sign-off', !/—/.test(j.text) && !/\bLyle\s*$/.test(j.text), j.text);
  eq('  a customer still inside their window gets no text', r.find((c) => c.level === 'TIGHT').text, null);
  eq('  no delay past the plan start: nobody moves', customersAtRisk(stops, { shift: 0 }).length, 0);
  eq('  the order’s own promise when no window was texted', windowOf({ commitment: 'before 3 PM', plannedArrival: 800 }),
    { start: 360, end: 900, basis: 'PROMISED_WINDOW' });
}

console.log('\n== 3. TODAY: nothing early, then no check-in, then "running late", then a late check-in ==');
const RTE = 'rte_milo';
day(RTE, 'drv_milo', TODAY);
const S1 = customer(RTE, TODAY, 'Silas McFarrow', 1, 900, [810, 930]);
customer(RTE, TODAY, 'Karen Holt', 2, 990, [900, 1020]);
customer(RTE, TODAY, 'Ruth Lowe', 3, 1065, [990, 1140]);
{
  eq('2:05 PM: inside the told time + ' + ALERT_AFTER_MIN + ', no card', (await barnWatch(db, { date: TODAY, nowMs: eastern(TODAY, 14, 5) })).length, 0);
  eq('  another day is never watched', (await barnWatch(db, { date: addDays(TODAY, 1), nowMs: eastern(TODAY, 15, 0) })).length, 0);
  const w = (await barnWatch(db, { date: TODAY, nowMs: eastern(TODAY, 14, 12) }))[0] || {};
  eq('2:12 PM, no barn tap: NO_CHECK_IN, 12 min past the told 2:00 PM', [w.state, w.minutes_late, w.told_clock], ['NO_CHECK_IN', 12, '2:00 PM']);
  eq('  the plan starts 2:15, so no customer has moved yet', [w.shift_minutes, w.customers.length], [0, 0]);
  const words = lateBarnCardWords(w);
  ok('  said as "no check-in from his phone yet, as far as HSF knows", never a verdict', /No barn check-in from his phone yet/.test(words.detail) &&
    /as far as HSF knows/.test(words.detail) && !/is late/.test(words.headline), words);
  eq('  and the action is a call', words.action, 'Call Milo.');

  /* The phone: "I'm running late", 40 minutes, at 2:20 PM. */
  const said = await call(onTimePost, '/api/driver/on-time', { token: MILO_TOKEN,
    body: { kind: 'RUNNING_LATE', date: TODAY, eta_minutes: 40, client_at: iso(Date.now()), write_key: 'late-1' } });
  eq('the phone says 40 minutes: recorded on his route', [said.status, said.data && said.data.recorded, said.data && said.data.route_id], [200, true, RTE]);
  const again = await call(onTimePost, '/api/driver/on-time', { token: MILO_TOKEN,
    body: { kind: 'RUNNING_LATE', date: TODAY, eta_minutes: 40, client_at: iso(Date.now()), write_key: 'late-1' } });
  eq('  the same tap replayed is the same row', [again.status, again.data.recorded,
    raw.prepare(`SELECT COUNT(*) AS n FROM driver_time_reports WHERE kind = 'RUNNING_LATE'`).get().n], [200, false, 1]);
  /* Place the report at 2:20 PM on the business clock, so the rest reads the same whatever the hour this runs. */
  raw.prepare(`UPDATE driver_time_reports SET client_at = ?, recorded_at = ?, expected_at = ? WHERE kind = 'RUNNING_LATE'`)
    .run(iso(eastern(TODAY, 14, 20)), iso(eastern(TODAY, 14, 20)), iso(eastern(TODAY, 15, 0)));
  const s = (await barnWatch(db, { date: TODAY, nowMs: eastern(TODAY, 14, 25), actor: 'OPERATOR' }))[0] || {};
  eq('2:25 PM: SAID_LATE, about 3:00 PM, 60 min late', [s.state, s.barn_at_clock, s.minutes_late, s.report && s.report.eta_minutes],
    ['SAID_LATE', '3:00 PM', 60, 40]);
  eq('  45 min past the plan’s 2:15 start moves every customer 45 min', s.shift_minutes, 45);
  eq('  two past their texted window, one close to the end', s.customers.map((c) => [c.name, c.level]),
    [['Silas McFarrow', 'LATE'], ['Karen Holt', 'LATE'], ['Ruth Lowe', 'TIGHT']]);
  ok('  each late one has its text ready', s.customers.filter((c) => c.level === 'LATE').every((c) => /^Hi M[rs]\. /.test(c.text || '')), s.customers);
  eq('  the words', lateBarnCardWords(s).headline, 'Milo McBride is running late to the barn');

  /* The real TODAY handler on the test clock. */
  const t = await call(todayGet, '/api/operator/today?date=' + TODAY, { nowAt: eastern(TODAY, 14, 25) });
  const cards = ((t.data && t.data.needs_you) || []).filter((x) => x.type === 'DRIVER_LATE_TO_BARN');
  eq('TODAY shows ONE late-to-the-barn card', cards.length, 1);
  const c = cards[0] || {};
  ok('  with the key a not-left push names, on Lyle’s list', (c.card_keys || []).includes('late:' + RTE) && c.owner === 'OPERATOR', c);
  eq('  carrying the customers and their texts', ((c.late_barn || {}).customers || []).length, 3);
  ok('  and it asks Lyle to text them; HSF sends nothing', /HSF does not send them/.test(c.recommended_action || ''), c.recommended_action);
  ok('  no second not-left card for the same route', !((t.data.needs_you || []).some((x) => x.type === 'ROUTE_NOT_STARTED' && x.route_id === RTE)), null);

  /* He checks in at 3:05 PM (the moisture meter at the barn). */
  ins(raw, 'shift_events', { id: 'sev_1', route_id: RTE, driver_id: 'drv_milo', route_date: TODAY, business_date: TODAY, event: 'BARN_ARRIVAL',
    occurred_at: iso(eastern(TODAY, 15, 5)), source: 'PHONE', time_basis: 'RECEIPT', evidence: 'CHECKLIST:MOISTURE_METER',
    client_key: 'k1', recorded_at: iso(eastern(TODAY, 15, 5)), data_mode: 'PRODUCTION', created_at: iso(eastern(TODAY, 15, 5)) });
  const a = (await barnWatch(db, { date: TODAY, nowMs: eastern(TODAY, 15, 10) }))[0] || {};
  eq('checked in 3:05 PM: ARRIVED_LATE, 65 min, the customers re-timed from the real arrival', [a.state, a.minutes_late, a.shift_minutes],
    ['ARRIVED_LATE', 65, 50]);
  eq('  "He has not left yet"', /checked in 3:05 PM\. He has not left yet\./.test(lateBarnCardWords(a).detail), true);
  ins(raw, 'route_departures', { route_id: RTE, driver_id: 'drv_milo', delivery_date: TODAY, departed_at: iso(eastern(TODAY, 15, 30)),
    created_at: iso(eastern(TODAY, 15, 30)) });
  eq('he leaves: the card is gone (the live promise cards take the customers from here)',
    (await barnWatch(db, { date: TODAY, nowMs: eastern(TODAY, 15, 35) })).length, 0);
}

console.log('\n== 4. the phone’s two taps: his own route only ==');
{
  const bad = await call(onTimePost, '/api/driver/on-time', { token: MILO_TOKEN, body: { kind: 'RUNNING_LATE', date: TODAY, eta_minutes: 0 } });
  eq('0 minutes is refused', bad.status, 400);
  const none = await call(onTimePost, '/api/driver/on-time', { token: OTHER_TOKEN, body: { kind: 'RUNNING_LATE', date: TODAY, eta_minutes: 20 } });
  eq('a driver with no route that day: refused, nothing written', none.status, 404);
  const gapOther = await call(onTimePost, '/api/driver/on-time', { token: OTHER_TOKEN,
    body: { kind: 'GAP_REASON', route_stop_id: S1, reason: 'FOOD', gap_minutes: 40, planned_drive_minutes: 12 } });
  eq('  a "why?" for a stop that is not his: refused', gapOther.status, 404);
  const badReason = await call(onTimePost, '/api/driver/on-time', { token: MILO_TOKEN, body: { kind: 'GAP_REASON', route_stop_id: S1, reason: 'NAP' } });
  eq('  a reason that is not one of the six: refused', badReason.status, 400);
  const g = await call(onTimePost, '/api/driver/on-time', { token: MILO_TOKEN,
    body: { kind: 'GAP_REASON', route_stop_id: S1, reason: 'traffic', gap_minutes: 38, planned_drive_minutes: 14 } });
  const g2 = await call(onTimePost, '/api/driver/on-time', { token: MILO_TOKEN,
    body: { kind: 'GAP_REASON', route_stop_id: S1, reason: 'FOOD', gap_minutes: 38, planned_drive_minutes: 14 } });
  eq('"why?" answered TRAFFIC: one row per stop, a second answer is not a second row', [g.status, g.data.recorded, g2.data.recorded,
    raw.prepare(`SELECT reason || ':' || gap_minutes || ':' || planned_drive_minutes AS r FROM driver_time_reports WHERE kind = 'GAP_REASON'`).all().map((x) => x.r)],
    [200, true, false, ['TRAFFIC:38:14']]);
  eq('  no token: refused', (await call(onTimePost, '/api/driver/on-time', { token: '', body: { kind: 'GAP_REASON' } })).status, 401);
}

console.log('\n== 5. the scorecard: on time at the barn, the last 30 days, the why ==');
{
  /* Three past days for Milo: 60 late, on time, and one with no barn tap (not counted); and 20 late a week before. */
  const D = [addDays(TODAY, -3), addDays(TODAY, -5), addDays(TODAY, -7), addDays(TODAY, -10)];
  const arrive = { [D[0]]: [15, 0], [D[1]]: [13, 58], [D[3]]: [14, 20] };
  D.forEach((d, i) => {
    day('rte_p' + i, 'drv_milo', d);
    const sid = customer('rte_p' + i, d, 'Past Customer' + i, 1, 900, null);
    raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE id = ?`).run(sid);
    if (arrive[d]) ins(raw, 'route_load_events', { id: 'le_p' + i, route_id: 'rte_p' + i, driver_id: 'drv_milo', delivery_date: d, load_index: 1,
      event: 'LOAD_STARTED', created_at: iso(eastern(d, ...arrive[d])), client_created_at: iso(eastern(d, ...arrive[d])) });
  });
  const days = (await barnDays(db, { from: addDays(TODAY, -29), to: TODAY })).filter((x) => x.driver_id === 'drv_milo' && x.route_date < TODAY);
  eq('four past days: 60 late, on time, no tap, 20 late', D.map((d) => { const x = days.find((y) => y.route_date === d) || {};
    return x.judged ? x.minutes_late : x.why; }), [60, 0, 'NO_BARN_TAP', 20]);
  eq('  the told time came from the route as sent', [...new Set(days.map((x) => x.told_source))], ['ROUTE_FROZEN']);
  const sum = barnSummary(days.concat((await barnDays(db, { from: TODAY, to: TODAY })).filter((x) => x.driver_id === 'drv_milo')));
  eq('  summed: 1 on time of 4 judged (today 65 late), average 36, worst 65; the no-tap day is not counted', [sum.on_time, sum.judged,
    sum.avg_minutes_late, sum.worst_minutes_late, sum.no_tap_days], [1, 4, 36, 65, 1]);
  eq('  and the "why" answers are counted', sum.gap_reasons, { TRAFFIC: 1 });

  const sc = await driverScorecard(db, { window: '30d', now: eastern(TODAY, 18, 0) });
  const card = sc.drivers.find((d) => d.driver_id === 'drv_milo');
  const m = card.metrics.barn_on_time;
  eq('the card: "On time at the barn" 25% (1 of 4), a reliability measure', [m.display, m.category, m.n], ['25% (1 of 4)', 'reliability', 4]);
  eq('  scored when 5+ days back it (here 4: low evidence, shown not scored)', [m.low_evidence, m.scored], [true, false]);
  eq('  the last 30 days on the card', card.key_numbers.find((k) => k.key === 'barn_30d').display, '25%, avg 36 min late');
  eq('  in words, with the worst', card.info.barn_30d.display, 'On time 1 of 4 days, average 36 min late (worst 65 min)');
  eq('  his reasons for long drives', card.info.gap_reasons.display, '1 traffic');
  ok('  a scored measure of the ranking (reliability)', METRICS.barn_on_time.scored && METRICS.barn_on_time.category === 'reliability', METRICS.barn_on_time);
  ok('  three 15+ min late arrivals hold USE FIRST (a flag, never a cut)', card.flags.some((f) => /3 barn arrivals 15\+ min late/.test(f)), card.flags);

  /* Pure: with 5 judged days it is scored, and two 15+ late days are the flag. */
  const five = [0, 0, 2, 20, 40].map((late, i) => ({ route_date: addDays(TODAY, -i - 1), judged: true, minutes_late: late, on_time: late <= BARN_GRACE_MIN, gaps: [] }));
  const meas = driverMeasures({ id: 'x', name: 'X Y', stops: [], loads: [], days: [], avail: [], noShows: [], routes: [], today: TODAY,
    barnDaysIn: five, barnDays30: five });
  eq('  5 judged days: 60% on time, scorable evidence', [meas.metrics.barn_on_time.display, meas.metrics.barn_on_time.low_evidence], ['60% (3 of 5)', false]);
  eq('  two 15+ late days: the flag', meas.flags, ['2 barn arrivals 15+ min late']);
  const clean = driverMeasures({ id: 'x', name: 'X Y', stops: [], loads: [], days: [], avail: [], noShows: [], routes: [], today: TODAY });
  eq('  no barn days: Unknown with why, never 0%', [clean.metrics.barn_on_time.unknown, clean.info.barn_30d.display], [true, 'No barn day to judge yet']);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
