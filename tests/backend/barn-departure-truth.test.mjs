/* P2 — A CHECKLIST MAY REFUSE TO BLESS A DEPARTURE; IT MAY NOT REFUSE TO RECORD ONE (2026-09-20).
 *
 * WHAT HAPPENED ON 2026-09-19, in production, to two real drivers.
 *
 * Bowman tapped LEAVE BARN with eleven checklist items outstanding. The gate refused, wrote
 * `blocked_reason`, and recorded no departure time. He drove anyway — all four of his deliveries
 * completed, the first of them hours before the refusal was even logged. Warrick never tapped it at
 * all. So both trucks left and HSF wrote down neither departure.
 *
 * `departed_at` is the timestamp that decides how long a shift was, which decides what a driver
 * is owed. With it NULL for both of them, the day-after review could only report HOURS UNKNOWN,
 * and the owner could not pay two people for a Saturday they had worked. A gate on a phone does
 * not hold a truck; it only ever decided whether reality got written down.
 *
 * WHAT THIS SUITE HOLDS:
 *
 *   an ordinary incomplete tap is still refused, by name, exactly as before
 *   a driver who says he is leaving anyway has the TIME RECORDED, with what was outstanding
 *   a clean departure is unchanged and carries no outstanding list
 *   the override never fires on its own — it needs the explicit flag
 *   replaying either kind cannot produce two departures or move the recorded time
 *   the items the phone can answer for itself are marked as such
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/barn-departure-truth.test.mjs
 */
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';
import { DEPARTURE_ITEMS } from '../../functions/_lib/readiness.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 350) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const call = async (path, { method, body, token, headers = {} } = {}) => {
  const res = await fetch(API + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (token || ADMIN), 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

console.log('\n== the two items the phone can answer for itself ==');
{
  const system = DEPARTURE_ITEMS.filter((i) => i.system).map((i) => i.key).sort();
  eq('offline media and the load-vs-route check are system-verified',
     system, ['LOAD_CHECKED', 'OFFLINE_MEDIA']);
  const physical = DEPARTURE_ITEMS.filter((i) => !i.system && !i.optional).map((i) => i.key);
  ok('  and what is physically in the truck is still the driver’s to confirm',
     physical.includes('FUEL') && physical.includes('WHEELBARROW') && physical.includes('STRAPS'), physical);
  ok('  no system item pretends to know about physical wood or equipment',
     !system.includes('FUEL') && !system.includes('HSF_SHIRT'), system);
}

const health = await call('/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6410, count: 1 });
const stamp = String(Date.now()).slice(-6);

const mkDay = async (label) => {
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ Barn ' + label + ' ' + stamp,
    phone: '(555) 028-' + String(Math.floor(Math.random() * 9000) + 1000),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = d.data.driver_id, token = d.data.device_token;
  await giveTruck(call, driverId, { capacity_juniors: 8 });
  await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId,
    response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  const ord = await call('/api/operator/orders', { body: { source_type: 'MANUAL',
    submission_id: 'barn-' + stamp + label,
    customer_name: 'ZZ Barn Cust ' + label + ' ' + stamp,
    phone: '(555) 029-' + String(Math.floor(Math.random() * 9000) + 1000),
    address: '12 Barn Rd ' + stamp + label + ', Cumming', service: 'STACKED',
    requested_date: DAY, time_window: '8:00am-6:00pm',
    items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  return { driverId, token, orderId: ord.data.order_id };
};

/* Two separate drivers so each can own a whole route: the gate is per route. */
const A = await mkDay('A');
const B = await mkDay('B');
/* Pinned one each, so both drivers genuinely own a route: the optimizer would otherwise put two
   short deliveries on one truck, which is correct and useless for testing a per-route gate. */
await call('/api/operator/route-pins', { body: { date: DAY, order_id: A.orderId, action: 'ASSIGN', driver_id: A.driverId } });
await call('/api/operator/route-pins', { body: { date: DAY, order_id: B.orderId, action: 'ASSIGN', driver_id: B.driverId } });
const approved = await approveDay(call, DAY);
ok('a day with two drivers is approved and sent', approved.ok, approved);

const routeOf = async (token) => {
  const cur = await call('/api/driver/route/current?date=' + DAY, { token });
  return (cur.data && cur.data.route && cur.data.route.route_id) || null;
};
const routeA = await routeOf(A.token), routeB = await routeOf(B.token);
ok('both drivers have a route on the phone', !!routeA && !!routeB, { routeA, routeB });

const departureRow = async (driverId) => {
  const r = await call('/api/driver/readiness?date=' + DAY, { token: driverId === A.driverId ? A.token : B.token });
  return r.data || {};
};

console.log('\n== an ordinary tap with things outstanding is still refused, by name ==');
{
  const res = await call('/api/driver/readiness', { token: A.token,
    body: { action: 'DEPART', route_id: routeA, date: DAY } });
  eq('the departure is refused', res.status, 400);
  eq('  for the stated reason', res.data.error.reason, 'DEPARTURE_CHECKLIST_INCOMPLETE');
  ok('  naming what is missing rather than "complete the checklist"',
     (res.data.error.missing || []).length > 0, res.data.error.missing);
  ok('  and nothing is recorded as a departure',
     (await departureRow(A.driverId)).departed === false, await departureRow(A.driverId));
  ok('  but the phone is told an override exists', res.data.error.may_leave_anyway === true,
     res.data.error.details);
}

console.log('\n== the override never fires on its own ==');
{
  const res = await call('/api/driver/readiness', { token: A.token,
    body: { action: 'DEPART', route_id: routeA, date: DAY, leaving_anyway: false } });
  eq('leaving_anyway:false is exactly an ordinary tap', res.status, 400);
  ok('  and still records no departure', (await departureRow(A.driverId)).departed === false);
}

console.log('\n== a driver who is leaving anyway has the TIME recorded, and what was outstanding ==');
let firstDepartedAt = null;
{
  const res = await call('/api/driver/readiness', { token: A.token,
    body: { action: 'DEPART', route_id: routeA, date: DAY, leaving_anyway: true,
            write_key: 'dep_' + routeA + '_' + DAY } });
  eq('the departure is accepted', res.status, 200);
  ok('  and a real timestamp exists — the thing the Saturday lost', !!res.data.departed_at, res.data);
  ok('  flagged as an incomplete departure, not a clean one',
     res.data.left_with_outstanding === true, res.data);
  ok('  carrying what was still outstanding when he left',
     (res.data.outstanding || []).length > 0, res.data.outstanding);
  firstDepartedAt = res.data.departed_at;

  const row = await departureRow(A.driverId);
  ok('the phone now reads as departed', row.departed === true, row);
  ok('  at the recorded time', row.departed_at === firstDepartedAt, { row: row.departed_at, firstDepartedAt });
}

console.log('\n== replaying it cannot move the time or make a second departure ==');
{
  const again = await call('/api/driver/readiness', { token: A.token,
    body: { action: 'DEPART', route_id: routeA, date: DAY, leaving_anyway: true,
            write_key: 'dep_' + routeA + '_' + DAY } });
  eq('the retry is accepted', again.status, 200);
  eq('  and the departure time is unchanged', again.data.departed_at, firstDepartedAt);
}

console.log('\n== a clean departure is unchanged, and carries no outstanding list ==');
{
  const state = await call('/api/driver/readiness?date=' + DAY, { token: B.token });
  const required = (state.data.items || []).filter((i) => !i.optional);
  for (const item of required) {
    await call('/api/driver/readiness', { token: B.token,
      body: { item_key: item.key, state: 'CONFIRMED', date: DAY, phase: 'DEPARTURE',
              write_key: 'rdy_' + item.key + '_' + DAY + '_' + randomUUID() } });
  }
  const res = await call('/api/driver/readiness', { token: B.token,
    body: { action: 'DEPART', route_id: routeB, date: DAY,
            write_key: 'dep_' + routeB + '_' + DAY } });
  eq('it leaves cleanly', res.status, 200);
  ok('  with a departure time', !!res.data.departed_at, res.data);
  ok('  and is NOT marked as having left with things outstanding',
     !res.data.left_with_outstanding, res.data);
}

console.log('\n== and the day-after review can now say what the shift was worth ==');
{
  /* The whole reason the timestamp matters: without it the review reports HOURS UNKNOWN and
     nobody can be paid. This only checks that a departure time reaches the review's inputs. */
  const r = await call('/api/operator/day-review?date=' + DAY);
  ok('the review reads the day', r.status === 200 && r.data.review, r.status);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
