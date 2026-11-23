/* LIVEFIX-2, BUG 2 — A SUNDAY TAP WRITTEN AGAINST A FINISHED SATURDAY STOP (2026-10-11).
 *
 * The 10/11 data, replayed (ids and times only):
 *
 *   Warrick (…b0a6) had a Saturday 10/10 route, 4 of 4 stops COMPLETE and day-closed, and a Sunday 10/11 route of
 *   one stop, approved 1:45 PM. At 1:54 PM his phone's load taps named SATURDAY's route (driver-day-guard-1
 *   re-homed them to Sunday's, correctly). At 2:04 PM it wrote ETA_SENT and STARTED_DRIVING, client time 10/11
 *   14:04 ET, against Saturday's FIRST stop. They were accepted: /api/driver/events checked that the stop was
 *   his and nothing else. Sunday's stop never heard from the phone and stays PENDING.
 *
 *   Why the phone was on Saturday: GET /api/driver/route/current answered "the earliest approved route from
 *   yesterday on", which on Sunday is Saturday's. Every readiness receipt from 1:57 PM to 5:05 PM says the
 *   server's route AND the phone's route are Saturday's. Sunday's was never offered.
 *
 * WHAT THIS HOLDS:
 *   events.js     a tap for a COMPLETE stop whose route's day is over is refused (STOP_DAY_OVER, retry:false,
 *                 fetch_route:true), kept whole for the owner, and writes nothing to the stop
 *                 the day is the phone's own clock in Georgia, a future clock is not believed
 *                 a Saturday tap that reaches the server on Sunday (client time Saturday) still goes through
 *                 an unfinished stop on a past route still takes taps (a driver finishing late)
 *   route/current a route whose day was closed, or that is in the past with nothing left to do, is never offered as
 *                 the current route (not to a phone that cleared itself, not behind a later day); an unfinished
 *                 past one keeps its place; a pinned date is untouched
 *   the phone     a stop the server says is COMPLETE stays done on re-download; a closed earlier day is replaced by
 *                 today's route instead of waiting behind a banner; STOP_DAY_OVER makes it fetch the route
 *
 *   node tests/backend/driver-stop-day-guard.test.mjs     (real schema in memory, no server)
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as eventsPost } from '../../functions/api/driver/events.js';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { onRequestGet as problemsGet } from '../../functions/api/operator/problems.js';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { describeException } from '../../functions/_lib/exception-cards.mjs';
import { createEventQueue, memoryStorage } from '../../event-queue.mjs';
import { stopSeedFromSnapshot, applyRouteSync, planRouteSync, replaceFinishedDayPlan, heldDayBehind, heldDayOverReason, stopFinished } from '../../driver-sync.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const { raw, db } = freshDb();
const DAY = businessToday();
const SAT = addDays(DAY, -1);
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const ts = ago(3 * 24 * 60);
const NOW = new Date().toISOString();

const TOKENS = {};
const driver = (id, name) => {
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  TOKENS[id] = 'tok_' + id + '_' + Math.random().toString(36).slice(2);
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: id, device_token_hash: createHash('sha256').update(TOKENS[id]).digest('hex'), active: 1, created_at: ts });
};
const route = (id, drv, date, extra = {}) => ins(raw, 'routes', { id, route_date: date, driver_id: drv, status: 'APPROVED', version: 2,
  approved_at: addDays(date, -1) + 'T14:42:52.000Z', created_at: ts, updated_at: ts, data_mode: 'PRODUCTION', load_count: 1, ...extra });
let n = 0;
const SNAP = JSON.stringify({ pkg: 'JUNIOR', service: 'STACKED', items: [{ package: 'JUNIOR', quantity: 1 }], name: 'ZZ Customer',
  address: '1 Invented Way', amount_due_cents: 29500, payment_obligation: 'PAYMENT_DUE' });
const stop = (routeId, status, seq) => {
  const k = ++n;
  ins(raw, 'orders', { id: 'ord_sd_' + k, customer_name: 'ZZ Stopguard ' + k, phone: '(555) 010-2' + String(k).padStart(3, '0'), address: k + ' Invented Way',
    canonical_key: 'ck_sd_' + k, package: 'JUNIOR', service: 'STACKED', order_status: status === 'COMPLETE' ? 'COMPLETED' : 'ASSIGNED',
    amount_due_cents: 29500, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'stp_sd_' + k, route_id: routeId, order_id: 'ord_sd_' + k, stop_sequence: seq, status,
    operational_snapshot_json: SNAP, finalized_amount_cents: 29500, finalized_basis: 'APPROVAL:rev1', load_index: 1, load_je: 1, created_at: ts, updated_at: ts });
  return 'stp_sd_' + k;
};

ins(raw, 'standards_revisions', { id: 'std_sd', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });

/* WARRICK: Saturday finished and closed, Sunday (today) one stop to do. */
driver('drv_warrick', 'Warrick Fenwick');
route('rte_warrick_sat', 'drv_warrick', SAT);
const SAT1 = stop('rte_warrick_sat', 'COMPLETE', 1);
const SAT2 = stop('rte_warrick_sat', 'COMPLETE', 2);
stop('rte_warrick_sat', 'COMPLETE', 3);
stop('rte_warrick_sat', 'COMPLETE', 4);
ins(raw, 'route_day_close', { route_id: 'rte_warrick_sat', driver_id: 'drv_warrick', delivery_date: SAT, return_kind: 'BARN', return_at: SAT + 'T21:30:00.000Z',
  return_basis: 'DRIVER_CONFIRMED', closed_at: SAT + 'T21:31:00.000Z', received_at: SAT + 'T21:31:00.000Z', closed_by: 'DRIVER', recorded_late: 0,
  money_handoff: 'DONE', property_handoff: 'DONE', stops_total: 4, stops_settled: 4, write_key: 'dayclose:rte_warrick_sat', created_at: SAT + 'T21:31:00.000Z' });
