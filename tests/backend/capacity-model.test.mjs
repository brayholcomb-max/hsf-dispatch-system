/* PASS 5.0H.37 — the capacity model, and the things it must never do.

   HSF now starts every truck from arithmetic instead of from UNKNOWN. That is a
   real improvement and it is also the most dangerous change in the codebase,
   because a number that appears without anyone entering it is a number nobody
   feels responsible for. Every test here is about keeping that number honest:

     - a Junior is a VOLUME, so changing the piece count must not resize a truck
     - a model estimate must never be able to describe itself as OBSERVED
     - a real load can only ever raise capacity; a small load never shrinks it
     - a load that did not fit can only ever lower it
     - rehearsals, tests, cancelled days and pre-cutover work never teach
     - there is exactly ONE function that answers "how much fits"

   No network, no database.
     node tests/backend/capacity-model.test.mjs */

import { capacityOf, capacityDetail, evidenceOf, EVIDENCE } from '../../functions/_lib/trucks.mjs';
import { MODEL_V1, modelCapacityJe, boxCuftFromDims, juniorStackedCuft, juniorLooseCuft,
         toPlanningJe, LOOSE_TO_STACKED, CAPACITY_MODEL_REV, CAB_RISE_ABOVE_RAILS_IN,
         hsfOperationalCapacity, railBoxCuftTwoTier, effectiveBedAreaSqft, stackHeightIn,
         PHYSICAL_PACKAGE_JE } from '../../functions/_lib/capacity-model.mjs';
import { juniorEquivalent } from '../../functions/_lib/optimizer/adapter.mjs';
import { ineligibleReason, provenanceWords } from '../../functions/_lib/capacity-learning.mjs';
import { buildOptInput, defaultAssumptions, recommendPlan }
  from '../../functions/_lib/optimizer/adapter.mjs';
import { readFileSync } from 'node:fs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }
function near(label, a, b, tol) {
  ok(label + '  got=' + a, Math.abs(a - b) <= tol, { expected: b, tol });
}

/* ======================================================================
   1. THE CALIBRATION IS ARITHMETIC, AND IT IS THE ARITHMETIC WE SAID
   ====================================================================== */
console.log('\n== the physical Junior ==');
near('one Junior thrown loose is ~49.86 cu ft', juniorLooseCuft(), 49.86, 0.01);
near('stacked, the same wood is ~35.6 cu ft', juniorStackedCuft(), 35.615, 0.01);
near('because stacked is ~0.7143 of loose', LOOSE_TO_STACKED, 0.7143, 0.0001);
eq('which is 1.4286 stacked over 2.0 loose, the forestry figures',
   Math.round((1.4286 / 2.0) * 10000) / 10000, LOOSE_TO_STACKED);
ok('and the reference load is recorded as THROWN, which is why the conversion exists',
   MODEL_V1.reference_stacking === 'THROWN');
ok('the factor says where it came from', /forestry|solid|stere/i.test(MODEL_V1.factor_source));
ok('and the model says out loud that it is not an HSF measurement',
   /not an HSF measurement|not a measurement/i.test(
     MODEL_V1.factor_source + ' ' + MODEL_V1.basis));
ok('and that it says nothing about weight',
   /weight|payload/i.test(MODEL_V1.basis));

/* ======================================================================
   2. A JUNIOR IS A VOLUME, NOT A PIECE COUNT
   The regression the owner asked for by name.
   ====================================================================== */
console.log('\n== changing the piece count must not resize a truck ==');
const truck52 = modelCapacityJe(52.8);
near('a 52.8 cu ft box is about 1.48 Juniors', truck52.raw_je, 1.483, 0.005);

/* Simulate the standards changing 210 -> 190 pieces. The capacity model must
   not read the package standards at all, so this is a proof by absence: the
   source file may not mention them. */
/* Comments are stripped first. The file SHOULD talk about the package
   standards — explaining why a piece count must never reach this arithmetic is
   the most important thing in it. What must not exist is code that reads them. */
const modelSrc = readFileSync(new URL('../../functions/_lib/capacity-model.mjs', import.meta.url), 'utf8');
const modelCode = modelSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
ok('the capacity model never reads the package standards',
   !/getActiveStandards|standards\.packages|JUNIOR\s*\.\s*count/.test(modelCode), 
   (modelCode.match(/standards[^\s]*/g) || []).slice(0, 3));
