/* SHIFT EVIDENCE — PAYROLL NEVER WAITS ON ASKING A DRIVER DAYS LATER (timekeeping-1, 2026-10-07).
 *
 * The 3 October shapes, replayed through the real handlers against the real schema in memory:
 *
 *   MILO    loads at the barn, leaves, comes back, taps BACK AT THE BARN, then FINISH DAY. Every moment is a fact.
 *   CONRAD  FINISH DAY at the last customer, carrying a return from the day before. The return is unknown, and the
 *           owner is told now (RETURN TIME REQUIRED), not on Sunday's books.
 *   SILAS    ends the day at a handoff. A real end that is not the barn: no question asked.
 *   WARRICK    the 7.05 h / 5.53 h day: what each pay-start rule pays, and the rule nobody has chosen yet.
 *
 * Phone writes use the real clock (load.js only believes a phone time within 12 hours), so those days are today; the
 * pay arithmetic and the evening edge use fixed past dates, which the day close accepts as hours-old closes.
 *
 *   node tests/backend/shift-evidence.test.mjs     (pure: no server)
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as loadPost } from '../../functions/api/driver/load.js';
import { onRequestPost as readinessPost } from '../../functions/api/driver/readiness.js';
import { onRequestPost as dayClosePost } from '../../functions/api/driver/day-close.js';
import { onRequestGet as settingsGet, onRequestPost as settingsPost } from '../../functions/api/operator/settings.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { businessToday, businessDate, businessDayRange, addDays } from '../../functions/_lib/business-date.mjs';
import { backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import { dayMoney } from '../../functions/_lib/day-money.mjs';
import { ownerOf, isMapped } from '../../functions/_lib/task-ownership.mjs';
import { shiftEvidence, recordOwnerDayEnd, recordDayCloseFact, payStartBasis, payBasisConsequence,
  returnTimeRequired, SHIFT_EVENTS } from '../../functions/_lib/shift-evidence.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const { raw, db } = freshDb();
const DAY = businessToday();
const YESTERDAY = addDays(DAY, -1);
const OLD = addDays(DAY, -14);
const PAST = '2026-10-03';
const DAY_START = Date.parse(businessDayRange(DAY).startIso);
/* THE FIXTURE NEEDS A MORNING OF TODAY'S CLOCK (operator-release-b-2). Phone writes use the real clock and the server refuses a
   phone time later than its own, so every tap in the timeline below has to be in the past and still inside today. In the first
   ~18 minutes after midnight New York there is no such room: the compressed morning collapses onto one instant, taps are
   re-stamped at the server's time and pay is never derived (found 2026-10-12 as "shift-evidence failing after midnight";
   reproduced on origin/main e5d1bab3 with a shifted clock, so it is not a product regression). The suite therefore waits until
   the day has 21 minutes on the clock and says so, instead of reporting a failure that is only the time of day. */
const MIN_ROOM_MIN = 21;
{
  const roomMin = (Date.now() - DAY_START) / 60000;
  if (roomMin >= 0 && roomMin < MIN_ROOM_MIN) {
    const waitMs = Math.ceil((MIN_ROOM_MIN - roomMin) * 60000) + 1000;
    console.log('WAITING ' + Math.round(waitMs / 1000) + ' s: it is ' + roomMin.toFixed(1) + ' min after midnight New York and this suite needs ' + MIN_ROOM_MIN + ' (not a failure)');
    await new Promise((r) => setTimeout(r, waitMs));
  }
}
const NOW = Date.now();
/* Room on today's clock for a whole morning, compressed when this runs just after midnight. */
const SPAN = Math.max(20, Math.min(300, Math.floor((NOW - DAY_START) / 60000) - 3));
const at = (minAgo) => new Date(Math.max(DAY_START + 60000, NOW - Math.round(minAgo) * 60000)).toISOString();
const ts = new Date(NOW - 3 * 86400000).toISOString();

const TOKENS = {};
const driver = (id, name) => {
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER',
    created_at: ts, updated_at: ts });
  TOKENS[id] = 'tok_' + id + '_' + Math.random().toString(36).slice(2);
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: id,
    device_token_hash: createHash('sha256').update(TOKENS[id]).digest('hex'), active: 1, created_at: ts });
};
const BARN_1 = JSON.stringify([{ load_index: 1, count: 'COUNT' }]);
const BARN_2 = JSON.stringify([{ load_index: 1, count: 'NO_COUNT' }, { load_index: 2, count: 'COUNT' }]);
const route = (id, drv, date, loads = 1) => ins(raw, 'routes', { id, route_date: date, driver_id: drv, status: 'APPROVED',
  version: 1, approved_at: addDays(date, -1) + 'T01:43:54.261Z', created_at: ts, updated_at: ts, data_mode: 'PRODUCTION',
  load_count: loads, barn_events_json: loads === 2 ? BARN_2 : BARN_1 });
