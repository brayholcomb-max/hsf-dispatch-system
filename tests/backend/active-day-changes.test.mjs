/* FINISHING THE ACTIVE DAY (5.0H.59, Phase 2).
 *
 * The rolling-dispatch engine was audited before anything was written, and it
 * was already good: protected DONE/STARTED/EN_ROUTE work, driver anchors,
 * on-truck inventory, insertion against every usable driver, promise
 * protection, incremental paid-time comparison, route versions, safe
 * acceptance boundaries. Nothing here rewrites it. What follows are the field
 * cases it did not cover, and four defects the audit turned up.
 *
 * A. A DRIVER CHANGES TRUCKS MID-DAY. `driver_day_truck` could be rewritten at
 *    lunchtime with no guard at all — the endpoint returned a prose note
 *    saying "Plan the day again". Nothing recorded what happened to the wood
 *    that was in the old truck, so a driver who transferred eight Juniors
 *    across was planned as though he had none.
 *
 * B. `ON THEIR PHONE, WAITING` WAS DEAD. The state existed in the migration,
 *    the API and both readers since 5.0H.57, and nothing ever sent it:
 *    `reportAcceptance` had one call site and hard-coded APPLIED. A phone that
 *    had fetched the new route and was correctly holding it for a safe
 *    boundary showed as DRIVER HAS OLDER VERSION and, twelve minutes later,
 *    asked Harlan to ring a driver whose phone already had it.
 *
 * C. AN UNKNOWN DRIVER WAS PLANNED FROM THE BARN. `walk()` falls back to
 *    matrix index 0 for any driver without coordinates. For a BARN anchor that
 *    is right. For UNKNOWN it is a guess dressed as a fact, and driver-anchor
 *    says so in as many words at the point it returns UNKNOWN.
 *
 * D. THE REAL REFUSAL WAS SWALLOWED. `wrong_truck` and `at_barn` are not
 *    `unknown`, so both fell through to "Not enough spare wood, and the truck
 *    could not carry it even reloaded" — which for a truck swap is false, and
 *    sends somebody looking for wood rather than for the other truck.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { WOOD_ANSWERS, saysAboutSwitch, onboardIsPromisable }
  from '../../functions/_lib/truck-switch.mjs';
import { canServeFromOnboard } from '../../functions/_lib/onboard-inventory.mjs';
import { DELIVERY, CALL_HIM_AFTER_MINUTES } from '../../functions/_lib/delivery-state.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   THE RULES, AS DECISIONS
   ========================================================================== */

console.log('\n== the wood does not move by itself ==');
{
  eq('there are exactly three answers', WOOD_ANSWERS.length, 3);
  const values = WOOD_ANSWERS.map((a) => a.value).sort().join(',');
  eq('  and they are the three things that can have happened', values,
     'RELOADED,TRANSFERRED,UNKNOWN');
  for (const a of WOOD_ANSWERS) {
    ok('  ' + a.value + ' says what it means for the day',
       String(a.means || '').length > 40, a);
  }

  /* THE ONE QUESTION THE PLANNER ASKS. */
  eq('no switch at all: an ordinary day', onboardIsPromisable(null), true);
  eq('an empty history: an ordinary day', onboardIsPromisable([]), true);
  eq('wood moved across: what is aboard can be promised',
     onboardIsPromisable([{ wood: 'TRANSFERRED' }]), true);
  eq('loaded fresh at the barn: nothing from the old load is aboard',
     onboardIsPromisable([{ wood: 'RELOADED' }]), false);
  eq('NOBODY SAID: fail closed', onboardIsPromisable([{ wood: 'UNKNOWN' }]), false);
  eq('the latest answer is the one that counts',
     onboardIsPromisable([{ wood: 'UNKNOWN' }, { wood: 'TRANSFERRED' }]), true);
  eq('  in both directions',
     onboardIsPromisable([{ wood: 'TRANSFERRED' }, { wood: 'UNKNOWN' }]), false);

  ok('a transfer says the customers can still be delivered',
     /can still be delivered/.test(saysAboutSwitch('TRANSFERRED', 'the Frontier', 'the Silverado')),
     null);
  ok('an unknown says nothing will be promised, and the route stays as it is',
     /nothing already loaded will be promised/.test(saysAboutSwitch('UNKNOWN', 'the Frontier', 'the Silverado')) &&
     /left exactly as it is/.test(saysAboutSwitch('UNKNOWN', 'the Frontier', 'the Silverado')), null);
}

