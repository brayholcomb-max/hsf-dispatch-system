/* ST1 — THE ORDER LYLE PINS IN CANNOT CHANGE THE DAY, AND TWO JUNIORS THAT FIT ONE TRUCK RIDE ONE TRIP
 * (OS1 B5, test matrix H4; owner correction 2026-09-27: "prove it on the real 9/26 shape").
 *
 * The 9/26 shape (tests/backend/_day0926-shape.mjs): five deliveries, Lowell 06:00–12:40 hard on 1.9,
 * Conrad 07:30–~12:15 on 2.45, three pins to Lowell and two to Conrad, the real road legs. That night
 * Conrad's two Juniors went out as two trips (a reload, finishing 1:26 PM). The cause, found here:
 * the morning barn loaded in deadline order, so Conrad's 9–12 truck loaded first and Lowell — ready
 * at 6:00 with a hard 12:40 — ran to 12:45; the one-trip day was judged infeasible and the search
 * split Conrad's load to shorten the barn session. Now the scheduler tries the other loading orders
 * when the heuristic one breaks the day (at most three trucks), pins are handed over in one canonical
 * order and placed in two phases, and a pinned day the search cannot fix is tried once more.
 *
 * No capacity is inflated: 1.9 and 2.45 are what the trucks were planned at, and the count rule
 * (the last load counted to 105%) is untouched — two Juniors on a 2.0 truck still need a reload.
 *
 * Pure: the real planner on an in-memory day, no server.
 *
 *   node tests/backend/pin-order-invariance.test.mjs
 */
import { day0926, permutations, shapeOf, STOPS } from './_day0926-shape.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const clock = (t) => { const m = /^(\d+):(\d+) (AM|PM)$/.exec(t || ''); return m ? (Number(m[1]) % 12 + (m[3] === 'PM' ? 12 : 0)) * 60 + Number(m[2]) : null; };

console.log('\n== the 9/26 shape, no capacity inflated ==');
const W = await day0926();
const inp = W.build({});
eq('the trucks are planned at exactly what they were that night', inp.drivers.map((d) => [d.driverId, d.capacityJuniors]).sort(),
  [['d_conrad', 2.45], ['d_lowell', 1.9]]);
eq('five deliveries', inp.stops.length, STOPS.length);

console.log('\n== unpinned: HSF’s own suggestion ==');
const un = shapeOf(W.plan([]), W.byKey);
const conradUn = un.drivers.find((d) => d.d === 'd_conrad');
ok('Conrad carries his two Juniors in ONE trip', conradUn && conradUn.loads === 1 && ['S4', 'S5'].every((k) => conradUn.stops.includes(k + '@1')), un);
ok('  and Lowell keeps his hard 12:40', un.drivers.filter((d) => d.d === 'd_lowell').every((d) => clock(d.finishes) <= 12 * 60 + 40), un);

console.log('\n== all 120 orders of the five pins ==');
const verdicts = new Map();
for (const perm of permutations(W.pinsNight)) {
  const s = JSON.stringify(shapeOf(W.plan(perm), W.byKey));
  verdicts.set(s, (verdicts.get(s) || 0) + 1);
}
eq('ONE verdict for all 120 orders', verdicts.size, 1);
const v = JSON.parse([...verdicts.keys()][0]);
ok('  the pins are kept, never refused', v.pinned === true && v.refused === null && v.unassigned.length === 0, v);
const c = v.drivers.find((d) => d.d === 'd_conrad'), l = v.drivers.find((d) => d.d === 'd_lowell');
ok('  Conrad: S4 and S5, ONE load, no reload', c && c.loads === 1 && c.stops.length === 2 && c.stops.every((x) => /@1$/.test(x)), c);
ok('  Lowell: S1, S2, S3, done by 12:40', l && l.stops.length === 3 && clock(l.finishes) <= 12 * 60 + 40, l);
ok('  Conrad done inside the 12:15 he agreed to', c && clock(c.finishes) <= 12 * 60 + 15, c);

console.log('\n== the same with Conrad’s 12:15 as an accepted shift (hard, +15 tolerance) ==');
{
  const H = await day0926({ conradEnd: { estimated_end: '12:15', end_basis: 'STATED' } });
  const seen = new Set();
  for (const perm of permutations(H.pinsNight).filter((_, i) => i % 10 === 0)) seen.add(JSON.stringify(shapeOf(H.plan(perm), H.byKey)));
  eq('one verdict across 12 orders', seen.size, 1);
  const hv = JSON.parse([...seen][0]);
  ok('  still one trip for Conrad, and every bound kept', hv.pinned && hv.drivers.find((d) => d.d === 'd_conrad').loads === 1, hv);
}

console.log('\n== FIRST + ASSIGN pins: 6 orders, one end state (H4) ==');
{
  const pins = [{ order_id: W.byKey.S2, kind: 'FIRST', target_driver_id: 'd_lowell' },
    { order_id: W.byKey.S4, kind: 'DRIVER', target_driver_id: 'd_conrad' },
    { order_id: W.byKey.S5, kind: 'DRIVER', target_driver_id: 'd_conrad' }];
  const seen = new Set();
  for (const perm of permutations(pins)) seen.add(JSON.stringify(shapeOf(W.plan(perm), W.byKey)));
  eq('one end state for all 6 orders', seen.size, 1);
  const hv = JSON.parse([...seen][0]);
  ok('  kept, and S2 is first on Lowell’s day', hv.pinned && hv.drivers.find((d) => d.d === 'd_lowell').stops[0] === 'S2@1', hv);
}

console.log('\n== the count rule is untouched: two Juniors on a 2.0 truck still need a reload ==');
{
  const S = await day0926();
  S.raw.prepare(`UPDATE trucks SET model_planning_je = 2.0 WHERE id = 't_conrad'`).run();
  const S2 = { ...S };
  const { loadInputs } = await import('../../functions/_lib/day-inputs.mjs');
  const inputs = await loadInputs(S.db, (await import('./_day0926-shape.mjs')).DATE);
  const cap = inputs.trucks.find((t) => t.driver_id === 'd_conrad');
  eq('Conrad’s truck now plans at 2.0', Number(cap.model_planning_je), 2.0);
  /* Pin both Juniors to Conrad with a 2.0 truck: 2 × 210 pieces counted to 105% is 2.1 Juniors > 2.0. */
  const { buildOptInput, recommendPlan, defaultAssumptions } = await import('../../functions/_lib/optimizer/adapter.mjs');
  const { planWithPins } = await import('../../functions/_lib/route-pins.mjs');
  const { day0926Matrix } = await import('./_day0926-shape.mjs');
  const build = (extra) => buildOptInput({ orders: inputs.orders, drivers: inputs.planDrivers, trucks: inputs.trucks,
    availability: inputs.availability, standards: inputs.std, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions(), matrix: day0926Matrix(), ...(extra || {}) });
  const r = planWithPins({ build, recommend: (i) => recommendPlan(i, {}), pins: S.pinsNight });
  const cs = shapeOf(r, S.byKey).drivers.find((d) => d.d === 'd_conrad');
  ok('  a pinned plan that keeps both on Conrad makes two trips (or is refused) — never one over-full load',
    !r.pinned || (cs && cs.loads >= 2), { pinned: r.pinned, refused: r.refused && r.refused.reason, conrad: cs });
  void S2;
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
