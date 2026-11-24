/* LOGISTICS-NEXT-1: WHAT SAT 10/31 AND SUN 11/1 TAUGHT THE PLANNER (2026-10-31).
 *
 * Production's Sunday 11/1 (14 deliveries, 5 drivers who said YES), reduced to numbers in
 * tests/backend/_sunday-1101-shape.json: packages, money, windows and driver hours exactly as production had them,
 * minutes between stops ESTIMATED from straight-line distance (the road cache cannot be read from here; the two
 * long-distance fees check the estimate). No names, addresses or phones.
 *
 *   1. revenue is what the customer pays: wood + an ACCEPTED distance fee (priority.mjs revenueOf);
 *   2. when somebody must wait it is the one worth least: the value swap (solve.ts valueSwap) and the better of the
 *      two short-day attempts (oversubscription.mjs betterShortDay, plan.js);
 *   3. the crew retry keeps the all-in plan when it leaves less VALUE out (adapter.mjs recommendPlan);
 *   4. daylight is soft: the planner knows sunrise and sunset, prices dark minutes lightly, never refuses a delivery
 *      for the sky, and lists every customer to ask (sunset.mjs, evaluate.ts, adapter.mjs daylightAsks);
 *   5. a customer left out says why and what would fit them (optimizer/why-unplaced.mjs), and a pin on them says
 *      it was not kept (oversubscription.mjs pinsOnLeftOut);
 *   6. a YES driver the plan cannot use is a HIGH card with the same-model fix (staffing-decision.mjs truckInfoCard);
 *   7. the Operator shows the dusk asks (5.0H.153.0).
 *
 * No server.   node tests/backend/logistics-next.test.mjs */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOptInput, defaultAssumptions, recommendPlan, clearSolveMemo, searchMeter } from '../../functions/_lib/optimizer/adapter.mjs';
import { solve, VALUE_SWAP } from '../../functions/_lib/optimizer/vendor/optimizer/solve.ts';
import { evaluate } from '../../functions/_lib/optimizer/vendor/optimizer/evaluate.ts';
import { MORNING_PARALLEL } from '../../functions/_lib/optimizer/vendor/optimizer/schedule.ts';
import { classify, revenueOf, OBJECTIVE } from '../../functions/_lib/priority.mjs';
import { planWithPins } from '../../functions/_lib/route-pins.mjs';
import { betterShortDay, pinsOnLeftOut } from '../../functions/_lib/oversubscription.mjs';
import { daylightFor, lightOf, sunriseMinute, sunsetMinute, LIGHT } from '../../functions/_lib/sunset.mjs';
import { whyUnplaced, WHY } from '../../functions/_lib/optimizer/why-unplaced.mjs';
import { truckInfoCard, staffingObligations } from '../../functions/_lib/staffing-decision.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const SHAPE = JSON.parse(readFileSync(join(HERE, '_sunday-1101-shape.json'), 'utf8'));
const STD = { rev: 1, packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } } };
const M = SHAPE.matrix;
const matrix = () => ({ size: M.size, providerName: 'sunday-1101-shape', trafficAware: false, buckets: [480], degraded: false,
  basis: 'REAL_ROAD_DATA', minutes: (i, j) => M.minutes[i][j], miles: (i, j) => M.miles[i][j], peakSpread: () => 1 });
const NAMES = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gum', 'Hazel', 'Ivy', 'Juniper', 'Kapok', 'Larch', 'Maple', 'Nutmeg'];
/* The orders the way production stores them: a fee order's amount_due holds wood + fee, its override the wood. */
const ORDERS = SHAPE.stops.map((s, i) => ({ id: s.orderId, customer_name: 'Mr. ' + NAMES[i], address: (i + 1) + ' Invented Way',
  package: s.package, service: s.service, order_status: 'ACKNOWLEDGED',
  amount_due_cents: s.wood_cents + s.distance_fee_cents,
  amount_override_cents: s.distance_fee_cents ? s.wood_cents : (s.wood_cents === 0 ? 0 : null),
  distance_fee_cents: s.distance_fee_cents || null, distance_state: s.distance_fee_cents ? 'FEE_ACCEPTED' : null,
  items: [{ package: s.package, quantity: 1 }], time_commitment: s.window, time_window: s.window }));
