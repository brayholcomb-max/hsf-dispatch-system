/* ONE SATURDAY, END TO END, IN THE ORDER IT REALLY HAPPENS (acceptance rehearsal).
 *
 * Every other backend suite proves one rule against a fixture built for that
 * rule. That is how the rules got right, and it is also how a Saturday can pass
 * forty suites and still fail at the barn: nothing proves that the state step 5
 * leaves behind is the state step 6 can actually use. A plan that is fine on its
 * own and a phone download that is fine on its own can still disagree about who
 * goes first.
 *
 * So this is ONE synthetic Saturday, walked in order, and every step asserts
 * against the real server state the step before it produced:
 *
 *    1 an online order arrives            11 loads leave, COUNT where the plan says COUNT
 *    2 its acknowledgement draft exists   12 deliveries complete, cash reported on some
 *    3 it is on the day exactly once      13 the reload and the next stops continue
 *    4 four first-wave drivers say YES    14 FINISH DAY closes once, replay is one close
 *    5 a plan a person can read           15 orders COMPLETED, one charge each, reported
 *    6 MAKE FIRST is honoured                is not verified
 *    7 COUNT / NO COUNT on the loads      16 pay review is waiting for Bray (not paid)
 *    8 approval                           17 the day-after is due the next Georgia day, not before
 *    9 the phone holds the approved order 18 Revenue Track preview: one ADD per order
 *   10 readiness                          19 the fallback packet is the approved day
 *
 * SYNTHETIC ONLY. Every name starts "ZZ " and carries this run's stamp, every
 * phone is (555), the day is a far-future Saturday proved empty. Nothing is
 * sent anywhere.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/saturday-acceptance.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const h = { 'Content-Type': 'application/json' };
  const token = opts.token === undefined ? OP : opts.token;
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'), headers: h,
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const call = (p, o = {}) => req(p, o);
const rows = async (entity) => (((await req('/api/operator/export?entity=' + entity + '&format=json')).data || {}).rows) || [];

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8301, count: 1 });
const stamp = String(Date.now()).slice(-6);
const HOUR = 3600000;
const AREA = ['110 Academy St, Canton, GA 30114', '215 Valley St, Ball Ground, GA 30107',
  '116 Brown Industrial Pkwy, Canton, GA 30114', '12453 Highway 92, Woodstock, GA 30188',
  '7735 Main St, Woodstock, GA 30188', '3237 Holly Springs Pkwy, Holly Springs, GA 30115'];
const standardsBefore = (await rows('standards_revisions')).length;
console.log('\n== the rehearsal Saturday: ' + DAY + ' (stamp ' + stamp + ') ==');

/* ======================================================================== */
console.log('\n== step 1: a new online order enters ==');
const ONLINE_NAME = 'ZZ Accept Online ' + stamp;
const ONLINE_PHONE = '(555) 301-' + stamp.slice(-4);
const intake = await req('/api/intake/bridge', { token: BRIDGE, body: {
  source_id: 'SOURCE_A', spreadsheet_id: '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx', sheet_name: 'Orders',
  rows: [{ row_number: 8300000 + Number(stamp), values: {
    'Customer Name': ONLINE_NAME, 'Phone': ONLINE_PHONE, 'Delivery Address': AREA[0],
    'Line Items': '1x Junior', 'Stacking': 'Stack neatly (included)', 'Preferred Date': DAY } }] } });
eq('the bridge takes the website row', intake.status, 200, intake.data);
eq('  as exactly one new order', intake.data && intake.data.new_orders, 1, intake.data);
let orderList = ((await req('/api/operator/orders')).data || {}).orders || [];
/* ORDERS lists only what is still owed (owner list rule 2026-10-12), so once a stop is COMPLETE its order has left
   /api/operator/orders. The order itself is still there by id, with the same fields, so the steps that run after
   the day is delivered read each order by id instead of looking for it in the list. */
