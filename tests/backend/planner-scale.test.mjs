/* PLANNER-SPEED-2 — a three-times-bigger Saturday still gets a plan, the same plan every time.
 *
 * The search used to have no bound at all: 60 deliveries on 10 drivers took 205 s of CPU for one
 * solve, and a Pages Function is killed at 30. solve() now counts the days it scores and stops at a
 * budget sized to the day (searchBudget). This suite holds the four promises that change rests on:
 *
 *   1. a 60 x 10 day finishes inside its budget and serves customers;
 *   2. the budget is a COUNT, so the same day gives the same plan twice in one process, wherever
 *      the global counter happens to stand (the release gate depends on that);
 *   3. a day the size HSF has today is not touched: the default solve is exactly the unbudgeted one;
 *   4. recommendPlan answers a repeated question from memory with the identical plan, and a
 *      changed question is solved again.
 *
 * No network, no database.
 *   node tests/backend/planner-scale.test.mjs
 */

import { syntheticDay } from '../../scripts/planner-scale-bench.mjs';
import { solve, searchBudget } from '../../functions/_lib/optimizer/vendor/optimizer/solve.ts';
import { evaluationCount } from '../../functions/_lib/optimizer/vendor/optimizer/evaluate.ts';
import { recommendPlan } from '../../functions/_lib/optimizer/adapter.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const same = (a, b) => JSON.stringify(a.solution) === JSON.stringify(b.solution) &&
  a.evaluation.score === b.evaluation.score;

console.log('\n== 60 deliveries, 10 drivers ==');
{
  const input = syntheticDay(60, 10);
  const budget = searchBudget(input);
  const e0 = evaluationCount();
  const c0 = process.cpuUsage();
  const r = solve(input);
  const cpu = process.cpuUsage(c0);
  const used = evaluationCount() - e0;
  const secs = (cpu.user + cpu.system) / 1e6;
  console.log('  ' + used + ' days scored of ' + budget + ', ' + secs.toFixed(2) + ' s CPU, ' +
    r.evaluation.unassignedCount + ' unassigned');
  /* The last step taken and the closing rescue may run a little past the line; a tenth is plenty. */
  ok('the solve stays inside its budget', used <= budget * 1.1, { used, budget });
  ok('the plan it returns is feasible', r.evaluation.feasible === true);
  ok('it serves most of the day (the unbudgeted search served 46 of 60)',
    60 - r.evaluation.unassignedCount >= 40, { unassigned: r.evaluation.unassignedCount });
  /* CPU is printed, not asserted: a gate round on a loaded machine must not fail on a clock. The
     count above is the deterministic stand-in for it. */
  const again = solve(syntheticDay(60, 10));
  ok('the same day gives the same plan again', same(r, again));
}

console.log('\n== a 40-delivery tight day, twice ==');
{
  solve(syntheticDay(12, 4)); // move the global counter; only differences of it may matter
  const a = solve(syntheticDay(40, 8, 1, true));
  const b = solve(syntheticDay(40, 8, 1, true));
  ok('an oversubscribed day is deterministic under the budget', same(a, b));
}

console.log('\n== today-sized days are not touched ==');
for (const [n, d] of [[10, 3], [20, 6]]) {
  const input = syntheticDay(n, d);
  const budgeted = solve(input);
  const free = solve(input, { budget: Infinity });
  ok(n + ' x ' + d + ': the default solve is the unbudgeted solve', same(budgeted, free));
}

console.log('\n== one question, one solve ==');
{
  const input = syntheticDay(14, 4);
  const e0 = evaluationCount();
  const first = recommendPlan(input);
  const e1 = evaluationCount();
  const second = recommendPlan(input);
  const e2 = evaluationCount();
  ok('a repeated recommendPlan returns the identical plan', JSON.stringify(first) === JSON.stringify(second));
  ok('and does not search again (a re-score only)', e2 - e1 <= 2 && e1 - e0 > 1000, { first: e1 - e0, second: e2 - e1 });
  const changed = { ...input, stops: input.stops.map((s, i) => i === 0 ? { ...s, serviceMinutes: s.serviceMinutes + 20 } : s) };
  const e3 = evaluationCount();
  recommendPlan(changed);
  ok('a changed day is solved again', evaluationCount() - e3 > 1000);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