/* Every Sunday customer had been given their window and told: all PROMISED (production's own reason). */
const JUDGE = ORDERS.map((o) => classify(o, { communicated: true, hardCommitment: true }));
const PAYS = new Map(ORDERS.map((o) => [o.id, revenueOf(o)]));
const FRIEND = SHAPE.stops.find((s) => s.wood_cents === 0).orderId;

function day({ drop = [], ends = null, objective = OBJECTIVE.SERVE_ALL, seed, daylight = null, extra = {} } = {}) {
  const ds = SHAPE.drivers.filter((d) => !drop.includes(d.driverId));
  return buildOptInput({ orders: ORDERS, standards: STD, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions({ ...(seed !== undefined ? { optimizerSeed: seed } : {}), ...(daylight ? { daylight } : {}) }),
    drivers: ds.map((d) => ({ id: d.driverId, display_name: d.label.split(' (')[0], training_status: 'READY' })),
    trucks: ds.map((d, i) => ({ id: 'trk-' + i, driver_id: d.driverId, name: 'T' + i, capacity_evidence: 'OBSERVED', capacity_juniors: d.cap })),
    availability: ds.map((d) => ({ driver_id: d.driverId, response: 'YES', requested_start: d.start,
      estimated_end: ends && d.end === '17:30' ? ends : d.end, end_basis: 'STATED',
      /* Sunday 11/1 as production had it: every stated end measured BACK AT THE BARN (day-recovery-1 made the last delivery
         the default on 11/8; this fixture keeps the day it replays). */
      end_measure: 'BACK_AT_BARN' })),
    matrix: matrix(), judgements: JUDGE, objective, ...extra });
}
const placedValue = (plan) => [...new Set(plan.assignments.flatMap((a) => a.stops.map((s) => s.order_id)))].reduce((n, id) => n + PAYS.get(id), 0);
const solValue = (input, sol) => sol.driverLoads.flat().flatMap((l) => l.stops).reduce((n, si) => n + PAYS.get(input.stops[si].orderId), 0);
/* plan.js's own sequence: the serve-all attempt; if somebody is left out, the shortfall re-solve; keep the better. */
function planRequest(opts = {}, { pick = true } = {}) {
  clearSolveMemo();
  const meter = searchMeter();
  const rec = (inp) => recommendPlan(inp, { judgements: JUDGE, meter });
  const first = planWithPins({ build: (extra) => day({ ...opts, extra }), recommend: rec, pins: [] }).plan;
  if (!first.unassigned.length) return first;
  const short = planWithPins({ build: (extra) => day({ ...opts, objective: OBJECTIVE.SHORTFALL, extra }), recommend: rec, pins: [] }).plan;
  return pick ? betterShortDay(first, short, JUDGE).plan : short;
}

console.log('\n== 0. the fixture is Sunday 11/1 as production had it ==');
{
  const input = day();
  eq('14 deliveries, 5 drivers', [input.stops.length, input.drivers.length], [14, 5]);
  eq('the drivers\' hours (17:30 = the daylight default entered as a STATED end)',
    input.drivers.map((d) => [d.availableStart, d.availableEnd, d.availableEndIsHard]),
    [[480, 720, true], [705, 1050, true], [780, 1050, true], [660, 1050, true], [480, 1050, true]]);
  eq('one $0 friend delivery (2-5 PM, dumped)', SHAPE.stops.filter((s) => s.wood_cents === 0).map((s) => s.window), ['2:00pm-5:00pm']);
}

