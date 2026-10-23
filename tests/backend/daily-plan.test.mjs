/* THE DAILY PLAN (PDF) DATA (daily-plan-1, owner 2026-10-17).
 *
 * Lyle, Saturday 7 AM: "I have looked and looked and I am not able to find the daily plan where you can save it as a
 * PDF... I find this incredibly helpful." The page is built from /api/operator/fallback-packet. This suite runs that
 * endpoint against the real schema in memory and holds it to what the printed plan needs:
 *
 *   the barn time each driver was APPROVED with (routes.planned_schedule_json, frozen at approval);
 *   a stop number on every stop, 1, 2, 3 in driving order;
 *   which truckload a split order is ("Trip 1 of 2"), for the planner's own trips and a hand-split pair;
 *   what to collect, or "No payment this trip";
 *   money per driver and for the day, with a split order counted ONCE (the $0 first trip never re-priced at the
 *   whole order's amount);
 *   nothing from a practice or non-production route;
 *   and the summary the TODAY / NOW button reads: which of the asked days has an approved plan, and how much of it
 *   is still to deliver.
 */
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestGet as packetGet } from '../../functions/api/operator/fallback-packet.js';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TS = '2026-10-01T16:00:00.000Z';
const ADMIN = 'test-admin';
const DAY = '2031-10-18', NEXT = '2031-10-19', EMPTY = '2031-10-25';