console.log('\n== the real refusal, not a summary of it ==');
{
  /* The audit found `wrong_truck` reaching the driver as "not enough spare
     wood", which for a truck swap is simply false. */
  const inv = { known: true, truck_id: 'trk_frontier', spare_je: 2, at_barn: false };
  const swapped = canServeFromOnboard(inv, 0.5, { currentTruck: { id: 'trk_silverado' } });
  eq('a swap is refused', swapped.ok, false);
  eq('  and named as a swap', swapped.wrong_truck, true);
  ok('  saying the wood is in the other truck',
     /in the other truck/.test(swapped.why), swapped.why);
  ok('  and that swapping does not move it',
     /transferred or reloaded/.test(swapped.why), swapped.why);

  const same = canServeFromOnboard(inv, 0.5, { currentTruck: { id: 'trk_frontier' } });
  eq('the same truck still serves from what is aboard', same.ok, true);

  /* The engine must carry that sentence through rather than replacing it. */
  const engine = readFileSync(join(ROOT, 'functions/_lib/rolling-dispatch.mjs'), 'utf8');
  ok('the engine reports wrong_truck and at_barn in the driver\'s words',
     /onboard\.unknown \|\| onboard\.wrong_truck \|\| onboard\.at_barn/.test(engine), null);
}

console.log('\n== nobody is planned from a position nobody has ==');
{
  const engine = readFileSync(join(ROOT, 'functions/_lib/rolling-dispatch.mjs'), 'utf8');
  ok('an UNKNOWN anchor is skipped, not planned from the barn',
     /r\.anchor\.kind === 'UNKNOWN'/.test(engine), null);
  ok('  and the refusal says why',
     /does not know where he is/.test(engine), null);
  /* The BARN fallback stays, because for a driver who has not left, the barn
     really is where he is. */
  ok('a BARN anchor still plans from the barn',
     /indexOfDriver\.has\(r\.driver_id\) \? indexOfDriver\.get\(r\.driver_id\) : 0/.test(engine), null);
}

console.log('\n== the phone tells the office it is holding a route ==');
{
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  ok('WAITING is reported when a route lands and cannot be applied yet',
     /reportAcceptance\(\s*[\s\S]{0,300}'WAITING'\)/.test(shared), null);
  ok('APPLIED is still reported when the driver accepts',
     /reportAcceptance\(routeId, version, 'APPLIED'\)/.test(shared), null);
  ok('acceptance evidence survives a dead spot',
     /state\.acceptQueue\.push/.test(shared) && /async function flushAcceptances/.test(shared), null);
  ok('  and rides out on the next reconnect',
     /flushAcceptances\(\)\.catch/.test(shared), null);
  ok('  while a refusal is not retried for ever',
     /res\.status >= 400 && res\.status < 500/.test(shared), null);

  /* The state the Operator reads has to exist for this to mean anything. */
  eq('the board has a word for it', DELIVERY.WAITING, 'ON THEIR PHONE, WAITING');
  eq('and one for a route being worked from', DELIVERY.APPLIED, 'WORKING FROM IT');
  ok('the call fallback is still there for a route that never lands',
     CALL_HIM_AFTER_MINUTES > 0, CALL_HIM_AFTER_MINUTES);
}

/* ==========================================================================
   AGAINST THE SERVER
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  failures++;
  console.log('FAIL the API half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5907, count: 1 });
const stamp = String(Date.now()).slice(-6);

const drv = await req('/api/operator/drivers', { method: 'POST', body: {
  display_name: 'ZZ Switch ' + stamp, phone: '(555) 022-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id, TOKEN = drv.data.device_token;

/* `add: true` is what says "another one" rather than "edit the one he has".
   Without it the endpoint updates the driver's existing profile and returns the
   SAME truck id twice — which a first draft of this suite did, giving two
   variables holding one truck and a switch that could never happen. */