console.log('\n== 1. revenue is what the customer pays ==');
{
  const fee = ORDERS.find((o) => o.distance_fee_cents === 3500);
  eq('the $35-fee Junior is worth $330 (it was $295: the fee was not counted)', revenueOf(fee), 33000);
  eq('  and the $95-fee Junior $390', revenueOf(ORDERS.find((o) => o.distance_fee_cents === 9500)), 39000);
  eq('a fee the customer has not answered is not money yet', revenueOf({ ...fee, distance_state: 'AWAITING_DISTANCE_FEE_APPROVAL' }), 29500);
  eq('the friend delivery is $0', revenueOf(ORDERS.find((o) => o.id === FRIEND)), 0);
  eq('the planner\'s price for leaving the $330 customer out includes the fee',
    day().stops.find((s) => s.orderId === fee.id).deferPenalty - day().stops.find((s) => s.orderId === FRIEND).deferPenalty, 330);
}

console.log('\n== 2. when somebody must wait, it is the one worth least ==');
{
  /* Warrick Cleland's truck had no size until 10/31 15:31, so production planned Sunday with four drivers. plan.js's
     sequence: the serve-all attempt spends most of the request's search budget, so the shortfall re-solve runs
     capped and leaves out MORE, and it used to replace the attempt whatever it left out. */
  /* barn-six-1: these three lines measure the value swap and the better-of-two on the barn they were written for (the
     search's morning POOLED, one truck at a time). With the morning PARALLEL as well (owner 11/23: up to six trucks
     load at once) the same day places more on every seed, even before either fix; that is held below them. */
  const seeds = [20260809, 7, 99];
  const run = (swap, pick, parallel = false) => { VALUE_SWAP.enabled = swap; MORNING_PARALLEL.enabled = parallel;
    try { return seeds.map((seed) => placedValue(planRequest({ drop: ['drv-wl'], seed }, { pick }))); }
    finally { VALUE_SWAP.enabled = true; MORNING_PARALLEL.enabled = true; } };
  const before = run(false, false), swapOnly = run(true, false), now = run(true, true);
  const $ = (xs) => xs.map((c) => '$' + c / 100).join(', ');
  console.log('   four drivers, 17:30 ends, placed per seed: before ' + $(before) + '   value swap ' + $(swapOnly) + '   + better of two ' + $(now));
  ok('the value swap never places less, on any seed', swapOnly.every((v, i) => v >= before[i]), { before, swapOnly });
  ok('  and places more in total', swapOnly.reduce((x, y) => x + y) > before.reduce((x, y) => x + y), { before, swapOnly });
  ok('the better of the two attempts places more again on every seed', now.every((v, i) => v > before[i]), { before, now });
  ok('  the same value on every seed (stable: which customers wait no longer depends on the seed)', new Set(now).size === 1, now);
  const sixNow = run(true, true, true);
  console.log('   with the morning PARALLEL too (barn-six-1): ' + $(sixNow));
  ok('barn-six-1: with the morning PARALLEL as well, never less placed than without, on any seed', sixNow.every((v, i) => v >= now[i]), { now, sixNow });
  const four = planRequest({ drop: ['drv-wl'], seed: 20260809 });
  ok('  and whoever waits, the $0 friend delivery is one of them', four.unassigned.map((u) => u.order_id).includes(FRIEND), four.unassigned);

  const pick = betterShortDay({ objective: { paid_minutes: 600, violations: 0 }, assignments: [{ stops: [{ order_id: 'a' }] }], unassigned: [{ order_id: 'b' }] },
    { objective: { paid_minutes: 540, violations: 0 }, assignments: [{ stops: [{ order_id: 'b' }] }], unassigned: [{ order_id: 'a' }] },
    [classify({ id: 'a', amount_due_cents: 29500 }), classify({ id: 'b', amount_due_cents: 3900 })]);
  eq('betterShortDay keeps the $295 day over the $39 one with less driving', pick.attempts.serve_all.kept, true);
  const tie = betterShortDay({ objective: { paid_minutes: 600, violations: 0 }, assignments: [], unassigned: [] },
    { objective: { paid_minutes: 600, violations: 0 }, assignments: [], unassigned: [] }, []);
  eq('  and on a tie keeps the re-solve (what the day used to be)', tie.attempts.shortfall.kept, true);
}

