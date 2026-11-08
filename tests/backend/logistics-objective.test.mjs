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
 * IT IS STILL 9. Setting it to 0 is one character and is very probably right, but it changes the
 * shape of every plan the business makes, and it showed that at once: browser/operator-repair went
 * 35/0 to 26/1, because that suite's two-driver repaired day was being produced by this penalty
 * rather than by the work it was carrying. The product was correct in both runs. The fixture was
 * not, and rebuilding it belongs in its own slice rather than inside a pass about who can drive.
 *
 * So these tests pin the objective where it actually binds, in the terms the owner stated it —
 * customer promises are not for sale, the barn closes at seven, nothing invented is ever priced —
 * and they pin the fairness disagreement as a disagreement, so it cannot be forgotten and the
 * next pass has a test to flip.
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

console.log('\n== 1-3. a decision recorded in a file that does not run ==');
{
  /* THIS SECTION PINS A KNOWN DISAGREEMENT RATHER THAN A FIXED DEFECT, deliberately.
   *
   * The owner retired the fairness penalty in 5.0H.48B Part 13 and the reasoning was written into
   * vendor/domain/assumptions.ts, which sets it to 0. That file is imported with `import type`
   * only, so nothing has ever read its values: every live plan is built from adapter.mjs, where
   * the penalty is still 9. The decision has never taken effect.
   *
   * LC1 found this, set it to 0, watched browser/operator-repair go 35/0 to 26/1 — its fixture's
   * two-driver repaired day was being produced by the penalty rather than by the work — and put it
   * back. The product was correct either way; the fixture was not, and rebuilding it is a piece of
   * work that should not ride along inside a pass about driver availability.
   *
   * So these assertions state what is true today and why, which is the only honest thing a test
   * can do about a decision that has not been carried out yet. Flipping them, and rebuilding that
   * fixture so its scenario stands on the work, is the slice that finishes this. */
  eq('1. the live planner still charges for an uneven day — the decision has not taken effect',
    a.fairnessPenaltyPerHour, 9);

  const dead = /fairnessPenaltyPerHour:\s*(\d+(?:\.\d+)?)/.exec(
    src('functions/_lib/optimizer/vendor/domain/assumptions.ts'));
  eq('2. and the file that records the decision still says 0, which nothing reads',
    Number(dead && dead[1]), 0);

  ok('   the disagreement is written where somebody changing the number will read it',
    /does not run|import type/i.test(src('functions/_lib/optimizer/adapter.mjs')));

  /* The tolerance is real either way: it is what the term would be measured against. */
  ok('3. the tolerance the term is measured against exists',
    Number.isFinite(a.fairnessSpreadToleranceHours), a.fairnessSpreadToleranceHours);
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
    /* live-dispatch-1: the visit is `svc` = stop.serviceMinutes plus a first-routes driver's first-stop minutes (0 for everyone else). */
    /fitIntoIntervals\(stop\.hardIntervals,\s*t,\s*(stop\.serviceMinutes|svc)\)/.test(sched) &&
    /const svc = stop\.serviceMinutes \+ firstStopExtraLeft;/.test(sched));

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
    /* ST1: the driver's hours come through effectiveWindow; the assumed day is still these constants. */
    /availableStart: win\.start_min !== null \? win\.start_min : ASSUMED_DRIVER_START_MIN/.test(ad) &&
    /availableEnd: win\.end_min !== null \? win\.end_min : ASSUMED_DRIVER_END_MIN/.test(ad));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
