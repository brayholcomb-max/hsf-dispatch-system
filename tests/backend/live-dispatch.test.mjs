/* LIVE DISPATCH (live-dispatch-1, Operator 5.0H.169.0 / Driver 4.37.0 / hsf-driver-v114, migration 0121; owner 2026-11-07).
 *
 * Saturday 11/7 in production: Dan canceled at the door after Bowman had tapped PARKED; the Operator set the order
 * CANCELED; from then on every whole-day approval failed (CANCELED_ORDER, or a DELETE of Dan's stop that 0029's
 * trigger refuses: COMMIT_FAILED), and two same-day orders added with POST /routes/:id/stops never reached a phone.
 * This holds, on the real schema, planner and endpoints in-process (no dev server, no network):
 *   1. THE DEADLOCK IS GONE: a canceled stop with work on it is CLOSED. APPROVE_ALL lands with it on the day, keeps
 *      the row exactly as it is, never deletes it; preflight of a plan that still carries Dan warns, never refuses;
 *      the whole-route stops endpoint keeps it too.
 *   2. CANCELED / REFUSED AT THE DOOR: the driver's DOOR_CANCELED event and the Operator's /door-outcome close the stop
 *      with $0 and the reason, cancel the order, raise one card; a delivered stop is refused; a stop HSF canceled
 *      first only gains the outcome.
 *   3. ADD TO DRIVER NOW: the preview times his remaining stops from where he is NOW (his phone's position, not a stale
 *      tap), judges an arrival window by the ARRIVAL (6:30-8:00 PM: there by 8:00 is on time even when he finishes
 *      after 8), his end by his LAST DELIVERY against the end he said (not "back at the barn"), suggests a position,
 *      says when a barn trip is needed; a send versions only his route (snapshot, times, loads), touches nobody else,
 *      reaches his phone; a warning needs a typed reason; a changed route is refused with the new picture; a stop that
 *      was put on a route and never sent is taken over.
 *   4. SAME-DAY ORDERS: an order the Operator types for today is a choice for "Add to driver now" at once.
 *   5. THE JUNIOR GOAL: UNLOAD_STARTED and STACKED are taken from the phone, change nothing else, and driver-stats
 *      splits the stop; app.js carries the same 50 minutes.
 *
 *   node tests/backend/live-dispatch.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { approveDay } from './_approve-helper.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { preflight, buildCommit } from '../../functions/_lib/day-commit.mjs';
import { promiseOf, judgePromise } from '../../functions/_lib/live-add.mjs';
import { JUNIOR_GOAL_MINUTES, juniorGoalFor, stopSplit } from '../../functions/_lib/junior-goal.mjs';
import { isClosedAtDoor } from '../../functions/_lib/worked.mjs';
import { routeProgress, runningLateCustomers, STALL_AFTER_MIN } from '../../functions/_lib/stalled-drivers.mjs';
import { tightStops, slackRequired } from '../../functions/_lib/window-slack.mjs';
import { PLANNER_TUNING, tunedMatrix } from '../../functions/_lib/planner-tuning.mjs';
import { serviceMinutesForItems, defaultAssumptions, estimateMatrix } from '../../functions/_lib/optimizer/adapter.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 1500)); }
};

const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };
globalThis.Date = FakeDate;

const WORDS = ['Cedar', 'Hazel', 'Juniper', 'Linden', 'Maple', 'Rowan', 'Sorrel', 'Tamarack', 'Willow', 'Alder', 'Birch'];
const MODS = {
  '/api/operator/plan': '../../functions/api/operator/plan.js',
  '/api/operator/live-add': '../../functions/api/operator/live-add.js',
  '/api/operator/door-outcome': '../../functions/api/operator/door-outcome.js',
  '/api/operator/crew-intent': '../../functions/api/operator/crew-intent.js',
  '/api/operator/orders': '../../functions/api/operator/orders.js',
  '/api/driver/events': '../../functions/api/driver/events.js',
  '/api/driver/route/current': '../../functions/api/driver/route/current.js',
  '/api/operator/route-insert': '../../functions/api/operator/route-insert.js',
  '/api/operator/today': '../../functions/api/operator/today.js',
  '/api/operator/settings': '../../functions/api/operator/settings.js'
};
let seq = 0;
async function world(date) {
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();
  ins(raw, 'standards_revisions', { id: 'std_ld', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-ld-admin-' + Math.random().toString(36).slice(2) };
  const tokens = new Map();
  const call = async (path, { body = null, method = null, token = null, params = {} } = {}) => {
    const key = path.split('?')[0];
    const mod = await import(MODS[key] || (/^\/api\/operator\/orders\/[^/]+$/.test(key) ? '../../functions/api/operator/orders/[orderId].js'
      : /^\/api\/operator\/orders\/[^/]+\/office-contact$/.test(key) ? '../../functions/api/operator/orders/[orderId]/office-contact.js'
      : /^\/api\/operator\/orders\/[^/]+\/move$/.test(key) ? '../../functions/api/operator/orders/[orderId]/move.js'
      : /^\/api\/operator\/routes\/[^/]+\/stops$/.test(key) ? '../../functions/api/operator/routes/[routeId]/stops.js'
      : ('../../functions' + key + '.js')));
    const m = method || (body ? 'POST' : 'GET');
    const fn = mod['onRequest' + m.charAt(0) + m.slice(1).toLowerCase()];
    const bg = [];
    const res = await fn({ request: new Request('https://hsf.test' + path, { method: m,
        headers: { Authorization: 'Bearer ' + (token || ENV.HSF_OPERATOR_TOKEN), 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined }), env: ENV, params, waitUntil: (p) => bg.push(p) });
    let j = null; try { j = await res.json(); } catch { j = null; }
    await Promise.allSettled(bg);
    return { status: res.status, data: j && j.data !== undefined ? j.data : j, error: j && j.error, raw: j };
  };
  const driver = async (name, je, av = {}) => {
    const id = 'drv_ld' + (++seq);
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
      role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 'trk_ld' + seq, driver_id: id, name: name + ' truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
      capacity_juniors: 0, model_planning_je: je, make: 'Toyota', model: 'Tacoma', created_at: TS, updated_at: TS });
    if (av !== null) {
      ins(raw, 'driver_availability', { id: 'av_ld' + (++seq), driver_id: id, delivery_date: date, response: 'YES',
        requested_start: '07:00', estimated_end: '18:00', end_is_hard: 0, created_at: TS, updated_at: TS, ...av });
    }
    const tok = 'zz-ld-phone-' + id + '-' + Math.random().toString(36).slice(2);
    ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: id, device_token_hash: await sha256Hex(tok), active: 1, created_at: TS });
    tokens.set(id, tok);
    return id;
  };
  const order = (pkg = 'JUNIOR', extra = {}) => {
    const id = 'ord_ld' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'kld' + seq, customer_name: 'ZZ ' + WORDS[seq % WORDS.length] + ' ' + seq,
      phone: '(555) 010-01' + String(10 + (seq % 80)), address: (200 + seq * 9) + ' Invented Fixture Ln, Ball Ground, GA',
      package: pkg, service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: date, time_window: '8:00am-6:00pm',
      amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', ...extra });
    ins(raw, 'order_items', { id: 'oi_ld' + seq, order_id: id, seq: 1, package: pkg, quantity: 1, created_at: TS, updated_at: TS });
    return id;
  };
  let evn = 0;
  const tap = (driverId, stopId, type, payload = {}, at = null) => call('/api/driver/events', { token: tokens.get(driverId),
    body: { events: [{ event_id: 'ev_ld_' + (++evn) + '_' + type, route_stop_id: stopId, event_type: type,
      client_created_at: at || new Date().toISOString(), payload }] } });
  const stops = () => raw.prepare(
    `SELECT r.driver_id, r.id AS route_id, r.status AS route_status, r.version AS route_version, s.id, s.order_id, s.status,
            s.stop_sequence, s.version, s.load_index, s.planned_arrival_min, s.planned_departure_min, s.door_outcome,
            s.operational_snapshot_json IS NOT NULL AS has_snapshot, s.finalized_amount_cents
       FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ? AND r.status != 'CANCELED'
      ORDER BY r.driver_id, s.stop_sequence`).all(date);
  return { raw, db, ENV, call, driver, order, tap, stops, tokens };
}
/* Approving a SENT day again, the way the Operator does mid-day: REVIEW REPAIR (GET ?replan=1), then APPROVE_ALL. */
async function approveSentDay(call, date, key) {
  const rep = await call('/api/operator/plan?date=' + date + '&replan=1');
  const d = rep.data || {};
  if (!d.plan || !d.plan_id) return { ok: false, why: 'no repair plan', rep: rep.raw };
  const res = await call('/api/operator/plan', { body: { date, action: 'APPROVE_ALL',
    source: String(d.plan_id).indexOf('repair_') === 0 ? 'REPAIR' : undefined,
    plan_id: d.plan_id, server_plan_token: d.server_plan_token, input_hash: d.input_hash, plan_fingerprint: d.plan_fingerprint,
    idempotency_key: key, assignments: d.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id, ...(s.visit ? { visit: s.visit } : {}) })) })) } });
  return { ok: res.status === 200, status: res.status, data: res.raw, plan_id: d.plan_id };
}
const H = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

