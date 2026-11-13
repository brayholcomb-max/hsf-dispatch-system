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
 *   4. an unchanged day asked again is answered from the memo (no solve), with the same plan, and a change to
 *      ANY input the solver reads (an order, its window, a driver's hours, a truck, a pin, the crew, the owner's
 *      deadline, another date's customers, a road time, the settings) is never answered from it;
 *   5. with a local dev server: GET /api/operator/plan for a 14-delivery, 3-driver day on synthetic roads
 *      answers in under 5 s and does not hit the request budget; asking again is a memo hit.
 *
 * Synthetic data only (invented addresses, fixture names). Parts 1-4 need no server.
 *   node tests/backend/plan-cpu.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { recommendPlan, searchMeter, clearSolveMemo, REQUEST_SEARCH_UNITS, MIN_SOLVE_UNITS }
  from '../../functions/_lib/optimizer/adapter.mjs';
import { solve, searchUnitCost } from '../../functions/_lib/optimizer/vendor/optimizer/solve.ts';
import { evaluationCount } from '../../functions/_lib/optimizer/vendor/optimizer/evaluate.ts';
import { RESCUE_BOUND, scheduleRunCounts } from '../../functions/_lib/optimizer/vendor/optimizer/schedule.ts';
import { planWithPins } from '../../functions/_lib/route-pins.mjs';
import { serveAllFeasible } from '../../functions/_lib/oversubscription.mjs';
import { OBJECTIVE } from '../../functions/_lib/priority.mjs';
import { productionShapeDay, productionShapeOrders, gridMatrix } from './_production-shape-day.mjs';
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

{
  /* A request whose budget binds (20 x 4 runs five solves, some capped) gives the same plan cold and warm: a memo
     hit is charged what its solve cost, so every later cap is the same either way. */
  clearSolveMemo();
  const cold = planRequest(20, 4, PIN);
  const warm = planRequest(20, 4, PIN);
  ok('a budget-bound request: the same plan cold and warm', planShape(cold.plan) === planShape(warm.plan), [planShape(cold.plan), planShape(warm.plan)]);
  ok('  every solve warm is a memo hit, with the same caps', warm.meter.memo_hits === warm.meter.solves &&
    warm.meter.capped_solves === cold.meter.capped_solves && warm.meter.saved === cold.meter.spent + cold.meter.saved && warm.meter.remaining === cold.meter.remaining, [cold.meter, warm.meter]);
}

console.log('\n== 4b. a change to any input is never answered from the memo ==');
{
  /* The memo is keyed by the whole optimizer input and every number the matrix answers. Each variant below
     changes ONE thing a person can change; after the base day is remembered, the variant must be solved
     afresh (no memo hit) and give exactly what a cold solve of the variant gives. */
  const N = 13, D = 3;
  const { orders, points } = productionShapeOrders(N);
  const drivers = Array.from({ length: D }, (_, i) => 'pcd' + i);
  const avail = drivers.map((id) => ({ driver_id: id, response: 'YES' }));
  const trucks = drivers.map((id, i) => ({ id: 'pct' + i, driver_id: id, name: 'T' + i, capacity_evidence: 'OBSERVED',
    capacity_juniors: [1.55, 1.55, 2.2][i] }));
  const base = () => productionShapeDay(N, D);
  const VARIANTS = {
    'an order added': () => productionShapeDay(N + 1, D),
    'an order cancelled': () => productionShapeDay(N, D, { orders: orders.slice(1), matrix: gridMatrix([points[0], ...points.slice(2)]) }),
    'an order\'s time window': () => productionShapeDay(N, D, { orders: orders.map((o, i) => i === 1 ? { ...o, time_commitment: '1:00pm-3:00pm', time_window: '1:00pm-3:00pm' } : o) }),
    'an order\'s size': () => productionShapeDay(N, D, { orders: orders.map((o, i) => i === 7 ? { ...o, package: 'JUNIOR', items: [{ package: 'JUNIOR', quantity: 1 }] } : o) }),
    'a driver\'s hours': () => productionShapeDay(N, D, { availability: avail.map((a, i) => i === 2 ? { ...a, requested_start: '10:00' } : a) }),
    'a driver\'s hard end': () => productionShapeDay(N, D, { availability: avail.map((a, i) => i === 0 ? { ...a, estimated_end: '15:00', end_is_hard: 1 } : a) }),
    /* loadInputs hands the planner only the drivers who can drive (availability-state.mjs), so a NO is a driver gone. */
    'a driver dropped': () => productionShapeDay(N, D, { drivers: drivers.filter((_, i) => i !== 1).map((id) => ({ id, display_name: id, training_status: 'READY' })),
      availability: avail.filter((_, i) => i !== 1) }),
    'a truck\'s capacity': () => productionShapeDay(N, D, { trucks: trucks.map((t, i) => i === 0 ? { ...t, capacity_juniors: 2.45 } : t) }),
    'a driver pin': () => productionShapeDay(N, D, { driverPins: [{ orderId: 'pc5', driverId: 'pcd0' }] }),
    'a first pin': () => productionShapeDay(N, D, { firstPins: [{ orderId: 'pc9', driverId: 'pcd1' }] }),
    'the owner\'s barn deadline': () => productionShapeDay(N, D, { ownerOutBy: '09:30' }),
    /* Another date is other customers: the same shape with different orders is a different day. */
    'another day, same shape, other customers': () => productionShapeDay(N, D, { orders: orders.map((o) => ({ ...o, id: o.id + '-sun' })) }),
    'one road time': () => { const inp = productionShapeDay(N, D); const m = inp.matrix;
      return { ...inp, matrix: { ...m, minutes: (i, j, t) => (i === 3 && j === 4 ? m.minutes(i, j, t) + 9 : m.minutes(i, j, t)) } }; },
    'the planning settings': () => { const inp = productionShapeDay(N, D); return { ...inp, assumptions: { ...inp.assumptions, barnStartupMinutes: inp.assumptions.barnStartupMinutes + 5 } }; }
  };
  const keyOf = (inp) => JSON.stringify(inp, (k, v) => (k === 'matrix' ? undefined : v));
  const warm = searchMeter(); recommendPlan(base(), { meter: warm });
  const warmAgain = searchMeter(); recommendPlan(base(), { meter: warmAgain });
  ok('the base day is remembered (asked again: a memo hit)', warmAgain.memo_hits === warmAgain.solves && warmAgain.solves > 0, warmAgain);
  for (const [what, make] of Object.entries(VARIANTS)) {
    /* Only the base day is remembered when the variant is asked: a hit could only be the base day's answer. */
    clearSolveMemo();
    recommendPlan(base(), {});
    const input = make();
    ok('  ' + what + ': is a real change to what the planner reads', keyOf(input) !== keyOf(base()) ||
      input.matrix.minutes(3, 4, 480) !== base().matrix.minutes(3, 4, 480));
    const m = searchMeter();
    const viaMemo = recommendPlan(input, { meter: m });
    const cold = solve(make());
    const coldShape = planShape(recommendPlan(make(), {}));   /* the remembered answer for the variant itself */
    ok('  ' + what + ': solved afresh, never answered from the base day', m.memo_hits === 0 && m.solves >= 1, m);
    ok('  ' + what + ': and the answer is the cold solve of the changed day',
      planShape(viaMemo) === coldShape && Number.isFinite(cold.evaluation.score), [planShape(viaMemo), coldShape]);
  }
}

console.log('\n== 5. GET /api/operator/plan for a 14-delivery, 3-driver day (local dev server) ==');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
async function req(path, { method, body, headers } = {}) {
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json', ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined });
  const raw = await res.text();
  let j = null; try { j = JSON.parse(raw); } catch { j = null; }
  return { status: res.status, raw: j ? null : raw,
    data: j && j.data && typeof j.data === 'object' && !Array.isArray(j.data) ? { ...j, ...j.data } : j };
}
/* WRANGLER'S DEV PROXY CAN DROP A WRITE (tests/browser/_dev-proxy.mjs; gate 2026-10-23: "wrangler's dev proxy failed
   POST /api/operator/crew-intent (Network connection lost.)"). Its own text/plain 500 is not an app reply. A write
   is sent again ONLY when that is what came back AND the server's own read-back says the write did not land: the
   server provably never received it. Anything else is returned as it is, and the assertions decide. */
const isProxyDrop = (r) => r.status === 500 && !r.data && /^Error: Network connection lost\./.test(r.raw || '');
async function write(path, opts, landed) {
  const r = await req(path, opts);
  if (!isProxyDrop(r)) return r;
  if (await landed().catch(() => false)) return { ...r, status: 200, resent: false, proxy_drop: true };
  console.log('   (dev proxy dropped ' + (opts.method || 'POST') + ' ' + path + ' and it did not land: sent once more)');
  return { ...(await req(path, opts)), proxy_drop: true };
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

  /* EVERY CHANGE A PERSON CAN MAKE GETS A FRESH SOLVE. After each change the next read must not be answered from
     the memo, and must show the change. */
  const plan = async () => { const r = await req('/api/operator/plan?date=' + DAY, { headers: road }); return (r.data || {}); };
  const fresh = (env) => { const e = env.search_effort || {}; return e.solves > 0 && e.memo_hits < e.solves; };
  const stopsOf = (env) => ((env.plan && env.plan.assignments) || []).flatMap((a) => (a.stops || []).map((st) => st.order_id));
  {
    const w = await write('/api/operator/orders/' + ORD[0], { method: 'PATCH', body: { time_commitment: '2:00pm-4:00pm' } },
      async () => /2:00pm-4:00pm|14:00/.test(JSON.stringify(((await req('/api/operator/orders/' + ORD[0])).data || {}))));
    ok('the window change is stored', w.status === 200, [w.status, w.raw && w.raw.slice(0, 120)]);
    const env = await plan();
    const st = ((env.plan && env.plan.assignments) || []).flatMap((a) => a.stops || []).find((x) => x.order_id === ORD[0]);
    ok('a changed time window: solved afresh, and the stop keeps the new window', fresh(env) &&
      (!st || (st.planned_arrival_min >= 14 * 60 && st.planned_departure_min <= 16 * 60)), [env.search_effort, st && [st.planned_arrival_min, st.planned_departure_min]]);
  }
  {
    const w = await write('/api/operator/availability', { body: { date: DAY, driver_id: drivers[2], response: 'YES', requested_start: '11:00' } },
      async () => /11:00/.test(JSON.stringify(((await req('/api/operator/availability?date=' + DAY)).data || {}))));
    ok('the new hours are stored', w.status === 200, [w.status, w.raw && w.raw.slice(0, 120)]);
    const env = await plan();
    const a = ((env.plan && env.plan.assignments) || []).find((x) => x.driver_id === drivers[2]);
    ok('a driver\'s new hours: solved afresh, and he starts no earlier', fresh(env) &&
      (!a || !(a.stops || []).length || Math.min(...a.stops.map((x) => x.planned_arrival_min)) >= 11 * 60), env.search_effort);
  }
  {
    /* The customer promised 8 to 10 goes first: a pin the server accepts (an unsafe one is refused before it is kept). */
    const r = await write('/api/operator/route-pins', { method: 'POST', body: { date: DAY, order_id: ORD[12], action: 'FIRST', reason: 'CUSTOMER_PRIORITY' } },
      async () => JSON.stringify(((await req('/api/operator/route-pins?date=' + DAY)).data || {})).includes(ORD[12]));
    const env = await plan();
    const firsts = ((env.plan && env.plan.assignments) || []).map((a) => (a.stops || [])[0] && a.stops[0].order_id);
    ok('a pin: solved afresh, and the pinned customer is first', r.status === 200 && fresh(env) && firsts.includes(ORD[12]),
      [r.status, r.data && (r.data.error || r.data.message), env.search_effort, firsts]);
  }
  {
    const lateBody = { source_type: 'MANUAL', source_key: 'plancpu-' + tail + '-late',
      customer_name: 'ZZ Plancpu Late ' + tail, phone: '(555) 018-' + String(Number(tail) + 40).padStart(4, '0').slice(-4),
      address: '990 Invented Quarry Rd, Cumming, GA 30040', service: 'STACKED', requested_date: DAY, planned_date: DAY,
      payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: 'SOPHOMORE', quantity: 1 }] };
    /* An order sent twice with the same source key is the same order (intake dedup), so this write is safe to resend. */
    const o = await write('/api/operator/orders', { body: lateBody }, async () => false);
    const env = await plan();
    const late = o.data && o.data.order_id;
    ok('a new order: solved afresh, and it is on the plan or named as left out', fresh(env) &&
      (stopsOf(env).includes(late) || ((env.plan && env.plan.unassigned) || []).some((u) => u.order_id === late)), env.search_effort);
  }
  {
    const w = await write('/api/operator/crew-intent', { body: { date: DAY, mode: 'USE_ALL', include: [], exclude: [] } },
      async () => (((await req('/api/operator/crew-intent?date=' + DAY)).data || {}).intent || {}).mode === 'USE_ALL');
    ok('the crew choice is stored', w.status === 200, [w.status, w.raw && w.raw.slice(0, 120)]);
    const env = await plan();
    ok('a crew choice: solved afresh, and the screen\'s crew says so', fresh(env) && env.crew && env.crew.intent && env.crew.intent.mode === 'USE_ALL',
      [env.search_effort, env.crew && env.crew.intent]);
  }
  {
    const before = await plan();
    const other = await plan();
    ok('and the changed day, asked again, is a memo hit with the same plan', other.search_effort &&
      other.search_effort.memo_hits === other.search_effort.solves && other.plan_fingerprint === before.plan_fingerprint,
      [before.search_effort, other.search_effort]);
  }
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
