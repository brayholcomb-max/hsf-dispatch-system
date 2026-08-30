/* Demonstrates the whole point of Pass 5.0A, end to end, with FAKE data:

     website-style order → canonical order → operator assigns driver + position
       → approve → driver device syncs → stops appear with NO manual entry
       → driver reports a completion event → operator sees it

   Uses the real driver-sync adapter, so what is printed is exactly what the
   Driver app would hold in its stop list.

   Requires a local server:  npx wrangler pages dev --port 8788
     node scripts/demo-roundtrip.mjs */

import { configureSharedData, checkForAssignedRoute, applyRouteSync, planRouteSync }
  from '../sync/driver-sync.mjs';
import { createEventQueue, memoryStorage } from '../sync/event-queue.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const stamp = Date.now();

async function op(path, method = 'GET', body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bearer ' + OP, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(method + ' ' + path + ' → ' + res.status + ' ' + JSON.stringify(data));
  return data;
}
const line = (s) => console.log(s);
const rule = () => console.log('─'.repeat(72));

/* 1 — an order arrives the way a website submission would */
rule(); line('1. ORDER ARRIVES (source_type WEBSITE, fake data)');
const orderPayload = {
  source_type: 'WEBSITE', source_key: 'demo-' + stamp,
  customer_name: 'Fake Demo Customer', phone: '(555) 010-7788',
  address: '742 Demonstration Dr', package: 'SOPHOMORE', service: 'STACKED',
  expected_home: 'YES', review_status: 'ASK', time_window: 'MORNING',
  placement_access: 'Along the left side of the garage, on the concrete pad',
  time_commitment: 'before 11:00', source_timestamp: new Date().toISOString()
};
const imported = await op('/api/operator/orders', 'POST', orderPayload);
line('   decision: ' + imported.decision + '   canonical order: ' + imported.order_id);

/* the same customer double-submits the form */
const dupe = await op('/api/operator/orders', 'POST', { ...orderPayload, source_key: 'demo-again-' + stamp });
line('   customer submits again → ' + dupe.decision + ' (attached to ' + dupe.order_id + ')');
line('   ONE delivery is owed, not two.');

/* 2 — operator assigns it */
rule(); line('2. OPERATOR ASSIGNS THE ROUTE');
const drv = await op('/api/operator/drivers', 'POST', {
  display_name: 'Demo Driver ' + stamp, phone: '(555) 010-9100',
  training_status: 'READY', driver_tier: 1, issue_device: true
});
line('   driver: ' + drv.driver_id);
line('   device token issued once (stored only as a SHA-256 hash)');


/* 5.0H.5: the single-route approve endpoint is closed — it bypassed the
   stale-plan check, the server-held plan, the idempotency key, the
   protected-work check and the transaction. The demo approves the DAY through
   the same safe service the Operator uses. Scripts do not get a bypass. */
async function approveTheDay(op, date) {
  const plan = await op('/api/operator/plan?date=' + date + '&source=MANUAL', 'GET');
  if (!plan.plan) return { version: null, reason: plan.reason };
  const res = await op('/api/operator/plan', 'POST', {
    date, action: 'APPROVE_ALL', source: 'MANUAL',
    plan_id: plan.plan_id, input_hash: plan.input_hash,
    plan_fingerprint: plan.plan_fingerprint,
    server_plan_token: plan.server_plan_token,
    idempotency_key: 'demo_' + date + '_' + Date.now(),
    assignments: plan.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
    }))
  });
  const route = (res.routes && res.routes[0]) || null;
  return { version: route && route.version, res };
}

const routeDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const route = await op('/api/operator/routes', 'POST', { route_date: routeDate, driver_id: drv.driver_id });
await op('/api/operator/routes/' + route.route.id + '/stops', 'POST', {
  order_id: imported.order_id, stop_sequence: 1
});
const approved = await approveTheDay(op, routeDate);
line('   route ' + route.route.id + ' for ' + routeDate + ' → APPROVED v' + approved.version +
  ' (whole-day commit, server-held plan)');

/* 3 — the driver's phone syncs */
rule(); line('3. DRIVER PHONE SYNCS (feature flag enabled for this demo only)');
configureSharedData({ enabled: true, baseUrl: API, deviceToken: drv.device_token });

const localShift = { stops: [] };                       // a phone with nothing on it
const check = await checkForAssignedRoute(localShift);
if (!check.ok) { console.error('   sync failed: ' + JSON.stringify(check)); process.exit(1); }
line('   plan: ' + check.plan.action + ' (' + check.plan.add.length + ' stop(s) to install)');

