/* COUNT / NO COUNT IS DERIVED BY THE ENGINE (5.0H.81E, Stage C1)
 *
 * The rule, per driver:
 *   - a barn departure with another reload after it is NO COUNT (fill the truck);
 *   - the driver's last departure to make deliveries is COUNT, one total target
 *     of ceil(remaining pieces x 1.05);
 *   - that target is wood, so it has to fit the truck. If it does not, earlier
 *     work is repartitioned or the needed reload is added. Never an overload,
 *     never a silent cap, never a question to Lyle.
 *
 * Pure checks on the real solver, the approval pagett and the one derivation
 * (vendor/optimizer/count.ts). No server, no database, a fixed road grid.
 * Numbers follow the directive's synthetic tests 1-9; tests 10-12 need the
 * server and the Driver and live in the Stage C2 suites.
 */
import { buildOptInput, defaultAssumptions, recommendPlan } from '../../functions/_lib/optimizer/adapter.mjs';
import { planWithPins, changeBetween, PIN_DRIVER } from '../../functions/_lib/route-pins.mjs';
import { packLoads } from '../../functions/_lib/loads.mjs';
import { countTargetPieces, deriveBarnEvents, inventoryViolations, repairFinalLoad }
  from '../../functions/_lib/optimizer/vendor/optimizer/count.ts';
import { keepsPromise } from '../../functions/_lib/route-view.mjs';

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
  items: [{ package: pkg, quantity: 1, custom_pieces: extra.custom_pieces }], ...extra });
const custom = (i, pieces, extra = {}) => order(i, 'CUSTOM', { custom_pieces: pieces, ...extra });

/* A ring of customers around the barn at (0,0); point 0 is the barn. */
const ring = (n) => [[0, 0]].concat(Array.from({ length: n }, (_, i) => [1 + (i % 3), 1 + Math.floor(i / 3)]));

const dayOf = ({ orders, drivers, capacities, points }) => (extra) => buildOptInput({
  orders, standards: STD, assumptions: defaultAssumptions(),
  loadPoint: { id: 'barn', name: 'The barn' },
  drivers: drivers.map((id) => ({ id, display_name: id, training_status: 'READY' })),
  trucks: drivers.map((id, i) => ({ id: 't' + i, driver_id: id,
    capacity_evidence: 'OBSERVED', capacity_juniors: capacities[i] })),
  availability: drivers.map((id) => ({ driver_id: id, response: 'YES' })),
  matrix: gridMatrix(points || ring(orders.length)), ...(extra || {}) });
const plan = (cfg) => recommendPlan(dayOf(cfg)({}));
const asg = (p, id) => (p.assignments || []).find((a) => a.driver_id === id) || null;
const kinds = (a) => (a ? a.barn_events.map((e) => e.count) : []);
const served = (p) => (p.assignments || []).reduce((n, a) => n + a.stops.length, 0);

/* Every assignment's derived day obeys the physical invariants, and its stops
   are exactly the deliveries its barn events account for. */
function physicallyConsistent(label, p) {
  for (const a of (p.assignments || [])) {
    const bad = inventoryViolations(a.barn_events, a.stops.map((s) => s.order_id));
    ok(label + ': ' + a.driver_id + '\'s inventory is physically consistent', bad.length === 0, bad);
    const cap = a.capacity_juniors;
    ok(label + ':   and no departure carries more than the truck',
       a.barn_events.every((e) => e.outbound_je <= cap + 1e-9),
       a.barn_events.map((e) => [e.count, e.outbound_je, cap]));
    ok(label + ':   and the plan has no COUNT_TARGET violation',
       !(p.violations || []).some((v) => v.kind === 'COUNT_TARGET'), p.violations);
  }
}

console.log('\n== the target is ceil(pieces x 1.05), always rounded up ==');
eq('280 pieces count to 294', countTargetPieces(280), 294);
eq('221 pieces count to 233, not 232 (232.05 rounds UP)', countTargetPieces(221), 233);
eq('1 piece counts to 2 (1.05 rounds UP)', countTargetPieces(1), 2);
eq('210 pieces count to 221 (220.5 rounds up)', countTargetPieces(210), 221);
eq('420 pieces count to 441', countTargetPieces(420), 441);
eq('70 + 210 = 280 is one total, 294', countTargetPieces(70 + 210), 294);