ok('and never reads a piece count at all',
   !/\bpieces?\b\s*[:=]/.test(modelCode));
ok('though it does explain, in prose, why the two must stay apart',
   /piece count/i.test(modelSrc));
const again = modelCapacityJe(52.8);
eq('so the same box gives the same JE no matter what a Junior is cut into',
   again.raw_je, truck52.raw_je);
eq('and the same planning number', again.planning_je, truck52.planning_je);

/* ======================================================================
   3. ROUNDING GOES DOWN, ALWAYS
   ====================================================================== */
console.log('\n== fractional JE, rounded the safe way ==');
eq('1.483 plans as 1.45, not 1.5', toPlanningJe(1.483), 1.45);
eq('1.999 plans as 1.95, never 2', toPlanningJe(1.999), 1.95);
eq('0.787 plans as 0.75', toPlanningJe(0.787), 0.75);
ok('a truck that cannot hold two Juniors is not flattened to one',
   toPlanningJe(1.483) > 1 && toPlanningJe(1.483) < 2, toPlanningJe(1.483));
eq('nothing at all is not a capacity', toPlanningJe(0), null);
eq('and neither is nonsense', toPlanningJe(NaN), null);

console.log('\n== the conservative width for beds nobody published ==');
near('a Tacoma short bed works out at ~28 cu ft',
     boxCuftFromDims({ floor_length_in: 60.5, between_wheelhouses_in: 41.5, height_in: 19.3 }),
     28.04, 0.05);
ok('which is less than a published half-ton box, as it should be',
   boxCuftFromDims({ floor_length_in: 60.5, between_wheelhouses_in: 41.5, height_in: 19.3 }) < 52.8);
eq('a missing dimension produces no volume rather than a guess',
   boxCuftFromDims({ floor_length_in: 60.5, height_in: 19.3 }), null);

/* ======================================================================
   4. MODEL IS NOT OBSERVED
   ====================================================================== */
console.log('\n== a model estimate knows what it is ==');
ok('MODEL_ESTIMATE is a real evidence level', EVIDENCE.includes('MODEL_ESTIMATE'));
ok('and it is not OBSERVED', 'MODEL_ESTIMATE' !== 'OBSERVED');

const modelled = { capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0,
                   model_capacity_je: 1.483, model_planning_je: 1.45 };
eq('a modelled truck can be planned', capacityOf(modelled), 1.45);
eq('and says the number is a model', capacityDetail(modelled).basis, 'MODEL_ESTIMATE');
eq('evidenceOf reports it truthfully', evidenceOf(modelled), 'MODEL_ESTIMATE');

const unknown = { capacity_evidence: 'UNKNOWN', capacity_juniors: 0 };
eq('an unmeasured truck with no model is still unplannable', capacityOf(unknown), null);
eq('a truck with a bed description but no model is still unplannable',
   capacityOf({ ...unknown, bed_description: '5-ft bed', truck_size: 'HALF_TON' }), null);

/* An owner who has actually loaded the truck outranks arithmetic. */
const owned = { capacity_evidence: 'ESTIMATED', capacity_juniors: 2,
                model_capacity_je: 1.483, model_planning_je: 1.45 };
eq('an owner estimate beats the model', capacityOf(owned), 2);
eq('and says so', capacityDetail(owned).basis, 'OWNER_ESTIMATE');

/* ======================================================================
   5. REAL LOADS MOVE THE NUMBER — BY THE OWNER'S 1 / 2 / 3 RULE (P2R)

   This section used to assert that ONE real load moved the plan at once: a fit
   of 1.8 raised the truck to 1.8, a "did not fit" at 1.2 planned it at 1.15, for
   every future day. The owner's standing policy replaced that: one strong
   observation is STORED, two raise a concern, and only three consistent ones
   may promote a WORKING estimate (`learnCapacity` → working_capacity_je). The
   single raw bounds are still kept — they explain the number and they detect a
   contradiction — but no single observation sets the plan any more. The full
   rule is proved in capacity-policy.test.mjs.
   ====================================================================== */
console.log('\n== what a real Saturday proves ==');
const withBigLoad = { ...modelled, observed_lower_je: 1.8 };
eq('ONE load of 1.8 that fitted is stored, and does not move the plan', capacityOf(withBigLoad), 1.45);
eq('  the plan still says where it came from', capacityDetail(withBigLoad).basis, 'MODEL_ESTIMATE');
eq('  while the load itself is kept to explain it', capacityDetail(withBigLoad).observed_lower_je, 1.8);

