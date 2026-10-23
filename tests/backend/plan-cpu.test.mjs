/* THE PLAN READ FITS IN A WORKER (plan-cpu-1, production 2026-10-23).
 *
 * Production's Sunday 10/25 (13 deliveries, three drivers, real roads) took 45-50 s to open and sometimes died
 * with Cloudflare 1102 (Worker exceeded its CPU limit); with a 14th order it always died. On a copy of
 * production the plan GET spent ~4.9 s of laptop CPU, 81% of the days it scored went through the morning
 * loading-order rescue, and 92% of those rescues could not succeed: ~2.0M explicit-order day simulations
 * against ~0.33M ordinary ones.
 *
 * This suite holds the fix:
 *   1. the rescue is skipped only when it provably cannot succeed, so the plan is EXACTLY what it was
 *      (solved with the bound off and on: same loads, same score), and the explicit-order work falls;
 *   2. a 14-delivery, 3-driver day and a 20-delivery, 4-driver day each plan, through the plan request's own
 *      solves (HSF's suggestion and a pinned plan, then the shortfall pair if not everybody fits), in under
 *      5 s of CPU on this machine;
 *   3. one plan request has one search budget (a count, not a clock): the same request gives the same plan
 *      twice, and a request that has spent its budget runs later solves with fewer restarts, never fewer
 *      than restart 0;
 *   4. an unchanged day asked again is answered from the memo (no solve), with the same plan;
 *   5. with a local dev server: GET /api/operator/plan for a 14-delivery, 3-driver day on synthetic roads
 *      answers in under 5 s and does not hit the request budget; asking again is a memo hit.
 *
 * Synthetic data only (invented addresses, fixture names). Parts 1-4 need no server.
 *   node tests/backend/plan-cpu.test.mjs */

import { recommendPlan, searchMeter, REQUEST_SEARCH_UNITS, MIN_SOLVE_UNITS }
  from '../../functions/_lib/optimizer/adapter.mjs';
import { solve, searchUnitCost } from '../../functions/_lib/optimizer/vendor/optimizer/solve.ts';
import { evaluationCount } from '../../functions/_lib/optimizer/vendor/optimizer/evaluate.ts';
import { RESCUE_BOUND, scheduleRunCounts } from '../../functions/_lib/optimizer/vendor/optimizer/schedule.ts';
import { planWithPins } from '../../functions/_lib/route-pins.mjs';
import { serveAllFeasible } from '../../functions/_lib/oversubscription.mjs';
import { OBJECTIVE } from '../../functions/_lib/priority.mjs';
import { productionShapeDay } from './_production-shape-day.mjs';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const cpu = (fn) => { const c0 = process.cpuUsage(); const out = fn(); const c = process.cpuUsage(c0); return { out, s: (c.user + c.system) / 1e6 }; };
const shape = (sol) => JSON.stringify([sol.driverLoads.map((ls) => ls.map((l) => [l.loadPointId, l.stops])),
  [...(sol.unassigned || [])].sort((a, b) => a - b)]);
const planShape = (p) => (p.assignments || []).map((a) => a.driver_id + ':' + a.stops.map((s) => s.order_id).join(',')).join('|') +
  ' / ' + (p.unassigned || []).map((u) => u.order_id).sort().join(',');

/* The plan GET's own sequence (functions/api/operator/plan.js): HSF's suggestion and the pinned plan under
   SERVE_ALL, and the same pair under SHORTFALL when not everybody fits, all on one meter. */
function planRequest(n, d, pins) {
  const meter = searchMeter();
  const recommend = (inp) => recommendPlan(inp, { meter });
  let r = planWithPins({ build: (extra) => productionShapeDay(n, d, extra), recommend, pins });
  if (!serveAllFeasible(r.plan)) {
    r = planWithPins({ build: (extra) => productionShapeDay(n, d, { objective: OBJECTIVE.SHORTFALL, ...extra }), recommend, pins });
  }
  return { ...r, meter };
}
const PIN = [{ order_id: 'pc5', kind: 'DRIVER', target_driver_id: 'pcd0' }];

