/* RELEASE C: WHAT THE DRIVER'S PHONE IS TOLD, AND WHEN THE REVIEW IS ASKED (release-c-1, owner 2026-10-16).
 *
 * Against the real schema in memory and the real handlers, no server:
 *   1. the route carries the barn start frozen at approval ("6:45 AM", 405 minutes); a route approved without one
 *      carries null, never an invented time
 *   2. "review asked only on the LAST trip": the route marks a stop after which another trip of the same order
 *      follows (a planner trip that is not final, and the $0 first truckload of a hand-split pair); the last trip
 *      and every ordinary stop are not marked
 *   3. the first truckload of a hand-split order gets no day-after check-in / review request of its own; the paying
 *      (last) trip does
 *   4. the planner's trips (order_visits) are told the night before in ONE text, like a hand-split pair: "in two
 *      trips", one window from the first trip's start to the last trip's end, the last trip's total "paid on the last
 *      trip", and "he'll"
 *
 *   node tests/backend/release-c-driver.test.mjs
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { dayBeforeDeliveryDate } from '../../functions/_lib/day-before.mjs';
import { customerMessagesDue } from '../../functions/_lib/messages.mjs';
import { parseSentWindow } from '../../functions/_lib/sent-window.mjs';

const routeApi = await import('../../functions/api/driver/route/current.js');
const followUp = await import('../../functions/_lib/customer-follow-up.mjs');

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TODAY = businessToday();
const TOMORROW = dayBeforeDeliveryDate(TODAY);
const NOW = new Date().toISOString();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const DEVICE = 'hsfd_test_release_c_phone';

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'operator_devices', { id: 'dev_OPERATOR', identity: 'OPERATOR', device_token_hash: sha('hsfo_test_lyle'), active: 1, created_at: NOW });
  ins(raw, 'drivers', { id: 'drv_t', display_name: 'Tobin Test', active: 1, training_status: 'READY', created_at: NOW });
  ins(raw, 'driver_devices', { id: 'ddv_t', driver_id: 'drv_t', device_token_hash: sha(DEVICE), active: 1, created_at: NOW });
  return { raw, db };
}
let seq = 0;
function order(raw, o) {
  const id = o.id || 'ord_rc' + (++seq);
  ins(raw, 'orders', { id, customer_name: o.name || 'Raymond Willingham', title: o.title === undefined ? 'Mr.' : o.title,
    phone: o.phone || '404-555-01' + String(10 + (seq % 80)).padStart(2, '0'), address: seq + ' Zz Release Rd',
    package: 'JUNIOR', service: 'STACKED', order_status: o.status || 'SCHEDULED',
    requested_date: o.day || TOMORROW, planned_date: o.day || TOMORROW, canonical_key: 'k_' + id, data_mode: 'PRODUCTION', pre_cutover: 0,
    amount_due_cents: o.amount === undefined ? 88500 : o.amount,
    amount_override_cents: o.override === undefined ? null : o.override, amount_override_reason: o.reason || null,
    time_commitment: o.commitment || null, revision: 1, created_at: NOW, updated_at: NOW });
  (o.items || [{ package: 'JUNIOR', quantity: 3 }]).forEach((it, i) => ins(raw, 'order_items', { id: 'itm_' + id + '_' + i, order_id: id,
    package: it.package, quantity: it.quantity || 1, seq: i + 1, created_at: NOW, updated_at: NOW }));
  return id;
}
function route(raw, { id = 'rte_rc', day = TOMORROW, schedule } = {}) {
  ins(raw, 'routes', { id, route_date: day, driver_id: 'drv_t', status: 'APPROVED', version: 1, approved_at: NOW,
    planned_schedule_json: schedule === undefined ? JSON.stringify({ frozen_at: NOW, route_version: 1, starts_at_barn: '6:45 AM',
      finishes: '2:10 PM', paid_minutes: 445, load_segments: [{ segment: 1, leaves_barn: '7:20 AM' }] }) : schedule,
    created_at: NOW, updated_at: NOW });
  return id;
}
function stop(raw, { id, route: r = 'rte_rc', order: o, n = 1, arrival = 600, finalized = null, visit = null, status = 'PENDING', obligation }) {
  const snap = { name: 'Raymond Willingham', address: n + ' Zz Release Rd', items: [{ package: 'JUNIOR', quantity: visit ? 2 : 3 }],
    amount_due_cents: finalized, payment_obligation: obligation || (finalized === 0 ? 'NO_PAYMENT_DUE' : 'PAYMENT_DUE') };
  if (visit) snap.visit = { key: visit.key, index: visit.index, count: visit.count, final: visit.index === visit.count,
    label: 'Trip ' + visit.index + ' of ' + visit.count, order_amount_due_cents: 88500, order_items_summary: '3x Junior' };
  ins(raw, 'route_stops', { id, route_id: r, order_id: o, stop_sequence: n, status, planned_arrival_min: arrival,
    planned_departure_min: arrival + 40, finalized_amount_cents: finalized, operational_snapshot_json: JSON.stringify(snap),
    visit_key: visit ? visit.key : null, visit_index: visit ? visit.index : null, visit_count: visit ? visit.count : null,
    created_at: NOW, updated_at: NOW });
}
async function current(db, date) {
  const res = await routeApi.onRequestGet({
    request: new Request('https://x/api/driver/route/current?view=full&date=' + date, { headers: { Authorization: 'Bearer ' + DEVICE } }),
    env: { HSF_DB: db }, params: {}, waitUntil: () => {}
  });
  const j = await res.json();
  return { status: res.status, data: j.data || j };
}

/* ============================================================== 1. the barn start */
console.log('\n== 1. the route carries the approved barn start, and nothing invented ==');
{
  eq('barnStartOf reads the frozen plan ("6:45 AM" -> 405)', routeApi.barnStartOf && routeApi.barnStartOf(JSON.stringify({ starts_at_barn: '6:45 AM' })),
    { starts_at_barn: '6:45 AM', starts_at_barn_min: 405 });
  eq('  12:05 PM is 725', routeApi.barnStartOf && routeApi.barnStartOf(JSON.stringify({ starts_at_barn: '12:05 PM' })).starts_at_barn_min, 725);
  eq('  no schedule, or an unreadable one, is null (never a guess)',
    routeApi.barnStartOf && [routeApi.barnStartOf(null), routeApi.barnStartOf('{nope'), routeApi.barnStartOf(JSON.stringify({ starts_at_barn: 'soon' }))].map((x) => x.starts_at_barn_min),
    [null, null, null]);

  const { raw, db } = world();
  route(raw);
  stop(raw, { id: 'stp_one', order: order(raw, {}), n: 1, finalized: 88500 });
  const r = await current(db, TOMORROW);
  eq('GET /api/driver/route/current answers', r.status, 200);
  eq('  the route says when he is due at the barn, as approved', [r.data.route && r.data.route.starts_at_barn, r.data.route && r.data.route.starts_at_barn_min], ['6:45 AM', 405]);

  const w2 = world();
  route(w2.raw, { schedule: null });
  stop(w2.raw, { id: 'stp_two', order: order(w2.raw, {}), n: 1, finalized: 88500 });
  const r2 = await current(w2.db, TOMORROW);
  eq('  a route approved without a barn time says null', [r2.data.route && r2.data.route.starts_at_barn, r2.data.route && r2.data.route.starts_at_barn_min], [null, null]);
}

