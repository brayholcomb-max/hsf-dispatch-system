/* THE DRIVER SCORECARD (driver-scorecard-1, Operator 5.0H.158.0; owner 2026-11-01).
 *
 * "Who to use first, and who might not be worth the seat", always current, by the production analysis's definitions
 * (~/Downloads/HSF_DRIVER_SCORECARD_2026-11-01.md section 5). Two parts:
 *
 * PART 1, THE REAL SCHEMA. GET /api/operator/driver-scorecard runs against every migration in memory on a fixture whose every
 * tap, payment, pay record, review and answer is known. Three established drivers (3 days each) form the cohort, so each
 * scored measure is min-max normalised across them and held to a hand-worked number:
 *
 *   Warrick Carter  9 Juniors, 40 clean min each (planner 55: 0.73x), loads of 3 JE in 39 min (3 believable loads: LOW), 240
 *                paid min a day from pay records whose notes say told barn time / barn arrival / nothing; 6 of 9 customers
 *                reviewed (one of them an imported review with NO rating, which counts as five stars); YES 5 of 6 (a seed
 *                PENDING on 8/15 left out); 9 of 9 on time and recorded cleanly; a FULFILLED make-good (not a complaint).
 *   Owen Price   6 Juniors, 60 clean min (1.09x); hours DERIVED from his barn-arrival tap to FINISH DAY, 180 min a day, and
 *                labelled so; 3 of 6 reviewed (+1 waiting for a match); YES 5 of 5; a fourth approved day with not one tap
 *                (a possible no-show).
 *   Mason Reed   9 Juniors, 80 clean min (1.45x on 9 stops), 480 paid min a day, late every time, a stop arrived at and
 *                never finished each day, no reviews, YES 3 of 7, and an OPEN complaint.
 *   -> Warrick USE FIRST (97.0), Owen USE (73.5, held by the possible no-show), Mason WATCH (0, with what would settle it).
 *   Luke Patterson (2 stops): DEVELOP. Eli Brooks (NO every weekend, injury note): OUT. Noah Hill (inactive): greyed.
 *
 * PART 2, PRODUCTION'S OWN NUMBERS. The analysis's per-driver measures (tests/fixtures/driver-scorecard-production-2026-11-01.json,
 * metrics only) go through the same normalising, composite and tier code: every composite within 0.6 of the analysis's,
 * the same order, and the same tier for every driver.
 *
 * Also: weights (saved through Settings, refused out of range), windows, the planner hint and suggested crew, auth, read-only.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestGet as scorecardGet } from '../../functions/api/operator/driver-scorecard.js';
import { onRequestPost as settingsPost, onRequestGet as settingsGet } from '../../functions/api/operator/settings.js';
import { DEFAULT_PACKAGES } from '../../functions/_lib/standards.mjs';
import { driverScorecard, scoreCohort, rawMetric, cleanOnsite, cleanWeights, MIN_EVIDENCE, TIERS, DEFAULT_WEIGHTS, plannerPreference }
  from '../../functions/_lib/driver-scorecard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const near = (l, a, b, tol = 0.15) => ok(l + '  got=' + JSON.stringify(a), a !== null && a !== undefined && Math.abs(a - b) <= tol, { expected: b });

const TS = '2026-09-01T16:00:00.000Z';
const ADMIN = 'test-admin';
const NOW = Date.parse('2026-10-20T16:00:00.000Z');          // Tuesday 10/20, noon in Georgia
const D1 = '2026-10-03', D2 = '2026-10-10', D3 = '2026-10-11', D4 = '2026-10-04', DL = '2026-09-12', DE = '2026-10-17';
const Z = (date, hhmm) => date + 'T' + hhmm + ':00.000Z';      // October in Georgia is UTC-4: 13:00Z is 9:00 AM
const plus = (iso, min) => new Date(Date.parse(iso) + min * 60000).toISOString();

const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN };
const call = async (fn, path, { token = ADMIN, body = null } = {}) => {
  const res = await fn({ request: new Request('https://hsf.test' + path, { method: body ? 'POST' : 'GET',
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined }), env, params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: (j && (j.data || j)) || null };
};

ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: JSON.stringify(DEFAULT_PACKAGES), created_at: TS });
[['drv_warrick', 'Warrick Carter', 1], ['drv_owen', 'Owen Price', 1], ['drv_mason', 'Mason Reed', 1], ['drv_luke', 'Luke Patterson', 1],
  ['drv_eli', 'Eli Brooks', 1], ['drv_noah', 'Noah Hill', 0]].forEach(([id, name, active], i) => ins(raw, 'drivers', { id, display_name: name,
  phone: '(555) 010-01' + String(10 + i), active, role: 'DRIVER', created_at: TS, updated_at: TS }));

let n = 0;
const route = (id, driver, date) => ins(raw, 'routes', { id, route_date: date, driver_id: driver, status: 'APPROVED', data_mode: 'PRODUCTION',
  version: 2, approved_at: TS, created_at: TS, updated_at: TS });
const order = (id, extra = {}) => ins(raw, 'orders', { id, canonical_key: id, customer_name: 'Customer ' + id.slice(4), phone: '(555) 011-' + String(1000 + (++n)),
  address: (100 + n) + ' Invented Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
  requested_date: D1, order_status: 'COMPLETED', created_at: TS, updated_at: TS, ...extra });
const snap = JSON.stringify({ items: [{ package: 'JUNIOR', quantity: 1 }], service: 'STACKED', items_summary: '1x Junior' });
const stop = (id, rte, ord, seq, extra = {}) => ins(raw, 'route_stops', { id, route_id: rte, order_id: ord, stop_sequence: seq, status: 'COMPLETE',
  standards_rev: 1, load_index: 1, load_je: 1, version: 1, operational_snapshot_json: snap, finalized_amount_cents: 29500,
  created_at: TS, updated_at: TS, ...extra });
const ev = (stopId, type, at) => ins(raw, 'completion_events', { event_id: 'ev_' + (++n), route_stop_id: stopId, event_type: type,
  client_created_at: at, server_received_at: at });
const pay = (stopId) => ins(raw, 'payment_status', { route_stop_id: stopId, method: 'CASH', verified_amount_cents: 29500, updated_at: TS });
const load = (rte, driver, date, event, at, je) => ins(raw, 'route_load_events', { id: 'le_' + (++n), route_id: rte, driver_id: driver,
  delivery_date: date, load_index: 1, event, created_at: at, client_created_at: at, planned_je: je });
const work = (driver, date, rte, minutes, notes = null) => {
  const w = 'wrk_' + (++n);
  ins(raw, 'employee_work', { id: w, driver_id: driver, work_date: date, minutes, source: 'APP_DERIVED', route_id: rte, evidence: 'OBSERVED',
    entered_by: 'FINISH_DAY', notes, created_at: TS, updated_at: TS });
  ins(raw, 'employee_compensation', { id: 'cmp_' + n, driver_id: driver, work_id: w, work_date: date, minutes, hourly_cents: 1600,
    base_cents: Math.round(minutes / 60 * 1600), adjustment_cents: 0, owed_cents: Math.round(minutes / 60 * 1600), source: 'SYSTEM_DERIVED',
    entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
};
const review = (orderId, stopId, driver, { rating = 5, date = '2026-10-15', status = 'MATCHED', confidence = 'OPERATOR_CONFIRMED' } = {}) => {
  const id = 'rv_' + (++n);
  ins(raw, 'review_events', { id, reviewer_name: 'R' + n, normalized_name: 'r' + n, rating, review_date: date, review_date_basis: date ? 'REAL' : null,
    imported_at: TS });
  ins(raw, 'review_matches', { id: 'rm_' + n, review_event_id: id, order_id: orderId, route_stop_id: stopId, driver_id: driver,
    status, confidence, created_at: TS });
};
const avail = (driver, date, response, extra = {}) => ins(raw, 'driver_availability', { id: 'av_' + (++n), driver_id: driver, delivery_date: date,
  response, created_at: TS, updated_at: TS, ...extra });

/* One delivery day of Juniors: `onsite` clean minutes each, one load of all of them in `loadMin`. */
function day(driver, tag, date, { onsite, loadMin, window, times = ['13:00', '14:30', '16:00'], unfinished = false }) {
  const rte = 'rte_' + tag;
  route(rte, driver, date);
  const out = [];
  times.forEach((t, i) => {
    const o = 'ord_' + tag + i, s = 'stp_' + tag + i;
    order(o, { requested_date: date, time_commitment: window });
    stop(s, rte, o, i + 1);
    ev(s, 'STARTED_DRIVING', plus(Z(date, t), -20)); ev(s, 'PARKED', Z(date, t)); ev(s, 'COMPLETE', plus(Z(date, t), onsite));
    pay(s);
    out.push({ o, s });
  });
  if (unfinished) {
    order('ord_' + tag + 'u', { requested_date: date, order_status: 'ASSIGNED' });
    stop('stp_' + tag + 'u', rte, 'ord_' + tag + 'u', 9, { status: 'PENDING' });
    ev('stp_' + tag + 'u', 'ARRIVED', Z(date, '20:00'));
  }
  load(rte, driver, date, 'LOAD_STARTED', Z(date, '12:00'), times.length);
  load(rte, driver, date, 'LOAD_CONFIRMED', plus(Z(date, '12:00'), loadMin), times.length);
  return { rte, stops: out };
}

