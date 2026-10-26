/* OPS FIXES 1 (Operator 5.0H.150.0, owner 2026-10-26: "see if there are any product improvements you can run").
 *
 *   1. READING NEVER WRITES. GET /api/operator/money-truth ran convergeLedger, GET /api/operator/distance ran
 *      settleDeliveredFees (and refreshLegacyProposals), GET /api/operator/where-trucks wrote the day's location summary
 *      and closed stale sessions. Each GET is called twice against a world where every one of those writes would fire,
 *      and every table's row count and checksum must be unchanged. Then the POSTs that now own those writes do them.
 *   2. PAY END FROM REAL WORK, NOT A LATE TAP. 10/24 Milo: last door 2:20 PM, finish tap 4:12 PM. 10/25 Rhett: last real
 *      work 5:32 PM, catch-up taps 7:11 PM. Both are shown with "last door + drive back + 5" and "last door + 5", the
 *      owner picks, and no recorded pay line changes by itself.
 *   3. QUIET HOURS. A follow-up, reorder or money text is not "send now" before 8:00 AM or after 8:30 PM Georgia time.
 *   4. PIECES PER PACKAGE. Stops with no wood said are their own row; counts outside 50%-150% of the standard are dropped
 *      and counted.
 *
 *   node tests/backend/ops-fixes-1.test.mjs */

import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import * as truthApi from '../../functions/api/operator/money-truth.js';
import * as distanceApi from '../../functions/api/operator/distance.js';
import * as whereApi from '../../functions/api/operator/where-trucks.js';
import * as locationApi from '../../functions/api/driver/location.js';
import * as messagesApi from '../../functions/api/operator/messages.js';
import { closeStaleSessions } from '../../functions/_lib/tracking.mjs';
import { laborEndUnknown, recordLaborEnd } from '../../functions/_lib/money-evidence.mjs';
import { lateEndTap, LATE_TAP_MINUTES } from '../../functions/_lib/late-end-tap.mjs';
import { dayCloseout, setOfficialEnd } from '../../functions/_lib/day-closeout.mjs';
import { decorateItems, consentByPhone } from '../../functions/_lib/message-queue.mjs';
import { isQuietHours, quietOptions } from '../../functions/_lib/quiet-hours.mjs';
import { woodPiecesSummary } from '../../functions/_lib/load-wood.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got).slice(0, 700)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const sha = (s) => createHash('sha256').update(s).digest('hex');
const ADMIN = 'ops-fixes-admin-secret';
const DRIVER_TOKEN = 'ops_fixes_phone_token';
const NOW = new Date().toISOString();
const TODAY = businessToday();
const YESTERDAY = addDays(TODAY, -1);

const call = async (fn, env, path, { method = 'GET', body, token = ADMIN, headers = {} } = {}) => {
  const later = [];
  const res = await fn({ request: new Request('https://x' + path, { method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined }), env, params: {}, waitUntil: (p) => { later.push(p); } });
  await Promise.allSettled(later);    // what the platform finishes after the response
  const j = await res.json();
  return { status: res.status, data: j.data || j, error: j.error || null };
};

/* EVERY TABLE: its row count and a checksum of every row, in rowid order. */
function snapshot(raw) {
  const tables = raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all()
    .map((t) => t.name);
  const out = {};
  for (const t of tables) {
    let rows;
    try { rows = raw.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all(); } catch { rows = raw.prepare(`SELECT * FROM "${t}"`).all(); }
    out[t] = rows.length + ':' + sha(JSON.stringify(rows));
  }
  return out;
}
const diff = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);