console.log('\n== 1. the rescue bound changes no plan, and removes most of the rescue work ==');
for (const [n, d] of [[13, 3], [14, 3], [9, 2]]) {
  const input = productionShapeDay(n, d);
  const runs0 = scheduleRunCounts();
  RESCUE_BOUND.enabled = false;
  const off = cpu(() => solve(input));
  const runs1 = scheduleRunCounts();
  RESCUE_BOUND.enabled = true;
  const on = cpu(() => solve(input));
  const runs2 = scheduleRunCounts();
  const offExplicit = runs1.explicit - runs0.explicit, onExplicit = runs2.explicit - runs1.explicit;
  ok(`${n}x${d}: the same plan with the bound off and on (loads, stops, unassigned)`,
    shape(off.out.solution) === shape(on.out.solution), [shape(off.out.solution), shape(on.out.solution)]);
  ok(`${n}x${d}: the same score`, off.out.evaluation.score === on.out.evaluation.score,
    [off.out.evaluation.score, on.out.evaluation.score]);
  console.log(`   ${n}x${d}: explicit-order runs ${offExplicit} -> ${onExplicit}; cpu ${off.s.toFixed(2)} s -> ${on.s.toFixed(2)} s`);
  if (n === 13) ok(`${n}x${d}: explicit-order day simulations fall by at least half`, onExplicit * 2 <= offExplicit, [offExplicit, onExplicit]);
}
{
  /* With traffic buckets a later departure can mean a shorter leg; the bound must stand aside. */
  const input = productionShapeDay(13, 3);
  const m = input.matrix;
  const traffic = { ...m, trafficAware: true, buckets: [8 * 60, 16 * 60], minutes: (i, j, t) => m.minutes(i, j) + (t >= 15 * 60 ? 2 : 0) };
  const r0 = scheduleRunCounts();
  RESCUE_BOUND.enabled = false; const off = solve({ ...input, matrix: traffic });
  const r1 = scheduleRunCounts();
  RESCUE_BOUND.enabled = true; const on = solve({ ...input, matrix: traffic });
  const r2 = scheduleRunCounts();
  ok('a traffic-aware matrix: the bound does nothing (same plan, same explicit-order work)',
    shape(off.solution) === shape(on.solution) && (r1.explicit - r0.explicit) === (r2.explicit - r1.explicit),
    [r1.explicit - r0.explicit, r2.explicit - r1.explicit]);
}

console.log('\n== 2. the plan request\'s solves for 14 x 3 and 20 x 4 fit in 5 s of CPU ==');
for (const [n, d] of [[14, 3], [20, 4]]) {
  const t = cpu(() => planRequest(n, d, PIN));
  const p = t.out.plan;
  const served = (p.assignments || []).reduce((k, a) => k + a.stops.length, 0);
  console.log(`   ${n}x${d}: ${t.s.toFixed(2)} s CPU, ${t.out.meter.solves} solves, ${(t.out.meter.spent / 1e6).toFixed(1)}M units, ` +
    `${t.out.meter.capped_solves} capped, served ${served}/${n}`);
  ok(`${n}x${d}: under 5 s of CPU`, t.s < 5, t.s);
  ok(`${n}x${d}: a plan with every delivery accounted for`, served + (p.unassigned || []).length === n, [served, (p.unassigned || []).length]);
  const bound = REQUEST_SEARCH_UNITS + t.out.meter.solves * MIN_SOLVE_UNITS + 4 * searchUnitCost(productionShapeDay(n, d)) * 20000;
  ok(`${n}x${d}: the request's search stays near its budget`, t.out.meter.spent <= bound, [t.out.meter.spent, bound]);
}
{
  const t = cpu(() => planRequest(14, 3, PIN));
  ok('14x3: today\'s size never hits the request budget', t.out.meter.capped_solves === 0 || t.out.meter.spent < REQUEST_SEARCH_UNITS,
    t.out.meter);
}

console.log('\n== 3. one request, one budget: a count, so the same request gives the same plan ==');
{
  /* Two requests on the same day: the memo would make the second trivially equal, so the capped solve is
     re-run through solve() itself with the same cap, twice. */
  const input = productionShapeDay(20, 4, {}, 7);
  const cap = Math.floor(MIN_SOLVE_UNITS / searchUnitCost(input));
  const e0 = evaluationCount();
  const a = solve(input, { restartCap: cap });
  const e1 = evaluationCount();
  const b = solve(input, { restartCap: cap });
  const full = solve(input);
  const e3 = evaluationCount();
  ok('a capped solve is deterministic', shape(a.solution) === shape(b.solution) && a.evaluation.score === b.evaluation.score);
  ok('a capped solve still runs restart 0 and stops starting restarts at the cap',
    e1 - e0 >= 1 && e1 - e0 < (e3 - e1) / 2, [e1 - e0, e3 - e1]);
  ok('a capped solve is a real plan (finite score, every stop accounted for)', Number.isFinite(a.evaluation.score) &&
    a.solution.driverLoads.flat().reduce((k, l) => k + l.stops.length, 0) + a.solution.unassigned.length === input.stops.length);
}
{
  const m = searchMeter(1);
  recommendPlan(productionShapeDay(13, 3, {}, 11), { meter: m });
  recommendPlan(productionShapeDay(13, 3, {}, 12), { meter: m });
  ok('a spent budget caps the next solve (and says so)', m.capped_solves === 2 && m.solves === 2, m);
}