/* ===================================================================== WARRICK CARTER */
const w = [day('drv_warrick', 'w1', D1, { onsite: 40, loadMin: 39, window: '8:00am-6:00pm' }),
  day('drv_warrick', 'w2', D2, { onsite: 40, loadMin: 39, window: '8:00am-6:00pm' }),
  day('drv_warrick', 'w3', D3, { onsite: 40, loadMin: 39, window: '8:00am-6:00pm' })];
work('drv_warrick', D1, 'rte_w1', 240, 'PAY START: TOLD BARN TIME 7:00 AM (the driver group text you sent)');
work('drv_warrick', D2, 'rte_w2', 240, 'PAY START: BARN ARRIVAL (no told time)');
work('drv_warrick', D3, 'rte_w3', 240, null);
for (const x of [w[0].stops[0], w[0].stops[1], w[1].stops[0], w[1].stops[2], w[2].stops[1]]) review(x.o, x.s, 'drv_warrick');
/* An imported (sheet) review: no rating, no date. It counts, and it counts as five stars. */
review(w[2].stops[2].o, w[2].stops[2].s, 'drv_warrick', { rating: null, date: null, confidence: 'PHONE_EXACT' });
for (const d of [D1, D2, D3, '2026-09-26', '2026-09-27']) avail('drv_warrick', d, 'YES');
avail('drv_warrick', '2026-10-17', 'NO');
avail('drv_warrick', '2026-08-15', 'PENDING');                                 // a seed row, not an ask
for (const [rte, dt] of [['rte_w1', D1], ['rte_w2', D2], ['rte_w3', D3]]) {
  ins(raw, 'route_downloads', { id: 'dl_' + rte, route_id: rte, route_version: 2, driver_id: 'drv_warrick', downloaded_at: Z(dt, '03:00') });
}
ins(raw, 'driver_push_subscriptions', { id: 'ps1', driver_id: 'drv_warrick', endpoint: 'https://push.invalid/will', p256dh: 'k', auth: 'a',
  active: 1, created_at: TS, updated_at: TS });
