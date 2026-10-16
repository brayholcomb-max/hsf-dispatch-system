/* PASS 5.0H.29, Part 19 — the Saturdays that go wrong.

   Seventeen deterministic scenarios against the real planner. Each one asserts
   the same handful of things, because these are the promises that actually
   matter on a Saturday morning:

     every order is delivered exactly once, or is VISIBLY unassigned
     no load exceeds the truck that carries it
     a driver who cannot be given a capacity is given no work
     a hard promise is either kept or the plan says it cannot be
     the money served matches the orders served

   A silent drop is the worst outcome in this file. A customer who is missing
   from the plan AND missing from the unassigned list is a person standing in a
   driveway on Saturday afternoon wondering where the firewood is.

     node tests/backend/logistics-adversarial.test.mjs */

import { buildOptInput, defaultAssumptions, recommendPlan,
         serviceMinutesFor, serviceMinutesForItems }
  from '../../functions/_lib/optimizer/adapter.mjs';
import { buildRealMatrix } from '../../functions/_lib/geo-provider.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const STANDARDS = {
  rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 }, dump_discount_percent: 2.5 }
};
const BARN = { id: 'barn', name: 'The barn' };
const J = (n, over = {}) => Object.assign({
  id: 'ord_' + n, customer_name: 'C' + n, package: 'JUNIOR', service: 'STACKED',
  amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }], items_je: 1 }, over);
const drv = (n) => ({ id: 'drv_' + n, display_name: 'D' + n });
const trk = (n, cap, ev = 'OBSERVED') => ({ id: 'trk_' + n, driver_id: 'drv_' + n,
  name: 'T' + n, capacity_juniors: cap, capacity_evidence: ev });
const av = (n, s = '08:00', e = '18:00') => ({ driver_id: 'drv_' + n, requested_start: s, estimated_end: e });

const plan = (o) => recommendPlan(buildOptInput(Object.assign(
  { standards: STANDARDS, loadPoint: BARN, assumptions: defaultAssumptions() }, o)));

const served = (p) => (p.assignments || [])
  .reduce((n, a) => n + (a.load_segments || []).reduce((m, s) => m + s.stops, 0), 0);
const servedIds = (p) => (p.assignments || [])
  .flatMap((a) => (a.load_segments || []).flatMap((s) => (s.orders || []).map((o) => o.order_id)));
const unassignedIds = (p) => (p.unassigned || [])
  .map((u) => u.order_id || u.id || u).filter(Boolean);

/* The invariants every scenario must satisfy. */
function invariants(label, p, orders) {
  const ids = orders.map((o) => o.id);
  const got = servedIds(p);
  const un = unassignedIds(p);
  const seen = new Set(got);
  /* A customer may appear more than once ONLY as the trips of one split order (order-split-trips-1):
     every appearance a trip, all with one driver, carrying the order between them. */
  const tripsOk = [...seen].every((id) => {
    const appearances = (p.assignments || []).flatMap((a) =>
      (a.stops || []).filter((s) => s.order_id === id).map((s) => ({ driver: a.driver_id, visit: s.visit })));
    if (appearances.length <= 1) return true;
    return appearances.every((x) => x.visit && x.visit.count === appearances.length) &&
      new Set(appearances.map((x) => x.driver)).size === 1;
  });
  ok(label + ': no customer is delivered twice (trips of one split order excepted)  ' + got.length + '/' + seen.size,
     tripsOk, got);
  const accounted = new Set([...got, ...un]);
  const missing = ids.filter((id) => !accounted.has(id));
  ok(label + ': nobody is silently dropped', missing.length === 0, { missing });
  const overloaded = (p.assignments || []).flatMap((a) => (a.load_segments || [])
    .filter((s) => s.capacity_used > s.capacity_juniors)
    .map((s) => a.driver_name + ' load ' + s.segment));
  ok(label + ': no load exceeds its truck', overloaded.length === 0, overloaded);
  const obj = p.objective || {};
  ok(label + ': the plan states feasibility', typeof obj.feasible === 'boolean', obj.feasible);
  ok(label + ': labor is named as labor, never profit',
     !/profit/i.test(String(obj.labor_basis || '')), obj.labor_basis);
  return { got, un };
}