try { await main(); }
catch (e) { failures += 1; console.log('FAIL the suite threw: ' + ((e && e.stack) || e)); }
finally { globalThis.Date = RealDate; }
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);

async function main() {
  console.log('\n==== 0. the rules on their own ====');
  {
    const p = promiseOf({ time_commitment: '6:30pm-8:00pm' }, null);
    ok('a plain window is kept by the ARRIVAL, whatever its width (6:30-8:00 PM)', p && p.measures === 'ARRIVAL', p);
    const j = judgePromise(p, H('19:55'), (st) => st + 50);
    ok('  there at 7:55 PM, done 8:45 PM: ON TIME (the 11/7 BREAKS_PROMISE was this)', j.verdict === 'ON_TIME', j);
    const late = judgePromise(p, H('20:10'), (st) => st + 50);
    ok('  there at 8:10 PM: LATE by 10 min', late.verdict === 'LATE' && late.late_min === 10, late);
    const early = judgePromise(p, H('18:00'), (st) => st + 50);
    ok('  there at 6:00 PM: EARLY, starts at 6:30 (a 30-min wait)', early.verdict === 'EARLY' && early.wait_min === 30 && early.start === H('18:30'), early);
    const told = promiseOf({ time_commitment: '8:00am-6:00pm' }, { start_min: H('14:00'), end_min: H('16:00') });
    ok('  what the customer was TOLD (the day-before text) is the window when there is one', told.source === 'TOLD' &&
      told.intervals[0].start === H('14:00') && told.measures === 'ARRIVAL', told);
    const by = promiseOf({ time_commitment: 'before 5pm' }, null);
    ok('  a done-by ("before 5pm") is kept by the FINISH', by && by.measures === 'FINISH', by);
    ok('isClosedAtDoor: CANCELED + work = closed; CANCELED alone = not; PENDING with work = not',
      isClosedAtDoor('CANCELED', 2) && !isClosedAtDoor('CANCELED', 0) && !isClosedAtDoor('PENDING', 3) &&
      isClosedAtDoor('CANCELED', 0, 'CANCELED_AT_DOOR'), null);
    ok('the Junior goal is 50 minutes a Junior, Juniors only', JUNIOR_GOAL_MINUTES === 50 &&
      juniorGoalFor([{ package: 'JUNIOR', quantity: 2 }]).minutes === 100 && juniorGoalFor([{ package: 'SOPHOMORE', quantity: 1 }]) === null, null);
    const sp = stopSplit({ parkedAt: '2031-06-14T19:00:00Z', unloadAt: '2031-06-14T19:06:00Z', stackedAt: '2031-06-14T19:41:00Z', completeAt: '2031-06-14T19:50:00Z' });
    ok('  the split: 6 before unloading, 35 unloading + stacking, 9 after, 50 in all', sp.before_unload === 6 &&
      sp.unload_and_stack === 35 && sp.after_stack === 9 && sp.total === 50, sp);
    const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
    ok('  the Driver app carries the same 50', /var JUNIOR_GOAL_MINUTES = 50;/.test(app), null);
  }

  setClock('2031-06-14T01:30:00.000Z');                    // Friday 9:30 PM in Georgia, the evening before
  const D = '2031-06-14';
  const w = await world(D);
  const bowman = await w.driver('ZZ Bowmanhurst', 1.55, { requested_start: '07:00', estimated_end: '22:00', end_is_hard: 1, end_basis: 'STATED' });
  const brax = await w.driver('ZZ Barrettwood', 2.45, { requested_start: '09:00', estimated_end: '18:00' });
  for (let i = 0; i < 5; i++) w.order('JUNIOR');
  await w.call('/api/operator/crew-intent', { body: { date: D, mode: 'USE_ALL' } });
  const sent = await approveDay(w.call, D);
  ok('the day is sent', sent.ok, sent);
  const s0 = w.stops();
  const mine = (d) => w.stops().filter((s) => s.driver_id === d);
  ok('  both drivers carry work', mine(bowman).length >= 2 && mine(brax).length >= 1, s0);

  console.log('\n==== 1. THE DEADLOCK: a customer cancels at the door after PARKED, then HSF cancels the order ====');
  setClock('2031-06-14T15:00:00.000Z');                    // 11:00 AM
  const [first1, dan] = mine(bowman);
  for (const t of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED']) await w.tap(bowman, first1.id, t);
  for (const t of ['DELIVERED', 'PAYMENT']) await w.tap(bowman, first1.id, t, t === 'PAYMENT' ? { method: 'CASH', verified_amount_cents: 29500 } : {});
  const done = await w.tap(bowman, first1.id, 'COMPLETE');
  ok('  his first delivery is done', done.status === 200 && w.raw.prepare(`SELECT status FROM route_stops WHERE id = ?`).get(first1.id).status === 'COMPLETE', done.raw);
  for (const t of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED']) await w.tap(bowman, dan.id, t);
  /* The 11/7 sequence exactly: the ORDER is canceled from the Operator (the stop becomes CANCELED with work on it). */
  const rev = w.raw.prepare(`SELECT revision FROM orders WHERE id = ?`).get(dan.order_id).revision;
  const cx = await w.call('/api/operator/orders/' + dan.order_id, { method: 'PATCH', params: { orderId: dan.order_id },
    body: { order_status: 'CANCELED', correction_reason: 'Canceled at the door', expected_revision: rev } });
  ok('  the Operator cancels the order', cx.status === 200, cx.raw);
  const danRow = () => w.raw.prepare(`SELECT id, status, door_outcome, door_outcome_reason, finalized_amount_cents FROM route_stops WHERE id = ?`).get(dan.id);
  ok('  Dan’s stop is CANCELED with work on it (the trigger would refuse to delete it)', danRow() && danRow().status === 'CANCELED', danRow());
  const delTry = (() => { try { w.raw.prepare(`DELETE FROM route_stops WHERE id = ?`).run(dan.id); return 'deleted'; } catch (e) { return String(e.message); } })();
  ok('  (the database refuses a DELETE of it: that is what made every approval fail)', /worked on/.test(delTry), delTry);

  const pf = await preflight(w.db, { date: D, assignments: [{ driver_id: bowman, stops: mine(bowman).map((s) => ({ order_id: s.order_id })) },
    { driver_id: brax, stops: mine(brax).map((s) => ({ order_id: s.order_id })) }] });
  ok('a plan that still carries Dan is NOT refused (no CANCELED_ORDER, no PROTECTED_WORK)', !pf.problems.some((p) => /CANCELED_ORDER|PROTECTED_WORK/.test(p.kind)), pf.problems);
  ok('  it says once that Dan stays on the route as closed', pf.warnings.some((x) => x.kind === 'KEPT_CLOSED_AT_DOOR' && x.order_id === dan.order_id), pf.warnings);
  const bc = await buildCommit(w.db, { date: D, assignments: [{ driver_id: bowman, stops: mine(bowman).filter((s) => s.id !== dan.id).map((s) => ({ order_id: s.order_id })) },
    { driver_id: brax, stops: mine(brax).map((s) => ({ order_id: s.order_id })) }], actorId: 'test' });
  ok('a commit of a plan WITHOUT Dan does not try to delete his stop', !bc.committedState.removed_stops.some((r) => r.stop_id === dan.id), bc.committedState.removed_stops);

  setClock('2031-06-14T15:05:00.000Z');
  const again = await approveSentDay(w.call, D, 'ld-again-1');
  ok('APPROVE_ALL of the whole day lands with Dan closed on it (it was COMMIT_FAILED on 11/7)', again.ok, again);
  ok('  Dan’s stop is still there, exactly the same row, CANCELED', danRow() && danRow().id === dan.id && danRow().status === 'CANCELED', danRow());

  const routeId = mine(bowman)[0].route_id;
  const keepOrder = mine(bowman).filter((s) => s.status === 'PENDING' || s.status === 'COMPLETE').map((s, i) => ({ order_id: s.order_id, stop_sequence: i + 1 }));
  const whole = await w.call('/api/operator/routes/' + routeId + '/stops', { params: { routeId }, body: { stops: keepOrder } });
  ok('the whole-route stops endpoint keeps Dan too (no 500 from the trigger)', whole.status === 200 && danRow() && danRow().id === dan.id, whole.raw);

  console.log('\n==== 2. CANCELED AT THE DOOR, said by the Operator for a stop HSF canceled first ====');
  const reasons = await w.call('/api/operator/door-outcome');
  ok('the reasons are plain words', reasons.status === 200 && reasons.data.reasons.some((r) => r.code === 'CHANGED_MIND'), reasons.raw);
  const noWhy = await w.call('/api/operator/door-outcome', { body: { stop_id: dan.id, reason_code: 'OTHER' } });
  ok('  "Other" with no words is refused, nothing written', noWhy.status === 400 && !danRow().door_outcome, noWhy.raw);
  const said = await w.call('/api/operator/door-outcome', { body: { stop_id: dan.id, reason_code: 'CHANGED_MIND', reason: 'Wanted it next week' } });
  ok('  the outcome and the reason are added to Dan’s closed stop', said.status === 200 && danRow().door_outcome === 'CANCELED_AT_DOOR' &&
    /Changed their mind: Wanted it next week/.test(danRow().door_outcome_reason), { said: said.raw, row: danRow() });
  const doneRefused = await w.call('/api/operator/door-outcome', { body: { stop_id: first1.id, reason_code: 'CHANGED_MIND' } });
  ok('  a delivered stop is refused (409 ALREADY_DELIVERED)', doneRefused.status === 409 && JSON.stringify(doneRefused.raw).includes('ALREADY_DELIVERED'), doneRefused.raw);

  console.log('\n==== 2b. the DRIVER closes a stop at the door ====');
  const braxStops = mine(brax);
  const bx = braxStops[braxStops.length - 1];
  for (const t of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED']) await w.tap(brax, bx.id, t);
  const badDoor = await w.tap(brax, bx.id, 'DOOR_CANCELED', { reason_code: 'OTHER' });
  ok('a DOOR_CANCELED with no reason is refused in words, nothing changes', badDoor.data.results[0].ok === false &&
    w.raw.prepare(`SELECT status FROM route_stops WHERE id = ?`).get(bx.id).status === 'PENDING', badDoor.raw);
  const door = await w.tap(brax, bx.id, 'DOOR_CANCELED', { outcome: 'REFUSED_AT_DOOR', reason_code: 'WOOD_QUALITY', reason: 'Too wet' });
  const bxRow = w.raw.prepare(`SELECT status, door_outcome, door_outcome_by, door_outcome_reason, finalized_amount_cents FROM route_stops WHERE id = ?`).get(bx.id);
  ok('  the stop is CANCELED, $0, REFUSED_AT_DOOR, said by the DRIVER, with the reason', door.data.results[0].ok && bxRow.status === 'CANCELED' &&
    bxRow.finalized_amount_cents === 0 && bxRow.door_outcome === 'REFUSED_AT_DOOR' && bxRow.door_outcome_by === 'DRIVER' && /Too wet/.test(bxRow.door_outcome_reason), bxRow);
  ok('  the order is canceled', w.raw.prepare(`SELECT order_status FROM orders WHERE id = ?`).get(bx.order_id).order_status === 'CANCELED', null);
  const card = w.raw.prepare(`SELECT severity, message FROM exceptions WHERE route_stop_id = ? AND type = 'CANCELED_AT_DOOR'`).all(bx.id);
  ok('  one WARN card for the Operator says it in words', card.length === 1 && card[0].severity === 'WARN' && /refused at the door/.test(card[0].message), card);
  const after = await w.tap(brax, bx.id, 'COMPLETE');
  ok('  a later tap on it is refused as canceled (never delivered, never paid)', after.data.results[0].code === 'STOP_CANCELED', after.raw);
  setClock('2031-06-14T15:20:00.000Z');
  const again2 = await approveSentDay(w.call, D, 'ld-again-2');
  ok('  and the day still approves with two closed stops on it', again2.ok, again2);

  console.log('\n==== 3. ADD TO DRIVER NOW ====');
  setClock('2031-06-14T19:30:00.000Z');                    // 3:30 PM
  const evening = w.order('JUNIOR', { time_commitment: '6:30pm-8:00pm', time_window: '6:30pm-8:00pm', customer_name: 'ZZ Verretson Evening' });
  const choices = await w.call('/api/operator/live-add?date=' + D);
  ok('the same-day order is a choice at once, with the day’s drivers', choices.status === 200 &&
    choices.data.orders.some((o) => o.order_id === evening) && choices.data.drivers.some((d) => d.driver_id === bowman) && choices.data.sent, choices.raw);
  /* A stale tap at 11:00 and a fresh phone position at 3:28 PM: the anchor is the phone. */
  ins(w.raw, 'driver_tracking_sessions', { id: 'trk_sess_ld', driver_id: bowman, delivery_date: D, started_at: '2031-06-14T15:00:00.000Z',
    provider: 'WEB', last_lat: 34.30, last_lng: -84.20, last_accuracy_m: 20, last_sample_at: '2031-06-14T19:28:00.000Z', sample_count: 40 });
  const otherBefore = JSON.stringify(mine(brax).map((s) => [s.id, s.status, s.version, s.planned_arrival_min, s.route_version]));
  const bowmanVersion = mine(bowman)[0].route_version;
  const pv = await w.call('/api/operator/live-add', { body: { date: D, driver_id: bowman, order_id: evening } });
  ok('the preview answers (200), nothing written', pv.status === 200 && pv.data.sent === false && mine(bowman)[0].route_version === bowmanVersion, pv.raw);
  const P = pv.data || {};
  ok('  timed from his phone’s position just now, not his 11:00 tap', P.anchor && P.anchor.kind === 'GPS', P.anchor);
  const nv = (P.stops || []).find((s) => s.is_new);
  ok('  the new stop is timed, with a suggested place and the slots to choose from', nv && nv.arrive && Number.isInteger(P.suggested.position) &&
    P.slots.length >= 1 && P.slots.some((s) => s.suggested), { stops: P.stops, slots: P.slots });
  ok('  the evening window is judged by the ARRIVAL', nv && nv.promise && nv.promise.measures === 'ARRIVAL', nv);
  ok('  his end is his last delivery, against the 10:00 PM he said (no PAST_DRIVER_END for a 9 PM finish)',
    !(P.warnings || []).some((x) => x.kind === 'PAST_DRIVER_END') && P.stated_end === '10:00 PM', { warnings: P.warnings, last: P.last_finish });
  ok('  his done and closed stops are listed as history', (P.done || []).some((s) => s.status === 'DONE') && (P.done || []).some((s) => s.status === 'CLOSED'), P.done);
  ok('  says it in words', /on ZZ|Bowmanhurst/.test(String(P.says || '')) || /route/.test(String(P.says || '')), P.says);

  const stale = await w.call('/api/operator/live-add', { body: { date: D, driver_id: bowman, order_id: evening, send: true,
    route_version: bowmanVersion - 1, reason: 'ok by phone' } });
  ok('a send against an older route version is refused (ROUTE_CHANGED) with the new picture', stale.status === 409 &&
    JSON.stringify(stale.raw).includes('ROUTE_CHANGED') && stale.raw.error && stale.raw.error.preview, stale.raw);

  const send = await w.call('/api/operator/live-add', { body: { date: D, driver_id: bowman, order_id: evening, send: true,
    route_version: P.route_version, position: P.position, new_load: P.new_load, reason: P.needs_reason ? 'Bowman said yes by phone' : undefined } });
  ok('SEND puts it on his route (200)', send.status === 200 && send.data.sent === true, send.raw);
  const nb = mine(bowman);
  const newStop = nb.find((s) => s.order_id === evening);
  ok('  a new route version for him', nb[0].route_version === bowmanVersion + 1, nb.map((s) => s.route_version));
  ok('  the new stop has a snapshot, a version and the previewed arrival', newStop && newStop.has_snapshot && newStop.version >= 1 &&
    newStop.planned_arrival_min === nv.arrive_min, newStop);
  ok('  his delivered stop is untouched and Dan stays closed', nb.find((s) => s.id === first1.id).status === 'COMPLETE' && danRow().status === 'CANCELED', nb);
  ok('  nobody else moved (Barrett: same stops, versions, times)', JSON.stringify(mine(brax).map((s) => [s.id, s.status, s.version, s.planned_arrival_min, s.route_version])) === otherBefore,
    { before: otherBefore, after: mine(brax) });
  ok('  the order is ASSIGNED on today', w.raw.prepare(`SELECT order_status FROM orders WHERE id = ?`).get(evening).order_status === 'ASSIGNED', null);
  ok('  a live_adds row records it', w.raw.prepare(`SELECT COUNT(*) AS n FROM live_adds WHERE order_id = ?`).get(evening).n === 1, null);
  const phone = await w.call('/api/driver/route/current?date=' + D, { token: w.tokens.get(bowman) });
  const onPhone = JSON.stringify(phone.raw || {});
  ok('  HIS PHONE gets it on its next read', phone.status === 200 && onPhone.includes(evening), phone.status);
  const note = w.raw.prepare(`SELECT COUNT(*) AS n FROM driver_notifications WHERE driver_id = ?`).get(bowman).n;
  ok('  and he is told his route changed (driver_notifications)', note >= 1, note);
  const commitRow = w.raw.prepare(`SELECT committed_state_json FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED' ORDER BY created_at DESC LIMIT 1`).get(D);
  const cs = JSON.parse(commitRow.committed_state_json);
  ok('  the day’s commitment still names every driver (only his route replaced)', cs.routes.some((r) => r.driver_id === brax) && cs.routes.some((r) => r.driver_id === bowman), cs.routes.map((r) => r.driver_id));

  console.log('\n==== 3b. a warning needs a typed reason; a never-sent stop is taken over ====');
  setClock('2031-06-14T20:00:00.000Z');                    // 4:00 PM
  const tight = w.order('JUNIOR', { time_commitment: '4:00pm-4:10pm', time_window: '4:00pm-4:10pm', customer_name: 'ZZ Tightwindow Athens' });
  /* The 11/7 path that never reached a phone: put on Barrett's route by the stops endpoint (no snapshot, version 0). */
  const bRoute = mine(brax)[0].route_id;
  const raw0 = await w.call('/api/operator/routes/' + bRoute + '/stops', { params: { routeId: bRoute }, body: { order_id: tight, stop_sequence: 9 } });
  ok('(the old way: the stop is on the route, version 0, no snapshot)', raw0.status === 200 &&
    mine(brax).some((s) => s.order_id === tight && s.version === 0 && !s.has_snapshot), raw0.raw);
  const choices2 = await w.call('/api/operator/live-add?date=' + D);
  ok('  it is still a choice for Add to driver now (it never reached a phone)', choices2.data.orders.some((o) => o.order_id === tight), choices2.data.orders);
  const pv2 = await w.call('/api/operator/live-add', { body: { date: D, driver_id: brax, order_id: tight, position: 0 } });
  ok('  a promise it breaks is a WARNING with words, never a refusal', pv2.status === 200 && pv2.data.needs_reason &&
    pv2.data.warnings.some((x) => x.kind === 'BREAKS_PROMISE' && /4:00 PM to 4:10 PM|4:00pm-4:10pm/.test(x.what)), pv2.raw);
  const noReason = await w.call('/api/operator/live-add', { body: { date: D, driver_id: brax, order_id: tight, position: 0, send: true,
    route_version: pv2.data.route_version } });
  ok('  SEND without a reason: 409 NEEDS_REASON, nothing written', noReason.status === 409 && JSON.stringify(noReason.raw).includes('NEEDS_REASON') &&
    mine(brax).some((s) => s.order_id === tight && s.version === 0), noReason.raw);
  const withReason = await w.call('/api/operator/live-add', { body: { date: D, driver_id: brax, order_id: tight, position: 0, send: true,
    route_version: pv2.data.route_version, reason: 'Customer said a little late is fine' } });
  ok('  SEND with a typed reason: sent', withReason.status === 200, withReason.raw);
  const taken = mine(brax).filter((s) => s.order_id === tight);
  ok('  the never-sent stop became the sent one (one stop, snapshot, version >= 1)', taken.length === 1 && taken[0].has_snapshot && taken[0].version >= 1, taken);
  const la = w.raw.prepare(`SELECT override_reason, warnings_json FROM live_adds WHERE order_id = ?`).get(tight);
  ok('  the reason is kept with the warnings', la && /little late/.test(la.override_reason) && /BREAKS_PROMISE/.test(la.warnings_json), la);

  console.log('\n==== 3c. refusals in words ====');
  const twice = await w.call('/api/operator/live-add', { body: { date: D, driver_id: bowman, order_id: evening } });
  ok('an order already on a phone is refused by name (ALREADY_ON_A_ROUTE)', twice.status === 409 && JSON.stringify(twice.raw).includes('ALREADY_ON_A_ROUTE'), twice.raw);
  const nobody = await w.driver('ZZ Quillon', 2.2, null);
  const x = w.order('JUNIOR');
  const noYes = await w.call('/api/operator/live-add', { body: { date: D, driver_id: nobody, order_id: x } });
  ok('a driver with no YES and no route is refused (DRIVER_NOT_ON_DAY)', noYes.status === 409 && JSON.stringify(noYes.raw).includes('DRIVER_NOT_ON_DAY'), noYes.raw);

  console.log('\n==== 3d. wood: a load that does not fit asks for a barn trip ====');
  const big = w.order('JUNIOR', { customer_name: 'ZZ Bigload Second' });
  ins(w.raw, 'order_items', { id: 'oi_ld_big2', order_id: big, seq: 2, package: 'JUNIOR', quantity: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  const pv3 = await w.call('/api/operator/live-add', { body: { date: D, driver_id: bowman, order_id: big, new_load: false, position: 0 } });
  ok('two Juniors on his 1.55 truck without a barn trip: a wood warning names "Barn trip first"', pv3.status === 200 &&
    pv3.data.warnings.some((x2) => (x2.kind === 'OVER_TRUCK' || x2.kind === 'NOT_ON_TRUCK') && /Barn trip first/.test(x2.what)), pv3.raw);
  const pv4 = await w.call('/api/operator/live-add', { body: { date: D, driver_id: bowman, order_id: big, new_load: true, position: 0 } });
  const nb4 = (pv4.data.stops || []).find((s) => s.is_new);
  ok('  with "Barn trip first" the stop starts its own load, after a barn visit', pv4.status === 200 && nb4 && nb4.barn_before && pv4.data.new_load === true, pv4.raw);

  console.log('\n==== 4. coaching taps ====');
  const nbStops = mine(bowman).filter((s) => s.status === 'PENDING');
  const target = nbStops[0];
  setClock('2031-06-14T20:30:00.000Z');
  for (const t of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED']) await w.tap(bowman, target.id, t);
  const u = await w.tap(bowman, target.id, 'UNLOAD_STARTED');
  const st = await w.tap(bowman, target.id, 'STACKED');
  ok('START UNLOAD and STACKED are taken from the phone', u.data.results[0].ok && st.data.results[0].ok, [u.raw, st.raw]);
  ok('  and change nothing else: the stop is still open, no money moved', w.raw.prepare(`SELECT status FROM route_stops WHERE id = ?`).get(target.id).status === 'PENDING' &&
    !w.raw.prepare(`SELECT 1 FROM payment_status WHERE route_stop_id = ?`).get(target.id), null);

  console.log('\n==== 6. MOVING AN ORDER OFF A DAY THAT HOLDS A CLOSED STOP (Aubrey, 11/7) ====');
  /* Bowman's route still holds Dan's worked, canceled stop. Aubrey's stop on it has work (ETA sent, driving), and she
     moves to Sunday. On 11/7 she stayed PENDING on Saturday, Sunday could not plan her, and Saturday could not drop her. */
  const D2 = '2031-06-15';
  const aub = mine(bowman).find((s) => s.status === 'PENDING');
  ok('(an open stop on Bowman’s route, next to Dan’s closed one)', !!aub && danRow().status === 'CANCELED', mine(bowman));
  for (const t of ['ETA_SENT', 'STARTED_DRIVING']) await w.tap(bowman, aub.id, t);
  const TS2 = new Date().toISOString();
  ins(w.raw, 'driver_availability', { id: 'av_ld_d2', driver_id: brax, delivery_date: D2, response: 'YES',
    requested_start: '09:00', estimated_end: '18:00', end_is_hard: 0, created_at: TS2, updated_at: TS2 });
  const sun = w.order('JUNIOR', { requested_date: D2, customer_name: 'ZZ Sunday Anchor' });
  await w.call('/api/operator/crew-intent', { body: { date: D2, mode: 'USE_ALL' } });
  const sunSent = await approveDay(w.call, D2);
  ok('Sunday is sent (one order on Barrett)', sunSent.ok, sunSent);
  const revA = w.raw.prepare(`SELECT revision FROM orders WHERE id = ?`).get(aub.order_id).revision;
  const mv = await w.call('/api/operator/orders/' + aub.order_id + '/move', { params: { orderId: aub.order_id },
    body: { date: D2, expected_revision: revA } });
  ok('POST /orders/:id/move to Sunday: moved', mv.status === 200 && mv.data.moved === true, mv.raw);
  const aubRow = w.raw.prepare(`SELECT status, door_outcome, door_outcome_reason, finalized_amount_cents FROM route_stops WHERE id = ?`).get(aub.id);
  ok('  the Saturday stop (worked on) is kept CLOSED as MOVED, $0, with the reason', aubRow && aubRow.status === 'CANCELED' &&
    aubRow.door_outcome === 'MOVED' && /Moved to 2031-06-15/.test(aubRow.door_outcome_reason) && aubRow.finalized_amount_cents === 0, aubRow);
  ok('  the order is not canceled, and is dated Sunday', (() => { const o = w.raw.prepare(`SELECT order_status, planned_date FROM orders WHERE id = ?`).get(aub.order_id);
    return o.order_status !== 'CANCELED' && o.planned_date === D2; })(), null);
  const late = await w.tap(bowman, aub.id, 'PARKED');
  ok('  a late tap from Bowman’s phone is told she moved to another day', late.data.results[0].code === 'STOP_CANCELED' &&
    /moved to another day/.test(late.data.results[0].message), late.raw);
  const ri = await w.call('/api/operator/route-insert', { body: { date: D2, driver_id: brax, order_ids: [aub.order_id], after_order_id: sun } });
  ok('Sunday SEES her: route-insert times her on Barrett instead of refusing her as off the day or on a route', ri.status === 200 ||
    !/NOT_ON_THIS_DAY|ALREADY_ON_A_ROUTE/.test(JSON.stringify(ri.raw)), ri.raw);
  const sunAdd = await w.call('/api/operator/live-add', { body: { date: D2, driver_id: brax, order_id: aub.order_id } });
  const sunSend = await w.call('/api/operator/live-add', { body: { date: D2, driver_id: brax, order_id: aub.order_id, send: true,
    route_version: sunAdd.data && sunAdd.data.route_version, reason: 'Moved from Saturday at her request' } });
  ok('  and goes on Barrett’s Sunday route (Add to driver now)', sunSend.status === 200 && w.raw.prepare(
    `SELECT COUNT(*) AS n FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ? AND s.order_id = ? AND s.status = 'PENDING'`).get(D2, aub.order_id).n === 1,
    { preview: sunAdd.raw, send: sunSend.raw });
  setClock('2031-06-14T21:00:00.000Z');
  const sat = await approveSentDay(w.call, D, 'ld-saturday-after-move');
  const { eligibleOrderIds } = await import('../../functions/_lib/day-commit.mjs');
  const satEligible = await eligibleOrderIds(w.db, D);
  ok('Saturday no longer holds her as promised (the whole-day check will not demand her back)', !satEligible.includes(aub.order_id), satEligible);
  const satProblems = JSON.stringify((sat.data && sat.data.error) || {});
  ok('  a Saturday re-approval is not refused over Dan or Aubrey (only over what is really wrong)', sat.ok ||
    (!satProblems.includes(aub.order_id) && !/COMMIT_FAILED|CANCELED_ORDER|INCOMPLETE_DAY/.test(satProblems)), sat);
  ok('  and both stay closed on Bowman’s route', danRow().status === 'CANCELED' &&
    w.raw.prepare(`SELECT status FROM route_stops WHERE id = ?`).get(aub.id).status === 'CANCELED', null);
  const notWorked = mine(bowman).find((s) => s.status === 'PENDING' && s.order_id !== evening && s.order_id !== aub.order_id) ||
    mine(brax).find((s) => s.status === 'PENDING' && s.order_id !== tight);
  if (notWorked) {
    const revB = w.raw.prepare(`SELECT revision FROM orders WHERE id = ?`).get(notWorked.order_id).revision;
    const mv2 = await w.call('/api/operator/orders/' + notWorked.order_id + '/move', { params: { orderId: notWorked.order_id },
      body: { date: D2, expected_revision: revB } });
    ok('a stop NOBODY worked on is simply taken off the old day (remembered for the phone)', mv2.status === 200 &&
      !w.raw.prepare(`SELECT id FROM route_stops WHERE id = ?`).get(notWorked.id) &&
      !!w.raw.prepare(`SELECT stop_id FROM route_stop_tombstones WHERE stop_id = ?`).get(notWorked.id), mv2.raw);
  }

  console.log('\n==== 7. THE ROOM BEFORE A WINDOW ENDS (Mr. Mullingham: 16 min) ====');
  ok('the rule: 30 for a 1st stop, 45 for a 2nd, 60 for a 3rd or after a reload', slackRequired(1, false) === 30 &&
    slackRequired(2, false) === 45 && slackRequired(3, false) === 60 && slackRequired(1, true) === 60, null);
  const mundy = tightStops([{ order_id: 'a', customer_name: 'Post', planned_arrival_min: H('10:37'), load_index: 1, window_text: '10:30am-12:30pm' },
    { order_id: 'b', customer_name: 'Gibson', planned_arrival_min: H('11:04'), load_index: 1, window_text: '11:30am-2:00pm' },
    { order_id: 'c', customer_name: 'Scarlett', planned_arrival_min: H('14:20'), load_index: 2, window_text: '2:30pm-4:00pm' },
    { order_id: 'd', customer_name: 'Mundy', planned_arrival_min: H('16:14'), load_index: 2, window_text: '2:30pm-4:30pm' }]);
  ok('  11/7 as planned: Mr. Mullingham (4:14 against 4:30, 4th stop) is under the rule, said in words', mundy.some((t) => t.order_id === 'd' && t.room === 16 &&
    t.required === 60 && /16 min before the end/.test(t.what)), mundy);
  ok('  Mr. Post (1st stop, 113 min of room) is not', !mundy.some((t) => t.order_id === 'a'), mundy);

  console.log('\n==== 8. A DRIVER WHO HAS NOT MOVED ON, AND THE CUSTOMERS IT MAKES LATE (Sawyer, Ms. Stoddard) ====');
  setClock('2031-06-20T23:00:00.000Z');                  // Friday 7 PM, the evening before
  const D3 = '2031-06-21';
  const w3 = await world(D3);
  const sawyer = await w3.driver('ZZ Sawyerfield', 3.5, { requested_start: '06:00', estimated_end: '18:00' });
  const hensley = w3.order('JUNIOR', { customer_name: 'Hal Hendersen', time_commitment: '8:00am-10:30am', time_window: '8:00am-10:30am' });
  const stoddard = w3.order('SOPHOMORE', { customer_name: 'Sara Stockhouse', time_commitment: '9:00am-11:00am', time_window: '9:00am-11:00am' });
  await w3.call('/api/operator/crew-intent', { body: { date: D3, mode: 'USE_ALL' } });
  const s3 = await approveDay(w3.call, D3);
  ok('the day is sent (Hensley, then Stoddard)', s3.ok, s3);
  const st3 = w3.stops();
  const hStop = st3.find((x) => x.order_id === hensley), sStop = st3.find((x) => x.order_id === stoddard);
  ok('  both on Sawyer, Hensley first', hStop && sStop && hStop.stop_sequence < sStop.stop_sequence, st3);
  const doneAt = new Date(Date.UTC(2031, 5, 21, 13, 22)).toISOString();   // 9:22 AM EDT
  setClock(doneAt);
  for (const t of ['ETA_SENT', 'STARTED_DRIVING', 'PARKED', 'DELIVERED']) await w3.tap(sawyer, hStop.id, t, {}, doneAt);
  await w3.tap(sawyer, hStop.id, 'PAYMENT', { method: 'CASH', verified_amount_cents: 29500 }, doneAt);
  await w3.tap(sawyer, hStop.id, 'COMPLETE', {}, doneAt);
  setClock(new Date(Date.parse(doneAt) + 10 * 60000).toISOString());
  const p10 = await routeProgress(w3.db, { date: D3, nowMs: Date.now() });
  ok('10 min after Hensley: not stalled yet', p10.stalled.length === 0, p10.stalled);
  setClock(new Date(Date.parse(doneAt) + (STALL_AFTER_MIN + 3) * 60000).toISOString());   // 9:45
  const p23 = await routeProgress(w3.db, { date: D3, nowMs: Date.now() });
  const sw = p23.stalled[0];
  ok('23 min after Hensley with no tap: STALLED, with a check-in text written', sw && sw.driver_id === sawyer && sw.minutes === 23 &&
    /Hal Hendersen/.test(sw.last_customer || '') && /^Hi ZZ, checking in\. You finished Hal’s at 9:22 AM\./.test(sw.check_in_text), sw);
  const today = await w3.call('/api/operator/today?date=' + D3);
  const stallCard = ((today.data && today.data.needs_you) || []).find((n) => n.type === 'DRIVER_STALLED');
  ok('  TODAY carries one DRIVER_STALLED card (shared Lyle + Bray) with the check-in', stallCard && stallCard.stalled && stallCard.stalled.check_in_text &&
    /has not moved on from Hal Hendersen/.test(stallCard.title), (today.data && today.data.needs_you || []).map((n) => n.type));
  /* Push the clock to where Ms. Stoddard's window is at risk: the delay carries to her stop. */
  setClock(new Date(Date.parse(doneAt) + 100 * 60000).toISOString());   // 11:02, still no tap
  const pLate = await routeProgress(w3.db, { date: D3, nowMs: Date.now() });
  const lateCs = await runningLateCustomers(w3.db, pLate, { date: D3, actor: 'OPERATOR' });
  const sl = lateCs.find((c) => c.order_id === stoddard);
  ok('Ms. Stoddard is past the window she was told: the heads-up is drafted (Ms. + last name, no "barn")', sl && sl.level === 'LATE' &&
    /Stockhouse/.test(sl.text || '') && !/\bbarn\b/i.test(sl.text || ''), { lateCs, delay: pLate.rows.map((r) => r.delay_min) });
  const today2 = await w3.call('/api/operator/today?date=' + D3);
  const risk = ((today2.data && today2.data.needs_you) || []).find((n) => n.type === 'PROMISE_AT_RISK' && n.order_id === stoddard);
  if (!(risk && risk.customer_update && risk.customer_update.text)) console.log('   (debug) ' + JSON.stringify(((today2.data && today2.data.needs_you) || []).filter((n) => n.type === 'PROMISE_AT_RISK')).slice(0, 1500));
  ok('  TODAY shows it as a PROMISE_AT_RISK card with the text to copy', risk && risk.customer_update && risk.customer_update.text, today2.data && (today2.data.needs_you || []).map((n) => n.type));
  await w3.tap(sawyer, sStop.id, 'STARTED_DRIVING');
  const pMoved = await routeProgress(w3.db, { date: D3, nowMs: Date.now() });
  ok('the moment his phone says anything, the stalled card goes', pMoved.stalled.length === 0, pMoved.stalled);

  console.log('\n==== 9. OFFICE HANDLES CUSTOMER CONTACT (Barrett stuck on "Call the customer") ====');
  const ocNoWhy = await w3.call('/api/operator/orders/' + stoddard + '/office-contact', { params: { orderId: stoddard }, body: { on: true, reason: 'OTHER' } });
  ok('"Something else" with no words is refused', ocNoWhy.status === 400, ocNoWhy.raw);
  const oc = await w3.call('/api/operator/orders/' + stoddard + '/office-contact', { params: { orderId: stoddard }, body: { on: true, reason: 'TEXTING_WITH_LYLE' } });
  ok('the Operator marks it: saved, audited', oc.status === 200 && w3.raw.prepare(`SELECT office_contact_reason FROM orders WHERE id = ?`).get(stoddard).office_contact_reason === 'Texting with the office' &&
    w3.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'OFFICE_CONTACT' AND entity_id = ?`).get(stoddard).n === 1, oc.raw);
  const ph = await w3.call('/api/driver/route/current?date=' + D3, { token: w3.tokens.get(sawyer) });
  const phStop = ((ph.data && ph.data.stops) || []).find((x) => x.order_id === stoddard);
  ok('  his phone reads it live on the route already sent', phStop && phStop.office_contact === 'Texting with the office', phStop && Object.keys(phStop));
  const off = await w3.call('/api/operator/orders/' + stoddard + '/office-contact', { params: { orderId: stoddard }, body: { on: false } });
  ok('  and it can be turned off', off.status === 200 && !w3.raw.prepare(`SELECT office_contact_reason FROM orders WHERE id = ?`).get(stoddard).office_contact_reason, off.raw);
  const skipNote = await w3.tap(sawyer, sStop.id, 'NOTE', { kind: 'STEP_SKIPPED', step: 'navigate', reason_code: 'OFFICE', reason: 'The office is handling it' });
  const skipX = await w3.tap(sawyer, sStop.id, 'EXCEPTION', { severity: 'INFO', type: 'STEP_SKIPPED', message: 'Skipped the arrival text at Sara Stockhouse: The office is handling it.' });
  ok('a driver’s skip reaches HSF: the NOTE and an INFO problem the Operator sees', skipNote.data.results[0].ok && skipX.data.results[0].ok &&
    w3.raw.prepare(`SELECT COUNT(*) AS n FROM exceptions WHERE type = 'STEP_SKIPPED' AND route_stop_id = ?`).get(sStop.id).n === 1, [skipNote.raw, skipX.raw]);

  console.log('\n==== 9b. PAST A DRIVER’S STATED END: A REFUSAL (owner hard rule 10/30) ====');
  const endsoon = await w3.driver('ZZ Endsoon', 2.45, { requested_start: '06:00', estimated_end: '11:30', end_is_hard: 1, end_basis: 'STATED' });
  const lateAdd = w3.order('JUNIOR', { customer_name: 'Lee Lateadd' });
  const pe = await w3.call('/api/operator/live-add', { body: { date: D3, driver_id: endsoon, order_id: lateAdd } });
  ok('the preview says it is past his stated end, measured at his last delivery, in words', pe.status === 200 && pe.data.blocked &&
    pe.data.blocked.kind === 'PAST_DRIVER_END' && /^Past ZZ’s stated end 11:30 AM: his last delivery would be done about/.test(pe.data.blocked.what) &&
    /Ask Bray, or ask ZZ to extend\./.test(pe.data.blocked.what), pe.raw);
  const peSend = await w3.call('/api/operator/live-add', { body: { date: D3, driver_id: endsoon, order_id: lateAdd, send: true,
    route_version: pe.data.route_version, reason: 'He said it is fine, honestly' } });
  ok('  SEND is refused even with a typed reason (409 PAST_DRIVER_END), nothing written', peSend.status === 409 &&
    JSON.stringify(peSend.raw).includes('PAST_DRIVER_END') && !w3.raw.prepare(`SELECT 1 FROM route_stops WHERE order_id = ?`).get(lateAdd), peSend.raw);
  const ext = await w3.call('/api/operator/live-add', { body: { action: 'EXTEND_END', date: D3, driver_id: endsoon, new_end: '15:00' } });
  ok('one tap records the later end he agreed to (still a hard end, audited)', ext.status === 200 &&
    (() => { const a = w3.raw.prepare(`SELECT estimated_end, end_is_hard, response FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).get(endsoon, D3);
      return a.estimated_end === '15:00' && a.end_is_hard === 1 && a.response === 'YES'; })(), ext.raw);
  const pe2 = await w3.call('/api/operator/live-add', { body: { date: D3, driver_id: endsoon, order_id: lateAdd } });
  ok('  then the preview is no longer refused', pe2.status === 200 && !pe2.data.blocked, pe2.data && pe2.data.blocked);
  const peSend2 = await w3.call('/api/operator/live-add', { body: { date: D3, driver_id: endsoon, order_id: lateAdd, send: true,
    route_version: pe2.data.route_version, reason: pe2.data.needs_reason ? 'He agreed by phone to the later end' : undefined } });
  ok('  and it sends', peSend2.status === 200, peSend2.raw);
  const promiseWarn = await w3.call('/api/operator/live-add', { body: { date: D3, driver_id: sawyer, order_id: w3.order('JUNIOR', {
    customer_name: 'Pat Tightend', time_commitment: '11:00am-11:10am', time_window: '11:00am-11:10am' }) } });
  ok('a broken promise is still a WARNING with a reason (judged by the arrival), not a refusal', promiseWarn.status === 200 &&
    !promiseWarn.data.blocked && promiseWarn.data.needs_reason && promiseWarn.data.warnings.some((x) => x.kind === 'BREAKS_PROMISE'), promiseWarn.raw);

  console.log('\n==== 10. THE 11/7 PLANNER NUMBERS, BEHIND THE OWNER’S SWITCH ====');
  {
    const m = tunedMatrix(estimateMatrix(3), PLANNER_TUNING.driveTimeFactor, PLANNER_TUNING.legPadMinutes);
    ok('drive x1.2 + 5 min a leg (a 12-min leg plans as 19.4), a zero leg stays zero', m.minutes(1, 2, 480) === 19.4 && m.minutes(1, 1, 480) === 0, m.minutes(1, 2, 480));
    const std = { packages: { JUNIOR: { count: 210 }, SOPHOMORE: { count: 70 }, FRESHMAN: { count: 20 } } };
    const plain = serviceMinutesForItems([{ package: 'CUSTOM', quantity: 1, custom_pieces: 123 }], 'STACKED', defaultAssumptions(), std);
    const tuned = serviceMinutesForItems([{ package: 'CUSTOM', quantity: 1, custom_pieces: 123 }], 'STACKED', defaultAssumptions(PLANNER_TUNING), std);
    ok('custom fill 123 pieces: 19 + 45 x JE when on (Mr. Stanbury: planned 26, took 48)', tuned >= 44 && tuned <= 46 && plain < tuned, { plain, tuned });
  }
  setClock('2031-06-27T01:00:00.000Z');
  const D4 = '2031-06-28';
  const w4 = await world(D4);
  const rookie = await w4.driver('ZZ Rookiewell', 2.45, { requested_start: '09:00', estimated_end: '18:00' });
  w4.order('JUNIOR', { customer_name: 'Ann Firststop' });
  w4.order('JUNIOR', { customer_name: 'Ben Secondstop' });
  await w4.call('/api/operator/crew-intent', { body: { date: D4, mode: 'USE_ALL' } });
  const firstArrival = async () => {
    const p = await w4.call('/api/operator/plan?date=' + D4);
    const a = ((p.data && p.data.plan && p.data.plan.assignments) || []).find((x) => x.driver_id === rookie);
    if (!(a && a.stops.length)) return null;
    const first = Math.min(...a.stops.map((x) => Number(x.planned_arrival_min)));
    const m = /(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(String(a.starts_at_barn || ''));
    if (!m) return null;
    const barn = (Number(m[1]) % 12 + (m[3] && m[3].toUpperCase() === 'PM' ? 12 : (m[3] ? 0 : Math.floor(Number(m[1]) / 12) * 12))) * 60 + Number(m[2]);
    return first - (m[3] ? barn : Number(m[1]) * 60 + Number(m[2]));   /* barn to first customer, in minutes */
  };
  const tOff = await firstArrival();
  const setOn = await w4.call('/api/operator/settings', { body: { key: 'planner_tuning', value: { on: true } } });
  ok('the owner’s switch saves (planner_tuning.on)', setOn.status === 200 && setOn.data.settings.on === true, setOn.raw);
  const bad = await w4.call('/api/operator/settings', { body: { key: 'planner_tuning', value: { on: 'yes' } } });
  ok('  and refuses anything but true or false', bad.status === 400, bad.raw);
  const tOn = await firstArrival();
  ok('ON: a driver on his first routes gets 30+ more minutes from the barn to his first customer (+30 at the barn, slower legs)',
    tOff !== null && tOn !== null && tOn - tOff >= 30, { tOff, tOn });
  await w4.call('/api/operator/settings', { body: { key: 'planner_tuning', value: { on: false } } });
  const back = await firstArrival();
  ok('OFF again: exactly the plan it was', back === tOff, { tOff, back });

  console.log('\n==== 5. the migration and the export ====');
  const mig = readFileSync(join(ROOT, 'migrations/0121_live_dispatch.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('0121 is additive (ALTER ADD COLUMN and CREATE only)', !/\b(UPDATE|DROP|DELETE)\b/i.test(mig), null);
  const files = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  /* price-photo-1 adds 0125 after it (0122-0124 are wood-from-order-1's and day-recovery-1's). */
  ok('  and every migration after it is a later release (0122+)', files.includes('0121_live_dispatch.sql') &&
    files.filter((f) => f > '0121_live_dispatch.sql').every((f) => /^01(2[2-9]|[3-9]\d)_/.test(f)), files.slice(-3));
  ok('  live_adds is in the export', /live_adds: 'SELECT \* FROM live_adds/.test(readFileSync(join(ROOT, 'functions/api/operator/export.js'), 'utf8')), null);
}
