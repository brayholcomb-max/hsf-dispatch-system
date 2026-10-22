/* THE PLANNER WITH A TWO-WINDOW DRIVER, IN MEMORY (schedule-calendar-1, owner 2026-10-22).
 *
 * The planner's own pieces, against the real schema with no server: a driver who can work 7:30 to 12 and again from
 * 2:30 is planned in both windows and never in the break, as ONE assignment in two parts; the second opinion finds the
 * plan that delivers everyone when the first search leaves a promised afternoon customer out; paid time is the parts'
 * own; packLoads never builds a load across the break; and a one-window driver plans exactly as before. */
import { freshDb, ins } from './_memory-db.mjs';
import { loadInputs } from '../../functions/_lib/day-inputs.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions, PART_TWO_SUFFIX } from '../../functions/_lib/optimizer/adapter.mjs';
import { packLoads } from '../../functions/_lib/loads.mjs';
import { breakIndexOf } from '../../functions/_lib/day-commit.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const TS = '2026-09-01T12:00:00.000Z', DATE = '2026-11-14';

function day({ second = true } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std', rev: 1, active: 1, created_at: TS, created_by: 't', note: 'f', dump_discount_bp: 250, driver_hourly_cents: 1600,
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }) });
  ins(raw, 'drivers', { id: 'drv_w', display_name: 'Warrick Carter', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'trucks', { id: 'trk_w', driver_id: 'drv_w', name: 'F-150', active: 1, capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'two-window planner fixture', created_at: TS, updated_at: TS });
  ins(raw, 'driver_availability', { id: 'av', driver_id: 'drv_w', delivery_date: DATE, response: 'YES', requested_start: '07:30', estimated_end: '12:00',
    end_is_hard: 1, end_basis: 'STATED', second_start: second ? '14:30' : null, second_end: second ? '19:00' : null, created_at: TS, updated_at: TS });
  for (let k = 0; k < 4; k++) {
    ins(raw, 'orders', { id: 'o' + k, canonical_key: 'k' + k, customer_name: 'Customer ' + k, address: (10 + k) + ' Oak St, Cumming, GA', package: 'JUNIOR',
      service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: DATE, planned_date: DATE, amount_due_cents: 29500, created_at: TS, updated_at: TS,
      data_mode: 'PRODUCTION', revision: 1, pre_cutover: 0, ...(k >= 2 ? { time_commitment: '3:00pm-6:00pm' } : {}) });
  }
  return db;
}
async function plan(db) {
  const inp = await loadInputs(db, DATE);
  const opt = buildOptInput({ orders: inp.orders, drivers: inp.planDrivers, trucks: inp.trucks, availability: inp.availability, standards: inp.std,
    loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions() });
  return { opt, plan: recommendPlan(opt, {}) };
}

console.log('\n== 7:30 to 12, then 2:30 to 7; two customers promised 3 to 6 ==');
{
  const { opt, plan: P } = await plan(day());
  eq('the planner sees his second window as a second shift of the same driver and truck',
    opt.drivers.map((d) => [d.driverId, d.availableStart, d.availableEnd, d.availableEndIsHard, d.truckId]),
    [['drv_w', 450, 720, true, 'trk_w'], ['drv_w' + PART_TWO_SUFFIX, 870, 1140, true, 'trk_w']]);
  eq('ONE assignment, under his own id', P.assignments.map((a) => a.driver_id), ['drv_w']);
  const A = P.assignments[0];
  eq('everyone is delivered (the second opinion keeps the promised afternoon)', [A.stops.length, P.unassigned.length], [4, 0]);
  eq('no stop in the break', A.stops.filter((s) => s.planned_departure_min > 720 && s.planned_arrival_min < 870).length, 0);
  eq('the morning customers in the first part, the promised ones after the break',
    A.stops.map((s) => [s.order_id, s.planned_arrival_min < 720 ? 1 : 2]).sort(), [['o0', 1], ['o1', 1], ['o2', 2], ['o3', 2]]);
  eq('two parts, split where the break is', A.parts.map((p) => [p.part, p.first_stop, p.stops]), [[1, 1, 2], [2, 3, 2]]);
  eq('paid time is the parts\' own', A.paid_minutes, A.parts[0].paid_minutes + A.parts[1].paid_minutes);
  const seg = A.load_segments.find((s) => s.part === 2);
  ok('the second part starts with a return to the barn that says until when', seg && seg.is_reload && seg.break_until === '2:30 PM', A.load_segments);
  eq('the stops number on across the break', A.stops.map((s) => s.stop_sequence), [1, 2, 3, 4]);
  eq('breakIndexOf finds where the second part begins', breakIndexOf(A), 2);
}

console.log('\n== a pin to the driver lands on the part of his day that keeps the promise ==');
{
  const db = day();
  const inp = await loadInputs(db, DATE);
  const opt = buildOptInput({ orders: inp.orders, drivers: inp.planDrivers, trucks: inp.trucks, availability: inp.availability, standards: inp.std,
    loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions(),
    driverPins: [{ orderId: 'o3', driverId: 'drv_w' }, { orderId: 'o0', driverId: 'drv_w' }] });
  eq('the afternoon promise is held on the second part, the unpromised one on the first',
    opt.driverPins.map((p) => [p.orderId, p.driverId]), [['o3', 'drv_w' + PART_TWO_SUFFIX], ['o0', 'drv_w']]);
  const P = recommendPlan(opt, {});
  const s3 = P.assignments[0].stops.find((x) => x.order_id === 'o3');
  ok('  and it is delivered after the break, inside its promise', s3 && s3.planned_arrival_min >= 900 && s3.planned_departure_min <= 1080, s3);
}

console.log('\n== packLoads never builds a load across the break ==');
{
  const items = [{ id: 'a', je: 1 }, { id: 'b', je: 1 }, { id: 'c', je: 1, breakBefore: true }, { id: 'd', je: 1 }];
  const plain = packLoads(items.map(({ breakBefore, ...x }) => x), 4);
  const cut = packLoads(items, 4);
  const b = (m, id) => m.bands.get(id);
  ok('without a break the walk may put b and c on one load', b(plain, 'b') === b(plain, 'c'), [...plain.bands.entries()]);
  ok('with a break, every load after it is new: no load holds a stop from both sides',
    Math.max(b(cut, 'a'), b(cut, 'b')) < Math.min(b(cut, 'c'), b(cut, 'd')) && cut.breakAt === b(cut, 'c'), [...cut.bands.entries(), cut.breakAt]);
  eq('  the barn events number on, one per load', (cut.barnEvents || []).map((e) => e.load_index), Array.from({ length: cut.loads }, (_, i) => i + 1));
}

console.log('\n== a one-window driver plans exactly as before ==');
{
  const { opt, plan: P } = await plan(day({ second: false }));
  eq('one shift, no parts', [opt.drivers.length, P.assignments[0].parts, P.assignments[0].load_segments.some((s) => s.part)], [1, undefined, false]);
  ok('  and he is back by 12', P.assignments[0].stops.every((s) => s.planned_departure_min <= 720), P.assignments[0].stops);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
