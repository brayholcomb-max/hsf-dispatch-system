/* LYLE'S ROUTE EDITS ARE DECISIONS THE PLANNER KEEPS (5.0H.81D)
 *
 * Before this pass the planning screen offered three ways to change a route
 * and only one of them was real. MAKE FIRST was a decision the solver honoured
 * and costed. EARLIER, LATER and "move to another driver" rewrote rows on a
 * draft route that had no times, no loads and no promise check — and approving
 * the day rewrote every stop from a fresh solve, so the edit Lyle had just made
 * was silently undone by the button that sent it.
 *
 * These are pure checks on the solver and the decision library: no server, no
 * database, a fixed road grid. Each asserts a behaviour that must fail if the
 * invariant is removed — see "PROVED CAPABLE OF FAILING" in the pass record.
 */
import { buildOptInput, defaultAssumptions, recommendPlan } from '../../functions/_lib/optimizer/adapter.mjs';
import { planWithPins, changeBetween, PIN_DRIVER, PIN_SEQUENCE } from '../../functions/_lib/route-pins.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const STD = { rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 } } };

function gridMatrix(points) {
  const mins = (i, j) => {
    if (i === j) return 0;
    const dx = points[i][0] - points[j][0], dy = points[i][1] - points[j][1];
    return Math.round(Math.sqrt(dx * dx + dy * dy) * 3 + 4);
  };
  return { size: points.length, providerName: 'test-grid', trafficAware: false, buckets: [8 * 60],
    degraded: false, basis: 'REAL_ROAD_DATA', minutes: mins,
    miles: (i, j) => Math.round(mins(i, j) * (34 / 60) * 10) / 10, peakSpread: () => 1.0 };
}
const order = (i, pkg = 'JUNIOR', extra = {}) => ({
  id: 'o' + i, customer_name: 'C' + i, address: i + ' Way', service: 'STACKED',
  package: pkg, order_status: 'ASSIGNED', amount_due_cents: 29500,
  items: [{ package: pkg, quantity: 1 }], ...extra });

/* One synthetic day; `extra` is what planWithPins passes for the decisions. */
const dayOf = ({ orders, drivers, capacities, points }) => (extra) => buildOptInput({
  orders, standards: STD, assumptions: defaultAssumptions(),
  loadPoint: { id: 'barn', name: 'The barn' },
  drivers: drivers.map((id) => ({ id, display_name: id, training_status: 'READY' })),
  trucks: drivers.map((id, i) => ({ id: 't' + i, driver_id: id,
    capacity_evidence: 'OBSERVED', capacity_juniors: capacities[i] })),
  availability: drivers.map((id) => ({ driver_id: id, response: 'YES' })),
  matrix: gridMatrix(points), ...(extra || {}) });
const recommend = (inp) => recommendPlan(inp);
const orderOf = (plan, driverId) =>
  (((plan.assignments || []).find((a) => a.driver_id === driverId) || { stops: [] }).stops)
    .map((s) => s.order_id);
const holder = (plan, id) => ((plan.assignments || []).find((a) =>
  (a.stops || []).some((s) => s.order_id === id)) || {}).driver_id || null;
const served = (plan) => (plan.assignments || []).reduce((n, a) => n + a.stops.length, 0);

console.log('\n== DRIVER: this delivery goes with that driver ==');
{
  const build = dayOf({ orders: [order(1), order(2), order(3), order(4)], drivers: ['ann', 'ben'],
    capacities: [3, 3], points: [[0, 0], [1, 0], [2, 0], [0, 2], [0, 3]] });
  const suggested = recommend(build({}));
  const id = 'o1';
  const from = holder(suggested, id);
  const to = from === 'ann' ? 'ben' : 'ann';
  const r = planWithPins({ build, recommend, suggested,
    pins: [{ order_id: id, kind: PIN_DRIVER, target_driver_id: to }] });
  ok('HSF had put it with somebody', !!from, from);
  eq('the decision is applied', r.pinned, true);
  eq('  and the delivery is now with the driver Lyle chose', holder(r.plan, id), to);
  eq('  and nobody was dropped to make room', served(r.plan), 4);
  const c = changeBetween(suggested, r.plan);
  ok('  and the consequence names who moved, from whom, to whom',
     c.moved.some((m) => m.order_id === id && m.to === to), c.moved);
}

console.log('\n== SEQUENCE: this driver\'s stops in Lyle\'s order ==');
{
  const build = dayOf({ orders: [order(1), order(2), order(3)], drivers: ['ann'], capacities: [3],
    points: [[0, 0], [1, 0], [2, 0], [3, 0]] });
  const suggested = recommend(build({}));
  const want = ['o3', 'o1', 'o2'];
  ok('HSF\'s own order is different from the one Lyle wants',
     JSON.stringify(orderOf(suggested, 'ann')) !== JSON.stringify(want), orderOf(suggested, 'ann'));
  const r = planWithPins({ build, recommend, suggested,
    pins: want.map((o, i) => ({ order_id: o, kind: PIN_SEQUENCE, target_driver_id: 'ann', seq_rank: i })) });
  eq('the decision is applied', r.pinned, true);
  eq('  and the route is in exactly Lyle\'s order', orderOf(r.plan, 'ann'), want);
  const c = changeBetween(suggested, r.plan);
  ok('  and the cost is reported as minutes of driver time, not a score',
     typeof c.paid_minutes_delta === 'number' && /min|No real change/.test(c.headline), c);
  ok('  and every stop has a time again — the arrangement is a real schedule',
     r.plan.assignments[0].stops.every((s) => Number.isFinite(s.planned_arrival_min)),
     r.plan.assignments[0].stops.map((s) => s.planned_arrival_min));
}

