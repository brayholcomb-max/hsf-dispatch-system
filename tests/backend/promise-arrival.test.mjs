/* A TOLD ARRIVAL WINDOW IS KEPT BY THE ARRIVAL (promise-arrival-1, production Sat 2026-10-24 6:39 AM).
 *
 * Customers are texted "Lowell will be your driver, arriving between 1:00 and 3:30 PM". The day-of promise check
 * measured the forecast FINISH against the end of that window, so Lyle's phone buzzed URGENT "Brett: projected to miss
 * the promised window by 24 min" for a driver forecast to ARRIVE 3:44 inside 1:45-4:15 (a 55-minute stack, done 4:39),
 * and called Brandi "4 min to spare" arriving 2:56 inside 1:00-3:30. Both promises were being kept.
 *
 * The real numbers from that morning, as pure functions and through the event engine on the real schema:
 *   Brett   arrive 3:44, finish 4:39, told 1:45-4:15  -> 31 min to spare on arrival: NORMAL (no miss, not tight)
 *   Brandi  arrive 2:56, finish 3:26, told 1:00-3:30  -> 34 min to spare: NORMAL (not tight at 15, nor at the code's 30)
 *   a stop arriving 4:20 against a window ending 4:15 -> 5 min over: a projected MISS, said as "arrive after"
 * The thresholds are the existing PROMISE_POLICY (attention <= 30, push <= 20, urgent <= 5, miss < 0); nothing new.
 * The customer's own window (time_commitment, "not after" = finished by) keeps finish semantics.
 *
 *   node tests/backend/promise-arrival.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { dayBeforePromiseSlack, closeSlack, worseSlack, rawLevel, nextLevel, levelWords, customerUpdateDraft,
  PROMISE_POLICY, MEASURES } from '../../functions/_lib/promise-risk.mjs';
import { evaluatePromiseRisk } from '../../functions/_lib/operator-events.mjs';
import { notificationFor } from '../../functions/_lib/notify-target.mjs';
import { businessToday } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const M = (h, m = 0) => h * 60 + m;

/* The two 10/24 stops, as the approved plan froze them (planned arrival + service). */
const brett = { planned_arrival_min: M(15, 44), planned_departure_min: M(16, 39) };      // 55-minute stack
const brandi = { planned_arrival_min: M(14, 56), planned_departure_min: M(15, 26) };     // 30 minutes
const toldBrett = { range_start_min: M(13, 45), range_end_min: M(16, 15), commitment: null };
const toldBrandi = { range_start_min: M(13), range_end_min: M(15, 30), commitment: null };

console.log('\n== 1. the 10/24 numbers, pure ==');
{
  const b = dayBeforePromiseSlack(brett, M(15, 44), toldBrett);
  eq('Brett: measured on ARRIVAL', b.measures, MEASURES.ARRIVAL);
  eq('  4:15 - 3:44 = 31 minutes to spare', b.slack, 31);
  eq('  the finish is reported, not judged (4:39)', b.forecast_finish, M(16, 39));
  eq('  NORMAL: no miss, not tight', rawLevel(b.slack), 'NORMAL');
  const n = dayBeforePromiseSlack(brandi, M(14, 56), toldBrandi);
  eq('Brandi: 3:30 - 2:56 = 34 minutes to spare', n.slack, 34);
  eq('  NORMAL', rawLevel(n.slack), 'NORMAL');
  ok('  not tight at a 15-minute line either', n.slack > 15, n.slack);
  ok('  the code keeps its one policy (attention at 30, push at 20)', PROMISE_POLICY.ATTENTION_AT_MIN === 30 &&
     PROMISE_POLICY.PUSH_AT_MIN === 20 && PROMISE_POLICY.URGENT_AT_MIN === 5, PROMISE_POLICY);
  const late = dayBeforePromiseSlack(brett, M(16, 20), toldBrett);
  eq('arriving 4:20 against a window ending 4:15 is a MISS by 5', [rawLevel(late.slack), late.slack], ['MISS', -5]);
  eq('  said as an arrival', levelWords('MISS', late.measures), 'Projected to arrive after the window');
  eq('  5 minutes over is watched, not texted (the existing CUSTOMER_UPDATE_OVER_MIN)',
     customerUpdateDraft({ customerName: 'Brett Hall', forecastArrivalMin: M(16, 20), minutesOver: 5 }).reason, 'WATCHING');
  const tight = dayBeforePromiseSlack(brett, M(16, 2), toldBrett);
  eq('arriving 4:02 (13 to spare) is tight: PUSH, as before', rawLevel(tight.slack), 'PUSH');
  eq('  "arriving very close to the end of the window"', levelWords('PUSH', tight.measures), 'Arriving very close to the end of the window');
}

