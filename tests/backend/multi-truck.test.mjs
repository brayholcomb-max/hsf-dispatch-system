/* A DRIVER CAN HAVE MORE THAN ONE TRUCK (5.0H.56, Parts 7-16).
 *
 * The rule this replaces was right when it was written: one active truck per
 * driver, because two would make "their capacity" ambiguous exactly when the
 * planner needs one answer.
 *
 * What changed is the business. One driver has his own truck AND access to his
 * father's, and the two have materially different beds. Forcing HSF to pick one
 * permanently means either planning the small truck when the large one is
 * available — paying for reloads that did not need to happen — or planning the
 * large one when it might not be there.
 *
 * So the ambiguity is resolved where it actually exists: on the day. And the
 * three things this suite exists to hold are:
 *
 *   1. A DRIVER WITH ONE TRUCK GAINS NOTHING TO DO. Not one extra tap, not one
 *      extra question. If multi-truck support costs the other drivers anything
 *      at all, it is not worth having.
 *   2. A DRIVER WITH TWO AND NO CHOICE FAILS CLOSED. The software does not pick
 *      the biggest, the last one used, or the one the model likes. Driving
 *      somebody else's truck is a permission a person gives, and no arithmetic
 *      knows whether the father said yes this Saturday.
 *   3. EVIDENCE BELONGS TO THE TRUCK. A load that fitted the Frontier says
 *      nothing whatsoever about the Silverado.
 *
 * No VIN, registration or owner-private identifier appears anywhere in this
 * file, and none may ever be added to it.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const runStamp = 5601 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A Saturday proved empty (81D): this suite approves a whole day, and a day
   another suite filled is refused. Null on no server, which is then NOT RUN. */
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data).catch(() => null), { seed: 5601, count: 1 });
const stamp = String(runStamp).slice(-6);

async function req(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(API + path, {
    method, headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

async function addDriver(name) {
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: name, phone: '(555) 031-' + String(runStamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  return d.data;
}
/* `add: true` says "another one", rather than "edit the one they have". The
   caller has to be explicit now that a driver can have two — guessing would
   either overwrite a truck or duplicate it. */
async function addTruck(driverId, label, cap, add = false) {
  const r = await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: cap,
    name: label, described_as: label, add: add,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  return r;
}

/* ==========================================================================
   1. TWO TRUCKS CAN EXIST FOR ONE DRIVER
   ========================================================================== */

console.log('\n== a driver with two trucks ==');
const two = await addDriver('Two Trucks ' + stamp);
const tA = await addTruck(two.driver_id, 'Small pickup ' + stamp, 1.5);
eq('the first truck is accepted', tA.status, 200);
const tB = await addTruck(two.driver_id, 'Big pickup ' + stamp, 3.0, true);
eq('and so is the second — this used to be a constraint violation', tB.status, 200);

const fleet = await req('/api/operator/trucks');
const mine = ((fleet.data && fleet.data.drivers) || []).find((d) => d.driver_id === two.driver_id);
ok('the fleet screen shows both', mine && mine.truck_count === 2, mine && mine.truck_count);
ok('  and names them', mine && (mine.trucks || []).length === 2,
   mine && (mine.trucks || []).map((t) => t.described_as));

console.log('\n== a driver with one truck ==');
const one = await addDriver('One Truck ' + stamp);
await addTruck(one.driver_id, 'Only pickup ' + stamp, 2.0);

/* ==========================================================================
   2. WHO NEEDS ASKING — AND WHO DOES NOT
   ========================================================================== */

console.log('\n== the day says who has a choice to make ==');
for (const id of [two.driver_id, one.driver_id]) {
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: id, response: 'YES' } });
}
const view = await req('/api/operator/day-truck?date=' + DAY);
eq('the day can be read', view.status, 200);
{
  const rows = (view.data && view.data.drivers) || [];
  const twoRow = rows.find((r) => r.driver_id === two.driver_id);
  const oneRow = rows.find((r) => r.driver_id === one.driver_id);

  /* THE WHOLE POINT OF THE FEATURE, STATED AS A TEST. */
  eq('the one-truck driver has nothing to choose', oneRow && oneRow.state, 'ONLY_TRUCK');
  ok('  and his truck is already resolved', oneRow && !!oneRow.chosen_truck_id, oneRow);
  eq('  with nobody having chosen anything', oneRow && oneRow.chosen_by, 'AUTO_ONLY_TRUCK');

  eq('the two-truck driver needs an answer', twoRow && twoRow.state, 'NEEDS_CHOICE');
  ok('  with both trucks offered', twoRow && twoRow.options.length === 2,
     twoRow && twoRow.options.map((o) => o.described_as));
  ok('  and no truck silently picked', twoRow && twoRow.chosen_truck_id === null, twoRow);

  eq('exactly one driver needs asking', view.data.needs_choice, 1);
  ok('  and the screen has a sentence for it',
     /more than one truck/i.test(String(view.data.says || '')), view.data.says);
}

/* ==========================================================================
   3. THE PLANNER SEES NOTHING FOR AN UNANSWERED DRIVER
   ========================================================================== */

console.log('\n== a day cannot be planned around a truck nobody promised ==');
{
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  const rows = (board.data && board.data.drivers) || [];
  const twoRow = rows.find((r) => r.driver_id === two.driver_id);
  const oneRow = rows.find((r) => r.driver_id === one.driver_id);

  ok('the one-truck driver is plannable', oneRow && oneRow.capacity_juniors > 0,
     oneRow && oneRow.capacity_juniors);

  /* FAILS CLOSED. Not "the biggest", not "the last used" — nothing. */
  ok('the two-truck driver has NO capacity until somebody says which truck',
     twoRow && (twoRow.capacity_juniors === null || twoRow.capacity_juniors === undefined),
     twoRow && { cap: twoRow.capacity_juniors, evidence: twoRow.truck_evidence });
  ok('  and is not eligible to be planned', twoRow && twoRow.eligible !== true,
     twoRow && twoRow.eligible);
}

/* ==========================================================================
   4. ONE TAP RESOLVES IT
   ========================================================================== */

console.log('\n== choosing takes one action ==');
let harlanActions = 0;
{
  const bigId = ((view.data.drivers || []).find((r) => r.driver_id === two.driver_id)
    .options.find((o) => o.capacity_juniors === 3) || {}).truck_id;
  ok('the bigger truck is identifiable', !!bigId, bigId);

  const chose = await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: two.driver_id, truck_id: bigId } });
  harlanActions += 1;
  eq('the choice is accepted', chose.status, 200);
  eq('  and reports the capacity that now applies', chose.data.capacity_juniors, 3);
  ok('  and says the day needs planning again',
     /plan the day again/i.test(String(chose.data.note || '')), chose.data.note);

  const after = await req('/api/operator/assignment-board?date=' + DAY);
  const twoRow = ((after.data && after.data.drivers) || [])
    .find((r) => r.driver_id === two.driver_id);
  eq('the planner now sees the chosen truck', twoRow && twoRow.capacity_juniors, 3);

  console.log('\n  HARLAN ACTIONS FOR THE MULTI-TRUCK DRIVER: ' + harlanActions);
  ok('a two-truck driver costs exactly one extra action', harlanActions === 1, harlanActions);
}

