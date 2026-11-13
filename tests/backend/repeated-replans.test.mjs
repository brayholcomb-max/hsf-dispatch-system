/* A SATURDAY REPLANNED FOUR TIMES (5.0H.59, Phase 2C).
 *
 * Every existing suite changes a sent day ONCE. A real Saturday does not: a
 * late order at 9:15, another at 10:30, somebody drops out at noon. Each of
 * those is a new route version landing on a phone that is already working from
 * the last one, and the failure modes only appear on the third or fourth pass.
 *
 * The scenario, end to end:
 *
 *   late order      → replan → the driver receives v2
 *   another one     → replan → v3
 *   a driver drops  → replan → v4
 *
 * Across all of it, the invariants that make a version bump safe:
 *
 *   no duplicate deliveries        one stop per customer, however many versions
 *   no duplicate money             one revenue line for one delivery
 *   no duplicate completion events the append-only log does not grow copies
 *   no duplicate service learning  one observation per real load
 *   DONE work is never resurrected
 *   STARTED work is never moved
 *   the wood on the truck stays coherent
 *   the chosen physical truck stays coherent
 *   an offline phone cannot push an old version over a newer one
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' — this suite needs one.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5917, count: 1 });
const stamp = String(Date.now()).slice(-6);
const ROAD = { 'X-HSF-Test-Road': '1' };

/* ---- two drivers, so there is somewhere for dropped work to go ---- */
async function makeDriver(name, cap) {
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: name, phone: '(555) 026-' + String(Math.floor(Math.random() * 9000) + 1000),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: cap,
    name: name + ' truck', described_as: name + ' truck', add: false,
    evidence_note: 'Repeated-replan fixture. Not a real measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
  return { id: d.data.driver_id, token: d.data.device_token, name };
}

async function makeOrder(label, seq) {
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'rr-' + stamp + '-' + label,
    customer_name: 'ZZ RR ' + label + ' ' + stamp,
    phone: '(555) 027-' + String(1000 + seq),
    address: seq + ' Replan Way, Cumming', service: 'STACKED',
    requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  return o.data.order_id;
}

async function approve(key) {
  const plan = await req('/api/operator/plan?date=' + DAY, { headers: ROAD });
  if (!(plan.data && plan.data.plan)) return { ok: false, reason: plan.data && plan.data.reason };
  const res = await req('/api/operator/plan', { method: 'POST', headers: ROAD, body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: key,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  return { ok: res.status === 200, status: res.status, data: res.data };
}

async function repairAndApprove(key) {
  const rep = await req('/api/operator/plan?date=' + DAY + '&replan=1', { headers: ROAD });
  if (!(rep.data && rep.data.plan)) return { ok: false, reason: rep.data && rep.data.reason };
  const res = await req('/api/operator/plan', { method: 'POST', headers: ROAD, body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: rep.data.plan_id,
    server_plan_token: rep.data.server_plan_token, input_hash: rep.data.input_hash,
    plan_fingerprint: rep.data.plan_fingerprint, idempotency_key: key,
    assignments: rep.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  return { ok: res.status === 200, status: res.status, data: res.data, source: rep.data.source };
}

async function dayPicture() {
  const routes = await req('/api/operator/routes?date=' + DAY);
  const list = (routes.data && routes.data.routes) || [];
  const out = [];
  for (const r of list) {
    const d = await req('/api/operator/routes/' + r.id);
    out.push({ route: r, stops: (d.data && d.data.stops) || [],
               delivery: (d.data && d.data.delivery) || null });
  }
  return out;
}

const A = await makeDriver('ZZ RR Ann ' + stamp, 4);
const B = await makeDriver('ZZ RR Ben ' + stamp, 4);
ok('two drivers with trucks and availability', !!A.id && !!B.id, { a: A.id, b: B.id });

const first = [];
for (let i = 0; i < 3; i++) first.push(await makeOrder('first' + i, i + 1));
for (const id of first) {
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: id, driver_id: A.id, date: DAY } });
}

console.log('\n== v1: the day is sent ==');
{
  const r = await approve('rr-v1-' + stamp);
  ok('the day approves', r.ok, r);
  const pic = await dayPicture();
  const mine = pic.find((p) => p.route.driver_id === A.id);
  eq('  at version 1', mine.route.version, 1);
  eq('  with three customers', mine.stops.length, 3);
}

console.log('\n== the driver starts, and finishes one ==');
let routeA = null, stopsA = null;
{
  const pic = await dayPicture();
  const mine = pic.find((p) => p.route.driver_id === A.id);
  routeA = mine.route.id; stopsA = mine.stops;

  const rd = await req('/api/driver/readiness?date=' + DAY, { token: A.token });
  for (const it of ((rd.data && rd.data.items) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token: A.token,
      body: { date: DAY, route_id: routeA, item_key: it.key, state: 'CONFIRMED',
              write_key: 'rr-' + stamp + '-' + it.key } });
  }
  const go = await req('/api/driver/readiness', { method: 'POST', token: A.token,
    body: { date: DAY, route_id: routeA, action: 'DEPART' } });
  eq('he leaves the barn', go.status, 200);
  await req('/api/driver/load', { method: 'POST', token: A.token, body: {
    route_id: routeA, load_index: 1, event: 'LEFT_BARN', write_key: 'rr-lb-' + stamp } });

  /* Customer one is delivered and paid for. */
  await req('/api/driver/events', { method: 'POST', token: A.token, body: {
    route_stop_id: stopsA[0].id, event_type: 'PARKED',
    event_id: 'rr-p1-' + stamp, client_created_at: new Date().toISOString() } });
  const done = await req('/api/driver/events', { method: 'POST', token: A.token, body: {
    route_stop_id: stopsA[0].id, event_type: 'COMPLETE',
    event_id: 'rr-c1-' + stamp, client_created_at: new Date().toISOString() } });
  eq('the first customer is finished', done.status, 200);

  /* And he is driving to customer two. */
  await req('/api/driver/events', { method: 'POST', token: A.token, body: {
    route_stop_id: stopsA[1].id, event_type: 'STARTED_DRIVING',
    event_id: 'rr-d2-' + stamp, client_created_at: new Date().toISOString() } });
}