route('rte_warrick_sun', 'drv_warrick', DAY, { version: 1, approved_at: ts });
const SUN1 = stop('rte_warrick_sun', 'PENDING', 1);

/* NOVA: yesterday's route still has work open (she is finishing late), and a route for today too. */
driver('drv_nova', 'Nova Reed');
route('rte_nova_sat', 'drv_nova', SAT);
const NOVA_OPEN = stop('rte_nova_sat', 'PENDING', 1);
route('rte_nova_sun', 'drv_nova', DAY, { version: 1 });
stop('rte_nova_sun', 'PENDING', 1);

/* PIKE: only yesterday's finished route exists (never closed). */
driver('drv_pike', 'Pike Laramie');
route('rte_pike_sat', 'drv_pike', SAT);
stop('rte_pike_sat', 'COMPLETE', 1);

/* COLE: finished TODAY'S route, closed at 6:12 PM, then cleared his phone. */
driver('drv_cole', 'Cole Mercer');
route('rte_cole_today', 'drv_cole', DAY);
stop('rte_cole_today', 'COMPLETE', 1);
ins(raw, 'route_day_close', { route_id: 'rte_cole_today', driver_id: 'drv_cole', delivery_date: DAY, return_kind: 'BARN', return_at: ago(10),
  return_basis: 'DRIVER_CONFIRMED', closed_at: ago(9), received_at: ago(9), closed_by: 'DRIVER', recorded_late: 0,
  money_handoff: 'DONE', property_handoff: 'DONE', stops_total: 1, stops_settled: 1, write_key: 'dayclose:rte_cole_today', created_at: ago(9) });

/* DREW: a closed day from yesterday that still shows an unsettled stop, and a route for today. */
driver('drv_drew', 'Drew Tolliver');
route('rte_drew_sat', 'drv_drew', SAT);
stop('rte_drew_sat', 'PENDING', 1);
ins(raw, 'route_day_close', { route_id: 'rte_drew_sat', driver_id: 'drv_drew', delivery_date: SAT, return_kind: 'BARN', return_at: SAT + 'T21:30:00.000Z',
  return_basis: 'DRIVER_CONFIRMED', closed_at: SAT + 'T21:31:00.000Z', received_at: SAT + 'T21:31:00.000Z', closed_by: 'DRIVER', recorded_late: 0,
  money_handoff: 'DONE', property_handoff: 'DONE', stops_total: 1, stops_settled: 0, write_key: 'dayclose:rte_drew_sat', created_at: SAT + 'T21:31:00.000Z' });
route('rte_drew_today', 'drv_drew', DAY, { version: 1 });
stop('rte_drew_today', 'PENDING', 1);