const makeStop = () => ({ id: 'local_' + Math.random().toString(16).slice(2, 10), flow: {}, result: {}, status: 'PENDING' });
const applied = applyRouteSync(localShift, check.remote, check.plan, makeStop);
localShift.stops = applied.stops;
localShift.sharedRoute = applied.sharedRoute;

line('\n   WHAT THE DRIVER APP NOW HOLDS — typed by nobody:');
applied.stops.forEach((s, i) => {
  line('     stop ' + (i + 1) + ': ' + s.name);
  line('       address     ' + s.address);
  line('       package     ' + s.pkg + ' · ' + s.service);
  line('       amount due  $' + (s.amountDue || '(from standard)'));
  line('       expected    ' + s.expectedHome + '   review: ' + s.reviewStatus);
  line('       placement   ' + s.placement);
  line('       window      ' + s.windowPart + '   commitment: ' + s.timeCommit);
});

/* 4 — the operator changes the route mid-morning */
rule(); line('4. OPERATOR EDITS THE ROUTE AFTER THE DRIVER ALREADY SYNCED');
const second = await op('/api/operator/orders', 'POST', {
  source_type: 'PHONE', customer_name: 'Fake Late Addition', phone: '(555) 010-7799',
  address: '15 Added Later Ct', package: 'FRESHMAN', service: 'STACKED',
  expected_home: 'NO', review_status: 'ASK', placement_access: 'Side porch',
  source_timestamp: new Date().toISOString()
});
await op('/api/operator/routes/' + route.route.id + '/stops', 'POST', {
  order_id: second.order_id, stop_sequence: 2
});
const reapproved = await approveTheDay(op, routeDate);
line('   day re-approved as v' + reapproved.version);

/* the driver has already started stop 1 */
localShift.stops[0].flow.serviceStartedAt = Date.now();
line('   meanwhile the driver has STARTED stop 1');

const recheck = await checkForAssignedRoute(localShift);
line('   plan: ' + recheck.plan.action + '  ← surfaced, never applied silently');
line('     new stops to add      ' + recheck.plan.add.length);
line('     unstarted to refresh  ' + recheck.plan.update.length);
line('     protected (started)   ' + recheck.plan.protectedStops.length);

const applied2 = applyRouteSync(localShift, recheck.remote, recheck.plan, makeStop);
line('   after acceptance: ' + applied2.stops.length + ' stops, in-progress stop preserved: ' +
  (applied2.stops.some((s) => s.flow && s.flow.serviceStartedAt) ? 'YES' : 'NO'));

/* 5 — driver reports completion, offline-first */
rule(); line('5. DRIVER REPORTS COMPLETION (offline-first queue, idempotent)');
const queue = createEventQueue({
  storage: memoryStorage(), baseUrl: API, deviceToken: drv.device_token
});
const firstStop = applied2.stops.find((s) => s.sharedStopId);
queue.enqueue({
  route_stop_id: firstStop.sharedStopId, event_type: 'PAYMENT',
  payload: { method: 'CASH', verified_amount_cents: 10900 }
});
const completeEvent = queue.enqueue({
  route_stop_id: firstStop.sharedStopId, event_type: 'COMPLETE',
  payload: { review: 'ASKED', issue: 'NONE' }
});
line('   queued locally: ' + queue.size() + ' events');
const flush1 = await queue.flush();
line('   flush → sent ' + flush1.sent + ', remaining ' + flush1.remaining);

queue.enqueue(completeEvent);                 // simulate a retry after a crash
const flush2 = await queue.flush();
line('   retry of the same event → sent ' + flush2.sent + ', server deduped it (no double completion)');

/* 6 — the operator sees the result */
rule(); line('6. OPERATOR SEES COMPLETION AND MONEY WITHOUT ASKING ANYONE');
const detail = await op('/api/operator/routes/' + route.route.id);
detail.stops.forEach((s) => {
  line('   ' + s.stop_sequence + '. ' + s.customer_name.padEnd(22) +
    s.status.padEnd(10) +
    (s.payment_method ? s.payment_method + ' $' + ((s.verified_amount_cents || 0) / 100).toFixed(2) : 'no payment yet') +
    (s.reconciliation_status ? '  [' + s.reconciliation_status + ']' : ''));
});
rule();
line('ROUND TRIP COMPLETE — no stop was ever typed into the Driver app by hand.');