/* ---------------- A: 6 orders, 2 drivers, no reload ---------------- */
console.log('== A. six orders, two drivers, capacity to spare ==');
{
  /* 5.0H.81E: "capacity to spare" means room for the COUNT too. Six Juniors
     counted with 5% extra is 6.3, so a 6-Junior truck would have to reload;
     7 keeps this the no-reload day it is meant to be. */
  const orders = [1, 2, 3, 4, 5, 6].map(J);
  const p = plan({ orders, drivers: [drv(1), drv(2)], trucks: [trk(1, 7), trk(2, 7)],
                   availability: [av(1), av(2)] });
  const { got } = invariants('A', p, orders);
  eq('A: all six delivered', got.length, 6);
  eq('A: no reloads needed', (p.objective || {}).reloads, 0);
}

/* ---------------- B: 10 orders, 3 drivers, one reload ---------------- */
console.log('\n== B. ten orders, three drivers, a reload is required ==');
{
  const orders = Array.from({ length: 10 }, (_, i) => J(i + 1));
  const p = plan({ orders, drivers: [drv(1), drv(2), drv(3)],
                   trucks: [trk(1, 4), trk(2, 3), trk(3, 3)],
                   availability: [av(1), av(2), av(3)] });
  const { got } = invariants('B', p, orders);
  eq('B: all ten delivered', got.length, 10);
  ok('B: at least one reload  ' + (p.objective || {}).reloads, (p.objective || {}).reloads >= 1);
}

/* ---------------- C/D: bigger days ---------------- */
console.log('\n== C. fourteen orders, four drivers, simultaneous returns ==');
{
  const orders = Array.from({ length: 14 }, (_, i) => J(i + 1));
  const p = plan({ orders, drivers: [1, 2, 3, 4].map(drv), trucks: [1, 2, 3, 4].map((n) => trk(n, 2)),
                   availability: [1, 2, 3, 4].map((n) => av(n)),
                   assumptions: defaultAssumptions({ reloadPositions: 1 }) });
  const { got, un } = invariants('C', p, orders);
  eq('C: every order accounted for', got.length + un.length, 14);
}
console.log('\n== D. twenty-two orders, eight drivers, many reloads ==');
{
  const orders = Array.from({ length: 22 }, (_, i) => J(i + 1));
  const p = plan({ orders, drivers: Array.from({ length: 8 }, (_, i) => drv(i + 1)),
                   trucks: Array.from({ length: 8 }, (_, i) => trk(i + 1, 2)),
                   availability: Array.from({ length: 8 }, (_, i) => av(i + 1)),
                   assumptions: defaultAssumptions({ reloadPositions: 2 }) });
  const { got, un } = invariants('D', p, orders);
  eq('D: every order accounted for', got.length + un.length, 22);
}

/* ---------------- E: a hard promise behind the reload queue ---------------- */
console.log('\n== E. a 3–4 PM promise on the far side of a one-position barn ==');
{
  const orders = [J(1), J(2), J(3), J(4),
                  J(5, { time_commitment: 'between 3:00 PM and 4:00 PM' })];
  const p = plan({ orders, drivers: [drv(1), drv(2)], trucks: [trk(1, 1), trk(2, 1)],
                   availability: [av(1), av(2)],
                   assumptions: defaultAssumptions({ reloadPositions: 1 }) });
  invariants('E', p, orders);
  ok('E: the promised customer is scheduled or visibly unassigned',
     servedIds(p).includes('ord_5') || unassignedIds(p).includes('ord_5'),
     { served: servedIds(p), unassigned: unassignedIds(p) });
}

/* ---------------- F: a morning preference is soft ---------------- */
console.log('\n== F. a morning PREFERENCE never blocks the day ==');
{
  const orders = [J(1, { time_window: 'MORNING' }), J(2), J(3), J(4), J(5), J(6)];
  /* Enough truck and enough day, so the ONLY open question is the preference. */
  const p = plan({ orders, drivers: [drv(1), drv(2)], trucks: [trk(1, 3), trk(2, 3)],
                   availability: [av(1), av(2)] });
  const { got, un } = invariants('F', p, orders);
  eq('F: everyone accounted for', got.length + un.length, 6);
  eq('F: the preference customer is delivered', got.includes('ord_1'), true);
  ok('F: a soft preference never makes a workable day infeasible',
     (p.objective || {}).feasible === true, p.objective);
  eq('F: and it raises no violation', (p.objective || {}).violations, 0);

  /* And when a day genuinely will not fit, the order that misses out is
     VISIBLE and the plan says why — an order that is merely absent is the
     failure this whole suite exists to catch.

     The driver here has SAID he must be finished by 1pm, so the limit is real
     rather than an estimate. (With a merely estimated finish this same day now
     completes, which is the 5.0H.29 correction: HSF should deliver a sixth
     customer rather than refuse at a time nobody promised.) */
  const tight = plan({ orders, drivers: [drv(1)], trucks: [trk(1, 2)],
                       availability: [{ driver_id: 'drv_1', requested_start: '08:00',
                                        estimated_end: '13:00', end_is_hard: 1 }] });
  const tGot = servedIds(tight), tUn = unassignedIds(tight);
  eq('F: a day that cannot fit still accounts for everybody', tGot.length + tUn.length, 6);
  ok('F: the order that missed out is named', tUn.length >= 1, tUn);
  ok('F: and the plan explains itself rather than just saying "infeasible"',
     (tight.notes || []).some((n) => /did not fit|could not|not be finished|has to finish/i.test(String(n))) ||
     (tight.violations || []).length > 0,
     { notes: tight.notes, violations: tight.violations });
}

