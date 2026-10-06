/* DRIVER DAY GUARD — A PHONE WRITE BELONGS TO THE DAY IT HAPPENED ON (driver-day-guard-1, 2026-10-06).
 *
 * The 3 October data, replayed exactly (production read 10/6, ids/dates/times only):
 *
 *   WARRICK    route …9fa2d3, 2026-09-19, 2 loads (L1 NO COUNT, L2 COUNT), day-closed 9/19 20:05Z with
 *           its own L1 LOAD_CONFIRMED / LEFT_BARN, L2 LOAD_COUNTED / LOAD_CONFIRMED / LEFT_BARN and
 *           L1 RETURNED_TO_BARN. On 10/3 at 11:46:53.645Z (7:46 ET) his phone posted
 *           LOAD_STARTED load 1, write key rle_<9fa2d3>_1_LOAD_STARTED, to that route. It was stored
 *           there (rle_…f3843e). His 10/3 route …e9ab81 (2 loads, same barn events) got no L1 start.
 *   CONRAD  route …4bb562, 2026-09-26, closed late on 10/2 with return_at 2026-10-02T14:55:15.366Z.
 *           His 10/3 route …b4893e (1 load) was departed 13:22Z and closed 18:40Z carrying
 *           return_at 2026-10-02T14:55:15.366Z — the 9/26 close's, to the millisecond.
 *
 * The real clock is used, so the days are scaled to now: "today" is the business date, Warrick's old
 * route is 14 days back, Conrad's is 7 days back and his carried return is yesterday 14:55:15.366Z.
 * Memory tier: the real schema, the real /api/driver/load, /readiness and /day-close handlers, the
 * real problems and TODAY handlers for what the owner sees.
 *
 *   node tests/backend/driver-day-guard.test.mjs     (pure: no server)
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as loadPost } from '../../functions/api/driver/load.js';
import { onRequestPost as readinessPost } from '../../functions/api/driver/readiness.js';
import { onRequestPost as dayClosePost } from '../../functions/api/driver/day-close.js';
import { onRequestGet as problemsGet, onRequestPost as problemsPost } from '../../functions/api/operator/problems.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { businessToday, businessDate, addDays } from '../../functions/_lib/business-date.mjs';
import { learnableReturnAt } from '../../functions/_lib/day-close.mjs';
import { describeException } from '../../functions/_lib/exception-cards.mjs';
import { ownerOf, isMapped } from '../../functions/_lib/task-ownership.mjs';
import { writeDay, routeIsBehind, refusedReturnAt } from '../../functions/_lib/driver-day-guard.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const { raw, db } = freshDb();
const DAY = businessToday();
const OLD_WARRICK = addDays(DAY, -14);
const OLD_CONRAD = addDays(DAY, -7);
const YESTERDAY = addDays(DAY, -1);
const NEXT = addDays(DAY, 7);
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const ts = ago(3 * 24 * 60);
/* A time earlier today, in Georgia, whatever hour this runs at. */
const earlierToday = (min) => { const t = ago(min); return businessDate(Date.parse(t)) === DAY ? t : ago(1); };
/* Conrad's carried return: yesterday 14:55:15.366Z, exactly the shape of 2026-10-02T14:55:15.366Z. */
const CARRIED_RETURN = YESTERDAY + 'T14:55:15.366Z';

const TOKENS = {};
const driver = (id, name) => {
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER',
    created_at: ts, updated_at: ts });
  TOKENS[id] = 'tok_' + id + '_' + Math.random().toString(36).slice(2);
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: id,
    device_token_hash: createHash('sha256').update(TOKENS[id]).digest('hex'), active: 1, created_at: ts });
};
const BARN_2 = JSON.stringify([{ load_index: 1, count: 'NO_COUNT' }, { load_index: 2, count: 'COUNT' }]);
const BARN_1 = JSON.stringify([{ load_index: 1, count: 'COUNT' }]);
const route = (id, drv, date, loads, extra = {}) => ins(raw, 'routes', { id, route_date: date, driver_id: drv,
  status: 'APPROVED', version: 1, approved_at: addDays(date, -1) + 'T01:43:54.261Z', created_at: ts, updated_at: ts,
  data_mode: 'PRODUCTION', load_count: loads, barn_events_json: loads === 2 ? BARN_2 : BARN_1, ...extra });
