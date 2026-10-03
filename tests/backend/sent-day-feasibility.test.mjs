/* ST1 — A SENT DAY STOPS READING AS FINE WHEN WHAT IT WAS BUILT ON CHANGES (owner rule 2026-09-27).
 *
 * Any feasibility-changing truth marks an approved plan stale: a driver's hours or the shift he
 * accepted, an owner's pin, the truck chosen for the day or its recorded size, a customer's window.
 * The sent route is never silently mutated: `repairSignals` names the change, the repair is worked out,
 * and — for these triggers — any change it proposes waits for Lyle (REVIEW REPAIR). A stop already
 * started is never the subject of a start-time question.
 *
 * Memory tier: the real schema and the real `repairSignals` / `classifyRepair` / `computeInputHash`.
 *
 *   node tests/backend/sent-day-feasibility.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { committedPlan, repairSignals } from '../../functions/_lib/committed-plan.mjs';
import { classifyRepair, REVIEW_TRIGGERS, reviewHeldOpen, holdForReview } from '../../functions/_lib/route-repair-auto.mjs';
import { readFileSync } from 'node:fs';
import { computeInputHash } from '../../functions/_lib/day-commit.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const DATE = '2031-05-17';
const ts = '2031-05-01T12:00:00.000Z';
const { raw, db } = freshDb();
ins(raw, 'standards_revisions', { id: 'std_sf', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
const drv = (id, name) => ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1,
  role: 'DRIVER', created_at: ts, updated_at: ts });
drv('d_lowell', 'ZZ Lowell Pike'); drv('d_conrad', 'ZZ Conrad Vale');
const truck = (id, driver, je) => ins(raw, 'trucks', { id, driver_id: driver, name: id, active: 1, capacity_evidence: 'MODEL_ESTIMATE',
  capacity_juniors: 0, model_planning_je: je, make: 'Ford', model: 'F-150', created_at: ts, updated_at: ts });
truck('t_lowell', 'd_lowell', 1.9); truck('t_conrad', 'd_conrad', 2.45);
const orders = [];
for (let i = 1; i <= 4; i++) {
  const id = 'o_sf' + i; orders.push(id);
  ins(raw, 'orders', { id, canonical_key: 'ksf' + i, customer_name: 'ZZ Customer ' + i, phone: '(555) 010-01' + (20 + i),
    address: (100 + i) + ' Fixture Rd', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED', requested_date: DATE,
    time_window: '8:00am-6:00pm', time_commitment: '8:00am-6:00pm', amount_due_cents: 29500, created_at: ts, updated_at: ts });
}
const route = (id, driver, truckId, cap, stops) => {
  ins(raw, 'routes', { id, route_date: DATE, driver_id: driver, status: 'APPROVED', version: 1, approved_truck_id: truckId,
    approved_capacity_je: cap, created_at: ts, updated_at: ts });
  stops.forEach(([order, load, arr], i) => ins(raw, 'route_stops', { id: id + '_s' + i, route_id: id, order_id: order,
    stop_sequence: i + 1, load_index: load, load_je: 1.0, planned_arrival_min: arr, planned_departure_min: arr + 55,
    status: 'PENDING', operational_snapshot_json: JSON.stringify({ name: 'ZZ Customer', time_commitment: '8:00am-6:00pm' }),
    created_at: ts, updated_at: ts }));
};
/* Conrad carries two Juniors in ONE load (2.0 on a 2.45 truck); Lowell two loads of one. */
route('r_conrad', 'd_conrad', 't_conrad', 2.45, [[orders[0], 1, 480], [orders[1], 1, 560]]);
route('r_lowell', 'd_lowell', 't_lowell', 1.9, [[orders[2], 1, 420], [orders[3], 2, 560]]);
const avail = (driver, f) => {
  raw.prepare(`DELETE FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).run(driver, DATE);
  ins(raw, 'driver_availability', { id: 'av_' + driver, driver_id: driver, delivery_date: DATE, response: 'YES',
    end_is_hard: 0, created_at: ts, updated_at: ts, ...f });
};
avail('d_lowell', { requested_start: '06:00', estimated_end: '17:00' });
avail('d_conrad', { requested_start: '07:30', estimated_end: '17:00' });

const signals = async () => { const c = await committedPlan(db, DATE); return repairSignals(db, DATE, c); };
const kinds = (s) => s.reasons.map((r) => r.kind).sort();

console.log('\n== the sent day as built: nothing to repair ==');
let s = await signals();
eq('no reasons', kinds(s), []);
const h0 = await computeInputHash(db, DATE);

console.log('\n== his hours: a later start, or an accepted shift that starts later ==');
avail('d_conrad', { requested_start: '09:00', estimated_end: '17:00', end_basis: 'STATED' });
s = await signals();
ok('Conrad now starts at 9:00, after his sent route begins: DRIVER_START_LATER', kinds(s).includes('DRIVER_START_LATER'), s.reasons);
ok('  and the input hash moved, so the sent day reads as changed', (await computeInputHash(db, DATE)) !== h0);
avail('d_conrad', { requested_start: '07:30', estimated_end: '17:00' });
ins(raw, 'driver_outreach', { id: 'wo_sf', driver_id: 'd_conrad', delivery_date: DATE, kind: 'WORK_OFFER', state: 'ANSWERED',
  window_start: '07:30', window_end: '09:30', answer: 'YES', created_at: ts, answered_at: ts });
raw.prepare(`UPDATE driver_availability SET commit_offer_id = 'wo_sf' WHERE driver_id = 'd_conrad'`).run();
s = await signals();
ok('an accepted shift that ends before his sent route does: DRIVER_HARD_END_EXCEEDED', kinds(s).includes('DRIVER_HARD_END_EXCEEDED'), s.reasons);
raw.prepare(`UPDATE driver_availability SET commit_offer_id = NULL WHERE driver_id = 'd_conrad'`).run();
eq('  undone: nothing again', kinds(await signals()), []);

console.log('\n== an owner pin the sent route does not keep ==');
ins(raw, 'route_order_pins', { id: 'pin_sf1', delivery_date: DATE, order_id: orders[0], kind: 'DRIVER',
  target_driver_id: 'd_lowell', created_by: 'test', created_at: ts });
s = await signals();
ok('Customer 1 pinned to Lowell but sent with Conrad: PIN_NOT_KEPT', kinds(s).includes('PIN_NOT_KEPT'), s.reasons);
raw.prepare(`UPDATE route_order_pins SET target_driver_id = 'd_conrad', kind = 'SEQUENCE', seq_rank = 1 WHERE id = 'pin_sf1'`).run();
ins(raw, 'route_order_pins', { id: 'pin_sf2', delivery_date: DATE, order_id: orders[1], kind: 'SEQUENCE',
  target_driver_id: 'd_conrad', seq_rank: 0, created_by: 'test', created_at: ts });
s = await signals();
ok('a pinned order of his day the sent route does not keep: PIN_NOT_KEPT', kinds(s).includes('PIN_NOT_KEPT'), s.reasons);
raw.prepare(`UPDATE route_order_pins SET removed_at = ? WHERE delivery_date = ?`).run(ts, DATE);
eq('  pins removed: nothing again', kinds(await signals()), []);

console.log('\n== the truck ==');
raw.prepare(`UPDATE trucks SET model_planning_je = 1.6 WHERE id = 't_conrad'`).run();
s = await signals();
ok('Conrad’s truck now recorded at 1.6 and a sent load is 2.0: TRUCK_CANNOT_CARRY', kinds(s).includes('TRUCK_CANNOT_CARRY'), s.reasons);
raw.prepare(`UPDATE trucks SET model_planning_je = 2.45 WHERE id = 't_conrad'`).run();
truck('t_conrad2', 'd_conrad', 3.0);
ins(raw, 'driver_day_truck', { id: 'ddt_sf', delivery_date: DATE, driver_id: 'd_conrad', truck_id: 't_conrad2',
  chosen_by: 'OPERATOR_CHOSE', chosen_at: ts });
s = await signals();
ok('a different truck chosen for the day: TRUCK_CHANGED', kinds(s).includes('TRUCK_CHANGED'), s.reasons);
ok('  and the day-truck choice is part of the input hash', (await computeInputHash(db, DATE)) !== h0);

console.log('\n== the repair for these waits for Lyle, even a same-driver reorder ==');
const plan = (...rows) => rows.map(([d, stops]) => ({ driver_id: d, stops: stops.map((o) => ({ order_id: o })) }));
for (const t of ['DRIVER_HOURS_CHANGED', 'PIN_CHANGED', 'TRUCK_CHANGED']) {
  ok(t + ' is a review trigger', REVIEW_TRIGGERS.has(t));
  const r = classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['b', 'a']]), trigger: t });
  eq('  ' + t + ': a reorder is NEEDS_APPROVAL, never applied by itself', r.verdict, 'NEEDS_APPROVAL');
}
eq('an ordinary drift reorder still applies by itself (unchanged boundary)',
  classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['b', 'a']]), trigger: 'DRIVER_DEVIATION' }).verdict, 'AUTO_APPLY');
eq('and nothing changed is still nothing', classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['a', 'b']]), trigger: 'PIN_CHANGED' }).verdict, 'NO_CHANGE');

console.log('\n== OS1 review B2: a review, once asked for, holds every later run for that day ==');
{
  const T = (m) => new Date(Date.parse('2031-05-17T12:00:00.000Z') + m * 60000).toISOString();
  const NOW = Date.parse(T(60));
  ins(raw, 'plan_commits', { id: 'pc_b2_1', delivery_date: DATE, plan_id: 'p1', input_hash: 'h1', idempotency_key: 'b2-1',
    status: 'COMMITTED', created_at: T(0) });
  const attempt = (id, kind, verdict, m) => ins(raw, 'repair_attempts', { id, delivery_date: DATE, trigger_kind: kind,
    verdict, reasons_json: '[]', started_at: T(m) });
  const reorder = classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['b', 'a']]), trigger: 'DRIVER_DEVIATION' });
  eq('control: nothing held since the send, a deviation reorder still applies by itself',
    holdForReview(reorder, await reviewHeldOpen(db, DATE, { now: NOW })).verdict, 'AUTO_APPLY');
  attempt('ra_dev', 'DRIVER_DEVIATION', 'NEEDS_APPROVAL', 1);
  attempt('ra_nc', 'DRIVER_HOURS_CHANGED', 'NO_CHANGE', 2);
  eq('  an ordinary run that asked, or a review run that changed nothing, holds nothing',
    await reviewHeldOpen(db, DATE, { now: NOW }), null);
  for (const [kind, n] of [['DRIVER_HOURS_CHANGED', 3], ['PIN_CHANGED', 4], ['TRUCK_CHANGED', 5], ['ORDER_ADDED', 6]]) {
    raw.prepare(`DELETE FROM repair_attempts WHERE id LIKE 'ra_held%'`).run();
    attempt('ra_held_' + n, kind, 'NEEDS_APPROVAL', n);
    const held = await reviewHeldOpen(db, DATE, { now: NOW });
    eq(kind + ' held open: it is what holds the day', held && held.trigger_kind, kind);
    for (const later of ['DRIVER_DEVIATION', 'WINDOW_CHANGED', 'ORDER_CHANGED', 'CAPACITY_MISS']) {
      const d = holdForReview(classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['b', 'a']]), trigger: later }), held);
      eq('  a later ' + later + ' reorder is NEEDS_APPROVAL, never AUTO_APPLY', d.verdict, 'NEEDS_APPROVAL');
      ok('    and says a review is waiting', d.reasons[0] && d.reasons[0].kind === 'REVIEW_HELD' && d.reasons[0].trigger === kind, d.reasons);
    }
    const reband = holdForReview(classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['a', 'b']]), trigger: 'CAPACITY_MISS' }), held);
    eq('  a truck-full reband (same order) waits too', reband.verdict, 'NEEDS_APPROVAL');
    eq('  nothing to change is still nothing to change',
      holdForReview(classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['a', 'b']]), trigger: 'DRIVER_DEVIATION' }), held).verdict, 'NO_CHANGE');
  }
  ins(raw, 'plan_commits', { id: 'pc_b2_2', delivery_date: DATE, plan_id: 'p2', input_hash: 'h2', idempotency_key: 'b2-2',
    status: 'COMMITTED', created_at: T(10) });
  eq('Lyle sends the day (REVIEW REPAIR): the hold is released', await reviewHeldOpen(db, DATE, { now: NOW }), null);
  ins(raw, 'plan_commits', { id: 'pc_b2_3', delivery_date: DATE, plan_id: 'p3', input_hash: 'h3', idempotency_key: 'b2-3',
    status: 'REJECTED', created_at: T(20) });
  attempt('ra_run', 'PIN_CHANGED', 'RUNNING', 55);
  eq('a review run still in progress holds (two runs racing cannot let the second through)',
    (await reviewHeldOpen(db, DATE, { now: NOW }) || {}).id, 'ra_run');
  eq('  except for the run asking about itself', await reviewHeldOpen(db, DATE, { now: NOW, exceptId: 'ra_run' }), null);
  eq('  and one left RUNNING long ago is not a hold forever',
    await reviewHeldOpen(db, DATE, { now: NOW + 60 * 60000 }), null);
  const src = readFileSync(new URL('../../functions/_lib/route-repair-auto.mjs', import.meta.url), 'utf8');
  ok('considerRepair consults the hold before anything is applied',
    /holdForReview\(classified, await reviewHeldOpen\(db, date, \{ exceptId: id, now \}\)\)[\s\S]*planCall\(env, 'POST'/.test(src));
}

console.log('\n== OS1 review S7: a driver\'s own truck save raises the same repair check as the Operator\'s ==');
{
  const src = readFileSync(new URL('../../functions/api/driver/truck.js', import.meta.url), 'utf8');
  ok('api/driver/truck.js calls repairInBackground(..., \'TRUCK_CHANGED\', driver) for each upcoming sent day',
    /status = 'APPROVED' AND route_date >= \?[\s\S]{0,200}repairInBackground\(context, row\.d, 'TRUCK_CHANGED', who\.driverId\)/.test(src));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