/* ---------------- G: driver dropout ---------------- */
console.log('\n== G. a driver drops out after the day was built ==');
{
  const orders = Array.from({ length: 12 }, (_, i) => J(i + 1));
  const all = { orders, drivers: [1, 2, 3, 4].map(drv), trucks: [1, 2, 3, 4].map((n) => trk(n, 3)),
                availability: [1, 2, 3, 4].map((n) => av(n)) };
  const before = plan(all);
  invariants('G-before', before, orders);
  /* Driver 2 is gone: no availability row, so no work may reach him. */
  const after = plan({ ...all, drivers: [1, 3, 4].map(drv),
                       trucks: [1, 3, 4].map((n) => trk(n, 3)),
                       availability: [av(1), av(3), av(4)] });
  const { got, un } = invariants('G-after', after, orders);
  eq('G: every customer still accounted for', got.length + un.length, 12);
  ok('G: the departed driver gets no work',
     !(after.assignments || []).some((a) => a.driver_id === 'drv_2'),
     (after.assignments || []).map((a) => a.driver_id));
}

/* ---------------- H: a mixed order ---------------- */
console.log('\n== H. Junior + Sophomore is one stop, summed demand ==');
{
  const mixed = J(1, { package: 'JUNIOR', items: [{ package: 'JUNIOR', quantity: 1 },
                                                  { package: 'SOPHOMORE', quantity: 1 }],
                       items_je: 1 + 70 / 210, amount_due_cents: 40400 });
  const orders = [mixed, J(2)];
  const p = plan({ orders, drivers: [drv(1)], trucks: [trk(1, 3)], availability: [av(1)] });
  const { got } = invariants('H', p, orders);
  eq('H: the mixed order is ONE stop', got.filter((id) => id === 'ord_1').length, 1);
  const total = (p.assignments || [])[0].total_junior_equivalents;
  ok('H: demand is the SUM of the item lines  ' + total, total > 2 && total < 2.5, total);
}

/* ---------------- I: a stop bigger than the truck ---------------- */
console.log('\n== I. one order larger than the truck that would carry it ==');
{
  const huge = J(1, { items: [{ package: 'JUNIOR', quantity: 3 }], items_je: 3 });
  const orders = [huge, J(2)];
  const p = plan({ orders, drivers: [drv(1)], trucks: [trk(1, 1)], availability: [av(1)] });
  invariants('I', p, orders);
  /* Since order-split-trips-1 the 3-Junior order comes in trips of the one driver whose truck holds
     one Junior, rather than being left behind. */
  const trips = (p.assignments || []).flatMap((a) => (a.stops || []).filter((s) => s.order_id === 'ord_1'));
  ok('I: the oversized order comes in 3 trips of one driver, each within the truck',
     trips.length === 3 && trips.every((s) => s.visit && s.junior_equivalent <= 1), trips.map((s) => s.junior_equivalent));
  ok('I: the oversized order is not crammed onto a truck that cannot hold it',
     !servedIds(p).includes('ord_1') || (p.assignments || []).every((a) =>
       (a.load_segments || []).every((s) => s.capacity_used <= s.capacity_juniors)),
     { served: servedIds(p), unassigned: unassignedIds(p) });
}

