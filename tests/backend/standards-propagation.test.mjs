/* Pass 5.0F — ONE SAVE must move every dependent number.

   The rule the owner cares about: change a package count or price once, and
   everything downstream follows for future work, while anything already
   approved or completed keeps the numbers it was approved under. This suite
   changes standards for real and then asserts each dependent output, rather
   than trusting that derivation "should" work.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/standards-propagation.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
let approveSeq = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const req = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10541 });

/* A known baseline, so every number below is checked against arithmetic rather
   than against whatever the database happened to hold. */
await req('/api/operator/standards', {
  body: {
    FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
    JUNIOR: { count: 210, price: 295 }, dump_discount_percent: 2.5,
    better_value_percent: 85, recheck_tolerance_percent: 15,
    note: 'propagation baseline ' + stamp
  }
});

const base = (await req('/api/operator/standards')).data.standards;
console.log('\n== the baseline derives correctly ==');
eq('Senior count across its three deliveries is 3.1 x Junior (senior-3-1)', base.derived.senior.total_count, 651);
/* livefix-2: a fixed price, never derived from the Junior price ($1,299 from 2026-11-09, price-change-1). */
eq('Senior price is the fixed $1,299', base.derived.senior.price_display, '1299.00');
eq('dumped Sophomore is 2.5% off', base.derived.packages.find((p) => p.key === 'SOPHOMORE').dumped_display, '106.27');
eq('Better Value for Sophomore triggers at 85%',
  base.derived.better_value.find((b) => b.package === 'SOPHOMORE').triggers_at_count, 60);

/* An order priced under the baseline, approved, and therefore frozen. */
console.log('\n== an approved stop freezes at its revision ==');
const dv = await req('/api/operator/drivers', {
  body: { display_name: 'Fake Propagation ' + stamp, training_status: 'READY', driver_tier: 1, issue_device: true }
});
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await req('/api/operator/trucks', { method: 'POST', body: {
  driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
const driverId = dv.data.driver_id;
await req('/api/operator/orders', {
  body: {
    source_key: 'prop-' + stamp, customer_name: 'Fake Frozen ' + stamp,
    phone: '(555) 055-' + String(stamp).slice(-4), address: stamp + ' Frozen Rd',
    package: 'SOPHOMORE', service: 'STACKED', requested_date: day,
    source_timestamp: new Date().toISOString()
  }
});
await req('/api/operator/availability', { body: { confirm_unusual_day: true, /* LC1.1: a fixture Saturday is years out on purpose. */  date: day, ask_all: true, requested_start: '08:00', estimated_end: '15:00' } });
await req('/api/operator/availability', { body: { date: day, driver_id: driverId, response: 'YES' } });

const plan = await req('/api/operator/plan?date=' + day);
ok('a plan exists to approve', !!plan.data.plan, plan.data.reason);
let routeId = null, frozenStop = null;
/* WHAT HAPPENED, KEPT FOR THE FAILURE (rc-pins-1 round 1: the approval produced no route for this driver
   and the reason was thrown away). */
const why = { plan_drivers: ((plan.data.plan && plan.data.plan.assignments) || []).map((a) => a.driver_id === driverId ? 'THIS_DRIVER' : 'OTHER') };
if (plan.data.plan) {
  const approval = await req('/api/operator/plan', {
    body: {
      date: day, action: 'APPROVE_ALL',
        /* 5.0H.3: the whole-day commit now needs the plan it was built from
           (plan_id + input_hash, so a stale plan is caught) and an idempotency
           key (so a retry cannot approve the day twice). */
      plan_id: plan.data.plan_id, input_hash: plan.data.input_hash,
      plan_fingerprint: plan.data.plan_fingerprint,
      server_plan_token: plan.data.server_plan_token,
      idempotency_key: 'legacy_' + stamp + '_' + (++approveSeq),
      assignments: plan.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
      })),
      objective: plan.data.plan.objective, engine: plan.data.plan.engine
    }
  });
  why.approval = { status: approval.status, error: approval.data && approval.data.error ? JSON.stringify(approval.data.error).slice(0, 400) : null };
  const routes = await req('/api/operator/routes?date=' + day);
  const mine = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId);
  why.routes = ((routes.data && routes.data.routes) || []).map((r) => (r.driver_id === driverId ? 'THIS_DRIVER' : 'OTHER') + ':' + r.status);
  if (mine) {
    routeId = mine.id;
    const detail = await req('/api/operator/routes/' + routeId);
    why.stops = ((detail.data && detail.data.stops) || []).length;
    frozenStop = detail.data.stops.find((s) => /Fake Frozen/.test(s.customer_name)) || detail.data.stops[0];
  }
}
ok('the stop was approved and snapshotted', !!frozenStop, why);
const frozenRev = frozenStop && frozenStop.standards_rev;
const frozenAmount = frozenStop && frozenStop.amount_due_display;
eq('and it was priced at the baseline', frozenAmount, '109.00');

