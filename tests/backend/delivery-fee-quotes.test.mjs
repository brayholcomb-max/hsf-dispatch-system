/* THE FEE TEXT, ITS OUTCOME, THE MONEY, AND WHAT THE QUOTES TEACH (delivery-fee-economics-1).
 *
 * Against the real schema in memory, calling the real handlers:
 *
 *   1. I SENT IT records one quote (QUOTED) at the POLICY fee; a different fee needs a reason and is recorded
 *   2. every outcome is written once; SAID YES applies the fee through the existing accept path exactly once
 *   3. MONEY: the fee is in the order total once, in the Driver amount once, in the books once; a generic
 *      price override cannot duplicate it; a sent route keeps its frozen fee when the policy changes
 *   4. LEARNING: accepted, fee decline, total decline, no response (never fee lost), override recorded,
 *      LOW EVIDENCE under the limit, advice only above it, and nothing ever changes the policy
 *   5. NOTIFICATION: one alert per order measured past 45, a constant lock-screen sentence, a deep link to
 *      the card, quiet hours hold it, a 24 hour no-answer nudge, and nothing at all for 45 or under
 *
 *   node tests/backend/delivery-fee-quotes.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { DEFAULT_POLICY, readPolicy, writePolicy } from '../../functions/_lib/delivery-fee-policy.mjs';
import { economics, cohortOf, COHORTS } from '../../functions/_lib/delivery-fee-economics.mjs';
import { quoteOrder, raiseDistanceObligations } from '../../functions/api/operator/distance.js';
import { onRequestPost as feePost, onRequestGet as feeGet } from '../../functions/api/operator/delivery-fee.js';
import { onRequestGet as distanceGet } from '../../functions/api/operator/distance.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { customerAmountFor, customerAmountSql, convergeChargeExpectation } from '../../functions/_lib/price-truth.mjs';
import { deliveryRevenueStatement, existingDeliveryRevenueId } from '../../functions/_lib/revenue.mjs';
import { syncOperatorEvents, dispatchPending, latestPushFor, PUSH, pushSentence } from '../../functions/_lib/operator-events.mjs';
import { writeRules, readRules, decide, NOTIFY_KINDS, defaultRules } from '../../functions/_lib/notify-rules.mjs';
import { businessToday, businessMinutes, addDays } from '../../functions/_lib/business-date.mjs';
import { feeQuoteText } from '../../functions/_lib/long-distance.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ENVBASE = { HSF_OPERATOR_TOKEN: 't' };
const today = businessToday();
const ts = () => new Date().toISOString();
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  const env = { ...ENVBASE, HSF_DB: db };
  const call = async (fn, method, path, body) => {
    const res = await fn({ request: new Request('https://x' + path, { method, headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }), env, params: {}, waitUntil: () => {} });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const order = (tag, { name = 'Colin Fixture', minutes = 60, miles = 40, items = [{ package: 'JUNIOR', quantity: 1 }], due = 29500, extra = {}, measure = true } = {}) => {
    const id = 'ord_' + tag;
    ins(raw, 'orders', { id, canonical_key: 'k_' + tag, customer_name: name, phone: '(555) 010-' + String(1000 + (++seq)), address: seq + ' Fixture Rd',
      package: items[0].package, service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: addDays(today, 3), planned_date: addDays(today, 3),
      amount_due_cents: due, data_mode: 'PRODUCTION', created_at: ts(), updated_at: ts(), ...extra });
    items.forEach((it, i) => ins(raw, 'order_items', { id: id + '_i' + i, order_id: id, package: it.package, quantity: it.quantity || 1,
      custom_pieces: it.custom_pieces || null, seq: i + 1, created_at: ts() }));
    return { id, measure: async (m = minutes, mi = miles) => {
      const o = raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      const r = await quoteOrder({}, db, o, { statedRoad: { minutes: m, miles: mi } });
      await raiseDistanceObligations(db);
      return r;
    } };
  };
  return { raw, db, env, call, order };
}
const sent = (w, id, body = {}) => w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'SENT', order_id: id, ...body });
const outcome = (w, id, o) => w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'OUTCOME', order_id: id, outcome: o });

console.log('\n== 1. I SENT IT records one QUOTED row at the policy fee ==');
{
  const w = world();
  const o = w.order('a'); await o.measure();
  const none = await outcome(w, o.id, 'ACCEPTED');
  eq('an outcome before any text was sent is refused', none.status, 400);
  const r = await sent(w, o.id);
  eq('I SENT IT records the quote at the policy fee', [r.status, r.data.quoted_fee_cents, r.data.approved_by, r.data.overridden], [200, 3000, 'POLICY', false]);
  const row = w.raw.prepare('SELECT * FROM delivery_fee_quotes').get();
  eq('  recommended = quoted = $30, 1 trip, 60 minutes, STACK', [row.recommended_fee_cents, row.quoted_fee_cents, row.expected_trips, row.one_way_minutes, row.service_mode], [3000, 3000, 1, 60, 'STACK']);
  eq('  the wood, the package and the policy are on it', [row.subtotal_cents, row.package, row.policy_version], [29500, 'JUNIOR', 1]);
  eq('  no outcome yet', [row.outcome, row.outcome_at], [null, null]);
  ok('  the estimated driver cost is kept (an estimate)', row.estimated_cost_cents === 800, row.estimated_cost_cents);
  eq('  the unused room for later is empty', [row.incremental_route_minutes, row.capacity_displaced_cents], [null, null]);
  const again = await sent(w, o.id);
  eq('pressing it twice is one quote', [again.data.already, w.raw.prepare('SELECT COUNT(*) AS n FROM delivery_fee_quotes').get().n], [true, 1]);
  const card = w.raw.prepare(`SELECT summary, urgency FROM operator_obligations WHERE type = 'LONG_DISTANCE_PRICE_REQUIRED' AND completed_at IS NULL`).get();
  eq('the card becomes "Waiting on Colin about the $30 fee"', card.summary, 'Waiting on Colin about the $30 fee');
  const d = await w.call(distanceGet, 'GET', '/api/operator/distance');
  const row0 = d.data.orders[0];
  eq('  the list says waiting, and counts it', [row0.phase, d.data.waiting_on_answer, d.data.to_text], ['WAITING', 1, 0]);
  eq('  nothing has been charged', w.raw.prepare('SELECT distance_fee_cents AS f FROM orders WHERE id = ?').get(o.id).f, null);

  const o2 = w.order('b'); await o2.measure();
  const noReason = await sent(w, o2.id, { fee_cents: 2500 });
  eq('a different fee without a reason is refused', noReason.status, 400);
  const diff = await sent(w, o2.id, { fee_cents: 2500, reason: 'Repeat customer' });
  eq('with a reason it is recorded as an override by the person', [diff.status, diff.data.quoted_fee_cents, diff.data.recommended_fee_cents, diff.data.overridden, diff.data.approved_by], [200, 2500, 3000, true, 'ADMIN']);
  const r2 = w.raw.prepare('SELECT * FROM delivery_fee_quotes WHERE order_id = ?').get(o2.id);
  eq('  the reason is kept', [r2.override_reason, r2.overridden], ['Repeat customer', 1]);
  const o3 = w.order('c'); await o3.measure();
  const trips = await sent(w, o3.id, { trips: 2, reason: 'A second load is coming' });
  eq('trips changed on the card are recorded: 2 trips at 60 min = $55', [trips.data.quoted_fee_cents, trips.data.expected_trips, trips.data.overridden], [5500, 2, true]);
  const r3 = w.raw.prepare('SELECT computed_trips, expected_trips FROM delivery_fee_quotes WHERE order_id = ?').get(o3.id);
  eq('  both the computed and the quoted trips are on the row', [r3.computed_trips, r3.expected_trips], [1, 2]);
  const draft = await w.call(feePost, 'POST', '/api/operator/delivery-fee', { action: 'DRAFT', order_id: o3.id, fee_cents: 4000, reason: 'x' });
  ok('DRAFT shows the words for a different fee and writes nothing', /\$40 long-distance fee and your total would be \$335\b/.test(draft.data.fee_text) &&
     w.raw.prepare('SELECT COUNT(*) AS n FROM delivery_fee_quotes WHERE order_id = ?').get(o3.id).n === 1, draft.data);
  const dump = w.order('d', { extra: { service: 'DUMPED' } }); await dump.measure(); await sent(w, dump.id);
  eq('a dumped delivery records DUMP (no dump pricing exists)', w.raw.prepare('SELECT service_mode AS m, quoted_fee_cents AS f FROM delivery_fee_quotes WHERE order_id = ?').get(dump.id), { m: 'DUMP', f: 3000 });
}

console.log('\n== an order edited after it was measured follows its new number of loads ==');
{
  const w = world();
  const o = w.order('ed'); await o.measure();
  w.raw.prepare(`UPDATE order_items SET quantity = 2 WHERE order_id = ?`).run(o.id);
  const d = await w.call(distanceGet, 'GET', '/api/operator/distance');
  const row = d.data.orders.find((x) => x.order_id === o.id);
  eq('a second Junior added after measuring: 2 trips and the two-trip fee ($30 base x 1.75 -> $55)', [row.expected_trips, row.recommended_fee_cents], [2, 5500]);
  const r = await sent(w, o.id);
  eq('  the text sent carries it, and the record keeps the trips', [r.data.quoted_fee_cents, r.data.expected_trips, r.data.overridden], [5500, 2, false]);
}

console.log('\n== the text itself ==');
{
  const t = feeQuoteText({ feeCents: 3000, totalCents: 32500, minutes: 60, customerName: 'Colin', actor: 'OPERATOR' });
  /* fee-text-1 (OWNER RULE 2026-11-03): where the wood is stored and the drive, the fee and the total, one question, thanks. */
  eq('first-name greeting, signed by Lyle, the drive from Ball Ground, the fee and the total', t,
    'Hi Colin, this is Lyle with High School Firewood. Our firewood storage is in Ball Ground, which is about an hour\'s drive from your home. Delivery is free within 45 minutes, so there is a $30 long-distance fee and your total would be $325. Does that work for you? Thank you!');
  ok('  no em dash', !/—/.test(t));
  ok('  no recorded title, an obvious first name: Mr. + the surname (owner 2026-10-12)', /^Hi Mr\. Fixture, this is Bray/.test(feeQuoteText({ feeCents: 3000, customerName: 'colin fixture', actor: 'BRAY' })));
  ok('  no recorded title, an ambiguous first name: the first name, never a guessed Mr./Ms.', /^Hi Casey, this is Bray/.test(feeQuoteText({ feeCents: 3000, customerName: 'casey fixture', actor: 'BRAY' })));
  ok('  a recorded title: "Mr. <last name>"', /^Hi Mr\. Fixture, this is Bray/.test(feeQuoteText({ feeCents: 3000, customerName: 'Colin Fixture', title: 'Mr.', actor: 'BRAY' })));
  ok('  cents only when there are some', /a \$22\.50 long-distance/.test(feeQuoteText({ feeCents: 2250, customerName: 'Colin' })));
  eq('  no usable name, no draft (never an invented one)', feeQuoteText({ feeCents: 3000, customerName: '', actor: 'BRAY' }), null);
  ok('  no total when the wood has no price', !/total/.test(feeQuoteText({ feeCents: 3000, totalCents: null, customerName: 'Colin' })));
}