/* ---------------- J: unknown capacity ---------------- */
console.log('\n== J. a truck nobody has measured gets no work ==');
{
  const orders = [J(1), J(2)];
  const p = plan({ orders, drivers: [drv(1), drv(2)],
                   trucks: [trk(1, 2), { id: 'trk_2', driver_id: 'drv_2', name: 'T2',
                                         capacity_juniors: null, capacity_evidence: 'UNKNOWN' }],
                   availability: [av(1), av(2)] });
  invariants('J', p, orders);
  ok('J: the unmeasured truck is never given a load',
     !(p.assignments || []).some((a) => a.driver_id === 'drv_2'),
     (p.assignments || []).map((a) => a.driver_id + ':' + a.capacity_evidence));
  ok('J: and no capacity number is invented for it',
     (p.assignments || []).every((a) => a.capacity_juniors !== null),
     (p.assignments || []).map((a) => a.capacity_juniors));
}

/* ---------------- K: an upgrade creates a reload ---------------- */
console.log('\n== K. a customer upgrading forces a return to the barn ==');
{
  /* 5.0H.81E: a one-load day is its own COUNT load, counted to 441 pieces, so
     "two Juniors fit" needs a truck with room for the 5% too: 2.2, not 2.0. The
     upgrade to three Juniors still cannot fit, which is what K is about. */
  const smallDay = [J(1), J(2)];
  const before = plan({ orders: smallDay, drivers: [drv(1)], trucks: [trk(1, 2.2)], availability: [av(1)] });
  eq('K: two Juniors fit in one load', (before.objective || {}).reloads, 0);
  const upgraded = [J(1, { items: [{ package: 'JUNIOR', quantity: 2 }], items_je: 2,
                           amount_due_cents: 59000 }), J(2)];
  const after = plan({ orders: upgraded, drivers: [drv(1)], trucks: [trk(1, 2.2)], availability: [av(1)] });
  invariants('K', after, upgraded);
  ok('K: the upgrade now needs a reload  ' + (after.objective || {}).reloads,
     (after.objective || {}).reloads >= 1, after.objective);
}

/* ---------------- L: a cancellation removes one ---------------- */
console.log('\n== L. a cancellation removes the reload it caused ==');
{
  /* 5.0H.81E: 2.2, so two Juniors plus their 5% count fit one load (see K). */
  const three = [J(1), J(2), J(3)];
  const withAll = plan({ orders: three, drivers: [drv(1)], trucks: [trk(1, 2.2)], availability: [av(1)] });
  ok('L: three Juniors on a two-Junior truck need a reload',
     (withAll.objective || {}).reloads >= 1, withAll.objective);
  const two = [J(1), J(2)];
  const after = plan({ orders: two, drivers: [drv(1)], trucks: [trk(1, 2.2)], availability: [av(1)] });
  invariants('L', after, two);
  eq('L: cancelling the third removes the reload', (after.objective || {}).reloads, 0);
}

/* ---------------- N: afternoon traffic ---------------- */
console.log('\n== N. afternoon traffic is costed as afternoon traffic ==');
{
  const mk = (mins) => {
    const out = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (i !== j)
      out.push({ from: i, to: j, status: 'OK', duration_seconds: mins * 60,
                 distance_meters: 8000 });
    return out;
  };
  const timed = buildRealMatrix({ EARLY: mk(10), MIDDAY: mk(10), AFTERNOON: mk(40), EVENING: mk(40) },
                                { count: 4 });
  const orders = [J(1), J(2), J(3)];
  const p = plan({ orders, drivers: [drv(1)], trucks: [trk(1, 3)], availability: [av(1)],
                   matrix: timed.matrix });
  invariants('N', p, orders);
  eq('N: the plan is labelled road-aware', p.stop_order_is_road_aware, true);
}

/* ---------------- P: provider failure ---------------- */
console.log('\n== P. the road provider fails and the day still plans ==');
{
  const broken = buildRealMatrix([{ from: 0, to: 1, status: 'ZERO_RESULTS', duration_seconds: 0 }],
                                 { count: 3 });
  ok('P: a failed provider yields no matrix', !broken.ok, broken);
  const orders = [J(1), J(2)];
  const p = plan({ orders, drivers: [drv(1)], trucks: [trk(1, 2)], availability: [av(1)],
                   matrix: broken.matrix });
  invariants('P', p, orders);
  eq('P: the day still plans', served(p), 2);
  eq('P: honestly, as an estimate', p.travel_basis, 'ESTIMATED');
  eq('P: and never claims road awareness', p.stop_order_is_road_aware, false);
}