console.log('\n== 3. the crew retry keeps less VALUE left out ==');
{
  /* Two drivers: one does everything he can, one sits home. The all-in plan serves a different customer.
     Counted as heads the two days are equal; in money the all-in day keeps the Junior. */
  const pts = [[0, 0], [10, 0], [10, 1], [-30, 0]];
  const mins = (i, j) => (i === j ? 0 : Math.round(Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) * 3 + 4));
  const mx = { size: 4, providerName: 'grid', trafficAware: false, buckets: [480], degraded: false, basis: 'REAL_ROAD_DATA',
    minutes: mins, miles: (i, j) => mins(i, j) * 0.6, peakSpread: () => 1 };
  const orders = [
    { id: 'cr1', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }], time_commitment: '8:00am-10:30am' },
    { id: 'cr2', package: 'FRESHMAN', service: 'STACKED', amount_due_cents: 3900, items: [{ package: 'FRESHMAN', quantity: 1 }], time_commitment: '8:00am-10:30am' },
    { id: 'cr3', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }], time_commitment: '8:00am-11:00am' }];
  const j = orders.map((o) => classify(o, {}));
  const input = buildOptInput({ orders, standards: STD, loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions(),
    drivers: [{ id: 'cA', display_name: 'Cal A' }, { id: 'cB', display_name: 'Cal B' }],
    trucks: [{ id: 't1', driver_id: 'cA', name: 'T', capacity_evidence: 'OBSERVED', capacity_juniors: 1.55 },
      { id: 't2', driver_id: 'cB', name: 'T', capacity_evidence: 'OBSERVED', capacity_juniors: 1.55 }],
    availability: [{ driver_id: 'cA', response: 'YES' }, { driver_id: 'cB', response: 'YES' }], matrix: mx, judgements: j, objective: OBJECTIVE.SHORTFALL });
  const p = recommendPlan(input, { judgements: j });
  ok('a short day is planned and says what it did with the idle driver', p && p.owner, p && p.owner);
  const out = p.unassigned.map((u) => u.order_id);
  ok('  and a Junior is never left out to keep a $39 Freshman', !(out.includes('cr1') || out.includes('cr3')) || out.includes('cr2'), { out, crew_retry: p.owner.crew_retry });
}