console.log('\n== 4. an unchanged day asked again is answered from the memo ==');
{
  const first = cpu(() => planRequest(13, 3, PIN));
  const again = cpu(() => planRequest(13, 3, PIN));
  ok('the same plan', planShape(first.out.plan) === planShape(again.out.plan));
  ok('every solve of the second request is a memo hit', again.out.meter.memo_hits === again.out.meter.solves && again.out.meter.spent === 0,
    again.out.meter);
  console.log(`   13x3: ${first.s.toFixed(2)} s, asked again ${again.s.toFixed(2)} s`);
  ok('asking again costs a fraction of the first', again.s < first.s / 3 + 0.05, [first.s, again.s]);
}

console.log('\n== 5. GET /api/operator/plan for a 14-delivery, 3-driver day (local dev server) ==');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
async function req(path, { method, body, headers } = {}) {
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json', ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await res.json(); } catch { j = null; }
  return { status: res.status, data: j && j.data && typeof j.data === 'object' && !Array.isArray(j.data) ? { ...j, ...j.data } : j };
}
const up = (await req('/api/health').catch(() => ({ status: 0 }))).status === 200;
if (!up) {
  console.log('No dev server on ' + API + ' - part 5 not run.');
} else {
  const [DAY] = await emptyDays((p) => req(p).then((r) => r.data).catch(() => null), { seed: 1025, count: 1 });
  const tail = String(Date.now()).slice(-4);
  const drivers = [];
  for (const [k, cap] of [[0, 1.55], [1, 1.55], [2, 2.2]]) {
    const d = await req('/api/operator/drivers', { body: { display_name: 'ZZ Plancpu Driver' + k + ' ' + tail,
      phone: '(555) 017-' + String(Number(tail) + k).padStart(4, '0').slice(-4), training_status: 'READY', driver_tier: 1 } });
    const id = d.data && d.data.driver_id;
    await req('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: cap, evidence_note: 'plan-cpu fixture. Not a real measurement.' } });
    await req('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES' } });
    drivers.push(id);
  }
  const WIN = ['8:00am-6:00pm', '8:00am-6:00pm', '8:00am-6:00pm', '8:30am-6:00pm', '10:00am-6:00pm', '12:00pm-2:00pm',
    '8:00am-6:00pm', '8:00am-7:00pm', '8:00am-6:00pm', '8:00am-7:00pm', '8:00am-6:00pm', '8:00am-5:00pm', '8:00am-10:00am', '8:00am-6:00pm'];
  const ORD = [];
  for (let k = 0; k < 14; k++) {
    const pkg = k === 7 ? 'SOPHOMORE' : 'JUNIOR';
    const o = await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'plancpu-' + tail + '-' + k,
      customer_name: 'ZZ Plancpu Cust' + k + ' ' + tail, phone: '(555) 018-' + String(Number(tail) + k).padStart(4, '0').slice(-4),
      address: (700 + 13 * k) + ' Invented Quarry Rd, Cumming, GA 30040', service: 'STACKED', requested_date: DAY, planned_date: DAY,
      payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: pkg, quantity: 1 }], time_commitment: WIN[k] } });
    ORD.push(o.data && o.data.order_id);
  }
  ok('three drivers and fourteen orders on ' + DAY, drivers.every(Boolean) && ORD.every(Boolean), { drivers, ORD });
  const road = { 'X-HSF-Test-Road': '1' };
  const t0 = performance.now();
  const first = await req('/api/operator/plan?date=' + DAY, { headers: road });
  const firstMs = performance.now() - t0;
  const P = (first.data && first.data.plan) || {};
  const effort = (first.data && first.data.search_effort) || {};
  const placed = (P.assignments || []).reduce((k, a) => k + (a.stops || []).length, 0);
  console.log(`   GET /plan ${DAY}: ${(firstMs / 1000).toFixed(2)} s, ${JSON.stringify(effort)}, placed ${placed}, left out ${(P.unassigned || []).length}`);
  ok('the plan answers', first.status === 200 && Array.isArray(P.assignments), first.status);
  ok('every order is on a route or named as left out', placed + (P.unassigned || []).length === 14, [placed, (P.unassigned || []).length]);
  ok('under 5 s', firstMs < 5000, Math.round(firstMs));
  ok('a 14-delivery day does not hit the request budget', effort.capped_solves === 0, effort);
  const t1 = performance.now();
  const again = await req('/api/operator/plan?date=' + DAY, { headers: road });
  const againMs = performance.now() - t1;
  const effort2 = (again.data && again.data.search_effort) || {};
  console.log(`   asked again: ${(againMs / 1000).toFixed(2)} s, ${JSON.stringify(effort2)}`);
  ok('asked again: the same plan', again.data && again.data.plan_fingerprint === first.data.plan_fingerprint);
  ok('asked again: answered from the memo, nothing solved', effort2.solves > 0 && effort2.memo_hits === effort2.solves && effort2.units === 0, effort2);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