console.log('\n== TEST 1: one driver, two Juniors per load, four deliveries ==');
{
  const p = plan({ orders: [order(1), order(2), order(3), order(4)], drivers: ['alton'], capacities: [2.2] });
  const a = asg(p, 'alton');
  eq('all four are delivered', served(p), 4);
  eq('LOAD 1 NO COUNT, then LOAD 2 COUNT', kinds(a), ['NO_COUNT', 'COUNT']);
  eq('  two deliveries on each', a.barn_events.map((e) => e.deliveries), [2, 2]);
  eq('  the COUNT target is ceil(420 x 1.05)', a.barn_events[1].count_target_pieces, 441);
  eq('  NO COUNT has no target at all', a.barn_events[0].count_target_pieces, null);
  eq('  the plan\'s load segments carry the same answer', a.load_segments.map((s) => s.count), ['NO_COUNT', 'COUNT']);
  eq('  customer counters stay exact: each stop still owes 210 pieces',
     a.stops.map((s) => s.pieces), [210, 210, 210, 210]);
  physicallyConsistent('test 1', p);
  /* The approval pagett walks the approved order through the same rule. */
  const packed = packLoads(a.stops.map((s) => ({ id: s.order_id, je: s.junior_equivalent, pieces: s.pieces })), 2.2);
  eq('  and approval bands the day the same way', packed.barnEvents.map((e) => [e.count, e.deliveries, e.count_target_pieces]),
     a.barn_events.map((e) => [e.count, e.deliveries, e.count_target_pieces]));
}

console.log('\n== TEST 2: the last customer cancels before LOAD 1 ==');
{
  const cfg = { orders: [order(1), order(2), order(3), order(4)], drivers: ['alton'], capacities: [3.2] };
  const before = plan(cfg);
  const b = asg(before, 'alton');
  eq('before: NO COUNT then COUNT', kinds(b), ['NO_COUNT', 'COUNT']);
  const after = plan({ ...cfg, orders: cfg.orders.slice(0, 3) });
  const a = asg(after, 'alton');
  eq('after: the reload is gone and the one load is COUNT', kinds(a), ['COUNT']);
  eq('  with the new target, ceil(630 x 1.05)', a.barn_events[0].count_target_pieces, 662);
  ok('  and no stale NO COUNT survives', !a.load_segments.some((s) => s.count === 'NO_COUNT'), a.load_segments.map((s) => s.count));
  ok('  the day finishes earlier', a.paid_minutes < b.paid_minutes, { before: b.paid_minutes, after: a.paid_minutes });
  const cb = changeBetween(before, after);
  ok('  and the consequence says one fewer reload', /fewer reload/.test(cb.headline + ' ' + (cb.lines || []).join(' ')), cb);
  physicallyConsistent('test 2', after);
}

console.log('\n== TEST 3: a new order arrives before LOAD 1 ==');
{
  const cfg = { orders: [order(1), order(2), order(3)], drivers: ['alton'], capacities: [3.2] };
  const before = plan(cfg);
  eq('before: one COUNT load', kinds(asg(before, 'alton')), ['COUNT']);
  const after = plan({ ...cfg, orders: cfg.orders.concat([order(4)]) });
  const a = asg(after, 'alton');
  eq('after: the current departure became NO COUNT and a counted reload follows', kinds(a), ['NO_COUNT', 'COUNT']);
  ok('  the arrival times moved with it', a.paid_minutes > asg(before, 'alton').paid_minutes,
     { before: asg(before, 'alton').paid_minutes, after: a.paid_minutes });
  physicallyConsistent('test 3', after);
}

console.log('\n== TEST 4: a cancellation after LOAD 1 has left as NO COUNT ==');
{
  const J = (id) => ({ id, je: 1, pieces: 210 });
  const planned = deriveBarnEvents([[J('o1'), J('o2'), J('o3')], [J('o4')]], 3.2);
  eq('planned: NO COUNT then COUNT', planned.map((e) => e.count), ['NO_COUNT', 'COUNT']);
  const executed = [{ load_index: 1, count: planned[0].count, count_target_pieces: planned[0].count_target_pieces }];
  const after = deriveBarnEvents([[J('o1'), J('o2'), J('o3')]], 3.2, executed);
  eq('after o4 cancels: load 1 is still NO COUNT, as it happened', after.map((e) => [e.count, e.executed]), [['NO_COUNT', true]]);
  eq('  and there is no future COUNT at all', after.filter((e) => !e.executed).length, 0);
  eq('  and the day is physically consistent', inventoryViolations(after, ['o1', 'o2', 'o3']), []);
}