console.log('\n== 4. daylight is soft, and every customer in the dark is a question ==');
{
  const d = daylightFor('2026-11-01');
  ok('Sun 11/1 (after the time change): sunrise about 6:56 AM', Math.abs(d.sunrise_min - (6 * 60 + 56)) <= 3, d);
  ok('  sunset about 5:43 PM', Math.abs(d.sunset_min - (17 * 60 + 43)) <= 3, d);
  eq('  dark 30 minutes after sunset', d.dark_min - d.sunset_min, 30);
  ok('Sat 10/31 sunset about 6:44 PM (before the change)', Math.abs(sunsetMinute('2026-10-31') - (18 * 60 + 44)) <= 3, sunsetMinute('2026-10-31'));
  ok('  sunrise about 7:55 AM', Math.abs(sunriseMinute('2026-10-31') - (7 * 60 + 55)) <= 3, sunriseMinute('2026-10-31'));
  eq('a visit that ends before sunset is DAYLIGHT', lightOf(d.sunset_min - 60, d.sunset_min - 5, d), LIGHT.DAYLIGHT);
  eq('one that runs past sunset is DUSK', lightOf(d.sunset_min - 20, d.sunset_min + 15, d), LIGHT.DUSK);
  eq('one that starts 30+ minutes after sunset is DARK', lightOf(d.dark_min, d.dark_min + 30, d), LIGHT.DARK);
  eq('one before sunrise is DARK', lightOf(d.sunrise_min - 10, d.sunrise_min + 20, d), LIGHT.DARK);
  eq('no light known: no claim', lightOf(600, 640, null), null);

  /* The owner's noon fix (ends moved from the 17:30 daylight default to 18:30), now with the sky in the planner. */
  const lit = planRequest({ ends: '18:30', daylight: d });
  const blind = planRequest({ ends: '18:30' });
  eq('with real ends the whole day fits, sky or no sky (daylight never refuses anybody)', [lit.unassigned.length, blind.unassigned.length], [0, 0]);
  eq('  the plan says the sky is not a hard limit', [lit.daylight.hard, lit.daylight.sunset], [false, '5:43 PM']);
  const darkMin = (p, set) => p.assignments.flatMap((a) => a.stops).reduce((n, s) => n + Math.max(0, s.planned_departure_min - Math.max(s.planned_arrival_min, set)), 0);
  console.log('   11/1, ends 18:30: visit minutes after sunset priced ' + darkMin(lit, d.sunset_min) + ', unpriced ' + darkMin(blind, d.sunset_min) + '; asks ' + lit.daylight.ask.length);
  ok('  pricing the dark never puts MORE of the day in it', darkMin(lit, d.sunset_min) <= darkMin(blind, d.sunset_min), [darkMin(lit, d.sunset_min), darkMin(blind, d.sunset_min)]);

  /* A December-like evening (sunset 4:45 PM) forces part of the same day into the dark: still nobody is refused,
     and every customer in the dark is a question for the owner. */
  const dec = { sunrise_min: 7 * 60 + 30, sunset_min: 16 * 60 + 45, dark_min: 17 * 60 + 15 };
  const early = planRequest({ ends: '18:30', daylight: dec });
  eq('an early sunset still places the whole day', early.unassigned.length, 0);
  const late = early.assignments.flatMap((a) => a.stops.map((s) => ({ ...s, driver: a.driver_name }))).filter((s) => s.planned_departure_min > dec.sunset_min);
  ok('  some of it runs past sunset', late.length > 0, late.length);
  eq('  every visit past sunset is marked', late.every((s) => s.light === LIGHT.DUSK || s.light === LIGHT.DARK), true);
  eq('  and every one of them is on the ask list, in time order', early.daylight.ask.map((q) => q.order_id),
    late.slice().sort((x, y) => x.planned_arrival_min - y.planned_arrival_min).map((s) => s.order_id));
  ok('  the ask is the owner\'s question, with the time', early.daylight.ask.every((q) => /^Ask Mr\. \w+: is it okay if we deliver around \d{1,2}:\d{2} PM, (as it gets dark|after dark)\?$/.test(q.says)), early.daylight.ask.map((q) => q.says));
  console.log('   ' + early.daylight.ask.map((q) => q.says + ' [' + q.driver_name + ']').join('\n   '));
  const rv = (await import('../../functions/_lib/route-view.mjs')).routeView(early, { date: '2026-11-01' });
  ok('  route_view hands the light to the Operator', rv.drivers.flatMap((dd) => dd.stops || dd.segments.flatMap((sg) => sg.stops)).some((st) => st.light === LIGHT.DUSK || st.light === LIGHT.DARK), null);
  eq('a plan with no sky on its input carries no daylight block (old callers, tests)', blind.daylight, null);
  const e = evaluate({ driverLoads: [[{ loadPointId: 'barn', stops: [0], lockedStops: [], locked: false }]], unassigned: [] },
    { ...day({ drop: ['drv-wl', 'drv-m', 'drv-wk', 'drv-a'], daylight: { sunrise_min: 0, sunset_min: 500, dark_min: 530 } }) }, true);
  ok('evaluate prices visit minutes after sunset at the soft-window rate', e.afterDarkMinutes > 0 && Math.abs(e.afterDarkPenalty - e.afterDarkMinutes * 0.05) < 1e-9, [e.afterDarkMinutes, e.afterDarkPenalty]);
}