ins(raw, 'trucks', { id: 'trk_warrick', driver_id: 'drv_warrick', name: 'Truck', make: 'Ford', model: 'F-150', year: '2016', capacity_juniors: 3,
  capacity_evidence: 'ESTIMATED', evidence_note: 'owner estimate', entered_by: 'OPERATOR', entered_at: TS, active: 1, created_at: TS, updated_at: TS });
ins(raw, 'service_recovery', { id: 'sr_w', original_order_id: w[0].stops[0].o, original_date: D1, reason: 'a few sticks short', status: 'FULFILLED',
  entered_by: 'bray', created_at: TS, updated_at: TS });

/* ===================================================================== OWEN PRICE: hours from the barn-arrival tap */
for (const [tag, date] of [['o1', D1], ['o2', D2], ['o3', D3]]) {
  day('drv_owen', tag, date, { onsite: 60, loadMin: 40, window: '8:00am-6:00pm', times: ['13:00', '15:00'] });
  ins(raw, 'shift_events', { id: 'se_' + tag, route_id: 'rte_' + tag, driver_id: 'drv_owen', route_date: date, business_date: date, event: 'BARN_ARRIVAL',
    occurred_at: Z(date, '11:30'), source: 'PHONE', time_basis: 'PHONE', evidence: 'TAP', client_key: 'ck_' + tag, recorded_at: Z(date, '11:30'),
    created_at: Z(date, '11:30') });
  ins(raw, 'route_day_close', { route_id: 'rte_' + tag, driver_id: 'drv_owen', delivery_date: date, return_kind: 'BARN', return_at: Z(date, '14:30'),
    closed_at: Z(date, '14:30'), received_at: Z(date, '14:30'), closed_by: 'drv_owen', recorded_late: 0, created_at: TS });
  avail('drv_owen', date, 'YES');
}
review('ord_o10', 'stp_o10', 'drv_owen'); review('ord_o21', 'stp_o21', 'drv_owen'); review('ord_o30', 'stp_o30', 'drv_owen');
review('ord_o31', 'stp_o31', 'drv_owen', { status: 'NEEDS_REVIEW', confidence: 'HOUSEHOLD_AND_NAME' });   // pending, not counted
/* 10/4: YES, an approved route, and not one tap: a possible no-show. */
avail('drv_owen', D4, 'YES'); avail('drv_owen', '2026-09-27', 'YES');
route('rte_o4', 'drv_owen', D4); order('ord_o4', { requested_date: D4, order_status: 'ASSIGNED' }); stop('stp_o4', 'rte_o4', 'ord_o4', 1, { status: 'PENDING' });

