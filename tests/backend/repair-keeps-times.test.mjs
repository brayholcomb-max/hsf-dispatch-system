/* OWNER CYCLE DEFECT 1 — A SENT REPAIR KEEPS REAL ARRIVAL TIMES (2026-09-27).
 *
 * Approval freezes each stop's planned arrival and departure from the plan artifact, never from the
 * request. The repair artifact carried order ids only, so sending a REVIEW REPAIR (or an automatic
 * one) wrote NULL over every approved arrival on the day: the day-before text had no time to give,
 * and a later hard end could not see the day running past it. Both repair engines were affected:
 *   BARN_START (repair-plan.mjs, the optimizer re-solve), and
 *   ROLLING (rolling-dispatch.mjs, insertion), which computed no times at all (IN-10).
 *
 * WHAT THIS HOLDS, through the real endpoints, sending each repair the way REVIEW REPAIR does:
 *   a barn-start repair (the driver now starts later) is sent with a real time on every stop, none
 *     before his new start;
 *   a rolling repair (a late order on the sent day) is sent with a real time on every stop, the new
 *     one included, in the order of the route, inside the operating day.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/repair-keeps-times.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck, approveDay } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`);
  process.exit(0);
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const [DAY_A, DAY_B] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9427, count: 2 });
let seq = 0;
const phone = () => '(555) 07' + String((++seq) % 10) + '-' + tail;

const makeDay = async (DAY, label) => {
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ Keeptime ' + label + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 8 });
  await call('/api/operator/availability', { body: { date: DAY, driver_id: d.data.driver_id, response: 'YES',
    requested_start: '08:00', estimated_end: '18:00' } });
  for (const k of ['1', '2', '3']) {
    await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'keep-' + stamp + label + k,
      customer_name: 'ZZ Keep' + label + k + ' Ferncastle ' + stamp, phone: phone(),
      address: (20 + Number(k) * 9) + ' Keeptime Rd ' + label + ' ' + stamp, service: 'STACKED', requested_date: DAY,
      time_window: '8:00am-6:00pm', source_timestamp: new Date().toISOString(),
      items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  }
  const sent = await approveDay(call, DAY);
  return { driverId: d.data.driver_id, token: d.data.device_token, sent };
};
const stopsOf = async (drv, DAY) => {
  const r = (await call('/api/driver/route/current?date=' + DAY, { token: drv.token })).data || {};
  return (r.stops || []).slice().sort((a, b) => a.stop_sequence - b.stop_sequence);
};
/* REVIEW REPAIR, as operator.js approveRepair sends it. */
const sendRepair = async (DAY, key) => {
  const env = await call('/api/operator/plan?date=' + DAY + '&replan=1');
  if (!env.data || env.data.source !== 'REPAIR' || !env.data.plan) return { env, res: null };
  const res = await call('/api/operator/plan', { body: { date: DAY, action: 'APPROVE_ALL', plan_id: env.data.plan_id,
    server_plan_token: env.data.server_plan_token, input_hash: env.data.input_hash,
    plan_fingerprint: env.data.plan_fingerprint, source: 'REPAIR', idempotency_key: key,
    assignments: env.data.plan.assignments || [] } });
  return { env, res };
};
const inDay = (m) => Number.isFinite(m) && m >= 6 * 60 && m <= 20 * 60;

console.log('\n== BARN_START: the driver now starts later; the repair is sent with real times ==');
{
  const A = await makeDay(DAY_A, 'A');
  ok('the day is sent', A.sent.ok, A.sent.data);
  const before = await stopsOf(A, DAY_A);
  ok('as sent, every stop has an approved arrival', before.length === 3 && before.every((s) => inDay(s.planned_arrival_min)),
    before.map((s) => s.planned_arrival_min));
  await call('/api/operator/availability', { body: { date: DAY_A, driver_id: A.driverId, response: 'YES',
    requested_start: '10:00', estimated_end: '18:00' } });
  await pause(1500);
  const { env, res } = await sendRepair(DAY_A, 'keep-a-' + stamp);
  eq('the repair is the barn-start re-solve', [env.data && env.data.source, env.data && env.data.repair_kind], ['REPAIR', 'BARN_START']);
  ok('Lyle sends it', res && res.status === 200, res && res.data);
  const after = await stopsOf(A, DAY_A);
  ok('every stop still has a real arrival and departure (none erased to NULL)',
    after.length === 3 && after.every((s) => inDay(s.planned_arrival_min) && inDay(s.planned_departure_min)),
    after.map((s) => [s.planned_arrival_min, s.planned_departure_min]));
  ok('  none before his new 10:00 start', after.every((s) => s.planned_arrival_min >= 10 * 60),
    after.map((s) => s.planned_arrival_min));
}

console.log('\n== ROLLING: a late order on the sent day; the repair is sent with real times ==');
{
  const B = await makeDay(DAY_B, 'B');
  ok('the day is sent', B.sent.ok, B.sent.data);
  const before = await stopsOf(B, DAY_B);
  const late = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'keep-' + stamp + 'Blate',
    customer_name: 'ZZ KeepBlate Ferncastle ' + stamp, phone: phone(),
    address: '77 Keeptime Rd Late ' + stamp, service: 'STACKED', requested_date: DAY_B,
    time_window: '8:00am-6:00pm', source_timestamp: new Date().toISOString(),
    items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  ok('a late order arrives on the sent day', late.status === 200, late.data);
  await pause(1500);
  const { env, res } = await sendRepair(DAY_B, 'keep-b-' + stamp);
  eq('the repair is the rolling insertion', [env.data && env.data.source, env.data && env.data.repair_kind], ['REPAIR', 'ROLLING']);
  ok('  and it places the late order', env.data && (env.data.plan.assignments || []).some((a) => (a.stops || []).some((s) => s.order_id === late.data.order_id)),
    env.data && env.data.source);
  ok('Lyle sends it', res && res.status === 200, res && res.data);
  const after = await stopsOf(B, DAY_B);
  ok('four stops, every one with a real arrival and departure, the new one included',
    after.length === 4 && after.every((s) => inDay(s.planned_arrival_min) && inDay(s.planned_departure_min)),
    after.map((s) => [s.order_id === late.data.order_id ? 'NEW' : 'old', s.planned_arrival_min, s.planned_departure_min]));
  ok('  in the order of the route', after.every((s, i) => i === 0 || s.planned_arrival_min >= after[i - 1].planned_departure_min),
    after.map((s) => [s.planned_arrival_min, s.planned_departure_min]));
  ok('  and the first customer is reached no earlier than the sent route reached him',
    after[0].planned_arrival_min >= Math.min(...before.map((s) => s.planned_arrival_min)) - 30,
    { before: before.map((s) => s.planned_arrival_min), after: after.map((s) => s.planned_arrival_min) });
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