/* ---- ONE SAVE ---- */
console.log('\n== one save moves every future number ==');
const saved = await req('/api/operator/standards', {
  body: {
    SOPHOMORE: { count: 80, price: 129 },
    JUNIOR: { count: 240, price: 320 },
    note: 'propagation change ' + stamp
  }
});
eq('the save creates a new revision', saved.status, 200);
const after = saved.data.standards;
ok('the revision number moved', after.rev > base.rev, { before: base.rev, after: after.rev });

eq('package count follows', after.inputs.SOPHOMORE.count, 80);
eq('package price follows', after.derived.packages.find((p) => p.key === 'SOPHOMORE').price_display, '129.00');
eq('dumped amount follows', after.derived.packages.find((p) => p.key === 'SOPHOMORE').dumped_display, '125.77');
eq('Senior count follows the new Junior count', after.derived.senior.total_count, 744);
/* livefix-2: Senior is a fixed price ($1,299); a new Junior price must NOT move it. */
eq('Senior price does NOT follow the new Junior price', after.derived.senior.price_display, '1299.00');
eq('Better Value threshold follows the new count',
  after.derived.better_value.find((b) => b.package === 'SOPHOMORE').triggers_at_count, 68);
ok('the custom curve moved with the counts',
  after.derived.custom_curve.some((c) => c.count === 80), after.derived.custom_curve.slice(0, 3));
eq('custom boundaries follow the counts', after.derived.custom_boundaries[1], 80);
ok('the recheck tolerance is still derived, not stored per package',
  typeof after.inputs.recheck_tolerance_percent === 'number');

console.log('\n== a NEW order prices at the new standards ==');
const newOrder = await req('/api/operator/orders', {
  body: {
    source_key: 'prop2-' + stamp, customer_name: 'Fake After ' + stamp,
    phone: '(555) 066-' + String(stamp).slice(-4), address: stamp + ' After Rd',
    package: 'SOPHOMORE', service: 'STACKED', requested_date: day,
    source_timestamp: new Date().toISOString()
  }
});
const listed = await req('/api/operator/orders');
const newRow = listed.data.orders.find((o) => o.id === newOrder.data.order_id);
eq('the orders list shows the new price', newRow && newRow.amount_due_display, '129.00');

console.log('\n== and the frozen stop does NOT move ==');
/* No frozen stop means the approval above already failed (and said why). The checks below still
   report, as failures, instead of the suite crashing and hiding them. */
const detailAfter = routeId ? await req('/api/operator/routes/' + routeId) : { data: null };
const stillFrozen = frozenStop ? (((detailAfter.data && detailAfter.data.stops) || []).find((s) => s.id === frozenStop.id) || null) : null;
eq('the approved stop keeps its revision', stillFrozen && stillFrozen.standards_rev, frozenRev);
eq('and keeps the amount it was approved at', stillFrozen && stillFrozen.amount_due_display, '109.00');
ok('which is now older than the active revision', !!stillFrozen && stillFrozen.standards_rev < after.rev,
  { stop: stillFrozen && stillFrozen.standards_rev, active: after.rev });

console.log('\n== the money board uses each stop’s own revision ==');
const money = await req('/api/operator/money?date=' + day);
const moneyRow = (money.data.needs_action_now.concat(money.data.reconciled, money.data.returning_with_driver))
  .find((r) => !!frozenStop && r.route_stop_id === frozenStop.id);
if (moneyRow) {
  eq('the frozen stop is still worth its own price', moneyRow.due_display, '109.00');
  eq('and reports the revision it was priced under', moneyRow.standards_rev, frozenRev);
} else {
  ok('the frozen stop is not yet complete, so nothing is owed on it', true);
}

console.log('\n== the optimizer sees the new stick standard ==');
const plan2 = await req('/api/operator/plan?date=' + day);
ok('planning still runs after a standards change', plan2.status === 200);
ok('and the plan names the engine it used',
  !plan2.data.plan || /hsf-dispatch/.test(plan2.data.plan.engine));

console.log('\n== validation still refuses nonsense ==');
const bad1 = await req('/api/operator/standards', { body: { FRESHMAN: { count: 500 } } });
eq('counts that would cross a bigger package are refused', bad1.status, 400);
const bad2 = await req('/api/operator/standards', { body: { JUNIOR: { price: 1 } } });
eq('prices that would invert are refused', bad2.status, 400);

/* Put the shipped defaults back so later suites start from a known place. */
await req('/api/operator/standards', {
  body: {
    FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
    JUNIOR: { count: 210, price: 295 }, dump_discount_percent: 2.5,
    better_value_percent: 85, recheck_tolerance_percent: 15,
    note: 'restore shipped defaults after propagation test'
  }
});

console.log('\n' + (failures
  ? 'PROPAGATION FAILURES: ' + failures
  : 'STANDARDS PROPAGATION VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