/* ===================================================================== MASON REED */
for (const [tag, date] of [['m1', D1], ['m2', D2], ['m3', D3]]) {
  day('drv_mason', tag, date, { onsite: 80, loadMin: 78, window: '8:00am-9:00am', times: ['15:00', '16:30', '18:00'], unfinished: true });
  work('drv_mason', date, 'rte_' + tag, 480);
  avail('drv_mason', date, 'YES');
}
for (const d of ['2026-09-26', '2026-09-27', '2026-10-04', '2026-10-17']) avail('drv_mason', d, 'PENDING', { asked_at: TS });
ins(raw, 'service_recovery', { id: 'sr_m', original_order_id: 'ord_m20', original_date: D2, reason: 'customer reported a problem at check-in',
  status: 'SCHEDULED', entered_by: 'bray', created_at: TS, updated_at: TS });

/* ===================================================================== LUKE, ELI, NOAH */
day('drv_luke', 'l1', DL, { onsite: 50, loadMin: 30, window: '8:00am-6:00pm', times: ['13:00', '15:00'] });
day('drv_eli', 'e1', DE, { onsite: 45, loadMin: 40, window: '8:00am-6:00pm', times: ['13:00', '14:00', '15:00', '16:00', '17:00'] });
for (const d of ['2026-10-24', '2026-10-25', '2026-10-31', '2026-11-01', '2026-11-07', '2026-11-08']) {
  avail('drv_eli', d, 'NO', { note: 'Broken ankle, out until January (owner 10/11). Do not text or plan.' });
}
day('drv_noah', 'n1', D1, { onsite: 45, loadMin: 40, window: '8:00am-6:00pm', times: ['13:00'] });

/* ===================================================================== NEXT SATURDAY: who said YES */
avail('drv_mason', '2026-10-24', 'YES', { requested_start: '09:00', estimated_end: '15:00', end_is_hard: 1, end_basis: 'STATED' });
avail('drv_warrick', '2026-10-24', 'YES');
avail('drv_owen', '2026-10-24', 'YES');

/* ===================================================================== PART 1: THE ANSWER */
const before = raw.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
const sc = await driverScorecard(db, { window: 'season', now: NOW });
const by = Object.fromEntries(sc.drivers.map((d) => [d.driver_id, d]));
const W = by.drv_warrick, O = by.drv_owen, M = by.drv_mason, L = by.drv_luke, E = by.drv_eli, N = by.drv_noah;
const s = (c, k) => c.metrics[k].score;

eq('the window is this season', [sc.window.key, sc.window.from, sc.window.to], ['season', '2026-08-01', '2026-10-20']);
eq('every driver on the roster is on the page, by full name', sc.drivers.map((d) => d.full_name).sort(),
  ['Eli Brooks', 'Luke Patterson', 'Mason Reed', 'Noah Hill', 'Owen Price', 'Warrick Carter']);
eq('the cohort: active drivers with 5+ stops', [...sc.cohort].sort(), ['drv_mason', 'drv_owen', 'drv_warrick']);

console.log('\n== speed ==');
eq('clean on-site: 3 + 15 x JE to 90 + 90 x JE minutes, on the day',
  [cleanOnsite({ je: 1, date: D1, parked_at: Z(D1, '13:00'), complete_last_at: Z(D1, '13:10') }).why,
    cleanOnsite({ je: 1, date: D1, parked_at: Z(D1, '13:00'), complete_last_at: Z(D1, '16:01') }).why,
    cleanOnsite({ je: 1, date: D1, parked_at: Z(D1, '13:00'), complete_last_at: Z('2026-10-04', '13:30') }).why,
    cleanOnsite({ je: 1, date: D1, parked_at: Z(D1, '13:00'), complete_last_at: Z(D1, '13:40') }).ok],
  ['TOO_SHORT', 'LIKELY_LEFT_OPEN', 'CLOSED_ON_LATER_DAY', true]);