const ordersById = async () => {
  const out = [];
  for (const id of ORDERS) { const r = await req('/api/operator/orders/' + id); const o = r.data && (r.data.order || r.data); if (o && o.id) out.push(o); }
  return out;
};
const online = orderList.find((o) => o.customer_name === ONLINE_NAME) || null;
ok('the order is in Operator', !!online, { name: ONLINE_NAME });
const ONLINE = online && online.id;
eq('  for the rehearsal Saturday', online && (online.requested_date || online.planned_date), DAY, online);
const replayIntake = await req('/api/intake/bridge', { token: BRIDGE, body: {
  source_id: 'SOURCE_A', spreadsheet_id: '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx', sheet_name: 'Orders',
  rows: [{ row_number: 8300000 + Number(stamp), values: { 'Customer Name': ONLINE_NAME, 'Phone': ONLINE_PHONE } }] } });
eq('  and the same sheet row again is recognised, not re-imported',
  replayIntake.data && replayIntake.data.new_orders, 0, replayIntake.data);

/* The rest of Saturday's customers, phoned in. */
const ORDERS = ONLINE ? [ONLINE] : [];
for (let i = 1; i < 6; i++) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'accept-' + stamp + '-' + i,
    customer_name: 'ZZ Accept Cust' + i + ' ' + stamp, phone: '(555) 30' + (1 + i) + '-' + stamp.slice(-4),
    address: AREA[i], service: 'STACKED', requested_date: DAY, expected_home: 'YES',
    note: 'Phoned in. Acceptance rehearsal fixture.', source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  if (o.data && o.data.order_id) ORDERS.push(o.data.order_id);
}
eq('six customers are booked for the day', ORDERS.length, 6);

/* ======================================================================== */
console.log('\n== step 2: an acknowledgement draft exists, to the customer as Mr. + last name ==');
{
  const pv = ONLINE ? await req('/api/operator/orders/' + ONLINE + '/acknowledge', { body: { preview: true } }) : { status: 0, data: null };
  eq('the draft is offered', pv.status, 200, pv.data);
  const card = (pv.data && pv.data.card) || {};
  const rec = (card.variants || []).find((v) => v.id === 'RECOMMENDED');
  /* owner rule 2026-10-06: the fixture records no title, so the greeting is the first name, never a guessed Mr./Ms. */
  ok('  it greets the customer by first name (no title recorded), never a guessed Mr.', !!rec && rec.text.indexOf('Hi ZZ,') === 0, rec && rec.text);
  eq('  addressed to the customer\'s number', card.phone, online && online.phone);
  eq('  and nothing has been sent yet', !!card.sent, false);
  const due = ((await req('/api/operator/messages-due')).data || {}).due || [];
  eq('  and it is owed exactly once on the due list',
    due.filter((d) => d.order_id === ONLINE && d.kind === 'ACKNOWLEDGMENT').length, 1);
}

/* ======================================================================== */
console.log('\n== step 3: every order is on the day exactly once ==');
{
  orderList = ((await req('/api/operator/orders')).data || {}).orders || [];
  for (const id of ORDERS) eq('  order ' + id.slice(0, 14) + ' is in the orders list once', orderList.filter((o) => o.id === id).length, 1);
  eq('the orders list holds six of this run\'s customers', orderList.filter((o) => String(o.customer_name || '').indexOf(stamp) !== -1).length, 6);
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  eq('the assignment board has six deliveries', ((board.data && board.data.orders) || []).length, 6);
  const t = await req('/api/operator/today?date=' + DAY);
  const sat = (t.data && t.data.saturday) || {};
  eq('TODAY\'s Saturday card is this day', sat.date, DAY);
  eq('  and counts six deliveries, not seven', Number(sat.deliveries), 6, sat);
}