const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN };
const get = async (path, token = ADMIN) => {
  const res = await packetGet({ request: new Request('https://hsf.test' + path,
    { headers: token ? { Authorization: 'Bearer ' + token } : {} }), env, params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: (j && (j.data || j)) || null };
};

ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: '{}', created_at: TS });
for (const [id, name] of [['drv_a', 'Ana Plan'], ['drv_b', 'Ben Plan'], ['drv_p', 'Pat Practice'], ['drv_t', 'Tia Test']]) {
  ins(raw, 'drivers', { id, display_name: name, phone: '(555) 010-01' + id.slice(-1).charCodeAt(0) % 100, active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
}
const route = (id, driver, date, barn, extra = {}) => ins(raw, 'routes', { id, route_date: date, driver_id: driver, status: 'APPROVED',
  data_mode: 'PRODUCTION', version: 2, approved_at: TS, created_at: TS, updated_at: TS,
  planned_schedule_json: JSON.stringify({ frozen_at: TS, route_version: 2, starts_at_barn: barn, finishes: '1:00 PM' }), ...extra });
route('rte_a', 'drv_a', DAY, '6:45 AM');
/* Ben's route was sent after operator-walkthrough-fixes-1: its schedule froze the told time. */
route('rte_b', 'drv_b', DAY, '7:30 AM', { planned_schedule_json: JSON.stringify({ frozen_at: TS, route_version: 2, starts_at_barn: '7:30 AM',
  told_barn_at: '7:15 AM', finishes: '1:00 PM' }) });
/* Never on the plan: a practice route and a non-production route on the same day. */
ins(raw, 'practice_sessions', { id: 'prs_1', started_at: TS });
route('rte_p', 'drv_p', DAY, '6:00 AM', { practice_session_id: 'prs_1' });
route('rte_t', 'drv_t', DAY, '6:00 AM', { data_mode: 'TEST' });

const order = (id, name, extra = {}) => ins(raw, 'orders', { id, canonical_key: id, customer_name: name, phone: '(555) 011-0' + id.slice(-3),
  address: id.slice(-3) + ' Invented Plan Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
  requested_date: DAY, order_status: 'SCHEDULED', created_at: TS, updated_at: TS, ...extra });
order('ord_101', 'ZZ Plan One', { payment_preference: 'CASH', placement_access: 'Gate code 1234', time_window: '8:00am-10:00am', notes: 'Dog in yard' });
/* A planner split: one order, two route stops, the first frozen at $0. */
order('ord_102', 'ZZ Plan Two', { amount_due_cents: 88500, payment_preference: 'ZELLE' });
/* A hand split: two orders naming each other, the first at $0 (split-trips.mjs). */
order('ord_103', 'ZZ Plan Three', { amount_due_cents: 88500, amount_override_cents: 0,
  amount_override_reason: 'First truckload of order ord_104 (3 Juniors, $885). Paid on the last trip, not here.' });
order('ord_104', 'ZZ Plan Three', { amount_due_cents: 88500, amount_override_cents: 88500, payment_preference: 'CHECK',
  amount_override_reason: 'Whole order: 3 Juniors $885 in 2 trips. First trip: ord_103 ($0).' });
order('ord_105', 'ZZ Plan Cancelled');
order('ord_199', 'ZZ Practice Customer');
order('ord_198', 'ZZ Practice Customer');

const snap = (o) => JSON.stringify({ items_summary: '1x Junior', service: 'STACKED', ...o });
const stop = (id, rte, ord, seq, extra = {}) => ins(raw, 'route_stops', { id, route_id: rte, order_id: ord, stop_sequence: seq,
  status: 'PENDING', standards_rev: 1, load_index: 1, version: 1, created_at: TS, updated_at: TS, ...extra });
stop('stp_a1', 'rte_a', 'ord_101', 1, { finalized_amount_cents: 29500, planned_arrival_min: 8 * 60 + 5,
  operational_snapshot_json: snap({ amount_due_cents: 29500, payment_obligation: 'PAYMENT_DUE' }) });
stop('stp_a2', 'rte_a', 'ord_102', 2, { finalized_amount_cents: 0, visit_key: 1, visit_index: 1, visit_count: 2,
  operational_snapshot_json: snap({ amount_due_cents: 0, payment_obligation: 'NO_PAYMENT_DUE',
    visit: { key: 1, index: 1, count: 2, final: false, label: 'Trip 1 of 2', order_amount_due_cents: 88500 } }) });
stop('stp_a3', 'rte_a', 'ord_102', 3, { finalized_amount_cents: 88500, visit_key: 2, visit_index: 2, visit_count: 2, load_index: 2,
  operational_snapshot_json: snap({ amount_due_cents: 88500, payment_obligation: 'PAYMENT_DUE',
    visit: { key: 2, index: 2, count: 2, final: true, label: 'Trip 2 of 2', order_amount_due_cents: 88500 } }) });
/* The hand-split first trip as an older row: no frozen amount, no obligation in the snapshot. */
stop('stp_b1', 'rte_b', 'ord_103', 1, { operational_snapshot_json: snap({}) });
stop('stp_b2', 'rte_b', 'ord_104', 2, { finalized_amount_cents: 88500, status: 'COMPLETE',
  operational_snapshot_json: snap({ amount_due_cents: 88500, payment_obligation: 'PAYMENT_DUE' }) });
stop('stp_b3', 'rte_b', 'ord_105', 3, { status: 'CANCELED', finalized_amount_cents: 29500, operational_snapshot_json: snap({ amount_due_cents: 29500 }) });
stop('stp_p1', 'rte_p', 'ord_199', 1, { finalized_amount_cents: 29500, operational_snapshot_json: snap({ amount_due_cents: 29500 }) });
stop('stp_t1', 'rte_t', 'ord_198', 1, { finalized_amount_cents: 29500, operational_snapshot_json: snap({ amount_due_cents: 29500 }) });

console.log('\n== the plan for one day ==');
const r = await get('/api/operator/fallback-packet?date=' + DAY);
eq('it answers', r.status, 200);
const P = r.data || {};
const drivers = P.drivers || [];
eq('two drivers, the practice and non-production routes left off', drivers.map((d) => d.driver_name), ['Ana Plan', 'Ben Plan']);
const A = drivers[0] || {}, B = drivers[1] || {};
/* A route sent before operator-walkthrough-fixes-1 froze no told time: the paper keeps the plan's time its crew text used. */
eq('Ana\'s barn time is the approved one (sent before the told time was frozen)', A.barn_at, '6:45 AM');
eq('Ben\'s barn time is the told time frozen with his route (his phone and crew text say the same)', B.barn_at, '7:15 AM');
eq('every stop is numbered 1, 2, 3 in driving order (Ana)', (A.stops || []).map((s) => s.number), [1, 2, 3]);
eq('  and the cancelled stop is not on it (Ben)', (B.stops || []).map((s) => s.number), [1, 2]);
eq('the planner split says which truckload', (A.stops || []).map((s) => s.trip), [null, 'Trip 1 of 2', 'Trip 2 of 2']);
eq('the hand split says which truckload', (B.stops || []).map((s) => s.trip), ['Trip 1 of 2', 'Trip 2 of 2']);
eq('what to do about money at each door (Ana)', (A.stops || []).map((s) => s.collect_words),
  ['Collect $295.00 (CASH)', 'No payment this trip', 'Collect $885.00 (ZELLE)']);
eq('  and Ben: the first truckload pays nothing, the last collects', (B.stops || []).map((s) => s.collect_words),
  ['No payment this trip', 'Collect $885.00 (CHECK)']);
eq('  the first truckload is not something to collect', (B.stops || [])[0] && B.stops[0].collect, false);
eq('Ana\'s money: $295 + $885, the split order once', [A.money_expected, A.money_expected_cents], ['$1180.00', 118000]);
eq('Ben\'s money: the hand-split order once, not re-priced at $885 on its $0 trip', [B.money_expected, B.money_expected_cents], ['$885.00', 88500]);
eq('the day: $2065.00', [P.money_expected, P.money_expected_cents], ['$2065.00', 206500]);
const s1 = (A.stops || [])[0] || {};
ok('a stop carries its phone, address, access, promise and notes',
  s1.phone === '(555) 011-0101' && /Invented Plan Rd/.test(s1.address || '') && s1.access === 'Gate code 1234' &&
  s1.promised === '8:00am-10:00am' && s1.notes === 'Dog in yard', s1);
eq('  and the planned arrival as a clock', s1.planned_arrival, '8:05 AM');
ok('no practice or test customer anywhere on it', !JSON.stringify(P).includes('ZZ Practice Customer'));

console.log('\n== the TODAY / NOW button: which days have a plan ==');
{
  const s = await get('/api/operator/fallback-packet?summary=1&dates=' + DAY + ',' + EMPTY);
  eq('it answers', s.status, 200);
  eq('only the day with an approved route, with what is left to deliver',
    (s.data && s.data.days) || null, [{ date: DAY, drivers: 2, stops: 5, open_stops: 4 }]);
  ok('  counts only, no customer detail', !/ZZ Plan|Invented/.test(JSON.stringify(s.data)));
  route('rte_n', 'drv_a', NEXT, '7:00 AM');
  const n = await get('/api/operator/fallback-packet?summary=1&dates=' + DAY + ',' + NEXT);
  eq('both days when both have a plan', ((n.data && n.data.days) || []).map((d) => d.date), [DAY, NEXT]);
  eq('a malformed day is refused', (await get('/api/operator/fallback-packet?summary=1&dates=soon')).status, 400);
  ok('and it is not open to the world', [401, 403].includes((await get('/api/operator/fallback-packet?summary=1&dates=' + DAY, null)).status));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