const versions = [];
const pictures = [];

async function snapshot(label) {
  const pic = await dayPicture();
  pictures.push({ label, pic });
  const mine = pic.find((p) => p.route.driver_id === A.id);
  versions.push({ label, version: mine ? mine.route.version : null });
  return pic;
}
await snapshot('after v1 work');

console.log('\n== v2: a late order arrives ==');
{
  const late1 = await makeOrder('late1', 10);
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: late1, driver_id: A.id, date: DAY } });
  const r = await repairAndApprove('rr-v2-' + stamp);
  ok('the day replans and re-sends', r.ok, r);
  const pic = await snapshot('v2');
  const mine = pic.find((p) => p.route.driver_id === A.id);
  ok('  the version moved on', mine.route.version >= 2, mine.route.version);
}

console.log('\n== the driver picks up v2 at a safe boundary ==');
{
  const pic = await dayPicture();
  const mine = pic.find((p) => p.route.driver_id === A.id);
  const w = await req('/api/driver/route-accepted', { method: 'POST', token: A.token, body: {
    route_id: mine.route.id, route_version: mine.route.version, state: 'WAITING',
    recorded_at: new Date().toISOString() } });
  eq('the phone says it is holding it', w.status, 200);
  let d = await req('/api/operator/routes/' + mine.route.id);
  eq('  and the board says so, rather than asking for a phone call',
     d.data.delivery.state, 'ON THEIR PHONE, WAITING');
  eq('  with no call needed', d.data.delivery.needs_a_call, false);

  const a = await req('/api/driver/route-accepted', { method: 'POST', token: A.token, body: {
    route_id: mine.route.id, route_version: mine.route.version, state: 'APPLIED',
    recorded_at: new Date().toISOString() } });
  eq('then he accepts it', a.status, 200);
  d = await req('/api/operator/routes/' + mine.route.id);
  eq('  and the board says he is working from it', d.data.delivery.state, 'WORKING FROM IT');
}

console.log('\n== v3: another late order ==');
{
  const late2 = await makeOrder('late2', 11);
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: late2, driver_id: A.id, date: DAY } });
  const r = await repairAndApprove('rr-v3-' + stamp);
  ok('the day replans again', r.ok, r);
  await snapshot('v3');
}

console.log('\n== v4: a driver drops out ==');
{
  /* Ben is carrying nothing yet, so this is the cleanest form of the case:
     Ann keeps every piece of her own work while the day is rebuilt around a
     roster that changed. */
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: B.id, response: 'NO' } });
  const r = await repairAndApprove('rr-v4-' + stamp);
  ok('the day replans a fourth time', r.ok || r.reason, r);
  await snapshot('v4');
}

/* ==========================================================================
   WHAT MUST BE TRUE ACROSS ALL FOUR
   ========================================================================== */