/* ======================================================================== */
console.log('\n== step 4: four first-wave drivers say YES ==');
const DRIVERS = [];
for (let i = 0; i < 4; i++) {
  const d = await req('/api/operator/drivers', { body: {
    display_name: 'ZZ Accept Driver' + i + ' ' + stamp, phone: '(555) 31' + i + '-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  const pg = await req('/api/operator/roster', { body: { driver_id: id, preferred_group: true } });
  /* One Junior plus its counted 5% fits a 1.1 truck and two do not, so any
     driver with two customers has a reload. That is what step 13 needs. */
  const truck = await giveTruck(call, id, { capacity_juniors: 1.1 });
  const av = await req('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES' } });
  ok('  driver ' + i + ' exists with a phone, first wave, a truck and a YES',
    !!id && !!(d.data && d.data.device_token) && pg.status === 200 && truck && truck.status === 200 && av.status === 200,
    { d: d.status, pg: pg.status, truck: truck && truck.status, av: av.status });
  DRIVERS.push({ id, token: d.data && d.data.device_token });
}
{
  const av = await req('/api/operator/availability?date=' + DAY);
  const mine = ((av.data && av.data.drivers) || []).filter((r) => DRIVERS.some((d) => d.id === r.driver_id));
  eq('availability shows all four answering YES', mine.filter((r) => r.response === 'YES').length, 4, mine);
  eq('  all four in the preferred group', mine.filter((r) => Number(r.preferred_group) === 1).length, 4);
}

/* ======================================================================== */
console.log('\n== step 5: a plan a person can read ==');
const everyOrderOnce = (plan) => {
  const placed = ((plan && plan.assignments) || []).flatMap((a) => (a.stops || []).map((s) => s.order_id));
  return ORDERS.every((o) => placed.filter((x) => x === o).length === 1) && placed.length === ORDERS.length;
};
const offer = await req('/api/operator/plan?date=' + DAY);
const PLAN = (offer.data && offer.data.plan) || null;
eq('a plan is produced', offer.status, 200, offer.data && (offer.data.reason || offer.data.error));
ok('  every customer is placed exactly once', everyOrderOnce(PLAN),
  ((PLAN && PLAN.assignments) || []).map((a) => a.stops.map((s) => s.order_id)));
eq('  nobody is left unassigned', ((PLAN && PLAN.unassigned) || []).length, 0, PLAN && PLAN.unassigned);
const working = ((PLAN && PLAN.assignments) || []).filter((a) => (a.stops || []).length);
ok('  only this run\'s drivers carry it', working.length > 0 && working.every((a) => DRIVERS.some((d) => d.id === a.driver_id)),
  working.map((a) => a.driver_id));
for (const a of working) {
  ok('  ' + a.driver_id.slice(0, 12) + ': starts ' + a.starts_at_barn + ', finishes ' + a.finishes + ', ' + a.loads + ' load(s), ' + a.reloads + ' reload(s)',
    !!a.starts_at_barn && !!a.finishes && Number(a.loads) >= 1 && Number(a.reloads) === Number(a.loads) - 1 &&
    (a.barn_events || []).length === Number(a.loads), a);
}
ok('  at least one driver has a reload to make', working.some((a) => Number(a.reloads) >= 1), working.map((a) => a.reloads));

/* ======================================================================== */
console.log('\n== step 6: MAKE FIRST on one stop, and the replan honours it ==');
const PIN_DRIVER = working.slice().sort((x, y) => y.stops.length - x.stops.length)[0] || null;
const PINNED = PIN_DRIVER ? PIN_DRIVER.stops[PIN_DRIVER.stops.length - 1].order_id : null;
let PLAN2 = null;
{
  ok('a driver with more than one stop exists to reorder', !!PIN_DRIVER && PIN_DRIVER.stops.length >= 2, PIN_DRIVER && PIN_DRIVER.stops.length);
  const pin = await req('/api/operator/route-pins', { body: { date: DAY, order_id: PINNED, action: 'FIRST', reason: 'CUSTOMER_PRIORITY' } });
  eq('Lyle puts that driver\'s last stop first', pin.status, 200, pin.data);
  const again = await req('/api/operator/plan?date=' + DAY);
  PLAN2 = (again.data && again.data.plan) || null;
  const a = ((PLAN2 && PLAN2.assignments) || []).find((x) => PIN_DRIVER && x.driver_id === PIN_DRIVER.driver_id);
  eq('  the replan has it first for that driver', a && a.stops[0] && a.stops[0].order_id, PINNED);
  ok('  and the plan says it applied the pin', ((PLAN2 && PLAN2.route_pins && PLAN2.route_pins.applied) || []).includes(PINNED));
  ok('  every customer is still placed exactly once', everyOrderOnce(PLAN2));
  eq('  nobody fell off', ((PLAN2 && PLAN2.unassigned) || []).length, 0);
  ok('  and the plan identity moved with the pin', offer.data && again.data && offer.data.plan_id !== again.data.plan_id);
}

/* ======================================================================== */
console.log('\n== step 7: COUNT / NO COUNT is on the loads ==');
for (const a of ((PLAN2 && PLAN2.assignments) || []).filter((x) => x.stops.length)) {
  const kinds = (a.barn_events || []).map((e) => e.count);
  const last = (a.barn_events || [])[kinds.length - 1] || {};
  ok('  ' + a.driver_id.slice(0, 12) + ' ' + JSON.stringify(kinds) + ': every earlier load NO COUNT, the last COUNT with a target',
    kinds.length >= 1 && kinds.slice(0, -1).every((k) => k === 'NO_COUNT') && last.count === 'COUNT' && Number(last.count_target_pieces) > 0,
    a.barn_events);
  eq('    deliveries on the loads add up to the stops', (a.barn_events || []).reduce((n, e) => n + Number(e.deliveries || 0), 0), a.stops.length);
}

/* ======================================================================== */
console.log('\n== step 8: approval ==');
const approval = await approveDay(call, DAY, { idempotency_key: 'accept-' + stamp });
ok('the day approves in simulation', approval.ok === true, { status: approval.status, data: approval.data });
const routesNow = ((await req('/api/operator/routes?date=' + DAY)).data || {}).routes || [];
const ROUTES = new Map();
for (const r of routesNow) if (DRIVERS.some((d) => d.id === r.driver_id)) ROUTES.set(r.driver_id, r);
eq('one approved route per working driver', [...ROUTES.values()].filter((r) => r.status === 'APPROVED').length,
  ((PLAN2 && PLAN2.assignments) || []).filter((a) => a.stops.length).length, routesNow.map((r) => [r.driver_id, r.status]));

/* ======================================================================== */
console.log('\n== step 9: each phone holds the same stops in the same order ==');
const PHONE = new Map();          // driver_id -> { route, stops }
for (const a of ((PLAN2 && PLAN2.assignments) || []).filter((x) => x.stops.length)) {
  const drv = DRIVERS.find((d) => d.id === a.driver_id);
  const cur = await req('/api/driver/route/current?date=' + DAY, { token: drv.token });
  const stops = ((cur.data && cur.data.stops) || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
  PHONE.set(a.driver_id, { route: (cur.data && cur.data.route) || {}, stops });
  eq('  ' + a.driver_id.slice(0, 12) + ' phone order = approved plan order',
    stops.map((s) => s.order_id), a.stops.map((s) => s.order_id));
  const route = ROUTES.get(a.driver_id);
  const detail = route ? await req('/api/operator/routes/' + route.id) : { data: null };
  eq('    = the Operator\'s approved route', stops.map((s) => s.order_id),
    ((detail.data && detail.data.stops) || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence).map((s) => s.order_id));
  eq('    with the approved COUNT / NO COUNT', ((PHONE.get(a.driver_id).route.barn_events) || []).map((e) => [e.count, e.count_target_pieces]),
    (a.barn_events || []).map((e) => [e.count, e.count_target_pieces]));
}
eq('the pinned customer is first on the phone', PIN_DRIVER && ((PHONE.get(PIN_DRIVER.driver_id) || {}).stops || [])[0] &&
  PHONE.get(PIN_DRIVER.driver_id).stops[0].order_id, PINNED);
eq('six stops across the phones', [...PHONE.values()].reduce((n, p) => n + p.stops.length, 0), 6);

/* ======================================================================== */
console.log('\n== step 10: readiness ==');
/* What the server can prove. The cold, offline open of the Driver app (READY
   FOR TOMORROW) is a browser fact and is proven in
   tests/browser/one-driver-truth.browser.mjs; the server's half is the phone's
   receipt and the Operator's one-word board. */
for (const [driverId, p] of PHONE) {
  const drv = DRIVERS.find((d) => d.id === driverId);
  const rc = await req('/api/driver/phone-ready', { token: drv.token, body: {
    for_date: DAY, app_build: 'acceptance-rehearsal', cache_generation: 'acceptance', verdict: 'READY', reason_codes: [],
    sw_controlling: true, cache_complete: true, storage_persisted: true, storage_probe: true, queue_probe: true,
    queue_corrupt: false, identity_ok: true, route_id: p.route.route_id, route_version: p.route.version,
    local_route_id: p.route.route_id, local_route_version: p.route.version,
    stop_count_server: p.stops.length, stop_count_local: p.stops.length, truck_matches: true,
    unsent_events: 0, dead_events: 0 } });
  eq('  ' + driverId.slice(0, 12) + ' phone reports READY for the approved version', rc.data && [rc.status, rc.data.verdict], [200, 'READY'], rc.data);
  const back = await req('/api/driver/phone-ready', { token: drv.token });
  eq('    and the server keeps that receipt', back.data && back.data.readiness &&
    [back.data.readiness.verdict, back.data.readiness.route_id, Number(back.data.readiness.route_version)],
    ['READY', p.route.route_id, Number(p.route.version)]);
}
{
  const board = await req('/api/operator/readiness?date=' + DAY);
  const mine = ((board.data && board.data.drivers) || []).filter((d) => PHONE.has(d.driver_id));
  eq('the Operator readiness board lists every working driver with the approved route', mine.filter((d) => d.route_status === 'APPROVED').length, PHONE.size, mine);
}

/* ======================================================================== */
console.log('\n== step 11: loading, with COUNT where the plan says COUNT ==');
/* The follow-up clock (step 17) runs on each stop's COMPLETE time, so half the
   stops are finished "26 hours ago" and half "23 hours ago", in sequence. */
/* The day-after clock (step 17, day-after-1) is the next GEORGIA calendar day after each stop's COMPLETE, so half the stops
   are finished yesterday (due now) and half earlier today (not yet): never "26 hours" and "23 hours", which fall on either
   side of midnight depending on when the suite runs. */
const { businessDayRange, businessToday: bizToday } = await import('../../functions/_lib/business-date.mjs');
const DAY_START = Date.parse(businessDayRange(bizToday()).startIso);
const T_EARLY = DAY_START - 12 * HOUR;                                      // yesterday afternoon, Georgia
const T_LATE = Math.max(DAY_START + 60000, Date.now() - 100 * 60000);       // earlier today, Georgia
const CASH = new Set(), NO_PAY = new Set(), EARLY = new Set(), LATE = new Set(), EARLY_ORD = new Set(), LATE_ORD = new Set();
let stopIndex = 0;
const depart = async (drv, routeId) => {
  let dep = await req('/api/driver/readiness', { token: drv.token, body: { date: DAY, action: 'DEPART', route_id: routeId } });
  for (const m of ((dep.data && dep.data.error && dep.data.error.missing) || [])) {
    await req('/api/driver/readiness', { token: drv.token, body: { date: DAY, item_key: m.key, state: 'CONFIRMED',
      phase: 'DEPARTURE', route_id: routeId, write_key: 'accept-' + stamp + '-rdy-' + drv.id + '-' + m.key } });
  }
  if (dep.status !== 200) dep = await req('/api/driver/readiness', { token: drv.token, body: { date: DAY, action: 'DEPART', route_id: routeId } });
  return dep;
};
const load = (drv, routeId, idx, event, extra = {}) => req('/api/driver/load', { token: drv.token, body: {
  route_id: routeId, load_index: idx, event, write_key: 'accept-' + stamp + '-' + routeId + '-' + idx + '-' + event, ...extra } });

let countProvedRefused = false;
const completedResults = [];
for (const [driverId, p] of PHONE) {
  const drv = DRIVERS.find((d) => d.id === driverId);
  const routeId = p.route.route_id;
  const dep = await depart(drv, routeId);
  eq('  ' + driverId.slice(0, 12) + ' leaves the barn', dep.status, 200, dep.data);
  const events = p.route.barn_events || [];
  for (let li = 1; li <= events.length; li++) {
    const ev = events[li - 1];
    const started = await load(drv, routeId, li, 'LOAD_STARTED');
    ok('    load ' + li + ' (' + ev.count + ') is loaded', started.status < 300, started.data);
    if (ev.count === 'COUNT') {
      const began = new Date(Date.now() - 8 * 60000).toISOString(), ended = new Date().toISOString();
      const c = await load(drv, routeId, li, 'LOAD_COUNTED', { counted_pieces: Number(ev.count_target_pieces), count_started_at: began, count_completed_at: ended });
      ok('    and counted to its target of ' + ev.count_target_pieces, c.status < 300 && c.data && c.data.recorded !== false, c.data);
    } else if (!countProvedRefused) {
      const bad = await load(drv, routeId, li, 'LOAD_COUNTED', { counted_pieces: 210 });
      eq('    a count on a NO COUNT load is refused', bad.status, 400, bad.data);
      countProvedRefused = true;
    }
    const left = await load(drv, routeId, li, 'LEFT_BARN');
    ok('    and leaves the barn', left.status < 300, left.data);

    /* ================================================================== */
    if (li === 1) console.log('\n== step 12: deliveries (' + driverId.slice(0, 12) + ') ==');
    for (const s of p.stops.filter((x) => Number(x.load_index) === li)) {
      const early = stopIndex % 2 === 0;
      const base = (early ? T_EARLY : T_LATE) + stopIndex * 60000 * 5;
      const at = (m) => new Date(base + m * 60000).toISOString();
      const cash = stopIndex % 2 === 0;
      (early ? EARLY : LATE).add(s.stop_id);
      (early ? EARLY_ORD : LATE_ORD).add(s.order_id);
      (cash ? CASH : NO_PAY).add(s.order_id);
      stopIndex++;
      const post = (type, tm, payload = {}) => req('/api/driver/events', { token: drv.token, body: {
        event_id: 'accept-' + stamp + '-' + s.stop_id + '-' + type, route_stop_id: s.stop_id, event_type: type,
        payload, client_created_at: tm } });
      await post('ARRIVED', at(0));
      await post('PARKED', at(1));
      await post('DELIVERED', at(40), { pieces: 210 });
      if (cash) await post('PAYMENT', at(41), { method: 'CASH' });
      const done = await post('COMPLETE', at(42));
      const r0 = done.data && done.data.results && done.data.results[0];
      completedResults.push(r0);
      ok('      ' + (cash ? 'CASH reported, ' : 'no payment reported, ') + 'the stop completes', done.status < 300 && r0 && r0.ok === true, done.data);
    }
    if (li < events.length) {
      /* ============================================================== */
      console.log('\n== step 13: the reload, and the next stops continue (' + driverId.slice(0, 12) + ') ==');
      const back = await load(drv, routeId, li, 'RETURNED_TO_BARN');
      ok('    the truck comes back for load ' + (li + 1), back.status < 300, back.data);
    }
  }
}
{
  const obs = (await rows('capacity_observations')).filter((r) => [...PHONE.values()].some((p) => p.route.route_id === r.route_id));
  const reloadRoutes = [...PHONE.values()].filter((p) => (p.route.barn_events || []).length > 1);
  eq('each reload filed exactly one proven load (what it delivered)', obs.length,
    reloadRoutes.reduce((n, p) => n + p.route.barn_events.length - 1, 0), obs.map((o) => [o.kind, o.je]));
  const countRows = (await rows('route_load_events')).filter((r) => r.event === 'LOAD_COUNTED' && [...PHONE.values()].some((p) => p.route.route_id === r.route_id));
  eq('one COUNT row per route, on its COUNT load', countRows.length, PHONE.size);
  for (const [driverId, p] of PHONE) {
    const detail = await req('/api/operator/routes/' + p.route.route_id);
    eq('  ' + driverId.slice(0, 12) + ' every stop on the approved route is COMPLETE',
      ((detail.data && detail.data.stops) || []).every((s) => s.status === 'COMPLETE') && ((detail.data && detail.data.stops) || []).length === p.stops.length, true);
  }
}

/* ======================================================================== */
console.log('\n== step 14: FINISH DAY closes once ==');
const CLOSES = new Map();
for (const [driverId, p] of PHONE) {
  const drv = DRIVERS.find((d) => d.id === driverId);
  const closedAt = new Date(Date.now() + 6.5 * HOUR).toISOString();
  const body = { route_id: p.route.route_id, closed_at: closedAt, return_kind: 'BARN', return_at: closedAt,
    money_handoff: 'DONE', property_handoff: 'DONE', stops_total: p.stops.length, stops_settled: p.stops.length,
    write_key: 'dayclose:' + p.route.route_id + ':' + stamp };
  const r = await req('/api/driver/day-close', { token: drv.token, body });
  eq('  ' + driverId.slice(0, 12) + ' closes the day', r.data && [r.status, r.data.duplicate], [200, false], r.data);
  ok('    and is told pay went for review, never that he was paid',
    /sent for review/i.test(String(r.data && r.data.pay_says)) && !/\bpaid\b/i.test(String(r.data && r.data.pay_says)), r.data && r.data.pay_says);
  CLOSES.set(driverId, { body, drv, closedAt });
}
{
  const [driverId, c] = [...CLOSES][0];
  const again = await req('/api/driver/day-close', { token: c.drv.token, body: c.body });
  eq('a replayed FINISH DAY is the same close', again.data && [again.status, again.data.duplicate, again.data.close && again.data.close.closed_at],
    [200, true, c.closedAt]);
  const closeRows = (await rows('route_day_close')).filter((r) => [...PHONE.values()].some((p) => p.route.route_id === r.route_id));
  eq('  one close row per route, however many syncs', closeRows.length, PHONE.size);
}

/* ======================================================================== */
console.log('\n== step 15: orders completed, one charge each, reported is not received ==');
{
  const ords = (await rows('orders')).filter((o) => ORDERS.includes(o.id));
  eq('every order is COMPLETED', ords.filter((o) => o.order_status === 'COMPLETED').length, 6, ords.map((o) => o.order_status));
  const rev = (await rows('revenue_entries')).filter((r) => r.status !== 'VOID');
  orderList = await ordersById();
  for (const id of ORDERS) {
    const mine = rev.filter((r) => r.order_id === id || r.source_key === 'HSF-ORDER-' + id);
    const due = Number((orderList.find((o) => o.id === id) || {}).amount_due_cents);
    eq('  ' + id.slice(0, 14) + ' exactly one charge, keyed HSF-ORDER, the order\'s due, nothing verified received, ' + (CASH.has(id) ? 'cash awaiting Bray' : 'unpaid'),
      mine.map((r) => [r.source_key === 'HSF-ORDER-' + id, Number(r.amount_cents), Number(r.received_cents), r.status]),
      [[true, due, 0, CASH.has(id) ? 'AWAITING_CONFIRMATION' : 'UNPAID']]);
  }
  eq('a COMPLETE replay is ignored and still books nothing', await (async () => {
    const [driverId, p] = [...PHONE][0];
    const drv = DRIVERS.find((d) => d.id === driverId);
    const s = p.stops[0];
    const r = await req('/api/driver/events', { token: drv.token, body: { event_id: 'accept-' + stamp + '-' + s.stop_id + '-COMPLETE',
      route_stop_id: s.stop_id, event_type: 'COMPLETE', payload: {}, client_created_at: new Date().toISOString() } });
    const n = (await rows('revenue_entries')).filter((x) => x.status !== 'VOID' && (x.order_id === s.order_id || x.source_key === 'HSF-ORDER-' + s.order_id)).length;
    return [r.data && r.data.results && r.data.results[0] && r.data.results[0].status, n];
  })(), ['DUPLICATE_IGNORED', 1]);
}

/* ======================================================================== */
console.log('\n== step 16: pay review is waiting for Bray, and nobody is paid ==');
{
  const ppl = ((await req('/api/operator/back-office?view=people-to-pay')).data || {}).people || [];
  for (const [driverId, p] of PHONE) {
    const r = ((await req('/api/operator/back-office?view=pay-readiness&route_id=' + p.route.route_id)).data || {}).readiness || {};
    eq('  ' + driverId.slice(0, 12) + ' route is READY_TO_PAY with an amount owed', [r.state, Number(r.owed_cents) > 0, !!r.compensation_id], ['READY_TO_PAY', true, true], r);
    const item = ppl.filter((x) => x.driver_id === driverId);
    eq('    one item on PEOPLE TO PAY, from the app', item.map((x) => x.from_the_app), [true]);
  }
  const comp = (await rows('employee_compensation')).filter((c) => PHONE.has(c.driver_id));
  eq('  no compensation is marked paid', comp.filter((c) => String(c.status).toUpperCase() === 'PAID').length, 0, comp.map((c) => c.status));
}

/* ======================================================================== */
console.log('\n== step 17: the day after is due the next Georgia day, not before ==');
{
  const due = ((await req('/api/operator/messages?type=DAY_AFTER')).data || {}).items || [];
  const fu = (orderId) => due.filter((d) => d.type === 'FOLLOW_UP' && d.order_id === orderId);
  for (const id of EARLY_ORD) eq('  a stop completed yesterday owes exactly one check-in, not marked late',
    fu(id).map((d) => d.overdue_words), ['']);
  for (const id of LATE_ORD) eq('  a stop completed earlier today owes nothing yet', fu(id).length, 0);
  ok('  both sides of the boundary were exercised', EARLY_ORD.size > 0 && LATE_ORD.size > 0, { early: EARLY_ORD.size, late: LATE_ORD.size });
}

/* ======================================================================== */
console.log('\n== step 18: Revenue Track lines to add (a helper, never a write) ==');
{
  orderList = await ordersById();
  const prev = await req('/api/operator/money-truth', { body: { action: 'TRACKER_PREVIEW', from: DAY, rows: [] } });
  eq('the preview is a dry run that writes nothing external', prev.data && [prev.status, prev.data.dry_run, prev.data.wrote_external], [200, true, false]);
  const plan = (prev.data && prev.data.plan) || [];
  for (const id of ORDERS) {
    const mine = plan.filter((x) => x.order_id === id);
    const due = Number((orderList.find((o) => o.id === id) || {}).amount_due_cents) / 100;
    eq('  ' + id.slice(0, 14) + ' listed once as ADD, Due ' + due + ', Paid blank, in the sheet\'s own columns',
      mine.map((x) => [x.action, x.would_write && x.would_write.Due, x.would_write && x.would_write.Paid, x.would_write && Object.keys(x.would_write).join(','), x.business_date]),
      [['ADD', String(due), '', 'Name,Date,Order,Due,Paid', DAY]]);
  }
}

/* ======================================================================== */
console.log('\n== step 19: the fallback packet is the approved day ==');
{
  const pk = await req('/api/operator/fallback-packet?date=' + DAY);
  eq('the packet is available', pk.data && [pk.status, pk.data.unavailable], [200, null], pk.data && pk.data.unavailable);
  const drivers = (pk.data && pk.data.drivers) || [];
  eq('  with every working driver', drivers.map((d) => d.driver_id).sort(), [...PHONE.keys()].sort());
  /* The packet is for a person with a pen: it names customers, not order ids. */
  const nameOf = (id) => (orderList.find((o) => o.id === id) || {}).customer_name || null;
  for (const d of drivers) {
    const p = PHONE.get(d.driver_id);
    eq('  ' + String(d.driver_id).slice(0, 12) + ' customers in the approved order',
      (d.stops || []).slice().sort((x, y) => x.stop - y.stop).map((s) => s.customer_name),
      p ? p.stops.map((s) => nameOf(s.order_id)) : null);
  }
  eq('  and six customers to count against the Sheet', Number(pk.data && pk.data.stops), 6);
}

/* ======================================================================== */
console.log('\n== learning: the rehearsal taught nothing false and moved no standard ==');
{
  const routeIds = [...PHONE.values()].map((p) => p.route.route_id);
  const obs = (await rows('learning_observations')).filter((o) => routeIds.includes(o.route_id));
  ok('every observation from the day is graded and names its source events',
    obs.every((o) => ['ELIGIBLE', 'QUARANTINED', 'EXCLUDED'].includes(o.quality) && !!o.source_event_ids), obs.map((o) => [o.metric, o.quality]));
  ok('  none is the -1 sentinel', obs.every((o) => Number(o.observed_value) !== -1), obs.map((o) => o.observed_value));
  const svc = obs.filter((o) => o.metric === 'SERVICE_MINUTES');
  ok('  service times are the real 41 minutes PARKED to COMPLETE, not an invented gap',
    svc.every((o) => Math.round(Number(o.observed_value)) === 41), svc.map((o) => o.observed_value));
  eq('no standard was created or moved by the day', (await rows('standards_revisions')).length, standardsBefore);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
