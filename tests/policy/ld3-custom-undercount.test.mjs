/* LD-3 — A DRIVER'S COUNT BECOMES THE PRICE, WITH NOTHING BETWEEN THEM (2026-09-29)
 *
 * WRITTEN TO FAIL. This is the regression for a decision the owner has not
 * made yet. It lives in tests/policy/, outside the release gate's globs
 * (tests/backend, tests/browser), so LD-1 and LD-2 ship without it. Run it
 * with:
 *
 *     node scripts/run-targeted.mjs policy/ld3-custom-undercount
 *
 * THE CONCERN. A custom ("fill my space") stop is approved at an estimate. At
 * the door the driver's piece count is sent with DELIVERED / PAYMENT / COMPLETE
 * (or a later CORRECTION), and the server reprices the order from it on the
 * spot — orders.amount_due_cents, route_stops.finalized_amount_cents
 * (basis CORRECTION:driver-custom-count) and the revenue ledger line. There is
 * no comparison with the estimate, no approval, and no flag. A count of 20
 * against an estimate of 200 is a 90% discount nobody sees: the collection
 * matches the new price, so not even PAYMENT_MISMATCH fires.
 *
 * THE CODE PATH (at 9d3a70c + LD-1/LD-2; events.js is untouched by either):
 *   app.js 'custom-final' (~9503)      sets flow.customFinal — no check against
 *                                       the estimate (materiallyOff/RECHECK_TOLERANCE
 *                                       at ~5408 is applied to packages only)
 *   app.js maybeRecordDelivered /
 *     paymentMilestonePayload / COMPLETE custom_pieces: stopTotalPieces(s)
 *   functions/api/driver/events.js
 *     :290-322  PAYMENT is judged against the COUNTED price, so a collection
 *               that matches the undercount opens no PAYMENT_MISMATCH
 *     :325-361  DELIVERED|COMPLETE|CORRECTION with custom_pieces on a CUSTOM
 *               order: priceStop(count) -> UPDATE orders.amount_due_cents (:341),
 *               route_stops.finalized_amount_cents 'CORRECTION:driver-custom-count'
 *               (:352-358), repricedCents (:350)
 *     :425      the COMPLETE ledger line books repricedCents
 *
 * WHAT THIS ASSERTS is policy-neutral: whichever way the owner decides (the
 * customer accepts the price before unloading, the price is finalized after
 * the counted delivery, or something else), a count far below the estimate
 * must never change the price INVISIBLY. Either the price did not move, or
 * something a person reads says it moved. A count close to the estimate must
 * stay quiet — that is the control, and it passes today.
 *
 * Synthetic ZZ customers, invented streets, 555 numbers only. */

import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';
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
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9559, count: 1 });
const ESTIMATE = 200;

const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Undercount Driver ' + stamp,
  phone: '(555) 018-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRV = drv.data && drv.data.driver_id, DTOK = drv.data && drv.data.device_token;
await giveTruck(call, DRV, { capacity_juniors: 4 });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DRV, response: 'YES' } });

const mk = async (tag, n) => (await req('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'ld3-' + tag + '-' + stamp,
  customer_name: 'ZZ Undercount ' + stamp + ' ' + tag, phone: '(555) 019-' + String(1000 + n),
  address: (60 + n) + ' Zzundercount Bend, Cumming', service: 'STACKED',
  requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
  items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }] } })).data.order_id;
const FAR = await mk('Farunder', 1);
const NEAR = await mk('Nearcount', 2);
const ap = await approveDay(call, DAY);
ok('the day with two ' + ESTIMATE + '-piece custom estimates approves', ap.ok, { status: ap.status, data: ap.data });

const cur = await req('/api/driver/route/current?date=' + DAY, { token: DTOK });
const stopOf = (orderId) => ((cur.data && cur.data.stops) || []).find((s) => s.order_id === orderId);
const priceOf = async (pieces) => {
  const p = await req('/api/operator/price', { body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service: 'STACKED' } });
  return Number(p.data && (p.data.amount_due_cents ?? (p.data.pricing && p.data.pricing.amount_due_cents)));
};

/* Exactly what the phone sends for a counted custom stop (app.js). */
async function deliverCounted(orderId, pieces, tag) {
  const stop = stopOf(orderId);
  const counted = await priceOf(pieces);
  const ev = (type, payload) => ({ event_id: 'ld3_' + tag + '_' + type + '_' + stamp, route_stop_id: stop.stop_id,
    event_type: type, client_created_at: new Date().toISOString(), payload });
  const r = await req('/api/driver/events', { token: DTOK, body: { events: [
    ev('DELIVERED', { pieces, pkg: 'Custom order', service: 'STACKED', custom_pieces: pieces }),
    ev('PAYMENT', { method: 'CASH', verified_amount_cents: counted, tip_cents: 0, due_cents: counted, custom_pieces: pieces }),
    ev('COMPLETE', { pkg: 'Custom order', service: 'STACKED', pieces, custom_pieces: pieces, issue: 'NONE' })
  ] } });
  return { stop, counted, status: r.status };
}
const facts = (stopId) => ({
  finalized: Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(stopId)}`)),
  basis: sql(`SELECT COALESCE(finalized_basis,'') FROM route_stops WHERE id = ${lit(stopId)}`),
  ledger: Number(sql(`SELECT COALESCE(SUM(amount_cents),0) FROM revenue_entries WHERE route_stop_id = ${lit(stopId)} AND status <> 'VOID'`)),
  /* Anything open for a person about this stop that is not a payment
     disagreement. A guard, whatever it ends up called, would show here. */
  flags: sql(`SELECT COALESCE(group_concat(type), '') FROM exceptions WHERE route_stop_id = ${lit(stopId)} AND resolved = 0
                AND type NOT IN ('PAYMENT_MISMATCH', 'PAYMENT_UNVERIFIED')`)
});

console.log('\n== the driver counts 20 against an estimate of ' + ESTIMATE + ' ==');
const farStop = stopOf(FAR);
const estimateCents = Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(farStop && farStop.stop_id)}`));
ok('the approved estimate is on the stop ($' + (estimateCents / 100).toFixed(2) + ')', estimateCents > 0, estimateCents);
const far = await deliverCounted(FAR, 20, 'far');
ok('the phone\'s events were accepted', far.status === 200, far.status);
const f = facts(far.stop.stop_id);
console.log('  observed: estimate $' + (estimateCents / 100).toFixed(2) + ' -> finalized $' + (f.finalized / 100).toFixed(2) +
  ' (' + f.basis + '), ledger $' + (f.ledger / 100).toFixed(2) + ', open flags: [' + f.flags + ']');
ok('(context) the count reached the server and repriced the stop', f.basis === 'CORRECTION:driver-custom-count', f);

/* THE LD-3 ASSERTIONS. Both fail on the current code. */
ok('a count 90% below the estimate does not change the price INVISIBLY (price held, or a person is told)',
   f.finalized === estimateCents || f.flags !== '', f);
ok('an auditable flag for Lyle names this stop\'s deviation from the estimate', f.flags !== '', f);

console.log('\n== the control: a count within 5% of the estimate stays quiet ==');
const near = await deliverCounted(NEAR, 195, 'near');
const n = facts(near.stop.stop_id);
ok('(control) a near count is priced by the count', n.finalized === near.counted && n.ledger === near.counted, n);
ok('(control) and raises no flag — a guard must not cry wolf', n.flags === '', n);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