console.log('\n== 2. outcomes are written once; SAID YES applies the fee exactly once ==');
{
  const w = world();
  const o = w.order('y'); await o.measure(); await sent(w, o.id);
  const yes = await outcome(w, o.id, 'SAID_YES');
  eq('SAID YES records ACCEPTED and the fee reaches the order', [yes.status, yes.data.outcome, yes.data.fee_cents, yes.data.state], [200, 'ACCEPTED', 3000, 'FEE_ACCEPTED']);
  const ord = w.raw.prepare('SELECT * FROM orders WHERE id = ?').get(o.id);
  eq('  the order carries the fee beside the wood', [ord.distance_state, ord.distance_fee_cents, ord.amount_due_cents], ['FEE_ACCEPTED', 3000, 29500]);
  const dq = w.raw.prepare('SELECT answered_as, answered_fee_cents, answered_by FROM order_distance_quotes WHERE order_id = ?').get(o.id);
  eq('  the quote is ACCEPTED at the quoted figure', [dq.answered_as, dq.answered_fee_cents], ['ACCEPTED', 3000]);
  const q = w.raw.prepare('SELECT outcome, outcome_by, outcome_at FROM delivery_fee_quotes').get();
  ok('  who and when are on the outcome', q.outcome === 'ACCEPTED' && q.outcome_by === 'ADMIN' && !!q.outcome_at, q);
  const twice = await outcome(w, o.id, 'ACCEPTED');
  eq('SAID YES twice changes nothing', [twice.data.unchanged, w.raw.prepare('SELECT distance_fee_cents AS f FROM orders WHERE id = ?').get(o.id).f], [true, 3000]);
  const flip = await outcome(w, o.id, 'DECLINED_FEE');
  eq('a later change of mind does not edit the outcome', [flip.data.unchanged, w.raw.prepare('SELECT outcome FROM delivery_fee_quotes').get().outcome], [true, 'ACCEPTED']);
  eq('  it leaves an audit row', w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'DELIVERY_FEE_OUTCOME_CHANGE_REFUSED'`).get().n, 1);
  ok('  and the TODAY card is gone', w.raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'LONG_DISTANCE_PRICE_REQUIRED' AND completed_at IS NULL`).get().n === 0);

  const other = w.order('e'); await other.measure(); await sent(w, other.id, { fee_cents: 2500, reason: 'Repeat' });
  await outcome(w, other.id, 'ACCEPTED');
  const eo = w.raw.prepare('SELECT * FROM orders WHERE id = ?').get(other.id);
  const edq = w.raw.prepare('SELECT answered_as, answered_note FROM order_distance_quotes WHERE order_id = ?').get(other.id);
  eq('a changed fee is accepted at what was QUOTED, recorded EDITED with the reason', [eo.distance_fee_cents, edq.answered_as, edq.answered_note], [2500, 'EDITED', 'Repeat']);

  for (const [i, oc] of [['n1', 'DECLINED_FEE'], ['n2', 'DECLINED_TOTAL'], ['n3', 'DECLINED_OTHER'], ['n4', 'NO_RESPONSE'], ['n5', 'CANCELLED_OTHER']].map((x) => x)) {
    const n = w.order(i); await n.measure(); await sent(w, n.id);
    const r = await outcome(w, n.id, oc);
    eq(oc + ' is recorded and charges nothing', [r.data.outcome, w.raw.prepare('SELECT distance_fee_cents AS f FROM orders WHERE id = ?').get(n.id).f], [oc, null]);
  }
  const na = w.order('n6'); await na.measure(); await sent(w, na.id);
  eq('the NO ANSWER button is NO_RESPONSE', (await outcome(w, na.id, 'NO_ANSWER')).data.outcome, 'NO_RESPONSE');
  eq('an unknown outcome is refused', (await outcome(w, na.id, 'MAYBE')).status, 400);
  const card = w.raw.prepare(`SELECT summary FROM operator_obligations WHERE entity_id = ? AND completed_at IS NULL`).get(na.id);
  eq('after NO ANSWER the card says where it stands and offers to text again', card.summary, 'Colin has not answered about the $30 fee');
  const again = await sent(w, na.id);
  eq('texting again is a second quote with its own outcome', [again.status, w.raw.prepare('SELECT COUNT(*) AS n FROM delivery_fee_quotes WHERE order_id = ?').get(na.id).n], [200, 2]);
}

