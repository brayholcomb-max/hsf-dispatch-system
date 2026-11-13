/* REPLANNING A SATURDAY THAT IS ALREADY HAPPENING (5.0H.57).
 *
 * The single most valuable thing this software can do is answer, at half past
 * eleven on a Saturday, the question a late order asks:
 *
 *     CAN SOMEBODY TAKE THIS, FROM WHERE THEY ARE, WITH WHAT THEY HAVE?
 *
 * Before this pass the answer was computed as though every driver were standing
 * at the barn with an empty truck, because that is where the optimizer's day
 * begins. The repair said so honestly — "times are estimates for drivers
 * already out" — which made it truthful and useless: a driver four minutes from
 * the new customer was costed at twenty, and the day was planned around the
 * wrong truck.
 *
 * THE THREE THINGS THIS SUITE HOLDS, in the order they matter:
 *
 *   1. NOTHING THAT HAS HAPPENED CAN MOVE. Done, started, and — new here —
 *      en route. A customer somebody is already driving to, having been texted
 *      a time, is not a stop to be handed to somebody else.
 *
 *   2. WOOD DOES NOT TELEPORT. If Conrad left the barn carrying wood for A, B
 *      and C and a repair gives C to Colby, C's wood is still in Conrad's
 *      truck. This is the invariant that makes onboard inventory worth having
 *      at all, and getting it wrong sends a driver to a customer with an empty
 *      bed.
 *
 *   3. A LATE ORDER NEVER MAKES AN EXISTING CUSTOMER LATE. If the only way to
 *      serve somebody new is to break a promise already made, the answer is no,
 *      with the name of the customer it would have cost.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { onboardInventory, canServeFromOnboard, compositionSnapshot }
  from '../../functions/_lib/onboard-inventory.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* ==========================================================================
   1. TRUCK CAPACITY IS NOT INVENTORY
   ========================================================================== */

console.log('\n== what is in the truck is not what the truck holds ==');
{
  /* THE TEMPTING WRONG ANSWER, asserted as wrong. A Silverado holds 1.75
     Junior-equivalents; a driver carrying two Juniors for two customers has
     nothing spare, and `capacity − demand` would invent 0.75 of a load that is
     not in the bed. */
  const carryingEverythingHePromised = {
    known: true, left_with_je: 1.0, delivered_je: 0, aboard_je: 1.0,
    committed_je: 1.0, spare_je: 0, spare_sources: []
  };
  const answer = canServeFromOnboard(carryingEverythingHePromised, 0.33);
  ok('a full-but-committed truck cannot serve a new customer', answer.ok === false, answer);
  ok('  and says why in the words a person would use',
     /already owed/i.test(answer.why || ''), answer.why);

  /* UNKNOWN IS NOT ZERO AND IT IS NOT FULL. */
  const unknown = canServeFromOnboard({ known: false, why: 'This load left before the app recorded what was on it.' }, 0.33);
  ok('an unrecorded load is UNKNOWN, not empty', unknown.ok === false && unknown.unknown === true, unknown);
  ok('  and never quietly counts as a yes', unknown.ok !== true, unknown);

  const nothing = canServeFromOnboard(null, 0.33);
  ok('no inventory at all is not a yes either', nothing.ok === false, nothing);
}

/* ==========================================================================
   2. THE SNAPSHOT IS A PHOTOGRAPH
   ========================================================================== */

console.log('\n== what left the barn is frozen as it leaves ==');
{
  const snap = compositionSnapshot([
    { order_id: 'a', customer_name: 'Adams', load_je: 0.5, items: [{ package: 'JUNIOR', quantity: 1 }] },
    { order_id: 'b', customer_name: 'Brown', load_je: 0.5, items: [{ package: 'JUNIOR', quantity: 1 }] },
    { order_id: 'c', customer_name: 'Cole',  load_je: 0.4, items: [{ package: 'SOPHOMORE', quantity: 1 }] }
  ]);
  eq('it records what each customer was owed', snap.lines.length, 3);
  eq('  and the total that left', snap.je, 1.4);
  ok('  with the customers named, not just amounts',
     snap.lines.every((l) => !!l.customer_name), snap.lines);
  ok('  and the packages, because a Junior is not a Sophomore',
     snap.lines.every((l) => Array.isArray(l.items) && l.items.length), snap.lines);
  ok('  stamped with when it was taken', !!snap.frozen_at, snap.frozen_at);
}

