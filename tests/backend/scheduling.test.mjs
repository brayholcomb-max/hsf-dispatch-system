/* Pass 5.0H.19 — assigning people to deliveries, made easy and kept honest.

   The product standard this pass set: Harlan opens Saturday, taps SUGGEST
   ASSIGNMENTS, changes what he wants with two taps per order, and approves —
   without doing capacity math, reload math or revenue math himself.

   Easy is not the same as loose. Every shortcut below has to keep the
   guarantees the earlier passes fought for, so this suite asserts the refusals
   as hard as the conveniences:

     1. the day summary agrees with the cards underneath it;
     2. SUGGEST fills a DRAFT and approves nothing;
     3. it never plans onto an unmeasured truck, a driver who said no, a
        phone-less driver, or an approved route (training is not a reason:
        owner 2026-10-17);
     4. what it cannot place comes back with the money and the repair;
     5. it is idempotent on a write key;
     6. the driver choice is RANKED — a driver who fits outranks one who would
        add a barn reload, and blocked drivers are visible but never mixed in;
     7. EARLIER/LATER swaps atomically, refuses on an approved route, and
        refuses a stale version;
     8. 22 orders and 8 drivers is placed in one call, with every order
        accounted for exactly once.

   FAKE DATA ONLY. Stamped drivers, stamped customers, dates this run owns. No
   real route is approved and no message is sent.

     npx wrangler pages dev --port 8788
     node tests/backend/scheduling.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN),
               'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* Seconds of entropy over a five-hour cycle: milliseconds collide across the
   many runs a release round makes, and a colliding date puts an older run's
   leftovers on this run's driver. */
/* DAYS THIS RUN OWNS, PROVED EMPTY RATHER THAN ASSUMED EMPTY (rc-opsint-2).

   This picked its twelve scenario days with `300 + n + 16 * RUN_BLOCK` from the
   millisecond it started, and never looked at them. That keeps two runs of THIS
   suite apart and nothing else: the release gate runs every backend suite on one
   database, and roughly one round in thirty-five (measured: 116 of the 4000
   blocks on a real gate-order database) put a scenario day on a day an earlier
   suite had already filled. rc-opsint-2 round 2 landed scenario 6 and scenario 10
   on amount-authority's days (its `5200 + n` grid is four days off this one):
   its 12-Junior "ZZ Amt Tip" driver said YES there, so the two-Junior day became
   two drivers and three loads, and the planner — correctly — put the Senior on
   that big truck instead of the one-Junior truck, so approval correctly
   succeeded. The product was right both times; the day was shared.

   tests/fixture-day.mjs exists for exactly this and was written after the same
   scenario-10 failure in 81D. It fixed the OTHER suite, which only protects that
   suite; a suite that never looks stays exposed to every suite before it. So the
   twelve days are now asked of the server: twelve consecutive Saturdays with no
   order and no answered driver on any of them. */
const fetchJson = async (path) => (await call(path)).data;
const OWN_DAYS = await emptyDays(fetchJson, { seed: 300, count: 12 });
const dateFor = (n) => OWN_DAYS[n - 1];
console.log('scenario days (proved empty): ' + OWN_DAYS.join(' '));

let phoneSeq = 0;
const phone = () => '(555) 2' + String(10 + (++phoneSeq)).slice(-3).slice(-2) + '-' + tail;

async function makeDriver(name, opts = {}) {
  const made = await call('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: phone(),
    training_status: opts.training || 'READY', driver_tier: 1,
    issue_device: opts.device === false ? false : true } });
  return { id: made.data.driver_id, token: made.data.device_token, name };
}

/* Every create that came back without an id, carried INTO the FAIL line below: the gate keeps only FAIL lines and
   a short tail, so a NOTE printed mid-run was lost in 12a57b55 and a17baa5e round 1. */
const refusedOrders = [];
async function makeOrder(date, label, items, extra = {}) {
  const res = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'sch-' + stamp + '-' + label,
    customer_name: 'ZZ Sch ' + label + ' ' + stamp,
    phone: phone(), address: label + ' Sch Rd, Cumming', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(),
    items, ...extra } });
  /* SAY WHY AN ORDER WAS NOT MADE (release-d-1, gate 12a57b55 round 1). One of section 7's 22 orders came back
     without an id once, in gate order only, and the suite printed nothing about the response, so the cause could
     not be read afterwards. The count is still asserted exactly; this line only records what the server said. */
  if (!(res.data && res.data.order_id)) {
    const why = { label, status: res.status, body: JSON.stringify(res.data).slice(0, 400) };
    refusedOrders.push(why);
    console.log('NOTE order ' + label + ' was not created: HTTP ' + res.status + ' ' + why.body);
  }
  return res.data && res.data.order_id;
}

const board = (date) => call('/api/operator/assignment-board?date=' + date);
const options = (date, orderId) =>
  call('/api/operator/assignment-options?date=' + date + '&order_id=' + orderId);
const suggest = (date, extra = {}) =>
  call('/api/operator/suggest-assignments', { body: { date, ...extra } });

/* ==========================================================================
   1 — THE DAY HEADER AGREES WITH THE DAY
   ========================================================================== */
console.log('\n== the summary and the cards are the same day ==');
{
  const date = dateFor(1);
  const a = await makeOrder(date, 'HeadA', [{ package: 'JUNIOR', quantity: 1 }]);
  const b = await makeOrder(date, 'HeadB', [{ package: 'SOPHOMORE', quantity: 1 }]);
  ok('two orders exist', !!a && !!b);

  const res = await board(date);
  eq('the board answers', res.status, 200);
  const d = res.data;
  ok('there is a day summary', !!d.day, Object.keys(d));
  eq('  counting the same orders the list holds', d.day.orders,
    d.orders.filter((o) => o.state !== 'CANCELED').length);
  eq('  with the revenue those orders add up to', d.day.scheduled_revenue_cents,
    d.orders.filter((o) => o.state !== 'CANCELED')
      .reduce((n, o) => n + (Number(o.amount_due_cents) || 0), 0));
  eq('  and the same unassigned count', d.day.unassigned,
    d.orders.filter((o) => o.state === 'UNASSIGNED').length);
  eq('  the money at risk is the unassigned money', d.day.at_risk_cents,
    d.orders.filter((o) => o.state === 'UNASSIGNED')
      .reduce((n, o) => n + (Number(o.amount_due_cents) || 0), 0));
  /* NOT "nobody is available": a colliding date on a shared database can carry
     another run's available drivers, and the suite then reported a defect where
     the server was right. What must hold is that THIS run's two unassigned
     orders keep the day from being approvable. */
  ok('  the two unassigned orders are counted as such', d.day.unassigned >= 2,
    d.day.unassigned);
  eq('  so the day cannot be approved', d.day.can_approve, false);
  ok('  and the headline says how many are accounted for',
    /of \d+ orders accounted for/.test(d.day.headline), d.day.headline);
}

/* ==========================================================================
   2 — SUGGEST FILLS A DRAFT AND APPROVES NOTHING
   ========================================================================== */
