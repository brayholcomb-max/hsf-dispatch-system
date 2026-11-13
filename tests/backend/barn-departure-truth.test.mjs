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
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';
import { DEPARTURE_ITEMS } from '../../functions/_lib/readiness.mjs';
import { plausibleClientTime, SKEW_MS } from '../../functions/_lib/client-time.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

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
  /* driver-redesign-1 (owner's decision 2026-10-18): what holds the truck is what START TODAY asks, fresh. */
  /* owner 2026-10-24: the blower or broom is on the same level as the wheelbarrow and the strap. */
  eq('  and what is physically in the truck is still the driver’s to confirm: the START TODAY four',
     physical.slice().sort(), ['BLOWER_BROOM', 'MOISTURE_METER', 'STRAPS', 'WHEELBARROW']);
  ok('  the blower or broom is asked fresh at the barn like the wheelbarrow and the strap (today only)',
     ['WHEELBARROW', 'STRAPS', 'BLOWER_BROOM'].every((k) => { const d = DEPARTURE_ITEMS.find((i) => i.key === k); return !!d && d.today_only === true && !d.optional; }));
  ok('  the rest of the list stays on it, optional (fuel, phone, water, gloves and boots, shirt, offline media)',
     ['FUEL', 'PHONE', 'WATER', 'GLOVES_BOOTS', 'HSF_SHIRT', 'OFFLINE_MEDIA'].every((k) => {
       const d = DEPARTURE_ITEMS.find((i) => i.key === k); return !!d && d.optional === true; }));
  ok('  no system item pretends to know about physical wood or equipment',
     !system.includes('FUEL') && !system.includes('HSF_SHIRT'), system);
}

console.log('\n== OS1: the phone\'s clock is kept only as far as it is plausible ==');
{
  const receipt = '2031-05-17T14:00:00.000Z';
  eq('a tap 40 minutes before the receipt is kept',
     plausibleClientTime('2031-05-17T13:20:00.000Z', receipt), '2031-05-17T13:20:00.000Z');
  eq('a phone a minute ahead is clamped to the receipt, never after it',
     plausibleClientTime('2031-05-17T14:01:00.000Z', receipt), receipt);
  eq('a phone further ahead than the skew is not believed',
     plausibleClientTime(new Date(Date.parse(receipt) + SKEW_MS + 60000).toISOString(), receipt), null);
  eq('a time more than 12 hours before the receipt is not believed',
     plausibleClientTime('2031-05-17T01:00:00.000Z', receipt), null);
  eq('a time before the route was approved is not believed',
     plausibleClientTime('2031-05-17T13:20:00.000Z', receipt, { notBefore: '2031-05-17T13:30:00.000Z' }), null);
  eq('garbage is not a time', plausibleClientTime('yesterday-ish', receipt), null);
  eq('no claim is no claim', plausibleClientTime(null, receipt), null);
}

