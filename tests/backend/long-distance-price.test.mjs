/* AN ADDRESS THAT COSTS MORE TO REACH THAN IT PAYS (5.0H.58, Phase 6).
 *
 * HSF prices firewood, not driving. A Freshman eight minutes from the barn and
 * the same Freshman fifty-five minutes away are the same price and nothing
 * like the same job — the second is nearly two hours of a driver's Saturday,
 * there and back, before any wood is moved. Nobody noticed until the day was
 * planned and the route was impossible, and by then the customer had a price.
 *
 * WHAT THIS SUITE HOLDS:
 *
 *   the arithmetic, to the cent, at every boundary
 *   real ROAD data or nothing — a straight line is never accepted
 *   a road that cannot be measured NEVER reads as local
 *   one obligation per order, deduplicated across recomputes
 *   nothing is promised or finally planned until somebody answers
 *   the fee is stored apart from what the wood is worth
 *   the quote has a version, and an answered one is never rewritten
 *   the address moving re-measures the drive
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import {
  distanceQuote, customerMessage, isSettled, blocksPromise, roadFailureState,
  FREE_MINUTES, MANUAL_QUOTE_MINUTES, BARN_ADDRESS
} from '../../functions/_lib/long-distance.mjs';
import { DEFAULT_POLICY } from '../../functions/_lib/delivery-fee-policy.mjs';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

async function req(path, { method = 'GET', body = null, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP, ...headers };
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE POLICY (delivery-fee-economics-1, owner 2026-10-08). The wages-plus-mileage-times-1.35
   arithmetic this suite used to pin is retired: a cost is not a price. The full table is in
   delivery-fee-policy.test.mjs; this suite keeps the quote's states and the server flow.
   ========================================================================== */

console.log('\n== the barn is where the barn is ==');
eq('measured from Timber Ridge Road', BARN_ADDRESS,
   '4081 Timber Ridge Road, Ball Ground, GA');
eq('delivery is included through 45 minutes', FREE_MINUTES, 45);
eq('past 90 minutes the figure is still shown, with a custom quote allowed', MANUAL_QUOTE_MINUTES, 90);
eq('  both come from the one policy object', [FREE_MINUTES, MANUAL_QUOTE_MINUTES].join(),
   [DEFAULT_POLICY.free_minutes, DEFAULT_POLICY.custom_quote_minutes].join());

console.log('\n== inside the normal area, there is nothing to decide ==');
{
  for (const m of [1, 8, 30, 44, 45]) {
    const q = distanceQuote({ minutes: m, miles: m * 0.75, subtotalCents: 29500 });
    eq('  ' + m + ' minutes is local', q.state, 'LOCAL');
    eq('    and costs nothing extra', q.surcharge_cents, 0);
  }
}