/* ============================================================== 2. which stop asks for the review */
console.log('\n== 2. another trip of the same order follows: the review waits for the last trip ==');
{
  const { raw, db } = world();
  route(raw);
  /* A hand-split pair (split-trips.mjs): each names the other, the first truckload at $0. */
  const PAY = 'ord_rcpay', FIRST = 'ord_rcfirst';
  order(raw, { id: PAY, override: 88500, reason: 'Whole order: 3 Juniors $885 in 2 trips. First trip: ' + FIRST + ' ($0).' });
  order(raw, { id: FIRST, override: 0, items: [{ package: 'JUNIOR', quantity: 2 }], reason: 'First truckload of order ' + PAY + ' (3 Juniors, $885). Paid on the last trip, not here.' });
  stop(raw, { id: 'stp_first', order: FIRST, n: 1, arrival: 480, finalized: 0 });
  stop(raw, { id: 'stp_pay', order: PAY, n: 3, arrival: 675, finalized: 88500 });
  /* The planner's own split: one order, two trips. */
  const SPLIT = order(raw, { name: 'Christopher Lane' });
  stop(raw, { id: 'stp_v1', order: SPLIT, n: 2, arrival: 560, finalized: 0, visit: { key: 1, index: 1, count: 2 } });
  stop(raw, { id: 'stp_v2', order: SPLIT, n: 4, arrival: 760, finalized: 88500, visit: { key: 2, index: 2, count: 2 } });
  /* An ordinary stop, and a $0 make-good that names no other order. */
  stop(raw, { id: 'stp_plain', order: order(raw, { name: 'Silas McFarrow' }), n: 5, arrival: 820, finalized: 29500 });
  stop(raw, { id: 'stp_free', order: order(raw, { name: 'Dana Free', override: 0, reason: 'Make-good for a short load.' }), n: 6, arrival: 860, finalized: 0 });

  const r = await current(db, TOMORROW);
  const flag = (id) => { const s = (r.data.stops || []).find((x) => x.stop_id === id); return s ? s.later_trip_follows : 'MISSING'; };
  eq('the $0 first truckload of a hand-split order: another trip follows', flag('stp_first'), true);
  eq('  its paying (last) trip: no', flag('stp_pay'), false);
  eq('the planner\'s trip 1 of 2: another trip follows', flag('stp_v1'), true);
  eq('  trip 2 of 2: no', flag('stp_v2'), false);
  eq('an ordinary stop and a $0 make-good that names no other order: no', [flag('stp_plain'), flag('stp_free')], [false, false]);

  /* The list view withholds a future stop's details, never this flag (it is not personal data). */
  const list = await routeApi.onRequestGet({
    request: new Request('https://x/api/driver/route/current?view=list&date=' + TOMORROW, { headers: { Authorization: 'Bearer ' + DEVICE } }),
    env: { HSF_DB: db }, params: {}, waitUntil: () => {} }).then((x) => x.json());
  const lv = ((list.data || list).stops || []).find((x) => x.stop_id === 'stp_v1');
  eq('  the address-only list view still carries it', lv && [lv.detail_withheld, lv.later_trip_follows], [true, true]);
}