let orderSeq = 0;
const stop = (routeId, status = 'COMPLETE', loadIndex = 1) => {
  const oid = 'ord_dg_' + (++orderSeq);
  ins(raw, 'orders', { id: oid, customer_name: 'ZZ Dayguard ' + orderSeq, phone: '(555) 010-0' + String(orderSeq).padStart(3, '0'),
    address: orderSeq + ' Invented Way', canonical_key: 'ck_dg_' + orderSeq, package: 'JUNIOR', service: 'STACKED', order_status: status === 'COMPLETE' ? 'COMPLETED' : 'SCHEDULED',
    amount_due_cents: 29500, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'stp_dg_' + orderSeq, route_id: routeId, order_id: oid, stop_sequence: orderSeq,
    status, load_index: loadIndex, load_je: 1, created_at: ts, updated_at: ts });
};
const loadRow = (routeId, drv, date, li, event, at) => ins(raw, 'route_load_events', { id: 'rle_seed_' + routeId + li + event,
  route_id: routeId, driver_id: drv, delivery_date: date, load_index: li, event, write_key: 'rle_' + routeId + '_' + li + '_' + event,
  created_at: at });
const closeRow = (routeId, drv, date, returnAt, closedAt, late = 0) => ins(raw, 'route_day_close', { route_id: routeId,
  driver_id: drv, delivery_date: date, return_kind: 'BARN', return_at: returnAt, return_basis: 'DRIVER_CONFIRMED',
  closed_at: closedAt, received_at: closedAt, closed_by: 'DRIVER', recorded_late: late, money_handoff: 'DONE',
  property_handoff: 'DONE', stops_total: 2, stops_settled: 2, write_key: 'dayclose:' + routeId + ':' + closedAt, created_at: closedAt });

ins(raw, 'standards_revisions', { id: 'std_dg', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 }, SOPHOMORE: { count: 105, price: 175 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });

/* WARRICK: the 9/19 route, delivered and closed on its own day, and today's. */
driver('drv_warrick', 'ZZ Warrick Fenwick');
route('rte_warrick_old', 'drv_warrick', OLD_WARRICK, 2);
stop('rte_warrick_old'); stop('rte_warrick_old', 'COMPLETE', 2);
loadRow('rte_warrick_old', 'drv_warrick', OLD_WARRICK, 1, 'LOAD_CONFIRMED', OLD_WARRICK + 'T14:14:45.448Z');
loadRow('rte_warrick_old', 'drv_warrick', OLD_WARRICK, 1, 'LEFT_BARN', OLD_WARRICK + 'T14:14:53.323Z');
loadRow('rte_warrick_old', 'drv_warrick', OLD_WARRICK, 2, 'LOAD_COUNTED', OLD_WARRICK + 'T17:42:18.159Z');
loadRow('rte_warrick_old', 'drv_warrick', OLD_WARRICK, 2, 'LOAD_CONFIRMED', OLD_WARRICK + 'T17:42:18.474Z');
loadRow('rte_warrick_old', 'drv_warrick', OLD_WARRICK, 1, 'RETURNED_TO_BARN', OLD_WARRICK + 'T17:42:18.975Z');
loadRow('rte_warrick_old', 'drv_warrick', OLD_WARRICK, 2, 'LEFT_BARN', OLD_WARRICK + 'T17:42:19.606Z');
closeRow('rte_warrick_old', 'drv_warrick', OLD_WARRICK, OLD_WARRICK + 'T20:03:10.416Z', OLD_WARRICK + 'T20:05:28.556Z');
route('rte_warrick_today', 'drv_warrick', DAY, 2);
stop('rte_warrick_today'); stop('rte_warrick_today', 'PENDING', 2);

/* CONRAD: the 9/26 route closed late (the return confirmed on the day he closed it), and today's. */
driver('drv_conrad', 'ZZ Conrad Ashby');
route('rte_con_old', 'drv_conrad', OLD_CONRAD, 1);
stop('rte_con_old');
closeRow('rte_con_old', 'drv_conrad', OLD_CONRAD, CARRIED_RETURN, YESTERDAY + 'T14:56:42.330Z', 1);
route('rte_con_today', 'drv_conrad', DAY, 1);
stop('rte_con_today'); stop('rte_con_today');
ins(raw, 'route_departures', { id: 'dep_con_today', route_id: 'rte_con_today', driver_id: 'drv_conrad',
  delivery_date: DAY, departed_at: ago(5 * 60), created_at: ago(5 * 60), updated_at: ago(5 * 60) });

