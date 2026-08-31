/* PASS 5.0H.38 — the fleet as it actually is, and the mistakes it must not make.
 *
 * Nine trucks now carry a number nobody typed in. That is the point and it is
 * also the risk, so this suite pins the facts that a future edit could quietly
 * get wrong: that Alton Spalding and Alton Spurlock are one person, that a
 * ZR2 is a crew cab with a 5'10" bed and not a 5'8" one, that Lowell's truck is
 * UNKNOWN rather than zero, and that an approved route keeps the capacity it
 * was approved under even after the truck learns better.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/fleet-truth.test.mjs
 */

import { readFileSync } from 'node:fs';
import { capacityOf, capacityDetail } from '../../functions/_lib/trucks.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const fleetSrc = readFileSync(new URL('../../scripts/fleet-v2.mjs', import.meta.url), 'utf8');

/* ---------------------------------------------------- identity, not spelling */
console.log('\n== one Alton, not two ==');
ok('the fleet matches the roster spelling that already exists',
   /match: 'Alton Spurlock'/.test(fleetSrc));
ok('and records the owner’s spelling as the same person',
   /alsoKnownAs: 'Alton Spalding'/.test(fleetSrc));
ok('it never creates a driver named Spalding',
   !/display_name.*Spalding/i.test(fleetSrc));
ok('the script only ever looks drivers up, never inserts one',
   !/INSERT INTO drivers/i.test(fleetSrc));
ok('and says so when a name does not match, rather than inventing somebody',
   /nobody invented/.test(fleetSrc));

/* Alton Hixon and Alton Spurlock are genuinely different people. */
ok('Alton Hixon is a separate entry from Alton Spurlock',
   /match: 'Alton Hixon'/.test(fleetSrc) && /match: 'Alton Spurlock'/.test(fleetSrc));

/* ------------------------------------------------------ the ZR2 correction */
console.log('\n== the Silverado is a crew cab short bed, and the bed is 5’10” ==');
ok('ZR2 is stored as a Crew Cab', /trim: 'ZR2'[\s\S]{0,200}cab: 'Crew Cab'/.test(fleetSrc));
ok('with the published 62.9 cu ft short box', /box: 62\.9/.test(fleetSrc));
ok('described as 5’10”', /5’10”|69\.9/.test(fleetSrc));
ok('and explicitly NOT 5’8”, which is the error being corrected',
   /NOT 5’8”/.test(fleetSrc));
ok('the ZR2 source names Chevrolet', /Chevrolet 2022 Silverado 1500 ZR2/.test(fleetSrc));

/* ------------------------------------------------------------ Milo's Tacoma */
console.log('\n== Milo’s 2023 Tacoma ==');
ok('Milo has a 2023 Tacoma', /match: 'Milo McBurney'[\s\S]{0,140}model: 'Tacoma'/.test(fleetSrc));
ok('recorded as a Double Cab, which is what a 5-ft 2023 Tacoma is',
   /match: 'Milo McBurney'[\s\S]{0,260}cab: 'Double Cab'/.test(fleetSrc));
ok('with the 60.5-inch short bed', /match: 'Milo McBurney'[\s\S]{0,300}60\.5/.test(fleetSrc));

/* -------------------------------------------------------- Lowell stays UNKNOWN */
console.log('\n== Lowell is unknown, which is a true answer ==');
ok('Lowell’s truck identity is recorded', /match: 'Lowell Hargrove'[\s\S]{0,140}model: 'Frontier'/.test(fleetSrc));
ok('but his bed is null, not guessed', /match: 'Lowell Hargrove'[\s\S]{0,220}bed: null/.test(fleetSrc));
ok('and his box volume is null', /match: 'Lowell Hargrove'[\s\S]{0,240}box: null/.test(fleetSrc));
ok('the reason says a Frontier SV comes with more than one bed',
   /more than one bed/i.test(fleetSrc));

/* A truck with no bed must be UNPLANNABLE, never a zero-capacity truck. */
const lowell = { capacity_evidence: 'UNKNOWN', capacity_juniors: 0,
                model_capacity_je: null, model_planning_je: null };
eq('an unknown truck cannot be planned', capacityOf(lowell), null);
ok('and is never treated as a truck that holds nothing', capacityOf(lowell) !== 0);
eq('its basis reads UNKNOWN', capacityDetail(lowell).basis, 'UNKNOWN');

/* ------------------------------------------------- the model is not observed */
console.log('\n== a computed fleet is still a modelled fleet ==');
ok('every computed truck is written as MODEL_ESTIMATE', /'MODEL_ESTIMATE'/.test(fleetSrc));
ok('and never as OBSERVED', !/capacity_evidence[^\n]*'OBSERVED'/.test(fleetSrc));
ok('an existing human judgement is never overwritten by arithmetic',
   /ELSE capacity_evidence END/.test(fleetSrc));

/* ------------------------------------ provenance survives route approval */
console.log('\n== an approved day keeps what it believed ==');
const commitSrc = readFileSync(new URL('../../functions/_lib/day-commit.mjs', import.meta.url), 'utf8');
ok('approval freezes the capacity it used', /approved_capacity_je\s*=\s*\?/.test(commitSrc));
ok('and which kind of evidence that was', /approved_capacity_basis\s*=\s*\?/.test(commitSrc));
ok('and which model revision produced it', /approved_capacity_model_rev\s*=\s*\?/.test(commitSrc));
ok('and which truck it was', /approved_truck_id\s*=\s*\?/.test(commitSrc));
ok('the reason is written down beside it', /may not rewrite what an approved day/i.test(commitSrc));

/* ------------------------------------------- the money model is untouched */
console.log('\n== this pass is about trucks only ==');
ok('the fleet script never touches orders', !/UPDATE orders|INSERT INTO orders/i.test(fleetSrc));
ok('never touches revenue', !/revenue_entries/i.test(fleetSrc));
ok('never touches obligations', !/operator_obligations/i.test(fleetSrc));
ok('and never touches the cutover record', !/go_live_cutover/i.test(fleetSrc));

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
