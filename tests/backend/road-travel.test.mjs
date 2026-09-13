/* PASS 5.0H.29 — real roads, and the time of day.

   The optimizer has always asked the travel matrix `minutes(a, b, t)` and the
   matrix has always thrown `t` away. So a stop planned for 4pm was costed with
   the morning's traffic, and a plan could look comfortably feasible in the
   office and miss a promised window on the road. That is the difference
   between a capacity draft and a route, and it is what this suite is about.

   No network, no Google, no key. A deterministic provider stands in for the
   road data so the ENGINE's behaviour is what gets tested — which is also how
   this can run in CI forever without a billing account.

     node tests/backend/road-travel.test.mjs */

import { buildOptInput, defaultAssumptions, recommendPlan, estimateMatrix }
  from '../../functions/_lib/optimizer/adapter.mjs';
import { buildRealMatrix, travelBucketFor, TRAVEL_BUCKETS }
  from '../../functions/_lib/geo-provider.mjs';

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
const order = (n, over = {}) => Object.assign({
  id: 'ord_' + n, customer_name: 'C' + n, package: 'JUNIOR', service: 'STACKED',
  amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }], items_je: 1 }, over);
const driver = (n) => ({ id: 'drv_' + n, display_name: 'D' + n });
const truck = (n, cap) => ({ id: 'trk_' + n, driver_id: 'drv_' + n, name: 'T' + n,
  capacity_juniors: cap, capacity_evidence: 'OBSERVED' });
const avail = (n, s = '08:00', e = '18:00') => ({ driver_id: 'drv_' + n, requested_start: s, estimated_end: e });

/* A deterministic stand-in for a road provider: legs in the shape the cache
   stores them, so what is exercised is the real contract. */
function legs(count, minutesFor, milesFor) {
  const out = [];
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      if (i === j) continue;
      out.push({ from: i, to: j, status: 'OK',
        duration_seconds: Math.round(minutesFor(i, j) * 60),
        distance_meters: milesFor ? Math.round(milesFor(i, j) * 1609.344) : undefined });
    }
  }
  return out;
}

console.log('== the day is divided into parts, and they are the right parts ==');
eq('four buckets', TRAVEL_BUCKETS.length, 4);
eq('8:30am is EARLY', travelBucketFor(8 * 60 + 30), 'EARLY');
eq('noon is MIDDAY', travelBucketFor(12 * 60), 'MIDDAY');
eq('3:30pm is AFTERNOON', travelBucketFor(15 * 60 + 30), 'AFTERNOON');
eq('7pm is EVENING', travelBucketFor(19 * 60), 'EVENING');
ok('a plan running past midnight does not crash the travel model',
   typeof travelBucketFor(26 * 60) === 'string' && typeof travelBucketFor(-30) === 'string');

console.log('\n== the provider contract ==');
const flat = buildRealMatrix(legs(4, () => 10, () => 5), { count: 4 });
ok('a complete matrix builds', flat.ok, flat.reason);
eq('and declares its basis', flat.matrix.basis, 'REAL_ROAD_DATA');
eq('and names itself', flat.matrix.providerName, 'road');
eq('and is not degraded', flat.matrix.degraded, false);
eq('a leg to itself is free', flat.matrix.minutes(2, 2, 0), 0);
eq('real road distance is used, not derived from minutes', Math.round(flat.matrix.miles(0, 1, 0)), 5);

const partial = buildRealMatrix(legs(4, () => 10).slice(0, 5), { count: 4 });
ok('an incomplete matrix REFUSES rather than filling gaps', !partial.ok, partial);
ok('and says how far short it is', partial.have < partial.needed, partial);

console.log('\n== a leg the provider could not route fails the whole matrix ==');
const broken = legs(4, () => 10);
broken[3].status = 'ZERO_RESULTS';
const b = buildRealMatrix(broken, { count: 4 });
ok('one unroutable leg means no road matrix', !b.ok, b);