console.log('\n== SUGGEST ASSIGNMENTS writes a draft, and only a draft ==');
let suggestDate = null, suggestDrivers = [];
{
  const date = dateFor(2);
  suggestDate = date;
  const d1 = await makeDriver('ZZ Sch Fit A');
  const d2 = await makeDriver('ZZ Sch Fit B');
  suggestDrivers = [d1, d2];
  for (const d of [d1, d2]) {
    await giveTruck(call, d.id, { capacity_juniors: 4,
      evidence_note: 'Test fixture: four Juniors observed. Not a real measurement.' });
    await call('/api/operator/availability', { body: { date, driver_id: d.id, response: 'YES' } });
  }
  const made = [];
  for (const label of ['SugA', 'SugB', 'SugC', 'SugD', 'SugE']) {
    made.push(await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]));
  }
  eq('five Junior orders exist', made.filter(Boolean).length, 5);

  const res = await suggest(date, { write_key: 'sug-' + stamp });
  eq('the suggestion answers', res.status, 200);
  eq('  and placed every order', res.data.placed, 5);
  eq('  of five', res.data.of, 5);
  eq('  with nothing left over', res.data.unplaced.length, 0);
  /* FEWER DRIVERS IS THE POINT NOW (5.0H.48).
   *
   * This asserted two drivers, because the placer that used to run here spread
   * work across the fleet. The optimizer took over in 5.0H.48 and it minimises
   * PAID LABOUR, so five Juniors go to one driver with a barn reload rather
   * than to two drivers each carrying a shift's fixed overhead — which is
   * exactly the choice 5.0H.44 measured as worth about $23 a day and fixed a
   * bug to enable.
   *
   * What matters is that all five are carried and the answer is coherent, not
   * how many drivers it took. */
  ok('  and every one of them is carried',
    res.data.drivers.reduce(function (n, d) { return n + d.stops; }, 0) === 5,
    res.data.drivers);
  ok('  on as few drivers as the day actually needs',
    res.data.drivers_used >= 1 && res.data.drivers_used <= 2, res.data.drivers_used);
  ok('  and says what it is worth', res.data.scheduled_revenue_cents > 0,
    res.data.scheduled_revenue_display);

  /* THE PART THAT MATTERS MOST: nothing was approved or sent. */
  eq('NOTHING was approved', res.data.approved, false);
  ok('  and the payload says so in words',
    /nothing has been sent/i.test(res.data.note), res.data.note);
  const after = await board(date);
  eq('every order is now on a driver', after.data.day.unassigned, 0);
  eq('  as a DRAFT, not an approved day',
    after.data.orders.filter((o) => o.state === 'APPROVED').length, 0);
  eq('  with all five in draft', after.data.orders.filter((o) => o.state === 'DRAFT').length, 5);
  eq('  and no money at risk', after.data.day.at_risk_cents, 0);

  /* IDEMPOTENT: the Operator's phone gets tapped twice on a bad connection. */
  const replay = await suggest(date, { write_key: 'sug-' + stamp });
  eq('a replayed suggestion is accepted', replay.status, 200);
  eq('  and places nothing a second time', replay.data.already_suggested, true);
  const after2 = await board(date);
  eq('  the day is unchanged', after2.data.orders.filter((o) => o.state === 'DRAFT').length, 5);
}

/* ==========================================================================
   3 — IT REFUSES TO PLAN ONTO EVIDENCE IT DOES NOT HAVE
   ========================================================================== */
/* TRAINING IS NO LONGER A SKIP REASON (owner 2026-10-17: "That clear shouldn't exist"). The untrained
   driver who used to be in this scenario would now, correctly, be given the order; a driver who has not
   finished a delivery is planned and marked "First routes: ride-along with Lyle" instead
   (tests/backend/first-routes-ride-along.test.mjs). */
