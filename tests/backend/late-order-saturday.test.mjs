/* A LATE ORDER, ON A SATURDAY THAT IS ALREADY HAPPENING (5.0H.57).
 *
 * This is the pass's flagship, run end to end against the real product: a real
 * approved day, a real driver who has really left the barn and really finished
 * a customer, and then a real order arriving at 10:52 for that afternoon.
 *
 * THE OLD ANSWER AND THE NEW ONE, both computed here so the difference is a
 * number rather than a claim. The old repair projected the afternoon from the
 * barn with an empty truck, because that is where the optimizer's day begins.
 * The new one starts from where the truck is and from what is in it.
 *
 * WHAT MUST BE TRUE WHATEVER THE NUMBERS SAY:
 *
 *   nothing already delivered moves
 *   nobody already being driven to is handed to somebody else
 *   no existing customer's promised time is broken to fit a newer one
 *   no wood is spent that is not physically in a truck
 *
 * The economics come after those, never instead of them.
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
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

const runStamp = 5702 * 100000 + (Date.now() % 100000);
const stamp = String(runStamp).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5702, count: 1 });

/* Real Cherokee County addresses, so road data has something true to answer
   about. The new customer is deliberately close to the one Conrad just
   finished — that is the whole scenario. */
const ADDR = {
  barnish:  '110 Academy St, Canton, GA 30114',
  marsh:    '1025 Univeter Rd, Canton, GA 30115',
  sarah:    '2020 Sixes Rd, Canton, GA 30114',
  wilson:   '600 Marietta Hwy, Canton, GA 30114',
  smith:    '1580 Riverstone Pkwy, Canton, GA 30114'
};