/* Ordinary drivers, and the edges. */
driver('drv_nova', 'ZZ Nova Reed');           // a normal same-day, two-load day
route('rte_nova', 'drv_nova', DAY, 2);
stop('rte_nova'); stop('rte_nova', 'COMPLETE', 2);
route('rte_nova_sat', 'drv_nova', OLD_CONRAD, 1); // an earlier day of hers, never closed
stop('rte_nova_sat');
driver('drv_pike', 'ZZ Pike Laramie');         // a returning driver with no route today
route('rte_pike_old', 'drv_pike', OLD_WARRICK, 2);
stop('rte_pike_old');
closeRow('rte_pike_old', 'drv_pike', OLD_WARRICK, OLD_WARRICK + 'T19:00:00.000Z', OLD_WARRICK + 'T19:01:00.000Z');
driver('drv_twin', 'ZZ Twin Ostrander');       // today's route exists but is not approved (a draft)
route('rte_twin_old', 'drv_twin', OLD_WARRICK, 1);
route('rte_twin_a', 'drv_twin', DAY, 1, { status: 'DRAFT', approved_at: null });
driver('drv_done', 'ZZ Done Whitlow');         // today already closed
route('rte_done_old', 'drv_done', OLD_WARRICK, 1);
route('rte_done_today', 'drv_done', DAY, 1);
closeRow('rte_done_today', 'drv_done', DAY, ago(30), ago(29));
driver('drv_next', 'ZZ Next Saturday');        // a route for a later day than the tap
route('rte_next', 'drv_next', NEXT, 1);