eq('actual vs plan (median, planner 55 min): Warrick 0.73x, Owen 1.09x, Mason 1.45x',
  [W.metrics.actual_vs_planned.value, O.metrics.actual_vs_planned.value, M.metrics.actual_vs_planned.value], [0.73, 1.09, 1.45]);
eq('  normalised, lower is better: 100, 50, 0', [s(W, 'actual_vs_planned'), s(O, 'actual_vs_planned'), s(M, 'actual_vs_planned')], [100, 50, 0]);
eq('on site per Junior: 40, 60, 80 min -> 100, 50, 0',
  [W.metrics.onsite_min_per_je.value, O.metrics.onsite_min_per_je.value, M.metrics.onsite_min_per_je.value, s(W, 'onsite_min_per_je'), s(O, 'onsite_min_per_je'), s(M, 'onsite_min_per_je')],
  [40, 60, 80, 100, 50, 0]);
eq('JE per paid hour: 9/12 = 0.75, 6/9 = 0.67, 9/24 = 0.38',
  [W.metrics.je_per_paid_hour.value, O.metrics.je_per_paid_hour.value, M.metrics.je_per_paid_hour.value], [0.75, 0.67, 0.38]);
near('  Owen normalised (0.67 - 0.38) / 0.37 = 78.4', s(O, 'je_per_paid_hour'), 78.4);
eq('barn loading: 3 believable loads each is LOW EVIDENCE, shown and never scored',
  [W.metrics.barn_min_per_je.value, W.metrics.barn_min_per_je.n, W.metrics.barn_min_per_je.low_evidence, W.metrics.barn_min_per_je.scored], [13, 3, true, false]);
near('Owen speed (50 + 50 + 78.4) / 3', O.categories.speed.score, 59.5);

console.log('\n== pay hours, labelled ==');
eq('Warrick: hours from the pay records, each day labelled by its PAY START note', W.info.paid_hours.note,
  'Hours from: told barn time 1 day, barn arrival tap 1 day, pay record 1 day.');
eq('Owen: no told time, so his barn-arrival tap to FINISH DAY: 3 h a day, labelled', [O.info.paid_hours.value, O.info.paid_hours.note],
  [9, 'Hours from: barn arrival tap 3 days.']);

console.log('\n== reviews ==');
eq('Warrick: 6 of 9 mature customers reviewed, the unrated imported one counted as five stars',
  [W.metrics.review_rate.value, W.metrics.five_star_rate.value, W.info.review_count.value, W.info.review_count.five_star], [0.67, 0.67, 6, 6]);
eq('Owen: 3 of 6, with 1 waiting for a match (shown, not counted)', [O.metrics.review_rate.value, O.info.pending_reviews.value], [0.5, 1]);
ok('  the pending match is in the display', /\+1 waiting for a match/.test(O.metrics.review_rate.display), O.metrics.review_rate.display);
near('  normalised: Owen 0.5 / 0.67 = 74.6', s(O, 'review_rate'), 74.6);
eq('five-star rate is shown, not scored', W.metrics.five_star_rate.scored, false);

console.log('\n== reliability ==');
eq('YES rate: Warrick 5 of 6 (the 8/15 seed left out), Owen 5 of 5, Mason 3 of 7',
  [W.metrics.yes_rate.display, O.metrics.yes_rate.display, M.metrics.yes_rate.display], ['83% (5 of 6)', '100% (5 of 5)', '43% (3 of 7)']);
eq('clean recording: Warrick 9 of 9, Owen 6 of 7 (the untapped stop fails), Mason 9 of 12 (3 left open)',
  [W.metrics.clean_recording.display, O.metrics.clean_recording.display, M.metrics.clean_recording.display], ['100% (9 of 9)', '86% (6 of 7)', '75% (9 of 12)']);