/* ============ PART 14 — afternoon traffic ============ */
console.log('\n== the same trip costs more in the afternoon ==');
const N = 4;                                    // barn + 3 customers
const morning = legs(N, () => 12, () => 6);
const afternoon = legs(N, () => 34, () => 6);   // same roads, worse traffic
const timed = buildRealMatrix({ EARLY: morning, MIDDAY: morning, AFTERNOON: afternoon,
                                EVENING: afternoon }, { count: N });
ok('a time-dependent matrix builds', timed.ok, timed.reason);
eq('it is traffic aware', timed.matrix.trafficAware, true);
eq('9am costs the morning number', timed.matrix.minutes(0, 1, 9 * 60), 12);
eq('4pm costs the afternoon number', timed.matrix.minutes(0, 1, 16 * 60), 34);
eq('and the miles do not change with the traffic',
   Math.round(timed.matrix.miles(0, 1, 9 * 60)), Math.round(timed.matrix.miles(0, 1, 16 * 60)));
ok('peak spread is reported  ' + timed.matrix.peakSpread(), timed.matrix.peakSpread() > 1);

console.log('\n== a promise that survives morning traffic but not afternoon ==');
const plan = (mx) => recommendPlan(buildOptInput({
  orders: [order(1), order(2), order(3, { time_commitment: 'between 3:00 PM and 4:00 PM' })],
  drivers: [driver(1)], trucks: [truck(1, 3)], availability: [avail(1)],
  standards: STANDARDS, loadPoint: BARN, assumptions: defaultAssumptions(), matrix: mx
}));
const allMorning = buildRealMatrix({ EARLY: morning, MIDDAY: morning,
                                     AFTERNOON: morning, EVENING: morning }, { count: N });
const pMorning = plan(allMorning.matrix);
const pTraffic = plan(timed.matrix);
ok('with light traffic all day the plan is feasible', (pMorning.objective || {}).feasible === true,
   pMorning.objective);
/* The point: the SAME orders and the SAME truck, costed with real afternoon
   travel, must not silently keep the same comfortable answer. */
ok('afternoon traffic changes the day  morning=' + (pMorning.objective || {}).paid_minutes +
   ' traffic=' + (pTraffic.objective || {}).paid_minutes,
   (pTraffic.objective || {}).paid_minutes !== (pMorning.objective || {}).paid_minutes,
   { morning: (pMorning.objective || {}).paid_minutes, traffic: (pTraffic.objective || {}).paid_minutes });
const tServed = (p) => (p.assignments || [])
  .reduce((n, a) => n + (a.load_segments || []).reduce((m, s) => m + s.stops, 0), 0);
eq('and nothing is silently dropped', tServed(pTraffic) + (pTraffic.unassigned || []).length, 3);

/* ============ PART 15 — geography ============ */
console.log('\n== two clusters: the optimizer groups them without a cluster algorithm ==');
/* Points 1,2,3 are north; 4,5,6 are south. Within a cluster the hop is short;
   across it is long. Nothing in the solver knows the word "cluster" — the
   matrix alone should make the grouping obvious. */
const NORTH = new Set([1, 2, 3]), SOUTH = new Set([4, 5, 6]);
/* The barn sits between the two. Within a cluster the houses are minutes
   apart; crossing between them is a long drive that no sensible dispatcher
   would do twice in a day. */
const clusterMinutes = (i, j) => {
  if (i === 0 || j === 0) return 20;
  const same = (NORTH.has(i) && NORTH.has(j)) || (SOUTH.has(i) && SOUTH.has(j));
  return same ? 4 : 95;
};
const clustered = buildRealMatrix(legs(7, clusterMinutes, () => 4), { count: 7 });
ok('the cluster matrix builds', clustered.ok, clustered.reason);
/* Each truck holds exactly one cluster's worth, and the day is too short for
   one driver to cover both — so the question the optimizer must answer is not
   "how many drivers" but "which customers go together". */