const call = async (handler, path, drv, body) => {
  const request = new Request('https://hsf.test' + path, { method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKENS[drv], 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
  const res = await handler({ request, env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const load = (drv, body) => call(loadPost, '/api/driver/load', drv, body);
const depart = (drv, body) => call(readinessPost, '/api/driver/readiness', drv, { action: 'DEPART', ...body });
const close = (drv, body) => call(dayClosePost, '/api/driver/day-close', drv, body);
const rows = (routeId) => raw.prepare(`SELECT load_index, event, delivery_date, client_created_at, write_key
  FROM route_load_events WHERE route_id = ? ORDER BY created_at, rowid`).all(routeId);
const count = (sql, ...a) => raw.prepare(sql).get(...a).n;
const openQuarantine = () => raw.prepare(`SELECT id, type, message FROM exceptions
  WHERE resolved = 0 AND type IN ('DRIVER_EVENT_QUARANTINED', 'DAY_CLOSE_TIME_REFUSED') ORDER BY created_at, id`).all();
/* What the 4.20.0 phone does with an answer (driver-shared.mjs flushLoadEvents): any ok removes the
   event from its queue; offline keeps it; anything else ALSO removes it, as BLOCKED. */
const phoneKeepsRetrying = (r) => r.status >= 500;

console.log('\n== the rule itself ==');
{
  eq('a tap at 7:46 ET today belongs to today', writeDay(ago(1), new Date().toISOString()), DAY);
  eq('a phone clock in the future is not believed: the receipt names the day',
    writeDay(addDays(DAY, 30) + 'T15:00:00Z', new Date().toISOString()), DAY);
  eq('a Saturday tap that reaches the server days later still belongs to Saturday',
    writeDay(OLD_CONRAD + 'T22:00:00Z', new Date().toISOString()), OLD_CONRAD);
  ok('the 9/19 route is behind a 10/3 tap', routeIsBehind({ route_date: OLD_WARRICK, data_mode: 'PRODUCTION' }, DAY));
  ok('today’s route is not', !routeIsBehind({ route_date: DAY, data_mode: 'PRODUCTION' }, DAY));
  ok('a later route is not this guard’s business', !routeIsBehind({ route_date: NEXT }, DAY));
  ok('a practice route is not guarded', !routeIsBehind({ route_date: OLD_WARRICK, practice_session_id: 'p1' }, DAY));
  eq('Conrad’s carried return is refused', refusedReturnAt({ route: { route_date: DAY }, returnAt: CARRIED_RETURN, closeDay: DAY }),
    'RETURN_BEFORE_ROUTE_DAY');
  eq('a return on the route’s day stands', refusedReturnAt({ route: { route_date: DAY }, returnAt: ago(1), closeDay: DAY }), null);
  eq('a route for a later day than the close is left alone (fixture days)',
    refusedReturnAt({ route: { route_date: NEXT }, returnAt: ago(1), closeDay: DAY }), null);
}

console.log('\n== WARRICK: load 1 started at the barn, phone still on the 9/19 route ==');
let willStart;
{
  const before = rows('rte_warrick_old').length;
  const tap = ago(1);
  willStart = await load('drv_warrick', { route_id: 'rte_warrick_old', load_index: 1, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_rte_warrick_old_1_LOAD_STARTED', client_created_at: tap });
  eq('answered 200', willStart.status, 200);
  eq('  recorded', willStart.data && willStart.data.recorded, true);
  eq('  on today’s route', willStart.data && willStart.data.route_id, 'rte_warrick_today');
  eq('  and says where the phone pointed', willStart.data && willStart.data.redirected_from,
    { route_id: 'rte_warrick_old', route_date: OLD_WARRICK });
  eq('the closed 9/19 route is untouched', rows('rte_warrick_old').length, before);
  const mine = rows('rte_warrick_today');
  eq('today has load 1 starting', mine.map((r) => r.load_index + ' ' + r.event), ['1 LOAD_STARTED']);
  eq('  dated today', mine[0] && mine[0].delivery_date, DAY);
  eq('  at the phone’s 7:46, not the receipt', mine[0] && mine[0].client_created_at, tap);
  eq('  under its own key (the old one names last week’s route)', mine[0] && mine[0].write_key,
    'rle_rte_warrick_old_1_LOAD_STARTED@rte_warrick_today');
  eq('the re-homing is audited', count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'DRIVER_EVENT_REDIRECTED'
    AND entity_id = 'rte_warrick_today'`), 1);
  eq('nothing was quarantined: the answer was unambiguous', openQuarantine().length, 0);
  ok('the phone stops (no retry loop)', !phoneKeepsRetrying(willStart));
}

console.log('\n== WARRICK: the replay of the same queued tap ==');
{
  const again = await load('drv_warrick', { route_id: 'rte_warrick_old', load_index: 1, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_rte_warrick_old_1_LOAD_STARTED', client_created_at: ago(1) });
  eq('answered 200', again.status, 200);
  eq('  already recorded', again.data && again.data.already_recorded, true);
  eq('still one load-1 start today', rows('rte_warrick_today').filter((r) => r.event === 'LOAD_STARTED').length, 1);
  eq('and none on 9/19', rows('rte_warrick_old').filter((r) => r.event === 'LOAD_STARTED').length, 0);
}

console.log('\n== WARRICK, next week: a stale key that last week’s row already holds is not "already recorded" ==');
{
  /* rle_<old>_1_LOAD_CONFIRMED exists on the 9/19 route. Before the guard this answered
     already_recorded and the phone dropped a real confirmation on the floor. */
  const r = await load('drv_warrick', { route_id: 'rte_warrick_old', load_index: 1, event: 'LOAD_CONFIRMED', note: '',
    write_key: 'rle_rte_warrick_old_1_LOAD_CONFIRMED', client_created_at: ago(1) });
  eq('recorded, not swallowed as a replay', r.data && r.data.recorded, true);
  eq('  on today’s route', r.data && r.data.route_id, 'rte_warrick_today');
  const left = await load('drv_warrick', { route_id: 'rte_warrick_old', load_index: 1, event: 'LEFT_BARN', note: '',
    write_key: 'rle_rte_warrick_old_1_LEFT_BARN', client_created_at: ago(1) });
  eq('LEFT_BARN re-homed too', left.data && left.data.route_id, 'rte_warrick_today');
  eq('today now reads start, confirm, left', rows('rte_warrick_today').map((x) => x.load_index + ' ' + x.event),
    ['1 LOAD_STARTED', '1 LOAD_CONFIRMED', '1 LEFT_BARN']);
  eq('9/19 still has exactly its own six events', rows('rte_warrick_old').length, 6);
}

console.log('\n== WARRICK: leaving the barn on the old route goes to today’s route ==');
{
  /* The phone sends the date of the route it holds (app.js readinessDate), so WRONG_DAY never fired. */
  const tap = ago(1);
  const r = await depart('drv_warrick', { route_id: 'rte_warrick_old', date: OLD_WARRICK, leaving_anyway: true,
    client_departed_at: tap, write_key: 'dep_rte_warrick_old_' + OLD_WARRICK });
  eq('answered 200, departed', [r.status, r.data && r.data.departed], [200, true]);
  eq('  on today’s route', r.data && r.data.route_id, 'rte_warrick_today');
  eq('no departure was written to the 9/19 route', count(`SELECT COUNT(*) AS n FROM route_departures WHERE route_id = 'rte_warrick_old'`), 0);
  const d = raw.prepare(`SELECT delivery_date, departed_at FROM route_departures WHERE route_id = 'rte_warrick_today'`).get();
  eq('today’s departure exists, at the tap', d && [d.delivery_date, d.departed_at], [DAY, tap]);
  const again = await depart('drv_warrick', { route_id: 'rte_warrick_old', date: OLD_WARRICK, leaving_anyway: true,
    client_departed_at: tap, write_key: 'dep_rte_warrick_old_' + OLD_WARRICK });
  eq('the replay is the same departure', [again.status, again.data && again.data.departed_at], [200, tap]);
  eq('  one row', count(`SELECT COUNT(*) AS n FROM route_departures WHERE route_id = 'rte_warrick_today'`), 1);
}

console.log('\n== CONRAD: FINISH DAY carrying the 9/26 return time ==');
let conradClose;
{
  const closedAt = ago(1);
  const body = { route_id: 'rte_con_today', closed_at: closedAt, return_kind: 'BARN', return_at: CARRIED_RETURN,
    return_label: '', money_handoff: 'DONE', money_note: '', property_handoff: 'DONE', property_note: '',
    stops_total: 2, stops_settled: 2, write_key: 'dayclose:rte_con_today:' + closedAt };
  conradClose = await close('drv_conrad', body);
  eq('answered 200 and recorded (the close is real)', [conradClose.status, conradClose.data && conradClose.data.recorded], [200, true]);
  const c = raw.prepare(`SELECT * FROM route_day_close WHERE route_id = 'rte_con_today'`).get();
  eq('the carried return time is NOT stored as truth', c && c.return_at, null);
  eq('  the return is NOT RECORDED rather than a stale BARN', c && c.return_kind, 'NOT_RECORDED');
  eq('  and says why', c && c.return_basis, 'PHONE_TIME_REFUSED');
  eq('the close time itself stands', c && c.closed_at, closedAt);
  eq('  not marked late', c && c.recorded_late, 0);
  eq('the response names the refusal', conradClose.data && conradClose.data.time_refused && conradClose.data.time_refused.reason,
    'RETURN_BEFORE_ROUTE_DAY');
  eq('learning gets no return from it', learnableReturnAt(c), null);
  const q = openQuarantine().filter((x) => x.type === 'DAY_CLOSE_TIME_REFUSED');
  eq('one owner card', q.length, 1);
  ok('  naming the earlier close it matches', q[0] && q[0].message.includes(OLD_CONRAD), q[0]);
  const a = raw.prepare(`SELECT after_json FROM audit_log WHERE action = 'DAY_CLOSE_TIME_REFUSED' AND entity_id = ?`).get(q[0] && q[0].id);
  eq('the claimed time is kept whole', a && JSON.parse(a.after_json).payload.return_at, CARRIED_RETURN);
  const w = raw.prepare(`SELECT minutes, end_at, source FROM employee_work WHERE driver_id = 'drv_conrad' AND work_date = ?`).get(DAY);
  ok('pay still follows the close: an APP_DERIVED work row from departure to close', w && w.source === 'APP_DERIVED' &&
    w.end_at === closedAt && w.minutes >= 280, w);
  const again = await close('drv_conrad', body);
  eq('the replay is the same close', [again.status, again.data && again.data.duplicate], [200, true]);
  eq('  and the same single card', openQuarantine().filter((x) => x.type === 'DAY_CLOSE_TIME_REFUSED').length, 1);
}

console.log('\n== a normal same-day two-load day is unaffected ==');
{
  const ev = [[1, 'LOAD_STARTED'], [1, 'LOAD_CONFIRMED'], [1, 'LEFT_BARN'], [1, 'RETURNED_TO_BARN'],
    [2, 'LOAD_STARTED'], [2, 'LOAD_COUNTED'], [2, 'LOAD_CONFIRMED'], [2, 'LEFT_BARN'], [2, 'RETURNED_TO_BARN']];
  const answers = [];
  for (const [li, e] of ev) {
    const r = await load('drv_nova', { route_id: 'rte_nova', load_index: li, event: e, note: '',
      write_key: 'rle_rte_nova_' + li + '_' + e + (e === 'LOAD_COUNTED' ? ':n221' : ''), client_created_at: ago(1),
      ...(e === 'LOAD_COUNTED' ? { counted_pieces: 221, count_started_at: ago(12), count_completed_at: ago(2) } : {}) });
    answers.push([r.status, !!(r.data && r.data.recorded), !!(r.data && r.data.redirected_from)]);
  }
  ok('every event 200, recorded, none re-homed', answers.every((a) => a[0] === 200 && a[1] && !a[2]), answers);
  eq('nine rows on her route, in order', rows('rte_nova').map((r) => r.load_index + ' ' + r.event),
    ev.map(([li, e]) => li + ' ' + e));
  eq('  under the phone’s own keys', rows('rte_nova')[0].write_key, 'rle_rte_nova_1_LOAD_STARTED');
  const r = await load('drv_nova', { route_id: 'rte_nova', load_index: 1, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_rte_nova_1_LOAD_STARTED', client_created_at: ago(1) });
  eq('an ordinary replay is still "already recorded"', r.data && r.data.already_recorded, true);
  const closedAt = ago(0);
  const c = await close('drv_nova', { route_id: 'rte_nova', closed_at: closedAt, return_kind: 'BARN', return_at: ago(1),
    money_handoff: 'DONE', property_handoff: 'DONE', stops_total: 2, stops_settled: 2, write_key: 'dayclose:rte_nova:' + closedAt });
  const row = raw.prepare(`SELECT return_at, return_kind, return_basis FROM route_day_close WHERE route_id = 'rte_nova'`).get();
  eq('her close keeps her return', [c.status, row && row.return_kind, row && row.return_basis], [200, 'BARN', 'DRIVER_CONFIRMED']);
  ok('  with its time', row && row.return_at && row.return_at.slice(0, 10) >= YESTERDAY, row);
  ok('  and no time_refused in the answer', c.data && !c.data.time_refused, c.data);
}

console.log('\n== offline-queued events arriving late are still accepted where they belong ==');
{
  const tapped = earlierToday(180);
  const r = await load('drv_warrick', { route_id: 'rte_warrick_today', load_index: 2, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_rte_warrick_today_2_LOAD_STARTED', client_created_at: tapped });
  eq('a tap from earlier today, sent now, lands on today’s route', [r.status, r.data && r.data.recorded,
    !!(r.data && r.data.redirected_from)], [200, true, false]);
  const sat = await load('drv_nova', { route_id: 'rte_nova_sat', load_index: 1, event: 'RETURNED_TO_BARN', note: '',
    write_key: 'rle_rte_nova_sat_1_RETURNED_TO_BARN', client_created_at: OLD_CONRAD + 'T22:00:00.000Z' });
  eq('a Saturday-evening tap that reaches the server days later lands on that Saturday',
    [sat.status, sat.data && sat.data.recorded, !!(sat.data && sat.data.redirected_from), !!(sat.data && sat.data.quarantined)],
    [200, true, false, false]);
  eq('  on her Saturday route', rows('rte_nova_sat').map((x) => x.event), ['RETURNED_TO_BARN']);
  /* A Saturday closed days later is the legitimate late closeout (Conrad 9/26 on 10/2): kept, late. */
  const closedAt = ago(0);
  const c = await close('drv_nova', { route_id: 'rte_nova_sat', closed_at: closedAt, return_kind: 'BARN', return_at: ago(1),
    money_handoff: 'DONE', property_handoff: 'DONE', stops_total: 1, stops_settled: 1, write_key: 'dayclose:rte_nova_sat:' + closedAt });
  const row = raw.prepare(`SELECT return_at, recorded_late, return_basis FROM route_day_close WHERE route_id = 'rte_nova_sat'`).get();
  eq('a late closeout of an unclosed earlier day still closes it, marked late', [c.status, row && row.recorded_late,
    row && row.return_basis], [200, 1, 'DRIVER_CONFIRMED']);
}

console.log('\n== a returning driver with no route today: kept, carded, applied nowhere ==');
{
  const before = count(`SELECT COUNT(*) AS n FROM route_load_events`);
  const tap = ago(1);
  const r = await load('drv_pike', { route_id: 'rte_pike_old', load_index: 1, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_rte_pike_old_1_LOAD_STARTED', client_created_at: tap });
  eq('answered 200 (the phone stops and is not stranded)', r.status, 200);
  eq('  quarantined, not recorded', [r.data && r.data.quarantined, r.data && r.data.recorded], [true, false]);
  eq('  and says why', r.data && r.data.reason, 'NO_ROUTE_THAT_DAY');
  eq('no load row was written anywhere', count(`SELECT COUNT(*) AS n FROM route_load_events`), before);
  const q = openQuarantine().filter((x) => x.type === 'DRIVER_EVENT_QUARANTINED');
  eq('one owner card', q.length, 1);
  /* The first word of the display name; fixture names all start "ZZ". */
  ok('  that names the driver, the tap and the route date', q[0] && /^ZZ’s phone/.test(q[0].message) &&
    /LOAD STARTED/.test(q[0].message) && q[0].message.includes(OLD_WARRICK), q[0]);
  const a = raw.prepare(`SELECT after_json FROM audit_log WHERE action = 'DRIVER_EVENT_QUARANTINED' AND entity_id = ?`).get(q[0] && q[0].id);
  const kept = a && JSON.parse(a.after_json);
  eq('everything the phone sent is kept', kept && [kept.payload.event, kept.payload.client_created_at, kept.write_day],
    ['LOAD_STARTED', tap, DAY]);
  const again = await load('drv_pike', { route_id: 'rte_pike_old', load_index: 1, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_rte_pike_old_1_LOAD_STARTED', client_created_at: tap });
  eq('the replay is the same quarantined event', again.data && again.data.quarantine_id, r.data && r.data.quarantine_id);
  eq('  still one card', openQuarantine().filter((x) => x.type === 'DRIVER_EVENT_QUARANTINED').length, 1);

  const d = await depart('drv_pike', { route_id: 'rte_pike_old', date: OLD_WARRICK, leaving_anyway: true,
    client_departed_at: tap, write_key: 'dep_rte_pike_old_' + OLD_WARRICK });
  eq('his departure on the old route is refused by name', [d.status, d.data && d.data.error && d.data.error.reason], [400, 'ROUTE_DAY_OVER']);
  ok('  in words the phone shows (it toasts the message and does not retry)',
    /still showing the route for/.test(d.data && d.data.error && d.data.error.message), d.data);
  ok('  with no LEAVE ANYWAY loop offered', !(d.data && d.data.error && d.data.error.may_leave_anyway), d.data);
  eq('  no departure row anywhere', count(`SELECT COUNT(*) AS n FROM route_departures WHERE driver_id = 'drv_pike'`), 0);
  eq('  and the tap is kept for his hours', openQuarantine().filter((x) => /LEAVE THE BARN/.test(x.message)).length, 1);
}

console.log('\n== ambiguous days are never guessed ==');
{
  const two = await load('drv_twin', { route_id: 'rte_twin_old', load_index: 1, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_rte_twin_old_1_LOAD_STARTED', client_created_at: ago(1) });
  /* routes is unique on (route_date, driver_id), so "two routes that day" cannot exist; the code
     still refuses to guess if it ever did. A route that is not approved is no route to re-home to. */
  eq('today’s route is only a draft: quarantined', [two.status, two.data && two.data.reason], [200, 'NO_ROUTE_THAT_DAY']);
  eq('  the draft got nothing', count(`SELECT COUNT(*) AS n FROM route_load_events WHERE route_id = 'rte_twin_a'`), 0);
  const done = await load('drv_done', { route_id: 'rte_done_old', load_index: 1, event: 'LEFT_BARN', note: '',
    write_key: 'rle_rte_done_old_1_LEFT_BARN', client_created_at: ago(1) });
  eq('today already closed: quarantined', [done.status, done.data && done.data.reason], [200, 'THAT_DAYS_ROUTE_ALREADY_CLOSED']);
  const noLoad = await load('drv_warrick', { route_id: 'rte_warrick_old', load_index: 3, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_rte_warrick_old_3_LOAD_STARTED', client_created_at: ago(1) });
  eq('a load today’s route does not have: kept and carded, not applied',
    [noLoad.status, noLoad.data && noLoad.data.reason], [200, 'NO_SUCH_LOAD_THAT_DAY']);
  const full = await load('drv_warrick', { route_id: 'rte_warrick_old', load_index: 2, event: 'LOAD_DID_NOT_FIT', note: '',
    write_key: 'rle_rte_warrick_old_2_LOAD_DID_NOT_FIT', client_created_at: ago(1), left_behind_stop_ids: ['stp_dg_2'] });
  eq('a truck-full report on an old route is never re-homed', [full.status, full.data && full.data.reason],
    [200, 'TRUCK_FULL_ON_A_PAST_ROUTE']);
  eq('  and repaired nothing', count(`SELECT COUNT(*) AS n FROM route_load_events WHERE event = 'LOAD_DID_NOT_FIT'`), 0);
  const nxt = await load('drv_next', { route_id: 'rte_next', load_index: 1, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_rte_next_1_LOAD_STARTED', client_created_at: ago(1) });
  eq('a route for a later day is left exactly as before', [nxt.status, nxt.data && nxt.data.recorded,
    !!(nxt.data && (nxt.data.redirected_from || nxt.data.quarantined))], [200, true, false]);
  const other = await load('drv_pike', { route_id: 'rte_warrick_today', load_index: 1, event: 'LOAD_STARTED', note: '',
    write_key: 'rle_x', client_created_at: ago(1) });
  eq('another driver’s route is still refused', other.status, 403);
  eq('  and nothing of Pike’s reached Warrick’s route', rows('rte_warrick_today').filter((x) => x.write_key === 'rle_x').length, 0);
}

console.log('\n== the owner sees it, owns it and decides ==');
{
  const types = ['PROBLEM_DRIVER_EVENT_QUARANTINED', 'PROBLEM_DAY_CLOSE_TIME_REFUSED'];
  ok('both card types have a decided owner', types.every(isMapped), types.map(isMapped));
  eq('  Bray (back office)', types.map((t) => ownerOf({ type: t }).owner), ['BRAY', 'BRAY']);
  const ex = openQuarantine()[0];
  const card = describeException({ type: ex.type, message: ex.message }, { today: DAY });
  ok('the card names the problem and is not auto-resolved', !card.resolved_now && /DAY THAT WAS ALREADY OVER|WRONG DAY/.test(card.title), card);
  ok('  quotes what happened', card.what === ex.message, card);
  const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' };
  const auth = { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' };
  const list = await problemsGet({ request: new Request('https://hsf.test/api/operator/problems?status=OPEN', { headers: auth }), env, params: {} });
  const body = await list.json();
  const listed = ((body.data || body).problems || []).filter((p) => /QUARANTINED|TIME_REFUSED/.test(p.type));
  eq('PROBLEMS lists every quarantined write', listed.length, openQuarantine().length);
  const today = await todayGet({ request: new Request('https://hsf.test/api/operator/today', { headers: auth }), env, params: {},
    waitUntil: () => {} });
  const t = JSON.stringify(await today.json());
  ok('TODAY carries the cards', t.includes('PROBLEM_DRIVER_EVENT_QUARANTINED') && t.includes('PROBLEM_DAY_CLOSE_TIME_REFUSED'),
    t.slice(0, 300));
  const res = await problemsPost({ request: new Request('https://hsf.test/api/operator/problems', { method: 'POST', headers: auth,
    body: JSON.stringify({ exception_id: ex.id, action: 'RESOLVE', note: 'Hours entered by hand.' }) }), env, params: {} });
  eq('the owner resolves one on PROBLEMS', res.status, 200);
  eq('  and it is closed', raw.prepare(`SELECT resolved FROM exceptions WHERE id = ?`).get(ex.id).resolved, 1);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
