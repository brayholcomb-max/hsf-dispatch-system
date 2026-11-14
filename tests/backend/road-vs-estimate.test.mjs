/* PASS 5.0H.30, Part 13 — what actually changes when geography becomes real.

   The estimator says every customer is 12 minutes from every other customer and
   15 minutes from the barn. That is not a route; it is a shape with no map
   under it, which is why the plan has always been labelled CAPACITY DRAFT and
   why Harlan has always had to sort the addresses himself.

   This suite puts the SAME orders through both travel models and measures the
   difference, so "road data is worth paying for" is a number rather than an
   opinion.

   Deterministic road fixture, no network.
     node tests/backend/road-vs-estimate.test.mjs */

import { buildOptInput, defaultAssumptions, recommendPlan }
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
const trk = (n, cap) => ({ id: 'trk_' + n, driver_id: 'drv_' + n, name: 'T' + n,
  capacity_juniors: cap, capacity_evidence: 'OBSERVED' });
const av = (n) => ({ driver_id: 'drv_' + n, requested_start: '08:00', estimated_end: '18:00' });

/* A shape like the real service area: a cluster near the barn, a cluster out
   past it, and one customer a long way off on his own. Numbers are minutes. */
const COORD = [
  [0, 0],        // 0 barn
  [3, 1],        // 1 near
  [4, 2],        // 2 near
  [2, 3],        // 3 near
  [26, 4],       // 4 far cluster
  [27, 6],       // 5 far cluster
  [28, 3]        // 6 far cluster
];
const roadMinutes = (i, j) => {
  const dx = COORD[i][0] - COORD[j][0], dy = COORD[i][1] - COORD[j][1];
  return Math.max(3, Math.round(Math.sqrt(dx * dx + dy * dy) * 1.6));
};
function legs(count) {
  const out = [];
  for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) {
    if (i === j) continue;
    out.push({ from: i, to: j, status: 'OK',
      duration_seconds: roadMinutes(i, j) * 60,
      distance_meters: Math.round(roadMinutes(i, j) * 0.55 * 1609.344) });
  }
  return out;
}

const orders = [1, 2, 3, 4, 5, 6].map((n) => J(n));
/* A day short enough that one driver cannot cover both ends of the county, so
   the question the planner must answer is WHICH customers go together — not
   how many drivers to use. Each finish time is a stated commitment, not a
   guess, so it genuinely binds. day-recovery-1 (owner 11/8) measures a stated end at the LAST DELIVERY by default;
   this day's premise is a driver who must be BACK AT THE BARN by 14:45, so it says so (end_measure), and the end
   still binds the way this comparison needs. */
const shift = (n) => ({ driver_id: 'drv_' + n, requested_start: '08:00',
                        estimated_end: '14:45', end_is_hard: 1, end_measure: 'BACK_AT_BARN' });
const common = {
  /* 5.0H.81E: 3.2 so each truck carries one end of the county's three Juniors
     with the 5% count, as 3.0 did before the count took room. */
  orders, drivers: [drv(1), drv(2)], trucks: [trk(1, 3.2), trk(2, 3.2)],
  availability: [shift(1), shift(2)], standards: STANDARDS, loadPoint: BARN,
  assumptions: defaultAssumptions()
};

const road = buildRealMatrix(legs(7), { count: 7 });
ok('the road fixture builds', road.ok, road.reason);

const estimated = recommendPlan(buildOptInput(common));
const roadAware = recommendPlan(buildOptInput({ ...common, matrix: road.matrix }));

const seqOf = (p) => (p.assignments || []).map((a) =>
  (a.load_segments || []).flatMap((s) => (s.orders || []).map((o) => o.order_id)));
const servedCount = (p) => (p.assignments || [])
  .reduce((n, a) => n + (a.load_segments || []).reduce((m, s) => m + s.stops, 0), 0);

console.log('== both plans serve every customer ==');
eq('estimated serves six', servedCount(estimated) + (estimated.unassigned || []).length, 6);
eq('road-aware serves six', servedCount(roadAware) + (roadAware.unassigned || []).length, 6);

console.log('\n== but they are not the same plan ==');
const eSeq = JSON.stringify(seqOf(estimated)), rSeq = JSON.stringify(seqOf(roadAware));
console.log('   estimated : ' + eSeq);
console.log('   road-aware: ' + rSeq);
ok('the stop order changes once geography is real', eSeq !== rSeq, { eSeq, rSeq });

/* THE POINT: with a real map, each driver's work is geographically coherent.
   The estimator cannot know that customers 4-6 are half an hour past 1-3,
   because to the estimator every pair of houses is 12 minutes apart. */