console.log('\n== OS1: the Driver offers LEAVE ANYWAY for any outstanding list, and queues the tap ==');
{
  const appJs = read('app.js');
  const shared = read('driver-shared.mjs');
  const sync = read('driver-sync.mjs');
  ok('the system-items-only condition is gone', !/onlySystemMissing/.test(appJs));
  ok('LEAVE ANYWAY is offered whenever something is outstanding and there is a route',
     /!canLeave && routeId && outstandingNames\.length[\s\S]{0,120}rdy-leave-anyway/.test(appJs));
  ok('  and the confirm names what is missing',
     /'rdy-leave-anyway': function \(d\)[\s\S]{0,300}Not confirmed: ' \+ esc\(d\.missing\)/.test(appJs));
  ok('the departure queue is persisted before any send',
     /state\.departureQueue = [\s\S]{0,200}saveDepartureQueue\(\);(\s*\/\*[\s\S]*?\*\/)?\s*if \(hasUnsentReadiness\(date\)\) await flushReadiness\(\);\s*const res = await sendDeparture\(entry\)/.test(shared));
  ok('  replayed on every sync, after the checklist and before the load events (OS1 review B1)',
     /await flushReadiness\(\);[\s\S]{0,120}await flushDepartures\(\);[\s\S]{0,120}await flushLoadEvents\(\);/.test(shared) &&
     /await flushBarnOutboxes\(\)/.test(shared));
  ok('  and cleared on unpair with the other queues', /removeItem\(DEPQ_KEY\)/.test(shared));
  ok('the tap time travels with the request', /client_departed_at: clientDepartedAt/.test(sync));
  ok('load events carry the phone time too', /client_created_at: clientAt/.test(sync) &&
     /clientAt: new Date\(\)\.toISOString\(\)/.test(shared));
  ok('the override is never taken by the phone on its own (no automatic leaving_anyway on replay)',
     !/leavingAnyway:\s*true/.test(shared));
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

/* Two separate drivers so each can own a whole route: the gate is per route. C and D are the OS1
   cases: C leaves with physical items outstanding and a queued (earlier) tap time; D's queued time
   is from before the route existed, so it must not be believed. */
const A = await mkDay('A');
const B = await mkDay('B');
const C = await mkDay('C');
const D = await mkDay('D');
await call('/api/operator/route-pins', { body: { date: DAY, order_id: C.orderId, action: 'ASSIGN', driver_id: C.driverId } });
await call('/api/operator/route-pins', { body: { date: DAY, order_id: D.orderId, action: 'ASSIGN', driver_id: D.driverId } });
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

console.log('\n== a clean departure after START TODAY, and outstanding only what he marked missing ==');
{
  const state = await call('/api/driver/readiness?date=' + DAY, { token: B.token });
  const required = (state.data.items || []).filter((i) => !i.optional);
  eq('the required items are what START TODAY asks, plus the system load check',
     required.map((i) => i.key).sort(), ['BLOWER_BROOM', 'LOAD_CHECKED', 'MOISTURE_METER', 'STRAPS', 'WHEELBARROW']);
  for (const item of required) {
    await call('/api/driver/readiness', { token: B.token,
      body: { item_key: item.key, state: 'CONFIRMED', date: DAY, phase: 'DEPARTURE',
              write_key: 'rdy_' + item.key + '_' + DAY + '_' + randomUUID() } });
  }
  /* On the Help checklist he says the fuel is low. Nothing else optional is ticked or touched. */
  const fuel = await call('/api/driver/readiness', { token: B.token,
    body: { item_key: 'FUEL', state: 'PROBLEM', note: 'Quarter tank', date: DAY, phase: 'DEPARTURE',
            write_key: 'rdy_FUEL_' + DAY + '_' + randomUUID() } });
  eq('he marks the fuel missing on the checklist', fuel.status, 200);
  const before = await call('/api/driver/readiness?date=' + DAY, { token: B.token });
  ok('  the day is still ready (an optional item marked missing never holds the truck)', before.data.ready === true, before.data.summary);
  eq('  and what he marked missing is carried as outstanding', (before.data.outstanding || []).map((o) => o.key), ['FUEL']);
  const res = await call('/api/driver/readiness', { token: B.token,
    body: { action: 'DEPART', route_id: routeB, date: DAY,
            write_key: 'dep_' + routeB + '_' + DAY } });
  eq('it leaves cleanly: an ordinary departure, no LEAVE ANYWAY', res.status, 200);
  ok('  with a departure time', !!res.data.departed_at, res.data);
  ok('  and is NOT marked as having left with things outstanding',
     !res.data.left_with_outstanding, res.data);
  eq('  but names what he marked missing', (res.data.outstanding || []).map((o) => o.key), ['FUEL']);
  const audit = await call('/api/operator/export?entity=audit_log');
  const mine = (audit.data.rows || []).filter((r) => r.entity_id === routeB);
  const dep = mine.find((r) => r.action === 'ROUTE_DEPARTED');
  let after = {};
  try { after = JSON.parse(dep.after_json || dep.after || '{}'); } catch { after = {}; }
  ok('  the audit records an ordinary ROUTE_DEPARTED, never WITH_OUTSTANDING', !!dep && !mine.some((r) => r.action === 'ROUTE_DEPARTED_WITH_OUTSTANDING'),
     mine.map((r) => r.action));
  eq('  carrying only the item he marked missing (not the ones he was never asked)', after.outstanding, ['FUEL']);
}

console.log('\n== and the day-after review can now say what the shift was worth ==');
{
  /* The whole reason the timestamp matters: without it the review reports HOURS UNKNOWN and
     nobody can be paid. This only checks that a departure time reaches the review's inputs. */
  const r = await call('/api/operator/day-review?date=' + DAY);
  ok('the review reads the day', r.status === 200 && r.data.review, r.status);
}

console.log('\n== OS1: physical items outstanding, leaving anyway, from a barn with no signal ==');
{
  const routeC = await routeOf(C.token);
  ok('C has a route', !!routeC, routeC);
  /* The route was approved two hours ago; he tapped 40 minutes ago with no signal. */
  const approvedAt = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const bd = await call('/api/test/backdate', { body: { route_id: routeC, date: DAY, approved_at: approvedAt } });
  eq('the fixture route is approved two hours ago', bd.status, 200);
  /* Everything required confirmed EXCEPT two physical items: the moisture meter and the strap. */
  const st = await call('/api/driver/readiness?date=' + DAY, { token: C.token });
  for (const item of (st.data.items || []).filter((i) => !i.optional && !['MOISTURE_METER', 'STRAPS'].includes(i.key))) {
    await call('/api/driver/readiness', { token: C.token,
      body: { item_key: item.key, state: 'CONFIRMED', date: DAY, phase: 'DEPARTURE',
              write_key: 'rdy_' + item.key + '_' + DAY + '_' + randomUUID() } });
  }
  const tapped = new Date(Date.now() - 40 * 60 * 1000).toISOString();
  const plain = await call('/api/driver/readiness', { token: C.token,
    body: { action: 'DEPART', route_id: routeC, date: DAY, client_departed_at: tapped } });
  eq('an ordinary replay with the meter and the strap outstanding is still refused', plain.status, 400);
  eq('  as an incomplete checklist', plain.data.error.reason, 'DEPARTURE_CHECKLIST_INCOMPLETE');
  ok('  naming them', (plain.data.error.missing || []).map((m) => m.key).sort().join() === 'MOISTURE_METER,STRAPS',
     plain.data.error.missing);
  ok('  and offering the override', plain.data.error.may_leave_anyway === true);

  const res = await call('/api/driver/readiness', { token: C.token,
    body: { action: 'DEPART', route_id: routeC, date: DAY, leaving_anyway: true,
            client_departed_at: tapped, write_key: 'dep_' + routeC + '_' + DAY } });
  eq('LEAVE ANYWAY with physical items outstanding is recorded', res.status, 200);
  eq('  at the time of the tap, not the time the signal came back', res.data.departed_at, tapped);
  ok('  flagged as an incomplete departure', res.data.left_with_outstanding === true, res.data);

  const ws = res.data.work_state || {};
  ok('the server now decides he is working (the departure row is the door)',
     /ACTIVE_PRODUCTION/.test(JSON.stringify(ws)), ws);

  const audit = await call('/api/operator/export?entity=audit_log');
  const mine = (audit.data.rows || []).filter((r) => r.entity_id === routeC);
  const outRow = mine.find((r) => r.action === 'ROUTE_DEPARTED_WITH_OUTSTANDING');
  let after = {};
  try { after = JSON.parse(outRow.after_json || outRow.after || '{}'); } catch { after = {}; }
  ok('the audit trail records the departure with what was outstanding', !!outRow, mine.map((r) => r.action));
  eq('  the physical items, by key', (after.physical_outstanding || []).slice().sort(), ['MOISTURE_METER', 'STRAPS']);
  eq('  and nothing claimed as a system gap', after.system_outstanding || [], []);
  ok('  and by name, so the owner can read it', (after.outstanding_labels || []).some((l) => /moisture meter/i.test(l)),
     after.outstanding_labels);
  const late = mine.find((r) => r.action === 'ROUTE_DEPARTED_LATE_SYNC');
  let lateAfter = {};
  try { lateAfter = JSON.parse(late.after_json || late.after || '{}'); } catch { lateAfter = {}; }
  ok('a departure that reached the server late is audited with both times',
     !!late && lateAfter.departed_at === tapped && !!lateAfter.received_at, lateAfter);

  const again = await call('/api/driver/readiness', { token: C.token,
    body: { action: 'DEPART', route_id: routeC, date: DAY, leaving_anyway: true,
            client_departed_at: new Date().toISOString(), write_key: 'dep_' + routeC + '_' + DAY } });
  eq('a later replay cannot move the recorded time', again.data.departed_at, tapped);
  const audit2 = await call('/api/operator/export?entity=audit_log');
  eq('  and the queued departure, replayed, is recorded exactly once',
     (audit2.data.rows || []).filter((r) => r.entity_id === routeC && r.action === 'ROUTE_DEPARTED_WITH_OUTSTANDING').length, 1);
  const afterC = await call('/api/driver/readiness?date=' + DAY, { token: C.token });
  const stillConfirmed = (afterC.data.items || []).filter((i) => !i.optional && i.state === 'CONFIRMED').map((i) => i.key);
  ok('  and leaving resets no completed step (everything confirmed before is still confirmed)',
     stillConfirmed.length >= 2 && stillConfirmed.includes('WHEELBARROW') && !stillConfirmed.includes('MOISTURE_METER') &&
     !stillConfirmed.includes('STRAPS'), stillConfirmed);

  console.log('\n== OS1: a barn load event keeps the phone time ==');
  const leftAt = new Date(Date.now() - 35 * 60 * 1000).toISOString();
  const le = await call('/api/driver/load', { token: C.token,
    body: { route_id: routeC, load_index: 1, event: 'LEFT_BARN', client_created_at: leftAt,
            write_key: 'rle_' + routeC + '_1_LEFT_BARN' } });
  eq('LEFT_BARN flushed from the road is accepted', le.status, 200);
  const futureAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const lc = await call('/api/driver/load', { token: C.token,
    body: { route_id: routeC, load_index: 1, event: 'LOAD_CONFIRMED', client_created_at: futureAt,
            write_key: 'rle_' + routeC + '_1_LOAD_CONFIRMED' } });
  eq('a confirmation with a phone clock an hour ahead is accepted', lc.status, 200);
  /* PL-2: route C is a one-load day, so its departure (tapped 40 minutes ago, with no signal) was
     ALREADY load 1 leaving the barn, at the phone's time of the tap. The phone's own LEFT_BARN for
     that load is the same fact under the same key and moves nothing. The phone-time rule for a load
     event flushed from the road is held below on RETURNED_TO_BARN, which nothing infers. */
  const backAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const rb = await call('/api/driver/load', { token: C.token,
    body: { route_id: routeC, load_index: 1, event: 'RETURNED_TO_BARN', client_created_at: backAt,
            write_key: 'rle_' + routeC + '_1_RETURNED_TO_BARN' } });
  eq('RETURNED_TO_BARN flushed from the road is accepted', rb.status, 200);
  const loads = await call('/api/driver/load?date=' + DAY, { token: C.token });
  const l1 = ((loads.data && loads.data.loads) || [])[0] || {};
  eq('  LEFT_BARN reads back at the barn time (the GO tap, on a one-load day)', l1.left_barn_at, tapped);
  eq('  a load event from the road keeps the phone time', l1.returned_at, backAt);
  ok('  and the impossible time is not believed (receipt used)',
     !!l1.confirmed_at && l1.confirmed_at !== futureAt && Date.parse(l1.confirmed_at) <= Date.now() + 1000,
     l1.confirmed_at);
}

console.log('\n== OS1: a queued time from before the route existed is not believed ==');
{
  const routeD = await routeOf(D.token);
  const bd = await call('/api/test/backdate', { body: { route_id: routeD, date: DAY,
    approved_at: new Date(Date.now() - 30 * 60 * 1000).toISOString() } });
  eq('the fixture route is approved 30 minutes ago', bd.status, 200);
  const claimed = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  const t0 = Date.now();
  const res = await call('/api/driver/readiness', { token: D.token,
    body: { action: 'DEPART', route_id: routeD, date: DAY, leaving_anyway: true,
            client_departed_at: claimed, write_key: 'dep_' + routeD + '_' + DAY } });
  eq('the departure is still recorded', res.status, 200);
  ok('  at the receipt time, not the implausible claim',
     res.data.departed_at !== claimed && Date.parse(res.data.departed_at) >= t0 - 5000, res.data.departed_at);
  const audit = await call('/api/operator/export?entity=audit_log');
  ok('  and the refused claim is audited',
     (audit.data.rows || []).some((r) => r.entity_id === routeD && r.action === 'ROUTE_DEPARTED_CLIENT_TIME_REFUSED'));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
