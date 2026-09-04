/* WHAT A TRUCK HOLDS, AND WHAT A PACKAGE IS (5.0H.55, Parts 18-24, 27).
 *
 * Two separate corrections, both about the same failure: a number that looks
 * like a measurement but is an assumption nobody has revisited.
 *
 * 1. THE LOAD HEIGHT. The model assumed every HSF load rises to about cab-roof
 *    height — sixteen inches above the bed rails. The owner's operating fact is
 *    now different: drivers stack across nearly the whole bed and round the load
 *    over the top, with a CROWN that may approach ten inches at the centre.
 *
 *    The tempting fix is to change 16 to 10. It is wrong, and knowably so: a
 *    crown is the tallest point of a rounded load, and capacity needs the
 *    average height over the whole bed. The average is smaller than the peak.
 *    So the model keeps the two apart and uses only the average, labelled as an
 *    owner estimate rather than a measurement.
 *
 * 2. WHAT A PACKAGE IS. HSF's packages are the pile in the website photograph.
 *    When the wood is split smaller the piece TARGET rises so the customer still
 *    gets the same amount. Any package whose size is derived from that count
 *    therefore shrinks when the count rises — same photo, same money, less
 *    volume in the planner. This suite pins that shut.
 *
 * And one rule that outranks both: a real load that left the barn beats every
 * line of arithmetic here.
 */

import {
  CAPACITY_MODEL_REV, EFFECTIVE_STACK_RISE_IN, MAX_CROWN_ABOVE_RAILS_IN,
  RETIRED_CAB_RISE_ABOVE_RAILS_IN, CAB_RISE_ABOVE_RAILS_IN,
  PHYSICAL_PACKAGE_JE, PIECE_DERIVED_PACKAGES,
  hsfOperationalCapacity, stackHeightIn
} from '../../functions/_lib/capacity-model.mjs';
import { juniorEquivalent } from '../../functions/_lib/optimizer/adapter.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* ==========================================================================
   1. THE CAB-HEIGHT ASSUMPTION IS RETIRED
   ========================================================================== */

console.log('\n== the model no longer assumes a load reaches cab height ==');
{
  eq('the model revision moved on', CAPACITY_MODEL_REV, 3);
  ok('the retired figure is kept as history, not as a default',
     RETIRED_CAB_RISE_ABOVE_RAILS_IN === 16, RETIRED_CAB_RISE_ABOVE_RAILS_IN);
  ok('and nothing plans with it any more',
     CAB_RISE_ABOVE_RAILS_IN !== RETIRED_CAB_RISE_ABOVE_RAILS_IN,
     { using: CAB_RISE_ABOVE_RAILS_IN });
}

console.log('\n== a crown is not an average, and only the average is used ==');
{
  ok('the crown is recorded', MAX_CROWN_ABOVE_RAILS_IN > 0, MAX_CROWN_ABOVE_RAILS_IN);
  ok('the effective average is recorded separately', EFFECTIVE_STACK_RISE_IN > 0,
     EFFECTIVE_STACK_RISE_IN);

  /* THE WHOLE POINT. If these ever become the same number, somebody has decided
     a rounded load is a rectangular one. */
  ok('and the average is smaller than the peak',
     EFFECTIVE_STACK_RISE_IN < MAX_CROWN_ABOVE_RAILS_IN,
     { average: EFFECTIVE_STACK_RISE_IN, crown: MAX_CROWN_ABOVE_RAILS_IN });

  ok('capacity uses the average, not the crown',
     CAB_RISE_ABOVE_RAILS_IN === EFFECTIVE_STACK_RISE_IN, CAB_RISE_ABOVE_RAILS_IN);

  /* And it stays inside the range the owner actually described. */
  ok('the average is within the range a ten-inch crown implies',
     EFFECTIVE_STACK_RISE_IN >= 3 && EFFECTIVE_STACK_RISE_IN <= 7,
     EFFECTIVE_STACK_RISE_IN);
}

console.log('\n== and it never claims to be a measurement ==');
{
  const c = hsfOperationalCapacity({ boxCuft: 55.5, boxDepthIn: 22.3 });
  ok('a modelled truck answers', !!c, c);
  ok('  and says the rise is an owner estimate',
     /OWNER ESTIMATE/i.test(String(c.method)), String(c.method).slice(0, 160));
  ok('  and says a crown is a peak, not a layer',
     /crown is a peak|average is what is used/i.test(String(c.method)),
     String(c.method).slice(0, 200));
  ok('  and still refuses to talk about weight',
     /nothing about weight|says nothing about weight/i.test(String(c.method)), null);
  eq('  and stamps the revision it was computed under', c.model_rev, 3);
}