const withSmallLoad = { ...modelled, observed_lower_je: 0.5 };
eq('a SMALL load that fitted never shrinks the truck', capacityOf(withSmallLoad), 1.45);
ok('because a quiet Saturday is not evidence of a smaller truck',
   capacityOf(withSmallLoad) === capacityOf(modelled));

const didNotFit = { ...modelled, observed_upper_je: 1.2 };
eq('ONE load that did not fit does not shrink the truck for every future day', capacityOf(didNotFit), 1.45);

const promotedDown = { ...modelled, working_capacity_je: 1.15 };
eq('THREE consistent loads promote a working estimate, and that is planned', capacityOf(promotedDown), 1.15);
eq('  named for what it is — learned, not measured', capacityDetail(promotedDown).basis, 'WORKING_ESTIMATE');

const promotedUp = { ...modelled, working_capacity_je: 1.6 };
eq('it learns upward too', capacityOf(promotedUp), 1.6);

const conflict = { ...modelled, observed_lower_je: 1.9, observed_upper_je: 1.6 };
eq('two real events that cannot both be true still fail closed', capacityDetail(conflict).basis, 'EVIDENCE_CONFLICT');

const today = { ...modelled, day_capacity_je: 1.052381 };
eq('today\u2019s own truth lowers today at once, exactly', capacityOf(today), 1.052381);

const onlyLower = { capacity_evidence: 'UNKNOWN', capacity_juniors: 0, observed_lower_je: 1.3 };
eq('a real load alone is enough to plan a truck that had no model', capacityOf(onlyLower), 1.3);

/* ======================================================================
   6. WHAT MAY NOT TEACH
   ====================================================================== */
console.log('\n== rehearsals and history do not train the model ==');
ok('practice never trains', !!ineligibleReason({ dataMode: 'PRACTICE' }));
ok('tests never train', !!ineligibleReason({ dataMode: 'TEST' }));
ok('pre-cutover work never trains', !!ineligibleReason({ dataMode: 'PRODUCTION', preCutover: true }));
ok('a cancelled day never trains',
   !!ineligibleReason({ dataMode: 'PRODUCTION', routeStatus: 'CANCELED' }));
ok('and neither does anything before the cutover',
   !!ineligibleReason({ dataMode: 'PRODUCTION', cutoverAt: '2026-08-31T00:00:00Z',
                        observedAt: '2026-08-01T00:00:00Z' }));
eq('a real production load after the cutover DOES train',
   ineligibleReason({ dataMode: 'PRODUCTION', preCutover: false, routeStatus: 'APPROVED',
                      cutoverAt: '2026-08-31T00:00:00Z', observedAt: '2026-09-05T10:00:00Z' }), null);
ok('every refusal says why in words a person can read',
   /rehearsal|fixture|did not measure|did not happen|outside/i.test(
     ineligibleReason({ dataMode: 'PRACTICE' })));

/* ======================================================================
   7. ONE AUTHORITY, AND THE PLANNER USES IT
   ====================================================================== */
console.log('\n== exactly one function answers "how much fits" ==');
const trucksSrc = readFileSync(new URL('../../functions/_lib/trucks.mjs', import.meta.url), 'utf8');
const exported = (trucksSrc.match(/export function (\w+)/g) || []).map((m) => m.split(' ')[2]);
ok('capacityOf is still exported', exported.includes('capacityOf'));
ok('capacityDetail explains it rather than competing with it',
   /export function capacityDetail/.test(trucksSrc) &&
   /return r\.planning_je/.test(trucksSrc));
ok('and capacityOf is defined in terms of it, so they cannot disagree',
   /function capacityOf\(truck\) \{\s*const r = capacityDetail\(truck\);/.test(trucksSrc));

/* Fractional capacity has to survive the actual solver, not just arithmetic. */
console.log('\n== fractional JE through a real plan ==');
const STANDARDS = { rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 } } };
const mk = (i, pkg) => ({
  id: 'o' + i, customer_name: 'C' + i, address: i + ' Way', service: 'STACKED',
  package: pkg, order_status: 'ASSIGNED', amount_due_cents: 29500,
  items: [{ package: pkg, quantity: 1 }] });