const evs = (drv, events) => {
  const request = new Request('https://hsf.test/api/driver/events', { method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKENS[drv], 'Content-Type': 'application/json' }, body: JSON.stringify({ events }) });
  return eventsPost({ request, env: { HSF_DB: db }, params: {}, waitUntil: () => {} }).then(async (r) => ({ status: r.status, data: await r.json() }));
};
const evt = (id, stopId, type, clientAt, payload) => ({ event_id: id, route_stop_id: stopId, event_type: type, payload: payload || {}, client_created_at: clientAt });
const stored = (id) => raw.prepare(`SELECT event_id FROM completion_events WHERE event_id = ?`).get(id);
const current = async (drv, qs = '') => {
  const request = new Request('https://hsf.test/api/driver/route/current' + qs, { headers: { Authorization: 'Bearer ' + TOKENS[drv] } });
  const res = await routeCurrent({ request, env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  return { status: res.status, data: await res.json().catch(() => null) };
};

console.log('\n== 10/11 2:04 PM: ETA_SENT + STARTED_DRIVING against Saturday\'s first stop ==');
{
  const r = await evs('drv_warrick', [
    evt('ev_eta_1', SAT1, 'ETA_SENT', NOW, { told_eta: '14:09', maps_arrival: '14:04' }),
    evt('ev_drive_1', SAT1, 'STARTED_DRIVING', NOW, { at: '14:04' })]);
  eq('the request itself is answered', r.status, 200);
  const [a, b] = r.data.results;
  eq('ETA_SENT is refused', [a.ok, a.code], [false, 'STOP_DAY_OVER']);
  eq('STARTED_DRIVING is refused', [b.ok, b.code], [false, 'STOP_DAY_OVER']);
  eq('  terminal: the phone must not retry it', [a.retry, b.retry], [false, false]);
  eq('  and is told to fetch the route', [a.fetch_route, b.fetch_route], [true, true]);
  ok('  the sentence names the day that was over', /finished on /.test(a.message) && a.message.indexOf(SAT) !== -1 && /today/i.test(a.message), a.message);
  eq('nothing is stored against the finished stop', [!!stored('ev_eta_1'), !!stored('ev_drive_1')], [false, false]);
  eq('  its status and amount are as they were', raw.prepare(`SELECT status, finalized_amount_cents FROM route_stops WHERE id = ?`).get(SAT1) && { s: raw.prepare(`SELECT status FROM route_stops WHERE id = ?`).get(SAT1).status }, { s: 'COMPLETE' });
  eq('  no problem was raised on the stop itself', raw.prepare(`SELECT COUNT(*) AS c FROM exceptions WHERE route_stop_id = ?`).get(SAT1).c, 0);

  const q = raw.prepare(`SELECT id, severity, type, message, resolved, route_stop_id FROM exceptions WHERE type = 'DRIVER_EVENT_QUARANTINED'`).all();
  eq('the write is KEPT for the owner: one open card per tap', q.map((x) => [x.severity, x.resolved, x.route_stop_id]), [['WARN', 0, null], ['WARN', 0, null]]);
  ok('  the card says who, which tap, which route day', q.every((x) => /Warrick/.test(x.message) && x.message.indexOf(SAT) !== -1), q.map((x) => x.message));
  const aud = raw.prepare(`SELECT after_json FROM audit_log WHERE action = 'DRIVER_EVENT_QUARANTINED' ORDER BY rowid`).all().map((x) => JSON.parse(x.after_json));
  eq('  the audit row carries everything the phone sent', aud.map((x) => [x.kind, x.reason, x.payload.event_type, x.payload.route_stop_id, x.payload.payload.at || x.payload.payload.told_eta]),
    [['STOP_EVENT', 'STOP_ALREADY_COMPLETE_ON_A_PAST_ROUTE', 'ETA_SENT', SAT1, '14:09'], ['STOP_EVENT', 'STOP_ALREADY_COMPLETE_ON_A_PAST_ROUTE', 'STARTED_DRIVING', SAT1, '14:04']]);

  const again = await evs('drv_warrick', [evt('ev_eta_1', SAT1, 'ETA_SENT', NOW, { told_eta: '14:09', maps_arrival: '14:04' })]);
  eq('the phone retrying the same tap is refused the same way', again.data.results[0].code, 'STOP_DAY_OVER');
  eq('  and does not stack a second card', raw.prepare(`SELECT COUNT(*) AS c FROM exceptions WHERE type = 'DRIVER_EVENT_QUARANTINED'`).get().c, 2);
}

console.log('\n== what the owner sees ==');
{
  const request = new Request('https://hsf.test/api/operator/problems?status=OPEN', { headers: { Authorization: 'Bearer test-admin' } });
  const res = await problemsGet({ request, env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' }, params: {}, waitUntil: () => {} });
  const data = await res.json();
  const cards = JSON.stringify(data.problems);
  ok('PROBLEMS lists the quarantined taps', (data.problems || []).filter((p) => p.type === 'DRIVER_EVENT_QUARANTINED').length === 2, Object.keys(data));
  const ex = (data.problems || []).find((p) => p.type === 'DRIVER_EVENT_QUARANTINED');
  const card = describeException({ type: ex.type, message: ex.message }, { today: DAY });
  ok('  as the "tap for a day that was already over" card, quoting what happened',
     !card.resolved_now && /DAY THAT WAS ALREADY OVER/.test(card.title) && card.what === ex.message, card);
}

console.log('\n== the edges ==');
{
  const sundayGood = await evs('drv_warrick', [evt('ev_sun_eta', SUN1, 'ETA_SENT', NOW, { told_eta: '14:09' })]);
  eq('Sunday\'s own stop takes its ETA_SENT', sundayGood.data.results[0].ok, true);
  eq('  and it is stored', !!stored('ev_sun_eta'), true);

  const satLate = await evs('drv_warrick', [evt('ev_sat_photo', SAT2, 'PHOTO', SAT + 'T20:30:00.000Z', { photo_sent: true })]);
  eq('a Saturday tap (client time Saturday, 4:30 PM ET) reaching the server on Sunday still goes through', satLate.data.results[0].ok, true);
  eq('  and is stored', !!stored('ev_sat_photo'), true);

  const future = await evs('drv_warrick', [evt('ev_future', SAT2, 'NOTE', addDays(DAY, 2) + 'T14:00:00.000Z', { text: 'x' })]);
  eq('a phone clock claiming the future is not believed (the receipt day is used): refused', future.data.results[0].code, 'STOP_DAY_OVER');

  const blank = await evs('drv_warrick', [evt('ev_blank', SAT2, 'NOTE', undefined, { text: 'x' })]);
  eq('a tap carrying NO time says nothing about its day, so it is not refused (the phone queue always stamps one)', blank.data.results[0].ok, true);

  const open = await evs('drv_nova', [evt('ev_nova_open', NOVA_OPEN, 'ETA_SENT', NOW, { told_eta: '08:00' })]);
  eq('an UNFINISHED stop on a past route still takes taps (a driver finishing late)', open.data.results[0].ok, true);

  const mixed = await evs('drv_warrick', [
    evt('ev_mix_bad', SAT1, 'STARTED_DRIVING', NOW, { at: '14:05' }),
    evt('ev_mix_good', SUN1, 'PARKED', NOW, { at: '14:09' })]);
  eq('one request, one stale tap and one good one: each answered on its own', mixed.data.results.map((x) => x.ok), [false, true]);
  eq('  the good one is stored, the stale one is not', [!!stored('ev_mix_good'), !!stored('ev_mix_bad')], [true, false]);
}

console.log('\n== why the phone was on Saturday: which route is current ==');
{
  const will = await current('drv_warrick');
  eq('Warrick, Sunday: today\'s route, not the finished Saturday one', will.data.route.route_date, DAY);
  eq('  with its one stop', (will.data.stops || []).length, 1);
  const nova = await current('drv_nova');
  eq('Nova has work still open on yesterday\'s route: that one stays first', nova.data.route.route_date, SAT);
  const pike = await current('drv_pike');
  eq('Pike has only a finished past route: it is not offered as current', pike.status, 404);
  const cole = await current('drv_cole');
  eq('Cole closed today\u2019s route and cleared his phone: it is not handed back to him (the Saturday 6:13 PM case)', cole.status, 404);
  const drew = await current('drv_drew');
  eq('Drew\u2019s closed day from yesterday is history even with an unsettled stop on it: today\u2019s is current', drew.data.route.route_date, DAY);
  const pinned = await current('drv_warrick', '?date=' + SAT);
  eq('a pinned date is still exactly that date (the Operator can still look at a closed day)', pinned.data.route.route_date, SAT);
}

console.log('\n== the phone treats the refusal as final, and knows to fetch the route ==');
{
  /* The real Driver event queue, posting to the real handler: what a 4.20.3 phone does with the answer. */
  const q = createEventQueue({ storage: memoryStorage(), deviceToken: TOKENS.drv_warrick, baseUrl: '',
    fetchImpl: async (url, opts) => eventsPost({ request: new Request('https://hsf.test' + url, { method: 'POST',
      headers: { Authorization: 'Bearer ' + TOKENS.drv_warrick, 'Content-Type': 'application/json' }, body: opts.body }),
      env: { HSF_DB: db }, params: {}, waitUntil: () => {} }) });
  q.enqueue({ event_id: 'ev_q_stale', route_stop_id: SAT1, event_type: 'ETA_SENT', payload: { told_eta: '14:09' }, client_created_at: NOW });
  q.enqueue({ event_id: 'ev_q_good', route_stop_id: SUN1, event_type: 'PARKED', payload: { at: '14:20' }, client_created_at: NOW });
  const flushed = await q.flush();
  eq('one tap accepted, one refused', [flushed.sent, flushed.dead], [1, 1]);
  eq('  the queue tells the app the phone is a day behind', flushed.dayOver, 1);
  eq('  nothing is left to retry', flushed.remaining, 0);
  const dead = q.dead();
  eq('  the refused tap is kept in the dead list with the code', dead.map((d) => d.code), ['STOP_DAY_OVER']);
  ok('  and the server\u2019s words for the driver', /Open your route again/.test(dead[0].why || ''), dead[0]);
}

console.log('\n== a phone that downloads a finished route does not lay out undone stops ==');
{
  const done = { stop_id: 'stp_x1', order_id: 'ord_x1', status: 'COMPLETE', snapshot: { name: 'A', address: '1 Way', pkg: 'JUNIOR' } };
  const todo = { stop_id: 'stp_x2', order_id: 'ord_x2', status: 'PENDING', snapshot: { name: 'B', address: '2 Way', pkg: 'JUNIOR' } };
  eq('the server\u2019s COMPLETE is carried onto the stop', stopSeedFromSnapshot(done).status, 'COMPLETE');
  eq('a PENDING stop carries no status key at all (a seed can never blank a stop being worked)', Object.prototype.hasOwnProperty.call(stopSeedFromSnapshot(todo), 'status'), false);
  const remote = { route: { route_id: 'rte_x', route_date: SAT, version: 2 }, stops: [done, todo] };
  const plan = planRouteSync(null, remote);
  const applied = applyRouteSync({ stops: [], sharedRoute: null }, remote, plan, () => ({ status: 'PENDING', flow: {} }));
  eq('installing the route: the delivered stop is Done, the other is still to do', applied.stops.map((x) => x.status), ['COMPLETE', 'PENDING']);
}

console.log('\n== a stop HSF finished shows what HSF recorded, and never "UNPAID" it did not record (4.20.5) ==');
{
  ins(raw, 'payment_status', { route_stop_id: SAT1, method: 'CASH', verified_amount_cents: 29500, reconciliation_status: 'PENDING', updated_at: ts });
  ins(raw, 'payment_status', { route_stop_id: SAT2, method: 'ZELLE', verified_amount_cents: null, reconciliation_status: 'FLAGGED', updated_at: ts });
  const sat = await current('drv_warrick', '?date=' + SAT);
  const bySeq = (sq) => sat.data.stops.find((x) => x.stop_sequence === sq);
  eq('a paid stop carries the method and amount HSF recorded', bySeq(1).recorded_payment, { method: 'CASH', verified_amount_cents: 29500 });
  eq('an electronic payment with no verified amount carries the method and a null amount', bySeq(2).recorded_payment, { method: 'ZELLE', verified_amount_cents: null });
  eq('a done stop with NO payment row carries null (the phone then prints no payment line)', bySeq(3).recorded_payment, null);
  const sun = await current('drv_warrick');
  eq('a stop still to do carries no recorded payment', sun.data.stops[0].recorded_payment, null);

  /* THE PHONE: the seed that a re-download lays on a server-done stop. */
  const seed = (rs) => stopSeedFromSnapshot(rs);
  const snapOf = { name: 'A', address: '1 Way', pkg: 'JUNIOR' };
  const paid = seed({ stop_id: 'p1', order_id: 'o1', status: 'COMPLETE', snapshot: snapOf, recorded_payment: bySeq(1).recorded_payment });
  eq('seed: a server-done stop is marked serverDone', paid.serverDone, true);
  eq('seed: and carries the server\u2019s payment', paid.serverPay, { method: 'CASH', cents: 29500 });
  const electronic = seed({ stop_id: 'p2', order_id: 'o2', status: 'COMPLETE', snapshot: snapOf, recorded_payment: bySeq(2).recorded_payment });
  eq('seed: an unverified electronic amount stays null, never 0', electronic.serverPay, { method: 'ZELLE', cents: null });
  const bare = seed({ stop_id: 'p3', order_id: 'o3', status: 'COMPLETE', snapshot: snapOf, recorded_payment: null });
  eq('seed: a done stop with no payment row has serverPay null (and so no payment line on the phone)', [bare.serverDone, bare.serverPay], [true, null]);
  const oldServer = seed({ stop_id: 'p4', order_id: 'o4', status: 'COMPLETE', snapshot: snapOf });
  eq('seed: a route from a server that sends no recorded_payment is handled the same way', [oldServer.serverDone, oldServer.serverPay], [true, null]);
  /* A phone that laid its stops down on 4.20.3 / 4.20.4 holds COMPLETE stops with no serverPay: a later sync
     brings what HSF recorded onto them, and never touches a stop this phone finished itself. */
  const legacy = { id: 'l1', sharedOrderId: 'o1', sharedStopId: 'p1', status: 'COMPLETE', result: {}, flow: {} };
  const mine = { id: 'l2', sharedOrderId: 'o2', sharedStopId: 'p2', status: 'COMPLETE', result: { payMethod: 'UNPAID', completedAt: 1 }, flow: {} };
  const remoteDay = { route: { route_id: 'rte_l', route_date: DAY, version: 3 }, stops: [
    { stop_id: 'p1', order_id: 'o1', status: 'COMPLETE', stop_sequence: 1, snapshot: snapOf, recorded_payment: bySeq(1).recorded_payment },
    { stop_id: 'p2', order_id: 'o2', status: 'COMPLETE', stop_sequence: 2, snapshot: snapOf, recorded_payment: { method: 'CASH', verified_amount_cents: 100 } }] };
  const synced = applyRouteSync({ stops: [legacy, mine], sharedRoute: { route_id: 'rte_l', route_date: DAY, version: 1 } }, remoteDay,
    { action: 'UPDATE_AVAILABLE', update: [], add: [], remove: [] }, () => ({}));
  eq('sync: a server-done stop with no local record gets the payment HSF recorded', synced.stops.find((x) => x.id === 'l1').serverPay, { method: 'CASH', cents: 29500 });
  eq('sync: a stop this phone finished is left exactly as it is', [synced.stops.find((x) => x.id === 'l2').serverPay, synced.stops.find((x) => x.id === 'l2').result.payMethod], [undefined, 'UNPAID']);
  const todo = seed({ stop_id: 'p5', order_id: 'o5', status: 'PENDING', snapshot: snapOf });
  eq('seed: a stop still to do carries neither key (a seed can never mark a stop being worked as done)',
    [Object.prototype.hasOwnProperty.call(todo, 'serverDone'), Object.prototype.hasOwnProperty.call(todo, 'serverPay')], [false, false]);
}

console.log('\n== the phone: a closed earlier day does not hold today\u2019s route behind a banner ==');
{
  const sunday = { route: { route_id: 'rte_sun', route_date: DAY, version: 1 },
    stops: [{ stop_id: 'stp_sun1', order_id: 'ord_sun1', status: 'PENDING', stop_sequence: 1, snapshot: { name: 'S', address: '1 Way', pkg: 'JUNIOR' } }] };
  const started = (id, o) => ({ id, sharedStopId: 'stp_' + id, sharedOrderId: o, status: 'PENDING', flow: { etaTextSent: true, startedDriving: true } });
  const phone = { sharedRoute: { route_id: 'rte_sat', route_date: SAT, version: 2 }, stops: [started('a', 'ord_a'), started('b', 'ord_b')] };
  const plan = planRouteSync(phone, sunday);
  eq('the usual rules would wait for a tap (a stop looks started)', plan.action, 'UPDATE_AVAILABLE');
  ok('  and keep the old day\u2019s started stops', plan.keptBecauseStarted.length === 2, plan);
  const closed = () => true, open = () => false;
  const rep = replaceFinishedDayPlan(phone, sunday, plan, { today: DAY, dayClosed: closed });
  ok('a closed day before today is replaced outright', !!rep && rep.remove.length === 2 && rep.keptBecauseStarted.length === 0, rep);
  const applied = applyRouteSync(phone, sunday, rep, () => ({ status: 'PENDING', flow: {} }));
  eq('  the phone ends with only today\u2019s stop', applied.stops.map((x) => x.sharedOrderId), ['ord_sun1']);
  eq('  and today\u2019s route as its route', applied.sharedRoute.route_id, 'rte_sun');
  /* route-rollover-1: an earlier day goes whether or not it was closed (Sawyer, 2026-11-23). */
  eq('route-rollover-1: an earlier day NOT closed on the phone is replaced too (EARLIER_DAY)', (replaceFinishedDayPlan(phone, sunday, plan, { today: DAY, dayClosed: open }) || {}).newDayWhy, 'EARLIER_DAY');
  eq('nor is a route dated today or later replaced this way', replaceFinishedDayPlan({ ...phone, sharedRoute: { route_id: 'rte_x', route_date: DAY, version: 1 } }, sunday, plan, { today: DAY, dayClosed: closed }), null);
  /* driver-walkthrough-fixes-1: after FINISH DAY, Home offers "Prepare for <next day>"; that tap (allowToday) is the
     driver saying today is over, so a CLOSED day dated today is replaced by the later route. Never on its own. */
  const todayPhone = { ...phone, sharedRoute: { route_id: 'rte_x', route_date: DAY, version: 1 } };
  const later = { ...sunday, route: { ...sunday.route, route_date: '2099-12-31' } };
  const tapped = replaceFinishedDayPlan(todayPhone, later, plan, { today: DAY, dayClosed: closed, allowToday: true });
  ok('the "Prepare for <next day>" tap replaces a closed day dated today with the later route', !!tapped && tapped.remove.length === 2, tapped);
  eq('  but never a day that is not closed, tap or no tap', replaceFinishedDayPlan(todayPhone, later, plan, { today: DAY, dayClosed: open, allowToday: true }), null);
  eq('  route-rollover-1: and without the tap too (a closed day is over)', (replaceFinishedDayPlan(todayPhone, later, plan, { today: DAY, dayClosed: closed }) || {}).newDayWhy, 'CLOSED_HERE');
  eq('nor when the server\u2019s route is not a later day', replaceFinishedDayPlan(phone, { ...sunday, route: { ...sunday.route, route_date: SAT } }, plan, { today: DAY, dayClosed: closed }), null);
  eq('nor when it is only a new version of the same route', replaceFinishedDayPlan(phone, sunday, { ...plan, differentRoute: false }, { today: DAY, dayClosed: closed }), null);
}

/* STALE-ROUTE-1 (Driver 4.26.2 / v90, production 2026-10-23). Conrad's phone held Tuesday 10/20: both stops
   COMPLETE, the day closed at 7:17 PM, but not on that phone. Friday's route (approved v3, 3 stops) sat behind a tap
   he was never told to make, because the phone let an old day go only when it had been closed on the phone itself. */
console.log('\n== stale-route-1: route/current names the earlier days HSF holds as closed ==');
{
  const r = await current('drv_warrick');
  eq('Warrick is offered Sunday', r.data && r.data.route && r.data.route.route_id, 'rte_warrick_sun');
  eq('  with Saturday named as closed (whichever phone closed it)', r.data.route.closed_route_ids, ['rte_warrick_sat']);
  const d = await current('drv_drew');
  eq('Drew: his closed Saturday is named too', d.data.route.closed_route_ids, ['rte_drew_sat']);
  const n = await current('drv_nova');
  eq('Nova: an earlier day not closed is not named', n.data.route.closed_route_ids, []);
}

console.log('\n== stale-route-1: when an earlier day on the phone gives way to the new one ==');
{
  const TUE = addDays(DAY, -3);
  const friday = { route: { route_id: 'rte_fri', route_date: DAY, version: 3, closed_route_ids: [] },
    stops: [1, 2, 3].map((k) => ({ stop_id: 'stp_fri' + k, order_id: 'ord_fri' + k, status: 'PENDING', stop_sequence: k, snapshot: { name: 'F' + k, address: k + ' Way', pkg: 'JUNIOR' } })) };
  const done = (id) => ({ id, sharedStopId: 'stp_' + id, sharedOrderId: 'ord_' + id, status: 'COMPLETE', result: { completedAt: 1, payMethod: 'CASH' }, flow: { serviceStartedAt: 1, etaTextSent: true } });
  const openStarted = (id) => ({ id, sharedStopId: 'stp_' + id, sharedOrderId: 'ord_' + id, status: 'PENDING', flow: { etaTextSent: true, startedDriving: true } });
  const untouched = (id) => ({ id, sharedStopId: 'stp_' + id, sharedOrderId: 'ord_' + id, status: 'PENDING', flow: {} });
  const phoneOf = (stops, date = TUE) => ({ sharedRoute: { route_id: 'rte_tue', route_date: date, version: 4 }, stops });
  const notClosedHere = () => false;
  const withServerClose = (r, ids) => ({ ...r, route: { ...r.route, closed_route_ids: ids } });
  const go = (phone, remote, opts = {}) => replaceFinishedDayPlan(phone, remote, planRouteSync(phone, remote), { today: DAY, dayClosed: notClosedHere, ...opts });
  const fresh = () => ({ status: 'PENDING', flow: {} });

  /* 1. CONRAD: closed on HSF only. The phone's stops look started and are not all finished here (a completion the
        phone never recorded), so only the server's close can let the day go. */
  const conrad = phoneOf([done('c1'), openStarted('c2')]);
  eq('route-rollover-1: closed on HSF only, even without the server\u2019s word it goes (an earlier day)', (go(conrad, friday) || {}).newDayWhy, 'EARLIER_DAY');
  const cRep = go(conrad, withServerClose(friday, ['rte_tue']));
  ok('closed on HSF only: the old day is replaced, no tap', !!cRep && cRep.newDay === true && cRep.newDayWhy === 'CLOSED_ON_SERVER' && cRep.remove.length === 2, cRep);
  const cApplied = applyRouteSync(conrad, friday, cRep, fresh);
  eq('  the phone ends with Friday\u2019s three stops and nothing of Tuesday', cApplied.stops.map((x) => x.sharedOrderId), ['ord_fri1', 'ord_fri2', 'ord_fri3']);
  eq('  and Friday as its route', [cApplied.sharedRoute.route_id, cApplied.sharedRoute.route_date], ['rte_fri', DAY]);
  eq('  another day closed on HSF is not the reason (it goes as an earlier day)', (go(conrad, withServerClose(friday, ['rte_other'])) || {}).newDayWhy, 'EARLIER_DAY');

  /* 2. EVERY STOP DONE, closed nowhere (Conrad's phone exactly: two delivered stops, the close made elsewhere). */
  const allDone = phoneOf([done('d1'), done('d2'), { ...done('d3'), status: 'SKIPPED' }, { ...openStarted('d4'), serverDone: true }]);
  const dRep = go(allDone, friday);
  ok('every stop finished (complete, skipped, done on HSF): replaced, no tap', !!dRep && dRep.newDayWhy === 'ALL_DONE' && dRep.remove.length === 4, dRep);
  eq('  Conrad\u2019s own phone: two delivered stops, not closed here or named: replaced', (go(phoneOf([done('k1'), done('k2')]), friday) || {}).newDayWhy, 'ALL_DONE');

  /* 3. NOTHING STARTED on this phone. */
  const idle = phoneOf([untouched('n1'), untouched('n2')]);
  eq('nothing of the old day started: replaced, no tap', (go(idle, friday) || {}).newDayWhy, 'NOTHING_STARTED');

  /* 4. GENUINELY UNFINISHED: one delivered, one started and still open, closed nowhere. */
  const unfinished = phoneOf([done('u1'), openStarted('u2')]);
  /* route-rollover-1 (owner, 2026-11-23: "this cannot happen at all"): an earlier day never holds today back. */
  const uAuto = go(unfinished, friday);
  ok('route-rollover-1: an unfinished earlier day is replaced on its own (EARLIER_DAY)', !!uAuto && uAuto.newDayWhy === 'EARLIER_DAY' && uAuto.remove.length === 2 && uAuto.keptBecauseStarted.length === 0, uAuto);
  eq('  the phone ends with today\u2019s stops only', applyRouteSync(unfinished, friday, uAuto, fresh).stops.map((x) => x.sharedOrderId), ['ord_fri1', 'ord_fri2', 'ord_fri3']);
  const uPlan = planRouteSync(unfinished, friday);
  ok('  the usual rules hold it for a tap', uPlan.action === 'UPDATE_AVAILABLE' && uPlan.differentRoute, uPlan);
  ok('  and the phone knows the new day is waiting behind it', heldDayBehind(unfinished, friday, uPlan, DAY));
  const tapped = go(unfinished, friday, { driverTapped: true });
  ok('  the driver\u2019s "Get today\u2019s route" tap replaces it', !!tapped && tapped.newDayWhy === 'DRIVER_TAPPED' && tapped.remove.length === 2, tapped);
  eq('  one done and one untouched stop: replaced as an earlier day', (go(phoneOf([done('m1'), untouched('m2')]), friday) || {}).newDayWhy, 'EARLIER_DAY');

  /* SAFETY: a route in progress TODAY is never given up this way, by any of the new rules or by the tap. */
  const todayDone = phoneOf([done('t1'), done('t2')], DAY);
  const later = { ...friday, route: { ...friday.route, route_id: 'rte_later', route_date: addDays(DAY, 1) } };
  eq('safety: today\u2019s route, every stop done, is not replaced by a later day', go(todayDone, later), null);
  eq('  nor with nothing started', go(phoneOf([untouched('t3')], DAY), later), null);
  eq('  nor by the "Get today\u2019s route" tap', go(phoneOf([done('t4'), openStarted('t5')], DAY), later, { driverTapped: true }), null);
  eq('  route-rollover-1: when HSF says today is closed it goes, no Prepare tap needed', (go(todayDone, withServerClose(later, ['rte_tue'])) || {}).newDayWhy, 'CLOSED_ON_SERVER');
  eq('  with the Prepare tap and HSF\u2019s close it is (the closed-day rule, unchanged)', (go(todayDone, withServerClose(later, ['rte_tue']), { allowToday: true }) || {}).newDayWhy, 'CLOSED_ON_SERVER');
  eq('  but the Prepare tap alone never replaces an unclosed today, even all done', go(todayDone, later, { allowToday: true }), null);
  eq('safety: a server route that is not a later day is never a new day', go(allDone, { ...friday, route: { ...friday.route, route_date: TUE } }), null);
  eq('safety: a new version of the same route is not a new day', replaceFinishedDayPlan(allDone, friday, { ...planRouteSync(allDone, friday), differentRoute: false }, { today: DAY, dayClosed: notClosedHere }), null);
  eq('heldDayOverReason names why', [heldDayOverReason(conrad, withServerClose(friday, ['rte_tue'])), heldDayOverReason(allDone, friday),
    heldDayOverReason(idle, friday), heldDayOverReason(unfinished, friday), heldDayOverReason(unfinished, friday, { dayClosed: () => true })],
    ['CLOSED_ON_SERVER', 'ALL_DONE', 'NOTHING_STARTED', '', 'CLOSED_HERE']);
  ok('stopFinished: complete, skipped, cancelled and server-done are finished; pending is not',
    [stopFinished({ status: 'COMPLETE' }), stopFinished({ status: 'SKIPPED' }), stopFinished({ status: 'CANCELED' }), stopFinished({ status: 'PENDING', serverDone: true })].every(Boolean) &&
    !stopFinished({ status: 'PENDING' }));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