console.log('\n== TEST 5: a new order after the COUNT load departed ==');
{
  const J = (id) => ({ id, je: 1, pieces: 210 });
  const executed = [{ load_index: 1, count: 'COUNT', count_target_pieces: 662 }];
  const after = deriveBarnEvents([[J('o1'), J('o2'), J('o3')], [J('o4')]], 3.2, executed);
  eq('the counted load stays COUNT 662, historically', [after[0].count, after[0].count_target_pieces, after[0].executed], ['COUNT', 662, true]);
  eq('  and the new future final load is COUNT too', [after[1].count, after[1].count_target_pieces, after[1].executed], ['COUNT', 221, false]);
  eq('  counting twice is truthful here, and consistent', inventoryViolations(after, ['o1', 'o2', 'o3', 'o4']), []);
}

console.log('\n== TEST 6: 100% fits the truck, 105% does not ==');
{
  const p = plan({ orders: [order(1), order(2), order(3), order(4)], drivers: ['alton'], capacities: [2.0] });
  const a = asg(p, 'alton');
  eq('every delivery is still made', served(p), 4);
  eq('  with the exact demand: 840 pieces across the stops', a.stops.reduce((n, s) => n + s.pieces, 0), 840);
  const last = a.barn_events[a.barn_events.length - 1];
  ok('the final COUNT target fits the 2.0 truck', last.count === 'COUNT' && last.count_target_je <= 2.0 + 1e-9, last);
  ok('  which took a repartition: more than two loads', a.barn_events.length > 2, kinds(a));
  physicallyConsistent('test 6', p);
  /* The pagett, given the naive 2 + 2 walk, repairs it the same way. */
  const packed = packLoads([1, 2, 3, 4].map((i) => ({ id: 'o' + i, je: 1, pieces: 210 })), 2.0);
  ok('  the approval pagett never overloads: final target within the truck',
     packed.countTargetFits && packed.barnEvents.every((e) => e.outbound_je <= 2.0 + 1e-9), packed.barnEvents);
  eq('  and moves the boundary rather than dropping anyone', packed.barnEvents.reduce((n, e) => n + e.deliveries, 0), 4);
  /* Moving work into the previous NO COUNT load is preferred when it has room. */
  const shifted = repairFinalLoad([[{ id: 'a', je: 1, pieces: 210 }], [{ id: 'b', je: 1, pieces: 210 }, { id: 'c', je: 1, pieces: 210 }]], 2.05);
  eq('  a boundary moves earlier when the NO COUNT load has room', shifted.map((l) => l.map((x) => x.id)), [['a', 'b'], ['c']]);
  /* One delivery that fits the truck goes; its 5% spare is best effort (owner, 2026-10-02). */
  const lonePack = packLoads([{ id: 'x', je: 205 / 210, pieces: 205 }], 1.0);
  eq('  a single delivery that fits is accepted, its spare best effort', lonePack.countTargetFits, true);
  const lone = plan({ orders: [custom(1, 205)], drivers: ['alton'], capacities: [1.0] });
  ok('  and the planner delivers it with no COUNT_TARGET violation',
     served(lone) === 1 && !(lone.violations || []).some((v) => v.kind === 'COUNT_TARGET'),
     { served: served(lone), violations: lone.violations });
  /* Silas's case: one Junior (221 counted = 1.0524 JE) on a 1.05 truck. */
  const silas = plan({ orders: [order(1)], drivers: ['alton'], capacities: [1.05] });
  eq('  a Junior on a 1.05 truck is delivered', served(silas), 1);
  /* A delivery bigger than the truck is still refused. */
  const tooBig = packLoads([{ id: 'x', je: 1.2, pieces: 252 }], 1.0);
  eq('  a single delivery larger than the truck is still not a fit', tooBig.countTargetFits, false);
  /* Two deliveries still repartition until their spare fits. */
  const two = packLoads([{ id: 'a', je: 1, pieces: 210 }, { id: 'b', je: 1, pieces: 210 }], 2.05);
  ok('  two deliveries still keep the 5% rule (split, final target within the truck)',
     two.countTargetFits && two.barnEvents.length === 2, two.barnEvents);
}

