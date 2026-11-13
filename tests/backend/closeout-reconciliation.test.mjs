/* BUSINESS TRUTH CONVERGES, AND ONLY FROM EVIDENCE (5.0H.81E, P0)
 *
 * Proves against a real server and database:
 *
 *   1. A COMPLETE event whose derived state never advanced (the stop PENDING,
 *      the order ASSIGNED — the shape an event written before the 5.0H.20
 *      one-batch fix can have) converges when TODAY loads: stop COMPLETE, order
 *      COMPLETED, one audit row each.
 *   2. It is idempotent: loading TODAY again changes nothing and writes no new
 *      audit rows, and no order, stop, payment, revenue line or event is created.
 *   3. A hand-recorded delivery closes its stop as well as its order, in one
 *      write, with source MANUAL_CONFIRMED, and the app's own completion is never
 *      recorded again by hand.
 *   4. A past day with open orders and no app evidence is ASKED about (one
 *      HISTORICAL_CLOSEOUT_NEEDED line for that date), never closed by inference.
 *
 * The broken state in (1) cannot be produced through the API, which is the
 * point of the one-batch fix, so it is written straight into the local D1 file
 * with sqlite3, the way event-atomicity.test.mjs does.
 *
 * FAKE DATA ONLY.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/closeout-reconciliation.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — ' + (health !== 200 ? 'no dev server on ' + API : 'no local D1 file under ' + D1_ROOT));
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8107, count: 1 });
const stamp = String(Date.now()).slice(-6);

const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Recon Driver ' + stamp, phone: '(555) 088-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data && drv.data.driver_id, TOKEN = drv.data && drv.data.device_token;
await req('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
  evidence_note: 'Reconciliation fixture. Not a real measurement.' } });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const orders = [];
for (let i = 0; i < 2; i++) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', submission_id: 'recon-' + stamp + '-' + i,
    customer_name: 'ZZ Recon Cust ' + i + ' ' + stamp, phone: '(555) 089-' + i + stamp.slice(-3),
    address: (i + 1) + ' Recon Way, Cumming', service: 'STACKED', requested_date: DAY,
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  orders.push(o.data && o.data.order_id);
  await req('/api/operator/assign', { body: { order_id: o.data && o.data.order_id, driver_id: DRIVER, date: DAY } });
}
ok('a driver with a phone and two orders exist', !!TOKEN && orders.filter(Boolean).length === 2);

const plan = await req('/api/operator/plan?date=' + DAY);
const ap = await req('/api/operator/plan', { body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
  server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
  plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'recon-' + stamp,
  assignments: plan.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved', ap.status, 200);
const cur = await req('/api/driver/route/current?date=' + DAY, { token: TOKEN });
const stopOf = new Map(((cur.data && cur.data.stops) || []).map((s) => [s.order_id, s.stop_id]));
const [O1, O2] = orders, S1 = stopOf.get(O1), S2 = stopOf.get(O2);
ok('the phone has both stops', !!S1 && !!S2, [...stopOf.entries()]);

console.log('\n== a completion whose derived state never advanced ==');
const done = await req('/api/driver/events', { token: TOKEN, body: {
  event_id: randomUUID(), route_stop_id: S1, event_type: 'COMPLETE', payload: {},
  client_created_at: new Date().toISOString() } });
ok('the driver completes stop 1', done.status < 300, done.data);
sql(`UPDATE route_stops SET status = 'PENDING' WHERE id = ${lit(S1)}; UPDATE orders SET order_status = 'ASSIGNED' WHERE id = ${lit(O1)};`);
eq('the fixture reproduces the lost derived state',
  sql(`SELECT s.status || '/' || o.order_status FROM route_stops s JOIN orders o ON o.id = s.order_id WHERE s.id = ${lit(S1)}`), 'PENDING/ASSIGNED');

const counts = () => sql(`SELECT (SELECT COUNT(*) FROM orders) || ',' || (SELECT COUNT(*) FROM route_stops) || ',' ||
  (SELECT COUNT(*) FROM revenue_entries) || ',' || (SELECT COUNT(*) FROM payment_status) || ',' || (SELECT COUNT(*) FROM completion_events)`);

console.log('\n== a delivery confirmed by hand ==');
const byHandInApp = await req('/api/operator/manual-day', { body: {
  date: DAY, reason: 'Reconciliation fixture', deliveries: [{ order_id: O1, delivered: true, payment_state: 'UNKNOWN' }] } });
eq('the app\'s own completion is not recorded again by hand',
  ((byHandInApp.data && byHandInApp.data.skipped) || []).map((s) => s.why), ['COMPLETED_IN_APP']);
const byHand = await req('/api/operator/manual-day', { body: {
  date: DAY, reason: 'Reconciliation fixture', deliveries: [{ order_id: O2, delivered: true, payment_state: 'UNKNOWN' }] } });
eq('the other delivery is recorded', byHand.data && byHand.data.recorded_count, 1);
eq('  closing its stop as well as its order',
  sql(`SELECT s.status || '/' || o.order_status FROM route_stops s JOIN orders o ON o.id = s.order_id WHERE s.id = ${lit(S2)}`), 'COMPLETE/COMPLETED');
eq('  with source MANUAL_CONFIRMED', sql(`SELECT source FROM past_deliveries WHERE order_id = ${lit(O2)}`), 'MANUAL_CONFIRMED');
eq('  and no completion event invented for it',
  sql(`SELECT COUNT(*) FROM completion_events WHERE route_stop_id = ${lit(S2)}`), '0');
/* 5.0H.82: a confirmed delivery is charged exactly once, and delivered is not paid. */
eq('  charged exactly once, keyed to the order, with nothing received and payment unknown',
  sql(`SELECT COUNT(*) || '/' || MAX(source_key = 'HSF-ORDER-' || order_id) || '/' || MAX(received_cents) || '/' || MAX(status)
         FROM revenue_entries WHERE order_id = ${lit(O2)} AND status <> 'VOID'`), '1/1/0/PAYMENT_UNKNOWN');