console.log('\n== 2. the old FINISH path is gone for the texted window ==');
{
  /* The URGENT came from a snapshot that carried the customer's own commitment: the text was then treated as a
     done-by. Same stop, same window, a commitment on file: still the arrival. */
  const withOwn = { ...toldBrett, commitment: '12:00pm-6:00pm' };
  const b = dayBeforePromiseSlack(brett, M(15, 44), withOwn);
  eq('a texted window built from the customer’s own window is still an arrival window', [b.measures, b.slack], ['ARRIVAL', 31]);
  ok('  (the old rule gave 4:15 - 4:39 = -24, the URGENT "miss by 24 min")', b.slack !== -24, b.slack);
  const own = closeSlack({ ...brett, time_commitment: '12:00pm-6:00pm' }, M(15, 44));
  /* planner-fit-1 (owner 2026-10-24 night): a customer's own WIDE window (the website's day-long availability,
     6 hours or more) is kept by the arrival too; an appointment-sized window or a done-by keeps the finish. */
  eq('the customer’s own wide window (12-6) is judged on the arrival (planner-fit-1)', [own.measures, own.slack], ['ARRIVAL', M(18) - M(15, 44)]);
  const appt = closeSlack({ ...brett, time_commitment: '3:00pm-5:00pm' }, M(15, 44));
  eq('  an appointment-sized window (3-5) is still judged on the finish', [appt.measures, appt.slack], ['FINISH', M(17) - M(16, 39)]);
  const by = closeSlack({ ...brett, time_commitment: 'before 5:00pm' }, M(15, 44));
  eq('  a done-by ("before 5") is still judged on the finish', [by.measures, by.slack], ['FINISH', M(17) - M(16, 39)]);
  eq('  and the closer of the two speaks for the stop: the texted window, 31', worseSlack(own, b).slack, 31);
  const ownTight = closeSlack({ ...brett, time_commitment: '1:00pm-4:30pm' }, M(15, 44));
  eq('a customer who said "done by 4:30" and a 4:39 finish is a finish miss (a real done-by)',
     [ownTight.measures, rawLevel(ownTight.slack), levelWords('MISS', ownTight.measures)],
     ['FINISH', 'MISS', 'Projected to finish after the window']);
}

console.log('\n== 3. through the event engine, on the real schema ==');
const { raw, db } = freshDb();
const today = businessToday();
const nowIso = () => new Date().toISOString();
for (const [stopId, start, end] of [['stp_brett', M(13, 45), M(16, 15)], ['stp_brandi', M(13), M(15, 30)]]) {
  ins(raw, 'customer_message_snapshots', { communication_id: 'com_' + stopId, order_id: 'ord_' + stopId, route_stop_id: stopId,
    delivery_date: today, range_start_min: start, range_end_min: end, planned_arrival_min: null,
    commitment: '12:00pm-6:00pm', sent_at: nowIso(), created_at: nowIso() });
}
const live = (brettArrival, brandiArrival) => ({ is_delivery_day: true, drivers: [
  { driver_id: 'drv_brett', driver_name: 'Lowell Test', projection_is_stale: false, stops: [
    { route_stop_id: 'stp_brett', order_id: 'ord_stp_brett', name: 'Brett Hall', status: 'PENDING', promise: '12:00pm-6:00pm',
      projected_arrival_min: brettArrival, ...brett }] },
  { driver_id: 'drv_brandi', driver_name: 'Warrick Test', projection_is_stale: false, stops: [
    { route_stop_id: 'stp_brandi', order_id: 'ord_stp_brandi', name: 'Brandi Lane', status: 'PENDING', promise: '12:00pm-6:00pm',
      projected_arrival_min: brandiArrival, ...brandi }] }] });