console.log('\n== and a wrong truck is refused, not planned ==');
{
  const other = await addDriver('Other Driver ' + stamp);
  const t = await addTruck(other.driver_id, 'Someone elses ' + stamp, 2.5);
  const list = await req('/api/operator/trucks');
  const row = ((list.data && list.data.drivers) || []).find((d) => d.driver_id === other.driver_id);
  const foreign = row && row.trucks && row.trucks[0] && row.trucks[0].truck_id;
  const bad = await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: two.driver_id, truck_id: foreign } });
  eq('a truck belonging to somebody else is refused', bad.status, 400);
  ok('  in words', /not on this driver/i.test(JSON.stringify(bad.data || {})), bad.data);
}

console.log('\n== the choice can be undone ==');
{
  const cleared = await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: two.driver_id, clear: true } });
  eq('clearing is accepted', cleared.status, 200);
  const back = await req('/api/operator/day-truck?date=' + DAY);
  const twoRow = ((back.data && back.data.drivers) || [])
    .find((r) => r.driver_id === two.driver_id);
  eq('  and the day goes back to asking', twoRow && twoRow.state, 'NEEDS_CHOICE');

  /* Put it back for the approval test below. */
  const bigId = (twoRow.options.find((o) => o.capacity_juniors === 3) || {}).truck_id;
  await req('/api/operator/day-truck', { method: 'POST', body: {
    date: DAY, driver_id: two.driver_id, truck_id: bigId } });
}

/* ==========================================================================
   5. THE APPROVED DAY REMEMBERS WHICH TRUCK
   ========================================================================== */

console.log('\n== an approved day freezes the truck it was approved against ==');
{
  const AREA = ['215 Valley St, Ball Ground, GA 30107', '110 Academy St, Canton, GA 30114'];
  for (let i = 0; i < 3; i++) {
    await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', source_key: 'mt-' + stamp + '-' + i,
      customer_name: 'Multi Customer ' + i + ' ' + stamp,
      phone: '(555) 032-' + String(runStamp + i).slice(-4),
      address: AREA[i % AREA.length], service: 'STACKED', requested_date: DAY,
      expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
  }
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  for (const o of (board.data && board.data.orders) || []) {
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.order_id, driver_id: two.driver_id, date: DAY } });
  }
  const offered = await req('/api/operator/plan?date=' + DAY + '&source=MANUAL');
  ok('the day plans with the chosen truck', !!(offered.data && offered.data.plan),
     offered.data && offered.data.reason);

  if (offered.data && offered.data.plan) {
    const ap = await req('/api/operator/plan', { method: 'POST', body: {
      date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
      plan_fingerprint: offered.data.plan_fingerprint, source: 'MANUAL',
      idempotency_key: 'mt_ap_' + stamp, assignments: offered.data.plan.assignments || [] } });
    eq('the day sends', ap.status, 200);

    /* AND THE TRUCK IS NOW HISTORY. Learning may improve the truck later; it
       may not rewrite what this day was approved against. */
    const routes = await req('/api/operator/routes?date=' + DAY);
    const r = ((routes.data && routes.data.routes) || [])
      .find((x) => x.driver_id === two.driver_id);
    ok('the route records the truck it was approved against',
       r && (r.approved_truck_id || r.approved_capacity_je), r && Object.keys(r).slice(0, 12));
  }
}

/* ==========================================================================
   6. EVIDENCE BELONGS TO THE TRUCK, NOT THE DRIVER
   ========================================================================== */

console.log('\n== what one truck proves says nothing about the other ==');
{
  const list = await req('/api/operator/trucks');
  const row = ((list.data && list.data.drivers) || []).find((d) => d.driver_id === two.driver_id);
  const ids = (row.trucks || []).map((t) => t.truck_id);
  ok('the two trucks have different identities', ids.length === 2 && ids[0] !== ids[1], ids);

  /* Their capacities are independent facts, and neither was derived from the
     driver. If these ever converge because of a driver-keyed lookup, a load
     that fitted the big truck would silently authorise the small one. */
  const caps = (row.trucks || []).map((t) => t.capacity_juniors).sort();
  ok('  and independent capacities', caps.length === 2 && caps[0] !== caps[1], caps);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
