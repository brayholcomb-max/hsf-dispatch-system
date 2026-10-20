/* DRIVER STATISTICS AND PROFIT (driver-stats-1, owner 2026-10-20).
 *
 * "Record statistics automatically, so I can rank which drivers are better and make sound profit calls." Drivers enter nothing
 * extra. GET /api/operator/driver-stats runs here against the real schema in memory, on a seeded fixture with two drivers whose
 * every event, payment and pay record is known, and each figure is held to the number worked out by hand below:
 *
 *   Ana  9/12: three stops (on time by window, on time by the night-before range though late by the window, late), a 50-minute
 *        load of 2.5 JE, a pay record of 300 min ($80 + $5 adjustment), a five-star review dated after the delivery (+$5 bonus),
 *        an older review that is NOT counted, a referral bonus ($30), a long-distance fee ($40), an UNPAID customer.
 *        9/19: one delivery completed off the app (no taps, no payment method, no finished day): hours UNKNOWN, so profit per
 *        hour is from 9/12 alone and says so.
 *   Ben  9/12: paid from the told barn time (group text 7:30 AM) to FINISH DAY 12:30 PM = 300 min = $80; an ARRIVED-only arrival,
 *        a 1-minute stop set aside as implausible, an early arrival, a short cash payment, a make-good against one delivery,
 *        an arrived-but-never-finished stop, a barn count of 400 against 420; a GO-inferred load (no loading time).
 *        9/19: said YES, then NO the evening before (a late drop). 9/26: an approved route, not one tap (a possible no-show).
 *
 * Also: the UNKNOWN cases say why; the rank and its formula; profit by day; it writes nothing; bad dates are refused; and FINISH
 * DAY's planned-against-actual recorder writes only what is finished.
 */
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestGet as statsGet } from '../../functions/api/operator/driver-stats.js';
import { recordRouteActuals } from '../../functions/api/operator/plan-actuals.js';
import { DEFAULT_PACKAGES } from '../../functions/_lib/standards.mjs';
import { judgeArrival, seasonStart, windowsFor } from '../../functions/_lib/driver-stats.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TS = '2026-09-01T16:00:00.000Z';
const ADMIN = 'test-admin';
const D1 = '2026-09-12', D2 = '2026-09-19', D3 = '2026-09-26';
const Z = (date, hhmm) => date + 'T' + hhmm + ':00.000Z';      // September in Georgia is UTC-4: 13:00Z is 9:00 AM