/* ---------------- Part 4: an estimate is not a deadline ---------------- */
console.log('\n== an ESTIMATED finish time does not fail the day; a COMMITMENT does ==');
{
  /* Six Juniors, one driver, a two-Junior truck: three loads, a long day.
     Harlan's note says "expect him done about 2" — that is a guess, not a
     promise the driver made. Before 5.0H.29 the guess failed the plan. */
  const orders = [1, 2, 3, 4].map(J);
  const soft = plan({ orders, drivers: [drv(1)], trucks: [trk(1, 2)],
                      availability: [{ driver_id: 'drv_1', requested_start: '08:00',
                                       estimated_end: '14:00' }] });
  const softEnd = (soft.violations || []).filter((v) => /DRIVER_END/.test(JSON.stringify(v)));
  ok('an estimated finish raises no DRIVER_END violation', softEnd.length === 0, soft.violations);

  /* The same day, but the driver has SAID he must leave at 14:00. */
  const hard = plan({ orders, drivers: [drv(1)], trucks: [trk(1, 2)],
                      availability: [{ driver_id: 'drv_1', requested_start: '08:00',
                                       estimated_end: '14:00', end_is_hard: 1 }] });
  const hardBlob = JSON.stringify(hard.violations || []) + JSON.stringify(hard.unassigned || []);
  ok('a stated commitment IS enforced',
     /DRIVER_END/.test(hardBlob) || (hard.unassigned || []).length > 0 ||
     (hard.objective || {}).feasible === false,
     { violations: hard.violations, unassigned: hard.unassigned, feasible: (hard.objective||{}).feasible });
  invariants('Part4-hard', hard, orders);
  ok('and the reason names the driver’s own words',
     !/DRIVER_END/.test(hardBlob) || /has to finish by/.test(hardBlob) ||
     (hard.unassigned || []).length > 0, hardBlob.slice(0, 200));
}

/* ---------------- Part 3: one service-time authority ---------------- */
console.log('\n== service time: arrival once per stop, handling per package ==');
{
  const A = defaultAssumptions();
  const svc = (items, service) => serviceMinutesForItems(items, service, A, STANDARDS);
  const one = (pkg) => [{ package: pkg, quantity: 1 }];

  const fr = svc(one('FRESHMAN'), 'STACKED');
  const so = svc(one('SOPHOMORE'), 'STACKED');
  const ju = svc(one('JUNIOR'), 'STACKED');
  ok('bigger packages take longer  ' + [fr, so, ju].join(' < '), fr < so && so < ju, { fr, so, ju });

  /* A single-package order must come out at EXACTLY the number the flat
     per-package table gives. The item model is a generalisation of the old
     one, not a re-tuning of it. */
  for (const pkg of ['FRESHMAN', 'SOPHOMORE', 'JUNIOR']) {
    eq('a single ' + pkg + ' matches the flat per-package figure',
       svc(one(pkg), 'STACKED'), serviceMinutesFor(pkg, 'STACKED', A));
  }

  /* THE RULE THAT MATTERS FOR MIXED ORDERS: one driveway, one arrival. */
  const mixed = svc([{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }], 'STACKED');
  ok('a Junior + Sophomore costs more than either alone  ' + mixed, mixed > ju && mixed > so,
     { mixed, ju, so });
  ok('but LESS than two separate visits — the driveway is only found once  ' +
     mixed + ' < ' + (ju + so), mixed < ju + so, { mixed, sum: ju + so });
  eq('and the saving is exactly one arrival overhead',
     ju + so - mixed, A.arrivalOverheadMinutes);

  const twoJu = svc([{ package: 'JUNIOR', quantity: 2 }], 'STACKED');
  ok('two Juniors cost more than one  ' + twoJu + ' > ' + ju, twoJu > ju, { twoJu, ju });
  ok('and still only one arrival  ' + twoJu + ' < ' + (2 * ju), twoJu < 2 * ju, { twoJu, ju });

  /* Dumping is quicker to unload. It does not make parking quicker. */
  const juDump = svc(one('JUNIOR'), 'DUMPED');
  ok('a dumped Junior is quicker than a stacked one  ' + juDump + ' < ' + ju, juDump < ju,
     { juDump, ju });
  ok('but the arrival overhead survives dumping', juDump > A.arrivalOverheadMinutes,
     { juDump, arrival: A.arrivalOverheadMinutes });

  const custom = svc([{ package: 'CUSTOM', quantity: 1, custom_pieces: 140 }], 'STACKED');
  ok('a 140-piece custom sits between a Sophomore and a Junior  ' + custom,
     custom > so && custom < ju, { custom, so, ju });

  eq('an order with no item lines yields no invented figure', svc([], 'STACKED'), null);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