const day = {
  drivers: [{ id: 'd1', display_name: 'D', training_status: 'READY' }],
  trucks: [{ id: 't1', driver_id: 'd1', capacity_evidence: 'MODEL_ESTIMATE',
             capacity_juniors: 0, model_capacity_je: 1.483, model_planning_je: 1.45 }],
  availability: [{ driver_id: 'd1', response: 'YES' }],
  standards: STANDARDS, loadPoint: { id: 'barn', name: 'The barn' },
  assumptions: defaultAssumptions()
};
const plan = recommendPlan(buildOptInput({ ...day, orders: [mk(1, 'JUNIOR'), mk(2, 'JUNIOR')] }));
ok('a 1.45-Junior truck given two Juniors produces a plan', !!plan);
const loads = (plan.assignments || []).reduce((n, a) => n + (a.loads || 0), 0);
ok('and needs more than one barn load to carry them', loads >= 2, { loads });

const one = recommendPlan(buildOptInput({ ...day, orders: [mk(1, 'JUNIOR')] }));
const oneLoads = (one.assignments || []).reduce((n, a) => n + (a.loads || 0), 0);
eq('while a single Junior fits in one load', oneLoads, 1);

/* ======================================================================
   8. THE EXPLANATION IS IN ENGLISH
   ====================================================================== */
console.log('\n== a person can be told why ==');
const words = provenanceWords({ model_planning_je: 1.45, observed_lower_je: 1.6 });
ok('the explanation mentions the calculation', /published bed size|worked out/i.test(words));
ok('and the real load', /real load/i.test(words));
ok('and uses no jargon', !/JE\b|MODEL_ESTIMATE|cu ft\b/i.test(words), words);
eq('an unknown truck says nobody has said yet',
   /nobody has said/i.test(provenanceWords({})), true);

/* THE REVISION MOVES WHEN THE MODEL DOES. Pinning it to a number meant this
   assertion had to be edited every time the model was corrected, which is the
   opposite of a guard — what matters is that a version exists and advances. */
ok('the model has a version, so a number can always be traced',
   Number.isInteger(CAPACITY_MODEL_REV) && CAPACITY_MODEL_REV >= 3, CAPACITY_MODEL_REV);

/* ======================================================================
   9. REVISION 2 — WHAT HSF FILLS, NOT WHAT THE BROCHURE MEASURES
   ====================================================================== */
console.log('\n== rail-level and operational are different questions ==');
const tacoma = hsfOperationalCapacity({ boxCuft: 30.998, boxDepthIn: 19.1 });
const f150 = hsfOperationalCapacity({ boxCuft: 52.8, boxDepthIn: 21.4 });

ok('a truck keeps the maker\u2019s own rail-level volume', tacoma.rail_level_box_cuft === 30.998);
ok('and the rail-level Juniors it implies', tacoma.rail_level_je > 0);
ok('the operational envelope is a DIFFERENT and larger number',
   tacoma.hsf_envelope_cuft > tacoma.rail_level_box_cuft, tacoma);
ok('so stacking to cab height beats stacking to the rails',
   tacoma.hsf_raw_je > tacoma.rail_level_je, tacoma);

/* The trap revision 1 walked into, stated as a test. */
ok('a Tacoma can now carry a whole Junior, so it can ever prove it carries more',
   tacoma.hsf_planning_je >= 1, tacoma);
ok('which the rail-level model could not say', tacoma.rail_level_je < 1, tacoma);

eq('stack height is box depth plus the cab standing above the rails',
   stackHeightIn(19.1), 19.1 + CAB_RISE_ABOVE_RAILS_IN);
/* Rev 3 retired the cab-height assumption; the constant is now the EFFECTIVE
   AVERAGE rise over the bed, and it is still one documented number rather than
   something each truck invents for itself. */
ok('and the rise above the rails is one documented number, not a per-truck invention',
   Number.isFinite(CAB_RISE_ABOVE_RAILS_IN) && CAB_RISE_ABOVE_RAILS_IN > 0 &&
   CAB_RISE_ABOVE_RAILS_IN < 16, CAB_RISE_ABOVE_RAILS_IN);

/* The crown must not become a multiplier on the whole box. */
ok('the slight centre crown is NOT folded into the height',
   tacoma.stack_height_in === 19.1 + CAB_RISE_ABOVE_RAILS_IN, tacoma.stack_height_in);