eq('on time (early is not late): 9 of 9, 6 of 6, 0 of 9', [W.metrics.on_time.value, O.metrics.on_time.value, M.metrics.on_time.value], [1, 1, 0]);
near('Warrick reliability (70.2 + 100 + 100) / 3', W.categories.reliability.score, 90.1);
near('Owen reliability (100 + 44 + 100) / 3', O.categories.reliability.score, 81.3);
eq('answer rate, kept YES and route downloads are shown, never scored',
  ['response_rate', 'kept_word', 'not_downloaded_rate'].map((k) => W.metrics[k].scored), [false, false, false]);
ok('  answer rate says why it reads high', /leaves no row/.test(W.metrics.response_rate.note), W.metrics.response_rate);

console.log('\n== economics ==');
eq('profit per paid hour (est.): Warrick (2655 - 792 wood - 192 pay - 30 reviews) / 12 h = $136.75/h', W.metrics.contribution_per_paid_hour.value, 13675);
eq('  Owen (1770 - 528 - 144 - 15) / 9 h = $120.33/h', O.metrics.contribution_per_paid_hour.value, 12033);
eq('  Mason (2655 - 792 - 384) / 24 h = $61.63/h', M.metrics.contribution_per_paid_hour.value, 6163);
near('  Owen normalised (12033 - 6163) / 7512 = 78.1', s(O, 'contribution_per_paid_hour'), 78.1);
eq('Warrick: revenue $2,655; pay cost $192 + 6 x $5 = $222', [W.info.revenue.value, W.info.pay_cost.value], [265500, 22200]);
eq('Warrick: revenue per paid hour and pay per JE shown, not scored',
  [W.metrics.revenue_per_paid_hour.value, W.metrics.cost_per_je.value, W.metrics.revenue_per_paid_hour.scored], [22125, 2467, false]);

console.log('\n== shown, not scored ==');
eq('Warrick: truck 3 JE (2016 Ford F-150, estimated)', W.info.truck_capacity.display, '3 JE (2016 Ford F-150, estimated)');
eq('alerts on for Warrick, off for Mason', [W.info.alerts.display, M.info.alerts.display], ['On', 'Off']);
eq('Mason: his YES days in the window gave no hours', M.info.limits.display, 'No hours given on 3 YES days');
eq('Warrick: never asked about a weekday', W.info.weekday_yes.display, 'Never asked about a weekday');
eq('Warrick: 3 days worked, 9 deliveries, 9 JE', [W.info.days_worked.value, W.info.deliveries.value, W.info.je_delivered.value], [3, 9, 9]);

console.log('\n== composite and tier ==');
near('Warrick: (100 x 25 + 100 x 25 + 90.1 x 30 + 100 x 20) / 100 = 97.0', W.composite, 97.0);
eq('  coverage 100%', W.coverage_pct, 100);
eq('  USE FIRST', W.tier, TIERS.USE_FIRST);
ok('  why: days, stops, score and the evidence', /^USE FIRST: 3 days, 9 stops, 97(\.0)?\/100 \(100% of the weight has evidence\); best /.test(W.why), W.why);
ok('  a FULFILLED make-good is not a complaint', W.info.complaints.value === 0, W.info.complaints);
near('Owen: (59.5 x 25 + 74.6 x 25 + 81.3 x 30 + 78.1 x 20) / 100 = 73.5', O.composite, 73.5, 0.2);
eq('  USE: established, held by the possible no-show', [O.tier, /possible no-show/.test(O.why)], [TIERS.USE, true]);
eq('Mason: 0 on every scored measure', M.composite, 0);
eq('  WATCH', M.tier, TIERS.WATCH);
ok('  for 1.45x plan on 9 clean stops, 3 stops not closed on the day and the open complaint',
  /1\.45x plan on 9 clean stops/.test(M.why) && /3 stops not closed on the day/.test(M.why) && /1 open customer complaint \(2026-10-10\)/.test(M.why), M.why);
ok('  and says what would settle it, and to keep using him', /^What would settle it: 10 more clean/.test(M.settle) && /Keep using him/.test(M.settle), M.settle);
ok('  and nothing anywhere says cut', !/\bcut\b/i.test(JSON.stringify(sc)), null);
eq('Luke (1 day, 2 stops): DEVELOP, no score (not in the cohort)', [L.tier, L.composite], [TIERS.DEVELOP, null]);
ok('  his numbers are shown, marked low', L.metrics.onsite_min_per_je.value === 50 && L.metrics.onsite_min_per_je.low_evidence, L.metrics.onsite_min_per_je);
ok('  and DEVELOP says what would settle it', /2 more days and 3 more stops/.test(L.settle), L.settle);
eq('Eli: OUT, greyed, never ranked or tiered', [E.status, E.rank, E.tier, E.composite], ['OUT', null, null, null]);
ok('  with the reason from his NO note, his numbers still shown', /Broken ankle/.test(E.status_why) && E.deliveries === 5, E.status_why);
eq('Noah: INACTIVE, never ranked', [N.status, N.rank, N.tier], ['INACTIVE', null, null]);
eq('order: tier then score, then the unscored, then the greyed',
  sc.drivers.map((d) => d.full_name), ['Warrick Carter', 'Owen Price', 'Mason Reed', 'Luke Patterson', 'Eli Brooks', 'Noah Hill']);