console.log('\n== TEST 7: three drivers with different trucks ==');
{
  const orders = Array.from({ length: 9 }, (_, i) => order(i + 1));
  const p = plan({ orders, drivers: ['ann', 'ben', 'cal'], capacities: [2.2, 3.2, 1.1] });
  eq('all nine are delivered', served(p), 9);
  const active = (p.assignments || []).filter((a) => a.stops.length);
  ok('more than one driver is working', active.length > 1, active.map((a) => a.driver_id));
  for (const a of active) {
    const k = kinds(a);
    eq('  ' + a.driver_id + ' has exactly one COUNT', k.filter((x) => x === 'COUNT').length, 1);
    eq('  ' + a.driver_id + '\'s COUNT is his own last departure', k[k.length - 1], 'COUNT');
  }
  physicallyConsistent('test 7', p);
}

console.log('\n== TEST 8: Lyle moves a delivery from one driver to another ==');
{
  const cfg = { orders: [order(1), order(2), order(3), order(4), order(5)], drivers: ['ann', 'ben'], capacities: [2.2, 2.2] };
  const build = dayOf(cfg);
  const suggested = recommendPlan(build({}));
  const holders = (suggested.assignments || []).filter((a) => a.stops.length);
  const from = holders.slice().sort((x, y) => y.stops.length - x.stops.length)[0];
  /* A plan lists only drivers with work; the receiver may have none yet. */
  const to = { driver_id: cfg.drivers.find((d) => d !== from.driver_id) };
  const moving = from.stops[from.stops.length - 1].order_id;
  const r = planWithPins({ build, recommend: recommendPlan, suggested,
    pins: [{ order_id: moving, kind: PIN_DRIVER, target_driver_id: to.driver_id }] });
  ok('the move is accepted', r.pinned === true, r.refused || r);
  if (r.pinned) {
    const A = asg(r.plan, from.driver_id), B = asg(r.plan, to.driver_id);
    ok('  the delivery is with the new driver', B && B.stops.some((s) => s.order_id === moving));
    eq('  both drivers\' barn events were derived from their new loads',
       [A ? A.barn_events.reduce((n, e) => n + e.deliveries, 0) : 0, B.barn_events.reduce((n, e) => n + e.deliveries, 0)],
       [A ? A.stops.length : 0, B.stops.length]);
    ok('  the receiving driver\'s last departure is COUNT', kinds(B)[kinds(B).length - 1] === 'COUNT', kinds(B));
    const c = changeBetween(suggested, r.plan);
    ok('  and Lyle sees a concise consequence, not load work', typeof c.headline === 'string' && c.headline.length > 0 && c.headline.length < 120, c.headline);
    physicallyConsistent('test 8', r.plan);
  }
}

console.log('\n== TEST 9: a fuller truck would break a promise ==');
{
  /* o1 is seven minutes from the barn and promised before 10:00, and the whole
     55-minute visit has to fit. Startup is 8 minutes from 8:00. One Junior loads
     in 10 + 22 = 32 minutes: leave 8:40, done 9:42. Two Juniors load in 54:
     leave 9:02, done 10:04. Both fit a 2.2 truck, so only the lighter first load
     keeps the promise, at the cost of a reload. (A 9:00 promise cannot be kept
     by any plan, which is why this is 10:00.) */
  const p = plan({ orders: [order(1, 'JUNIOR', { time_commitment: 'before 10:00am', time_window: 'before 10:00am' }), order(2)],
    drivers: ['alton'], capacities: [2.2], points: [[0, 0], [1, 0], [6, 6]] });
  const a = asg(p, 'alton');
  eq('both are delivered', served(p), 2);
  const first = a.stops.find((s) => s.order_id === 'o1');
  ok('  the promise is kept', keepsPromise(first) !== false, first);
  eq('  by NOT filling the first load: two departures', kinds(a), ['NO_COUNT', 'COUNT']);
  physicallyConsistent('test 9', p);
}

console.log('\n== SCALE: the derivation is part of planning, not a second pass ==');
for (const [n, drivers, caps] of [[4, ['a'], [2.2]], [15, ['a', 'b', 'c'], [2.2, 3.2, 2.65]], [20, ['a', 'b', 'c', 'd'], [2.2, 3.2, 2.65, 1.1]]]) {
  const orders = Array.from({ length: n }, (_, i) => (i % 5 === 4 ? custom(i + 1, 140) : order(i + 1)));
  const t0 = Date.now();
  const p = plan({ orders, drivers, capacities: caps });
  const ms = Date.now() - t0;
  console.log('  ' + n + ' deliveries, ' + drivers.length + ' driver(s): planned in ' + ms + ' ms');
  eq('  ' + n + ' deliveries are all served', served(p), n);
  physicallyConsistent(n + ' deliveries', p);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