ok('and the method says so out loud', /crown/i.test(tacoma.method));
ok('and still refuses to talk about weight', /weight|safe to drive/i.test(tacoma.method));

console.log('\n== effective area keeps the maker\u2019s own losses ==');
near('area is the published volume over its own depth',
     effectiveBedAreaSqft(52.8, 21.4), 52.8 / (21.4 / 12), 0.01);
ok('a bigger box gives a bigger envelope',
   f150.hsf_envelope_cuft > tacoma.hsf_envelope_cuft, { f150: f150.hsf_envelope_cuft });
eq('a bed with no depth produces nothing rather than a guess',
   effectiveBedAreaSqft(52.8, 0), null);
eq('and neither does a missing volume', hsfOperationalCapacity({ boxCuft: null, boxDepthIn: 21.4 }), null);

console.log('\n== a bed nobody published is modelled in two tiers ==');
const twoTier = railBoxCuftTwoTier({ floor_length_in: 60.5, between_wheelhouses_in: 41.5,
  full_width_in: 56.7, wheelhouse_height_in: 13, depth_in: 19.1 });
ok('the wheel housings cost volume low down, not all the way up',
   twoTier > boxCuftFromDims({ floor_length_in: 60.5, between_wheelhouses_in: 41.5, height_in: 19.1 }),
   { twoTier });
ok('but it is still smaller than a full-width box would be',
   twoTier < (60.5 * 56.7 * 19.1) / 1728, { twoTier });
eq('a missing dimension gives nothing', railBoxCuftTwoTier({ floor_length_in: 60.5 }), null);

/* ======================================================================
   10. PACKAGES: A VOLUME IS NOT A PIECE COUNT
   ====================================================================== */
console.log('\n== re-cutting a Junior must not resize a Sophomore ==');
const std = (jc) => ({ packages: { JUNIOR: { count: jc }, SOPHOMORE: { count: 70 },
                                   FRESHMAN: { count: 20 } } });
eq('a Junior is one Junior at 210 pieces', juniorEquivalent('JUNIOR', std(210)), 1);
eq('and still one Junior at 190', juniorEquivalent('JUNIOR', std(190)), 1);
eq('a Senior is a little more than three Juniors (3.1, senior-3-1)', juniorEquivalent('SENIOR', std(210)), 3.1);
eq('and still 3.1 at 190', juniorEquivalent('SENIOR', std(190)), 3.1);

near('a Sophomore is a third of a Junior', juniorEquivalent('SOPHOMORE', std(210)), 1 / 3, 0.0001);
eq('and does NOT change when the saw does — the SOP calls it a volume',
   juniorEquivalent('SOPHOMORE', std(190)), juniorEquivalent('SOPHOMORE', std(210)));
eq('which is the bug this fixes: it used to move', PHYSICAL_PACKAGE_JE.SOPHOMORE, 1 / 3);

/* A FRESHMAN IS A PHOTOGRAPHED PILE TOO (5.0H.55, Part 22).
   It was piece-derived because the code predated the owner stating the rule:
   the package is the amount in the website photograph, and the piece TARGET
   moves so that stays true when the wood is split smaller. A Freshman whose
   volume fell every time the Junior target rose was the same defect this file
   already fixed for the Sophomore. */
eq('a Freshman does NOT change when the saw does',
   juniorEquivalent('FRESHMAN', std(190)), juniorEquivalent('FRESHMAN', std(210)));
near('and is the share it was pinned at', juniorEquivalent('FRESHMAN', std(210)), 20 / 210, 0.0001);

ok('a custom order is piece-derived too',
   juniorEquivalent('CUSTOM', std(210), 105) !== juniorEquivalent('CUSTOM', std(210), 210));
near('105 pieces is half a Junior', juniorEquivalent('CUSTOM', std(210), 105), 0.5, 0.0001);

console.log('\n== mixed orders still add up ==');
const mixed = juniorEquivalent('JUNIOR', std(210)) + juniorEquivalent('SOPHOMORE', std(210));
near('one Junior plus one Sophomore is 1.333 JE', mixed, 1 + 1 / 3, 0.0001);
ok('and a 1.55-Junior Tacoma cannot take two of those in one load',
   mixed * 2 > 1.55, { mixed });

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