eq('ranks', sc.drivers.map((d) => d.rank), [1, 2, 3, null, null, null]);
/* on-time-1 added the barn on the card (last 30 days); this fixture has no told barn time, so it is Unknown, never "late". */
eq('four key numbers on the card', W.key_numbers.map((k) => k.label + ' ' + k.display),
  ['On site / Junior 40 min', 'On time 100%', 'Barn on time (30 d) Unknown', 'Profit / paid hr (est.) $136.75/h']);
eq('a low-evidence key number says so', L.key_numbers[0].display, '50 min (low evidence)');
ok('no scored measure rests on fewer than 5', sc.drivers.every((d) => Object.values(d.metrics).every((m) => !m.scored || m.n >= MIN_EVIDENCE)), null);

console.log('\n== weights ==');
const speedOnly = await driverScorecard(db, { window: 'season', now: NOW, weights: { speed: 100, reviews: 0, reliability: 0, economics: 0 } });
const so = Object.fromEntries(speedOnly.drivers.map((d) => [d.driver_id, d]));
near('speed only: Owen 59.5', so.drv_owen.composite, 59.5);
eq('  the tiers do not move with the weights', [so.drv_warrick.tier, so.drv_owen.tier, so.drv_mason.tier], [TIERS.USE_FIRST, TIERS.USE, TIERS.WATCH]);
eq('all-zero weights fall back to the defaults', cleanWeights({ speed: 0, reviews: 0, reliability: 0, economics: 0 }), { ...DEFAULT_WEIGHTS });
eq('a weight over 100 is refused', (await call(settingsPost, '/api/operator/settings', { body: { key: 'scorecard', value: { speed: 120 } } })).status, 400);
eq('an unknown weight is refused', (await call(settingsPost, '/api/operator/settings', { body: { key: 'scorecard', value: { charm: 5 } } })).status, 400);
const saved = await call(settingsPost, '/api/operator/settings', { body: { key: 'scorecard', value: { speed: 10, reviews: 10, reliability: 70, economics: 10 } } });
eq('weights saved in Settings', [saved.status, saved.data && saved.data.settings], [200, { speed: 10, reviews: 10, reliability: 70, economics: 10 }]);
const sget = await call(settingsGet, '/api/operator/settings');
eq('settings GET carries the scorecard group and its defaults', [sget.data.settings.scorecard.reliability, sget.data.defaults.scorecard], [70, { ...DEFAULT_WEIGHTS }]);
const after = await driverScorecard(db, { window: 'season', now: NOW });
eq('the scorecard reads the saved weights', [after.weights.reliability, after.weights_saved], [70, true]);
near('Owen under reliability-heavy weights: (59.5 + 74.6 + 81.3 x 7 + 78.1) / 10 = 78.1', after.drivers.find((d) => d.driver_id === 'drv_owen').composite, 78.1, 0.2);
await call(settingsPost, '/api/operator/settings', { body: { key: 'scorecard', value: { ...DEFAULT_WEIGHTS } } });

console.log('\n== windows ==');
const d30 = await driverScorecard(db, { window: '30d', now: NOW });
eq('30 days: from 9/21; Luke’s 9/12 stops are not in it', [d30.window.from, d30.drivers.find((d) => d.driver_id === 'drv_luke').deliveries], ['2026-09-21', 0]);
eq('90 days: from 7/23', (await driverScorecard(db, { window: '90d', now: NOW })).window.from, '2026-07-23');

console.log('\n== planner hook and suggested crew (suggestions only) ==');
eq('planner hint in preference order, greyed drivers absent', sc.planner_hint.map((h) => [h.full_name, h.tier, h.prefer]),
  [['Warrick Carter', 'USE FIRST', 1], ['Owen Price', 'USE', 2], ['Luke Patterson', 'DEVELOP', 3], ['Mason Reed', 'WATCH', 4]]);