console.log('\n== SEQUENCE: the loads and the reload are recomputed from the new order ==');
{
  /* A 1.5-Junior truck. HSF pairs each Junior with a Sophomore: two loads.
     Lyle's order puts both Juniors first, so they cannot share a load and the
     Sophomores cannot both follow the second one: three loads. */
  const build = dayOf({
    orders: [order(1, 'JUNIOR'), order(2, 'JUNIOR'), order(3, 'SOPHOMORE'), order(4, 'SOPHOMORE')],
    drivers: ['ann'], capacities: [1.5], points: [[0, 0], [1, 0], [1, 1], [2, 0], [2, 1]] });
  const suggested = recommend(build({}));
  const want = ['o1', 'o2', 'o3', 'o4'];
  const r = planWithPins({ build, recommend, suggested,
    pins: want.map((o, i) => ({ order_id: o, kind: PIN_SEQUENCE, target_driver_id: 'ann', seq_rank: i })) });
  eq('the decision is applied', r.pinned, true);
  eq('  in Lyle\'s order', orderOf(r.plan, 'ann'), want);
  ok('HSF\'s own plan needed fewer loads', suggested.objective.loads < r.plan.objective.loads,
     { hsf: suggested.objective.loads, lyle: r.plan.objective.loads });
  const segs = r.plan.assignments[0].load_segments || [];
  ok('  and no load in Lyle\'s order carries more than the truck holds',
     segs.length === r.plan.objective.loads && /* 5.0H.81D audit: empty segments passed .every(); one segment per load. */
     segs.every((s) => Number(s.capacity_used) <= 1.5 + 1e-9), { loads: r.plan.objective.loads, used: segs.map((s) => s.capacity_used) });
  const c = changeBetween(suggested, r.plan);
  ok('  and the consequence says the extra trip in words',
     c.reloads_delta > 0 && c.lines.some((l) => /more reload/.test(l)), c.lines);
}

console.log('\n== an edit that breaks a promise is refused, naming the customer ==');
{
  /* C1 is promised 8 to 10 and lives next to the barn. Putting two far-away
     customers ahead of them cannot reach them by ten. */
  const build = dayOf({
    orders: [order(1, 'JUNIOR', { time_commitment: '8-10' }), order(2), order(3)],
    drivers: ['ann'], capacities: [3], points: [[0, 0], [1, 0], [40, 0], [40, 5]] });
  const suggested = recommend(build({}));
  eq('HSF keeps the promise on its own', suggested.objective.violations, 0);
  const r = planWithPins({ build, recommend, suggested,
    pins: ['o2', 'o3', 'o1'].map((o, i) => ({ order_id: o, kind: PIN_SEQUENCE, target_driver_id: 'ann', seq_rank: i })) });
  eq('the edit is refused', r.pinned, false);
  ok('  as a broken promise', r.refused && r.refused.reason === 'BREAKS_PROMISE', r.refused);
  ok('  naming the customer whose promise it breaks', /C1/.test((r.refused && r.refused.says) || ''), r.refused);
  ok('  and the plan Lyle sees is still HSF\'s, not the broken one', r.plan === suggested);
}

console.log('\n== a decision that cannot be kept is refused, not silently ignored ==');
{
  const build = dayOf({ orders: [order(1), order(2)], drivers: ['ann'], capacities: [3],
    points: [[0, 0], [1, 0], [2, 0]] });
  const suggested = recommend(build({}));
  const r = planWithPins({ build, recommend, suggested,
    pins: [{ order_id: 'o1', kind: PIN_DRIVER, target_driver_id: 'ghost' }] });
  eq('a driver who is not driving this day cannot be given a delivery', r.pinned, false);
  eq('  and it says so', r.refused && r.refused.reason, 'NOT_KEPT');
  ok('  in words', /not driving this day/.test((r.refused && r.refused.says) || ''), r.refused);
}

console.log('\n== the consequence in the words Lyle compares ==');
{
  const plan = (paid, reloads, finishes = '5:30 PM') => ({
    objective: { paid_minutes: paid, labor_cents: paid * 27, reloads },
    assignments: [{ driver_id: 'ann', driver_name: 'Alton Hixon', finishes,
      stops: [{ order_id: 'x', customer_name: 'X' }] }] });
  const up = changeBetween(plan(300, 1), plan(310, 1, '5:40 PM'));
  eq('ten more minutes', up.headline, '+10 min');
  ok('  same number of loads', up.lines.includes('Same number of loads'), up.lines);
  ok('  all promises still good', up.lines.includes('All customer promises still good'), up.lines);
  ok('  and when he is done now, by first name', up.lines.includes('Alton done about 5:40 PM'), up.lines);
  const down = changeBetween(plan(300, 1), plan(282, 0));
  eq('eighteen fewer minutes', down.headline, '−18 min');
  ok('  and one fewer reload', down.lines.includes('One fewer reload'), down.lines);
  eq('a trivial difference is not reported as a change',
     changeBetween(plan(300, 1), plan(303, 1)).headline, 'No real change in time');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