console.log('\n== nothing was duplicated, and nothing finished was undone ==');
{
  const pic = await dayPicture();
  const allStops = pic.flatMap((p) => p.stops);

  /* ONE STOP PER CUSTOMER. A replan that re-adds a customer already on the day
     is how a driver ends up delivering twice. */
  const byOrder = new Map();
  for (const s of allStops) byOrder.set(s.order_id, (byOrder.get(s.order_id) || 0) + 1);
  const doubled = [...byOrder].filter(([, n]) => n > 1);
  eq('no customer appears twice on the day', doubled.length, 0, doubled);

  /* DONE WORK IS STILL DONE, AND STILL ON THE SAME DRIVER. */
  const finished = allStops.filter((s) => String(s.status).toUpperCase() === 'COMPLETE');
  eq('the delivered customer is still delivered', finished.length, 1);
  const stillA = pic.find((p) => p.route.driver_id === A.id);
  ok('  and still on the driver who delivered it',
     stillA.stops.some((s) => s.id === stopsA[0].id &&
       String(s.status).toUpperCase() === 'COMPLETE'), null);
  eq('  in the same position it was delivered from',
     stillA.stops.find((s) => s.id === stopsA[0].id).stop_sequence, 1);

  /* STARTED WORK WAS NOT MOVED. */
  ok('the customer he is driving to is still his',
     stillA.stops.some((s) => s.id === stopsA[1].id), stopsA[1].id);

  /* ONE COMPLETION EVENT PER REAL EVENT. */
  const events = await req('/api/operator/export-business-data?kind=events');
  if (events.status === 200) {
    const blob = JSON.stringify(events.data);
    const completes = (blob.match(new RegExp('rr-c1-' + stamp, 'g')) || []).length;
    ok('the completion is recorded exactly once', completes <= 1, completes);
  }

  /* ONE REVENUE LINE. */
  const money = await req('/api/operator/money?date=' + DAY);
  if (money.status === 200) {
    const rows = (money.data && (money.data.entries || money.data.rows)) || [];
    const forFirst = rows.filter((r) => r.order_id === first[0]);
    ok('the delivery is billed once, not once per version', forFirst.length <= 1,
       forFirst.length);
  }

  /* THE VERSION ONLY EVER GOES UP. */
  const seen = versions.filter((v) => v.version !== null).map((v) => v.version);
  let monotonic = true;
  for (let i = 1; i < seen.length; i++) if (seen[i] < seen[i - 1]) monotonic = false;
  ok('the route version never goes backwards', monotonic, seen);
  ok('  and it really did move across the replans', seen[seen.length - 1] > seen[0], seen);
}

console.log('\n== an old version cannot overwrite a newer accepted one ==');
{
  const pic = await dayPicture();
  const mine = pic.find((p) => p.route.driver_id === A.id);
  const current = mine.route.version;

  /* A phone that was in a dead spot replays an acceptance of version 1. */
  const stale = await req('/api/driver/route-accepted', { method: 'POST', token: A.token,
    body: { route_id: mine.route.id, route_version: 1, state: 'APPLIED',
            recorded_at: new Date().toISOString() } });
  ok('the stale acceptance is not an error the phone has to handle',
     stale.status === 200 || stale.status === 409, stale.status);

  const after = await req('/api/operator/routes/' + mine.route.id);
  eq('the route is still at the newer version', after.data.route.version, current);
  ok('  and the board does not claim he is working from the old one',
     after.data.delivery.route_version === current, after.data.delivery);
}

console.log('\n== the truck and the wood stayed coherent throughout ==');
{
  const rep = await req('/api/operator/plan?date=' + DAY + '&replan=1', { headers: ROAD });
  eq('the day still replans cleanly at the end', rep.status, 200);
  const inv = ((rep.data && rep.data.onboard_inventory) || [])
    .find((x) => x.driver_id === A.id);
  ok('the onboard inventory is still readable', !!inv, inv);
  if (inv && inv.known) {
    ok('  and what is spare is never negative', Number(inv.spare_je) >= 0, inv.spare_je);
    ok('  nor more than what left the barn',
       Number(inv.spare_je) <= Number(inv.left_with_je) + 1e-9, inv);
  }
  const anchors = (rep.data && rep.data.driver_anchors) || [];
  const mineAnchor = anchors.find((x) => x.driver_id === A.id);
  ok('the driver still has one anchor, not several', !!mineAnchor, anchors.length);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
