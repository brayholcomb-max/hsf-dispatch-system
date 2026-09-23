/* LC1 — WHAT THE PLANNER IS ACTUALLY TRYING TO DO (2026-09-23).
 *
 * This pass audited the routing objective rather than rebuilding it, and found one thing wrong:
 * a decision the owner had made, written down, and set to zero — in a file that does not run.
 *
 * `vendor/domain/assumptions.ts` carries a twenty-line comment retiring the fairness penalty
 * ("Spreading the work is not a business goal", 5.0H.48B Part 13) and sets it to 0. But the
 * vendored optimizer imports Assumptions with `import type` only, so nothing ever reads that
 * file's values. Every live plan is built from `defaultAssumptions()` in adapter.mjs, where the
 * penalty was still 9. So HSF had been paying, on every Saturday since, to even out shifts it had
 * decided not to care about evening out.
 *
 * These tests pin the objective where it actually binds, in the terms the owner stated it:
 * customer promises are not for sale, the barn closes at seven, and among the plans that keep
 * every promise the cheapest paid time wins — with nothing else quietly on the scale.
 */
import { defaultAssumptions, ASSUMED_DRIVER_START_MIN, ASSUMED_DRIVER_END_MIN }
  from '../../functions/_lib/optimizer/adapter.mjs';
import { BAND } from '../../functions/_lib/priority.mjs';
import { readFileSync } from 'node:fs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what + (got === undefined ? '' : '  got=' + JSON.stringify(got))); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), a);

const src = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const a = defaultAssumptions();

console.log('\n== 1-3. the retired objective is retired where it binds ==');
{
  eq('1. the live planner charges nothing for an uneven day', a.fairnessPenaltyPerHour, 0);

  /* THE TWO COPIES MUST AGREE. The whole defect was a decision recorded in the copy nobody runs.
     A future reader changing one of them should be made to change the other or explain why. */
  const dead = /fairnessPenaltyPerHour:\s*(\d+(?:\.\d+)?)/.exec(src('functions/_lib/optimizer/vendor/domain/assumptions.ts'));
  eq('2. and the file that records the owner’s decision still says the same number',
    Number(dead && dead[1]), a.fairnessPenaltyPerHour);

  /* The tolerance survives, exactly as the owner's note says, so the term can be reinstated with
     one number if a balanced day is ever worth paying for. */
  ok('3. the term is retired, not deleted', Number.isFinite(a.fairnessSpreadToleranceHours),
    a.fairnessSpreadToleranceHours);
}

console.log('\n== 4-5. a short shift is not fairness, and is unchanged ==');
{
  /* Calling a teenager to the barn for seventy minutes wastes their morning whichever way the
     work is divided. That is an operational fact, it is soft, and this pass did not touch it. */
  eq('4. a minimum sensible shift is still 2 hours', a.minimumShiftMinutes, 120);
  ok('5. and it is still a cost rather than a refusal', a.shortShiftPenaltyPerMinute > 0,
    a.shortShiftPenaltyPerMinute);
}

console.log('\n== 6-8. the 7 PM barn rule is untouched ==');
{
  eq('6. every route is home by seven', a.dayLatestReturnMin, 19 * 60);
  const sched = src('functions/_lib/optimizer/vendor/optimizer/schedule.ts');
  ok('7. and it is a hard ceiling on top of any hours a driver gave, never a preference',
    /Math\.min\(driver\.availableEnd,\s*a\.dayLatestReturnMin\)/.test(sched) &&
    /kind:\s*"DRIVER_END"/.test(sched));
  ok('8. a driver’s own end is a deadline only when he said it was',
    /driver\.availableEndIsHard/.test(sched));
}

console.log('\n== 9-11. a customer promise is not for sale ==');
{
  const sched = src('functions/_lib/optimizer/vendor/optimizer/schedule.ts');
  ok('9. a committed window is a violation to break, not a penalty to pay',
    /kind:\s*"HARD_WINDOW"/.test(sched), true);
  ok('10. and the whole visit has to fit inside it, not merely the arrival',
    /fitIntoIntervals\(stop\.hardIntervals,\s*t,\s*stop\.serviceMinutes\)/.test(sched));

  /* Money must never outbid a promise. The priority bands are deliberately unbridgeable, and
     `priority.test.mjs` already proves they cannot be bridged at many times HSF's real volume;
     this only pins that the ordering itself survives an objective change. */
  ok('11. a protected delivery outranks an urgent one by orders of magnitude, and both outrank routine',
    BAND[1] >= BAND[2] * 1000 && BAND[2] > BAND[3],
    [BAND[1], BAND[2], BAND[3]]);
}

console.log('\n== 12-13. what HSF refuses to price ==');
{
  /* The owner's rule: nothing invented. No fuel, no mileage, no wear. */
  const cost = src('functions/_lib/optimizer/vendor/domain/cost.ts');
  ok('12. miles are reported and never priced', /not reimbursed|never priced/i.test(cost));
  const keys = Object.keys(a).join(' ');
  ok('13. and no fuel, mileage or depreciation figure exists to be priced with',
    !/fuel|mileage|depreciation|wearCost/i.test(keys), keys.match(/fuel|mileage|depreciation/gi));
}

console.log('\n== 14-15. the day HSF assumes for a yes with no hours ==');
{
  /* Named in this pass so the Driver app can tell him, in the planner's own numbers, what HSF
     will do if he leaves the times blank. Two bare literals could drift; one constant cannot. */
  eq('14. the assumed day is 8 to 5', [ASSUMED_DRIVER_START_MIN, ASSUMED_DRIVER_END_MIN], [480, 1020]);
  const ad = src('functions/_lib/optimizer/adapter.mjs');
  ok('15. and the planner reads the constant rather than repeating the numbers',
    /availableStart: hhmmToMinutes\(av && av\.requested_start, ASSUMED_DRIVER_START_MIN\)/.test(ad) &&
    /availableEnd: hhmmToMinutes\(av && av\.estimated_end, ASSUMED_DRIVER_END_MIN\)/.test(ad));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