console.log('\n== TODAY converges what the evidence proves ==');
const before = counts();
const reconAudits = () => sql(`SELECT COUNT(*) FROM audit_log WHERE action LIKE 'RECONCILED_%' AND entity_id IN (${lit(S1)}, ${lit(O1)})`);
const t1 = await req('/api/operator/today');
eq('TODAY loads', t1.status, 200);
eq('the stop is COMPLETE and the order COMPLETED',
  sql(`SELECT s.status || '/' || o.order_status FROM route_stops s JOIN orders o ON o.id = s.order_id WHERE s.id = ${lit(S1)}`), 'COMPLETE/COMPLETED');
eq('  with one audit row each', reconAudits(), '2');
const t2 = await req('/api/operator/today');
eq('loading TODAY again changes nothing', reconAudits(), '2');
eq('  and nothing was created: orders, stops, revenue, payments, events', counts(), before);
ok('  TODAY still loads', t2.status === 200);

console.log('\n== a past day HSF has no evidence for is asked about, not closed ==');
const past = new Date(Date.UTC(2003, 0, 4) + (Number(stamp) % 400) * 7 * 86400000).toISOString().slice(0, 10);
const old = await req('/api/operator/orders', { body: {
  source_type: 'MANUAL', submission_id: 'recon-past-' + stamp, customer_name: 'ZZ Recon Past ' + stamp,
  phone: '(555) 090-' + stamp.slice(-4), address: '9 Recon Way, Cumming', service: 'STACKED',
  requested_date: past, items: [{ package: 'JUNIOR', quantity: 1 }] } });
const OLD = old.data && old.data.order_id;
ok('a past-dated open order exists', !!OLD, old.status);
/* Never on a route: a stale record, not a delivery HSF planned. */
const stale = await req('/api/operator/orders', { body: {
  source_type: 'MANUAL', submission_id: 'recon-stale-' + stamp, customer_name: 'ZZ Recon Stale ' + stamp,
  phone: '(555) 091-' + stamp.slice(-4), address: '10 Recon Way, Cumming', service: 'STACKED',
  requested_date: past, items: [{ package: 'JUNIOR', quantity: 1 }] } });
const STALE = stale.data && stale.data.order_id;
/* The past order HSF planned: it is on that day's route. */
const onRoute = await req('/api/operator/assign', { body: { order_id: OLD, driver_id: DRIVER, date: past } });
eq('the past order is put on that day\'s route', onRoute.status, 200);
const statusBeforeToday = sql(`SELECT order_status FROM orders WHERE id = ${lit(OLD)}`);
const t3 = await req('/api/operator/today');
/* Only the historical-closeout cards are inspected: the same orders legitimately
   appear on other TODAY cards (an unacknowledged order, for one). */
const historical = [];
(function collect(v) {
  if (Array.isArray(v)) { v.forEach(collect); return; }
  if (v && typeof v === 'object') {
    if (v.type === 'HISTORICAL_CLOSEOUT_NEEDED') historical.push(v);
    Object.values(v).forEach(collect);
  }
})(t3.data || {});
const idsOf = (c) => (c.order_ids || (c.extra && c.extra.order_ids) || []);
const forPast = historical.filter((c) => idsOf(c).includes(OLD));
ok('TODAY raises HISTORICAL_CLOSEOUT_NEEDED for the planned past order',
  forPast.length >= 1 && forPast.every((c) => String(c.title || '').indexOf(past + ':') === 0),
  historical.map((c) => ({ title: c.title, ids: idsOf(c).length })));
ok('  an old order that never reached a route is not asked about',
  !!STALE && !historical.some((c) => idsOf(c).includes(STALE)), historical.map((c) => c.title));
const statusAfterToday = sql(`SELECT order_status FROM orders WHERE id = ${lit(OLD)}`);
ok('  and the order stays as it was, nothing inferred',
  statusAfterToday === statusBeforeToday && statusAfterToday !== 'COMPLETED', { before: statusBeforeToday, after: statusAfterToday });
ok('  the fixture\'s future day is not asked about',
  !historical.some((c) => String(c.title || '').indexOf(DAY + ':') === 0), historical.map((c) => c.title));

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