const pCluster = recommendPlan(buildOptInput({
  orders: [1, 2, 3, 4, 5, 6].map((n) => order(n)),
  drivers: [driver(1), driver(2)],
  /* 5.0H.81E: 3.2 holds one cluster's three Juniors WITH the 5% count, which
     is what "exactly one cluster's worth" has to mean now; 3.0 would force a
     reload and change the question this part asks. */
  trucks: [truck(1, 3.2), truck(2, 3.2)],
  availability: [avail(1, '08:00', '14:00'), avail(2, '08:00', '14:00')],
  standards: STANDARDS, loadPoint: BARN, assumptions: defaultAssumptions(),
  matrix: clustered.matrix
}));
const pointOf = { ord_1: 1, ord_2: 2, ord_3: 3, ord_4: 4, ord_5: 5, ord_6: 6 };
const perDriver = (pCluster.assignments || []).map((a) =>
  (a.load_segments || []).flatMap((s) => (s.orders || []).map((o) => pointOf[o.order_id])));
const pure = perDriver.filter((pts) => pts.length &&
  (pts.every((p) => NORTH.has(p)) || pts.every((p) => SOUTH.has(p))));
ok('each driver stays inside ONE cluster  ' + JSON.stringify(perDriver),
   perDriver.length > 0 && pure.length === perDriver.length, perDriver);
eq('all six customers are served',
   tServed(pCluster) + (pCluster.unassigned || []).length, 6);

/* ============ PART 17 — degraded mode ============ */
console.log('\n== when road data is unavailable the plan says so ==');
const estimated = recommendPlan(buildOptInput({
  orders: [order(1), order(2)], drivers: [driver(1)], trucks: [truck(1, 2)],
  availability: [avail(1)], standards: STANDARDS, loadPoint: BARN,
  assumptions: defaultAssumptions()          // no matrix supplied
}));
eq('the basis is ESTIMATED', estimated.travel_basis, 'ESTIMATED');
eq('it is a capacity draft, not a route', estimated.plan_kind, 'CAPACITY_DRAFT');
eq('and it says the stop order is Harlan’s job',
   estimated.plan_kind_label, 'CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED');
eq('and does not claim road awareness', estimated.stop_order_is_road_aware, false);

console.log('\n== a half-built road matrix is NEVER served as road data ==');
const halfBuilt = buildRealMatrix(legs(3, () => 10).slice(0, 2), { count: 3 });
ok('it refuses to build', !halfBuilt.ok);
const fellBack = recommendPlan(buildOptInput({
  orders: [order(1), order(2)], drivers: [driver(1)], trucks: [truck(1, 2)],
  availability: [avail(1)], standards: STANDARDS, loadPoint: BARN,
  assumptions: defaultAssumptions(), matrix: halfBuilt.matrix   // undefined
}));
eq('the planner falls back to the estimator', fellBack.travel_basis, 'ESTIMATED');
eq('and refuses to claim a road-aware order', fellBack.stop_order_is_road_aware, false);

console.log('\n== with real road data the plan becomes a route ==');
const roadPlan = recommendPlan(buildOptInput({
  orders: [order(1), order(2)], drivers: [driver(1)], trucks: [truck(1, 2)],
  availability: [avail(1)], standards: STANDARDS, loadPoint: BARN,
  assumptions: defaultAssumptions(), matrix: timed.matrix
}));
eq('the basis is REAL_ROAD_DATA', roadPlan.travel_basis, 'REAL_ROAD_DATA');
eq('the plan is a ROUTE', roadPlan.plan_kind, 'ROUTE');
eq('the stop order IS road aware', roadPlan.stop_order_is_road_aware, true);
ok('and Harlan is no longer told to sort the addresses himself',
   !/MANUAL STOP ORDER/.test(roadPlan.plan_kind_label), roadPlan.plan_kind_label);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