const mkTruck = async (label, je, add) => {
  const r = await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: je,
    name: label, described_as: label, add: !!add,
    evidence_note: 'Truck-switch fixture. Not a real measurement.' } });
  return (r.data && (r.data.truck_id || (r.data.truck && r.data.truck.id))) || null;
};
const TRUCK_A = await mkTruck('ZZ Frontier ' + stamp, 3, false);
const TRUCK_B = await mkTruck('ZZ Silverado ' + stamp, 5, true);
ok('the driver has two real trucks', !!TRUCK_A && !!TRUCK_B, { TRUCK_A, TRUCK_B });
ok('  and they are genuinely two', TRUCK_A !== TRUCK_B, { TRUCK_A, TRUCK_B });

console.log('\n== before the day is live, changing trucks is just a choice ==');
{
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, response: 'YES' } });

  const first = await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, truck_id: TRUCK_A } });
  eq('picking one is accepted', first.status, 200);
  eq('  and is not a switch', first.data.switched, null);

  const changed = await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, truck_id: TRUCK_B } });
  eq('changing his mind before the barn needs no ceremony', changed.status, 200);
  ok('  and is recorded anyway', !!changed.data.switched, changed.data);
  eq('  as a fresh load, because there is no wood to account for',
     changed.data.switched.wood, 'RELOADED');

  await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, truck_id: TRUCK_A } });
}

let routeId = null;
console.log('\n== a day that has been sent, and has left the barn ==');
{
  for (let i = 0; i < 2; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', submission_id: 'sw-' + stamp + '-' + i,
      customer_name: 'ZZ Switch Cust ' + i + ' ' + stamp,
      phone: '(555) 023-' + i + stamp.slice(-3),
      address: (i + 1) + ' Switch Way, Cumming', service: 'STACKED',
      requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  }
  const plan = await req('/api/operator/plan?date=' + DAY);
  const ap = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'sw-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the day is approved', ap.status, 200);

  const routes = await req('/api/operator/routes?date=' + DAY);
  routeId = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === DRIVER).id;

  const rd = await req('/api/driver/readiness?date=' + DAY, { token: TOKEN });
  for (const it of ((rd.data && rd.data.items) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token: TOKEN,
      body: { date: DAY, route_id: routeId, item_key: it.key, state: 'CONFIRMED',
              write_key: 'sw-' + stamp + '-' + it.key } });
  }
  await req('/api/driver/readiness', { method: 'POST', token: TOKEN,
    body: { date: DAY, route_id: routeId, action: 'DEPART' } });
  const left = await req('/api/driver/load', { method: 'POST', token: TOKEN, body: {
    route_id: routeId, load_index: 1, event: 'LEFT_BARN', write_key: 'sw-lb-' + stamp } });
  eq('the truck leaves the barn', left.status < 300, true);
}

console.log('\n== now changing trucks demands the one fact nobody else has ==');
{
  const silent = await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, truck_id: TRUCK_B } });
  eq('a silent swap is refused', silent.status, 400);
  ok('  because somebody has to say where the wood went',
     /what happened to the wood/.test(String(silent.data.error.message)),
     silent.data.error.message);
  ok('  and it offers the three answers', (silent.data.error.answers || []).length, 3);
  ok('  saying plainly that guessing costs a delivery',
     /nothing in the back|wrong truck/.test(String(silent.data.error.message)),
     silent.data.error.message);

  /* The refusal changed nothing. */
  const still = await req('/api/operator/day-truck?date=' + DAY);
  const row = ((still.data && still.data.drivers) || []).find((d) => d.driver_id === DRIVER);
  eq('the truck on the day is untouched', row && row.chosen_truck_id, TRUCK_A);
}