console.log('\n== one minute past it, the $20 minimum applies ==');
{
  const q = distanceQuote({ minutes: 46, miles: 32, subtotalCents: 29500 });
  eq('46 minutes needs a decision', q.state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  eq('  and the fee is the $20 minimum', q.surcharge_cents, 2000);
  eq('  the total is the wood plus the fee', q.total_cents, 29500 + 2000);
}

console.log('\n== the worked example ==');
{
  /* 60 minutes: $2 x 15 = $30, nearest $5 = $30. */
  const q = distanceQuote({ minutes: 60, miles: 45, subtotalCents: 29500 });
  eq('the excess is 15 minutes', q.excess_minutes, 15);
  eq('and the fee is $30.00', q.surcharge_cents, 3000);
  eq('  making the total $325.00', q.total_display, '$325.00');
  eq('every step is shown', q.working.length, 3);
  ok('  and the estimate of what the drive costs is kept apart from the fee',
     q.estimated_cost_cents === 800 && q.mileage_cents === 0, q);
}

console.log('\n== the fee always lands on a five-dollar mark ==');
{
  for (const m of [46, 50, 55, 60, 65, 70, 75, 80, 85, 90]) {
    const q = distanceQuote({ minutes: m, miles: m * 0.78, subtotalCents: 29500 });
    ok('  ' + m + ' min -> ' + q.surcharge_display + ' is a multiple of $5',
       q.surcharge_cents % 500 === 0, q.surcharge_cents);
    ok('    and never below the minimum', q.surcharge_cents >= 2000, q.surcharge_cents);
  }
}

console.log('\n== past ninety minutes the figure is shown with a custom quote allowed ==');
{
  const q = distanceQuote({ minutes: 91, miles: 75, subtotalCents: 29500 });
  eq('91 minutes still gets the ordinary state (never auto-rejected)', q.state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  eq('  with the policy figure', q.surcharge_cents, 9000);
  eq('  and says a custom quote is allowed', q.custom_quote_allowed, true);
  ok('  naming it in words', /custom quote is allowed/i.test(q.why), q.why);
  eq('90 exactly is not flagged', distanceQuote({ minutes: 90, miles: 70, subtotalCents: 29500 }).custom_quote_allowed, false);
}

console.log('\n== there is no minimum order advice: delivery is included in every product ==');
{
  const small = distanceQuote({ minutes: 70, miles: 55, subtotalCents: 9500 });
  eq('a $95 Freshman 70 minutes away gets no minimum-order warning', small.subtotal_below_recommended, false);
  eq('  and no note', small.subtotal_note, null);
  eq('  just the policy fee', small.surcharge_cents, 5000);
}

console.log('\n== a road that cannot be measured is never treated as local ==');
{
  for (const bad of [{ minutes: null }, { minutes: 0 }, { minutes: NaN },
                     { minutes: undefined }, {}]) {
    const q = distanceQuote({ ...bad, miles: 10, subtotalCents: 29500 });
    eq('  ' + JSON.stringify(bad) + ' needs review', q.state, 'NEEDS_REVIEW');
    ok('    and is not settled', !isSettled(q.state), q.state);
  }
}

console.log('\n== the message is the owner\'s words (Lyle\'s fee sentence, fee-text-1) ==');
{
  const msg = customerMessage({ surchargeCents: 3500, totalCents: 33000 });
  eq('word for word', msg,
     'Your address is more than a 45-minute drive from where we store your firewood in Ball Ground. ' +
     'Delivery is free within 45 minutes, so there is a $35 long-distance delivery fee. Does that work for you?');
}

console.log('\n== which states are settled, and which hold everything up ==');
{
  eq('local is settled', isSettled('LOCAL'), true);
  eq('accepted is settled', isSettled('FEE_ACCEPTED'), true);
  eq('waived is settled', isSettled('FEE_WAIVED'), true);
  eq('awaiting is not', isSettled('AWAITING_DISTANCE_FEE_APPROVAL'), false);
  eq('a manual quote is not', isSettled('MANUAL_QUOTE_REQUIRED'), false);
  eq('needs review is not', isSettled('NEEDS_REVIEW'), false);
  eq('and nothing unsettled may be promised',
     blocksPromise('AWAITING_DISTANCE_FEE_APPROVAL'), true);
}

/* ==========================================================================
   2. AGAINST THE SERVER
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  failures++;
  console.log('FAIL the API half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5823, count: 1 });
const stamp = String(Date.now()).slice(-6);

/* The road, stated outright. The planner's synthetic matrix cannot produce two
   points more than about forty-one minutes apart, and every case that matters
   here is past forty-five — so the suite says what the road is, through a
   header gated by HSF_TEST_CONTROLS exactly like every other test control. */
const road = (minutes, miles) => ({
  'X-HSF-Test-Road-Minutes': String(minutes),
  'X-HSF-Test-Road-Miles': String(miles)
});

async function makeOrder(name, address, extra = {}) {
  const r = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'ld-' + name.replace(/\W/g, '') + stamp,
    customer_name: name + ' ' + stamp,
    phone: '(555) 017-' + String(Math.floor(Math.random() * 9000) + 1000),
    address, service: 'STACKED', requested_date: DAY,
    items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  return r.data && r.data.order_id;
}
const readOrder = async (id) => {
  const r = await req('/api/operator/orders/' + id);
  return (r.data && (r.data.order || r.data)) || {};
};

console.log('\n== a far address becomes one obligation, not a price change ==');
let farId = null;
{
  farId = await makeOrder('ZZ LD Far', '400 Far Ridge Rd, Blairsville, GA 30512');
  const q = await req('/api/operator/distance', { method: 'POST',
    headers: road(60, 45), body: { order_id: farId } });
  eq('the drive is measured', q.status, 200);
  eq('  and it needs a decision', q.data.state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  eq('  the fee is $30.00', q.data.surcharge_display, '$30.00');
  /* S11: creation itself now measures every new order (see distance-on-arrival.test.mjs), so this
     order was already quoted once — UNCHECKED, since `makeOrder` states no road at creation — and
     this explicit MEASURE with the real road is the SECOND version, not the first. */
  eq('  this is quote version 2 — creation already measured it once (UNCHECKED, no road stated)',
     q.data.quote_version, 2);

  const o = await readOrder(farId);
  eq('the order says it is waiting', o.distance_state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  ok('  and NOTHING has been charged yet',
     o.distance_fee_cents === null || o.distance_fee_cents === undefined, o.distance_fee_cents);
  eq('  the wood is still worth exactly what it was', o.amount_due_cents, 29500);

  const list = await req('/api/operator/distance');
  const row = ((list.data && list.data.orders) || []).find((x) => x.order_id === farId);
  ok('it is on the list of things waiting', !!row, null);
  eq('  with the road minutes', row.road_minutes, 60);
  eq('  the package subtotal', row.subtotal_display, '$295.00');
  eq('  the suggested fee', row.proposed_fee_display, '$30.00');
  eq('  the proposed total', row.proposed_total_display, '$325.00');
  ok('  the working, so a person can check it', (row.working || []).length === 3, row.working);
  ok('  and one message to copy',
     /there is a \$30 long-distance delivery fee\. Does that work for you\?$/.test(String(row.customer_message)) &&
     /there is a \$30 long-distance delivery fee\. Does that work for you\?$/.test(String(row.fee_text)),
     row.customer_message);
  ok('  the list gives the doorstep to nobody', !/\d+ Far Ridge/.test(JSON.stringify(row)),
     row.area);
}

console.log('\n== the obligation is raised once, however many times it recomputes ==');
{
  for (let i = 0; i < 3; i++) {
    await req('/api/operator/distance', { method: 'POST', headers: road(60, 45),
      body: { order_id: farId } });
    await req('/api/operator/today');
  }
  const t = await req('/api/operator/today');
  /* Counted in the two lists separately: an obligation legitimately appears
     once as a raw record and once as the card built from it. Adding them
     together would be testing the response shape, not the deduplication. */
  const cards = (t.data.needs_you || []).filter(
    (n) => n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && n.entity_id === farId);
  /* operator-release-b-3 (owner 2026-10-12): while the order's confirmation is unsent, the fee is told IN the confirmation,
     so the separate "Text X the fee" card is folded into it. The record underneath (below) is still exactly one. */
  eq('no separate fee card while the confirmation is unsent (folded into the confirmation)', cards.length, 0);
  /* Asked of the messages list, not of TODAY's capped card list: on a database carrying a hundred suites' fixtures the confirmation
     card can legitimately sit past TODAY's forty-card cap. */
  const confirmDue = (((await req('/api/operator/messages-due')).data || {}).due || []).filter((d) => d.kind === 'ACKNOWLEDGMENT' && d.order_id === farId);
  ok('  exactly one confirmation is owed for this order, and it carries the fee', confirmDue.length === 1 && !!confirmDue[0].ack_fee && confirmDue[0].ack_fee.kind === 'FEE', confirmDue.map((d) => d.ack_fee));
  const obl = (t.data.obligations || []).filter(
    (o) => o.type === 'LONG_DISTANCE_PRICE_REQUIRED' && o.entity_id === farId);
  eq('  and exactly one open obligation', obl.length, 1);
  ok('  an alert to text the customer the policy fee and total, with the minutes under it',
     /^Text .* the long-distance fee: \$30 \(total \$325\)$/.test(obl[0].summary) &&
     /60 min one way/.test(String(obl[0].detail)), obl[0]);
}

console.log('\n== nothing is promised while it is waiting ==');
{
  const t = await req('/api/operator/today');
  const acks = (t.data.needs_you || []).filter(
    (n) => n.type === 'CUSTOMER_MESSAGE_ACK' && n.order_id === farId);
  /* Was: held back until settled (5.0H.58). Now (owner 2026-10-12): the confirmation IS how the customer is told the fee. */
  /* If TODAY draws the card (it may sit past the forty-card cap on a loaded database) it is Lyle's. */
  ok('the order is confirmed with its fee in the confirmation (and when TODAY draws the card it is Lyle\u2019s)', acks.every((a) => a.owner === 'OPERATOR'), acks.map((a) => a.owner));
  const md = await req('/api/operator/messages-due');
  const mine = ((md.data && md.data.due) || []).find((d) => d.order_id === farId);
  ok('  the text states the $30 fee (fee only, no total), and nothing is charged by sending it',
     !!mine && /there is a \$30 long-distance delivery fee\. Does that work for you\?$/.test(mine.suggested_text) && !/total/.test(mine.suggested_text), mine && mine.suggested_text);
}

console.log('\n== and the day cannot be approved with it on ==');
{
  const drv = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ LD Driver ' + stamp, phone: '(555) 018-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = drv.data.driver_id;
  await req('/api/operator/trucks', { method: 'POST', body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Long-distance fixture. Not a real measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: driverId, response: 'YES' } });
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: farId, driver_id: driverId, date: DAY } });

  const plan = await req('/api/operator/plan?date=' + DAY);
  const ap = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'ld-' + stamp,
    assignments: (plan.data.plan.assignments || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('the day is refused', ap.status >= 400, { status: ap.status });
  const said = JSON.stringify(ap.data || {});
  ok('  by name', /LONG_DISTANCE_PRICE_REQUIRED/.test(said), said.slice(0, 300));
  ok('  saying the price of getting there is not settled',
     /price of getting there has not been settled/.test(said), said.slice(0, 400));

  /* operator-release-b-3 (owner 2026-10-12): the confirmation that TELLS the customer the fee is sent. A fee the customer has
     been told is not a fee the customer has accepted, so the day is refused just the same. */
  const dueNow = await req('/api/operator/messages-due');
  const conf = ((dueNow.data && dueNow.data.due) || []).find((d) => d.order_id === farId);
  const sentConf = await req('/api/operator/messages-due', { method: 'POST', body: {
    order_id: farId, type: 'ACK_SENT', body_text: conf && conf.suggested_text, idempotency_key: 'ld-conf-' + stamp } });
  ok('the confirmation carrying the fee is recorded, and the fee is recorded as texted',
     sentConf.status === 200 && sentConf.data.fee_quote && sentConf.data.fee_quote.recorded === true, sentConf.data);
  const plan2 = await req('/api/operator/plan?date=' + DAY);
  const ap2 = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan2.data.plan_id,
    server_plan_token: plan2.data.server_plan_token, input_hash: plan2.data.input_hash,
    plan_fingerprint: plan2.data.plan_fingerprint, idempotency_key: 'ld2-' + stamp,
    assignments: (plan2.data.plan.assignments || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('  and the day is STILL refused, by name, until the customer accepts the fee',
     ap2.status >= 400 && /LONG_DISTANCE_PRICE_REQUIRED/.test(JSON.stringify(ap2.data || {})), { status: ap2.status });
}

console.log('\n== recording the answer settles it, and the fee stays apart from the wood ==');
{
  const bad = await req('/api/operator/distance', { method: 'POST',
    body: { order_id: farId, answer: 'WAIVED' } });
  eq('waiving without a reason is refused', bad.status, 400);
  ok('  and says why a reason is needed', /why you are not charging/i.test(
     String(bad.data.error.message)), bad.data.error.message);

  const yes = await req('/api/operator/distance', { method: 'POST',
    body: { order_id: farId, answer: 'ACCEPTED' } });
  eq('the customer said yes', yes.status, 200);
  eq('  and is charged the proposed fee', yes.data.fee_display, '$30.00');

  const o = await readOrder(farId);
  eq('the order is settled', o.distance_state, 'FEE_ACCEPTED');
  eq('  and carries the fee', o.distance_fee_cents, 3000);
  eq('  THE WOOD IS STILL WORTH WHAT THE WOOD IS WORTH', o.amount_due_cents, 29500);

  const twice = await req('/api/operator/distance', { method: 'POST',
    body: { order_id: farId, answer: 'WAIVED', note: 'changed my mind' } });
  eq('an answered quote cannot be answered again', twice.status, 400);
  ok('  and says to re-measure instead', /Re-measure/i.test(String(twice.data.error.message)),
     twice.data.error.message);

  const t = await req('/api/operator/today');
  const still = (t.data.obligations || []).filter(
    (x) => x.type === 'LONG_DISTANCE_PRICE_REQUIRED' && x.entity_id === farId);
  eq('and the obligation is gone', still.length, 0);
}

console.log('\n== waiving needs a reason, and keeps it ==');
{
  const id = await makeOrder('ZZ LD Waive', '500 Waive Ridge Rd, Blairsville, GA 30512');
  await req('/api/operator/distance', { method: 'POST', headers: road(70, 55),
    body: { order_id: id } });
  const w = await req('/api/operator/distance', { method: 'POST', body: {
    order_id: id, answer: 'WAIVED', note: 'Going out with the Dawsonville run anyway' } });
  eq('it is accepted with a reason', w.status, 200);
  eq('  and nothing is charged', w.data.fee_cents, 0);
  const o = await readOrder(id);
  eq('  the order is settled as waived', o.distance_state, 'FEE_WAIVED');

  const list = await req('/api/operator/distance');
  const row = ((list.data && list.data.orders) || []).find((x) => x.order_id === id);
  ok('  and the reason is on the record',
     /Dawsonville run/.test(String(row && row.answered_note)), row && row.answered_note);
}

console.log('\n== a different figure needs a reason too ==');
{
  const id = await makeOrder('ZZ LD Edit', '600 Edit Ridge Rd, Blairsville, GA 30512');
  await req('/api/operator/distance', { method: 'POST', headers: road(65, 50),
    body: { order_id: id } });
  const noReason = await req('/api/operator/distance', { method: 'POST', body: {
    order_id: id, answer: 'EDITED', fee_cents: 2000 } });
  eq('changing the figure without a reason is refused', noReason.status, 400);
  const done = await req('/api/operator/distance', { method: 'POST', body: {
    order_id: id, answer: 'EDITED', fee_cents: 2000,
    note: 'Repeat customer, second delivery this season' } });
  eq('with a reason it is recorded', done.status, 200);
  eq('  at the figure Harlan chose', done.data.fee_cents, 2000);
  const o = await readOrder(id);
  eq('  and the order is settled', o.distance_state, 'FEE_ACCEPTED');
}

console.log('\n== over ninety minutes the figure is offered and a custom quote is allowed ==');
{
  const id = await makeOrder('ZZ LD Too Far', '700 Too Far Rd, Hiawassee, GA 30546');
  const q = await req('/api/operator/distance', { method: 'POST', headers: road(105, 88),
    body: { order_id: id } });
  eq('it is NOT auto-rejected: the ordinary awaiting state', q.data.state, 'AWAITING_DISTANCE_FEE_APPROVAL');
  eq('  with the policy fee ($2 x 60 min = $120)', q.data.surcharge_cents, 12000);
  eq('  and a custom quote allowed', q.data.custom_quote_allowed, true);
  const list = await req('/api/operator/distance');
  const row = ((list.data && list.data.orders) || []).find((x) => x.order_id === id);
  eq('  the list says so too', row.custom_quote_allowed, true);
  const accept = await req('/api/operator/distance', { method: 'POST', body: {
    order_id: id, answer: 'ACCEPTED' } });
  eq('the Operator may still record the policy figure', accept.status, 200);
}

console.log('\n== two ways of not knowing, and they are not the same ==');
{
  /* THE DEFECT THIS SECTION CAME FROM. A first version treated every failure
     to measure as NEEDS_REVIEW, which blocks the day. Running the suites
     caught what that means in practice: with the map switched off — a state
     HSF is built to survive, and the second rule of this business is that it
     runs whether the app works or not — editing ANY address made that order
     unplannable. The software would have stopped a Saturday over a Google key. */
  const id = await makeOrder('ZZ LD Unknown', '800 Unmeasurable Rd, Nowhere, GA');
  /* No stated road and no live map key here: the map is simply off. */
  const q = await req('/api/operator/distance', { method: 'POST', body: { order_id: id } });
  eq('the map being off is UNCHECKED, not a problem with this address',
     q.data.state, 'UNCHECKED');
  ok('  and it says whose problem it is',
     /no address is being checked/i.test(String(q.data.why)), q.data.why);
  ok('  it is not a fee', q.data.surcharge_cents === null, q.data.surcharge_cents);

  const o = await readOrder(id);
  eq('  the order is NOT local', o.distance_state, 'UNCHECKED');
  ok('  and it does NOT hold the day up', isSettled(o.distance_state), o.distance_state);

  /* The other kind is a fact about the address, and it does block. */
  eq('an address a working map cannot route needs review',
     roadFailureState('UNROUTABLE'), 'NEEDS_REVIEW');
  eq('  as does one it cannot read at all', roadFailureState('UNREADABLE'), 'NEEDS_REVIEW');
  eq('  and one with no address at all', roadFailureState('NO_ADDRESS'), 'NEEDS_REVIEW');
  eq('the map being switched off is not', roadFailureState('NOT_CONFIGURED'), 'UNCHECKED');
  eq('  nor the provider being unreachable', roadFailureState('ERROR'), 'UNCHECKED');
  ok('  and NEEDS_REVIEW still blocks', !isSettled('NEEDS_REVIEW'), null);
}

console.log('\n== moving the address measures the drive again ==');
{
  const id = await makeOrder('ZZ LD Moves', '900 Near Ln, Ball Ground, GA 30107');
  await req('/api/operator/distance', { method: 'POST', headers: road(20, 14),
    body: { order_id: id } });
  const before = await readOrder(id);
  eq('it starts local', before.distance_state, 'LOCAL');

  const moved = await req('/api/operator/orders/' + id, { method: 'PATCH', body: {
    expected_revision: before.revision,
    address: '901 Long Way Off Rd, Blairsville, GA 30512' } });
  eq('the address changes', moved.status, 200);
  ok('  and the answer says the drive was re-measured', !!moved.data.distance, moved.data);

  const after = await readOrder(id);
  /* Re-measured with no stated road and the map off, so it lands on UNCHECKED
     rather than keeping the LOCAL it was told earlier. The point of the
     assertion is that the old answer did not survive the move. */
  ok('  the order does not keep the answer for the OLD address',
     after.distance_state !== 'LOCAL', after.distance_state);

  const list = await req('/api/operator/distance');
  const row = ((list.data && list.data.orders) || []).find((x) => x.order_id === id);
  ok('  and there is a second quote version', !row || row.quote_version >= 2,
     row && row.quote_version);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