console.log('\n== 3. MONEY: the fee is in the total once, the Driver amount once, the books once ==');
{
  const w = world();
  const o = w.order('m', { name: 'Rusty Mollingham', minutes: 80 }); await o.measure();
  const qd = w.raw.prepare('SELECT proposed_fee_cents AS f FROM order_distance_quotes WHERE order_id = ?').get(o.id);
  eq('80 minutes: the policy fee is $70', qd.f, 7000);
  /* a route already sent: the Driver was told to collect the wood only */
  ins(w.raw, 'drivers', { id: 'drv_m', display_name: 'ZZ Money Driver', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts(), updated_at: ts() });
  ins(w.raw, 'routes', { id: 'rte_m', route_date: addDays(today, 3), driver_id: 'drv_m', status: 'APPROVED', version: 1, created_at: ts(), updated_at: ts() });
  ins(w.raw, 'route_stops', { id: 'stp_m', route_id: 'rte_m', order_id: o.id, stop_sequence: 1, status: 'PENDING', finalized_amount_cents: 29500,
    operational_snapshot_json: JSON.stringify({ payment_obligation: 'PAYMENT_DUE' }), created_at: ts(), updated_at: ts() });
  await sent(w, o.id);
  eq('texting the customer changes no money anywhere', [w.raw.prepare('SELECT distance_fee_cents AS f FROM orders WHERE id = ?').get(o.id).f,
    w.raw.prepare('SELECT finalized_amount_cents AS a FROM route_stops WHERE id = ?').get('stp_m').a], [null, 29500]);
  await outcome(w, o.id, 'ACCEPTED');
  const ord = () => w.raw.prepare('SELECT * FROM orders WHERE id = ?').get(o.id);
  eq('the order total is the wood plus the fee, once', [customerAmountFor(ord()).customer_amount_cents, ord().amount_due_cents], [36500, 29500]);
  eq('the Driver amount follows once: $365', w.raw.prepare('SELECT finalized_amount_cents AS a FROM route_stops WHERE id = ?').get('stp_m').a, 36500);
  await outcome(w, o.id, 'ACCEPTED');
  const c2 = await convergeChargeExpectation(w.db, { orderId: o.id, actor: 'OPERATOR', reason: 'DISTANCE_FEE_ACCEPTED', includePendingStops: true });
  eq('a replayed accept and a second convergence change nothing', [c2.stops_updated, w.raw.prepare('SELECT finalized_amount_cents AS a FROM route_stops WHERE id = ?').get('stp_m').a], [0, 36500]);

  /* THE ROUTE WAS SENT WITH $365; the policy changes afterwards: the frozen fee stays */
  await writePolicy(w.db, { per_minute_cents: 900, min_cents: 9000 }, { actor: 'TEST' });
  await raiseDistanceObligations(w.db);
  await convergeChargeExpectation(w.db, { orderId: o.id, actor: 'OPERATOR', reason: 'after-policy-change', includePendingStops: true });
  eq('a policy change after the route is sent leaves the order fee and the Driver amount where they were',
    [ord().distance_fee_cents, w.raw.prepare('SELECT finalized_amount_cents AS a FROM route_stops WHERE id = ?').get('stp_m').a], [7000, 36500]);
  await writePolicy(w.db, { per_minute_cents: 200, min_cents: 2000 }, { actor: 'TEST' });

  /* the books: delivered, paid in full, replayed */
  w.raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE id = 'stp_m'`).run();
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(o.id);
  const book = async () => w.db.batch([deliveryRevenueStatement(w.db, { existingId: await existingDeliveryRevenueId(w.db, 'stp_m', o.id), routeStopId: 'stp_m', orderId: o.id,
    driverId: 'drv_m', customerName: 'Rusty Mollingham', amountCents: 36500, receivedCents: 36500, paymentMethod: 'CASH', occurredDate: addDays(today, 3), dataMode: 'PRODUCTION' })]);
  await book(); await book();
  const led = w.raw.prepare(`SELECT COUNT(*) AS n, MAX(amount_cents) AS a FROM revenue_entries WHERE source_key = ?`).get('HSF-ORDER-' + o.id);
  eq('the books hold one $365 charge after a replayed completion (no double charge)', [led.n, led.a], [1, 36500]);
  const rows = w.raw.prepare(`SELECT o.*, ${customerAmountSql('o')} AS sql_amount FROM orders o`).all();
  ok('the SQL twin used by Money agrees with the rule', rows.every((r) => r.sql_amount === customerAmountFor(r).customer_amount_cents));

  /* a GENERIC price override can never duplicate or swallow the fee */
  const p = w.order('p'); await p.measure(); await sent(w, p.id); await outcome(w, p.id, 'ACCEPTED');
  w.raw.prepare(`UPDATE orders SET amount_override_cents = 25000, amount_override_reason = 'agreed price' WHERE id = ?`).run(p.id);
  const po = w.raw.prepare('SELECT * FROM orders WHERE id = ?').get(p.id);
  eq('a custom price set by hand adds the fee once: $250 + $30, never $250 + 2 x $30', [customerAmountFor(po).customer_amount_cents, po.distance_fee_cents], [28000, 3000]);
  const accepted = await outcome(w, p.id, 'ACCEPTED');
  eq('  and a second accept after the override still changes nothing', [accepted.data.unchanged, w.raw.prepare('SELECT distance_fee_cents AS f FROM orders WHERE id = ?').get(p.id).f], [true, 3000]);
  ok('  the fee never lives in a generic override column',
     w.raw.prepare('SELECT amount_override_cents AS a FROM orders WHERE id = ?').get(p.id).a === 25000);
  /* a declined fee leaves the order exactly as it was */
  const d = w.order('dd'); await d.measure(); await sent(w, d.id); await outcome(w, d.id, 'DECLINED_FEE');
  eq('a declined fee adds nothing to the total', customerAmountFor(w.raw.prepare('SELECT * FROM orders WHERE id = ?').get(d.id)).customer_amount_cents, 29500);
}

console.log('\n== 4. LEARNING: what the quotes taught ==');
{
  const policy = { ...DEFAULT_POLICY };
  const q = (minutes, fee, outcome, extra = {}) => ({ one_way_minutes: minutes, quoted_fee_cents: fee, outcome, subtotal_cents: 29500, wood_cost_cents: 0,
    estimated_cost_cents: 800, overridden: 0, service_mode: 'STACK', ...extra });
  const mix = [q(50, 2000, 'ACCEPTED'), q(50, 2000, 'ACCEPTED'), q(50, 2000, 'DECLINED_FEE'), q(52, 2000, 'DECLINED_TOTAL'), q(55, 2000, 'NO_RESPONSE'),
    q(60, 3000, 'ACCEPTED', { overridden: 1 }), q(70, 5000, 'DECLINED_OTHER'), q(100, 9500, 'CANCELLED_OTHER'), q(48, 2000, null)];
  const e = economics(mix, policy);
  eq('totals: quotes, accepted, fee declines, total declines, other, no response, cancelled, still waiting',
    [e.totals.quotes, e.totals.accepted, e.totals.declined_fee, e.totals.declined_total, e.totals.declined_other, e.totals.no_response, e.totals.cancelled_other, e.totals.open],
    [9, 3, 1, 1, 1, 1, 1, 1]);
  eq('acceptance is accepted over DECIDED (accept + fee decline + total decline): 3 of 5', [e.totals.decided, e.totals.acceptance_pct], [5, 60]);
  eq('NO RESPONSE is its own line and is not a fee lost', [e.totals.no_response, e.totals.declined_fee], [1, 1]);
  eq('fees agreed are the accepted quoted fees: $20 + $20 + $30', e.totals.fees_agreed_cents, 7000);
  eq('the override is counted', e.totals.overridden, 1);
  eq('average fee over every quote and average minutes', [e.totals.avg_fee_cents, e.totals.avg_minutes], [3278, 59.4]);
  eq('estimated contribution: each accepted = wood + fee - driver time estimate', e.totals.estimated_contribution_cents, (29500 + 2000 - 800) * 2 + (29500 + 3000 - 800));
  eq('service mode is tracked', e.totals.by_service_mode, { STACK: 9, DUMP: 0 });
  eq('the cohorts are 46-55, 56-65, 66-75, 76-90 and over 90', COHORTS.map((c) => c.key), ['46-55', '56-65', '66-75', '76-90', '90+']);
  eq('  boundaries: 46, 55 | 56, 65 | 66, 75 | 76, 90 | 91', [46, 55, 56, 65, 66, 75, 76, 90, 91].map((m) => cohortOf(m).key), ['46-55', '46-55', '56-65', '56-65', '66-75', '66-75', '76-90', '76-90', '90+']);
  ok('every cohort under the evidence limit says LOW EVIDENCE and offers no advice',
    e.cohorts.every((c) => c.low_evidence && c.recommendation === null && /LOW EVIDENCE/.test(c.recommendation_note)), e.cohorts.map((c) => c.recommendation_note));
  eq('  and the capacity cost slot is present, zero, and says not measured yet', [e.capacity_cost_cents, /not measured yet/.test(e.capacity_note)], [0, true]);
  ok('  the contribution is labelled an estimate', /ESTIMATE/.test(e.estimate_note));

  /* enough evidence in one cohort: 46-55 with two fee levels, 12 + 12 decided quotes */
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push(q(50, 2000, i < 9 ? 'ACCEPTED' : 'DECLINED_FEE'));          // $20: 9 of 12 = 75%
  for (let i = 0; i < 12; i++) rows.push(q(52, 3500, i < 4 ? 'ACCEPTED' : 'DECLINED_FEE'));          // $35: 4 of 12 = 33%
  const big = economics(rows, policy);
  const c = big.cohorts.find((x) => x.key === '46-55');
  eq('24 decided quotes clears the limit of 20', [c.decided, c.low_evidence], [24, false]);
  eq('observed acceptance by fee level', c.levels.map((l) => [l.fee_cents, l.accepted, l.decided, l.acceptance_pct]), [[2000, 9, 12, 75], [3500, 4, 12, 33.3]]);
  eq('  expected contribution per quote = P x (wood + fee - cost): $20 -> 0.75 x 30700, $35 -> 0.333 x 32200',
    c.levels.map((l) => l.expected_contribution_cents), [Math.round(0.75 * (29500 + 2000 - 800)), Math.round((4 / 12) * (29500 + 3500 - 800))]);
  eq('  the best observed fee is a RECOMMENDATION and is not applied', [c.recommendation.fee_cents, c.recommendation.applied], [2000, false]);
  ok('  worded as advice only', /RECOMMENDATION ONLY/.test(c.recommendation_note));
  ok('  other cohorts with no quotes stay LOW EVIDENCE', big.cohorts.filter((x) => x.key !== '46-55').every((x) => x.low_evidence));
  const thin = economics(rows.slice(0, 14), policy).cohorts.find((x) => x.key === '46-55');
  eq('a small sample (14 decided) says LOW EVIDENCE and recommends nothing', [thin.low_evidence, thin.recommendation], [true, null]);
  const one = economics(Array.from({ length: 25 }, () => q(50, 2000, 'ACCEPTED')), policy).cohorts[0];
  eq('enough quotes but one fee level: nothing to compare, no recommendation', [one.low_evidence, one.recommendation], [false, null]);
  const lvl = economics([...Array.from({ length: 22 }, () => q(50, 2000, 'ACCEPTED')), ...Array.from({ length: 3 }, () => q(50, 5000, 'DECLINED_FEE'))], policy).cohorts[0];
  eq('a fee level with fewer than 5 decided quotes is never recommended', lvl.levels.map((l) => [l.fee_cents, l.enough_evidence]), [[2000, true], [5000, false]]);

  /* the endpoint, and the proof that reading it never changes the policy */
  const w = world();
  const ordr = w.order('l'); await ordr.measure();
  for (let i = 0; i < 24; i++) {
    const id = 'dfq_l' + i;
    ins(w.raw, 'delivery_fee_quotes', { id, order_id: ordr.id, quoted_at: ts(), one_way_minutes: 50, recommended_fee_cents: 2000, quoted_fee_cents: i < 12 ? 2000 : 3500,
      subtotal_cents: 29500, wood_cost_cents: 0, estimated_cost_cents: 800, outcome: i % 3 === 0 ? 'DECLINED_FEE' : 'ACCEPTED', outcome_at: ts() });
  }
  const before = JSON.stringify(await readPolicy(w.db));
  const g = await w.call(feeGet, 'GET', '/api/operator/delivery-fee?view=economics&days=90');
  eq('the learning endpoint answers with totals and cohorts', [g.status, g.data.totals.quotes, g.data.cohorts.length], [200, 24, 5]);
  ok('  and with 24 decided quotes in one cohort it makes a recommendation', !!g.data.cohorts[0].recommendation, g.data.cohorts[0]);
  eq('  reading it, however much evidence, never changes the policy', JSON.stringify(await readPolicy(w.db)), before);
  const den = await feeGet({ request: new Request('https://x/api/operator/delivery-fee?view=economics'), env: w.env, params: {}, waitUntil: () => {} });
  eq('  and it needs sign-in', den.status, 401);
  const s = await w.call(feeGet, 'GET', '/api/operator/delivery-fee?view=economics&season=' + new Date().getFullYear());
  eq('the season view reads the same quotes', s.data.totals.quotes, 24);
}

console.log('\n== 5. NOTIFICATION: one alert per order past 45, a constant sentence, a deep link, quiet hours, a 24 hour nudge ==');
{
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };
  const w = world();
  const at = ts();
  ins(w.raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle', p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
  ins(w.raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://push.test/bray', p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
  await writeRules(w.db, { quiet: { on: false } }, { actor: 'TEST' });
  /* Only this feature's kinds are counted: a fresh database also has unrelated alerts of its own. */
  const MINE = ['LONG_DISTANCE_QUOTE_NEEDED', 'LONG_DISTANCE_NO_ANSWER'];
  const hits = [];
  const fetchImpl = async (url, init) => { hits.push({ url, body: init && init.body }); return { status: 201 }; };
  const run = async () => {
    await syncOperatorEvents(w.db, ENV, { now: ts(), today, throttle: false, push: false });
    const all = await dispatchPending(w.db, ENV, { now: ts(), fetchImpl });
    return all.filter((x) => MINE.includes(x.category));
  };
  const mine = () => w.raw.prepare(`SELECT category, subject_id FROM notification_sends WHERE category IN ('LONG_DISTANCE_QUOTE_NEEDED', 'LONG_DISTANCE_NO_ANSWER') AND delivered > 0`).all();

  ok('the two kinds are in the catalogue: Lyle, default on; the fee-needed one is urgent (time-dependent), the no-answer one is not',
    ['LONG_DISTANCE_QUOTE_NEEDED', 'LONG_DISTANCE_NO_ANSWER'].every((c) => { const k = NOTIFY_KINDS.find((x) => x.category === c);
      return k && k.owner === 'OPERATOR' && k.urgent === (c === 'LONG_DISTANCE_QUOTE_NEEDED') && defaultRules().kinds[c].on === true && defaultRules().kinds[c].to === 'OWNER'; }));
  eq('  the words name the customer (a sample here) and the one thing to do, with no amount',
    ['LONG_DISTANCE_QUOTE_NEEDED', 'LONG_DISTANCE_NO_ANSWER'].map((c) => pushSentence(c, { delivery_date: today })),
    ['Fee needed: Mr. Smith\u2019s order. 51 minutes away. Text them the $20 fee before we plan the day. Tap to open it.',
     'Mr. Smith hasn\u2019t answered the fee text. It has been over a day. Tap to record what they said.']);

  const local = w.order('loc', { minutes: 45 }); const lr = await local.measure(45, 30);
  const free = w.order('f44', { minutes: 44 }); await free.measure(44, 30);
  eq('45 and 44 minutes are LOCAL', [lr.quote.state], ['LOCAL']);
  eq('  nothing is pushed for an order at 45 minutes or under', (await run()).length, 0);
  eq('  and there is no card for it', w.raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'LONG_DISTANCE_PRICE_REQUIRED'`).get().n, 0);

  const far = w.order('far', { name: 'Casey Secretname' }); await far.measure(51, 28);
  const pushed = await run();
  /* new-order-push-1 (Lyle, 2026-11-02): Lyle's phone hears new orders only; the fee push (Lyle's card) buzzes Bray. */
  eq('measured at 51 minutes: one push, LONG_DISTANCE_QUOTE_NEEDED, to Bray only', [pushed.length, pushed[0] && pushed[0].category, pushed[0] && pushed[0].to, mine().length], [1, 'LONG_DISTANCE_QUOTE_NEEDED', ['BRAY'], 1]);
  ok('  to Bray\'s phone', hits.some((h) => h.url === 'https://push.test/bray'));
  const obl = w.raw.prepare(`SELECT id FROM operator_obligations WHERE type = 'LONG_DISTANCE_PRICE_REQUIRED'`).get().id;
  const lock = await latestPushFor(w.db, 'https://push.test/bray');
  eq('  the lock screen names the customer by first name (no title on file and an unisex first name), the drive and the fee', [lock.title, lock.body],
     ['Fee needed: Casey\u2019s order', '51 minutes away. Text them the $20 fee before we plan the day. Tap to open it.']);
  ok('  with no surname', !/Secretname/.test(JSON.stringify(lock)));
  ok('  a tap opens that order\u2019s fee sheet, carrying the task and its own alert id',
     /^\/operator\/#to=today&open=fee&order=[^&]+&card=obl%3A[^&]+&task=obl%3A[^&]+&ev=oev_/.test(lock.url) &&
     lock.url.indexOf(encodeURIComponent('obl:' + obl)) !== -1, lock.url);
  const body = await (await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer t' } }), env: w.env, params: {}, waitUntil: () => {} })).json();
  const card = (body.needs_you || []).find((n) => n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED');
  ok('  TODAY carries that key on the card, in the TEXT phase, with the policy fee in its title', card && (card.card_keys || []).includes('obl:' + obl) && card.fee_phase === 'TEXT' && /Text Casey S\. the long-distance fee: \$20 \(total \$315\)/.test(card.title || card.summary || ''), card);
  eq('  the card is Lyle\'s', card && card.owner, 'OPERATOR');
  for (let i = 0; i < 4; i++) await far.measure(51, 28);
  await run(); await run();
  eq('measured again and synced again: still one alert for the order', [mine().length, w.raw.prepare(`SELECT COUNT(*) AS n FROM notification_sends WHERE category = 'LONG_DISTANCE_QUOTE_NEEDED'`).get().n], [1, 1]);

  /* A delivered, cancelled or archived order never asks Lyle to text a fee, even with the card left open. */
  const done = w.order('done', { name: 'delivered already' }); await done.measure(52, 29);
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(done.id);
  const gone = w.order('gone', { name: 'cancelled already' }); await gone.measure(53, 29);
  w.raw.prepare(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ?`).run(gone.id);
  const pushedClosed = await run();
  eq('a delivered or cancelled order raises no fee-text alert', pushedClosed.filter((p) => p.category === 'LONG_DISTANCE_QUOTE_NEEDED').length, 0);
  const lc = (n) => (n.title || n.summary || '');
  const body0 = await (await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer t' } }), env: w.env, params: {}, waitUntil: () => {} })).json();
  ok('  and a lower-case name reads capitalised on the card', !(body0.needs_you || []).some((n) => /delivered already|cancelled already/.test(lc(n))) , (body0.needs_you || []).map(lc));
  await sent(w, far.id);
  eq('once the text is sent there is no new "needs a text" alert', (await run()).length, 0);
  const body2 = await (await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer t' } }), env: w.env, params: {}, waitUntil: () => {} })).json();
  const card2 = (body2.needs_you || []).find((n) => n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && n.entity_id === far.id);
  eq('  the same card now says it is waiting on the answer', [card2 && card2.fee_phase, card2 && /^Waiting on Casey about the \$20 fee$/.test(card2.title || card2.summary || '')], ['WAITING', true]);

  /* the 24 hour nudge */
  const young = w.order('young'); await young.measure(60, 40); await sent(w, young.id);
  w.raw.prepare('UPDATE delivery_fee_quotes SET quoted_at = ? WHERE order_id = ?').run(new Date(Date.now() - 23 * 3600000).toISOString(), young.id);
  const old = w.order('old'); await old.measure(60, 40); await sent(w, old.id);
  w.raw.prepare('UPDATE delivery_fee_quotes SET quoted_at = ? WHERE order_id = ?').run(new Date(Date.now() - (24 * 60 + 10) * 60000).toISOString(), old.id);
  const nudged = await run();
  eq('a fee text 24 hours and 10 minutes old with no outcome nudges once (the sync runs every 15 minutes); one at 23 hours does not', [nudged.map((n) => n.category), mine().filter((m) => m.category === 'LONG_DISTANCE_NO_ANSWER').map((m) => m.subject_id)], [['LONG_DISTANCE_NO_ANSWER'], [old.id]]);
  await run(); await run();
  eq('  and never twice', mine().filter((m) => m.category === 'LONG_DISTANCE_NO_ANSWER').length, 1);
  await outcome(w, old.id, 'NO_RESPONSE');
  ok('  once the outcome is recorded the nudge event resolves', w.raw.prepare(`SELECT COUNT(*) AS n FROM operator_events WHERE event_type = 'LONG_DISTANCE_NO_ANSWER' AND resolved_at IS NULL`).get().n === 0 ||
     (await run(), w.raw.prepare(`SELECT COUNT(*) AS n FROM operator_events WHERE event_type = 'LONG_DISTANCE_NO_ANSWER' AND resolved_at IS NULL`).get().n === 0));

  /* the fee-needed alert is URGENT (owner 2026-10-11: the customer must hear before the plan is sent), so quiet
     hours do not hold it; the no-answer nudge is not, and is held */
  const rules = defaultRules();
  const eastern = (date, hh, mm) => { let t = Date.parse(date + 'T12:00:00Z'); for (let i = 0; i < 3; i++) t += ((hh * 60 + mm) - businessMinutes(t)) * 60000; return t; };
  const night = eastern(today, 22, 0);
  const urgentEv = { push_category: 'LONG_DISTANCE_QUOTE_NEEDED', owner: 'OPERATOR', occurred_at: new Date(night).toISOString() };
  eq('at 10 PM the fee-needed alert goes straight through quiet hours (urgent)', decide(rules, urgentEv, night + 5 * 60000).send, true);
  const ev = { push_category: 'LONG_DISTANCE_NO_ANSWER', owner: 'OPERATOR', occurred_at: new Date(night).toISOString() };
  eq('at 10 PM the no-answer nudge is held for quiet hours', [decide(rules, ev, night + 5 * 60000).send, decide(rules, ev, night + 5 * 60000).reason], [false, 'QUIET_HOURS']);
  const morning = eastern(addDays(today, 1), 7, 2);
  eq('  and goes at seven in the morning', decide(rules, ev, morning).send, true);
  eq('  the owner can switch the kind off', decide({ ...rules, kinds: { ...rules.kinds, LONG_DISTANCE_QUOTE_NEEDED: { on: false, to: 'OWNER', through_quiet: false } } }, urgentEv, eastern(today, 14, 0)).reason, 'OFF');
  eq('  and a rule saved before it was urgent (quiet-hours switch off) cannot hold it back',
     decide({ ...rules, kinds: { ...rules.kinds, LONG_DISTANCE_QUOTE_NEEDED: { on: true, to: 'OWNER', through_quiet: false } } }, urgentEv, night + 5 * 60000).send, true);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
