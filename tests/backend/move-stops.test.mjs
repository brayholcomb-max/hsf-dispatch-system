/* MOVE A STOP TO ANOTHER DRIVER mid-day (move-stop-1, migration 0129; owner Sunday 2026-11-22 5:10 PM).
 *
 * Production, Sunday 11/22: six stops were moved between drivers by TEXT (Bowditch, Cibelli, Venable, Hubbell, McArdle,
 * Bowen). The app could move all of a driver's stops (DRIVER IS OUT, which takes him out of the crew) or add an order that
 * was on no phone, but not ONE stop off a sent route onto another driver's phone. Drivers kept asking "will the app
 * change?", and Desmond could not tap FINISH DAY because the handed-off stops were still PENDING on his phone. Owner: "You
 * need to have better infrastructure so we can next time get the order to Mose. This is ridiculous."
 *
 * This replays that afternoon on the real schema, planner and endpoints in-process (no dev server, no network):
 *   Desmond on a sent route with 5 stops (Renfrow parked on, Ashby he texted his ETA for, Vantrease, Hollins, Mabry);
 *   Milo, Tobin and Lowell on sent routes; Mose said YES and has no route.
 *   1. LIST: his stops, the parked one refused by name; 2. PREVIEW a subset (Mose with a barn trip, ranked; nothing
 *   written); 3. the refusals (worked stop, not his stop, past a stated end, a reason for a broken promise, a route that
 *   changed, a stop with no choice); 4. SEND: Vantrease to Mose, Ashby to Tobin, Mabry held; Desmond stays in the crew,
 *   his other stops exactly as sent, his phone drops the stop; nobody else's route moves; the receiving phones say
 *   "added by the office"; 5. FINISH DAY with stops still open: "The office moved these" closes his day, the stops stay
 *   owed, the office is told; a delivered stop cannot be left that way; the office then moves the stop he left;
 *   6. the release (0129 additive).
 *
 *   node tests/backend/move-stops.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { routePayReadiness } from '../../functions/_lib/back-office.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { buildCommit, eligibleOrderIds, computeInputHash } from '../../functions/_lib/day-commit.mjs';
import { recoveryText, yourPackage, keepsTold } from '../../functions/_lib/recovery-texts.mjs';
import { effectiveWindow, endMeasureOf } from '../../functions/_lib/effective-window.mjs';
import { activeHolds } from '../../functions/_lib/held-stops.mjs';
import { dayCloseout } from '../../functions/_lib/day-closeout.mjs';
import { readCrewIntent } from '../../functions/_lib/crew-intent.mjs';
import { capacityOf, trucksByDriver } from '../../functions/_lib/trucks.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 1800)); }
};

const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };
globalThis.Date = FakeDate;

const MODS = {
  '/api/operator/plan': '../../functions/api/operator/plan.js',
  '/api/operator/live-add': '../../functions/api/operator/live-add.js',
  '/api/operator/day-recovery': '../../functions/api/operator/day-recovery.js',
  '/api/operator/route-insert': '../../functions/api/operator/route-insert.js',
  '/api/operator/crew-intent': '../../functions/api/operator/crew-intent.js',
  '/api/operator/availability': '../../functions/api/operator/availability.js',
  '/api/driver/events': '../../functions/api/driver/events.js',
  '/api/driver/route/current': '../../functions/api/driver/route/current.js',
  '/api/driver/day-close': '../../functions/api/driver/day-close.js'
};
const H = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
let seq = 0;

async function world(date) {
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();
  ins(raw, 'standards_revisions', { id: 'std_dr', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  /* The barn and every customer on the map, so a drive back to the barn is a real number of minutes. */
  if (raw.prepare(`SELECT COUNT(*) AS n FROM load_points WHERE is_home_base = 1`).get().n) {
    raw.prepare(`UPDATE load_points SET latitude = 34.3387, longitude = -84.3780 WHERE is_home_base = 1`).run();
  } else {
    ins(raw, 'load_points', { id: 'lp_barn', label: 'The barn', street: '1 Invented Barn Rd', city: 'Ball Ground', state: 'GA',
      zip: '30107', latitude: 34.3387, longitude: -84.3780, is_home_base: 1, active: 1, created_at: TS, updated_at: TS });
  }
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-dr-admin-' + Math.random().toString(36).slice(2) };
  const tokens = new Map();
  const call = async (path, { body = null, method = null, token = null, params = {} } = {}) => {
    const key = path.split('?')[0];
    const mod = await import(MODS[key] || ('../../functions' + key + '.js'));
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
  const driver = async (name, truck, av = {}) => {
    const id = 'drv_dr' + (++seq);
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
      role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 'trk_dr' + seq, driver_id: id, name: name + ' truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
      capacity_juniors: 0, model_planning_je: truck.je, year: truck.year || '2015', make: truck.make || 'Ford', model: truck.model || 'F-150',
      vin: truck.vin || null, created_at: TS, updated_at: TS });
    if (av !== null) {
      ins(raw, 'driver_availability', { id: 'av_dr' + (++seq), driver_id: id, delivery_date: date, response: 'YES',
        requested_start: '07:30', estimated_end: '18:00', end_is_hard: 0, created_at: TS, updated_at: TS, ...av });
    }
    const tok = 'zz-dr-phone-' + id + '-' + Math.random().toString(36).slice(2);
    ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: id, device_token_hash: await sha256Hex(tok), active: 1, created_at: TS });
    tokens.set(id, tok);
    return id;
  };
  const order = (name, pkg = 'JUNIOR', extra = {}) => {
    const id = 'ord_dr' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'kdr' + seq, customer_name: name,
      phone: '(555) 010-01' + String(10 + (seq % 80)), address: (300 + seq * 7) + ' Invented Fixture Rd, Ball Ground, GA',
      package: pkg, service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: date, time_window: '8:00am-6:00pm',
      geocode_lat: 34.3387 + 0.12 * Math.cos(seq * 1.7) + 0.04 * ((seq % 5) - 2),
      geocode_lng: -84.3780 + 0.14 * Math.sin(seq * 1.3) + 0.05 * ((seq % 3) - 1),
      amount_due_cents: pkg === 'JUNIOR' ? 29500 : 10900, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', ...extra });
    ins(raw, 'order_items', { id: 'oi_dr' + seq, order_id: id, seq: 1, package: pkg, quantity: 1, created_at: TS, updated_at: TS });
    return id;
  };
  let evn = 0;
  const tap = (driverId, stopId, type, payload = {}, at = null) => call('/api/driver/events', { token: tokens.get(driverId),
    body: { events: [{ event_id: 'ev_dr_' + (++evn) + '_' + type, route_stop_id: stopId, event_type: type,
      client_created_at: at || new Date().toISOString(), payload }] } });
  const routes = () => raw.prepare(`SELECT id, driver_id, status, version, planned_schedule_json FROM routes WHERE route_date = ? ORDER BY driver_id`).all(date);
  const stops = () => raw.prepare(
    `SELECT r.driver_id, r.id AS route_id, r.status AS route_status, r.version AS route_version, s.id, s.order_id, s.status,
            s.stop_sequence, s.version, s.load_index, s.planned_arrival_min, s.door_outcome, s.operational_snapshot_json AS snap
       FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ?
      ORDER BY r.driver_id, s.stop_sequence`).all(date);
  /* Send a day exactly as arranged (the evening before), through the same commit an approval uses. */
  const sendDay = async (assignments) => {
    const { statements, committedState } = await buildCommit(db, { date, assignments, actorId: 'test' });
    statements.push(db.prepare(`INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key, status,
        committed_state_json, result_json, statement_count, created_at, created_by) VALUES (?, ?, ?, ?, ?, 'COMMITTED', ?, '{}', 1, ?, 'test')`)
      .bind('pcm_seed_' + date, date, 'seed_' + date, await computeInputHash(db, date), 'seed:' + date, JSON.stringify(committedState), new Date().toISOString()));
    await db.batch(statements);
    return committedState;
  };
  return { raw, db, ENV, call, driver, order, tap, routes, stops, sendDay, tokens };
}