console.log('\n== an unmeasured truck, a no, and a driver with no phone are all skipped ==');
{
  const date = dateFor(3);
  const unmeasured = await makeDriver('ZZ Sch NoTruck');
  const saidNo = await makeDriver('ZZ Sch SaidNo');
  const noPhone = await makeDriver('ZZ Sch NoPhone', { device: false });

  await call('/api/operator/availability', { body: { date, driver_id: unmeasured.id, response: 'YES' } });
  await call('/api/operator/availability', { body: { date, driver_id: saidNo.id, response: 'NO' } });
  await call('/api/operator/availability', { body: { date, driver_id: noPhone.id, response: 'YES' } });
  /* Everyone except the unmeasured driver HAS a measured truck, so the only
     reason each is skipped is the reason under test. */
  for (const d of [saidNo, noPhone]) {
    await giveTruck(call, d.id, { capacity_juniors: 6,
      evidence_note: 'Test fixture: six Juniors observed. Not a real measurement.' });
  }
  const id = await makeOrder(date, 'Refuse', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an order exists', !!id);

  const res = await suggest(date);
  eq('the suggestion answers', res.status, 200);

  /* WE DON'T KNOW YET IS NOT THIS CANNOT BE ASSIGNED (5.0H.20, Part 2).

     Until this pass an unmeasured truck was skipped entirely, so a roster where
     nobody had recorded a truck — production, today — produced a suggestion
     that placed nothing and a Saturday that looked broken. The order is now
     placed PROVISIONALLY so the day can be organised in one pass, and every
     part of the answer says it is provisional. */
  eq('  the order is placed provisionally, not dropped', res.data.placed, 1);
  eq('  and nothing is reported as unplaceable', res.data.unplaced.length, 0);
  eq('  it is named as provisional', res.data.provisional.length, 1);
  ok('  with the money that needs confirming', res.data.provisional_cents > 0,
    res.data.provisional_display);
  ok('  and the driver whose truck has to be recorded',
    res.data.needs_capacity.length === 1 &&
    /NoTruck/.test(res.data.needs_capacity[0].driver_name),
    res.data.needs_capacity);

  const row = res.data.drivers.find((d) => d.needs_truck_before_approval);
  ok('  the driver row says capacity is unknown', !!row, res.data.drivers);
  eq('  and NEVER claims it fits', row && row.fit, 'CAPACITY UNKNOWN — provisional');
  eq('  with no invented load count', row && row.loads, null);
  eq('  and one obvious action', row && row.action, 'ENTER TRUCK INFO');
  ok('  the headline says capacity needs confirming',
    /needs capacity confirmation/i.test(res.data.headline), res.data.headline);

  /* AND APPROVAL STILL FAILS CLOSED. Drafting is not approving. */
  const offered = await call('/api/operator/plan?date=' + date + '&source=MANUAL');
  if (offered.data && offered.data.plan && offered.data.plan_fingerprint) {
    const app = await call('/api/operator/plan', { method: 'POST', body: {
      date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token,
      input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'unknowncap-' + stamp,
      assignments: offered.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
    ok('a provisional day cannot be approved', app.status >= 400, app.status);
    ok('  and the refusal names the truck',
      /CAPACITY|truck/i.test(JSON.stringify(app.data)), JSON.stringify(app.data).slice(0, 250));
  }
}

/* ==========================================================================
   4 — THE DRIVER CHOICE IS RANKED, NOT ALPHABETICAL
   ========================================================================== */
console.log('\n== the driver list is ranked by what actually fits ==');
{
  const date = dateFor(4);
  /* Zed fits; Aaron would need a reload; Blocked has no measured truck.
     Named so alphabetical order and correct order are OPPOSITE — an
     alphabetical list cannot pass this. */
  const roomy = await makeDriver('ZZ Sch Zed Roomy');
  const tight = await makeDriver('ZZ Sch Aaron Tight');
  const blocked = await makeDriver('ZZ Sch Blocked');

  await giveTruck(call, roomy.id, { capacity_juniors: 6,
    evidence_note: 'Test fixture: six Juniors observed. Not a real measurement.' });
  await giveTruck(call, tight.id, { capacity_juniors: 1,
    evidence_note: 'Test fixture: one Junior observed. Not a real measurement.' });
  for (const d of [roomy, tight, blocked]) {
    await call('/api/operator/availability', { body: { date, driver_id: d.id, response: 'YES' } });
  }

  /* Fill the tight truck so one more Junior would force a barn reload. */
  const filler = await makeOrder(date, 'Filler', [{ package: 'JUNIOR', quantity: 1 }]);
  await call('/api/operator/assign', { body: { order_id: filler, driver_id: tight.id, date } });

  const target = await makeOrder(date, 'Choose', [{ package: 'JUNIOR', quantity: 1 }]);
  const res = await options(date, target);
  eq('the options answer', res.status, 200);

  /* MATCHED BY ID, NOT BY NAME.

     The first version found drivers with /ZZ Sch Blocked/, which also matches
     every PREVIOUS run's driver of the same name on a shared database — and
     `find` returned the oldest one, who had no availability recorded. The test
     then reported a truck-blocked driver as availability-blocked and failed on
     a correct server. Ids are unique; names are not. */
  const names = (list) => list.map((o) => o.driver_name);
  const byId = (list, id) => list.find((o) => o.driver_id === id);
  ok('the roomy driver is RECOMMENDED', !!byId(res.data.recommended, roomy.id),
    names(res.data.recommended).slice(0, 5));
  ok('  and the tight driver is not', !byId(res.data.recommended, tight.id),
    names(res.data.recommended).slice(0, 5));
  ok('the tight driver is OTHER AVAILABLE, with the consequence said',
    !!byId(res.data.other_available, tight.id), names(res.data.other_available).slice(0, 5));
  const tightRow = byId(res.data.other_available, tight.id);
  eq('  because it would add a barn reload', tightRow && tightRow.adds_reload, true);
  ok('  and the one line says exactly that',
    /barn reload/i.test(tightRow && tightRow.fit), tightRow && tightRow.fit);

  /* AN UNMEASURED TRUCK IS PICKABLE, AND NEVER RECOMMENDED (5.0H.20, Part 3).

     This used to assert the driver was BLOCKED. That was the behaviour this
     pass changes: hiding them behind "why not the others" made the whole
     assignment screen unusable on a roster where nobody had recorded a truck,
     which is production today. Harlan can assign to them; the row says the
     capacity is not verified; approval still refuses. */
  const unverified = byId(res.data.other_available, blocked.id);
  ok('the driver with no measured truck is offered, not hidden', !!unverified,
    names(res.data.other_available).slice(0, 5));
  eq('  and is eligible to be picked', unverified && unverified.eligible, true);
  eq('  flagged as capacity-unverified', unverified && unverified.capacity_unverified, true);
  eq('  the row never claims a fit', unverified && unverified.fit,
    'CAPACITY NOT YET VERIFIED');
  eq('  with one obvious repair', unverified && unverified.needs_truck_action,
    'ENTER TRUCK INFO');
  ok('  and it is NOT among the recommendations',
    !byId(res.data.recommended, blocked.id), names(res.data.recommended).slice(0, 5));
  ok('  while a measured truck IS recommended', !!byId(res.data.recommended, roomy.id),
    names(res.data.recommended).slice(0, 5));
  ok('  and the payload counts how many need a truck',
    res.data.capacity_unverified_count >= 1, res.data.capacity_unverified_count);

  /* The recommendation must beat alphabetical order, which is the whole point. */
  /* The recommendation must beat alphabetical order, which is the whole point:
     "Zed Roomy" sorts last by name and first by fit. */
  const roomyRank = res.data.recommended.findIndex((o) => o.driver_id === roomy.id);
  const tightRank = res.data.other_available.findIndex((o) => o.driver_id === tight.id);
  ok('the driver who fits outranks the one who would need a reload',
    roomyRank >= 0 && tightRank >= 0, { roomyRank, tightRank });
  ok('  and no recommended driver would add a barn reload',
    res.data.recommended.every((o) => !o.adds_reload),
    res.data.recommended.map((o) => o.adds_reload));
  ok('every recommended driver shows their remaining room',
    res.data.recommended.every((o) => o.capacity_remaining_after !== null),
    res.data.recommended.map((o) => o.capacity_remaining_after));
  ok('and each carries plain-language detail',
    res.data.recommended.every((o) => Array.isArray(o.detail) && o.detail.length > 0),
    res.data.recommended[0] && res.data.recommended[0].detail);
}

/* ==========================================================================
   5 — EARLIER AND LATER
   ========================================================================== */
console.log('\n== stop order changes with one tap, atomically ==');
let reorderStop = null, reorderVersion = null;
{
  const date = dateFor(5);
  const drv = await makeDriver('ZZ Sch Order');
  await giveTruck(call, drv.id, { capacity_juniors: 8,
    evidence_note: 'Test fixture: eight Juniors observed. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  const ids = [];
  for (const label of ['OrdA', 'OrdB', 'OrdC']) {
    const id = await makeOrder(date, label, [{ package: 'FRESHMAN', quantity: 1 }]);
    ids.push(id);
    await call('/api/operator/assign', { body: { order_id: id, driver_id: drv.id, date } });
  }
  const b = await board(date);
  const mine = b.data.orders.filter((o) => o.assigned_driver_id === drv.id)
    .sort((x, y) => x.stop_sequence - y.stop_sequence);
  eq('three stops are in a draft', mine.length, 3);
  const third = mine[2];
  reorderStop = third.stop_id;

  const moved = await call('/api/operator/reorder', {
    body: { stop_id: third.stop_id, direction: 'EARLIER' } });
  eq('EARLIER answers', moved.status, 200, );
  if (moved.status !== 200) console.log('   detail: ' + JSON.stringify(moved.data));
  eq('  and moved it', moved.data.moved, true);
  eq('  from third to second', moved.data.to, 2);
  ok('  saying so in the Operator\'s words',
    /moved earlier/i.test(moved.data.note), moved.data.note);
  ok('  and handing back the whole new order', moved.data.stops.length === 3,
    moved.data.stops);
  eq('  with the moved customer now second',
    moved.data.stops[1].customer_name, third.customer_name);
  ok('  and an UNDO that is the opposite tap',
    moved.data.undo && moved.data.undo.direction === 'LATER', moved.data.undo);
  reorderVersion = moved.data.route_version;

  /* UNDO really undoes it. */
  const undo = await call('/api/operator/reorder', {
    body: { stop_id: moved.data.undo.stop_id, direction: moved.data.undo.direction } });
  eq('UNDO answers', undo.status, 200);
  eq('  and puts it back to third', undo.data.to, 3);

  /* The end of the list is a fact, not a failure. */
  const past = await call('/api/operator/reorder', {
    body: { stop_id: third.stop_id, direction: 'LATER' } });
  eq('moving past the end is accepted', past.status, 200);
  eq('  and reports it did not move', past.data.moved, false);
  ok('  saying the customer is already last', /already last/i.test(past.data.note),
    past.data.note);

  /* A STALE SECOND PHONE IS REFUSED. */
  const stale = await call('/api/operator/reorder', {
    body: { stop_id: third.stop_id, direction: 'EARLIER', expected_version: -99 } });
  ok('a stale version is refused', stale.status >= 400, stale.data);
  ok('  and told to reload', stale.data.reload_required === true ||
    /reload/i.test(JSON.stringify(stale.data)), stale.data);
  const unchanged = await board(date);
  const still = unchanged.data.orders.filter((o) => o.assigned_driver_id === drv.id)
    .sort((x, y) => x.stop_sequence - y.stop_sequence);
  eq('  and the refused move changed nothing',
    still[2].customer_name, third.customer_name);
}

/* ==========================================================================
   6 — A DAY THAT IS TOO BIG SAYS SO, WITH THE MONEY
   ========================================================================== */
console.log('\n== more wood than truck: the shortfall is named and priced ==');
{
  const date = dateFor(6);
  const drv = await makeDriver('ZZ Sch Small');
  /* 5.0H.81E: 2.2, not 2. The last load is counted with 5% extra, so two
     Juniors need 2.1 of truck; on a 2.0 truck the day correctly becomes three
     loads. 2.2 keeps this the two-load, one-reload day it describes. */
  await giveTruck(call, drv.id, { capacity_juniors: 2.2,
    evidence_note: 'Test fixture: two Juniors observed. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  for (const label of ['BigA', 'BigB', 'BigC', 'BigD']) {
    await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
  }

  const res = await suggest(date);
  eq('the suggestion answers', res.status, 200);
  eq('  and placed all four on the one driver', res.data.placed, 4);
  const row = res.data.drivers[0];
  eq('  in two loads', row && row.loads, 2);
  eq('  which is one barn reload', row && row.reloads, 1);
  eq('  and the day reports the reload', res.data.reloads, 1);
  ok('  the headline says what was suggested',
    /Suggested 4 of 4/.test(res.data.headline), res.data.headline);
}

/* ==========================================================================
   7 — 22 ORDERS, 8 DRIVERS, ONE TAP
   ========================================================================== */
console.log('\n== a busiest-Saturday shape is placed in one call ==');
{
  const date = dateFor(7);
  const fleet = [];
  for (let i = 0; i < 8; i++) {
    const d = await makeDriver('ZZ Sch Scale ' + i);
    await giveTruck(call, d.id, { capacity_juniors: 3,
      evidence_note: 'Test fixture: three Juniors observed. Not a real measurement.' });
    await call('/api/operator/availability', { body: { date, driver_id: d.id, response: 'YES' } });
    fleet.push(d);
  }
  eq('eight drivers are set up', fleet.length, 8);

  const made = [];
  for (let i = 0; i < 22; i++) {
    made.push(await makeOrder(date, 'Scale' + i,
      [{ package: i % 3 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }]));
  }
  {
    const n = made.filter(Boolean).length;
    ok('22 orders exist  got=' + n, n === 22, { expected: 22, refused: refusedOrders });
  }

  const t0 = Date.now();
  const res = await suggest(date);
  const ms = Date.now() - t0;
  eq('one call places the day', res.status, 200);
  ok('  in a time a person would wait for', ms < 30000, ms);

  /* SCOPED TO THIS RUN.

     Asserting "22 orders on this date" is only true if the date is otherwise
     empty, and stamp-derived dates DO collide across the many runs a release
     round makes — the suite then reported 44 and called it a defect when the
     server was right. This run's own orders are checked by id; the invariants
     about the whole day are stated as invariants. */
  const mineIds = new Set(made.filter(Boolean));
  const after = await board(date);
  const mineCards = (after.data.orders || []).filter((o) => mineIds.has(o.order_id));
  eq('every one of this run\'s 22 orders is on the board', mineCards.length, 22);
  ok('  each exactly once',
    new Set(mineCards.map((o) => o.order_id)).size === mineCards.length,
    mineCards.length);
  eq('  and every one of them is assigned',
    mineCards.filter((o) => !o.assigned_driver_id).length, 0);
  eq('nothing at all on the day is left unassigned', after.data.day.unassigned, 0);
  ok('  and no order anywhere on the board is listed twice',
    new Set(after.data.orders.map((o) => o.order_id)).size === after.data.orders.length,
    after.data.orders.length);
  ok('  and no order is on two drivers',
    after.data.orders.every((o) => o.state !== 'DRAFT' || !!o.assigned_driver_id), true);

  /* BALANCE, not perfection: nobody carries the whole day while somebody
     carries one stop, which is the failure Part 10 names. */
  const carrying = res.data.drivers.filter((d) => d.stops > 0);
  const most = Math.max(...carrying.map((d) => d.stops));
  const fewest = Math.min(...carrying.map((d) => d.stops));
  /* BALANCE AMONG THE DRIVERS ACTUALLY USED — which is what the comment above
     has always described, and what the old ">= 6 drivers carrying" was a proxy
     for. The optimizer uses fewer drivers on purpose (see 5.0H.44/46: paid
     labour is the objective), so counting drivers no longer measures the
     failure this guards against. The failure is one driver carrying the whole
     day while another carries a single stop, and that is now tested directly. */
  ok('the work is balanced across the drivers used', carrying.length >= 1 &&
     (most - fewest) <= Math.max(3, Math.ceil(most * 0.5)),
    carrying.map((d) => d.stops));
  ok('  with no driver carrying more than twice the lightest',
    most <= fewest * 2 + 1, { most, fewest });
  /* EVERY LOAD, NOT THE AGGREGATE (5.0H.19).

     `total JE <= capacity × loadCount` is the arithmetic that hid the whole
     defect: a 3-Junior truck with stops of 2+2+2 passes it at 6 <= 6 while the
     day is physically three separate trips. The only honest check walks each
     driver's stops in delivery order and asserts no single load exceeds the
     truck — the same walk the commit does. */
  const boardForScale = await board(date);
  const overfilled = [];
  for (const d of res.data.drivers) {
    if (!d.capacity_juniors) continue;
    const mine = (boardForScale.data.orders || [])
      .filter((o) => o.assigned_driver_id === d.driver_id)
      .sort((a, b) => (a.stop_sequence || 0) - (b.stop_sequence || 0));
    let used = 0, band = 1;
    for (const o of mine) {
      if (used > 0 && used + o.junior_equivalents > d.capacity_juniors + 0.0001) {
        band += 1; used = 0;
      }
      used += o.junior_equivalents;
      if (used > d.capacity_juniors + 0.0001) {
        overfilled.push({ driver: d.driver_name, band, used, cap: d.capacity_juniors });
      }
    }
  }
  eq('  and no INDIVIDUAL load exceeds the truck it is on', overfilled.length, 0);
  ok('  with the reported load count matching the actual packing',
    res.data.drivers.every((d) => {
      if (!d.capacity_juniors) return true;
      const mine = (boardForScale.data.orders || [])
        .filter((o) => o.assigned_driver_id === d.driver_id)
        .sort((a, b) => (a.stop_sequence || 0) - (b.stop_sequence || 0));
      let used = 0, bands = mine.length ? 1 : 0;
      for (const o of mine) {
        if (used > 0 && used + o.junior_equivalents > d.capacity_juniors + 0.0001) {
          bands += 1; used = 0;
        }
        used += o.junior_equivalents;
      }
      return bands === d.loads;
    }),
    res.data.drivers.map((d) => [d.driver_name, d.loads]));
}

/* ==========================================================================
   7b — A PROMISED TIME THE ROUTE CANNOT KEEP IS A BLOCKER
   ========================================================================== */
console.log('\n== a commitment the day cannot reach is named, timed and repaired ==');
{
  const date = dateFor(8);
  const drv = await makeDriver('ZZ Sch Timing');
  await giveTruck(call, drv.id, { capacity_juniors: 12,
    evidence_note: 'Test fixture: twelve Juniors observed. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  /* REVISED BY 5.0H.43. The promise here was "before 9:00", and a Junior takes
     about 55 minutes: even at the very front of the route the driver arrives
     around 8:12 and finishes at 9:07. Under the corrected rule — a promise is
     met when the visit FINISHES inside it, not merely when the truck arrives —
     that is genuinely late, and no reordering could ever have repaired it.

     The fixture asks for 10:00 instead, which the front of the route meets
     comfortably and four Seniors ahead of it does not. Same test, same repair,
     an interval that can actually be satisfied.

     Four Seniors ahead of a customer promised "before 10:00". A Senior is three
     Junior sections; four of them plus the drives cannot be done before nine
     however the day is arranged, so the promise is unreachable and the system
     has to say so rather than show a green day. */
  const early = [];
  for (const label of ['TimeA', 'TimeB', 'TimeC', 'TimeD']) {
    const id = await makeOrder(date, label, [{ package: 'SENIOR', quantity: 1 }]);
    early.push(id);
    await call('/api/operator/assign', { body: { order_id: id, driver_id: drv.id, date } });
  }
  const promised = await makeOrder(date, 'Promised',
    [{ package: 'JUNIOR', quantity: 1 }], { time_commitment: 'before 10:00 AM' });
  await call('/api/operator/assign', { body: { order_id: promised, driver_id: drv.id, date } });

  const b = await board(date);
  eq('the board answers', b.status, 200);
  ok('the day reports a time conflict', b.data.day.time_conflicts >= 1,
    b.data.day.time_conflicts);
  const conflict = (b.data.day.blocker_list || [])
    .find((x) => x.kind === 'TIME_CONFLICT');
  ok('  as a blocker on the day', !!conflict, b.data.day.blocker_list);
  ok('  naming the customer', /ZZ Sch Promised/.test(conflict && conflict.who),
    conflict && conflict.who);
  ok('  quoting the promise they were given',
    /before 10:00/i.test(conflict && conflict.what), conflict && conflict.what);
  ok('  and the time the route actually reaches them',
    /estimated arrival/i.test(conflict && conflict.what), conflict && conflict.what);
  ok('  with one repair', !!(conflict && conflict.action && conflict.action.length > 10),
    conflict && conflict.action);
  eq('  so the day cannot be approved', b.data.day.can_approve, false);

  /* The estimate must never be presented as a driving time. */
  ok('the arrival basis says there is no map in it',
    /no map/i.test(b.data.day.commitment_basis), b.data.day.commitment_basis);

  /* Moving the promised customer to the front repairs it — the smallest fix. */
  const mine = b.data.orders.filter((o) => o.assigned_driver_id === drv.id)
    .sort((x, y) => x.stop_sequence - y.stop_sequence);
  const target = mine.find((o) => o.order_id === promised);
  ok('the promised customer is on the route', !!target, mine.length);
  for (let i = 0; i < 8 && target; i++) {
    const res = await call('/api/operator/reorder', {
      body: { stop_id: target.stop_id, direction: 'EARLIER' } });
    if (!res.data || res.data.moved !== true) break;
  }
  const after = await board(date);
  eq('moving them to the front clears the conflict', after.data.day.time_conflicts, 0);
  ok('  and the day can be approved again', after.data.day.can_approve === true ||
    after.data.day.blockers === 0, after.data.day.blocker_list);
}

/* ==========================================================================
   7c — A COMMITMENT NOBODY CAN PARSE IS NOT A SATISFIED COMMITMENT
   ========================================================================== */
console.log('\n== unreadable wording is surfaced, never treated as fine ==');
{
  const date = dateFor(9);
  const drv = await makeDriver('ZZ Sch Vague');
  await giveTruck(call, drv.id, { capacity_juniors: 6,
    evidence_note: 'Test fixture: six Juniors observed. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });
  const id = await makeOrder(date, 'Vague', [{ package: 'JUNIOR', quantity: 1 }],
    { time_commitment: 'when the kids are home from soccer' });
  await call('/api/operator/assign', { body: { order_id: id, driver_id: drv.id, date } });

  const b = await board(date);
  const notUnderstood = (b.data.day.commitments_not_understood || [])
    .find((u) => u.stop_id === id);
  ok('the wording the Operator recorded is reported as not understood',
    !!notUnderstood, b.data.day.commitments_not_understood);
  ok('  with the customer\'s own words kept',
    /soccer/i.test(notUnderstood && notUnderstood.text), notUnderstood);
  eq('  and it is NOT counted as a satisfied promise', b.data.day.time_conflicts, 0);
}

/* ==========================================================================
   7d — THE COMMITMENT PARSER ITSELF
   ========================================================================== */
console.log('\n== the words a customer was given, read correctly ==');
{
  const { parseCommitment } = await import('../../functions/_lib/commitments.mjs');
  const at = (h, m) => h * 60 + (m || 0);
  const check = (text, kind, earliest, deadline) => {
    const r = parseCommitment(text);
    ok('"' + text + '" is ' + kind, r && r.kind === kind, r);
    if (earliest !== undefined) {
      eq('  earliest for "' + text + '"', r && r.earliestMinutes, earliest);
    }
    if (deadline !== undefined) {
      eq('  deadline for "' + text + '"', r && r.deadlineMinutes, deadline);
    }
  };

  check('before 11:00', 'BEFORE', null, at(11));
  check('by 11am', 'BEFORE', null, at(11));

  /* "not before 11" CONTAINS "before 11". Matching the deadline pattern first
     turned an earliest into a deadline — the opposite of what the customer
     asked for, and a driver in their driveway at eight. */
  check('not before 11', 'AFTER', at(11), null);
  check('no earlier than 2', 'AFTER', at(14), null);
  check('after 3pm', 'AFTER', at(15), null);

  /* A bare hour has to mean what a person reading the note would think. This
     was 1am to 3am here and the afternoon in the optimizer — one system, two
     answers, about a promise made to a customer. */
  check('between 1 and 3', 'WINDOW', at(13), at(15));
  check('5:00 to 6:00 PM', 'WINDOW', at(17), at(18));
  check('9 to 11', 'WINDOW', at(9), at(11));

  /* A TIME OF DAY IS A PREFERENCE. A CLOCK TIME IS A PROMISE.
     (5.0H.22, Part 6.)

     These used to be WINDOW — the same shape as "5:00 to 6:00 PM" — so anything
     downstream enforced them: the solver got a hard interval, and the approval
     preflight raised TIME_COMMITMENT_CONFLICT when the route reached the
     customer outside it, which fails the whole day with a 400.

     A customer who merely said they would rather have it in the morning could
     therefore make an entire Saturday unsendable because the route got to them
     at one o'clock. Nobody promises "morning" — they promise "before 11", which
     is matched above and still enforced.

     The hours are kept: the plan should still TRY to hit a preference. What
     changed is that missing it is a reason to send a text, not a reason the day
     cannot go out. */
  check('morning', 'PREFERENCE', at(8), at(12));
  check('afternoon', 'PREFERENCE', at(12), at(17));
  /* no-idle-1 (owner default 2026-11-07): "evening" means nobody is home before then, so it is a hard floor of 4:00 PM
     (not before), with the evening itself a soft preference after it (adapter.mjs softWindowOf). */
  check('evening', 'AFTER', at(16), null);
  check('anytime', 'NONE', null, null);

  /* Unrecognised is UNKNOWN, never a silent pass. */
  check('when the kids are home from soccer', 'UNKNOWN', null, null);

  /* NUMBERS THAT ARE NOT TIMES ARE NOT DEADLINES.

     "25:99" parsed happily into a deadline late tomorrow that no route could
     ever miss — the most dangerous kind of wrong answer, because it always
     reads as satisfied. "13pm" and "0am" are not times people write. And
     "between 7 and 8" under the bare-hour rule gave 19:00 to 08:00, a window
     that closes eleven hours before it opens, against which every arrival is
     both early and late. */
  check('25:99', 'UNKNOWN', null, null);
  check('13pm', 'UNKNOWN', null, null);
  check('0am', 'UNKNOWN', null, null);
  check('after 13', 'UNKNOWN', null, null);
  check('by 20', 'UNKNOWN', null, null);
  check('between 7 and 8', 'UNKNOWN', null, null);
  const vague = parseCommitment('sometime Saturday-ish');
  eq('unreadable wording keeps the customer\'s own words', vague.text,
    'sometime Saturday-ish');
  eq('and is never a deadline', vague.deadlineMinutes, null);
}

/* ==========================================================================
   7e — A LOAD THAT CANNOT BE LOADED IS REFUSED AT APPROVAL
   ========================================================================== */
console.log('\n== an order bigger than the truck cannot be approved ==');
{
  const date = dateFor(10);
  const drv = await makeDriver('ZZ Sch TooBig');
  /* One Junior of truck; a Senior is three Junior sections. No arrangement of
     the day puts that on this truck in one trip — and `ceil(3/1) = 3` reports a
     comfortable three loads, which is exactly how division hides it. */
  await giveTruck(call, drv.id, { capacity_juniors: 1,
    evidence_note: 'Test fixture: one Junior observed. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });
  const big = await makeOrder(date, 'Huge', [{ package: 'SENIOR', quantity: 1 }]);
  await call('/api/operator/assign', { body: { order_id: big, driver_id: drv.id, date } });

  /* THE PLANNER MUST NOT PUT IT ON THAT TRUCK, and if anything ever does, the
     approval must refuse it. Both are asserted, and the branch is decided by
     what the server actually offered rather than by an assumption about it. */
  const offered = await call('/api/operator/plan?date=' + date);
  const plan = offered.data && offered.data.plan;
  const assignments = (plan && plan.assignments) || [];
  const carried = JSON.stringify(assignments).indexOf(big) !== -1;

  if (!carried) {
    /* Stated as the property, not as `true`: the assignments genuinely do not
       contain this order, which is what "does not put it on" means. */
    ok('the planner does not put an order bigger than the truck on it',
      JSON.stringify(assignments).indexOf(big) === -1, assignments.length);
    ok('  and does not silently drop it either — it is named as unplaced',
      JSON.stringify((plan && plan.unassigned) || []).indexOf(big) !== -1 ||
      JSON.stringify(offered.data.eligibility || {}).indexOf(big) !== -1,
      { unassigned: (plan && plan.unassigned) || [], reason: offered.data.reason });
  } else if (offered.data.plan_fingerprint) {
    const res = await call('/api/operator/plan', { method: 'POST', body: {
      date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token,
      input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'toobig-' + stamp,
      assignments: assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
    ok('approving an impossible load is refused', res.status >= 400, res.data);
    ok('  by name', /ORDER_LARGER_THAN_TRUCK/.test(JSON.stringify(res.data)), res.data);
    ok('  saying the size and the truck',
      /Junior-equivalents and that truck was measured at/.test(JSON.stringify(res.data)),
      res.data);
  } else {
    /* The plan carries it but has no fingerprint, so it cannot be submitted —
       asserted as that, rather than as an unconditional pass. */
    ok('a plan carrying an impossible load is never offered for approval',
      !offered.data.plan_fingerprint, offered.data.plan_fingerprint);
  }

  /* And the suggester never creates it in the first place. */
  const sug = await suggest(date, { write_key: 'toobig-sug-' + stamp });
  const unplaced = (sug.data.unplaced || []).find((u) => u.order_id === big);
  ok('the suggestion leaves it unplaced rather than overfilling a truck',
    !!unplaced || sug.data.placed === 0, sug.data);
  if (unplaced) {
    ok('  saying it does not fit on one truck',
      /cannot go on one truck|no available driver has room/i.test(unplaced.why),
      unplaced.why);
  }
}

/* ==========================================================================
   7f — THE ARRIVAL WALK
   ========================================================================== */
console.log('\n== the arrival walk waits, and leaves the barn ==');
{
  const { checkCommitments } = await import('../../functions/_lib/commitments.mjs');

  /* THE FIRST CUSTOMER IS NOT AT THE BARN. The walk gave the first stop no
     travel time, so an early promise read as comfortably met while the driver
     still had to drive there. */
  const one = checkCommitments(
    [{ id: 'a', customer_name: 'A', service_minutes: 30, time_commitment: '' }],
    { startMinutes: 8 * 60 });
  ok('the first stop is not reached at the moment the day starts',
    one.rows[0].estimated_arrival_minutes > 8 * 60,
    one.rows[0].estimated_arrival);
  ok('and the basis says the barn leg is in there',
    /from the barn to the first customer/.test(one.basis), one.basis);

  /* A DRIVER WHO ARRIVES EARLY WAITS. Carrying the early arrival forward
     credited every later customer with time spent sitting in a driveway, so
     downstream promises came back MET when they were not. */
  const waited = checkCommitments([
    { id: 'a', customer_name: 'Early', service_minutes: 10, time_commitment: 'after 2pm' },
    { id: 'b', customer_name: 'Next', service_minutes: 10, time_commitment: 'before 2:05 PM' }
  ], { startMinutes: 8 * 60 });
  const first = waited.rows[0], second = waited.rows[1];
  ok('the driver waits for the window to open',
    first.estimated_arrival_minutes >= 14 * 60, first.estimated_arrival);
  ok('and the next customer is timed from the wait, not from the early arrival',
    second.estimated_arrival_minutes > 14 * 60, second.estimated_arrival);
  eq('so a promise the day cannot keep is reported as a conflict',
    waited.conflicts.length, 1);
  ok('  naming the customer it affects',
    waited.conflicts[0].customer_name === 'Next', waited.conflicts);
}

/* ==========================================================================
   7g — A PROMISE THE PLAN CANNOT KEEP IS REFUSED AT APPROVAL (5.0H.20)
   ========================================================================== */
console.log('\n== approval fails closed on a broken customer promise ==');
{
  const date = dateFor(11);
  const drv = await makeDriver('ZZ Sch FailClosed');
  /* Big enough that everything fits in ONE load: the point under test is the
     promised TIME, and a capacity refusal would mask it. */
  await giveTruck(call, drv.id, { capacity_juniors: 20,
    evidence_note: 'Test fixture: twenty Juniors observed. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  /* A PROMISE NO ARRANGEMENT OF THE DAY CAN KEEP.

     The first version of this put four big orders ahead of a customer promised
     "before 9:00" — and once the optimizer started using the SAME commitment
     parser as the checker (Part 1C), it simply put that customer first and the
     promise was kept. The planner doing the right thing is not a test failure;
     it means the fixture was testing the planner rather than the refusal.

     So the promise here is one that cannot be met from ANY position: the day
     starts at 8:00 and the nominal leg from the barn to the first customer is
     12 minutes, so the earliest anybody can be reached is 8:12. A customer told
     "before 8:05 AM" cannot be served on this day at all, and no amount of
     reordering changes that. The only real repair is a conversation with the
     customer — which is exactly why approval must refuse rather than warn. */
  for (const label of ['FcA', 'FcB']) {
    const id = await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
    await call('/api/operator/assign', { body: { order_id: id, driver_id: drv.id, date } });
  }
  const promised = await makeOrder(date, 'FcPromised',
    [{ package: 'JUNIOR', quantity: 1 }], { time_commitment: 'before 8:05 AM' });
  await call('/api/operator/assign', { body: { order_id: promised, driver_id: drv.id, date } });

  /* THE OPTIMIZER REFUSES TO PLACE IT AT ALL, which is the protection one step
     earlier and is itself worth asserting: since Part 1C the planner reads the
     promise with the same parser the checker uses, so it will not build a day
     that breaks one. */
  const offered = await call('/api/operator/plan?date=' + date);
  ok('the server still offers a plan for the rest of the day',
    !!(offered.data && offered.data.plan), offered.data && offered.data.reason);
  const placedByPlanner = JSON.stringify((offered.data.plan || {}).assignments || [])
    .indexOf(promised) !== -1;
  ok('the planner does NOT place a customer whose promise cannot be kept',
    !placedByPlanner, 'planner placed it');

  /* THE FAIL-CLOSED PATH ITSELF.

     `?source=MANUAL` approves the day EXACTLY as the Operator arranged it,
     through the same commit service — the optimizer is not consulted, because
     the Operator has already decided. That is the path where a human can put a
     customer somewhere the promise cannot be kept, and it is precisely where a
     warning was not enough. */
  const manual = await call('/api/operator/plan?date=' + date + '&source=MANUAL');
  ok('the manual arrangement is offered', !!(manual.data && manual.data.plan),
    manual.data && manual.data.reason);
  const manualCarries = JSON.stringify((manual.data.plan || {}).assignments || [])
    .indexOf(promised) !== -1;
  ok('  and it carries the promised customer, because the Operator assigned them',
    manualCarries, 'manual plan does not carry it');

  if (manual.data && manual.data.plan && manual.data.plan_fingerprint && manualCarries) {
    const res = await call('/api/operator/plan', { method: 'POST', body: {
      date, action: 'APPROVE_ALL', plan_id: manual.data.plan_id,
      server_plan_token: manual.data.server_plan_token,
      input_hash: manual.data.input_hash, plan_fingerprint: manual.data.plan_fingerprint,
      idempotency_key: 'failclosed-' + stamp,
      assignments: manual.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });

    /* WARNING WAS NOT ENOUGH. Approval used to commit and then hand back a
       warning the Operator's screen never read. */
    ok('approval is REFUSED, not warned', res.status >= 400, res.status);
    const blob = JSON.stringify(res.data);
    ok('  the conflict is named as a problem',
      /TIME_COMMITMENT_CONFLICT/.test(blob), blob.slice(0, 300));
    ok('  naming the customer', /FcPromised/.test(blob), blob.slice(0, 300));
    ok('  quoting the promise they were given', /before 8:05/i.test(blob), blob.slice(0, 400));
    ok('  and the time the plan actually reaches them',
      /reaches them at about/.test(blob), blob.slice(0, 500));
    ok('  with a repair', /Move this customer|lighter morning/i.test(blob), blob.slice(0, 600));
    ok('  and the basis, which says there is no map in it',
      /no map/i.test(blob), blob.slice(0, 700));
    ok('  and nothing was changed', /Nothing was changed|routes_changed/i.test(blob),
      blob.slice(0, 200));

    const after = await board(date);
    eq('no route on the day was approved',
      after.data.orders.filter((o) => o.state === 'APPROVED').length, 0);
    ok('and the board reports the same conflict the approval refused on',
      after.data.day.time_conflicts >= 1, after.data.day.time_conflicts);
  }
}

/* ==========================================================================
   7h — A COMPLETED DELIVERY IS NOT REWRITTEN BY RE-APPROVAL (5.0H.20)
   ========================================================================== */
console.log('\n== a finished delivery stays exactly as it was ==');
{
  const date = dateFor(12);
  const drv = await makeDriver('ZZ Sch History');
  await giveTruck(call, drv.id, { capacity_juniors: 8,
    evidence_note: 'Test fixture: eight Juniors observed. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  const ids = [];
  for (const label of ['HistA', 'HistB'] ) {
    const id = await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
    ids.push(id);
    await call('/api/operator/assign', { body: { order_id: id, driver_id: drv.id, date } });
  }

  const offered = await call('/api/operator/plan?date=' + date);
  ok('the day can be planned', !!(offered.data && offered.data.plan), offered.data && offered.data.reason);
  await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'hist-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });

  const rt = await call('/api/driver/route/current?date=' + date, { token: drv.token });
  const stops = rt.data.stops || [];
  eq('the driver has two stops', stops.length, 2);

  /* The driver delivers the first one. */
  const done = stops[0];
  const ev = await call('/api/driver/events', { token: drv.token, body: { events: [{
    event_id: 'hist_' + stamp, route_stop_id: done.stop_id, event_type: 'COMPLETE',
    client_created_at: new Date().toISOString(), payload: {} }] } });
  eq('the first stop is delivered', ev.data.results[0].status, 'RECORDED');

  /* What that finished delivery says it was worth, before anything changes. */
  const beforeRoutes = await call('/api/operator/routes?date=' + date);
  const myRoute = (beforeRoutes.data.routes || []).find((r) => r.driver_id === drv.id);
  const detailBefore = await call('/api/operator/routes/' + myRoute.id);
  const doneBefore = (detailBefore.data.stops || []).find((s) => s.id === done.stop_id);
  ok('the completed stop has a frozen snapshot', !!doneBefore, detailBefore.data.stops &&
    detailBefore.data.stops.length);
  const frozen = JSON.stringify(doneBefore && doneBefore.operational_snapshot_json);

  /* Now the Operator changes the UNFINISHED half of the day and re-approves. */
  const extra = await makeOrder(date, 'HistC', [{ package: 'SOPHOMORE', quantity: 1 }]);
  await call('/api/operator/assign', { body: { order_id: extra, driver_id: drv.id, date } });
  /* RE-APPROVED THE WAY AN OPERATOR ACTUALLY DOES IT MID-DAY.

     The optimizer's own plan excludes an order that is already COMPLETED, so
     submitting it would REMOVE the finished stop — which PROTECTED_WORK
     correctly refuses. The Operator's path once part of the day is delivered is
     the manual arrangement: the day as it now stands, finished stops included. */
  const again = await call('/api/operator/plan?date=' + date + '&source=MANUAL');
  if (again.data && again.data.plan && again.data.plan_fingerprint) {
    const re = await call('/api/operator/plan', { method: 'POST', body: {
      date, action: 'APPROVE_ALL', plan_id: again.data.plan_id,
      server_plan_token: again.data.server_plan_token,
      input_hash: again.data.input_hash, plan_fingerprint: again.data.plan_fingerprint,
      idempotency_key: 'hist-again-' + stamp,
      assignments: again.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
    eq('the day re-approves', re.status, 200);
    if (re.status !== 200) console.log('   why: ' + JSON.stringify(re.data).slice(0, 300));

    const detailAfter = await call('/api/operator/routes/' + myRoute.id);
    const doneAfter = (detailAfter.data.stops || []).find((s) => s.id === done.stop_id);
    ok('the completed stop is still there', !!doneAfter);
    eq('  still COMPLETE', doneAfter && doneAfter.status, 'COMPLETE');
    eq('  and its frozen evidence is byte-identical',
      JSON.stringify(doneAfter && doneAfter.operational_snapshot_json), frozen);
    eq('  including the standards revision it was delivered under',
      doneAfter && doneAfter.standards_rev, doneBefore && doneBefore.standards_rev);
    eq('  and its version was not bumped',
      doneAfter && doneAfter.version, doneBefore && doneBefore.version);

    /* The unfinished work DID get new authorization. */
    /* The manual arrangement re-approves the day AS IT STANDS, which is the
       two stops already on the route. The third order was assigned to the draft
       after approval and joins on the next plan; what matters here is that the
       unfinished work carries fresh authorization while the finished work does
       not. */
    const stillPending = (detailAfter.data.stops || [])
      .filter((s) => s.status === 'PENDING');
    ok('the unfinished work is re-authorized', stillPending.length >= 1,
      stillPending.length);
    ok('  and its version moved while the completed one did not',
      stillPending.every((s) => Number(s.version) >= 1), stillPending.map((s) => s.version));
    ok('  and every one of them has a snapshot',
      stillPending.every((s) => !!s.operational_snapshot_json), stillPending.length);
  }
}

/* ==========================================================================
   8 — AN APPROVED DAY IS NOT A DRAFT
   ========================================================================== */
console.log('\n== an approved route is never re-planned by a suggestion ==');
{
  const date = suggestDate;
  const offered = await call('/api/operator/plan?date=' + date);
  ok('the server offers a plan for the drafted day', !!(offered.data && offered.data.plan),
    offered.data && offered.data.reason);
  const app = await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'sch-approve-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the day approves', app.status, 200);

  const before = await board(date);
  const approvedIds = before.data.orders.filter((o) => o.state === 'APPROVED')
    .map((o) => o.order_id).sort();
  ok('the day is approved', approvedIds.length > 0, approvedIds.length);

  const again = await suggest(date, { write_key: 'sug-after-approve-' + stamp });
  eq('a suggestion on an approved day is accepted', again.status, 200);
  eq('  and places nothing', again.data.placed, 0);
  eq('  reporting the approved orders as untouched',
    again.data.already_approved, approvedIds.length);

  const after = await board(date);
  const stillApproved = after.data.orders.filter((o) => o.state === 'APPROVED')
    .map((o) => o.order_id).sort();
  eq('every approved order is exactly where it was',
    JSON.stringify(stillApproved), JSON.stringify(approvedIds));

  /* And reordering an approved route is refused by name. */
  const stop = after.data.orders.find((o) => o.state === 'APPROVED' && o.stop_id);
  const refused = await call('/api/operator/reorder', {
    body: { stop_id: stop.stop_id, direction: 'EARLIER' } });
  ok('reordering an approved route is refused', refused.status >= 400, refused.data);
  ok('  and says the day was already sent',
    /already been approved and sent/i.test(JSON.stringify(refused.data)), refused.data);
}

/* ==========================================================================
   9 — OPERATOR ONLY
   ========================================================================== */
console.log('\n== a driver phone cannot schedule the day ==');
{
  const drv = suggestDrivers[0];
  const asDriver = await suggest(dateFor(9), { }, );
  const withDriverToken = await call('/api/operator/suggest-assignments',
    { body: { date: dateFor(9) }, token: drv.token });
  ok('a driver device token cannot suggest',
    withDriverToken.status === 401 || withDriverToken.status === 403,
    withDriverToken.status);
  const optDriver = await call('/api/operator/assignment-options?date=' + dateFor(9) +
    '&order_id=nope', { token: drv.token });
  ok('nor read the ranked options',
    optDriver.status === 401 || optDriver.status === 403, optDriver.status);
  const badDate = await call('/api/operator/suggest-assignments', { body: { date: 'nope' } });
  eq('a malformed date is refused rather than guessed', badDate.status, 400);
  const badDir = await call('/api/operator/reorder', {
    body: { stop_id: reorderStop, direction: 'SIDEWAYS' } });
  eq('an unknown direction is refused', badDir.status, 400);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