/* ============================================================== 3. the day after */
console.log('\n== 3. the day after: the first truckload of a hand-split order is not its own delivery ==');
{
  const { raw, db } = world();
  const YDAY = addDays(TODAY, -1);
  route(raw, { id: 'rte_y', day: YDAY });
  const PAY = 'ord_ypay', FIRST = 'ord_yfirst';
  order(raw, { id: PAY, day: YDAY, status: 'COMPLETED', override: 88500, reason: 'Whole order: 3 Juniors $885 in 2 trips. First trip: ' + FIRST + ' ($0).' });
  order(raw, { id: FIRST, day: YDAY, status: 'COMPLETED', override: 0, reason: 'First truckload of order ' + PAY + ' (3 Juniors, $885). Paid on the last trip, not here.' });
  const PLAIN = order(raw, { name: 'Silas McFarrow', day: YDAY, status: 'COMPLETED' });
  [['stp_yf', FIRST, 1], ['stp_yp', PAY, 2], ['stp_yo', PLAIN, 3]].forEach(([sid, oid, n]) => {
    stop(raw, { id: sid, route: 'rte_y', order: oid, n, status: 'COMPLETE', finalized: oid === FIRST ? 0 : 88500 });
    const at = YDAY + 'T18:' + (10 + n) + ':00.000Z';
    ins(raw, 'completion_events', { event_id: 'cev_' + sid, route_stop_id: sid, event_type: 'COMPLETE', event_payload_json: '{}',
      client_created_at: at, server_received_at: at });
  });
  const q = await followUp.followUpQueue(db, { today: TODAY });
  const ids = (q.items || []).map((i) => i.order_id);
  ok('the paying (last) trip is in the day-after queue', ids.includes(PAY), ids);
  ok('  so is an ordinary delivery', ids.includes(PLAIN), ids);
  ok('  the $0 first truckload is not (no second check-in, no second review request)', !ids.includes(FIRST), ids);
  const one = await followUp.followUpFor(db, { id: FIRST, amount_override_cents: 0,
    amount_override_reason: 'First truckload of order ' + PAY + ' (3 Juniors, $885). Paid on the last trip, not here.' }, { today: TODAY });
  eq('  and its own order sheet offers none', one, null);
}

/* ============================================================== 4. the night-before text for planner trips */
console.log('\n== 4. the planner\'s trips are ONE night-before text, one window, the whole total ==');
{
  const { raw, db } = world();
  route(raw);
  const SPLIT = order(raw, {});
  stop(raw, { id: 'stp_t1', order: SPLIT, n: 1, arrival: 480, finalized: 0, visit: { key: 1, index: 1, count: 2 } });
  stop(raw, { id: 'stp_t2', order: SPLIT, n: 3, arrival: 675, finalized: 88500, visit: { key: 2, index: 2, count: 2 } });
  const cards = (await customerMessagesDue(db, { identity: 'OPERATOR' }, { today: TODAY })).filter((m) => m.kind === 'DAY_BEFORE');
  eq('ONE card for the order, on the first trip\'s stop', cards.map((c) => [c.order_id, c.route_stop_id]), [[SPLIT, 'stp_t1']]);
  const c = cards[0] || {};
  const text = c.suggested_text || '';
  ok('  "in two trips", the whole 3 Juniors and the total paid on the last trip ($885, never $0)',
    /delivering your 3 Juniors tomorrow in two trips, for a total of \$885 paid on the last trip\./.test(text) && !/\$0\b/.test(text), text);
  ok('  one window from the first trip to the last ("between X and Y" once)', (text.match(/between /g) || []).length === 1 &&
    c.range_start_min <= 480 && c.range_end_min >= 675 + 40, [c.range_start_min, c.range_end_min, text]);
  const read = parseSentWindow(text);
  ok('  the send reads exactly that one window back', !!read && !read.ambiguous && read.start === c.range_start_min && read.end === c.range_end_min, read);
  ok('  Tobin for both trips, and he\'ll text each time he leaves with your order', /Tobin will be your driver for both trips, arriving between .*, and he'll text you an updated arrival time each time he leaves with your order/.test(text), text);
  eq('  the card counts the trips and lists them', [c.trips, (c.trip_ranges || []).map((t) => t.route_stop_id)], [2, ['stp_t1', 'stp_t2']]);
  ok('  no em dash', text.indexOf('—') === -1, text);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
