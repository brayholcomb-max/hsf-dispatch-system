/* STACKED OR DUMPED IS DECIDED AT THE DOOR, AND THE PRICE FOLLOWS IT (LD-6, 2026-09-29)
 *
 * A custom ("fill my space") order is approved with the service the customer
 * pre-selected. At the door that can change — the SOP lets the driver record it
 * without an approval, and this pass does not change who may do that:
 *
 *   DUMPED -> STACKED   the customer now wants it stacked: the full stacked price,
 *                       the pre-selected 2.5% dump discount no longer applies.
 *   STACKED -> DUMPED   a dump decided at the door never earns the discount: the
 *                       same (stacked) price.
 *
 * THE BUG. The phone priced the counted wood with the service it had recorded;
 * the server repriced the same count with the ORDER's pre-selected service
 * (functions/api/driver/events.js read o.service and never the payload), and
 * the phone did not send the service with the payment or say whether a dump
 * was decided at the door. DUMPED -> STACKED: the phone collected the full
 * price, the server booked the discounted one, and the collection was judged a
 * PAYMENT_MISMATCH the phone caused.
 *
 * WHAT THIS ASSERTS. For the same final count, final service and order, the
 * figures a person can read all agree: the Operator's route board, the day
 * review's charged total, the stop's finalized amount, the ledger line, the
 * order's amount, and the cash the phone reported collecting — and nobody is
 * chased for a mismatch. It sends exactly what the Driver app (4.17.0+) sends.
 *
 * Counts are within 25% of the estimate on purpose, so the LD-3 review flag
 * never enters this picture.
 *
 * Synthetic ZZ customers, invented streets, 555 numbers only.
 *     node tests/backend/custom-service-change-price.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), a === b, { expected: b });
async function req(path, { method, body = null, token = OP } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9561, count: 1 });
const ESTIMATE = 200;
const COUNT = 180;
const dollars = (c) => '$' + (c / 100).toFixed(2);

const priceOf = async (pieces, service) => {
  const p = await req('/api/operator/price', { body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service } });
  return Number(p.data && (p.data.amount_due_cents ?? (p.data.pricing && p.data.pricing.amount_due_cents)));
};
const STACKED_PRICE = await priceOf(COUNT, 'STACKED');
const DUMPED_PRICE = await priceOf(COUNT, 'DUMPED');
ok('(context) ' + COUNT + ' pieces: stacked ' + dollars(STACKED_PRICE) + ', pre-selected dump ' + dollars(DUMPED_PRICE),
   STACKED_PRICE > 0 && DUMPED_PRICE > 0 && DUMPED_PRICE < STACKED_PRICE, { STACKED_PRICE, DUMPED_PRICE });

const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Doorservice Driver ' + stamp,
  phone: '(555) 012-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRV = drv.data && drv.data.driver_id, DTOK = drv.data && drv.data.device_token;
await giveTruck(call, DRV, { capacity_juniors: 6 });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DRV, response: 'YES' } });

/* door: the service the phone recorded. atDoorDumpFlag: what the phone says
   about a dump decided at the door (undefined = an older phone that never said). */
const CASES = [
  { tag: 'Dumptostack', ordered: 'DUMPED', door: 'STACKED', atDoorDump: false, expect: STACKED_PRICE,
    title: 'pre-selected DUMPED, changed to STACKED at the door: the full stacked price' },
  { tag: 'Stacktodump', ordered: 'STACKED', door: 'DUMPED', atDoorDump: true, expect: STACKED_PRICE,
    title: 'ordered STACKED, changed to DUMPED at the door: no discount is created' },
  { tag: 'Stacktodumpold', ordered: 'STACKED', door: 'DUMPED', atDoorDump: undefined, expect: STACKED_PRICE,
    title: 'the same, from a phone that never says "at the door": the server still grants no discount' },
  { tag: 'Dumpkept', ordered: 'DUMPED', door: 'DUMPED', atDoorDump: false, expect: DUMPED_PRICE,
    title: '(control) pre-selected DUMPED and dumped: the 2.5% discount stands' },
  { tag: 'Stackkept', ordered: 'STACKED', door: 'STACKED', atDoorDump: false, expect: STACKED_PRICE,
    title: '(control) ordered STACKED and stacked' }
];
for (const [i, c] of CASES.entries()) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'ld6-' + c.tag + '-' + stamp,
    customer_name: 'ZZ Doorservice ' + stamp + ' ' + c.tag, phone: '(555) 013-' + String(1000 + i),
    address: (70 + i) + ' Zzdoorservice Lane, Cumming', service: c.ordered,
    requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }] } });
  c.order = o.data && o.data.order_id;
  ok(c.tag + ': a ' + c.ordered + ' custom order with a ' + ESTIMATE + '-piece estimate exists', !!c.order, o.data);
}
const ap = await approveDay(call, DAY);
ok('the day approves', ap.ok, { status: ap.status, reason: ap.reason, data: ap.data });