let seq = 0;
const stop = (routeId, completeAt, loadIndex = 1) => {
  const n = ++seq;
  ins(raw, 'orders', { id: 'ord_se_' + n, customer_name: 'ZZ Shift ' + n, phone: '(555) 010-1' + String(n).padStart(3, '0'),
    address: n + ' Invented Lane', canonical_key: 'ck_se_' + n, package: 'JUNIOR', service: 'STACKED',
    order_status: 'COMPLETED', amount_due_cents: 29500, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'stp_se_' + n, route_id: routeId, order_id: 'ord_se_' + n, stop_sequence: n,
    status: 'COMPLETE', load_index: loadIndex, load_je: 1, created_at: ts, updated_at: ts });
  ins(raw, 'completion_events', { event_id: 'evt_se_' + n, route_stop_id: 'stp_se_' + n, event_type: 'COMPLETE',
    client_created_at: completeAt, server_received_at: completeAt });
};
ins(raw, 'standards_revisions', { id: 'std_se', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });

const call = async (handler, path, drv, body) => {
  const request = new Request('https://hsf.test' + path, { method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKENS[drv], 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const res = await handler({ request, env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const load = (drv, body) => call(loadPost, '/api/driver/load', drv, body);
const depart = (drv, body) => call(readinessPost, '/api/driver/readiness', drv, { action: 'DEPART', leaving_anyway: true, ...body });
const tick = (drv, body) => call(readinessPost, '/api/driver/readiness', drv, body);
const close = (drv, body) => call(dayClosePost, '/api/driver/day-close', drv, { money_handoff: 'DONE', property_handoff: 'DONE', ...body });
const OP_ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' };
const OP = { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' };
const setPolicy = async (value) => {
  const res = await settingsPost({ request: new Request('https://hsf.test/api/operator/settings', { method: 'POST', headers: OP,
    body: JSON.stringify({ key: 'pay', value: { start_basis: value } }) }), env: OP_ENV, params: {} });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const rowsOf = (routeId, event) => raw.prepare(`SELECT * FROM shift_events WHERE route_id = ? AND event = ?
  ORDER BY occurred_at, rowid`).all(routeId, event);
const work = (routeId) => raw.prepare(`SELECT * FROM employee_work WHERE route_id = ?`).all(routeId);
const cards = async (type) => (await backOfficeNeeds(db, {})).filter((c) => c.type === type);

console.log('\n== MILO: every moment of an ordinary day is its own fact ==');
{
  driver('drv_milo', 'ZZ Milo Tolliver');
  route('rte_milo', 'drv_milo', DAY);
  const tArrive = at(SPAN), tLeave = at(SPAN * 0.7), tDone = at(SPAN * 0.3), tBack = at(SPAN * 0.2), tClose = at(SPAN * 0.15);
  stop('rte_milo', at(SPAN * 0.5)); stop('rte_milo', tDone);
  const key = 'rle_rte_milo_1_LOAD_STARTED';
  const first = await load('drv_milo', { route_id: 'rte_milo', load_index: 1, event: 'LOAD_STARTED', write_key: key, client_created_at: tArrive });
  eq('load 1 starting is recorded', first.data && first.data.recorded, true);
  let arr = rowsOf('rte_milo', 'BARN_ARRIVAL');
  eq('  and is the barn arrival, once', arr.length, 1);
  eq('  at the phone’s tap', arr[0] && arr[0].occurred_at, tArrive);
  eq('  from the phone, with the phone’s clock', [arr[0].source, arr[0].time_basis, arr[0].evidence], ['PHONE', 'PHONE', 'LOAD_EVENT:LOAD_STARTED:1']);
  eq('  on the Georgia day of the route, with the device that sent it', [arr[0].business_date, arr[0].route_date, arr[0].device_id], [DAY, DAY, 'dev_drv_milo']);
  ok('  and when the server heard it', !!arr[0].recorded_at && arr[0].offline_minutes !== null);
  const again = await load('drv_milo', { route_id: 'rte_milo', load_index: 1, event: 'LOAD_STARTED', write_key: key, client_created_at: tArrive });
  eq('a double tap is answered as already recorded', again.data && again.data.already_recorded, true);
  eq('  and is still one barn arrival', rowsOf('rte_milo', 'BARN_ARRIVAL').length, 1);

  const shirt = await tick('drv_milo', { item_key: 'HSF_SHIRT', state: 'CONFIRMED', date: DAY, write_key: 'rdy_HSF_SHIRT_' + DAY + '_DEPARTURE_CONFIRMED' });
  eq('the shirt tick is recorded', shirt.status, 200);
  arr = rowsOf('rte_milo', 'BARN_ARRIVAL');
  const viaShirt = arr.find((r) => r.evidence === 'CHECKLIST:HSF_SHIRT');
  ok('  and is barn-arrival evidence, labelled as the receipt (the tick carries no tap time)', !!viaShirt && viaShirt.time_basis === 'RECEIPT', arr);
  await tick('drv_milo', { item_key: 'FUEL', state: 'CONFIRMED', date: DAY, write_key: 'rdy_FUEL_' + DAY + '_DEPARTURE_CONFIRMED' });
  eq('a fuel tick puts nobody at the barn', rowsOf('rte_milo', 'BARN_ARRIVAL').filter((r) => /FUEL/.test(r.evidence)).length, 0);

  const go = await depart('drv_milo', { route_id: 'rte_milo', date: DAY, client_departed_at: tLeave, write_key: 'dep_rte_milo_' + DAY });
  eq('GO records the departure at the tap', go.data && go.data.departed_at, tLeave);
  const back = await load('drv_milo', { route_id: 'rte_milo', load_index: 1, event: 'RETURNED_TO_BARN', write_key: 'rle_rte_milo_1_RETURNED_TO_BARN', client_created_at: tBack });
  eq('BACK AT THE BARN is recorded', back.data && back.data.recorded, true);
  let ret = rowsOf('rte_milo', 'BARN_RETURN');
  eq('  as the barn return, at the tap (before any FINISH DAY)', ret.map((r) => [r.occurred_at, r.evidence]), [[tBack, 'LOAD_EVENT:RETURNED_TO_BARN:1']]);

  const fin = await close('drv_milo', { route_id: 'rte_milo', closed_at: tClose, return_kind: 'BARN', return_at: tBack, write_key: 'dayclose:rte_milo:' + tClose });
  eq('FINISH DAY is recorded', fin.data && fin.data.recorded, true);
  eq('  and no return question is asked', fin.data && fin.data.return_time_required, false);
  ret = rowsOf('rte_milo', 'BARN_RETURN');
  eq('the barn return and FINISH DAY are both kept (the close adds its own copy of the return)',
    ret.map((r) => r.evidence).sort(), ['DAY_CLOSE:BARN', 'LOAD_EVENT:RETURNED_TO_BARN:1']);
  const replay = await close('drv_milo', { route_id: 'rte_milo', closed_at: tClose, return_kind: 'BARN', return_at: tBack, write_key: 'dayclose:rte_milo:' + tClose });
  eq('an offline replay of FINISH DAY is the same close', replay.data && replay.data.duplicate, true);
  eq('  and adds no second return', rowsOf('rte_milo', 'BARN_RETURN').length, 2);

  const ev = await shiftEvidence(db, 'rte_milo');
  eq('the read model knows every moment',
    ['BARN_ARRIVAL', 'ROUTE_DEPARTURE', 'FINAL_DELIVERY_COMPLETE', 'BARN_RETURN', 'FINISH_DAY_COMPLETE'].map((k) => ev.events[k] && ev.events[k].at),
    [tArrive, tLeave, tDone, tBack, tClose]);
  eq('  in order', ev.timeline.map((t) => t.event), ['BARN_ARRIVAL', 'ROUTE_DEPARTURE', 'FINAL_DELIVERY_COMPLETE', 'BARN_RETURN', 'FINISH_DAY_COMPLETE']);
  eq('  and the day ended at the barn', [ev.end.kind, ev.end.at], ['BARN', tBack]);
  eq('  all seven questions are answered (reloads are lists)', Object.keys(ev.events), SHIFT_EVENTS);
  const w = work('rte_milo');
  /* Driver pay rules (owner 2026-10-11): pay starts at the barn time Bray TOLD the driver. This day has no told time on record, so it
     starts at the barn arrival tap and the record says so (the departure is no longer the default). */
  eq('pay starts at the barn arrival when there is no told time: from the tap to FINISH DAY', w.map((x) => [x.start_at, x.end_at]), [[tArrive, tClose]]);
  eq('  and the record says which source it used', w[0] && w[0].notes, 'PAY START: BARN ARRIVAL (no told time)');
}

console.log('\n== CONRAD: FINISH DAY at the customer, carrying yesterday’s return ==');
let conradClose;
{
  driver('drv_conrad', 'ZZ Conrad Ashby');
  route('rte_conrad', 'drv_conrad', DAY);
  const tLeave = at(SPAN * 0.8), tLast = at(SPAN * 0.1);
  conradClose = new Date(Date.parse(tLast) + 60000).toISOString();
  stop('rte_conrad', at(SPAN * 0.4)); stop('rte_conrad', tLast);
  await depart('drv_conrad', { route_id: 'rte_conrad', date: DAY, client_departed_at: tLeave, write_key: 'dep_rte_conrad_' + DAY });
  eq('a GO with no load start of the phone’s own is not a barn arrival', rowsOf('rte_conrad', 'BARN_ARRIVAL').length, 0);
  const fin = await close('drv_conrad', { route_id: 'rte_conrad', closed_at: conradClose, return_kind: 'BARN',
    return_at: YESTERDAY + 'T14:55:15.366Z', write_key: 'dayclose:rte_conrad:' + conradClose });
  eq('the close is kept', fin.data && fin.data.recorded, true);
  eq('  the carried return is refused by the day guard, as before', fin.data && fin.data.time_refused && fin.data.time_refused.reason, 'RETURN_BEFORE_ROUTE_DAY');
  eq('  RETURN TIME REQUIRED is said in the close’s own answer', fin.data && fin.data.return_time_required, true);
  ok('  with the question a Driver release can ask on the spot', /drive back to the barn/.test((fin.data.return_required || {}).ask || ''), fin.data);
  eq('no barn return was invented', rowsOf('rte_conrad', 'BARN_RETURN').length, 0);
  const c = (await cards('RETURN_TIME_REQUIRED')).filter((x) => x.route_id === 'rte_conrad');
  eq('the owner’s card is up now, while it is fresh', c.length, 1);
  ok('  names him, the day and the question', /^CONRAD .*RETURN TIME REQUIRED$/.test(c[0].title) && /Text Conrad now/.test(c[0].recommended_action), c[0]);
  ok('  says pay is a floor and nothing was guessed', /floor/.test(c[0].detail) && /Nothing has been guessed/.test(c[0].detail), c[0].detail);
  ok('  and says the phone’s time was not that day’s', /from an earlier day; HSF did not keep it/.test(c[0].detail), c[0].detail);
  ok('  it is the back office’s card (Bray)', isMapped('RETURN_TIME_REQUIRED') && ownerOf({ type: 'RETURN_TIME_REQUIRED' }).owner === 'BRAY');
  const ev = await shiftEvidence(db, 'rte_conrad');
  eq('the read model: the day ended UNKNOWN, with no time', [ev.end.kind, ev.end.at], ['UNKNOWN', null]);
  eq('  pay still runs departure → FINISH DAY (a floor, not withheld)', [ev.pay.start_at, ev.pay.end_at], [tLeave, conradClose]);
  eq('  and the work record exists', work('rte_conrad').length, 1);

  const op = { ...OP_ENV };
  const today = await todayGet({ request: new Request('https://hsf.test/api/operator/today', { headers: OP }), env: op, params: {}, waitUntil: () => {} });
  const t = JSON.stringify(await today.json());
  ok('TODAY carries RETURN TIME REQUIRED', t.includes('RETURN_TIME_REQUIRED') && t.includes('CONRAD'), t.slice(0, 300));

  const backAt = new Date(Math.min(Date.parse(conradClose) + 30 * 60000, NOW)).toISOString();
  const said = await recordOwnerDayEnd(db, { routeId: 'rte_conrad', answer: 'RETURNED', returnAt: backAt, who: 'BRAY' });
  eq('the owner records when he got back', said.ok, true);
  const ownerRow = rowsOf('rte_conrad', 'BARN_RETURN')[0];
  eq('  as an OWNER fact', ownerRow && [ownerRow.source, ownerRow.time_basis, ownerRow.entered_by], ['OWNER', 'OWNER', 'BRAY']);
  eq('  and the card goes', (await cards('RETURN_TIME_REQUIRED')).filter((x) => x.route_id === 'rte_conrad').length, 0);
  const ev2 = await shiftEvidence(db, 'rte_conrad');
  eq('  the day now ended at the barn, on the owner’s word', [ev2.end.kind, ev2.end.source], ['BARN', 'OWNER']);
  eq('a wrong-day owner time is refused', (await recordOwnerDayEnd(db, { routeId: 'rte_conrad', answer: 'RETURNED', returnAt: YESTERDAY + 'T18:00:00Z', who: 'BRAY' })).code, 'RETURN_TIME_OUT_OF_RANGE');
}

console.log('\n== NORA: FINISH DAY with no return at all; the owner says she went home ==');
{
  driver('drv_nora', 'ZZ Nora Pell');
  route('rte_nora', 'drv_nora', DAY);
  const tLeave = at(SPAN * 0.8), tClose = at(SPAN * 0.1);
  stop('rte_nora', at(SPAN * 0.3));
  await depart('drv_nora', { route_id: 'rte_nora', date: DAY, client_departed_at: tLeave, write_key: 'dep_rte_nora_' + DAY });
  const fin = await close('drv_nora', { route_id: 'rte_nora', closed_at: tClose, return_kind: 'NOT_RECORDED', write_key: 'dayclose:rte_nora:' + tClose });
  eq('a NOT_RECORDED close asks for the return', fin.data && fin.data.return_time_required, true);
  eq('  card up', (await cards('RETURN_TIME_REQUIRED')).filter((x) => x.route_id === 'rte_nora').length, 1);
  await recordOwnerDayEnd(db, { routeId: 'rte_nora', answer: 'NO_RETURN', who: 'BRAY' });
  eq('“went home” answers it', (await cards('RETURN_TIME_REQUIRED')).filter((x) => x.route_id === 'rte_nora').length, 0);
  const ev = await shiftEvidence(db, 'rte_nora');
  eq('  and the day ended away from the barn, with no time made up', [ev.end.kind, ev.end.at], ['NO_RETURN', null]);
  /* The LABOR_END door on money-books-fixes-1 answers it too: the same card reads its audit. */
  driver('drv_lane', 'ZZ Lane Ofori');
  route('rte_lane', 'drv_lane', DAY);
  stop('rte_lane', at(SPAN * 0.3));
  await depart('drv_lane', { route_id: 'rte_lane', date: DAY, client_departed_at: at(SPAN * 0.8), write_key: 'dep_rte_lane_' + DAY });
  await close('drv_lane', { route_id: 'rte_lane', closed_at: at(SPAN * 0.1), return_kind: 'NOT_RECORDED', write_key: 'dayclose:rte_lane:x' });
  ins(raw, 'audit_log', { id: 'aud_lane', actor_type: 'OPERATOR', actor_id: 'BRAY', action: 'LABOR_END_STATED', entity_type: 'route',
    entity_id: 'rte_lane', after_json: JSON.stringify({ answer: 'NO_RETURN' }), created_at: new Date().toISOString() });
  eq('a LABOR_END answer from MONEY (money-books-fixes-1) answers it as well', (await cards('RETURN_TIME_REQUIRED')).filter((x) => x.route_id === 'rte_lane').length, 0);
}

console.log('\n== SILAS: a handoff is a real end, and nobody is asked ==');
{
  driver('drv_silas', 'ZZ Silas Halvorsen');
  route('rte_silas', 'drv_silas', DAY);
  const tLeave = at(SPAN * 0.8), tHand = at(SPAN * 0.12), tClose = at(SPAN * 0.1);
  stop('rte_silas', at(SPAN * 0.3));
  await depart('drv_silas', { route_id: 'rte_silas', date: DAY, client_departed_at: tLeave, write_key: 'dep_rte_silas_' + DAY });
  await load('drv_silas', { route_id: 'rte_silas', load_index: 1, event: 'RETURNED_TO_HANDOFF', note: 'Handed off at a teammate', write_key: 'rle_rte_silas_1_RETURNED_TO_HANDOFF', client_created_at: tHand });
  const fin = await close('drv_silas', { route_id: 'rte_silas', closed_at: tClose, return_kind: 'HANDOFF', return_label: 'a teammate', return_at: tHand, write_key: 'dayclose:rte_silas:' + tClose });
  eq('FINISH DAY with a HANDOFF asks nothing', fin.data && fin.data.return_time_required, false);
  eq('  no card', (await cards('RETURN_TIME_REQUIRED')).filter((x) => x.route_id === 'rte_silas').length, 0);
  eq('  no barn return is recorded for a handoff', rowsOf('rte_silas', 'BARN_RETURN').length, 0);
  const ev = await shiftEvidence(db, 'rte_silas');
  eq('  the day ended at the handoff, by its name', [ev.end.kind, ev.end.label], ['HANDOFF', 'a teammate']);
}

console.log('\n== OMAR: the return tap queued with no signal, replayed late the same day ==');
{
  driver('drv_omar', 'ZZ Omar Quill');
  route('rte_omar', 'drv_omar', DAY);
  stop('rte_omar', at(SPAN * 0.95));
  await depart('drv_omar', { route_id: 'rte_omar', date: DAY, client_departed_at: at(SPAN), write_key: 'dep_rte_omar_' + DAY });
  const tBack = at(SPAN * 0.9);
  const body = { route_id: 'rte_omar', load_index: 1, event: 'RETURNED_TO_BARN', write_key: 'rle_rte_omar_1_RETURNED_TO_BARN', client_created_at: tBack };
  await load('drv_omar', body);
  const r = rowsOf('rte_omar', 'BARN_RETURN');
  eq('the late replay is timed at the barn, not at the receipt', r[0] && r[0].occurred_at, tBack);
  ok('  and says how long it sat on the phone', r[0] && r[0].time_basis === 'PHONE' && Math.abs(r[0].offline_minutes - Math.round((Date.now() - Date.parse(tBack)) / 60000)) <= 1, r[0]);
  eq('  on the route’s Georgia day', r[0] && r[0].business_date, DAY);
  await load('drv_omar', body);
  eq('a second replay is the same event', rowsOf('rte_omar', 'BARN_RETURN').length, 1);
}

console.log('\n== PAT: the phone dropped BACK AT THE BARN (a 5xx), FINISH DAY still carries it ==');
{
  /* driver-shared.mjs flushLoadEvents drops a load event on any non-offline failure. The close is its own queue and
     carries the same tap time, so the return is still known, from the close, and nobody is asked. */
  driver('drv_pat', 'ZZ Pat Lindqvist');
  route('rte_pat', 'drv_pat', DAY);
  stop('rte_pat', at(SPAN * 0.4));
  await depart('drv_pat', { route_id: 'rte_pat', date: DAY, client_departed_at: at(SPAN * 0.8), write_key: 'dep_rte_pat_' + DAY });
  const tBack = at(SPAN * 0.2), tClose = at(SPAN * 0.15);
  const fin = await close('drv_pat', { route_id: 'rte_pat', closed_at: tClose, return_kind: 'BARN', return_at: tBack, write_key: 'dayclose:rte_pat:' + tClose });
  eq('no question when the close holds the return', fin.data && fin.data.return_time_required, false);
  eq('  the return is the close’s copy of the tap', rowsOf('rte_pat', 'BARN_RETURN').map((r) => [r.occurred_at, r.evidence]), [[tBack, 'DAY_CLOSE:BARN']]);
  /* And when BOTH were lost or never made (a phone that FINISHes with no return it can stand behind), the card says so. */
}

console.log('\n== WARRICK: the wrong-day guard still decides where a tap belongs ==');
{
  driver('drv_warrick', 'ZZ Warrick Fenwick');
  route('rte_warrick_old', 'drv_warrick', OLD);
  stop('rte_warrick_old', OLD + 'T17:00:00.000Z');
  ins(raw, 'route_day_close', { route_id: 'rte_warrick_old', driver_id: 'drv_warrick', delivery_date: OLD, return_kind: 'BARN',
    return_at: OLD + 'T20:03:10.416Z', return_basis: 'DRIVER_CONFIRMED', closed_at: OLD + 'T20:05:28.556Z',
    received_at: OLD + 'T20:05:28.556Z', closed_by: 'DRIVER', recorded_late: 0, stops_total: 1, stops_settled: 1, created_at: OLD + 'T20:05:28.556Z' });
  route('rte_warrick_today', 'drv_warrick', DAY);
  const tap = at(Math.min(SPAN, 30));
  const r = await load('drv_warrick', { route_id: 'rte_warrick_old', load_index: 1, event: 'LOAD_STARTED', write_key: 'rle_rte_warrick_old_1_LOAD_STARTED', client_created_at: tap });
  eq('a load start posted to last week’s route is re-homed', r.data && r.data.route_id, 'rte_warrick_today');
  eq('  and today gets the barn arrival', rowsOf('rte_warrick_today', 'BARN_ARRIVAL').map((x) => x.occurred_at), [tap]);
  eq('  last week gets nothing', rowsOf('rte_warrick_old', 'BARN_ARRIVAL').length, 0);
  driver('drv_pike', 'ZZ Pike Laramie');
  route('rte_pike_old', 'drv_pike', OLD);
  ins(raw, 'route_day_close', { route_id: 'rte_pike_old', driver_id: 'drv_pike', delivery_date: OLD, return_kind: 'BARN',
    return_at: OLD + 'T19:00:00.000Z', return_basis: 'DRIVER_CONFIRMED', closed_at: OLD + 'T19:01:00.000Z',
    received_at: OLD + 'T19:01:00.000Z', closed_by: 'DRIVER', recorded_late: 0, stops_total: 0, stops_settled: 0, created_at: OLD + 'T19:01:00.000Z' });
  const q = await load('drv_pike', { route_id: 'rte_pike_old', load_index: 1, event: 'RETURNED_TO_BARN', write_key: 'rle_rte_pike_old_1_RETURNED_TO_BARN', client_created_at: tap });
  eq('a tap with no route today is quarantined, as before', q.data && q.data.quarantined, true);
  eq('  and becomes no shift fact anywhere', raw.prepare(`SELECT COUNT(*) AS n FROM shift_events WHERE driver_id = 'drv_pike'`).get().n, 0);
}

console.log('\n== IVY: BACK AT THE BARN tapped at the reload, then load 2 driven ==');
{
  driver('drv_ivy', 'ZZ Ivy Marsh');
  route('rte_ivy', 'drv_ivy', DAY, 2);
  const t1 = at(SPAN), t2 = at(SPAN * 0.6), t3 = at(SPAN * 0.5), t4 = at(SPAN * 0.1);
  stop('rte_ivy', at(SPAN * 0.8), 1); stop('rte_ivy', at(SPAN * 0.2), 2);
  await depart('drv_ivy', { route_id: 'rte_ivy', date: DAY, client_departed_at: t1, write_key: 'dep_rte_ivy_' + DAY });
  await load('drv_ivy', { route_id: 'rte_ivy', load_index: 1, event: 'LEFT_BARN', write_key: 'rle_rte_ivy_1_LEFT_BARN', client_created_at: t1 });
  await load('drv_ivy', { route_id: 'rte_ivy', load_index: 1, event: 'RETURNED_TO_BARN', write_key: 'rle_rte_ivy_1_RETURNED_TO_BARN', client_created_at: t2 });
  eq('a reload return is not the barn return', rowsOf('rte_ivy', 'BARN_RETURN').length, 0);
  await load('drv_ivy', { route_id: 'rte_ivy', load_index: 2, event: 'LEFT_BARN', write_key: 'rle_rte_ivy_2_LEFT_BARN', client_created_at: t3 });
  const fin = await close('drv_ivy', { route_id: 'rte_ivy', closed_at: t4, return_kind: 'BARN', return_at: t2, write_key: 'dayclose:rte_ivy:' + t4 });
  eq('a return from before load 2 left is not the end of the day', fin.data && fin.data.return_time_required, true);
  const ev = await shiftEvidence(db, 'rte_ivy');
  eq('  the reload is read as a reload', [ev.events.RELOAD_ARRIVAL.map((x) => x.at), ev.events.RELOAD_DEPARTURE.map((x) => x.at)], [[t2], [t3]]);
  eq('  and the end is unknown', ev.end.kind, 'UNKNOWN');
}

console.log('\n== WARRICK’S 7.05 h / 5.53 h DAY: what each pay-start rule pays, while nobody has chosen ==');
const CLOSE_A = PAST + 'T18:49:38.162Z';
const minus = (iso, m) => new Date(Date.parse(iso) - m * 60000).toISOString();
const pastDay = async (drv, name, rid, { arrival = true, departure = true, closeAt = CLOSE_A, returnAt = minus(CLOSE_A, 0.1) } = {}) => {
  driver(drv, name);
  route(rid, drv, PAST);
  stop(rid, minus(closeAt, 40));
  if (arrival) ins(raw, 'route_load_events', { id: 'rle_' + rid + '_ls', route_id: rid, driver_id: drv, delivery_date: PAST, load_index: 1,
    event: 'LOAD_STARTED', write_key: 'rle_' + rid + '_1_LOAD_STARTED', client_created_at: minus(closeAt, 423), created_at: minus(closeAt, 423) });
  if (departure) ins(raw, 'route_departures', { id: 'dep_' + rid, route_id: rid, driver_id: drv, delivery_date: PAST,
    departed_at: minus(closeAt, 332), created_at: minus(closeAt, 332), updated_at: minus(closeAt, 332) });
  return close(drv, { route_id: rid, closed_at: closeAt, return_kind: 'BARN', return_at: returnAt, write_key: 'dayclose:' + rid });
};
{
  const policy = await payStartBasis(db);
  eq('the pay rule is the owner’s told barn time, chosen (nothing is "not chosen" any more)', [policy.basis, policy.chosen, policy.explicit], ['TOLD_BARN_TIME', true, false]);
  const g = await settingsGet({ request: new Request('https://hsf.test/api/operator/settings', { headers: OP }), env: OP_ENV, params: {} });
  const gs = await g.json();
  eq('  settings carry no stored override (null)', ((gs.data || gs).settings.pay || {}).start_basis, null);
  const fin = await pastDay('drv_payA', 'ZZ Warrick Payne', 'rte_payA');
  eq('the 10/3 close is accepted hours later and is not late', [fin.data && fin.data.recorded, fin.data && fin.data.recorded_late], [true, false]);
  const w = work('rte_payA')[0];
  eq('with no told time, pay is worked out from the barn arrival: 423 min (the 7.05 h)', w && w.minutes, 423);
  eq('  owed $112.80', raw.prepare(`SELECT owed_cents FROM employee_compensation WHERE work_id = ?`).get(w.id).owed_cents, 11280);
  eq('  there is no "WHEN DOES PAY START?" card: the owner chose', (await cards('PAY_START_NOT_CHOSEN')).length, 0);
  ok('  (the card type stays mapped to Bray for an explicit override that still differs)', isMapped('PAY_START_NOT_CHOSEN') && ownerOf({ type: 'PAY_START_NOT_CHOSEN' }).owner === 'BRAY');
  const money = await dayMoney(db, PAST, {});
  const line = money.drivers.find((d) => d.driver_id === 'drv_payA');
  eq('MONEY’s day line carries both answers', line && line.start_basis && line.start_basis.says,
    'Arrival-based: 7.05 h / $112.80 · Departure-based: 5.53 h / $88.53');
  eq('  and that the rule is the owner’s told barn time, chosen', line && [line.start_basis.active, line.start_basis.chosen], ['TOLD_BARN_TIME', true]);
  const pure = payBasisConsequence({ arrivalAt: minus(CLOSE_A, 423), departedAt: null, endAt: CLOSE_A, hourlyCents: 1600 });
  eq('a side with no start is unknown, never zero', pure.says, 'Arrival-based: 7.05 h / $112.80 · Departure-based: unknown');
}

console.log('\n== an explicit override (BARN_ARRIVAL, then ROUTE_DEPARTURE) is still honoured ==');
{
  eq('a made-up rule is refused', (await setPolicy('LUNCHTIME')).status, 400);
  const set = await setPolicy('BARN_ARRIVAL');
  eq('BARN_ARRIVAL is saved', set.status, 200);
  eq('  and is the active, chosen rule', [(await payStartBasis(db)).basis, (await payStartBasis(db)).chosen], ['BARN_ARRIVAL', true]);
  await pastDay('drv_payB', 'ZZ Bo Kessler', 'rte_payB');
  const w = work('rte_payB')[0];
  eq('a new day is worked out from the barn arrival: 423 min', w && w.minutes, 423);
  eq('  owed $112.80', raw.prepare(`SELECT owed_cents FROM employee_compensation WHERE work_id = ?`).get(w.id).owed_cents, 11280);
  eq('  and says so, in the override’s own words', w && w.notes, 'PAY START: BARN_ARRIVAL');
  await pastDay('drv_payC', 'ZZ Cal Ruiz', 'rte_payC', { arrival: false });
  const wc = work('rte_payC')[0];
  eq('with no barn arrival on record, it starts at the departure (a floor), and says so',
    wc && [wc.minutes, /no barn arrival recorded/.test(wc.notes)], [332, true]);
  eq('  an override that agrees with how every unpaid day was worked out asks nothing', (await cards('PAY_START_NOT_CHOSEN')).length, 0);
  eq('the owner switches the override to ROUTE_DEPARTURE', (await setPolicy('ROUTE_DEPARTURE')).status, 200);
  const c = (await cards('PAY_START_NOT_CHOSEN'))[0];
  ok('the unpaid days worked out from the arrival are named — not rewritten (Cal’s departure floor is already that rule)',
    c && /OTHER PAY RULE/.test(c.title) && c.detail.includes('Warrick 10/3') && c.detail.includes('Bo 10/3') && !c.detail.includes('Cal 10/3'), c);
  eq('  its amount is untouched', raw.prepare(`SELECT owed_cents FROM employee_compensation WHERE work_id = ?`).get(work('rte_payA')[0].id).owed_cents, 11280);
  const money = await dayMoney(db, PAST, {});
  eq('MONEY’s day line now says the rule is chosen', money.drivers.find((d) => d.driver_id === 'drv_payB').start_basis.chosen, true);
  eq('clearing the override puts the owner’s rule back (the told barn time)', (await setPolicy(null)).status, 200);
  eq('  and it is the chosen rule again', [(await payStartBasis(db)).basis, (await payStartBasis(db)).chosen], ['TOLD_BARN_TIME', true]);
}

console.log('\n== no time is ever invented ==');
{
  await pastDay('drv_nodep', 'ZZ Dee Nolan', 'rte_nodep', { arrival: false, departure: false, returnAt: null });
  eq('no departure under the departure rule: no work record', work('rte_nodep').length, 0);
  const ev = await shiftEvidence(db, 'rte_nodep');
  eq('  the read model says unknown, not zero', [ev.pay.start_at, ev.pay.minutes], [null, null]);
  eq('  no RETURN TIME card (PAY_HOURS_NEEDED owns a day with no start)',
    (await cards('RETURN_TIME_REQUIRED')).filter((x) => x.route_id === 'rte_nodep').length, 0);
  ok('  PAY_HOURS_NEEDED does', (await cards('PAY_HOURS_NEEDED')).some((x) => (x.record_ids || []).includes('rte_nodep')));
  eq('  and no barn return was made up for it', rowsOf('rte_nodep', 'BARN_RETURN').length, 0);
  const listed = await returnTimeRequired(db, {});
  ok('the card list holds only days that need it', listed.every((r) => ['rte_ivy'].includes(r.route_id)) && listed.length === 1, listed.map((r) => r.route_id));
}

console.log('\n== the Georgia day: a return at 8:01 PM EDT belongs to that Saturday ==');
{
  const ret = '2026-10-04T00:01:00.000Z';   // 8:01 PM EDT on 10/3
  const closeAt = '2026-10-04T00:01:30.000Z';
  const fin = await pastDay('drv_eve', 'ZZ Eve Strand', 'rte_eve', { closeAt, returnAt: ret });
  eq('the evening close is not late', fin.data && fin.data.recorded_late, false);
  eq('  no question is asked', fin.data && fin.data.return_time_required, false);
  const r = rowsOf('rte_eve', 'BARN_RETURN');
  eq('  the return is recorded on 10/3, not the UTC 10/4', r.map((x) => [x.occurred_at, x.business_date]), [[ret, PAST]]);
  const after = await recordDayCloseFact(db, { route: { id: 'rte_eve', driver_id: 'drv_eve', route_date: PAST },
    close: { driver_id: 'drv_eve', return_kind: 'BARN', return_at: '2026-10-04T04:30:00.000Z' }, writeKey: 'late-night', receivedAt: new Date().toISOString() });
  eq('a 12:30 AM 10/4 time is not a 10/3 return', after, null);
  eq('businessDate agrees', [businessDate(Date.parse(ret)), businessDate(Date.parse('2026-10-04T04:30:00Z'))], [PAST, '2026-10-04']);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