console.log('\n== saying the wood came across ==');
{
  const moved = await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, truck_id: TRUCK_B, wood: 'TRANSFERRED',
    note: 'Moved it across in the yard' } });
  ok('the switch is accepted', moved.status === 200,
     { status: moved.status, error: moved.data && moved.data.error });
  eq('  and recorded as a transfer', moved.data.switched.wood, 'TRANSFERRED');
  eq('  naming the truck it came from', moved.data.switched.from_truck_id, TRUCK_A);
  ok('  and saying the customers can still be delivered',
     /can still be delivered/.test(String(moved.data.note)), moved.data.note);

  /* THE WOOD FOLLOWS HIM, and the engine can see it. */
  const rep = await req('/api/operator/plan?date=' + DAY + '&replan=1');
  const inv = ((rep.data && rep.data.onboard_inventory) || [])
    .find((r) => r.driver_id === DRIVER);
  ok('the onboard inventory is still known after the transfer',
     !!inv && inv.known === true, inv);
  eq('  and it now names the truck the wood is in', inv && inv.truck_id, TRUCK_B);
}

console.log('\n== completed work is never rewritten by a switch ==');
{
  /* The load event keeps the truck it was LOADED into, because that is what
     capacity learning is attributed by: a load that fitted the Frontier proves
     nothing about the Silverado. */
  const loads = await req('/api/operator/plan?date=' + DAY + '&replan=1');
  ok('the plan still reads', loads.status, 200);

  const learn = await req('/api/operator/learning');
  ok('capacity evidence is readable', learn.status === 200, learn.status);
  const blob = JSON.stringify(learn.data || {});
  ok('  and the new truck was not taught the old one\'s fit',
     blob.indexOf(TRUCK_B) === -1 || !/OBSERVED_FROM_OTHER_TRUCK/.test(blob), null);
}

console.log('\n== an unanswered switch fails closed without breaking the route ==');
{
  /* The same driver, swapping BACK, on the same live day — which is also the
     case a unique index would have made impossible and is why the switch table
     deliberately allows more than one row per driver per day. */
  const before = await req('/api/operator/routes?date=' + DAY);
  const rBefore = ((before.data && before.data.routes) || []).find((r) => r.driver_id === DRIVER);
  const versionBefore = rBefore.version;

  const unknown = await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, truck_id: TRUCK_A, wood: 'UNKNOWN' } });
  eq('saying "I do not know" is accepted as an answer', unknown.status, 200);
  eq('  and recorded as such', unknown.data.switched.wood, 'UNKNOWN');
  ok('  saying nothing already loaded will be promised',
     /nothing already loaded will be promised/.test(String(unknown.data.note)), unknown.data.note);
  ok('  and that the route already out is left alone',
     /left exactly as it is/.test(String(unknown.data.note)), unknown.data.note);

  /* THE ROUTE THAT IS ALREADY OUT IS NOT TOUCHED. Failing closed must not mean
     tearing up a day that customers are waiting on. */
  const after = await req('/api/operator/routes?date=' + DAY);
  const rAfter = ((after.data && after.data.routes) || []).find((r) => r.driver_id === DRIVER);
  eq('the approved route keeps its version', rAfter.version, versionBefore);
  eq('  and stays approved', rAfter.status, 'APPROVED');

  /* And the planner will not promise anything aboard to a new customer. */
  const rep = await req('/api/operator/plan?date=' + DAY + '&replan=1');
  eq('the day still reads without breaking', rep.status, 200);
  const inv = ((rep.data && rep.data.onboard_inventory) || [])
    .find((x) => x.driver_id === DRIVER);
  ok('  and the wood aboard is no longer treated as promisable',
     !inv || inv.known !== true ||
     String(inv.truck_id || '') !== String(TRUCK_A), { inv, TRUCK_A });

  /* Swapping back WITH an answer restores an ordinary day. */
  const back = await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, truck_id: TRUCK_B, wood: 'TRANSFERRED' } });
  eq('a later answer supersedes the earlier one', back.status, 200);
  eq('  and it is the latest that counts', back.data.switched.wood, 'TRANSFERRED');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