console.log('\n== a Saturday that has been sent, and has started ==');
const dv = await req('/api/operator/drivers', { body: {
  display_name: 'Conrad ' + stamp, phone: '(555) 083-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const CONRAD = dv.data && dv.data.driver_id;
const CONRAD_TOKEN = dv.data && dv.data.device_token;
ok('Conrad exists with a phone', !!CONRAD && !!CONRAD_TOKEN, dv.status);

const dv2 = await req('/api/operator/drivers', { body: {
  display_name: 'Cyrus ' + stamp, phone: '(555) 084-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const COLBY = dv2.data && dv2.data.driver_id;

for (const id of [CONRAD, COLBY]) {
  await req('/api/operator/trucks', { body: { driver_id: id,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 2,
    evidence_note: 'Late-order fixture. Not a real measurement.' } });
  await req('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES' } });
}

const orders = {};
for (const [key, who, addr, pkg] of [
  ['marsh',  'Marsh',  ADDR.marsh,  'JUNIOR'],
  ['sarah',  'Sarah',  ADDR.sarah,  'JUNIOR'],
  ['wilson', 'Wilson', ADDR.wilson, 'JUNIOR']
]) {
  const r = await req('/api/operator/orders', { body: {
    customer_name: who + ' ' + stamp, phone: '(555) 085-' + String(runStamp + key.length).slice(-4),
    address: addr, service: 'STACKED', requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: pkg, quantity: 1 }] } });
  orders[key] = r.data && r.data.order_id;
  if (orders[key]) {
    await req('/api/operator/assign', { body: { order_id: orders[key], driver_id: CONRAD, date: DAY } });
  }
}
eq('three customers are on Conrad', Object.keys(orders).length, 3);

const offered = await req('/api/operator/plan?date=' + DAY);
ok('the day plans', !!(offered.data && offered.data.plan), offered.data && offered.data.reason);
const approved = await req('/api/operator/plan', { method: 'POST', body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
  server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  source: offered.data.source || 'OPTIMIZER',
  idempotency_key: 'late-' + stamp,
  assignments: (offered.data.plan.assignments || []).map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('and it is sent', approved.status, 200);

/* ---- CONRAD LEAVES THE BARN AND FINISHES ONE CUSTOMER ---- */
console.log('\n== Conrad leaves, and delivers to Marsh ==');
const route = await req('/api/driver/route/current?date=' + DAY, { token: CONRAD_TOKEN });
const stops = (route.data && route.data.stops) || [];
ok('Conrad has his route on the phone', stops.length === 3, stops.length);

const routeId = route.data && route.data.route && route.data.route.route_id;
const left = await req('/api/driver/load', { token: CONRAD_TOKEN, method: 'POST', body: {
  route_id: routeId, load_index: 1, event: 'LEFT_BARN', write_key: 'lb-' + stamp } });
ok('the truck leaves the barn', left.status < 300, left.status);

/* THE FROZEN COMPOSITION IS THE POINT. Without it there is no inventory. */
const invAfterDepart = await req('/api/operator/plan?date=' + DAY + '&replan=1');
const invRows = (invAfterDepart.data && invAfterDepart.data.onboard_inventory) || [];
const conradInv = invRows.find((r) => r.driver_id === CONRAD);
ok('the app recorded what is on the truck', !!conradInv && conradInv.known === true, conradInv);
ok('  including how much left the barn',
   conradInv && conradInv.left_with_je > 0, conradInv && conradInv.left_with_je);

/* WHICH CUSTOMER IS FIRST IS THE PLANNER'S ANSWER, NOT THIS TEST'S.
   The first version assumed the creation order and asserted that Marsh stayed
   first — the planner had sequenced Wilson first, so the suite failed on a
   correct app. The delivered customer is read back and every assertion below
   is stated against it. */
const first = stops[0];
const deliveredOrderId = first.order_id;
const deliveredName = first.customer_name || first.address || 'the first customer';
const done = await req('/api/driver/events', { token: CONRAD_TOKEN, method: 'POST', body: {
  events: [
    { event_id: 'ev-arr-' + stamp, route_stop_id: first.stop_id, event_type: 'ARRIVED',
      payload: {}, client_created_at: new Date().toISOString() },
    { event_id: 'ev-done-' + stamp, route_stop_id: first.stop_id, event_type: 'COMPLETE',
      payload: {}, client_created_at: new Date().toISOString() }
  ] } });
ok('Marsh is delivered', done.status === 200, done.status);

/* ==========================================================================
   THE LATE ORDER
   ========================================================================== */

console.log('\n== 10:52 — a new customer orders for today ==');
const smith = await req('/api/operator/orders', { body: {
  customer_name: 'Smith ' + stamp, phone: '(555) 086-' + stamp.slice(-4),
  address: ADDR.smith, service: 'STACKED', requested_date: DAY, expected_home: 'YES',
  source_timestamp: new Date().toISOString(),
  items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
const SMITH = smith.data && smith.data.order_id;
ok('Smith is on the day', !!SMITH, smith.status);

console.log('\n== and the change is already worked out when Harlan looks ==');
{
  /* NO `?replan=1`. THAT IS THE TEST. A proposal changes nothing, so making
     Harlan tap a button to compute one was charging him for information the
     software could simply have had ready. */
  const plain = await req('/api/operator/plan?date=' + DAY);
  ok('an ordinary read notices the day changed',
     !!(plain.data && plain.data.repair_summary), Object.keys(plain.data || {}).slice(0, 12));
  ok('  and says it did the work without being asked',
     plain.data && plain.data.repair_was_automatic === true, plain.data && plain.data.repair_was_automatic);
  ok('  from where the trucks actually are',
     plain.data && plain.data.repair_kind === 'ROLLING', plain.data && plain.data.repair_kind);

  const s = (plain.data && plain.data.repair_summary) || {};
  ok('Smith was placed', (s.placed || []).length === 1,
     { placed: (s.placed || []).map((p) => p.customer_name), refused: s.refused });

  const p = (s.placed || [])[0];
  if (p) {
    ok('  with a named driver', !!p.driver_name, p);
    ok('  and a position a person can picture',
       p.after !== undefined, { after: p.after, position: p.position });
    ok('  and what it costs, in paid minutes',
       Number.isFinite(p.extra_paid_minutes), p.extra_paid_minutes);
    ok('  and whether it needs a trip back to the barn',
       typeof p.needs_reload === 'boolean', p.needs_reload);
    console.log('   ' + p.driver_name + ' takes Smith' +
      (p.after ? ' after ' + p.after : ' next') +
      ' · ' + (p.needs_reload ? 'needs a reload' : 'no reload') +
      ' · +' + p.extra_paid_minutes + ' paid min');
  }

  /* ---- WHERE CONRAD WAS TAKEN TO BE ---- */
  const anchors = (plain.data && plain.data.driver_anchors) || [];
  const conradAnchor = anchors.find((a) => a.driver_id === CONRAD);
  ok('Conrad was anchored somewhere real', !!conradAnchor, anchors.map((a) => a.kind));
  ok('  and NOT at the barn, because he is not at the barn',
     conradAnchor && conradAnchor.kind !== 'BARN', conradAnchor && conradAnchor.kind);
  ok('  from the customer he just finished',
     conradAnchor && conradAnchor.kind === 'JUST_COMPLETED',
     conradAnchor && { kind: conradAnchor.kind, says: conradAnchor.says });
  if (conradAnchor) console.log('   Conrad: "' + conradAnchor.says + '"');

  /* ---- NOTHING THAT HAPPENED MOVED ---- */
  ok('nothing protected was moved', (s.protected_moved || []).length === 0, s.protected_moved);
  eq('  one delivery is recorded as done', s.done_count, 1);

  /* AN ORDINARY READ STILL RETURNS THE DAY THAT WAS SENT. The change travels
     beside it, in its own fields; it does not replace it. An earlier version of
     this endpoint substituted the proposal here, and everything downstream that
     asks "what did we send" quietly got an answer to a different question. */
  ok('an ordinary read is still the sent day', plain.data.source === 'COMMITTED',
     plain.data.source);
  ok('  with the commit that sent it', !!plain.data.last_commit, plain.data.last_commit);

  const deliveredRow = (plain.data.plan.assignments || [])
    .flatMap((a) => a.stops.map((st) => ({ ...st, driver_id: a.driver_id })))
    .find((st) => st.order_id === deliveredOrderId);
  ok('the delivered customer is still Conrad\'s, and still first',
     deliveredRow && deliveredRow.driver_id === CONRAD && deliveredRow.stop_sequence === 1,
     deliveredRow);

  /* THE PROPOSAL IS ITS OWN REQUEST, and it is the one that marks protected
     work. Asked for explicitly, because that is the shape approval consumes. */
  const proposal = await req('/api/operator/plan?date=' + DAY + '&replan=1');
  eq('an explicit replan returns a proposal', proposal.data.source, 'REPAIR');
  const proposedRow = ((proposal.data.plan && proposal.data.plan.assignments) || [])
    .flatMap((a) => a.stops.map((st) => ({ ...st, driver_id: a.driver_id })))
    .find((st) => st.order_id === deliveredOrderId);
  ok('  and marks the delivered customer as work that may not move',
     proposedRow && proposedRow.fixed === true && proposedRow.state === 'DONE',
     proposedRow && { fixed: proposedRow.fixed, state: proposedRow.state });
  ok('  still first, and still Conrad\'s',
     proposedRow && proposedRow.driver_id === CONRAD && proposedRow.stop_sequence === 1,
     proposedRow);
}

/* ==========================================================================
   A PROMISE ALREADY MADE IS NOT BROKEN FOR A NEWER CUSTOMER
   ========================================================================== */

console.log('\n== a late order that would make somebody late is refused ==');
{
  /* Wilson is promised a time that only just works. A second late order that
     would push him past it must be refused BY NAME, not squeezed in. */
  await req('/api/operator/orders/' + orders.wilson, { method: 'POST', body: {
    time_commitment: 'before 11am' } }).catch(() => null);

  const tight = await req('/api/operator/orders', { body: {
    customer_name: 'Tight ' + stamp, phone: '(555) 087-' + stamp.slice(-4),
    address: ADDR.smith, service: 'STACKED', requested_date: DAY, expected_home: 'YES',
    time_commitment: 'before 8am',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'SENIOR', quantity: 1 }] } });
  const TIGHT = tight.data && tight.data.order_id;

  const after = await req('/api/operator/plan?date=' + DAY);
  const s = (after.data && after.data.repair_summary) || {};
  const refused = (s.refused || []).find((r) => r.order_id === TIGHT);
  const placed = (s.placed || []).find((p) => p.order_id === TIGHT);

  ok('an impossible promise is not silently accepted', !!refused || !placed,
     { refused: !!refused, placed: !!placed });
  if (refused) {
    ok('  and the reason is a sentence about a person or a truck',
       typeof refused.why === 'string' && refused.why.length > 20, refused.why);
    console.log('   "' + refused.why + '"');
  }
}

/* ==========================================================================
   THE FLAGSHIP: SPARE WOOD MEANS NO TRIP BACK TO THE BARN
   ========================================================================== */

console.log('\n== a cancellation leaves real wood on the truck ==');
{
  /* Above, Conrad was carrying exactly what he owed, so a late order correctly
     needed a reload — 42 paid minutes of driving back to the barn and out
     again. THAT IS THE EXPENSIVE ANSWER, and it was the only answer the old
     barn-start repair could ever give.
     
     Now one of his remaining customers cancels. Their wood does not vanish; it
     is in the bed. This is the case the owner described, and the difference
     between the two answers is the value of the whole pass. */
  const remaining = (await req('/api/driver/route/current?date=' + DAY, { token: CONRAD_TOKEN }))
    .data.stops.filter((st) => st.order_id !== deliveredOrderId);
  const victim = remaining[0];
  ok('there is a customer left to cancel', !!victim, remaining.length);

  const before = await req('/api/operator/plan?date=' + DAY);
  const beforePlaced = ((before.data.repair_summary || {}).placed || [])
    .find((p) => p.order_id === SMITH);

  /* The real door, the one the Operator screen uses. */
  const cancelled = await req('/api/operator/orders/' + victim.order_id, {
    method: 'PATCH',
    body: { order_status: 'CANCELED', correction_reason: 'Customer called and cancelled' } });
  ok('the customer is cancelled', cancelled.status < 300, cancelled.status);

  const after = await req('/api/operator/plan?date=' + DAY);
  const inv = ((after.data && after.data.onboard_inventory) || [])
    .find((r) => r.driver_id === CONRAD);

  if (!inv || inv.spare_je === null || inv.spare_je <= 0) {
    console.log('   (the cancellation did not register as spare wood: ' +
      JSON.stringify(inv && { spare: inv.spare_je, why: inv.why }) + ')');
    ok('a cancellation puts spare wood on the truck', false, inv);
  } else {
    ok('a cancellation puts spare wood on the truck', inv.spare_je > 0, inv.spare_je);
    ok('  attributed to the cancellation, not to spare capacity',
       (inv.spare_sources || []).some((x) => x.kind === 'CANCELLED'), inv.spare_sources);
    console.log('   "' + inv.why + '"');

    const afterPlaced = ((after.data.repair_summary || {}).placed || [])
      .find((p) => p.order_id === SMITH);
    ok('Smith is still served', !!afterPlaced, (after.data.repair_summary || {}).refused);

    if (afterPlaced && beforePlaced) {
      /* THE NUMBER THE PASS EXISTS FOR. */
      ok('and now WITHOUT a trip back to the barn',
         afterPlaced.needs_reload === false, {
           before: beforePlaced.needs_reload, after: afterPlaced.needs_reload });
      ok('  which costs fewer paid minutes than reloading did',
         afterPlaced.extra_paid_minutes < beforePlaced.extra_paid_minutes, {
           reloading: beforePlaced.extra_paid_minutes,
           fromTheTruck: afterPlaced.extra_paid_minutes });
      console.log('   RELOAD: +' + beforePlaced.extra_paid_minutes + ' paid min' +
                  '   ·   FROM THE TRUCK: +' + afterPlaced.extra_paid_minutes + ' paid min' +
                  '   ·   saved ' +
                  (beforePlaced.extra_paid_minutes - afterPlaced.extra_paid_minutes) + ' min');
      ok('  and it says the wood was already aboard',
         /spare/i.test(afterPlaced.onboard_why || ''), afterPlaced.onboard_why);
    }
  }
}

/* ==========================================================================
   A CUSTOMER SOMEBODY IS ALREADY DRIVING TO IS NOT MOVED
   ========================================================================== */

console.log('\n== Conrad sets off toward the next customer ==');
{
  /* THE STATE THIS SOFTWARE HAD NO WORD FOR. Between "scheduled" and "arrived"
     the driver has read the ETA, texted the customer a time, and set off. The
     old classifier called that customer FUTURE, so a repair was free to hand
     them to somebody else — while a truck was on its way and a promise had
     already been made by text. */
  const live = (await req('/api/driver/route/current?date=' + DAY, { token: CONRAD_TOKEN }))
    .data.stops.filter((st) => st.status !== 'COMPLETE' && st.status !== 'CANCELED');
  const target = live[0];
  ok('there is a customer to drive to', !!target, live.length);

  if (target) {
    const drive = await req('/api/driver/events', { token: CONRAD_TOKEN, method: 'POST', body: {
      events: [{ event_id: 'ev-drive-' + stamp, route_stop_id: target.stop_id,
                 event_type: 'STARTED_DRIVING', payload: {},
                 client_created_at: new Date().toISOString() }] } });
    ok('the server accepts that he has set off', drive.status === 200, drive.status);
    ok('  and records it', ((drive.data && drive.data.results) || []).every((r) => r.ok),
       drive.data && drive.data.results);

    const after = await req('/api/operator/plan?date=' + DAY + '&replan=1');
    const s = after.data.repair_summary || {};
    eq('the day now has a customer being driven to', s.en_route_count, 1);

    const row = ((after.data.plan && after.data.plan.assignments) || [])
      .flatMap((a) => a.stops.map((st) => ({ ...st, driver_id: a.driver_id })))
      .find((st) => st.order_id === target.order_id);
    ok('that customer stays with Conrad', row && row.driver_id === CONRAD, row);
    ok('  and is protected from being rearranged',
       row && row.fixed === true && row.state === 'EN_ROUTE',
       row && { fixed: row.fixed, state: row.state });
    ok('  and nothing protected was moved', (s.protected_moved || []).length === 0,
       s.protected_moved);

    /* THE ANCHOR FOLLOWS. Once he is driving, the honest place to plan his NEXT
       leg from is the customer he is committed to — not where he was. */
    const anchor = (after.data.driver_anchors || []).find((a) => a.driver_id === CONRAD);
    ok('and he is anchored to where he is going',
       anchor && (anchor.kind === 'EN_ROUTE_TARGET' || anchor.kind === 'JUST_COMPLETED'),
       anchor && { kind: anchor.kind, says: anchor.says });
    if (anchor) console.log('   Conrad: "' + anchor.says + '"');
  }
}

/* ==========================================================================
   LATE ORDERS HAPPEN MORE THAN ONCE
   ========================================================================== */

console.log('\n== a second late order, before the first change was sent ==');
{
  /* Part 28's case. A proposal was built for order A; order B arrives before
     Harlan sends it. Proposal A is now describing a day that no longer exists
     and must not remain sendable — there must be ONE newest change covering
     both. */
  const stale = await req('/api/operator/plan?date=' + DAY + '&replan=1');
  const staleToken = stale.data.server_plan_token;
  const staleHash = stale.data.input_hash;
  ok('a change was prepared', !!staleToken, stale.status);

  const second = await req('/api/operator/orders', { body: {
    customer_name: 'Second ' + stamp, phone: '(555) 088-' + stamp.slice(-4),
    address: ADDR.marsh, service: 'STACKED', requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  ok('a second customer arrives', second.status < 300, second.status);

  const fresh = await req('/api/operator/plan?date=' + DAY + '&replan=1');
  ok('the newest change is a different plan', fresh.data.input_hash !== staleHash,
     { before: String(staleHash).slice(0, 12), after: String(fresh.data.input_hash).slice(0, 12) });

  /* THE ONE THAT MATTERS: the earlier proposal cannot still be sent. */
  const sendStale = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: stale.data.plan_id,
    server_plan_token: staleToken, input_hash: staleHash,
    plan_fingerprint: stale.data.plan_fingerprint, source: 'REPAIR',
    idempotency_key: 'stale-' + stamp,
    assignments: (stale.data.plan.assignments || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((st) => ({ order_id: st.order_id })) })) } });
  ok('the stale change is REFUSED', sendStale.status >= 400, sendStale.status);
  ok('  and says the day moved under it',
     /REPLAN|STALE|changed/i.test(JSON.stringify(sendStale.data || {})),
     JSON.stringify(sendStale.data || {}).slice(0, 180));

  /* And the newest one covers both customers. */
  const placed = ((fresh.data.repair_summary || {}).placed || []).map((p) => p.customer_name);
  const refused = ((fresh.data.repair_summary || {}).refused || []).map((r) => r.customer_name);
  ok('the newest change accounts for the second customer',
     [...placed, ...refused].some((n) => /Second/.test(n || '')),
     { placed, refused });
}

/* A DRIVER GOING HOME — COVERED, BUT NOT HERE.
 *
 * A dropout is the same kind of event as a late order and goes through the same
 * engine, and that is asserted end to end in
 * `tests/browser/operator-repair.browser.mjs`: a driver withdraws mid-day, the
 * change is built, sent, and the withdrawn driver ends up carrying nothing
 * while every one of their customers is on somebody else's route.
 *
 * A version of that scenario was attempted here and is deliberately not kept.
 * By this point in the file the day has been through several repairs, and
 * adding four more customers to force a second driver produced a committed day
 * the suite could no longer reason about — the planner consolidated everything
 * onto one truck, so the driver being withdrawn had nothing to release and the
 * assertion would have passed by describing an empty set. A test whose
 * precondition cannot be established is not evidence, and a weakened one that
 * passes anyway is worse than none.
 *
 * What this file covers is the LATE ORDER, on a day whose state it controls.
 */

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