console.log('\n== the correction makes trucks smaller, which is the point ==');
{
  /* The reference F-150 the fleet was built from. */
  const now = hsfOperationalCapacity({ boxCuft: 55.5, boxDepthIn: 22.3 });
  const old = hsfOperationalCapacity({ boxCuft: 55.5, boxDepthIn: 22.3,
                                       cabRise: RETIRED_CAB_RISE_ABOVE_RAILS_IN });
  ok('the corrected capacity is lower than the retired one',
     now.hsf_planning_je < old.hsf_planning_je,
     { now: now.hsf_planning_je, was: old.hsf_planning_je });

  /* AND STILL ABOVE THE RAILS. A load that stacked to exactly rail height would
     be a different (and wrong) claim. */
  const rails = hsfOperationalCapacity({ boxCuft: 55.5, boxDepthIn: 22.3, cabRise: 0 });
  ok('  and higher than a load level with the rails',
     now.hsf_planning_je > rails.hsf_planning_je,
     { now: now.hsf_planning_je, rails: rails.hsf_planning_je });

  eq('stack height is the box plus the average rise',
     stackHeightIn(22.3), 22.3 + EFFECTIVE_STACK_RISE_IN);
}

/* ==========================================================================
   2. A PACKAGE IS A PHYSICAL AMOUNT, NOT A PIECE COUNT
   ========================================================================== */

console.log('\n== the photographed packages are physical ==');
{
  for (const pkg of ['JUNIOR', 'SOPHOMORE', 'SENIOR', 'FRESHMAN']) {
    ok('  ' + pkg + ' has a physical size', PHYSICAL_PACKAGE_JE[pkg] !== undefined,
       Object.keys(PHYSICAL_PACKAGE_JE));
  }
  ok('and only CUSTOM follows the piece count',
     PIECE_DERIVED_PACKAGES.length === 1 && PIECE_DERIVED_PACKAGES[0] === 'CUSTOM',
     PIECE_DERIVED_PACKAGES);
}

console.log('\n== splitting the wood smaller does not shrink the pile ==');
{
  /* THE EXACT SCENARIO THE OWNER NAMED: the average piece gets smaller, so the
     Junior target rises from 190 to 210 to keep the photographed pile the same.
     Nothing physical has changed, so no photographed package may move. */
  const before = { packages: { JUNIOR: { count: 190 }, FRESHMAN: { count: 18 },
                               SOPHOMORE: { count: 63 } }, seniorSections: 3 };
  const after  = { packages: { JUNIOR: { count: 210 }, FRESHMAN: { count: 20 },
                               SOPHOMORE: { count: 70 } }, seniorSections: 3 };

  for (const pkg of ['JUNIOR', 'SOPHOMORE', 'SENIOR', 'FRESHMAN']) {
    const a = juniorEquivalent(pkg, before);
    const b = juniorEquivalent(pkg, after);
    ok('  ' + pkg + ' is the same physical amount either way',
       Math.abs(a - b) < 1e-9, { before: a, after: b });
  }

  /* AND THE ONE THAT SHOULD MOVE, MOVES. A custom order really is a count. */
  const c1 = juniorEquivalent('CUSTOM', before, 105);
  const c2 = juniorEquivalent('CUSTOM', after, 105);
  ok('  but 105 custom pieces IS a smaller share of a 210-piece Junior',
     c2 < c1, { before: c1, after: c2 });
}

console.log('\n== and a truck holds the same number of them ==');
{
  /* The failure this prevents end to end: a piece-count edit must not make
     every truck appear to hold more Sophomores. */
  const truck = hsfOperationalCapacity({ boxCuft: 55.5, boxDepthIn: 22.3 });
  const before = { packages: { JUNIOR: { count: 190 } }, seniorSections: 3 };
  const after  = { packages: { JUNIOR: { count: 210 } }, seniorSections: 3 };
  const fitsBefore = truck.hsf_planning_je / juniorEquivalent('SOPHOMORE', before);
  const fitsAfter  = truck.hsf_planning_je / juniorEquivalent('SOPHOMORE', after);
  ok('the same truck holds the same number of Sophomores',
     Math.abs(fitsBefore - fitsAfter) < 1e-9,
     { before: fitsBefore, after: fitsAfter });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