const pref = await plannerPreference(db, { now: NOW });
ok('plannerPreference: a map by driver, without Eli or Noah', pref.get('drv_warrick').prefer === 1 && !pref.has('drv_eli') && !pref.has('drv_noah'), [...pref.keys()]);
eq('suggested crew for Saturday 10/24 in that order, with the hours each gave',
  sc.suggested_crew && [sc.suggested_crew.date, sc.suggested_crew.drivers.map((d) => d.full_name + ' ' + d.hours)],
  ['2026-10-24', ['Warrick Carter all day', 'Owen Price all day', 'Mason Reed from 9:00 AM until 3:00 PM']]);
ok('  and says the hard rules win', /stated hours, referral pins and one worker per order/.test(sc.suggested_crew.note), sc.suggested_crew.note);

console.log('\n== the endpoint ==');
const live = await call(scorecardGet, '/api/operator/driver-scorecard?window=90d');
eq('GET answers 200 with the window asked for', [live.status, live.data && live.data.window && live.data.window.key], [200, '90d']);
ok('  with the definitions and the how', live.data.metrics && live.data.metrics.clean_recording && /LOW EVIDENCE/.test(live.data.how), null);
eq('a bad window is refused', (await call(scorecardGet, '/api/operator/driver-scorecard?window=forever')).status, 400);
eq('no token: refused', (await call(scorecardGet, '/api/operator/driver-scorecard', { token: null })).status, 401);
eq('a wrong token: refused', (await call(scorecardGet, '/api/operator/driver-scorecard', { token: 'nope' })).status, 401);
eq('the scorecard wrote nothing', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action <> 'SETTINGS_UPDATE'`).get().n, before);

/* ===================================================================== PART 2: PRODUCTION'S OWN NUMBERS */
console.log('\n== the production analysis, through the same code ==');
const PROD_FIXTURE = join(ROOT, 'tests/fixtures/driver-scorecard-production-2026-11-01.json');
if (!existsSync(PROD_FIXTURE)) {
  /* The production analysis holds real per-driver numbers, so it is not in the public repository. */
  console.log('NOT RUN: the production analysis fixture is not in the public repository');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(failures ? 1 : 0);
}
const prod = JSON.parse(readFileSync(PROD_FIXTURE, 'utf8'));
const pcards = prod.drivers.map((x) => {
  const metrics = {};
  for (const [k, [v, nn]] of Object.entries(x.metrics)) metrics[k] = rawMetric(k, v, v === null ? '' : String(v), nn);
  return { driver_id: x.name, full_name: x.name, status: x.excluded ? 'OUT' : 'ACTIVE', metrics, deliveries: x.stops_completed || 0,
    days_worked: x.days_worked || 0, flags: [],
    _k: { notClosed: x.not_closed_on_day, openComplaints: Array.from({ length: x.open_complaints }, () => ({ original_date: 'on file' })) } };
});
scoreCohort(pcards, prod.weights);
const scoredProd = prod.drivers.filter((x) => x.expected.composite !== null);
for (const x of scoredProd) {
  near(x.name + ': composite matches the analysis (' + x.expected.composite + ')', pcards.find((p) => p.full_name === x.name).composite, x.expected.composite, 0.6);
}
eq('same order by composite as the analysis', [...scoredProd].sort((a, b) => b.expected.composite - a.expected.composite).map((x) => x.name),
  pcards.filter((c) => c.composite !== null).sort((a, b) => b.composite - a.composite).map((c) => c.full_name));
for (const x of prod.drivers) {
  const want = x.excluded ? null : String(x.expected.tier).split(' (')[0];
  eq(x.name + ': tier ' + (want || 'none (out)'), pcards.find((p) => p.full_name === x.name).tier || null, want);
}
ok('production: Conrad Halvard, Milo McBurney and Bowman Jolliffe are WATCH and told to keep using them',
  ['Conrad Halvard', 'Milo McBurney', 'Bowman Jolliffe'].every((nm) => /Keep using him/.test(pcards.find((c) => c.full_name === nm).settle || '')), null);
ok('production: nobody is WATCH on low evidence (every WATCH has 3+ days and 5+ stops)',
  pcards.filter((c) => c.tier === 'WATCH').every((c) => c.days_worked >= 3 && c.deliveries >= 5), null);

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
