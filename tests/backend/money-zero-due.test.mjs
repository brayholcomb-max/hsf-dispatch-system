/* Regression: money that comes in against a stop whose price cannot be derived.

   A CUSTOM order has no price until the pieces are counted, so the amount due
   derives to $0.00. Before this test existed, verifying ANY electronic amount
   against such a stop was accepted as fully reconciled — real money in, nothing
   flagged for a human. It must land in NEEDS ACTION instead.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/money-zero-due.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const req = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.body ? 'POST' : (opts.method || 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();

/* 5.0H.4: the single-route approve endpoint is closed — it bypassed the
   stale-input check, the idempotency key, the protected-work check and the
   transaction. Manual arrangement is approved through the SAME whole-day
   service, with ?source=MANUAL. Tests do not get a bypass either. */
async function approveArrangedDay(req, date, token) {
  const q = (p, o) => req(p, token ? { ...(o || {}), token } : (o || {}));
  const plan = await q('/api/operator/plan?date=' + encodeURIComponent(date) + '&source=MANUAL');
  if (!plan.data || !plan.data.plan) return { status: plan.status, data: plan.data, approved: false };
  /* 5.0H.5: a driver with no recorded YES is now a hard stop — placing a stop on
     somebody is not them agreeing to work. These suites create their own
     drivers, so the honest fix is to record the answer they would have given,
     not to reach around the rule. */
  for (const a of (plan.data.plan.assignments || [])) {
    await q('/api/operator/availability', {
      method: 'POST',
      body: { date, driver_id: a.driver_id, response: 'YES',
              requested_start: '08:00', estimated_end: '15:00' }
    });
  }
  const fresh = await q('/api/operator/plan?date=' + encodeURIComponent(date) + '&source=MANUAL');
  const p2 = (fresh.data && fresh.data.plan) ? fresh : plan;
  const res = await q('/api/operator/plan', {
    method: 'POST',
    body: {
      date, action: 'APPROVE_ALL', source: 'MANUAL',
      plan_id: p2.data.plan_id,
      input_hash: p2.data.input_hash,
      plan_fingerprint: p2.data.plan_fingerprint,
      server_plan_token: p2.data.server_plan_token,
      idempotency_key: 'arranged_' + date + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      assignments: p2.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
      }))
    }
  });
  const route = (res.data && res.data.routes && res.data.routes[0]) || null;
  return { status: res.status, data: res.data, approved: res.status === 200,
           version: route && route.version };
}

/* Own delivery date, so no other suite's rows can be mistaken for this one's. */
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10537 });

const dv = await req('/api/operator/drivers', {
  body: { display_name: 'Zero Due Probe ' + stamp, training_status: 'READY', driver_tier: 1, issue_device: true }
});
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await req('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
  driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
const driverId = dv.data.driver_id;
const driverToken = dv.data.device_token;

await req('/api/operator/orders', {
  body: {
    source_key: 'zd-' + stamp, customer_name: 'Fake Uncounted ' + stamp,
    phone: '(555) 099-' + String(stamp).slice(-4), address: stamp + ' Uncounted Ln',
    package: 'CUSTOM', service: 'STACKED', requested_date: day,
    source_timestamp: new Date().toISOString()
  }
});

/* THE ROUTE IS BUILT EXPLICITLY, NOT THROUGH THE OPTIMIZER.

   This used to open availability, run the planner, approve everything and then
   read routes[0]. Every one of those steps could legitimately put this order on
   a DIFFERENT driver's route — the planner is allowed to choose — and then the
   probe's own driver token could not complete the stop, and the suite failed
   with "could not set up" for a reason that had nothing to do with money. What
   this test needs is one completed CUSTOM delivery it fully controls. The
   planner has its own suite. */
const custName = 'Fake Uncounted ' + stamp;
const myOrder = (await req('/api/operator/orders')).data.orders
  .find((o) => o.customer_name === custName);
ok('the probe order exists', !!myOrder, { custName });
if (!myOrder) { console.log('\nFAILURES: could not set up'); process.exit(1); }

const route = await req('/api/operator/routes', { body: { route_date: day, driver_id: driverId } });
const routeId = route.data.route && route.data.route.id;
ok('a route exists for the probe driver', !!routeId);
if (!routeId) { console.log('\nFAILURES: could not set up'); process.exit(1); }

await req('/api/operator/routes/' + routeId + '/stops', { body: { order_id: myOrder.id, stop_sequence: 1 } });
await approveArrangedDay(req, day);

const detail = await req('/api/operator/routes/' + routeId);
const stop = detail.data.stops.find((s) => s.customer_name === custName);
ok('the uncounted CUSTOM stop is on the route', !!stop);
if (!stop) { console.log('\nFAILURES: could not set up'); process.exit(1); }

const driverEvent = (type, payload) => fetch(API + '/api/driver/events', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + driverToken, 'Content-Type': 'application/json' },
  body: JSON.stringify({ events: [{
    event_id: crypto.randomUUID(), route_stop_id: stop.id,
    event_type: type, payload, occurred_at: new Date().toISOString()
  }] })
});
await driverEvent('PAYMENT', { method: 'VENMO' });
await driverEvent('COMPLETE', {});

const before = await req('/api/operator/money?date=' + day);
const row = [...before.data.needs_action_now, ...before.data.reconciled]
  .find((r) => r.route_stop_id === stop.id);
ok('the stop appears on the money board', !!row);
eq('an uncounted CUSTOM stop derives to $0.00 due', row && row.due_cents, 0);
eq('and no amount is invented for it', row && row.verified_amount_cents, null);

await req('/api/operator/money', {
  body: { route_stop_id: stop.id, action: 'ELECTRONIC_VERIFIED', amount_cents: 25000 }
});
const after = await req('/api/operator/money?date=' + day);
const flagged = after.data.needs_action_now.find((r) => r.route_stop_id === stop.id);
const silent = after.data.reconciled.find((r) => r.route_stop_id === stop.id);

ok('money verified against an unknown amount due is flagged for a human', !!flagged,
  { reconciled_instead: !!silent });
ok('and the reason names the actual problem',
  !!flagged && /AMOUNT DUE UNKNOWN/.test(flagged.reason), flagged && flagged.reason);
ok('it is NOT silently marked reconciled', !silent);

console.log('\n' + (failures
  ? 'ZERO-DUE FAILURES: ' + failures
  : 'ZERO-DUE MONEY GUARD VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
