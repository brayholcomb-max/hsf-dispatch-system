/* THE CHOSEN TRUCK REACHES EVERYTHING, OR THE DAY STOPS
 * (5.0H.56 continuation, Item 2).
 *
 * `multi-truck.test.mjs` proves the resolution rules: a driver with one truck
 * resolves to it, a driver with two and no choice resolves to NOTHING. This
 * suite asks the question that actually decides Saturday — does that answer
 * travel all the way through the product, or does something downstream quietly
 * fill the gap?
 *
 * It was a real risk and not a hypothetical one. Two places were filling it:
 *
 *   `loadInputs` read EVERY active truck and handed the list to the optimizer,
 *   which kept the first row per driver. So the planner picked one of Lowell's
 *   two trucks by whatever order SQLite returned them in.
 *
 *   The approval preflight resolved trucks per-day correctly, and then did
 *   nothing when the answer was nothing: `capacityOf(null)` is null and
 *   `packLoads` with a null capacity does not refuse. The last gate before
 *   drivers are dispatched let a route through that had been planned against
 *   no truck at all.
 *
 * THE FRONTIER AND THE SILVERADO ARE NOT INTERCHANGEABLE. Their beds differ by
 * about a quarter of a load. Guessing wrong is a real overload or a real wasted
 * trip to the barn, so every step below asserts the number MOVED when the
 * choice moved — a chain that merely doesn't crash proves nothing.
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

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

/* A SATURDAY PROVED EMPTY, not one assumed empty. Two suites computing a far
   future date from the same clock can land on the same day; when that happened
   in the release gate, a correct suite failed because another suite's customers
   were already on its Saturday. `emptyDays` asks the server instead of
   reasoning about anybody else's date scheme. */
const runStamp = 5603 * 100000 + (Date.now() % 100000);
const stamp = String(runStamp).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5603, count: 1 });