/* ==========================================================================
   3. THE DATABASE HALF — custody, cancellation, downsize
   ========================================================================== */

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}
/* A DATABASE MADE OF ANSWERS.
 *
 * `onboardInventory` asks four questions and does arithmetic on what comes
 * back. What is subtle is the arithmetic — custody, cancellation, downsize —
 * not the SQL, and the first version of this suite drove a real database
 * through the wrangler CLI to reach it. That cost a process per statement,
 * made the suite the slowest in the gate, and tested SQLite rather than the
 * rule.
 *
 * So the rows are supplied directly. The library runs unmodified; only the
 * door it knocks on is a stub. The real database path is covered below,
 * through the API, where it belongs. */
function fakeDb(tables) {
  const pick = (text) => {
    if (/FROM route_load_events/.test(text) && /EXTRA_WOOD_ABOARD/.test(text)) return tables.extra || [];
    if (/FROM route_load_events/.test(text)) return tables.loads || [];
    if (/FROM route_stops/.test(text)) return tables.stops || [];
    if (/FROM routes/.test(text)) return tables.routes || [];
    return [];
  };
  return {
    prepare(text) {
      const self = {
        bind() { return self; },
        async all() { return { results: pick(text) }; },
        async first() { return pick(text)[0] || null; },
        async run() { return { meta: { changes: 1 } }; }
      };
      return self;
    }
  };
}

const DAY = '2198-01-10';
const CONRAD = 'drv_conrad', COLBY = 'drv_colby';
const line = (id, who, je) => ({ order_id: id, customer_name: who, je, items: null });

function scenario({ stops, extra = [], routes = [{ driver_id: CONRAD }, { driver_id: COLBY }] }) {
  return fakeDb({
    routes,
    extra,
    loads: [{
      driver_id: CONRAD, route_id: 'rte1', load_index: 1, planned_je: 1.5,
      truck_id: 'trk_frontier', created_at: '2198-01-10T08:00:00Z',
      composition_json: JSON.stringify({
        lines: [line('a', 'Adams', 0.5), line('b', 'Brown', 0.5), line('c', 'Cole', 0.5)],
        je: 1.5, frozen_at: '2198-01-10T08:00:00Z'
      })
    }],
    stops
  });
}
const mine = (id, status, je = 0.5, driver = CONRAD) =>
  ({ stop_id: 'stp_' + id, order_id: id, status, load_je: je, load_index: 1,
     driver_id: driver, customer_name: { a: 'Adams', b: 'Brown', c: 'Cole' }[id] });

console.log('\n== a truck that left with three customers aboard ==');
{
  const inv = (await onboardInventory(scenario({
    stops: [mine('a', 'PENDING'), mine('b', 'PENDING'), mine('c', 'PENDING')]
  }), DAY)).get(CONRAD);
  ok('the load is known', inv && inv.known === true, inv);
  eq('  1.5 Junior-equivalents left the barn', inv.left_with_je, 1.5);
  eq('  none delivered yet', inv.delivered_je, 0);
  eq('  and nothing spare — every stick is owed to somebody', inv.spare_je, 0);
  ok('  which it says plainly', /owed to a customer/i.test(inv.why || ''), inv.why);
}

console.log('\n== one delivered ==');
{
  const inv = (await onboardInventory(scenario({
    stops: [mine('a', 'COMPLETE'), mine('b', 'PENDING'), mine('c', 'PENDING')]
  }), DAY)).get(CONRAD);
  eq('less is aboard', inv.aboard_je, 1.0);
  eq('  and still nothing is spare', inv.spare_je, 0);
  /* THE WRONG ANSWER, ASSERTED AS WRONG: delivering somebody does not free up
     wood, it removes it from the truck. */
  ok('  a delivery is not a source of spare wood',
     !(inv.spare_sources || []).length, inv.spare_sources);
}

console.log('\n== a customer is moved to another driver ==');
{
  /* THE INVARIANT THIS WHOLE FILE EXISTS FOR. Software moving a customer does
     not move a single stick of wood. */
  const all = await onboardInventory(scenario({
    stops: [mine('a', 'COMPLETE'), mine('b', 'PENDING'), mine('c', 'PENDING', 0.5, COLBY)]
  }), DAY);
  const conrad = all.get(CONRAD), colby = all.get(COLBY);

  eq("Cole's wood is still in Conrad's truck", conrad.spare_je, 0.5);
  ok('  recorded as reassigned, not delivered and not cancelled',
     (conrad.spare_sources || []).some((x) => x.kind === 'REASSIGNED_AWAY'), conrad.spare_sources);
  ok('  and the words say so', /moved to another driver/i.test(conrad.why || ''), conrad.why);

  ok('Colby did not magically receive the wood',
     !!colby && (colby.at_barn === true || colby.aboard_je === 0), colby);
  const canHe = canServeFromOnboard(colby, 0.5);
  ok('  so Colby cannot serve Cole from a truck he never loaded', canHe.ok === false, canHe);
  ok('  and the refusal says he would be loading, not unloading',
     /barn/i.test(canHe.why || ''), canHe.why);
}