/* Approving a SENT day again, the way the Operator does mid-day: REVIEW REPAIR, then APPROVE_ALL. */
async function approveSentDay(call, date, key) {
  const rep = await call('/api/operator/plan?date=' + date + '&replan=1');
  const d = rep.data || {};
  if (!d.plan || !d.plan_id) return { ok: false, why: 'no repair plan', rep: rep.raw };
  const res = await call('/api/operator/plan', { body: { date, action: 'APPROVE_ALL',
    source: String(d.plan_id).indexOf('repair_') === 0 ? 'REPAIR' : undefined,
    plan_id: d.plan_id, server_plan_token: d.server_plan_token, input_hash: d.input_hash, plan_fingerprint: d.plan_fingerprint,
    idempotency_key: key, assignments: d.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id, ...(s.visit ? { visit: s.visit } : {}) })) })) } });
  return { ok: res.status === 200, status: res.status, data: res.raw, plan_id: d.plan_id, plan: d.plan };
}


try { await main(); }
catch (e) { failures += 1; console.log('FAIL the suite threw: ' + ((e && e.stack) || e)); }
finally { globalThis.Date = RealDate; }
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);

async function main() {
  setClock('2031-06-15T01:00:00.000Z');                     // Saturday 9 PM in Georgia, the evening before
  const D = '2031-06-15';                                    // a Sunday
  const w = await world(D);
  const desmond = await w.driver('Desmond Reeves', { je: 2.45 });
  const milo = await w.driver('Milo Branwell', { je: 2.45 });
  const tobin = await w.driver('Tobin Mercer', { je: 3.5, make: 'Ford', model: 'F-250' }, { requested_start: '07:30', estimated_end: '19:00', end_is_hard: 0 });
  const lowell = await w.driver('Lowell Pruitt', { je: 2.45 });
  const max = await w.driver('Mose Oakley', { je: 2.45 }, { requested_start: '12:00', estimated_end: '19:30', end_is_hard: 0 });
  const names = ['Carla Renfrow', 'Henry Ashby', 'Paul Vantrease', 'Grace Hollins', 'Owen Mabry',
    'James Carter', 'William Brooks', 'David Lane', 'Thomas Reed', 'Steven Price', 'Mark Ellis', 'Paul Turner'];
  const ord = names.map((n) => w.order(n, 'JUNIOR'));
  const [renfrow, ashby, vantrease, hollins, mabry] = ord;
  const plan = [[desmond, [0, 1, 2, 3, 4]], [milo, [5, 6, 7]], [tobin, [8, 9]], [lowell, [10, 11]]];
  const T0 = H('09:00');
  await w.sendDay(plan.map(([d, idx]) => ({ driver_id: d, starts_at_barn: '08:00', stops: idx.map((i, k) => ({ order_id: ord[i],
    load_index: k < 2 ? 1 : 2, planned_arrival_min: T0 + k * 80, planned_departure_min: T0 + k * 80 + 50 })) })));
  /* What each customer was TOLD the evening before: the day-before window around the planned arrival. Hollins was told
     9:00 to 11:00 (already over by 1 PM: any driver is late for it now). */
  for (const s of w.stops()) {
    const early = s.order_id === hollins;
    ins(w.raw, 'customer_message_snapshots', { communication_id: 'cm_' + s.id, order_id: s.order_id, route_stop_id: s.id, route_id: s.route_id,
      route_version: s.route_version, driver_id: s.driver_id, delivery_date: D,
      range_start_min: early ? H('09:00') : s.planned_arrival_min - 30, range_end_min: early ? H('11:00') : s.planned_arrival_min + 240,
      planned_arrival_min: s.planned_arrival_min, sent_at: new Date().toISOString(), created_at: new Date().toISOString() });
  }
  /* A stop sent with no planned time (it happens to a route planned from now): never shown as "12:00 AM". */
  w.raw.prepare(`UPDATE route_stops SET planned_arrival_min = NULL WHERE order_id = ?`).run(mabry);
  const sent = w.stops();
  ok('Sunday is sent: 4 routes, 12 stops; Mose said yes and has no route', w.routes().filter((r) => r.status === 'APPROVED').length === 4 &&
    sent.length === 12 && !sent.some((s) => s.driver_id === max), sent.length);
  const dStops = sent.filter((s) => s.driver_id === desmond);
  const stopOf = (oid) => dStops.find((s) => s.order_id === oid);

  console.log('\n==== 1. 1:00 PM: Desmond is parked at Renfrow and has texted Ashby his ETA; the office opens MOVE A STOP ====');
  setClock('2031-06-15T16:40:00.000Z');                     // 12:40 PM
  await w.tap(desmond, stopOf(renfrow).id, 'ARRIVED');
  await w.tap(desmond, stopOf(renfrow).id, 'PARKED');
  await w.tap(desmond, stopOf(ashby).id, 'ETA_SENT');
  setClock('2031-06-15T17:00:00.000Z');                     // 1:00 PM
  const before = { routes: w.routes(), stops: w.stops() };
  const list = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond } });
  const L = list.data || {};
  const row = (oid) => (L.stops_to_do || []).find((x) => x.order_id === oid) || {};
  ok('LIST: his 5 stops still to do, in his order', list.status === 200 && L.mode === 'LIST' && (L.stops_to_do || []).length === 5 &&
    L.stops_to_do.map((x) => x.order_id).join() === [renfrow, ashby, vantrease, hollins, mabry].join(), list.raw);
  ok('  Renfrow (he parked there) is NOT movable, and says why in words', row(renfrow).movable === false &&
    /Desmond already parked at 12:40 PM at Carla Renfrow, so it stays with him/.test(row(renfrow).why_not || ''), row(renfrow));
  ok('  Ashby is movable and says he had set off for it (ETA text)', row(ashby).movable === true && row(ashby).set_off === true && /set off/.test(row(ashby).says || ''), row(ashby));
  ok('  a stop with no planned time says none (never "was about 12:00 AM")', row(mabry).was_arrive === null, row(mabry));
  ok('  Vantrease, Hollins, Mabry are movable', [vantrease, hollins, mabry].every((o) => row(o).movable === true), L.stops_to_do);
  ok('  a LIST writes nothing', JSON.stringify(w.stops()) === JSON.stringify(before.stops), null);

  console.log('\n==== 2. PREVIEW one stop: Vantrease ====');
  const pv = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices: { [vantrease]: null } } });
  const P = pv.data || {};
  const sv = (P.stops || [])[0] || {};
  ok('the preview is for Vantrease alone, with ranked drivers', pv.status === 200 && P.mode === 'PREVIEW' && (P.stops || []).length === 1 &&
    sv.order_id === vantrease && sv.candidates.length >= 3 && sv.candidates.every((c) => c.says && c.arrive), pv.raw);
  const maxC = (sv.candidates || []).find((c) => c.driver_id === max);
  ok('  Mose (YES, no route) is a choice: a barn trip first, "starts Mose\'s day"', maxC && maxC.spare && maxC.barn_trip && /barn trip, then there about/.test(maxC.says) &&
    /starts Mose’s day/.test(maxC.says), maxC);
  ok('  each choice says the moved customer\'s told window (inside or later)', sv.candidates.every((c) => /what they were told|they were told/.test(c.says)), sv.candidates.map((c) => c.says));
  ok('  ranked: inside a stated end first, then nothing broken, then the told window kept, then the earliest arrival',
    sv.candidates.every((c, i, a) => i === 0 || (a[i - 1].past_end <= c.past_end)), sv.candidates);
  ok('  Desmond is never a choice for his own stop', !sv.all_candidate_ids.includes(desmond), sv.all_candidate_ids);
  ok('  a suggestion, its effect on the receiving day, and what Desmond keeps (4 stops, as sent; he stays on the crew)',
    !!sv.choice && (P.effects || []).length === 1 && P.keeps.count === 4 && /keeps 4 stops, as sent\. He stays on the crew/.test(P.keeps.says), P.keeps);
  ok('  nothing written by a preview', JSON.stringify(w.stops()) === JSON.stringify(before.stops) &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM stop_moves`).get().n === 0, null);

  /* OWNER 11/22: an ETA-texted stop moves with NO typed reason, and a clear line says the new text replaces his. */
  const pvA = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices: { [ashby]: max } } });
  const nA = (pvA.data && pvA.data.notices) || [];
  ok('Ashby (he texted his ETA): "Desmond already texted Henry Ashby an arrival time; the customer text below replaces it."',
    pvA.status === 200 && nA.length === 1 && nA[0].kind === 'ETA_ALREADY_TEXTED' &&
    nA[0].what === 'Desmond already texted Henry Ashby an arrival time; the customer text below replaces it.', pvA.data && pvA.data.notices);
  ok('  it is a notice, never a warning: no typed reason for it, and the drafted text is there',
    !(pvA.data.warnings || []).some((x) => x.kind === 'ETA_ALREADY_TEXTED') && (pvA.data.texts || []).some((t) => t.order_id === ashby && /Mose will be bringing/.test(t.body || '')),
    pvA.data && [pvA.data.warnings, pvA.data.texts]);
  ok('  and a stop he never texted has no such line', ((P.notices) || []).length === 0, P.notices);

  console.log('\n==== 3. the refusals ====');
  const worked = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices: { [renfrow]: max } } });
  ok('a stop he parked at is refused by name (STOP_WORKED), even in a preview', worked.status === 409 && worked.error.code === 'STOP_WORKED' &&
    /parked/.test(worked.error.message || ''), worked.raw);
  const wsend = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, send: true, choices: { [renfrow]: max } } });
  ok('  and at SEND', wsend.status === 409 && wsend.error.code === 'STOP_WORKED', wsend.raw);
  const notHis = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices: { [ord[5]]: max } } });
  ok('  another driver\'s stop is not his to move (NOT_HIS_STOP)', notHis.status === 409 && notHis.error.code === 'NOT_HIS_STOP', notHis.raw);
  const noPick = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, send: true, choices: { [vantrease]: null } } });
  ok('  SEND needs a driver (or Hold) for every stop being moved (CHOOSE_EVERY_STOP)', noPick.status === 400 && noPick.error.code === 'CHOOSE_EVERY_STOP', noPick.raw);
  const noStop = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, send: true } });
  ok('  SEND with no stop at all is refused (CHOOSE_A_STOP)', noStop.status === 400 && noStop.error.code === 'CHOOSE_A_STOP', noStop.raw);
  /* PAST A STATED END: Tobin says "till 1:30, hard" (his last delivery done by then); with Vantrease he cannot make it. */
  const lastMin = H('13:40');
  const endHH = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  w.raw.prepare(`UPDATE driver_availability SET estimated_end = ?, end_is_hard = 1, end_basis = 'STATED' WHERE driver_id = ? AND delivery_date = ?`)
    .run(endHH(lastMin - 10), tobin, D);
  const pvT2 = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices: { [vantrease]: tobin } } });
  ok('Tobin "till ' + endHH(lastMin - 10) + '" (hard): Vantrease on Tobin is PAST HIS STATED END, in words', pvT2.status === 200 && pvT2.data.blocked &&
    pvT2.data.blocked.kind === 'PAST_DRIVER_END' && /Past Tobin’s stated end/.test(pvT2.data.blocked.what) &&
    (pvT2.data.stops[0].candidates.find((c) => c.driver_id === tobin) || {}).past_end === true, pvT2.data && pvT2.data.blocked);
  const pastSend = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, send: true,
    choices: { [vantrease]: tobin }, versions: pvT2.data.versions, override_reason: 'Tobin said it is fine' } });
  ok('  SEND is REFUSED whatever the reason (PAST_DRIVER_END, the EXTEND_END path), and nothing changed', pastSend.status === 409 &&
    pastSend.error.code === 'PAST_DRIVER_END' && JSON.stringify(w.stops()) === JSON.stringify(before.stops), pastSend.raw);
  const ext = await w.call('/api/operator/live-add', { body: { action: 'EXTEND_END', date: D, driver_id: tobin, new_end: '21:00' } });
  const pvT3 = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices: { [vantrease]: tobin } } });
  ok('  "He agreed": EXTEND_END saves his later end, and the same move is no longer blocked', ext.status === 200 && pvT3.status === 200 && !pvT3.data.blocked, [ext.raw, pvT3.data && pvT3.data.blocked]);
  w.raw.prepare(`UPDATE driver_availability SET estimated_end = '19:00', end_is_hard = 0 WHERE driver_id = ? AND delivery_date = ?`).run(tobin, D);
  /* A BROKEN PROMISE: Hollins was told 9:00 to 11:00 (over); whoever brings her now is later than that. */
  const pvH = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices: { [hollins]: max } } });
  ok('Hollins on Mose breaks what she was told: a warning in words, a reason needed', pvH.status === 200 && pvH.data.needs_reason === true &&
    pvH.data.warnings.some((x) => x.kind === 'BREAKS_PROMISE' && /Grace Hollins/.test(x.what)), pvH.data && pvH.data.warnings);
  const noWhy = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, send: true,
    choices: { [hollins]: max }, versions: pvH.data.versions } });
  ok('  SEND without a typed reason is refused (NEEDS_REASON), with the picture', noWhy.status === 409 && noWhy.error.code === 'NEEDS_REASON' &&
    noWhy.error.preview && noWhy.error.preview.stops, noWhy.raw);
  const choices = { [vantrease]: max, [ashby]: tobin, [mabry]: 'HOLD' };
  const pv4 = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices } });
  const p4 = pv4.data;
  const stale = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, send: true, choices,
    versions: { ...p4.versions, [desmond]: 99 }, override_reason: 'Mose said yes by phone' } });
  ok('a route that changed since the owner looked is refused (ROUTE_CHANGED) with the new picture, and nothing changed',
    stale.status === 409 && stale.error.code === 'ROUTE_CHANGED' && stale.error.preview && stale.error.preview.stops &&
    JSON.stringify(w.stops()) === JSON.stringify(before.stops), stale.raw);
  /* The race itself: Milo's route is changed by somebody else after the owner looked, and Milo is a receiver. */
  const raceChoices = { [vantrease]: milo };
  const pvR = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices: raceChoices } });
  w.raw.prepare(`UPDATE routes SET version = version + 1 WHERE driver_id = ? AND route_date = ?`).run(milo, D);
  const race = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, send: true,
    choices: raceChoices, versions: pvR.data.versions, override_reason: 'Milo said yes by phone' } });
  ok('  and a receiving driver\'s route that moved on in the meantime is refused the same way', pvR.status === 200 && race.status === 409 &&
    race.error.code === 'ROUTE_CHANGED', race.raw);
  w.raw.prepare(`UPDATE routes SET version = version - 1 WHERE driver_id = ? AND route_date = ?`).run(milo, D);

  console.log('\n==== 4. SEND: Vantrease to Mose, Ashby to Tobin, Mabry held ====');
  ok('the owner\'s choice previews: Mose starts his day with Vantrease (barn trip), Tobin gets Ashby, Mabry held', pv4.status === 200 &&
    p4.effects.some((e) => e.driver_id === max && e.joins_crew && e.stops.some((r) => r.order_id === vantrease && r.is_new && r.barn_before)) &&
    p4.effects.some((e) => e.driver_id === tobin && e.gets.includes(ashby)) && p4.held.length === 1 && p4.held[0] === mabry, p4);
  const send = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, send: true, choices,
    versions: p4.versions, override_reason: p4.needs_reason ? 'Mose said yes by phone' : undefined } });
  ok('SEND lands in one batch and says what happened', send.status === 200 && send.data.sent === true && /Nobody else moved/.test(send.data.says) &&
    /Paul Vantrease is on Mose’s phone/.test(send.data.says) && /Desmond’s phone drops them; his other stops stay as sent/.test(send.data.says), send.raw);
  const after = w.stops();
  const dAfter = after.filter((s) => s.driver_id === desmond);
  ok('  Vantrease and Mabry are OFF Desmond\'s route, remembered for his phone (tombstones)',
    !dAfter.some((s) => s.order_id === vantrease || s.order_id === mabry) &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM route_stop_tombstones WHERE order_id IN (?, ?) AND driver_id = ?`).get(vantrease, mabry, desmond).n === 2, dAfter);
  const bStop = dAfter.find((s) => s.order_id === ashby);
  ok('  Ashby (he had texted his ETA) stays on his route CLOSED: CANCELED, door_outcome DRIVER_OUT, $0, "Moved to Tobin by the office"',
    bStop && bStop.status === 'CANCELED' && bStop.door_outcome === 'DRIVER_OUT' &&
    /Moved to Tobin by the office/.test(w.raw.prepare(`SELECT canceled_reason FROM route_stops WHERE id = ?`).get(bStop.id).canceled_reason) &&
    w.raw.prepare(`SELECT finalized_amount_cents AS c FROM route_stops WHERE id = ?`).get(bStop.id).c === 0, bStop);
  const keep = (rows) => rows.filter((s) => s.order_id === renfrow || s.order_id === hollins)
    .map((s) => [s.id, s.order_id, s.status, s.stop_sequence, s.version, s.load_index, s.planned_arrival_min, s.snap].join('|')).join('\n');
  ok('  HIS OTHER STOPS ARE EXACTLY AS SENT: Renfrow and Hollins, same status, order, version, load, time and snapshot',
    keep(dAfter) === keep(before.stops.filter((s) => s.driver_id === desmond)), dAfter);
  const dRoute = w.routes().find((r) => r.driver_id === desmond);
  ok('  Desmond\'s route moved on a version (his phone fetches it again) and is still his sent route',
    dRoute.version === before.routes.find((r) => r.driver_id === desmond).version + 1 && dRoute.status === 'APPROVED', dRoute);
  const crew = await readCrewIntent(w.db, D);
  ok('  DESMOND STAYS IN THE CREW (no driver_outs row); Mose is put in', !crew.exclude.includes(desmond) && crew.include.includes(max) &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM driver_outs`).get().n === 0, crew);
  const maxRoute = w.routes().find((r) => r.driver_id === max);
  const mStops = after.filter((s) => s.driver_id === max);
  ok('  Mose has a SENT route with Vantrease on it (snapshot, time, load)', maxRoute && maxRoute.status === 'APPROVED' && mStops.length === 1 &&
    mStops[0].order_id === vantrease && mStops[0].snap && Number.isFinite(mStops[0].planned_arrival_min) && mStops[0].load_index >= 1, mStops);
  const tStops = after.filter((s) => s.driver_id === tobin);
  ok('  Tobin has Ashby, on a new route version, with his own stops kept in his order', tStops.some((s) => s.order_id === ashby && s.status === 'PENDING') &&
    w.routes().find((r) => r.driver_id === tobin).version === before.routes.find((r) => r.driver_id === tobin).version + 1 &&
    tStops.filter((s) => s.order_id !== ashby).map((s) => s.order_id).join() === before.stops.filter((s) => s.driver_id === tobin).map((s) => s.order_id).join(), tStops);
  const untouched = [milo, lowell].every((d) => {
    const r0 = before.routes.find((r) => r.driver_id === d), r1 = w.routes().find((r) => r.driver_id === d);
    return r0.version === r1.version && JSON.stringify(before.stops.filter((s) => s.driver_id === d)) === JSON.stringify(after.filter((s) => s.driver_id === d));
  });
  ok('  NOBODY ELSE MOVED: Milo and Lowell, same route version, same stops, same snapshots', untouched, null);
  const live = after.filter((s) => s.status === 'PENDING');
  ok('  every customer on at most one live stop; 12 - Ashby closed - Mabry held = 11 live... Renfrow included (10 + Ashby on Tobin)',
    live.length === 11 && new Set(live.map((s) => s.order_id)).size === 11 && !live.some((s) => s.order_id === mabry), live.length);
  ok('  Mabry waits at the top of TODAY ("Needs a driver")', (await activeHolds(w.db, D)).some((h) => h.order_id === mabry), null);
  const moves = w.raw.prepare(`SELECT order_id, to_driver_id, outcome, left_as, from_driver_id FROM stop_moves ORDER BY order_id`).all();
  const mv = (o) => moves.find((m) => m.order_id === o) || {};
  ok('  stop_moves: Vantrease MOVED to Mose (REMOVED), Ashby MOVED to Tobin (CLOSED), Mabry HELD (REMOVED)', moves.length === 3 &&
    mv(vantrease).to_driver_id === max && mv(vantrease).left_as === 'REMOVED' && mv(ashby).to_driver_id === tobin && mv(ashby).left_as === 'CLOSED' &&
    mv(mabry).outcome === 'HELD' && mv(mabry).to_driver_id === null && moves.every((m) => m.from_driver_id === desmond), moves);
  ok('  a plan_commits row (the day re-approved) and an audit row; no DRIVER_OUT', w.raw.prepare(`SELECT COUNT(*) AS n FROM plan_commits WHERE plan_id LIKE 'stop_move_%' AND status = 'COMMITTED'`).get().n === 1 &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'MOVE_STOPS'`).get().n === 1 &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'DRIVER_OUT'`).get().n === 0, null);
  const cs = JSON.parse(w.raw.prepare(`SELECT committed_state_json AS j FROM plan_commits WHERE plan_id LIKE 'stop_move_%'`).get().j);
  const csD = (cs.routes || []).find((r) => r.driver_id === desmond);
  ok('  the day\'s commitment keeps Desmond\'s route without the moved stops, and has Mose\'s', csD && !csD.stops.some((x) => [vantrease, mabry, ashby].includes(x.order_id)) &&
    (cs.routes || []).some((r) => r.driver_id === max), cs.routes && cs.routes.map((r) => r.driver_id + ':' + (r.stops || []).length));
  const texts = w.raw.prepare(`SELECT order_id, kind, body, status FROM recovery_texts ORDER BY order_id`).all();
  const tx = (oid) => texts.find((t) => t.order_id === oid) || {};
  ok('THE TEXTS: drafts for Vantrease (Mose), Ashby (Tobin) and Mabry (held), none sent', /^Hi Mr\. Vantrease, quick update: Mose will be bringing your Junior today/.test(tx(vantrease).body || '') &&
    /Tobin will be bringing your Junior today/.test(tx(ashby).body || '') && tx(mabry).kind === 'HELD' && texts.every((t) => t.status === 'DRAFT'), texts);

  console.log('\n==== the phones ====');
  const dPhone = await w.call('/api/driver/route/current?date=' + D, { token: w.tokens.get(desmond) });
  const dps = (dPhone.data && dPhone.data.stops) || [];
  ok('Desmond\'s phone: Vantrease, Mabry and Ashby (closed) are gone from his list; Renfrow and Hollins are there', dPhone.status === 200 &&
    !dps.some((s) => s.order_id === vantrease || s.order_id === mabry || s.order_id === ashby) &&
    dps.some((s) => s.order_id === renfrow && s.status === 'PENDING') && dps.some((s) => s.order_id === hollins && s.status === 'PENDING'), dps.map((s) => s.order_id + ':' + s.status));
  ok('  nothing on his own route is marked "added by the office"', dps.every((s) => !s.office_added), null);
  const lateTap = await w.tap(desmond, stopOf(vantrease).id, 'ARRIVED');
  const lr = lateTap.raw && (lateTap.raw.results || (lateTap.raw.data && lateTap.raw.data.results) || [])[0];
  ok('  a late tap from his phone on Vantrease is told it is going to another driver', lr && lr.ok === false && lr.retry === false &&
    /Paul Vantrease is going to another driver/.test(lr.message || ''), lateTap.raw);
  const lateB = await w.tap(desmond, bStop.id, 'PARKED');
  const lrB = lateB.raw && (lateB.raw.results || (lateB.raw.data && lateB.raw.data.results) || [])[0];
  ok('  and on Ashby (closed): going to another driver, never "cancelled, do not deliver"', lrB && lrB.code === 'STOP_CANCELED' && /going to another driver/.test(lrB.message || ''), lateB.raw);
  const mPhone = await w.call('/api/driver/route/current?date=' + D, { token: w.tokens.get(max) });
  const mv0 = ((mPhone.data && mPhone.data.stops) || []).find((s) => s.order_id === vantrease) || {};
  ok('Mose\'s phone gets Vantrease, marked "added by the office", moved from Desmond', mPhone.status === 200 && mv0.office_added &&
    mv0.office_added.how === 'MOVED' && mv0.office_added.from === 'Desmond', mv0.office_added);
  const tPhone = await w.call('/api/driver/route/current?date=' + D, { token: w.tokens.get(tobin) });
  const tps = (tPhone.data && tPhone.data.stops) || [];
  ok('  Tobin\'s phone: Ashby is marked added by the office; his own stops are not', (tps.find((s) => s.order_id === ashby) || {}).office_added &&
    tps.filter((s) => s.order_id !== ashby).every((s) => !s.office_added), tps.map((s) => s.order_id + ':' + !!s.office_added));
  const kPhone = await w.call('/api/driver/route/current?date=' + D, { token: w.tokens.get(milo) });
  ok('  Milo\'s phone: nothing added', ((kPhone.data && kPhone.data.stops) || []).every((s) => !s.office_added), null);
  const list2 = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond } });
  ok('MOVE A STOP for Desmond again: Renfrow (parked) and Hollins left', list2.status === 200 && list2.data.stops_to_do.map((x) => x.order_id).join() === [renfrow, hollins].join(), list2.raw);

  console.log('\n==== 5. FINISH DAY with stops still open ("The office moved these / I\'m not doing them") ====');
  setClock('2031-06-15T21:00:00.000Z');                     // 5:00 PM
  const dRouteId = dRoute.id;
  const closeBody = (extra = {}) => ({ route_id: dRouteId, closed_at: new Date().toISOString(), return_kind: 'BARN',
    return_at: new Date().toISOString(), money_handoff: 'DONE', property_handoff: 'DONE', write_key: 'dayclose:' + dRouteId + ':t', ...extra });
  const refusedClose = await w.call('/api/driver/day-close', { token: w.tokens.get(desmond), body: closeBody() });
  const os = (refusedClose.error && refusedClose.error.details && refusedClose.error.details.open_stops) ||
    (refusedClose.raw && refusedClose.raw.error && refusedClose.raw.error.open_stops) || [];
  ok('FINISH DAY over 2 open stops is refused, naming them, each one he may leave open (nothing delivered there)',
    refusedClose.status === 400 && /STOPS_UNRESOLVED/.test(JSON.stringify(refusedClose.raw)) && os.length === 2 && os.every((o) => o.can_leave === true), refusedClose.raw);
  const cic = stopOf(renfrow).id, hug = stopOf(hollins).id;
  const partial = await w.call('/api/driver/day-close', { token: w.tokens.get(desmond), body: closeBody({ leave_open: { stop_ids: [cic], why: 'OFFICE_MOVED' } }) });
  ok('  leaving only ONE of the two open is still refused (every customer is answered for)', partial.status === 400 &&
    /STOPS_UNRESOLVED/.test(JSON.stringify(partial.raw)), partial.raw);
  const leave = await w.call('/api/driver/day-close', { token: w.tokens.get(desmond), body: closeBody({ leave_open: { stop_ids: [cic, hug], why: 'OFFICE_MOVED' } }) });
  ok('  "The office moved these": his day CLOSES', leave.status === 200 && leave.data.recorded === true && (leave.data.left_open || []).length === 2 &&
    !!w.raw.prepare(`SELECT route_id FROM route_day_close WHERE route_id = ?`).get(dRouteId), leave.raw);
  ok('  the stops stay OWED: still PENDING, nothing recorded on them, no money', w.raw.prepare(`SELECT COUNT(*) AS n FROM route_stops WHERE id IN (?, ?) AND status = 'PENDING'`).get(cic, hug).n === 2 &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM completion_events WHERE route_stop_id IN (?, ?) AND event_type IN ('DELIVERED', 'PAYMENT', 'COMPLETE')`).get(cic, hug).n === 0 &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM payment_status WHERE route_stop_id IN (?, ?)`).get(cic, hug).n === 0, null);
  const exc = w.raw.prepare(`SELECT route_stop_id, type, severity, message, resolved FROM exceptions WHERE type = 'DRIVER_LEFT_STOP' ORDER BY route_stop_id`).all();
  ok('  the office is told by name: one open problem per stop ("Desmond finished his day without Grace Hollins (he says the office moved it ...")',
    exc.length === 2 && exc.every((e) => e.resolved === 0 && e.severity === 'WARN') &&
    exc.some((e) => e.route_stop_id === hug && /^Desmond finished his day without Grace Hollins \(he says the office moved it to another driver\)\. Nothing was delivered or paid there, so it is still owed\./.test(e.message)), exc);
  /* OWNER 11/22: pay for his delivered work goes through now; only the stops he left wait for the office. */
  const ready = await routePayReadiness(w.db, dRouteId);
  ok('  HIS PAY IS NOT HELD by the stops he left: nothing unfinished, both "left for the office", pay past WORK_IN_PROGRESS',
    ready.unfinished.length === 0 && ready.left_for_office.length === 2 && ready.state !== 'WORK_IN_PROGRESS' &&
    (leave.data.pay || {}).state !== 'WORK_IN_PROGRESS', { ready, pay: leave.data.pay });
  ok('  and an audit row with what he said', w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'DAY_CLOSED_WITH_OPEN_STOPS' AND entity_id = ?`).get(dRouteId).n === 1, null);
  const again = await w.call('/api/driver/day-close', { token: w.tokens.get(desmond), body: closeBody({ leave_open: { stop_ids: [cic, hug], why: 'OFFICE_MOVED' } }) });
  ok('  the same close again is the duplicate it is (no second problem)', again.status === 200 && again.data.duplicate === true &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM exceptions WHERE type = 'DRIVER_LEFT_STOP'`).get().n === 2, again.raw);
  /* A DELIVERED stop is never left open this way: Lowell delivered his first stop and taps FINISH DAY over both. */
  const lStops = after.filter((s) => s.driver_id === lowell);
  await w.tap(lowell, lStops[0].id, 'DELIVERED');
  const lRoute = w.routes().find((r) => r.driver_id === lowell).id;
  const lClose = await w.call('/api/driver/day-close', { token: w.tokens.get(lowell), body: { route_id: lRoute, closed_at: new Date().toISOString(),
    return_kind: 'BARN', return_at: new Date().toISOString(), write_key: 'dayclose:' + lRoute + ':t',
    leave_open: { stop_ids: lStops.map((s) => s.id), why: 'NOT_DOING' } } });
  const lOpen = (lClose.raw && lClose.raw.error && (lClose.raw.error.open_stops || (lClose.raw.error.details || {}).open_stops)) || [];
  ok('  a stop he DELIVERED cannot be left open: refused, and that stop is named as one he cannot leave',
    lClose.status === 400 && !w.raw.prepare(`SELECT route_id FROM route_day_close WHERE route_id = ?`).get(lRoute) &&
    lOpen.some((o) => o.route_stop_id === lStops[0].id && o.can_leave === false), lClose.raw);

  console.log('\n==== then the office moves the stop he left ====');
  const pvAfter = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, choices: { [hollins]: null } } });
  ok('Hollins is still movable after his day closed; Desmond (day closed) is never offered as a receiver elsewhere',
    pvAfter.status === 200 && pvAfter.data.stops[0].order_id === hollins, pvAfter.raw);
  const pvMilo = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: milo, choices: { [ord[7]]: null } } });
  ok('  (a move of Milo\'s stop lists Desmond as unavailable: "Desmond finished his day")', pvMilo.status === 200 &&
    !pvMilo.data.stops[0].all_candidate_ids.includes(desmond) && (pvMilo.data.unavailable || []).some((u) => u.driver_id === desmond && /finished his day/.test(u.why)), pvMilo.data && pvMilo.data.unavailable);
  const hugSend = await w.call('/api/operator/day-recovery', { body: { action: 'MOVE_STOPS', date: D, from_driver_id: desmond, send: true,
    choices: { [hollins]: tobin }, versions: pvAfter.data.versions, override_reason: 'Grace said later is fine' } });
  ok('  Hollins to Tobin: sent; the problem Desmond raised for it is gone with the stop', hugSend.status === 200 &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM exceptions WHERE type = 'DRIVER_LEFT_STOP' AND resolved = 0 AND route_stop_id = ?`).get(hug).n === 0 &&
    w.stops().some((s) => s.driver_id === tobin && s.order_id === hollins && s.status === 'PENDING'), hugSend.raw);
  ok('  the typed reason is kept on the move', w.raw.prepare(`SELECT override_reason FROM stop_moves WHERE order_id = ?`).get(hollins).override_reason === 'Grace said later is fine', null);

  console.log('\n==== 6. the release ====');
  const files = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const sql = readFileSync(join(ROOT, 'migrations/0129_stop_moves.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('0129 is additive (CREATE only); split-pay-1\'s 0130 follows it', !/\b(DROP|UPDATE|DELETE|ALTER)\b/i.test(sql) && files.indexOf('0129_stop_moves.sql') === files.length - 2 && files[files.length - 1] === '0130_payment_parts.sql', files.slice(-3));
  const exp = readFileSync(join(ROOT, 'functions/api/operator/export.js'), 'utf8');
  ok('  stop_moves is in the export', exp.includes('stop_moves: '), null);
  ok('  the Operator check step shows the ETA notice inside the text box (data-mv-notice)', /data-mv-notice=/.test(readFileSync(join(ROOT, 'operator/operator.js'), 'utf8')), null);
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  ok('Operator 5.0H.185.0: MOVE A STOP TO ANOTHER DRIVER on TODAY\'s card (first), on NOW\'s driver page and on the order sheet, with its doors',
    /OPERATOR_BUILD = 'Operator 5\.0H\.185\.0'/.test(op) && op.indexOf('data-act="mv-open">MOVE A STOP TO ANOTHER DRIVER') > 0 &&
    op.indexOf('data-act="mv-open">MOVE A STOP TO ANOTHER DRIVER') < op.indexOf('data-act="rcv-out">A DRIVER IS OUT') &&
    /trk-move" data-act="mv-open"/.test(op) && />MOVE TO ANOTHER DRIVER</.test(op) &&
    ['mv-open', 'mv-driver', 'mv-stop', 'mv-pick', 'mv-back-who', 'mv-extend', 'mv-text-open', 'mv-text-copy'].every((a) => op.includes("act === '" + a + "'")), null);
  const mvCss = css.slice(css.indexOf('/* move-stop-1'), css.indexOf('.avl-barn'));
  ok('  its CSS is rem only (a px size re-breaks large text)', mvCss.length > 50 && !/\d+px/.test(mvCss), mvCss);
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('Driver 4.50.0: the office-added banner, the moved-away notice, and FINISH DAY\'s "The office moved these / I\'m not doing them"',
    /APP_BUILD = 'Driver build 4\.50\.0'/.test(app) && /NEW STOP added by the office/.test(app) && /'moved-away-ok'/.test(app) &&
    /'finish-leave-open'/.test(app) && /'close-ans-leave'/.test(app), null);
}