/* ---- Lowell: his own Frontier, and his father's Silverado ---- */
console.log('\n== a driver with two real trucks ==');
const drv = await req('/api/operator/drivers', { body: {
  display_name: 'E2E Lowell ' + stamp, phone: '(555) 064-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1 } });
const DID = drv.data && drv.data.driver_id;
ok('the driver exists', !!DID, drv.status);

const mk = (extra) => req('/api/operator/trucks', { body: {
  driver_id: DID, truck_type: 'PICKUP', truck_size: 'HALF_TON',
  stacking_method: 'STACKED', cover_method: 'NONE', ...extra } });

const t1 = await mk({ name: 'Truck', year: '2018', make: 'Nissan', model: 'Frontier',
  bed_length_in: 73.3, bed_width_in: 61.4, side_height_in: 18.3 });
const t2 = await mk({ add: true, name: "Dad's Silverado", year: '2015',
  make: 'Chevrolet', model: 'Silverado 1500',
  bed_length_in: 78.9, bed_width_in: 62.5, side_height_in: 20.8 });
const FRONTIER = t1.data && t1.data.truck_id;
const SILVERADO = t2.data && t2.data.truck_id;
ok('his own truck is on file', !!FRONTIER, t1.status);
ok("and his father's, without replacing the first", !!SILVERADO && SILVERADO !== FRONTIER,
   { FRONTIER, SILVERADO });

/* THE TWO TRUCKS MUST ACTUALLY DIFFER, or nothing below is a test. */
const capOf = async (truckId) => {
  await req('/api/operator/day-truck', { body: { date: DAY, driver_id: DID, truck_id: truckId } });
  const b = await req('/api/operator/assignment-board?date=' + DAY);
  const row = (b.data.drivers || []).find((r) => r.driver_id === DID) || {};
  return row.capacity_juniors;
};

await req('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });
for (let i = 0; i < 3; i++) {
  await req('/api/operator/orders', { body: {
    customer_name: 'E2E Cust ' + i + ' ' + stamp,
    phone: '(555) 065-' + String(runStamp + i * 7).slice(-4),
    address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
}

/* ==========================================================================
   1. NO CHOICE MEANS NO CAPACITY — everywhere, not just in the library
   ========================================================================== */

console.log('\n== before anybody says which truck ==');
await req('/api/operator/day-truck', { body: { date: DAY, driver_id: DID, clear: true } });
{
  const b = await req('/api/operator/assignment-board?date=' + DAY);
  const row = (b.data.drivers || []).find((r) => r.driver_id === DID) || {};
  ok('the board says a choice is needed', row.needs_truck_choice === true, row.needs_truck_choice);
  eq('  and no truck is resolved', row.truck_id, null);
  eq('  so there is no capacity at all', row.capacity_juniors, null);
  ok('  the driver cannot be planned', row.eligible === false, row.eligible);
  ok('  and the blocker names the choice, not a missing record',
     (row.blockers || []).some((x) => x.kind === 'TRUCK_CHOICE'),
     (row.blockers || []).map((x) => x.kind));

  /* THE OPTIONS TRAVEL WITH THE QUESTION. A question a screen cannot render
     both answers to is not askable. */
  const words = (row.truck_choices || []).map((c) => c.described_as);
  ok('  both trucks are offered by name', words.length === 2, words);
  ok('    and the placeholder name lost to the make and model',
     words.some((w) => /Frontier/.test(w)) && words.some((w) => /Silverado/i.test(w)), words);
  ok('    with nothing pre-selected',
     (row.truck_choices || []).every((c) => c.chosen === false), row.truck_choices);

  const p = await req('/api/operator/plan?date=' + DAY);
  const mi = (p.data && p.data.missing_inputs) || [];
  const blocker = mi.find((m) => m.kind === 'TRUCK_NOT_CHOSEN');
  ok('the plan names the missing answer', !!blocker, mi.map((m) => m.kind));
  ok('  as a HIGH blocker, because it removes a whole driver',
     blocker && blocker.severity === 'HIGH', blocker && blocker.severity);
  ok('  naming the driver', blocker && (blocker.who || []).some((w) => /E2E Lowell/.test(w)),
     blocker && blocker.who);
  ok('  and saying what one tap fixes it',
     blocker && /pick the truck/i.test(blocker.do_this || ''), blocker && blocker.do_this);

  /* THE DEFECT THIS REPLACED: the optimizer picking whichever row came first.
     A driver with no resolved truck must get no customers — not a guess. */
  const assigned = ((p.data && p.data.plan && p.data.plan.assignments) || [])
    .filter((a) => a.driver_id === DID);
  ok('nothing was assigned to him on a guess',
     assigned.length === 0 || assigned.every((a) => !(a.stops || []).length),
     assigned.map((a) => (a.stops || []).length));
}

/* ==========================================================================
   2. THE CHOICE CHANGES THE NUMBER, AND THE NUMBER IS THE TRUCK'S
   ========================================================================== */

console.log('\n== choosing changes what fits ==');
const capFrontier = await capOf(FRONTIER);
const capSilverado = await capOf(SILVERADO);
{
  ok('the Frontier has a capacity', typeof capFrontier === 'number' && capFrontier > 0, capFrontier);
  ok('the Silverado has a capacity', typeof capSilverado === 'number' && capSilverado > 0, capSilverado);

  /* THE WHOLE REASON THE CHOICE EXISTS. If these were equal, "which truck"
     would be a question with no consequence and this feature would be
     ceremony. */
  ok('and they are genuinely different trucks',
     Math.abs(capSilverado - capFrontier) > 0.1, { capFrontier, capSilverado });
  ok('  the longer, taller bed is the bigger one', capSilverado > capFrontier,
     { capFrontier, capSilverado });
  console.log('   Frontier ' + capFrontier + ' JE  ·  Silverado ' + capSilverado +
              ' JE  ·  ' + Math.round((capSilverado / capFrontier - 1) * 100) + '% more');
}

console.log('\n== the plan lets the day through once the answer exists ==');
{
  const p = await req('/api/operator/plan?date=' + DAY);
  const mi = (p.data && p.data.missing_inputs) || [];
  ok('the truck blocker is gone', !mi.some((m) => m.kind === 'TRUCK_NOT_CHOSEN'),
     mi.map((m) => m.kind));
}

/* ==========================================================================
   3. CHANGING THE ANSWER CHANGES THE DAY BACK
   ========================================================================== */

console.log('\n== the answer is a fact about the day, and can be corrected ==');
{
  const back = await capOf(FRONTIER);
  eq('picking the Frontier again gives the Frontier capacity', back, capFrontier);

  const cleared = await req('/api/operator/day-truck', {
    body: { date: DAY, driver_id: DID, clear: true } });
  ok('the choice can be cleared', cleared.status < 300, cleared.status);
  const b = await req('/api/operator/assignment-board?date=' + DAY);
  const row = (b.data.drivers || []).find((r) => r.driver_id === DID) || {};
  eq('  and the day fails closed again', row.capacity_juniors, null);
  ok('  asking once more', row.needs_truck_choice === true, row.needs_truck_choice);
}

console.log('\n== the choice belongs to ONE day, not to the driver ==');
{
  const OTHER = new Date(new Date(DAY + 'T12:00:00').getTime() + 7 * 86400000)
    .toISOString().slice(0, 10);
  await req('/api/operator/day-truck', { body: { date: DAY, driver_id: DID, truck_id: SILVERADO } });
  await req('/api/operator/availability', { body: { date: OTHER, driver_id: DID, response: 'YES' } });
  const b = await req('/api/operator/assignment-board?date=' + OTHER);
  const row = (b.data.drivers || []).find((r) => r.driver_id === DID) || {};
  /* NEXT SATURDAY IS A DIFFERENT QUESTION. Borrowing his father's truck once
     is not a standing arrangement, and assuming it would be the software
     granting a permission only a person can give. */
  eq('next Saturday has no truck yet', row.truck_id, null);
  ok('  and asks again', row.needs_truck_choice === true, row.needs_truck_choice);
}

console.log('\n== a truck belonging to somebody else is refused ==');
{
  const other = await req('/api/operator/drivers', { body: {
    display_name: 'E2E Other ' + stamp, phone: '(555) 066-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const otherId = other.data && other.data.driver_id;
  const bad = await req('/api/operator/day-truck', {
    body: { date: DAY, driver_id: otherId, truck_id: SILVERADO } });
  ok('you cannot put a driver in a truck that is not theirs', bad.status >= 400, bad.status);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