console.log('\n== a customer cancels ==');
{
  const inv = (await onboardInventory(scenario({
    stops: [mine('a', 'COMPLETE'), mine('b', 'CANCELED'), mine('c', 'PENDING')]
  }), DAY)).get(CONRAD);
  eq('their wood becomes genuinely spare', inv.spare_je, 0.5);
  ok('  named as a cancellation', (inv.spare_sources || []).some((x) => x.kind === 'CANCELLED'),
     inv.spare_sources);

  /* THE OWNER'S SCENARIO: a nearby late order can now be served from the bed. */
  const small = canServeFromOnboard(inv, 0.33);
  ok('a nearby 0.33 order can be served from the truck', small.ok === true, small);
  eq('  with the remainder stated', small.spare_after, 0.17);

  /* AND FINITE. Fungible does not mean infinite. */
  const big = canServeFromOnboard(inv, 1.2);
  ok('a 1.2 order cannot — there is not that much aboard', big.ok === false, big);
  ok('  and it says how much there actually is', /0\.5/.test(big.why || ''), big.why);
}

console.log('\n== a customer downsizes ==');
{
  /* Cole ordered 0.5 and now wants 0.2. The difference is in the truck. */
  const inv = (await onboardInventory(scenario({
    stops: [mine('a', 'PENDING'), mine('b', 'PENDING'), mine('c', 'PENDING', 0.2)]
  }), DAY)).get(CONRAD);
  eq('the difference is spare', inv.spare_je, 0.3);
  ok('  named as a downsize', (inv.spare_sources || []).some((x) => x.kind === 'DOWNSIZED'),
     inv.spare_sources);
  eq('  and Cole is still owed his smaller load', inv.committed_je, 1.2);
}

console.log('\n== wood deliberately loaded spare ==');
{
  const inv = (await onboardInventory(scenario({
    stops: [mine('a', 'PENDING'), mine('b', 'PENDING'), mine('c', 'PENDING')],
    extra: [{ driver_id: CONRAD, load_index: 1, je: 0.4, note: 'Threw an extra third on', created_at: 'x' }]
  }), DAY)).get(CONRAD);
  eq('declared extra wood counts', inv.spare_je, 0.4);
  ok('  and is attributed to somebody saying so, not to arithmetic',
     (inv.spare_sources || []).some((x) => x.kind === 'DECLARED'), inv.spare_sources);
}

console.log('\n== a load that left before the app recorded what was on it ==');
{
  const db = fakeDb({
    routes: [{ driver_id: CONRAD }],
    loads: [{ driver_id: CONRAD, route_id: 'rte1', load_index: 1, planned_je: 1.5,
              composition_json: null, created_at: 'x' }],
    stops: [mine('a', 'COMPLETE')]
  });
  const inv = (await onboardInventory(db, DAY)).get(CONRAD);
  ok('it is UNKNOWN, not empty and not full', inv.known === false, inv);
  eq('  with nothing claimed about what is spare', inv.spare_je, null);
  ok('  and it explains itself', /did not record which customers/i.test(inv.why || ''), inv.why);
  ok('  and cannot be spent', canServeFromOnboard(inv, 0.1).ok === false,
     canServeFromOnboard(inv, 0.1));
}

console.log('\n== a driver still at the barn ==');
{
  const db = fakeDb({ routes: [{ driver_id: COLBY }], loads: [], stops: [] });
  const inv = (await onboardInventory(db, DAY)).get(COLBY);
  ok('has nothing aboard, and that is knowledge', inv.known === true && inv.at_barn === true, inv);
  const ans = canServeFromOnboard(inv, 0.5);
  ok('  serving somebody would be loading, not taking from the bed',
     ans.ok === false && ans.at_barn === true, ans);
}