const active = () => raw.prepare(`SELECT subject_id, level, summary, push_category FROM operator_events
                                   WHERE source = 'PROMISE_RISK' AND resolved_at IS NULL ORDER BY subject_id`).all();
{
  const r = await evaluatePromiseRisk(db, { date: today, live: live(M(15, 44), M(14, 56)), now: nowIso(), actor: 'OPERATOR' });
  eq('the 10/24 morning raises nothing: no card, no URGENT, no buzz', r.risks.length, 0);
  eq('  and no active alert row', active().length, 0);

  const r2 = await evaluatePromiseRisk(db, { date: today, live: live(M(16, 20), M(14, 56)), now: nowIso(), actor: 'OPERATOR' });
  const b = r2.risks.find((x) => x.route_stop_id === 'stp_brett');
  eq('Brett forecast to arrive 4:20 is a projected MISS', b && b.level, 'MISS');
  eq('  measured on arrival', b && b.measures, 'ARRIVAL');
  eq('  the alert says "arrive"', active().map((x) => x.summary), ['Brett: projected to arrive after the window by 5 min']);
  eq('  Brandi still raises nothing', r2.risks.filter((x) => x.route_stop_id === 'stp_brandi').length, 0);
  const ev = { ...active()[0], source: 'PROMISE_RISK', event_type: 'PROJECTED_PROMISE_MISS', push_category: 'PROMISE_MISS' };
  const push = notificationFor(ev, { today, who: 'Mr. Hall' });
  eq('  the push body says arrive', push.body, 'The driver is on track to arrive after their window. Tap to text them.');
  ok('  and never "miss the promised time"', !/promised time/.test(push.body + push.title), push);
  const tightEv = { ...ev, summary: 'Brandi: arriving very close to the end of the window (13 min to spare)', push_category: 'PROMISE_TIGHT' };
  ok('  a tight push says arrive too', /arrive near the end of their window/.test(notificationFor(tightEv, { today, who: 'Brandi' }).body));
  const finishEv = { ...ev, summary: 'Pat: projected to finish after the window by 9 min' };
  ok('  a done-by miss says finish', /finish after their window/.test(notificationFor(finishEv, { today, who: 'Pat' }).body));
  const finny = { ...ev, summary: 'Finnegan: projected to arrive after the window by 9 min' };
  ok('  a customer named Finnegan is not a "finish"', /arrive after their window/.test(notificationFor(finny, { today, who: 'Finnegan' }).body));

  const r3 = await evaluatePromiseRisk(db, { date: today, live: live(M(15, 44), M(14, 56)), now: nowIso(), actor: 'OPERATOR' });
  const eased = r3.risks.map((x) => x.level);
  /* Hysteresis is unchanged: a level eases only once clearly better (31 - 5 = 26 reads ATTENTION). ATTENTION with no
     update to send is not a TODAY card and never buzzes (today.js, DP1). */
  eq('recovering to 3:44 eases the MISS (hysteresis): ATTENTION at most, no buzz category', [eased, active().map((x) => x.push_category)],
     [['ATTENTION'], [null]]);
  eq('  nextLevel from MISS at 36 minutes is calm', nextLevel('MISS', 36), 'NORMAL');
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