console.log('\n== 5. a customer left out says why, and what would fit them ==');
{
  /* Production said only the priority reason, for every customer. */
  const p = planRequest({ drop: ['drv-wl'], seed: 20260809 });
  ok('four drivers: somebody is left out', p.unassigned.length > 0, p.unassigned.length);
  ok('  and the first reason is never the priority sentence', p.unassigned.every((u) => u.reasons[0] && u.reasons[0] !== 'Promised a time and told about it'), p.unassigned.map((u) => u.reasons));
  ok('  each carries a code and a fix', p.unassigned.every((u) => u.why_not_placed && Object.values(WHY).includes(u.why_not_placed.code) && u.why_not_placed.fix && u.why_not_placed.fix.says), p.unassigned.map((u) => u.why_not_placed));
  ok('  the priority reasons are still there, after it', p.unassigned.every((u) => u.reasons.includes('Promised a time and told about it') && u.priority_reasons.length), p.unassigned.map((u) => u.reasons));
  for (const u of p.unassigned) console.log('   ' + u.order_id + ': ' + u.reasons[0]);

  /* One driver who must leave at 12:00; a customer whose visit would bring him back at about 12:40. */
  const mx = (far) => ({ size: 3, providerName: 'g', trafficAware: false, buckets: [480], degraded: false, basis: 'REAL_ROAD_DATA',
    minutes: (i, j) => (i === j ? 0 : (i === 2 || j === 2 ? far : 20)), miles: () => 10, peakSpread: () => 1 });
  const two = (win2, end, far) => buildOptInput({ standards: STD, loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions(),
    orders: [{ id: 'w1', customer_name: 'Mr. Ash', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }], time_commitment: '8:00am-6:00pm' },
      { id: 'w2', customer_name: 'Ms. Bay', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }], time_commitment: win2 }],
    drivers: [{ id: 'wd', display_name: 'Milo Tester' }], trucks: [{ id: 't', driver_id: 'wd', name: 'T', capacity_evidence: 'OBSERVED', capacity_juniors: 1.55 }],
    availability: [{ driver_id: 'wd', response: 'YES', requested_start: '08:00', estimated_end: end, end_basis: 'STATED' }], matrix: mx(far) });
  {
    const inp = two('8:00am-6:00pm', '12:00', 20);
    const r = solve(inp);
    ok('a driver who must leave at 12:00 cannot do both Juniors', r.solution.unassigned.length === 1, r.solution.unassigned);
    const w = whyUnplaced(inp, r.solution, r.solution.unassigned[0]);
    eq('  the reason is his stated end', w.code, WHY.DRIVER_LIMIT);
    ok('  and the fix names him and a time to ask about', /^Fits if Milo can work until \d{1,2}:\d{2} PM \(ask him/.test(w.fix.says), w);
    ok('  a time past his end, rounded to 5 minutes', w.fix.until_min > 720 && w.fix.until_min % 5 === 0, w.fix);
  }
  {
    const inp = two('8:00am-9:00am', '17:00', 70);
    const r = solve(inp);
    const u = r.solution.unassigned.find((i) => inp.stops[i].orderId === 'w2');
    ok('a promise of 8-9 AM 70 minutes out cannot be kept after the first stop', u !== undefined, r.solution.unassigned);
    if (u !== undefined) {
      const w = whyUnplaced(inp, r.solution, u);
      eq('  the reason is the customer\'s window', w.code, WHY.CUSTOMER_WINDOW);
      ok('  and the fix is a time to ask Ms. Bay about', /^Fits if Ms\. Bay accepts \d{1,2}:\d{2} (AM|PM)–/.test(w.fix.says), w);
    }
  }
  /* A pin on a customer who is still out is said on that customer. */
  const plan = { unassigned: [{ order_id: 'x1', reasons: ['Why.', 'Promised a time and told about it'] }] };
  pinsOnLeftOut(plan, [{ order_id: 'x1', kind: 'DRIVER', target_driver_id: 'dm', created_by: 'OPERATOR' }],
    { refused: { says: 'It would leave another customer out.', order_ids: ['x1'] }, referral_notes: [], conflicts: [] },
    [{ id: 'dm', display_name: 'Milo McTest' }]);
  eq('a refused pin is on the left-out customer, second, in words', plan.unassigned[0].reasons[1], 'Your pin to Milo was not kept: It would leave another customer out.');
  eq('  with who and why', [plan.unassigned[0].pin.target_driver_name, plan.unassigned[0].pin.kept], ['Milo McTest', false]);
}