const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN };
const get = async (path, token = ADMIN) => {
  const res = await statsGet({ request: new Request('https://hsf.test' + path,
    { headers: token ? { Authorization: 'Bearer ' + token } : {} }), env, params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: (j && (j.data || j)) || null };
};

ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: JSON.stringify(DEFAULT_PACKAGES), created_at: TS });
for (const [id, name, phone] of [['drv_ana', 'Ana Stats', '(555) 010-0101'], ['drv_ben', 'Ben Stats', '(555) 010-0102']]) {
  ins(raw, 'drivers', { id, display_name: name, phone, active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
}
const route = (id, driver, date, extra = {}) => ins(raw, 'routes', { id, route_date: date, driver_id: driver, status: 'APPROVED',
  data_mode: 'PRODUCTION', version: 2, approved_at: TS, created_at: TS, updated_at: TS, ...extra });
const order = (id, name, extra = {}) => ins(raw, 'orders', { id, canonical_key: id, customer_name: name, phone: '(555) 011-0' + id.slice(-3),
  address: id.slice(-3) + ' Invented Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
  requested_date: D1, order_status: 'COMPLETED', created_at: TS, updated_at: TS, ...extra });
const snap = JSON.stringify({ items: [{ package: 'JUNIOR', quantity: 1 }], service: 'STACKED', items_summary: '1x Junior' });
const stop = (id, rte, ord, seq, extra = {}) => ins(raw, 'route_stops', { id, route_id: rte, order_id: ord, stop_sequence: seq,
  status: 'COMPLETE', standards_rev: 1, load_index: 1, load_je: 1, version: 1, operational_snapshot_json: snap,
  finalized_amount_cents: 29500, created_at: TS, updated_at: TS, ...extra });
let evn = 0;
const ev = (stopId, type, at) => ins(raw, 'completion_events', { event_id: 'ev_' + (++evn), route_stop_id: stopId, event_type: type,
  client_created_at: at, server_received_at: at });
const pay = (stopId, method, cents) => ins(raw, 'payment_status', { route_stop_id: stopId, method, verified_amount_cents: cents, updated_at: TS });
const load = (rte, driver, date, event, at, extra = {}) => ins(raw, 'route_load_events', { id: 'le_' + (++evn), route_id: rte, driver_id: driver,
  delivery_date: date, load_index: 1, event, created_at: at, client_created_at: at, ...extra });

/* ===================================================================== ANA, 9/12 */
route('rte_a1', 'drv_ana', D1);
order('ord_a1', 'ZZ Alpha', { time_commitment: '8:00am-10:00am', preferred_driver_id: 'drv_ana' });
order('ord_a2', 'ZZ Bravo Fee', { time_commitment: 'before 10:00am', distance_state: 'FEE_ACCEPTED', distance_fee_cents: 4000 });
order('ord_a3', 'ZZ Chester', { package: 'SOPHOMORE', time_commitment: '9:00am-11:00am' });
stop('stp_a1', 'rte_a1', 'ord_a1', 1);
stop('stp_a2', 'rte_a1', 'ord_a2', 2, { finalized_amount_cents: 33500 });
stop('stp_a3', 'rte_a1', 'ord_a3', 3, { finalized_amount_cents: 15000, load_je: 0.5,
  operational_snapshot_json: JSON.stringify({ items: [{ package: 'SOPHOMORE', quantity: 1 }], service: 'STACKED' }) });
ev('stp_a1', 'STARTED_DRIVING', Z(D1, '12:30')); ev('stp_a1', 'PARKED', Z(D1, '13:00')); ev('stp_a1', 'COMPLETE', Z(D1, '13:40'));
ev('stp_a2', 'PARKED', Z(D1, '14:30')); ev('stp_a2', 'COMPLETE', Z(D1, '15:20'));
ev('stp_a3', 'PARKED', Z(D1, '16:00')); ev('stp_a3', 'COMPLETE', Z(D1, '16:30'));
pay('stp_a1', 'CASH', 29500); pay('stp_a2', 'ZELLE', 33500); pay('stp_a3', 'UNPAID', null);
/* The night-before text told Bravo 10:00-11:00: arriving 10:30 is on time, though the order's "before 10" window would say late. */
ins(raw, 'customer_message_snapshots', { communication_id: 'cm_a2', order_id: 'ord_a2', route_stop_id: 'stp_a2', route_id: 'rte_a1',
  delivery_date: D1, range_start_min: 600, range_end_min: 660, sent_at: Z('2026-09-11', '22:00'), created_at: TS });
load('rte_a1', 'drv_ana', D1, 'LOAD_STARTED', Z(D1, '11:00'), { planned_je: 2.5 });
load('rte_a1', 'drv_ana', D1, 'LOAD_CONFIRMED', Z(D1, '11:50'), { planned_je: 2.5 });
/* Pay record: 300 minutes, $80 base, $5 adjustment. */
ins(raw, 'employee_work', { id: 'wrk_a1', driver_id: 'drv_ana', work_date: D1, minutes: 300, source: 'APP_DERIVED', route_id: 'rte_a1',
  evidence: 'OBSERVED', entered_by: 'FINISH_DAY', created_at: TS, updated_at: TS });
ins(raw, 'employee_compensation', { id: 'cmp_a1', driver_id: 'drv_ana', work_id: 'wrk_a1', work_date: D1, minutes: 300, hourly_cents: 1600,
  base_cents: 8000, adjustment_cents: 500, adjustment_reason: 'stayed to help load', owed_cents: 8500, source: 'SYSTEM_DERIVED',
  entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
/* Reviews: a confident five-star dated after the delivery (and its $5), and one older than the delivery (not about it). */
ins(raw, 'review_events', { id: 'rv1', reviewer_name: 'Alpha', normalized_name: 'alpha', rating: 5, review_date: '2026-09-14',
  review_date_basis: 'REAL', imported_at: TS });
ins(raw, 'review_matches', { id: 'rm1', review_event_id: 'rv1', order_id: 'ord_a1', route_stop_id: 'stp_a1', driver_id: 'drv_ana',
  status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: TS });
ins(raw, 'driver_bonuses', { id: 'bn1', driver_id: 'drv_ana', review_match_id: 'rm1', amount_cents: 500, status: 'EARNED', created_at: TS });
ins(raw, 'review_events', { id: 'rv2', reviewer_name: 'Chester', normalized_name: 'chester', rating: 5, review_date: '2026-09-01',
  review_date_basis: 'REAL', imported_at: TS });
ins(raw, 'review_matches', { id: 'rm2', review_event_id: 'rv2', order_id: 'ord_a3', route_stop_id: 'stp_a3', driver_id: 'drv_ana',
  status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: TS });
/* Ana referred Alpha: $30, on the delivered day. */
ins(raw, 'driver_referral_bonuses', { id: 'rfb1', order_id: 'ord_a1', driver_id: 'drv_ana', amount_cents: 3000, delivered_date: D1,
  status: 'EARNED', created_at: TS });

/* ===================================================================== ANA, 9/19: off the app */
route('rte_a2', 'drv_ana', D2);
order('ord_a4', 'ZZ Delta', { requested_date: D2 });
stop('stp_a4', 'rte_a2', 'ord_a4', 1);
ins(raw, 'driver_availability', { id: 'av_a1', driver_id: 'drv_ana', delivery_date: D1, response: 'YES', created_at: TS, updated_at: TS });
ins(raw, 'driver_availability', { id: 'av_a2', driver_id: 'drv_ana', delivery_date: D2, response: 'YES', created_at: TS, updated_at: TS });

/* ===================================================================== BEN, 9/12 */
route('rte_b1', 'drv_ben', D1, { barn_events_json: JSON.stringify([{ load_index: 1, count: 'COUNT', count_target_pieces: 420 }]) });
order('ord_b1', 'ZZ Echo');
order('ord_b2', 'ZZ Foxtrot', { time_commitment: 'after 10:30am' });
order('ord_b3', 'ZZ Golf', { time_commitment: '11:00am-12:00pm' });
order('ord_b4', 'ZZ Hotel Open', { order_status: 'ASSIGNED' });
stop('stp_b1', 'rte_b1', 'ord_b1', 1);
stop('stp_b2', 'rte_b1', 'ord_b2', 2);
stop('stp_b3', 'rte_b1', 'ord_b3', 3);
stop('stp_b4', 'rte_b1', 'ord_b4', 4, { status: 'PENDING' });
ev('stp_b1', 'ARRIVED', Z(D1, '13:15')); ev('stp_b1', 'COMPLETE', Z(D1, '13:35'));
ev('stp_b2', 'PARKED', Z(D1, '14:00')); ev('stp_b2', 'COMPLETE', Z(D1, '14:01'));
ev('stp_b3', 'PARKED', Z(D1, '15:30')); ev('stp_b3', 'COMPLETE', Z(D1, '16:00'));
ev('stp_b4', 'ARRIVED', Z(D1, '16:10'));
pay('stp_b1', 'CASH', 25000); pay('stp_b2', 'VENMO', 29500); pay('stp_b3', 'CASH', 29500);
ins(raw, 'service_recovery', { id: 'sr1', original_order_id: 'ord_b2', original_date: D1, reason: 'short a few sticks', entered_by: 'bray',
  created_at: TS, updated_at: TS });
load('rte_b1', 'drv_ben', D1, 'LOAD_STARTED', Z(D1, '12:00'), { note: 'Recorded from GO: a one-load day has no separate load step' });
load('rte_b1', 'drv_ben', D1, 'LOAD_COUNTED', Z(D1, '11:55'), { counted_pieces: 400 });
ins(raw, 'route_departures', { id: 'dep_b1', route_id: 'rte_b1', driver_id: 'drv_ben', delivery_date: D1, departed_at: Z(D1, '12:00'),
  created_at: TS, updated_at: TS });
ins(raw, 'route_day_close', { route_id: 'rte_b1', driver_id: 'drv_ben', delivery_date: D1, return_kind: 'BARN', return_at: Z(D1, '16:30'),
  closed_at: Z(D1, '16:30'), received_at: Z(D1, '16:30'), closed_by: 'drv_ben', recorded_late: 0, created_at: TS });
ins(raw, 'day_packets', { id: 'pk1', delivery_date: D1, kind: 'DRIVER_GROUP', plan_version: 1, fingerprint: 'fp1', text: 'x',
  generated_at: Z('2026-09-11', '23:00'), status: 'SENT', sent_at: Z('2026-09-11', '23:00'), sent_by: 'bray',
  sent_text: 'Drivers.\nBen: at the barn 7:30 AM, out 8:00 AM.', data_mode: 'PRODUCTION' });
ins(raw, 'driver_availability', { id: 'av_b1', driver_id: 'drv_ben', delivery_date: D1, response: 'YES', created_at: TS, updated_at: TS });
/* 9/19: YES on the 15th, NO the evening before (8 PM in Georgia on the 18th): a late drop. */
ins(raw, 'driver_availability', { id: 'av_b2', driver_id: 'drv_ben', delivery_date: D2, response: 'NO', created_at: TS, updated_at: TS });
ins(raw, 'audit_log', { id: 'al1', actor_type: 'OPERATOR', action: 'AVAILABILITY_YES', entity_type: 'availability', entity_id: 'drv_ben',
  after_json: JSON.stringify({ date: D2, response: 'YES' }), created_at: '2026-09-15T14:00:00.000Z' });
ins(raw, 'audit_log', { id: 'al2', actor_type: 'DRIVER', action: 'OUTREACH_ANSWER_NO', entity_type: 'driver', entity_id: 'drv_ben',
  after_json: JSON.stringify({ date: D2, answer: 'NO' }), created_at: '2026-09-19T00:00:00.000Z' });
/* 9/26: said YES, had an approved route, and not one tap. */
ins(raw, 'driver_availability', { id: 'av_b3', driver_id: 'drv_ben', delivery_date: D3, response: 'YES', created_at: TS, updated_at: TS });
route('rte_b3', 'drv_ben', D3);
order('ord_b5', 'ZZ India', { requested_date: D3, order_status: 'ASSIGNED' });
stop('stp_b5', 'rte_b3', 'ord_b5', 1, { status: 'PENDING' });
/* Noise that must never count: a canceled route (9/19) and a practice route (9/26). */
route('rte_x', 'drv_ben', D2, { status: 'CANCELED' });
order('ord_x', 'ZZ Canceled Route');
stop('stp_x', 'rte_x', 'ord_x', 1);
ins(raw, 'practice_sessions', { id: 'prs_1', started_at: TS });
route('rte_p', 'drv_ana', D3, { practice_session_id: 'prs_1' });
order('ord_p', 'ZZ Practice', { practice_session_id: 'prs_1', data_mode: 'PRACTICE' });
stop('stp_p', 'rte_p', 'ord_p', 1);

const NOW = Date.parse('2026-10-01T16:00:00.000Z');
const changesBefore = Number(raw.prepare('SELECT total_changes() AS n').get().n);

console.log('\n== the answer ==');
const r = await get('/api/operator/driver-stats?from=2026-09-01&to=2026-09-30');
eq('it answers', r.status, 200);
const W = r.data && r.data.windows && r.data.windows[0];
eq('one window for a range', [r.data.windows.length, W.key, W.from, W.to], [1, 'RANGE', '2026-09-01', '2026-09-30']);
const A = W.drivers.find((d) => d.driver_id === 'drv_ana'), B = W.drivers.find((d) => d.driver_id === 'drv_ben');
ok('both drivers are there, and no one else', A && B && W.drivers.length === 2, W.drivers.map((d) => d.driver_name));
const fa = A.figures, fb = B.figures;
eq('it states the wood assumption and the formula', [r.data.assumptions.wood_cents_per_je, /average of those places/.test(r.data.rank_formula)], [8800, true]);

console.log('\n== volume ==');
eq('Ana: 4 deliveries, 3.5 JE, 2 days', [fa.deliveries.value, fa.je_delivered.value, fa.days_worked.value], [4, 3.5, 2]);
eq('Ben: 3 deliveries (the open stop, the canceled route and practice do not count), 3 JE, 1 day',
  [fb.deliveries.value, fb.je_delivered.value, fb.days_worked.value], [3, 3, 1]);

console.log('\n== hours and money ==');
eq('Ana: 5 h paid (the pay record), and 9/19 is named as unknown', [fa.paid_hours.value, /2026-09-19/.test(fa.paid_hours.note || '')], [5, true]);
eq('Ben: 5 h from the told 7:30 AM to FINISH DAY 12:30 PM', fb.paid_hours.value, 5);
eq('Ana revenue: $295 + $335 + $150 + $295 (the unpaid customer still owed it)', fa.revenue.value, 107500);
eq('Ben revenue: 3 x $295', fb.revenue.value, 88500);
eq('Ana fees kept: the $40 long-distance fee', fa.fees_kept.value, 4000);
eq('Ana labor: $80 base + $5 adjustment, from the 9/12 record only', [fa.labor.value, /From 1 of 2 days/.test(fa.labor.note || '')], [8500, true]);
eq('Ben labor: 300 min x $16/h', fb.labor.value, 8000);
eq('Ana incentives: $5 review + $30 referral', fa.incentives.value, 3500);
eq('Ana labor %: $85 / $780', fa.labor_pct.value, 10.9);
eq('Ana revenue per hour: $780 / 5 h', fa.revenue_per_hour.value, 15600);
eq('Ana gross profit (est.): $780 - 2.5 JE x $88 - $85 - $35 = $440', [fa.gross_profit.value, fa.gross_profit.estimate], [44000, true]);
eq('Ana profit per hour: $88/h', fa.profit_per_hour.value, 8800);
eq('Ben gross profit: $885 - $264 - $80 = $541; $108.20/h', [fb.gross_profit.value, fb.profit_per_hour.value], [54100, 10820]);
eq('Ben wood estimate: 3 JE x $88', fb.wood_estimate.value, 26400);

console.log('\n== time ==');
eq('Ana minutes per stop: 40, 50, 30 -> median 40 (3 timed)', [fa.minutes_per_stop.value, fa.minutes_per_stop.n], [40, 3]);
eq('Ben: 20 (ARRIVED stands in for PARKED) and 30; the 1-minute stop set aside', [fb.minutes_per_stop.value, fb.minutes_per_stop.n, fb.minutes_per_stop.set_aside], [25, 2, 1]);
eq('Ana loading: 50 min / 2.5 JE = 20 min per JE', fa.loading_minutes_per_je.value, 20);
ok('Ben loading is UNKNOWN (a GO-inferred start is not loading), with why', fb.loading_minutes_per_je.unknown && /LOAD STARTED/.test(fb.loading_minutes_per_je.why), fb.loading_minutes_per_je);
eq('Ana drive: STARTED DRIVING 8:30 -> parked 9:00 = 30 min', [fa.drive_minutes.value, fa.drive_minutes.n], [30, 1]);
ok('Ben drive minutes UNKNOWN, with why', fb.drive_minutes.unknown && /STARTED DRIVING/.test(fb.drive_minutes.why), fb.drive_minutes);

console.log('\n== on time ==');
eq('Ana: 2 of 3 judged (the range beat the window for Bravo; Chester late); the off-app stop not judged',
  [fa.on_time_pct.value, fa.on_time_pct.on_time, fa.on_time_pct.judged, fa.on_time_pct.by_range, fa.on_time_pct.late, fa.on_time_pct.not_judged], [67, 2, 3, 1, 1, 1]);
eq('Ben: Foxtrot came early (10:00 for "after 10:30"), Golf on time, Echo had no promise', [fb.on_time_pct.value, fb.on_time_pct.early, fb.on_time_pct.not_judged], [50, 1, 1]);
eq('judgeArrival: no promise is not judged', judgeArrival({ arrivalAt: Z(D1, '13:00'), routeDate: D1 }).why, 'NO_PROMISE');
eq('judgeArrival: an arrival stamped on another day is not judged', judgeArrival({ arrivalAt: Z('2026-09-13', '13:00'), routeDate: D1, commitment: '8:00am-10:00am' }).why, 'ARRIVAL_NOT_ON_THE_DAY');

console.log('\n== problems ==');
eq('Ana: 1 undocumented (completed off the app)', [fa.undocumented.value, fa.undocumented.off_app], [1, 1]);
eq('Ana payment problems: UNPAID + no method recorded', [fa.payment_problems.value, fa.payment_problems.unpaid, fa.payment_problems.method_missing, fa.payment_problems.short], [2, 1, 1, 0]);
eq('Ben: 1 unfinished (arrived, never completed)', fb.unfinished.value, 1);
eq('Ben: 0 undocumented (an ARRIVED tap is an arrival)', fb.undocumented.value, 0);
eq('Ben payment problems: $250 cash of $295 is short', [fb.payment_problems.value, fb.payment_problems.short], [1, 1]);
eq('Ben count variance: 400 counted of 420 = 4.8% off', [fb.count_variance.value, fb.count_variance.n], [4.8, 1]);
ok('Ana count variance UNKNOWN (no COUNT load), with why', fa.count_variance.unknown && /COUNT/.test(fa.count_variance.why), fa.count_variance);
eq('Ben: one make-good against his delivery', fb.customer_issues.value, 1);
eq('Ana reviews: 1 of 4 deliveries (the older review is not counted)', [fa.reviews_per_delivery.value, fa.reviews_per_delivery.five_star, fa.reviews_per_delivery.older_than_delivery], [0.25, 1, 1]);
eq('Ben reviews: 0 / 3', fb.reviews_per_delivery.value, 0);

console.log('\n== reliability ==');
eq('Ana: said YES twice, kept both', [fa.reliability.said_yes, fa.reliability.dropped, fa.reliability.value], [2, 0, 100]);
eq('Ben: YES on 3 days, dropped 9/19 the evening before (late), a possible no-show on 9/26',
  [fb.reliability.said_yes, fb.reliability.dropped, fb.reliability.late_drops, fb.reliability.possible_no_shows, fb.reliability.no_show_days, fb.reliability.value],
  [3, 1, 1, 1, [D3], 33]);

console.log('\n== the rank ==');
eq('problems per delivery: Ana 3/4, Ben 5/3', [A.raw.problems, B.raw.problems], [3, 5]);
eq('places: Ben first on profit/h; Ana first on on-time, reviews and problems',
  [A.places, B.places], [{ profit_per_hour: 2, on_time_pct: 1, reviews_per_delivery: 1, problems_per_delivery: 1 },
    { profit_per_hour: 1, on_time_pct: 2, reviews_per_delivery: 2, problems_per_delivery: 2 }]);
eq('scores: Ana (2x2+1+1+1)/5 = 1.4, Ben (1x2+2+2+2)/5 = 1.6; Ana ranks first', [A.score, B.score, A.rank, B.rank, W.drivers[0].driver_id], [1.4, 1.6, 1, 2, 'drv_ana']);
ok('the rank says how it was reached', /Average place 1.4/.test(A.rank_words), A.rank_words);
eq('the headline numbers', A.headline, ['profit_per_hour', 'on_time_pct', 'reviews_per_delivery', 'deliveries']);

console.log('\n== a short window: too few to rank, and UNKNOWN hours ==');
{
  const s = await get('/api/operator/driver-stats?from=' + D2 + '&to=' + D2);
  const a = s.data.windows[0].drivers.find((d) => d.driver_id === 'drv_ana');
  ok('Ana on 9/19 alone: not ranked (1 of 3 deliveries)', a && a.rank === null && /Not ranked/.test(a.rank_words), a && a.rank_words);
  ok('  paid hours UNKNOWN, and why', a.figures.paid_hours.unknown && /never finished/.test(a.figures.paid_hours.why), a.figures.paid_hours);
  ok('  profit per hour UNKNOWN, never $0', a.figures.profit_per_hour.unknown && a.figures.profit_per_hour.value === null, a.figures.profit_per_hour);
  ok('  minutes per stop UNKNOWN (no taps), with why', a.figures.minutes_per_stop.unknown && /arrival/.test(a.figures.minutes_per_stop.why), a.figures.minutes_per_stop);
  ok('  on time UNKNOWN, with why', a.figures.on_time_pct.unknown && /NO_ARRIVAL/.test(a.figures.on_time_pct.why), a.figures.on_time_pct);
  ok('  reviews per delivery UNKNOWN: no review dated in these days has reached HSF (never a confident 0)',
    a.figures.reviews_per_delivery.unknown && /pasted/.test(a.figures.reviews_per_delivery.why), a.figures.reviews_per_delivery);
  ok('  Ben appears for his late drop', !!s.data.windows[0].drivers.find((d) => d.driver_id === 'drv_ben'));
}

console.log('\n== profit by day ==');
const days = r.data.days;
eq('two days with work, newest first (9/26 had nothing done)', days.map((d) => d.date), [D2, D1]);
const d1 = days.find((d) => d.date === D1), d2 = days.find((d) => d.date === D2);
eq('9/12: revenue $1,665, wood 5.5 JE = $484, labor $165, fees $40, incentives $35',
  [d1.revenue.value, d1.wood_estimate.value, d1.labor.value, d1.fees_kept.value, d1.incentives.value], [166500, 48400, 16500, 4000, 3500]);
eq('9/12: estimated profit $981, margin 59%', [d1.profit.value, d1.margin.value, d1.profit.estimate], [98100, 59, true]);
eq('9/12: drivers named', d1.drivers.sort(), ['Ana', 'Ben']);
ok('9/19: labor and profit UNKNOWN, naming Ana', d2.labor.unknown && d2.profit.unknown && /Ana/.test(d2.profit.why), d2);
eq('9/19: revenue still known', d2.revenue.value, 29500);

console.log('\n== it writes nothing, and refuses what it cannot answer ==');
eq('not one row changed', Number(raw.prepare('SELECT total_changes() AS n').get().n) - changesBefore, 0);
eq('a bad date is refused', (await get('/api/operator/driver-stats?from=09-01')).status, 400);
eq('from after to is refused', (await get('/api/operator/driver-stats?from=2026-09-30&to=2026-09-01')).status, 400);
eq('no token, no answer', (await get('/api/operator/driver-stats', null)).status, 401);
{
  const s = await get('/api/operator/driver-stats');
  eq('no dates: this season and the last 30 days', s.data.windows.map((w) => w.key), ['SEASON', 'LAST_30_DAYS']);
}
eq('the season starts August 1 and holds January', [seasonStart('2026-10-20'), seasonStart('2027-01-10'), seasonStart('2026-07-31')],
  ['2026-08-01', '2026-08-01', '2025-08-01']);
eq('the last 30 days are 30 days', windowsFor({ now: NOW })[1].from, '2026-09-02');

console.log('\n== FINISH DAY records planned against actual, only what is finished ==');
{
  const before = Number(raw.prepare(`SELECT COUNT(*) AS n FROM plan_actuals`).get().n);
  const a = await recordRouteActuals(db, 'rte_a1');
  const rows = raw.prepare(`SELECT scope, route_stop_id, actual FROM plan_actuals WHERE route_id = 'rte_a1' ORDER BY scope, route_stop_id`).all();
  ok('Ana’s route: three stops, the load and the day', a.recorded >= 5 && rows.filter((x) => x.scope === 'STOP').length === 3 &&
    rows.some((x) => x.scope === 'LOAD') && rows.some((x) => x.scope === 'DAY'), rows);
  eq('  a stop’s actual is PARKED to COMPLETE', rows.find((x) => x.route_stop_id === 'stp_a1').actual, 40);
  await recordRouteActuals(db, 'rte_b1');
  const bRows = raw.prepare(`SELECT scope, route_stop_id FROM plan_actuals WHERE route_id = 'rte_b1'`).all();
  ok('Ben’s open stop and his day are NOT written (they could never get their actual later)',
    !bRows.some((x) => x.route_stop_id === 'stp_b4') && !bRows.some((x) => x.scope === 'DAY') && bRows.some((x) => x.route_stop_id === 'stp_b3'), bRows);
  const n1 = Number(raw.prepare(`SELECT COUNT(*) AS n FROM plan_actuals`).get().n);
  await recordRouteActuals(db, 'rte_a1');
  eq('recording again adds nothing', Number(raw.prepare(`SELECT COUNT(*) AS n FROM plan_actuals`).get().n), n1);
  ok('and nobody else’s route was touched', raw.prepare(`SELECT COUNT(*) AS n FROM plan_actuals WHERE route_id NOT IN ('rte_a1','rte_b1')`).get().n === 0 && n1 > before);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