const NEAR = new Set(['ord_1', 'ord_2', 'ord_3']), FAR = new Set(['ord_4', 'ord_5', 'ord_6']);
/* Crossings between the two ends of the county, counted per driver. The
   estimator cannot avoid them because to it every pair of houses is 12 minutes
   apart; a real map should mean a driver rarely, if ever, makes the trip. */
const crossings = (seqs) => seqs.reduce((n, seq) => {
  let c = 0;
  for (let i = 1; i < seq.length; i++) {
    if (NEAR.has(seq[i - 1]) !== NEAR.has(seq[i])) c++;
  }
  return n + c;
}, 0);
const eCross = crossings(seqOf(estimated)), rCross = crossings(seqOf(roadAware));
console.log('   cross-county trips, estimated : ' + eCross);
console.log('   cross-county trips, road-aware: ' + rCross);
ok('road data does not INCREASE cross-county driving  ' + rCross + ' <= ' + eCross,
   rCross <= eCross, { estimated: eCross, roadAware: rCross });

console.log('\n== and the road-aware plan is measurably better ==');
/* Cost the ESTIMATED plan's own sequence against the real road network. That
   is what it would actually cost to drive it — the number Harlan pays for. */
function realMinutesFor(seqs) {
  let total = 0;
  for (const seq of seqs) {
    const idx = seq.map((id) => Number(String(id).replace('ord_', '')));
    let cur = 0;
    for (const p of idx) { total += roadMinutes(cur, p); cur = p; }
    total += roadMinutes(cur, 0);
  }
  return total;
}
const eReal = realMinutesFor(seqOf(estimated));
const rReal = realMinutesFor(seqOf(roadAware));
console.log('   driving the estimated order, on real roads : ' + eReal + ' min');
console.log('   driving the road-aware order, on real roads: ' + rReal + ' min');
ok('the road-aware sequence is genuinely shorter to drive  ' + rReal + ' < ' + eReal,
   rReal < eReal, { estimated: eReal, roadAware: rReal });
console.log('   saved: ' + (eReal - rReal) + ' minutes of driving per Saturday');

console.log('\n== and the labels tell the truth about which is which ==');
eq('estimated is a capacity draft', estimated.plan_kind, 'CAPACITY_DRAFT');
ok('and tells Harlan to sort the stops', /MANUAL STOP ORDER/.test(estimated.plan_kind_label));
eq('road-aware is a route', roadAware.plan_kind, 'ROUTE');
ok('and does NOT ask Harlan to sort anything',
   !/MANUAL STOP ORDER/.test(roadAware.plan_kind_label), roadAware.plan_kind_label);
eq('road-aware says its stop order is road aware', roadAware.stop_order_is_road_aware, true);

console.log('\n== the barn hop is the real barn hop, not a flat 15 ==');
/* Every subsystem must take the return-to-barn distance from the matrix.

   MATRIX INDICES ARE POSITIONAL, not order ids: point 0 is always the barn and
   the stops are 1..n in the order they were supplied. A three-order day needs
   a three-stop matrix, so each of these builds its own from the right corner of
   the map. Reusing the seven-point matrix silently costed the far cluster with
   the near cluster's coordinates — which is exactly the sort of quiet wrong
   answer this whole pass is about. */
function matrixFor(coords) {
  const n = coords.length;
  const mins = (i, j) => {
    const dx = coords[i][0] - coords[j][0], dy = coords[i][1] - coords[j][1];
    return Math.max(3, Math.round(Math.sqrt(dx * dx + dy * dy) * 1.6));
  };
  const out = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i === j) continue;
    out.push({ from: i, to: j, status: 'OK', duration_seconds: mins(i, j) * 60,
               distance_meters: Math.round(mins(i, j) * 0.55 * 1609.344) });
  }
  return buildRealMatrix(out, { count: n });
}
const nearMx = matrixFor([COORD[0], COORD[1], COORD[2], COORD[3]]);
const farMx = matrixFor([COORD[0], COORD[4], COORD[5], COORD[6]]);
ok('both sub-matrices build', nearMx.ok && farMx.ok);
const wide = [av(1), av(2)];
const nearOnly = recommendPlan(buildOptInput({ ...common, availability: wide,
  orders: [J(1), J(2), J(3)], matrix: nearMx.matrix }));
const farOnly = recommendPlan(buildOptInput({ ...common, availability: wide,
  orders: [J(4), J(5), J(6)], matrix: farMx.matrix }));
const paid = (p) => (p.objective || {}).paid_minutes;
ok('a far-cluster day costs more paid time than a near one  near=' + paid(nearOnly) +
   ' far=' + paid(farOnly), paid(farOnly) > paid(nearOnly),
   { near: paid(nearOnly), far: paid(farOnly) });
console.log('   the extra driving to the far cluster: ' +
  (paid(farOnly) - paid(nearOnly)) + ' paid minutes');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