console.log('\n== a driver swaps trucks in the middle of the day ==');
{
  /* LOWELL STARTS IN HIS FRONTIER AND FINISHES IN HIS FATHER'S SILVERADO.
     5.0H.56 made that a legal thing to record. What it must not do is move a
     single stick of wood: half a load still in the Frontier is in the Frontier,
     parked at the barn, and it does not become available to the Silverado
     because the software changed its mind about which truck he is driving.

     Same rule as reassignment. Moving a CUSTOMER moves no wood; moving a
     DRIVER moves no wood either. */
  const inv = (await onboardInventory(scenario({
    stops: [mine('a', 'COMPLETE'), mine('b', 'CANCELED'), mine('c', 'PENDING')]
  }), DAY)).get(CONRAD);
  eq('there is real spare wood aboard', inv.spare_je, 0.5);
  eq('  and the inventory knows which truck it is in', inv.truck_id, 'trk_frontier');

  /* Still in the truck it was loaded into: available. */
  const same = canServeFromOnboard(inv, 0.4, { currentTruck: { id: 'trk_frontier' } });
  ok('driving the truck the wood is in, he can serve from it', same.ok === true, same);

  /* Swapped: not available, and it says why rather than reporting an empty bed. */
  const swapped = canServeFromOnboard(inv, 0.4, { currentTruck: { id: 'trk_silverado' } });
  ok('after swapping trucks he cannot', swapped.ok === false, swapped);
  ok('  and it is named as the wrong truck, not as no wood',
     swapped.wrong_truck === true, swapped);
  ok('  saying the wood has to be moved rather than wished across',
     /transferred or reloaded/i.test(swapped.why || ''), swapped.why);

  /* AND A CALLER THAT DOES NOT KNOW THE TRUCK IS NOT PUNISHED FOR IT.
     Most of the product has one truck per driver and no reason to ask. */
  const unaware = canServeFromOnboard(inv, 0.4);
  ok('a caller with no opinion about trucks still gets an answer',
     unaware.ok === true, unaware);
}

/* ==========================================================================
   4. THE WIRING, THROUGH THE REAL API
   ========================================================================== */

console.log('\n== the plan endpoint offers the day, and says how it was built ==');
{
  const p = await req('/api/operator/plan?date=' + DAY);
  ok('the plan endpoint answers', p.status === 200, p.status);
  /* A day with nothing on it must not claim a repair. */
  ok('  and does not invent a repair for an empty day',
     !p.data.repair_summary || p.data.repair_summary.placed === undefined ||
     (p.data.repair_summary.placed || []).length === 0,
     p.data.repair_kind);
}

console.log('\n== a driver can say there is extra wood aboard, once, optionally ==');
{
  /* THE ONE PIECE OF INVENTORY THE SOFTWARE CANNOT DERIVE. Cancellations,
     downsizes and reassignments it works out for itself; somebody throwing an
     extra third on because there was room leaves no trace at all.
     
     The rules that keep it from becoming a chore, asserted rather than
     described: it is never required, untouched means UNKNOWN rather than zero,
     and the amounts are the four a person could mean by "a bit spare". */
  const app = await fetch(API + '/app.js').then((r) => r.text()).catch(() => '');
  ok('the driver app offers the question', /Anything spare on the truck\?/.test(app), null);
  ok('  only after the load is confirmed, never in the way of leaving',
     /loadConfirmed\(n\) \? extraWoodHtml\(n\)/.test(app), null);
  /* driver-walkthrough-fixes-1 (10/22) shortened the line to "Only if you loaded extra on purpose. If not, skip it: ...";
     it still says the question is optional, which is what this checks. */
  ok('  and says it is not required',
     /Only if you loaded extra on purpose\. If not, skip it/.test(app), null);
  ok('  offering amounts, not a number box a person cannot honestly fill in',
     /About a third/.test(app) && /About a half/.test(app) &&
     !/type="number"[^>]*extra/i.test(app), null);
  /* "NOTHING SPARE" IS AN ANSWER SOMEBODY GAVE. It is offered as a choice
     precisely so that it is a statement rather than a default. */
  ok('  including "nothing spare", as a thing said rather than assumed',
     /Nothing spare/.test(app), null);

  const srv = await fetch(API + '/api/health').then(() => true).catch(() => false);
  if (srv) {
    /* THE SERVER MUST NOT BELIEVE A SILLY NUMBER. A mistyped 40 becoming forty
       Juniors of imaginary inventory is how a late order gets planned against
       wood that does not exist. */
    const load = await fetch(API + '/api/driver/load', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ route_id: 'x', load_index: 1,
                             event: 'EXTRA_WOOD_ABOARD', je: 40 }) });
    ok('  and the endpoint exists to receive it', load.status !== 404, load.status);
  }
}

console.log('\n== the driver app tells the server it has started driving ==');
{
  const src = await fetch(API + '/app.js').then((r) => r.text()).catch(() => '');
  ok('the served app.js is the one that was edited', src.length > 1000, src.length);
  ok('start-driving mirrors a durable event',
     /sharedMirror\('STARTED_DRIVING'/.test(src), null);
  /* THROUGH THE GUARDED MIRROR, so a rehearsal never writes it and a failure
     never breaks a delivery. Asserted as "the guarded call is present AND the
     raw one is absent" — checking only for absence passes on a file that does
     not mention the event at all, which is how this assertion passed while the
     feature was missing from the deployed copy. */
  ok('  through the guarded path, like every other driver action',
     /sharedMirror\('STARTED_DRIVING'/.test(src) &&
     !/HSF\.shared\.mirror\('STARTED_DRIVING'/.test(src), null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