const cur = await req('/api/driver/route/current?date=' + DAY, { token: DTOK });
const stopOf = (orderId) => ((cur.data && cur.data.stops) || []).find((s) => s.order_id === orderId);

/* What the Driver app sends for a counted custom stop (app.js
   maybeRecordDelivered / paymentMilestonePayload / the COMPLETE mirror). */
async function deliver(c) {
  const stop = stopOf(c.order);
  const doorFacts = { service: c.door, ...(c.atDoorDump === undefined ? {} : { at_door_dump: c.atDoorDump }) };
  const ev = (type, payload) => ({ event_id: 'ld6_' + c.tag + '_' + type + '_' + stamp, route_stop_id: stop.stop_id,
    event_type: type, client_created_at: new Date().toISOString(), payload });
  const r = await req('/api/driver/events', { token: DTOK, body: { events: [
    ev('DELIVERED', { pieces: COUNT, pkg: 'Custom order', custom_pieces: COUNT, counted_loads: 1, ...doorFacts }),
    ev('PAYMENT', { method: 'CASH', verified_amount_cents: c.expect, tip_cents: 0, due_cents: c.expect,
      custom_pieces: COUNT, ...doorFacts }),
    ev('COMPLETE', { pkg: 'Custom order', pieces: COUNT, custom_pieces: COUNT, issue: 'NONE', ...doorFacts })
  ] } });
  return { stop, status: r.status, results: r.data && r.data.results };
}

for (const c of CASES) {
  console.log('\n== ' + c.title + ' ==');
  const d = await deliver(c);
  ok(c.tag + ': the phone\'s three events were accepted', d.status === 200 &&
     (d.results || []).every((x) => x.ok), d.results || d.status);
  if (!d.stop) continue;
  c.stopId = d.stop.stop_id;
  const routeId = sql(`SELECT route_id FROM route_stops WHERE id = ${lit(c.stopId)}`);
  const board = await req('/api/operator/routes/' + routeId);
  const onBoard = ((board.data && board.data.stops) || []).find((s) => s.id === c.stopId);
  const facts = {
    finalized: Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(c.stopId)}`)),
    ledger: Number(sql(`SELECT COALESCE(SUM(amount_cents), -1) FROM revenue_entries WHERE route_stop_id = ${lit(c.stopId)} AND status <> 'VOID'`)),
    order: Number(sql(`SELECT amount_due_cents FROM orders WHERE id = ${lit(c.order)}`)),
    collected: Number(sql(`SELECT COALESCE(verified_amount_cents, -1) FROM payment_status WHERE route_stop_id = ${lit(c.stopId)}`)),
    board: onBoard ? Number(onBoard.amount_due_cents) : null,
    mismatch: Number(sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(c.stopId)} AND type = 'PAYMENT_MISMATCH' AND resolved = 0`))
  };
  console.log('  expected ' + dollars(c.expect) + '  observed ' + JSON.stringify(facts));
  eq(c.tag + ': DRIVER collected == the ' + c.door + ' price the phone showed', facts.collected, c.expect);
  /* THE ASSERTIONS THAT FAIL ON THE OLD CODE for DUMPED -> STACKED. */
  eq(c.tag + ': SERVER finalized amount == what the phone collected', facts.finalized, c.expect);
  eq(c.tag + ': LEDGER line == what the phone collected', facts.ledger, c.expect);
  eq(c.tag + ': ORDER amount == the same figure', facts.order, c.expect);
  eq(c.tag + ': OPERATOR route board == the same figure', facts.board, c.expect);
  eq(c.tag + ': and nobody is chased for a PAYMENT_MISMATCH', facts.mismatch, 0);
}

console.log('\n== the Operator\'s closeout for the day adds up to what was collected ==');
const review = await req('/api/operator/day-review?date=' + DAY);
const charged = review.data && review.data.review && review.data.review.money &&
  review.data.review.money.business_expected_cents;
const collectedTotal = CASES.reduce((n, c) => n + c.expect, 0);
eq('DAY REVIEW charged to customers == the sum the phones collected (' + dollars(collectedTotal) + ')',
   Number(charged), collectedTotal);
const owing = review.data && review.data.review && review.data.review.money &&
  review.data.review.money.customers_still_owing_cents;
eq('  and no customer is shown as still owing', Number(owing), 0);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