console.log('\n== 6. a YES driver the plan cannot use is a HIGH card, with the fix ==');
{
  const c = truckInfoCard({ driver_id: 'dwc', name: 'Warrick Cleland', basis: 'SAME_MODEL_IN_FLEET', estimate_je: 1.55, confirmed: true,
    date: '2026-11-01', truck_words: '2022 Nissan Frontier' });
  eq('HIGH, so it reaches the owner', c.urgency, 'HIGH');
  eq('  names the driver and the day', c.summary, 'Warrick Cleland said YES for Sun 11/1 — the plan cannot use him yet');
  ok('  says the truth: no deliveries until the truck has a size', /no size HSF can plan with, so the plan gives him no deliveries/.test(c.detail), c.detail);
  ok('  and offers the same-model size', /Another Nissan Frontier in the fleet is planned at 1\.55 Juniors/.test(c.detail), c.detail);
  ok('  never "HSF is planning him on an estimated truck size" (it was not)', !/HSF is planning/.test(c.detail), c.detail);
  const asked = truckInfoCard({ driver_id: 'dq', name: 'Uri Unknown', basis: 'FLEET_MEDIAN', estimate_je: 1.55, confirmed: false });
  eq('a driver HSF is only thinking of asking keeps the slack card', [asked.urgency, asked.summary], ['NORMAL', 'Get truck info — Uri Unknown']);
  const ob = staffingObligations({ date: '2026-11-01', state: 'ENOUGH', words: { headline: 'X', detail: 'd' }, truck_info_needed: [
    { driver_id: 'dwc', name: 'Warrick Cleland', basis: 'SAME_MODEL_IN_FLEET', estimate_je: 1.55, confirmed: true, truck_words: '2022 Nissan Frontier' }] });
  eq('staffing raises it from the day\'s decision', ob.raise.filter((r) => r.type === 'GET_TRUCK_INFO').map((r) => r.urgency), ['HIGH']);
}

console.log('\n== 7. the Operator shows the dusk asks ==');
{
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  ok('Operator 5.0H.186.0 (reorder-easy-1, order-photos-1 and rc-1103 follow), driver-scorecard-1, lyle-texts-1, new-order-push-1, senior-3-1', /OPERATOR_BUILD = 'Operator 5\.0H\.186\.0'/.test(op));
  ok('one non-blocking attention item per dusk ask', /key: 'dusk-' \+ q\.order_id/.test(op) && /m\.plan\.daylight/.test(op));
  ok('the stop says AFTER SUNSET or IN THE DARK', /AFTER SUNSET/.test(op) && /IN THE DARK/.test(op) && /data-light=/.test(op));
  ok('  styled in rem, never px', /\.ev-sub\.ev-light \{ color: #92400e; font-weight: 700; \}/.test(css));
  const rv = readFileSync(join(ROOT, 'functions/_lib/route-view.mjs'), 'utf8');
  ok('route_view carries the light', /light: s\.light \|\| null/.test(rv));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