/* ============================================================================ 1. READING NEVER WRITES */
console.log('\n== 1. a GET never changes data: money-truth, distance, where-trucks, each called twice ==');
{
  const { raw, db } = freshDb();
  const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN };
  ins(raw, 'standards_revisions', { id: 'std_r', rev: 1, active: 1, created_at: NOW, created_by: 't', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  ins(raw, 'drivers', { id: 'drv_r', display_name: 'ZZ Reader Driver', active: 1, created_at: NOW, updated_at: NOW });
  ins(raw, 'driver_devices', { id: 'dev_r', driver_id: 'drv_r', device_token_hash: sha(DRIVER_TOKEN), active: 1, created_at: NOW });
  /* (a) a delivery completed with no ledger line: convergeLedger would book one */
  ins(raw, 'routes', { id: 'rte_y', route_date: YESTERDAY, driver_id: 'drv_r', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  ins(raw, 'orders', { id: 'ord_led', customer_name: 'Lena Ledger', canonical_key: 'k_led', package: 'JUNIOR', service: 'STACKED',
    order_status: 'COMPLETED', amount_due_cents: 29500, requested_date: YESTERDAY, planned_date: YESTERDAY, pre_cutover: 0,
    data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  ins(raw, 'route_stops', { id: 'stp_led', route_id: 'rte_y', order_id: 'ord_led', stop_sequence: 1, status: 'COMPLETE',
    finalized_amount_cents: 29500, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  ins(raw, 'completion_events', { event_id: 'ce_led', route_stop_id: 'stp_led', event_type: 'COMPLETE',
    client_created_at: YESTERDAY + 'T18:00:00.000Z', server_received_at: YESTERDAY + 'T18:00:01.000Z' });
  /* (b) a delivered order still waiting on a long-distance answer, with an unanswered pre-policy quote */
  ins(raw, 'orders', { id: 'ord_far', customer_name: 'Dee Far', canonical_key: 'k_far', package: 'JUNIOR', service: 'STACKED',
    order_status: 'COMPLETED', amount_due_cents: 29500, requested_date: YESTERDAY, planned_date: YESTERDAY, pre_cutover: 0,
    distance_state: 'AWAITING_DISTANCE_FEE_APPROVAL', address: '1 Far Rd, Ball Ground, GA 30107',
    data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  ins(raw, 'order_items', { id: 'ord_far_i', order_id: 'ord_far', package: 'JUNIOR', quantity: 1, seq: 1, created_at: NOW });
  ins(raw, 'order_distance_quotes', { id: 'odq_far', order_id: 'ord_far', quote_version: 1, road_minutes: 70, road_miles: 40,
    proposed_fee_cents: 5000, state: 'AWAITING_DISTANCE_FEE_APPROVAL', policy_json: null, created_at: NOW });
  /* (c) today's route with an open location session, fixes and no day summary; and a stale session from yesterday */
  ins(raw, 'routes', { id: 'rte_t', route_date: TODAY, driver_id: 'drv_r', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
  ins(raw, 'driver_tracking_sessions', { id: 'trk_t', driver_id: 'drv_r', route_id: 'rte_t', delivery_date: TODAY, started_at: ago(30),
    started_by: 'DEPARTED', provider: 'WEB_FOREGROUND', is_practice: 0, sample_count: 3, quarantined_count: 0, last_sample_at: ago(2),
    last_lat: 34.2, last_lng: -84.14, created_at: ago(30), updated_at: ago(2) });
  for (let i = 0; i < 3; i++) {
    ins(raw, 'driver_locations', { id: 'loc_' + i, session_id: 'trk_t', driver_id: 'drv_r', route_id: 'rte_t', delivery_date: TODAY,
      recorded_at: ago(20 - i * 9), received_at: ago(20 - i * 9), lat: 34.2 + i * 0.006, lng: -84.14 + i * 0.006, accuracy_m: 10,
      speed_mps: 15, source: 'WEB_FOREGROUND', quality: 'GOOD', created_at: ago(20 - i * 9) });
  }
  ins(raw, 'driver_tracking_sessions', { id: 'trk_old', driver_id: 'drv_r', route_id: 'rte_y', delivery_date: YESTERDAY,
    started_at: YESTERDAY + 'T13:00:00.000Z', started_by: 'DEPARTED', provider: 'WEB_FOREGROUND', is_practice: 0, sample_count: 0,
    quarantined_count: 0, last_sample_at: YESTERDAY + 'T19:00:00.000Z', created_at: NOW, updated_at: NOW });

  const before = snapshot(raw);
  const reads = [];
  for (let i = 0; i < 2; i++) {
    reads.push(await call(truthApi.onRequestGet, env, '/api/operator/money-truth'));
    reads.push(await call(distanceApi.onRequestGet, env, '/api/operator/distance'));
    reads.push(await call(whereApi.onRequestGet, env, '/api/operator/where-trucks?date=' + TODAY));
  }
  ok('all six GETs answer 200', reads.every((r) => r.status === 200), reads.map((r) => [r.status, r.error]));
  const after = snapshot(raw);
  eq('NO TABLE CHANGED: every row count and checksum is the same after two of each', diff(before, after), []);
  eq('  the ledger line is still missing, the fee is still open, there is no summary row, the old session is still open', [
    raw.prepare(`SELECT COUNT(*) AS n FROM revenue_entries WHERE order_id = 'ord_led'`).get().n,
    raw.prepare(`SELECT distance_state FROM orders WHERE id = 'ord_far'`).get().distance_state,
    raw.prepare(`SELECT COUNT(*) AS n FROM driver_location_day_summary`).get().n,
    raw.prepare(`SELECT ended_at FROM driver_tracking_sessions WHERE id = 'trk_old'`).get().ended_at], [0, 'AWAITING_DISTANCE_FEE_APPROVAL', 0, null]);

  /* the shapes stayed */
  const mt = reads[0].data, ds = reads[1].data, wt = reads[2].data;
  ok('money-truth keeps `converged` (empty: nothing was converged by a read) and its counts',
    mt.converged && Array.isArray(mt.converged.created) && Array.isArray(mt.converged.keyed) && Array.isArray(mt.converged.questions) &&
    mt.converged.created.length === 0 && !!mt.counts, mt.converged);
  ok('distance keeps orders / waiting / to_text / policy_version', Array.isArray(ds.orders) && typeof ds.waiting === 'number' &&
    typeof ds.to_text === 'number' && ds.policy_version !== undefined, Object.keys(ds));
  const drv = (wt.drivers || []).find((d) => d.driver_id === 'drv_r');
  ok('where-trucks keeps drivers / counts / day_plan, and lists the driver', !!drv && !!wt.counts && Array.isArray(wt.day_plan), Object.keys(wt));

  /* the POSTs that own the writes now do them */
  const conv = await call(truthApi.onRequestPost, env, '/api/operator/money-truth', { method: 'POST', body: { action: 'CONVERGE' } });
  ok('POST CONVERGE books the one missing charge', conv.status === 200 && (conv.data.created || []).some((c) => c.order_id === 'ord_led') &&
    raw.prepare(`SELECT COUNT(*) AS n FROM revenue_entries WHERE order_id = 'ord_led' AND status <> 'VOID'`).get().n === 1, conv.data);
  const conv2 = await call(truthApi.onRequestPost, env, '/api/operator/money-truth', { method: 'POST', body: { action: 'CONVERGE' } });
  ok('  and a second CONVERGE books nothing', (conv2.data.created || []).length === 0, conv2.data);
  const st = await call(distanceApi.onRequestPost, env, '/api/operator/distance', { method: 'POST', body: { action: 'SETTLE' } });
  ok('POST SETTLE waives the fee on the order already delivered', st.status === 200 && (st.data.settled || []).length === 1 &&
    raw.prepare(`SELECT distance_state FROM orders WHERE id = 'ord_far'`).get().distance_state === 'FEE_WAIVED', st.data);
  const loc = await call(locationApi.onRequestPost, env, '/api/driver/location', { method: 'POST', token: DRIVER_TOKEN,
    body: { samples: [{ write_key: 'of1_' + Date.now(), recorded_at: ago(0.5), lat: 34.22, lng: -84.12, accuracy_m: 9, speed_mps: 14 }] } });
  ok('the driver\'s own location post accepts the fix', loc.status === 200 && loc.data.accepted === 1, loc.data);
  eq('  and writes the day summary there (OPEN while the session runs)',
    (raw.prepare(`SELECT status FROM driver_location_day_summary WHERE driver_id = 'drv_r' AND delivery_date = ?`).get(TODAY) || {}).status, 'OPEN');
  const stale = await closeStaleSessions(db);
  ok('the notifier\'s pass closes yesterday\'s forgotten session (and only it)', stale.closed === 1 &&
    !!raw.prepare(`SELECT ended_at FROM driver_tracking_sessions WHERE id = 'trk_old'`).get().ended_at &&
    !raw.prepare(`SELECT ended_at FROM driver_tracking_sessions WHERE id = 'trk_t'`).get().ended_at, stale);
  const before2 = snapshot(raw);
  await call(truthApi.onRequestGet, env, '/api/operator/money-truth');
  await call(distanceApi.onRequestGet, env, '/api/operator/distance');
  await call(whereApi.onRequestGet, env, '/api/operator/where-trucks?date=' + TODAY);
  eq('after the writes, a read is still only a read', diff(before2, snapshot(raw)), []);
}

/* ============================================================================ 2. PAY END FROM REAL WORK */
console.log('\n== 2. a finish tap long after the last door is shown with the door\'s ends, and the owner picks ==');
{
  eq('the rule is 45 minutes', LATE_TAP_MINUTES, 45);
  /* pure: 2:20 PM door, 4:12 PM tap (EDT, so +4h in UTC) */
  const D = '2031-05-03';
  const at = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return D + 'T' + String(h + 4).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':00.000Z'; };
  const L = lateEndTap({ tapAt: at('16:12'), lastDoorAt: at('14:20'), endKind: 'RETURNED', plannedBack: 40 });
  eq('Milo: drove back = 2:20 + 40 + 5 = 3:05 PM; went home = 2:25 PM; the tap 4:12 PM, 1 h 52 min after the door',
    [L.returned_clock, L.home_clock, L.tap_clock, L.gap_words, L.suggested_clock], ['3:05 PM', '2:25 PM', '4:12 PM', '1 h 52 min', '3:05 PM']);
  eq('a tap 45 minutes after the door is not late', lateEndTap({ tapAt: at('15:05'), lastDoorAt: at('14:20'), endKind: null }), null);
  eq('a return that fits the road (long drive back) is not late', lateEndTap({ tapAt: at('15:20'), lastDoorAt: at('14:20'), endKind: 'RETURNED', plannedBack: 60 }), null);
  ok('with no drive back known, only "went home" is proposed and nothing is suggested',
    (() => { const x = lateEndTap({ tapAt: at('16:12'), lastDoorAt: at('14:20'), endKind: null }); return x && x.returned_at === null && x.home_clock === '2:25 PM' && x.suggested_at === null; })());

  /* the world */
  const { raw, db } = freshDb();
  const TS = D + 'T23:00:00.000Z';
  ins(raw, 'standards_revisions', { id: 'std_p', rev: 1, active: 1, created_at: TS, created_by: 't', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const day = (rid, drv, name, { depart, doors, close, returnKind = null, returnAt = null, plan = null, loads = null, extra = [] }) => {
    ins(raw, 'drivers', { id: drv, display_name: name, active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'routes', { id: rid, route_date: D, driver_id: drv, status: 'APPROVED', data_mode: 'PRODUCTION', load_count: loads ? loads.length : 1,
      planned_schedule_json: plan ? JSON.stringify({ load_segments: [{ segment: 1, last_finish: plan[0], back_at_barn: plan[1] }] }) : null,
      created_at: TS, updated_at: TS });
    ins(raw, 'orders', { id: 'ord_' + rid, customer_name: 'Pat Customer ' + rid, canonical_key: 'k_' + rid, package: 'JUNIOR', service: 'STACKED',
      order_status: 'COMPLETED', amount_due_cents: 29500, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'route_stops', { id: 'stp_' + rid, route_id: rid, order_id: 'ord_' + rid, stop_sequence: 1, status: 'COMPLETE',
      finalized_amount_cents: 29500, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'route_departures', { id: 'dep_' + rid, route_id: rid, driver_id: drv, delivery_date: D, departed_at: at(depart), created_at: TS, updated_at: TS });
    ins(raw, 'route_load_events', { id: 'le_' + rid, route_id: rid, driver_id: drv, delivery_date: D, load_index: 1, event: 'LEFT_BARN',
      client_created_at: at(depart), created_at: at(depart) });
    for (const [i, ev] of (loads || []).entries()) {
      for (const [k, [event, hhmm]] of ev.entries()) ins(raw, 'route_load_events', { id: 'le_' + rid + '_' + i + '_' + k, route_id: rid, driver_id: drv,
        delivery_date: D, load_index: i + 1, event, client_created_at: at(hhmm), created_at: at(hhmm) });
    }
    for (const [i, [type, hhmm]] of doors.concat(extra).entries()) {
      ins(raw, 'completion_events', { event_id: 'ce_' + rid + '_' + i, route_stop_id: 'stp_' + rid, event_type: type,
        client_created_at: at(hhmm), server_received_at: at(hhmm) });
    }
    if (returnAt && returnKind === 'BARN') ins(raw, 'route_load_events', { id: 'ler_' + rid, route_id: rid, driver_id: drv, delivery_date: D,
      load_index: loads ? loads.length : 1, event: 'RETURNED_TO_BARN', client_created_at: at(returnAt), created_at: at(returnAt) });
    ins(raw, 'route_day_close', { route_id: rid, driver_id: drv, delivery_date: D, return_kind: returnKind, return_at: returnAt ? at(returnAt) : null,
      closed_at: at(close), received_at: at(close), closed_by: 'DRIVER', recorded_late: 0, created_at: TS });
    const minutes = Math.round((Date.parse(at(close)) - Date.parse(at(depart))) / 60000);
    ins(raw, 'employee_work', { id: 'wrk_' + rid, driver_id: drv, work_date: D, start_at: at(depart), end_at: at(close), minutes,
      source: 'APP_DERIVED', evidence: 'OBSERVED', route_id: rid, status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
    ins(raw, 'employee_compensation', { id: 'cmp_' + rid, driver_id: drv, work_id: 'wrk_' + rid, work_date: D, minutes, hourly_cents: 1600,
      base_cents: Math.round(minutes * 1600 / 60), owed_cents: Math.round(minutes * 1600 / 60), paid_cents: null, payment_status: 'OWED',
      source: 'SYSTEM_DERIVED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
  };
  /* Milo 10/24: last door 2:20 PM (PAYMENT 2:18, PHOTO 2:19, COMPLETE 2:20), back at the barn 4:10, FINISH DAY 4:12; a NOTE and a REVIEW
     tapped at 4:00 are not door work. The plan's drive back was 40 min. */
  day('rte_milo', 'drv_milo', 'Milo McBurney', { depart: '08:00', doors: [['PAYMENT', '14:18'], ['PHOTO', '14:19'], ['COMPLETE', '14:20']],
    extra: [['NOTE', '16:00'], ['REVIEW', '16:05']], close: '16:12', returnKind: 'BARN', returnAt: '16:10', plan: ['2:20 PM', '3:00 PM'] });
  /* Rhett 10/25: last real work 5:32 PM, catch-up FINISH DAY 7:11 PM, no return recorded, plan's drive back 30 min. */
  day('rte_rhett', 'drv_rhett', 'Rhett Thorsby', { depart: '09:00', doors: [['COMPLETE', '17:32']], close: '19:11', plan: ['5:32 PM', '6:02 PM'] });
  /* Ana: an ordinary day, back at the barn 25 min after her last door and closed at 2:30: nothing to ask. */
  day('rte_ana', 'drv_ana', 'Ana Ordinary', { depart: '08:00', doors: [['COMPLETE', '14:00']], close: '14:30', returnKind: 'BARN', returnAt: '14:25',
    plan: ['2:00 PM', '2:25 PM'] });
  /* Tom: two loads and no plan figure; his first drive back (10:00 door -> 10:35 barn) is the measured one. */
  day('rte_tom', 'drv_tom', 'Tom Twoloads', { depart: '08:00', doors: [['COMPLETE', '10:00'], ['COMPLETE', '13:00']], close: '15:00',
    returnKind: 'BARN', returnAt: '14:58', loads: [[['RETURNED_TO_BARN', '10:35']], [['LEFT_BARN', '11:00']]] });
  const payLines = () => raw.prepare(`SELECT id, owed_cents, adjustment_cents, minutes FROM employee_compensation ORDER BY id`).all();
  const linesBefore = payLines();

  const rows = await laborEndUnknown(db);
  const milo = rows.find((r) => r.route_id === 'rte_milo'), rhett = rows.find((r) => r.route_id === 'rte_rhett'), tom = rows.find((r) => r.route_id === 'rte_tom');
  eq('MONEY -> Needs attention: Milo, Rhett and Tom have a row; Ana does not', rows.map((r) => r.route_id).sort(), ['rte_milo', 'rte_rhett', 'rte_tom']);
  ok('Milo\'s row: END TIME NEEDS YOUR PICK, last door 2:20 PM, tap 4:12 PM, drove back 3:05 PM, went home 2:25 PM',
    milo && milo.kind === 'LATE_END_TAP' && /END TIME NEEDS YOUR PICK/.test(milo.title) && /2:20 PM/.test(milo.known) && /4:12 PM/.test(milo.known) &&
    /drove back: 3:05 PM/.test(milo.missing) && /went home: 2:25 PM/.test(milo.missing) && /or keep 4:12 PM/.test(milo.missing), milo);
  ok('  the NOTE and REVIEW taps at 4:00 are not door work (last door stays 2:20)', milo && milo.late_end.last_door_clock === '2:20 PM', milo && milo.late_end);
  ok('Rhett\'s row (no return recorded): 7:11 PM tap, 1 h 39 min after 5:32 PM; drove back 6:07 PM, went home 5:37 PM',
    rhett && rhett.late_end.tap_clock === '7:11 PM' && rhett.late_end.gap_words === '1 h 39 min' && rhett.late_end.returned_clock === '6:07 PM' &&
    rhett.late_end.home_clock === '5:37 PM', rhett && rhett.late_end);
  ok('Tom: no plan figure, so his own first drive back (35 min, measured) gives 1:40 PM',
    tom && tom.late_end.drive_back_minutes === 35 && tom.late_end.drive_back_basis === 'MEASURED' && tom.late_end.returned_clock === '1:40 PM', tom && tom.late_end);
  eq('reading the rows changed no pay line', payLines(), linesBefore);

  /* the day close-out */
  const co = await dayCloseout(db, D, { now: Date.parse('2031-05-05T14:00:00.000Z') });
  const line = (id) => co.drivers.find((x) => x.driver_id === id);
  ok('close-out: Milo\'s end needs a pick, with both times beside the tap', line('drv_milo').end_pick_required === true &&
    line('drv_milo').late_end.returned_clock === '3:05 PM' && line('drv_milo').late_end.home_clock === '2:25 PM' && line('drv_milo').late_end.tap_clock === '4:12 PM',
    line('drv_milo'));
  ok('  the check says it in words', co.checks.some((c) => c.kind === 'END_NOT_CONFIRMED' && c.late_end_tap && c.driver_id === 'drv_milo' &&
    /4:12 PM/.test(c.text) && /3:05 PM if he drove back/.test(c.text) && /2:25 PM if he went home/.test(c.text)), co.checks.map((c) => c.text));
  eq('  Ana needs only the ordinary OK', [line('drv_ana').end_pick_required, line('drv_ana').late_end], [false, null]);
  const blind = await setOfficialEnd(db, { date: D, driverId: 'drv_milo', mode: 'CONFIRM', by: 'BRAY' });
  ok('CONFIRM of a late tap is refused: the owner must pick', !blind.ok && blind.code === 'END_PICK_REQUIRED' && /3:05 PM/.test(blind.message), blind);
  const pick = await setOfficialEnd(db, { date: D, driverId: 'drv_milo', mode: 'PICK', pick: 'RETURNED', by: 'BRAY' });
  ok('PICK RETURNED sets Milo\'s official end to 3:05 PM', pick.ok && pick.official_end_at === at('15:05'), pick);
  const ana = await setOfficialEnd(db, { date: D, driverId: 'drv_ana', mode: 'CONFIRM', by: 'BRAY' });
  ok('an ordinary end still confirms in one tap', ana.ok && ana.official_end_at === at('14:30'), ana);
  const co2 = await dayCloseout(db, D, { now: Date.parse('2031-05-05T14:00:00.000Z') });
  const m2 = co2.drivers.find((x) => x.driver_id === 'drv_milo');
  eq('  Milo\'s hours now run 8:00 AM to 3:05 PM (7 h, to the quarter hour)', [m2.end_clock, m2.end_confirmed, m2.minutes], ['3:05 PM', true, 420]);
  ok('  and the audit keeps the pick and the times shown', !!raw.prepare(`SELECT 1 FROM audit_log WHERE action = 'CLOSEOUT_END_CONFIRMED' AND entity_id = 'drv_milo'
    AND after_json LIKE '%"pick":"RETURNED"%' AND after_json LIKE '%late_end%'`).get());
  eq('picking an end changed no recorded pay line (PAID does that, as before)', payLines(), linesBefore);

  /* Rhett's answer on MONEY */
  const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN };
  const early = await call(truthApi.onRequestPost, env, '/api/operator/money-truth', { method: 'POST',
    body: { action: 'LABOR_END', route_id: 'rte_rhett', answer: 'RETURNED', return_time: '17:00' } });
  ok('a return before his last door is refused', early.status === 400 && early.error && /RETURN_TIME_OUT_OF_RANGE/.test(JSON.stringify(early.error)), early);
  const home = await call(truthApi.onRequestPost, env, '/api/operator/money-truth', { method: 'POST',
    body: { action: 'LABOR_END', route_id: 'rte_rhett', answer: 'NO_RETURN' } });
  ok('WENT HOME for Rhett: recorded, nothing added or taken from his pay, and the close-out will offer 5:37 PM', home.status === 200 &&
    home.data.late_end_tap === true && home.data.added_to_pay === false && /5:37 PM/.test(home.data.says) && /nothing was changed/.test(home.data.says), home.data);
  eq('  his pay line is exactly as it was', payLines(), linesBefore);
  const co3 = await dayCloseout(db, D, { now: Date.parse('2031-05-05T14:00:00.000Z') });
  const r3 = co3.drivers.find((x) => x.driver_id === 'drv_rhett');
  eq('  the close-out proposes 5:37 PM from what you said, no pick needed', [r3.proposed_end_clock, r3.end_stated, r3.end_pick_required], ['5:37 PM', true, false]);
  const rc = await setOfficialEnd(db, { date: D, driverId: 'drv_rhett', mode: 'CONFIRM', by: 'BRAY' });
  ok('  and CONFIRM takes it', rc.ok && rc.official_end_at === at('17:37'), rc);
  const left = (await laborEndUnknown(db)).map((r) => r.route_id).sort();
  eq('Rhett\'s row is gone; Milo and Tom still wait on MONEY until answered there', left, ['rte_milo', 'rte_tom']);
  const r2 = await recordLaborEnd(db, { routeId: 'rte_milo', answer: 'RETURNED', returnTime: '15:05', who: 'BRAY' });
  ok('Milo DROVE BACK at 15:05 on MONEY: recorded, pay line untouched', r2.ok && r2.added_to_pay === false && r2.late_end_tap === true, r2);
  eq('  every pay line is still as recorded', payLines(), linesBefore);
}

/* ============================================================================ 3. QUIET HOURS */
console.log('\n== 3. quiet hours: no follow-up, reorder or money text is "send now" before 8:00 AM or after 8:30 PM ==');
{
  const et = (hhmm) => Date.parse('2031-05-05T' + hhmm + ':00.000-04:00');   // Georgia on a daylight-time day
  eq('6:09 AM, 7:59 AM quiet; 8:00 AM, noon, 8:30 PM not; 8:31 PM quiet',
    ['06:09', '07:59', '08:00', '12:00', '20:30', '20:31'].map((t) => isQuietHours(et(t))), [true, true, false, false, false, true]);
  const { db } = freshDb();
  const mk = () => [
    { key: 'FOLLOW_UP:o1', type: 'FOLLOW_UP', auto_draft: 'Hi Ms. Moss, this is Lyle.', phone: '(555) 010-0101', status: 'READY', customer_name: 'Dee Moss' },
    { key: 'UNPAID_AFTER_DELIVERY:r1', type: 'UNPAID_AFTER_DELIVERY', auto_draft: 'Hi Mr. Penn, $295 is still open.', phone: '(555) 010-0102', status: 'READY', customer_name: 'Al Penn' },
    { key: 'REORDER:x1', type: 'REORDER', auto_draft: 'Hi Ms. Reed, time for wood?', phone: '(555) 010-0103', status: 'READY', customer_name: 'Bo Reed' },
    { key: 'DAY_BEFORE:s1', type: 'DAY_BEFORE', auto_draft: 'Hi Mr. Day, tomorrow 9-11:30.', phone: '(555) 010-0104', status: 'READY', customer_name: 'Cy Day' },
    { key: 'ACK:o2', type: 'ACK', auto_draft: 'Hi Mr. Ack, got your order.', phone: '(555) 010-0105', status: 'READY', customer_name: 'Ed Ack' }
  ];
  const at609 = mk();
  await decorateItems(db, at609, consentByPhone([]), { now: et('06:09') });
  eq('at 6:09 AM: check-in, money text and reorder say SEND AFTER 8:00 AM; day-before and confirmation still TEXT',
    at609.map((i) => [i.type, i.primary.act, i.primary.label]), [
      ['FOLLOW_UP', 'msgq-later', 'SEND AFTER 8:00 AM'], ['UNPAID_AFTER_DELIVERY', 'msgq-later', 'SEND AFTER 8:00 AM'],
      ['REORDER', 'msgq-later', 'SEND AFTER 8:00 AM'], ['DAY_BEFORE', 'msgq-text', 'TEXT'], ['ACK', 'msgq-text', 'TEXT']]);
  ok('  the words stay (copyable), and the row carries its window for the phone to re-judge', at609[0].draft === 'Hi Ms. Moss, this is Lyle.' &&
    at609[0].quiet_hours === true && at609[0].send_window && at609[0].send_window.from === '08:00' && at609[0].send_window.until === '20:30', at609[0]);
  ok('  a day-before text carries no window at all', at609[3].send_window === undefined, at609[3]);
  const at800 = mk();
  await decorateItems(db, at800, consentByPhone([]), { now: et('08:00') });
  eq('at 8:00 AM every row is TEXT again', at800.map((i) => i.primary.act), ['msgq-text', 'msgq-text', 'msgq-text', 'msgq-text', 'msgq-text']);
  const at2045 = mk();
  await decorateItems(db, at2045, consentByPhone([]), { now: et('20:45') });
  eq('at 8:45 PM the follow-up waits again', at2045[0].primary, { act: 'msgq-later', label: 'SEND AFTER 8:00 AM', quiet: true });

  eq('production always judges quiet hours by its clock', quietOptions({}, new Request('https://x/')), { quietHours: true });
  eq('the local gate (test controls) has them off unless a request states its clock',
    quietOptions({ HSF_TEST_CONTROLS: '1' }, new Request('https://x/')), { quietHours: false });
  eq('  X-HSF-Test-Now pins the clock', quietOptions({ HSF_TEST_CONTROLS: '1' }, new Request('https://x/', { headers: { 'X-HSF-Test-Now': '2031-05-05T10:09:00.000Z' } })),
    { quietHours: true, now: Date.parse('2031-05-05T10:09:00.000Z') });

  /* through the endpoint: Lyle's 6:09 AM day-after check-in */
  const { raw, db: db2 } = freshDb();
  ins(raw, 'drivers', { id: 'drv_q', display_name: 'Silas Quiet', active: 1, created_at: NOW, updated_at: NOW });
  const d = YESTERDAY;
  ins(raw, 'routes', { id: 'rte_q', route_date: d, driver_id: 'drv_q', status: 'APPROVED', version: 1, approved_at: NOW, created_at: NOW, updated_at: NOW });
  ins(raw, 'orders', { id: 'ord_q', customer_name: 'Dave Followup', title: 'Mr.', phone: '404-555-0144', address: '1 Zz Test Rd', package: 'JUNIOR',
    service: 'STACKED', order_status: 'COMPLETED', requested_date: d, planned_date: d, canonical_key: 'k_q', data_mode: 'PRODUCTION', pre_cutover: 0,
    amount_due_cents: 29500, revision: 1, created_at: NOW, updated_at: NOW });
  ins(raw, 'route_stops', { id: 'stp_q', route_id: 'rte_q', order_id: 'ord_q', stop_sequence: 1, status: 'COMPLETE', planned_arrival_min: 600,
    planned_departure_min: 630, created_at: NOW, updated_at: NOW });
  ins(raw, 'completion_events', { event_id: 'ce_q', route_stop_id: 'stp_q', event_type: 'COMPLETE', client_created_at: d + 'T15:00:00.000Z', server_received_at: d + 'T15:00:01.000Z' });
  const env = { HSF_DB: db2, HSF_OPERATOR_TOKEN: ADMIN, HSF_TEST_CONTROLS: '1' };
  const sixOhNine = TODAY + 'T10:09:00.000Z';   // 6:09 AM in Georgia while daylight time runs; 5:09 AM after it ends: quiet either way
  const q1 = await call(messagesApi.onRequestGet, env, '/api/operator/messages', { headers: { 'X-HSF-Test-Now': sixOhNine } });
  const row1 = (q1.data.items || []).find((i) => i.key === 'FOLLOW_UP:ord_q');
  ok('GET /operator/messages at 6:09 AM: the check-in says SEND AFTER 8:00 AM, with its words', row1 && row1.primary &&
    row1.primary.act === 'msgq-later' && !!row1.draft && row1.send_window && row1.send_window.words === 'Send after 8:00 AM', row1 || q1);
  const q2 = await call(messagesApi.onRequestGet, env, '/api/operator/messages', { headers: { 'X-HSF-Test-Now': TODAY + 'T16:00:00.000Z' } });
  const row2 = (q2.data.items || []).find((i) => i.key === 'FOLLOW_UP:ord_q');
  ok('  at noon it is TEXT', row2 && row2.primary && row2.primary.act === 'msgq-text', row2);
  const card = await call(messagesApi.onRequestGet, env, '/api/operator/messages?view=followups', { headers: { 'X-HSF-Test-Now': sixOhNine } });
  const crow = (card.data.rows || []).find((r) => r.order_id === 'ord_q');
  ok('  the follow-up card\'s row (TODAY\'s run) carries the same answer', crow && crow.primary && crow.primary.act === 'msgq-later' && !!crow.send_window, crow || card.data);
}

/* ============================================================================ 4. PIECES PER PACKAGE */
console.log('\n== 4. pieces per package: wood said or its own row; typos dropped and counted ==');
{
  const { raw, db } = freshDb();
  const TS = '2031-05-03T20:00:00.000Z';
  ins(raw, 'standards_revisions', { id: 'std_w', rev: 1, active: 1, created_at: TS, created_by: 't', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  ins(raw, 'drivers', { id: 'drv_w', display_name: 'Warrick Wood', active: 1, created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_w1', route_date: '2031-05-03', driver_id: 'drv_w', status: 'APPROVED', data_mode: 'PRODUCTION', load_count: 2, created_at: TS, updated_at: TS });
  /* load 1: he said NORMAL at the barn; load 2: he never said */
  ins(raw, 'route_load_events', { id: 'lw1', route_id: 'rte_w1', driver_id: 'drv_w', delivery_date: '2031-05-03', load_index: 1, event: 'WOOD_LOADED',
    wood_type: 'NORMAL', client_created_at: '2031-05-03T12:00:00.000Z', created_at: '2031-05-03T12:00:00.000Z' });
  let n = 0;
  const stack = (pieces, { load = 1, woodSource = null, woodType = null, payloadWood = null } = {}) => {
    const id = 'w' + (++n);
    ins(raw, 'orders', { id: 'ord_' + id, customer_name: 'Wood ' + id, canonical_key: 'k_' + id, package: 'JUNIOR', service: 'STACKED',
      order_status: 'COMPLETED', amount_due_cents: 29500, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'route_stops', { id: 'stp_' + id, route_id: 'rte_w1', order_id: 'ord_' + id, stop_sequence: n, status: 'COMPLETE', load_index: load,
      wood_type: woodType, wood_source: woodSource, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'completion_events', { event_id: 'ce_' + id, route_stop_id: 'stp_' + id, event_type: 'COMPLETE',
      event_payload_json: JSON.stringify({ pieces, ...(payloadWood ? { wood_type: payloadWood } : {}) }),
      client_created_at: '2031-05-03T15:' + String(n).padStart(2, '0') + ':00.000Z', server_received_at: TS });
  };
  stack(210); stack(205); stack(840); stack(74);                                                  // load 1, said NORMAL at the barn
  stack(180, { load: 2, woodSource: 'DOOR', woodType: 'MEXICAN', payloadWood: 'MEXICAN' });         // said at the door
  stack(250, { load: 2, woodType: 'NORMAL', payloadWood: 'NORMAL' });                               // never said: the stamp is not a statement
  stack(2100, { load: 2, woodType: 'NORMAL' });                                                     // never said, and a typo
  const w = await woodPiecesSummary(db);
  const row = (wood) => w.rows.find((r) => r.wood_type === wood && r.package === 'JUNIOR');
  eq('Normal Junior: 210 and 205 averaged (207.5); 840 and 74 dropped', [row('NORMAL').average, row('NORMAL').stops, row('NORMAL').dropped], [207.5, 2, 2]);
  eq('Secondary Junior said at the door: 180', [row('MEXICAN').average, row('MEXICAN').stops, row('MEXICAN').dropped], [180, 1, 0]);
  ok('the stops nobody said the wood for are their own row ("Wood not recorded"), 2100 dropped there too',
    row('UNRECORDED') && row('UNRECORDED').wood_label === 'Wood not recorded' && row('UNRECORDED').average === 250 &&
    row('UNRECORDED').stops === 1 && row('UNRECORDED').dropped === 1 && row('UNRECORDED').standard === null, row('UNRECORDED'));
  eq('totals: 4 counted, 3 dropped, 2 with no wood said', [w.recorded, w.dropped, w.wood_not_recorded], [4, 3, 2]);
  ok('the basis says what was left out', /3 left out/.test(w.basis) && /nobody said the/.test(w.basis), w.basis);
  eq('the band is half to one and a half times the standard', row('NORMAL').band, { low: 105, high: 315 });
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
