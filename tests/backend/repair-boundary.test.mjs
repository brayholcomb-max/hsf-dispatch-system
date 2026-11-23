/* P2R — WHAT A REPAIR MAY DO ON ITS OWN, AND WHAT WAITS FOR LYLE (2026-09-21).
 *
 * The owner's boundary:
 *   APPLIES BY ITSELF   same driver for every customer, same customers, no driver
 *                       added or removed, every promise kept.
 *   NEEDS LYLE          a customer changes driver, a driver joins or leaves, a
 *                       customer is added or dropped, HSF cannot place somebody,
 *                       or a promise cannot be kept.
 * Either way the repair is COMPUTED first, so approval never waits on it.
 *
 *   node tests/backend/repair-boundary.test.mjs     (integration half needs the dev server)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { classifyRepair, respectBarnWood, REPAIR_POLICY } from '../../functions/_lib/route-repair-auto.mjs';
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const plan = (...drivers) => drivers.map(([d, ids]) => ({ driver_id: d, stops: ids.map((o) => ({ order_id: o })) }));
const kinds = (r) => r.reasons.map((x) => x.kind).sort();

console.log('\n== the boundary, as pure rules ==');
eq('nothing changed', classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['a', 'b']]) }).verdict, 'NO_CHANGE');
{
  const r = classifyRepair({ before: plan(['d1', ['a', 'b', 'c']]), after: plan(['d1', ['c', 'a', 'b']]) });
  eq('same driver, same customers, new order: applies by itself', r.verdict, 'AUTO_APPLY');
  eq('  and says so', kinds(r), ['SAME_DRIVER_REORDER']);
}
{
  const r = classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['a', 'b']]), trigger: 'CAPACITY_MISS' });
  eq('a capacity miss with the same order still re-bands the loads', r.verdict, 'AUTO_APPLY');
  eq('  because the reload has to move', kinds(r), ['RELOAD_MOVED']);
}
{
  const r = classifyRepair({ before: plan(['d1', ['a', 'b']], ['d2', ['c']]), after: plan(['d1', ['a']], ['d2', ['c', 'b']]) });
  eq('a customer moving between drivers waits for Lyle', r.verdict, 'NEEDS_APPROVAL');
  eq('  for exactly that reason', kinds(r), ['CHANGES_DRIVER']);
}
{
  const r = classifyRepair({ before: plan(['d1', ['a']]), after: plan(['d1', ['a', 'z']]) });
  eq('a new customer is a new commitment', kinds(r), ['NEW_COMMITMENT']);
}
{
  const r = classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['a']]) });
  eq('a dropped customer', kinds(r), ['CUSTOMER_DROPPED']);
}
{
  const r = classifyRepair({ before: plan(['d1', ['a', 'b']]), after: plan(['d1', ['a']], ['d9', ['b']]) });
  ok('a driver joining the day needs Lyle', r.verdict === 'NEEDS_APPROVAL' && kinds(r).includes('DRIVER_ADDED'), kinds(r));
}
{
  const r = classifyRepair({ before: plan(['d1', ['a']], ['d2', ['b']]), after: plan(['d1', ['a', 'b']]) });
  ok('a driver leaving the day needs Lyle', r.verdict === 'NEEDS_APPROVAL' && kinds(r).includes('DRIVER_REMOVED'), kinds(r));
}
{
  const r = classifyRepair({ before: plan(['d1', ['a']]), after: plan(['d1', ['a']]),
    refused: [{ order_id: 'z', customer_name: 'Zed', why: 'nobody can reach them in their window' }] });
  eq('somebody HSF cannot place is never applied around', r.verdict, 'NEEDS_APPROVAL');
  ok('  and the reason names them', /Zed/.test(r.reasons[0].what), r.reasons[0]);
}
ok('the thresholds live in one place', REPAIR_POLICY.DEVIATION_MIN > 0 && REPAIR_POLICY.COALESCE_SECONDS > 0, REPAIR_POLICY);

console.log('\n== wood still at the barn goes after wood on the truck ==');
{
  const out = respectBarnWood(plan(['d1', ['a', 'b', 'c']]), [{ loaded: ['b', 'c'], left_behind: ['a'] }]);
  eq('the customer whose wood stayed behind moves after the ones aboard', out[0].stops.map((s) => s.order_id), ['b', 'c', 'a']);
  eq('  sequence numbers follow', out[0].stops.map((s) => s.stop_sequence), [1, 2, 3]);
  const kept = respectBarnWood(plan(['d1', ['b', 'c', 'a']]), [{ loaded: ['b', 'c'], left_behind: ['a'] }]);
  eq('already right is left alone', kept[0].stops.map((s) => s.order_id), ['b', 'c', 'a']);
  const other = respectBarnWood(plan(['d2', ['x', 'y']]), [{ loaded: ['b'], left_behind: ['a'] }]);
  eq('another driver is never touched', other[0].stops.map((s) => s.order_id), ['x', 'y']);
  const fixed = respectBarnWood([{ driver_id: 'd1', stops: [{ order_id: 'a', fixed: true }, { order_id: 'b' }] }],
    [{ loaded: ['b'], left_behind: ['a'] }]);
  eq('a stop that already happened never moves', fixed[0].stops.map((s) => s.order_id), ['a', 'b']);
  const stays = classifyRepair({ before: plan(['d1', ['a', 'b', 'c']]), after: out, trigger: 'CAPACITY_MISS' });
  eq('and that reorder is one the owner lets apply on its own', stays.verdict, 'AUTO_APPLY');
}

/* ------------------------------------------------------------ integration */
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const up = (await call('/api/health').catch(() => ({ status: 0 }))).status === 200;
if (!up) {
  console.log('\n(integration half NOT RUN — no dev server)');
} else {
  console.log('\n== a driver withdraws from a sent day: the repair is ready, and waits ==');
  const stamp = Date.now();
  const tail = String(stamp).slice(-4);
  const [date] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9104, count: 1 });
  let ph = 0; const phone = () => '(555) 6' + String(10 + (++ph)).slice(-2) + '-' + tail;
  const mk = async (name) => { const m = await call('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: phone(), training_status: 'READY', driver_tier: 1, issue_device: true } });
    return { id: m.data.driver_id, token: m.data.device_token }; };
  const d1 = await mk('ZZ Stay'); const d2 = await mk('ZZ Leave');
  for (const d of [d1, d2]) {
    await giveTruck(call, d.id, { capacity_juniors: 4, evidence_note: 'Test fixture. Not a real measurement.' });
    await call('/api/operator/availability', { body: { date, driver_id: d.id, response: 'YES' } });
  }
  const orderIds = [];
  for (const label of ['W1', 'W2']) {
    const r = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'wd-' + stamp + label,
      customer_name: 'ZZ Wd ' + label + ' ' + stamp, phone: phone(), address: label + ' Wd Rd', service: 'STACKED',
      requested_date: date, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    orderIds.push(r.data.order_id);
  }
  /* One customer pinned to each driver, so the day really has two routes. */
  await call('/api/operator/route-pins', { body: { date, action: 'ASSIGN', order_id: orderIds[0], driver_id: d1.id, write_key: 'pin1-' + stamp } });
  await call('/api/operator/route-pins', { body: { date, action: 'ASSIGN', order_id: orderIds[1], driver_id: d2.id, write_key: 'pin2-' + stamp } });
  const offered = await call('/api/operator/plan?date=' + date);
  const sent = await call('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL',
    plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'wd-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('a two-driver day is sent', sent.status === 200, sent.data);
  const routesBefore = ((await call('/api/operator/routes?date=' + date)).data.routes || [])
    .map((r) => [r.driver_id, r.version]).sort();
  ok('  with two routes', routesBefore.length === 2, routesBefore);

  /* The second driver can no longer come. */
  const wd = await call('/api/operator/availability', { body: { date, driver_id: d2.id, response: 'NO' } });
  ok('the withdrawal is recorded', wd.status === 200, wd.data);
  /* The repair runs in the background; give it a moment and read what it decided. */
  let attempt = null;
  for (let i = 0; i < 40 && !attempt; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const today = await call('/api/operator/today?date=' + date);
    attempt = (today.data.needs_you || []).find((n) => n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' &&
      n.entity_id === date) || null;
    /* A CARD PAST TODAY'S CAP (move-stop-1 gate, 11/22 evening: the gate's shared database held 142 actionable cards and
       TODAY shows 40, so this card was cut and the suite read it as missing). The card is the open obligation row (its
       summary and detail are what the card says), so when TODAY is over its cap the row is read from the export. */
    if (!attempt && Number(today.data.needs_more) > 0) {
      const rows = ((await call('/api/operator/export?entity=operator_obligations')).data || {}).rows || [];
      const r = rows.find((x) => x.type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && x.entity_id === date && !x.completed_at);
      attempt = r ? { obligation_type: r.type, entity_id: r.entity_id, summary: r.summary, detail: r.detail } : null;
    }
  }
  ok('a card says a new plan is ready and needs Lyle', !!attempt, attempt);
  ok('  in the P1 card shape: what, why, blocking, action', attempt &&
     /What happened/.test(attempt.detail) && /Blocking: yes/.test(attempt.detail) && /Action:/.test(attempt.detail),
     attempt && attempt.detail);
  const routesAfter = ((await call('/api/operator/routes?date=' + date)).data.routes || [])
    .map((r) => [r.driver_id, r.version]).sort();
  eq('  and NOTHING was applied to the drivers\\u2019 routes', JSON.stringify(routesAfter), JSON.stringify(routesBefore));
  const repair = await call('/api/operator/plan?date=' + date + '&replan=1');
  ok('the repair is already worked out when Lyle opens it', repair.data && repair.data.source === 'REPAIR' &&
     repair.data.server_plan_token, repair.data && repair.data.source);
  ok('  moving the withdrawn driver\\u2019s customer to the driver who is still coming',
     (repair.data.plan.assignments || []).some((a) => a.driver_id === d1.id &&
       a.stops.some((s) => s.order_id === orderIds[1])),
     (repair.data.plan.assignments || []).map((a) => [a.driver_id, a.stops.map((s) => s.order_id)]));

  /* Lyle sends it. The card was a question; once answered it must not stay on TODAY. */
  const approved = await call('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL',
    plan_id: repair.data.plan_id, server_plan_token: repair.data.server_plan_token,
    input_hash: repair.data.input_hash, plan_fingerprint: repair.data.plan_fingerprint,
    idempotency_key: 'wd-fix-' + stamp, assignments: repair.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('Lyle sends the repaired day', approved.status === 200, approved.data);
  const after = await call('/api/operator/today?date=' + date);
  ok('  and the card is gone', !(after.data.needs_you || []).some((n) =>
    n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && n.entity_id === date),
    (after.data.needs_you || []).filter((n) => n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL'));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
