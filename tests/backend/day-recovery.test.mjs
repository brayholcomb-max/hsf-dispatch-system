/* DAY RECOVERY: "A DRIVER BREAKS DOWN SUNDAY MORNING" (day-recovery-1, migration 0124; owner Sunday 2026-11-08).
 *
 * Production, Sunday 11/8: Warrick F's truck broke down at 8:15 AM with three stops. Moving them took about ten API calls:
 * route-insert refused ALREADY_ON_A_ROUTE, APPROVE_ALL refused a stop with nobody yet (Hinkle: "not a whole-day
 * approval"), route-insert refused DRIVER_NOT_ON_DAY / EXCLUDED for a spare who had said YES (Kellan), PAST_DRIVER_END
 * counted the drive back to the barn for a driver whose "till 4" means his last delivery, two trucks were planned at the
 * wrong size, and every moved customer's text was written by hand. Owner: "the app needs to be better for the stuff we
 * typically do, I cant emphasis this anymore!!!"
 *
 * This replays that morning on the real schema, planner and endpoints in-process (no dev server, no network):
 *   6 drivers on sent routes, 16 stops, a 7th driver who said YES and is left out of the crew (Kellan);
 *   at 8:15 AM Warrick is out with 3 stops, one of which he had already set off for (ETA sent);
 *   1. the texts and the rules on their own (the owner's style; where a stated end is measured);
 *   2. DRIVER IS OUT, the preview: his 3 stops, ranked drivers for each including Kellan, the effect on each day;
 *   3. a driver's end measured at his LAST DELIVERY (default) vs BACK AT THE BARN, in the preview and in the planner
 *      (route-insert), and SEND refused past a stated end;
 *   4. SEND: Hinkle HELD, Patel to Kellan (put back in the crew), Gomez to Conrad; one batch; nobody else's route moves;
 *      Warrick's worked stop is kept closed, the others removed; the texts are drafts in the owner's words;
 *   5. HELD: TODAY's list, the whole-day approval goes through, the close-out is blocked, ADD TO DRIVER NOW ends it;
 *   6. TRUCK SIZE: "holds about 2 Juniors (driver said)" changes the working capacity and nothing else on the truck.
 *
 *   node tests/backend/day-recovery.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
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
  '/api/driver/route/current': '../../functions/api/driver/route/current.js'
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
  console.log('\n==== 1. the rules on their own ====');
  {
    const told = { start_min: H('09:00'), end_min: H('11:30') };
    const still = recoveryText({ kind: 'MOVED', customerName: 'Michael Patel', driverName: 'Kellan Doyle',
      lines: [{ package: 'JUNIOR', quantity: 1 }], told, arriveMin: H('10:40'), nowMin: H('08:20') });
    ok('a moved customer still inside what he was told: "Hi Mr. Patel, ... Kellan will be bringing your Junior today, still between 9:00 AM and 11:30 AM."',
      /^Hi Mr\. Patel, quick update: Kellan will be bringing your Junior today, still between 9:00 AM and 11:30 AM\. He'll text you an updated arrival time when he leaves with your order\.$/.test(still.body), still);
    const now = recoveryText({ kind: 'MOVED', customerName: 'Michael Patel', driverName: 'Kellan Doyle',
      lines: [{ package: 'JUNIOR', quantity: 1 }], told, arriveMin: H('12:10'), nowMin: H('08:20') });
    ok('  outside it: "now between 11:40 AM and 2:05 PM" (the day-before 2.5 h window) and thanks for their flexibility',
      /today, now between 11:40 AM and 2:05 PM\./.test(now.body) && /We really appreciate your flexibility\.$/.test(now.body) && now.still === false, now);
    const held = recoveryText({ kind: 'HELD', customerName: 'Daniel Hinkle', lines: [{ package: 'SOPHOMORE', quantity: 1 }], why: 'BREAKDOWN' });
    ok('  a held customer: truck trouble, another driver being lined up, the new time to follow, thanks for patience',
      /^Hi Mr\. Hinkle, quick update: the driver who was bringing your Sophomore today had truck trouble, so we are lining up another driver now\./.test(held.body) &&
      /We really appreciate your patience\.$/.test(held.body), held);
    const all = [still.body, now.body, held.body];
    ok('  never "barn", never a sign-off, never an em dash, no curly quotes, short (under 600 characters)',
      all.every((b) => !/barn/i.test(b) && !/Lyle\s*$/.test(b) && !/—/.test(b) && !/[’‘]/.test(b) && b.length < 600), all);
    const noName = recoveryText({ kind: 'MOVED', customerName: '', driverName: 'Kellan', told, arriveMin: H('10:00') });
    ok('  no usable name: no draft, the card asks for the name (never "Hi there")', noName.body === null && !!noName.blocked_reason, noName);
    ok('  what they ordered in words: "your Junior", "your 2 Juniors"', yourPackage([{ package: 'JUNIOR', quantity: 1 }]) === 'your Junior' &&
      yourPackage([{ package: 'JUNIOR', quantity: 2 }]) === 'your 2 Juniors', [yourPackage([{ package: 'JUNIOR', quantity: 2 }])]);
    ok('  a told window is kept by the ARRIVAL (there at 11:30 for 9:00-11:30 keeps it)', keepsTold(told, H('11:30')) === true && keepsTold(told, H('11:31')) === false, null);
    ok('a stated end is his LAST DELIVERY unless he must be back at the barn (NULL reads as LAST_DELIVERY)',
      endMeasureOf({}) === 'LAST_DELIVERY' && endMeasureOf({ end_measure: 'BACK_AT_BARN' }) === 'BACK_AT_BARN' &&
      effectiveWindow({ requested_start: '08:00', estimated_end: '16:00', end_is_hard: 1, end_basis: 'STATED' }).end_measure === 'LAST_DELIVERY', null);
  }

  /* ------------------------------------------------------------------------------------------------------------------ */
  setClock('2031-06-15T01:00:00.000Z');                     // Saturday 9 PM in Georgia, the evening before
  const D = '2031-06-15';                                    // a Sunday
  const w = await world(D);
  const will = await w.driver('Warrick Fenwick', { je: 1.55, make: 'Nissan', model: 'Frontier' });
  const conrad = await w.driver('Conrad Hatley', { je: 2.45, make: 'Chevrolet', model: 'Colorado', year: '2017', vin: '1GCGTCEN0H1234567' },
    { requested_start: '07:30', estimated_end: '16:00', end_is_hard: 1, end_basis: 'STATED' });
  const bowman = await w.driver('Bowman Ashford', { je: 2.45 });
  const brax = await w.driver('Barrett Ives', { je: 2.45 });
  const lowell = await w.driver('Lowell Pruitt', { je: 1.55 });
  const tobin = await w.driver('Tobin Mercer', { je: 3.5, make: 'Ford', model: 'F-250' }, { requested_start: '07:30', estimated_end: '18:00', end_is_hard: 0 });
  const kellan = await w.driver('Kellan Doyle', { je: 2.45 }, { requested_start: '08:00', estimated_end: '17:00', end_is_hard: 0 });
  const names = ['Daniel Hinkle', 'Michael Patel', 'Robert Gomez', 'James Carter', 'William Brooks', 'David Lane', 'Thomas Reed',
    'Steven Price', 'Mark Ellis', 'Paul Turner', 'George Bell', 'Kevin Ward', 'Brian Hayes', 'Jason Ford', 'Ryan Cole', 'Eric Stone'];
  const ord = names.map((n, i) => w.order(n, i === 0 ? 'SOPHOMORE' : 'JUNIOR'));
  const [hinkle, patel, gomez] = ord;
  const plan = [[will, [0, 1, 2]], [conrad, [3, 4, 5]], [bowman, [6, 7, 8]], [brax, [9, 10, 11]], [lowell, [12, 13]], [tobin, [14, 15]]];
  const T0 = H('08:30');
  await w.sendDay(plan.map(([d, idx]) => ({ driver_id: d, starts_at_barn: '07:30', stops: idx.map((i, k) => ({ order_id: ord[i],
    planned_arrival_min: T0 + k * 75, planned_departure_min: T0 + k * 75 + 50 })) })));
  /* What each customer was TOLD the evening before: the day-before window around the planned arrival. */
  for (const s of w.stops()) {
    ins(w.raw, 'customer_message_snapshots', { communication_id: 'cm_' + s.id, order_id: s.order_id, route_stop_id: s.id, route_id: s.route_id,
      route_version: s.route_version, driver_id: s.driver_id, delivery_date: D, range_start_min: s.planned_arrival_min - 30,
      range_end_min: s.planned_arrival_min + 115, planned_arrival_min: s.planned_arrival_min, sent_at: new Date().toISOString(),
      created_at: new Date().toISOString() });
  }
  /* Kellan said YES and is left out of the crew (Sunday's DRIVER_NOT_ON_DAY / EXCLUDED). */
  await w.call('/api/operator/crew-intent', { body: { date: D, mode: 'DEFAULT', exclude: [kellan] } });
  const sent = w.stops();
  ok('Sunday is sent: 6 routes, 16 stops; Kellan said yes and has no route (left out of the crew)',
    w.routes().filter((r) => r.status === 'APPROVED').length === 6 && sent.length === 16 && !sent.some((s) => s.driver_id === kellan) &&
    (await readCrewIntent(w.db, D)).exclude.includes(kellan), sent.length);

  console.log('\n==== 2. 8:15 AM: Warrick\'s truck breaks down with 3 stops; DRIVER IS OUT, the preview ====');
  setClock('2031-06-15T12:05:00.000Z');                     // 8:05 AM: Warrick sets off for Hinkle
  const willStops = sent.filter((s) => s.driver_id === will);
  await w.tap(will, willStops[0].id, 'ETA_SENT');
  await w.tap(will, willStops[0].id, 'STARTED_DRIVING');
  setClock('2031-06-15T12:15:00.000Z');                     // 8:15 AM
  const before = { routes: w.routes(), stops: w.stops() };
  const day = await w.call('/api/operator/day-recovery?date=' + D);
  const willRow = (day.data.drivers || []).find((d) => d.driver_id === will);
  const kellanRow = (day.data.drivers || []).find((d) => d.driver_id === kellan);
  ok('GET lists the day: Warrick with 3 stops left; Kellan said yes, no route, left out of the crew',
    day.status === 200 && willRow && willRow.stops_left === 3 && kellanRow && kellanRow.said_yes && !kellanRow.has_route && kellanRow.left_out_of_crew, day.raw);
  const pv = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will } });
  const p = pv.data || {};
  ok('the preview: his 3 stops, in his order, Hinkle first (he had set off for it)', pv.status === 200 && (p.stops || []).length === 3 &&
    p.stops[0].order_id === hinkle && p.stops[0].worked === true && p.stops[1].worked === false, pv.raw);
  ok('  each stop has ranked drivers to choose from, with the effect on that driver\'s day in words',
    p.stops.every((s) => s.candidates.length >= 3 && s.candidates.every((c) => c.says && c.arrive && c.last_finish)), p.stops && p.stops.map((s) => s.candidates));
  ok('  Kellan (YES, left out of the crew) is a choice, marked as put back in the crew',
    p.stops.some((s) => s.candidates.some((c) => c.driver_id === kellan && c.spare && c.left_out_of_crew && /put back in/.test(c.says))),
    p.stops.map((s) => s.candidates.map((c) => c.name)));
  ok('  Warrick is never a choice for his own stops', !p.stops.some((s) => s.all_candidate_ids.includes(will)), null);
  ok('  a suggestion for every stop, and the whole choice\'s effect per receiving driver', p.stops.every((s) => s.choice) &&
    (p.effects || []).length >= 1 && p.effects.every((e) => e.stops.some((r) => r.is_new)), p.effects);
  ok('  nothing written by a preview', JSON.stringify(w.stops()) === JSON.stringify(before.stops) &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM driver_outs`).get().n === 0, null);

  console.log('\n==== 3. where a stated end is measured ====');
  /* Tobin says "till X and I go home". Find his last delivery with Gomez added, then set his hard end 5 min after it. */
  const pvT = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will,
    choices: { [hinkle]: 'HOLD', [patel]: 'HOLD', [gomez]: tobin } } });
  const tEff = (pvT.data.effects || []).find((e) => e.driver_id === tobin);
  const lastMin = tEff && tEff.stops[tEff.stops.length - 1].finish_min;
  const endHH = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  w.raw.prepare(`UPDATE driver_availability SET estimated_end = ?, end_is_hard = 1, end_basis = 'STATED' WHERE driver_id = ? AND delivery_date = ?`)
    .run(endHH(lastMin + 5), tobin, D);
  const pvT2 = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will,
    choices: { [hinkle]: 'HOLD', [patel]: 'HOLD', [gomez]: tobin } } });
  ok('"till ' + endHH(lastMin + 5) + '" and he goes home: his last delivery done at ' + endHH(lastMin) + ' fits (the drive back is not counted)',
    pvT2.status === 200 && !pvT2.data.blocked, pvT2.raw);
  const em = await w.call('/api/operator/day-recovery', { body: { action: 'END_MEASURE', date: D, driver_id: tobin, end_measure: 'BACK_AT_BARN' } });
  ok('  END_MEASURE BACK_AT_BARN is saved (one writer, audited)', em.status === 200 && em.data.end_measure === 'BACK_AT_BARN' &&
    w.raw.prepare(`SELECT end_measure FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).get(tobin, D).end_measure === 'BACK_AT_BARN' &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'AVAILABILITY_END_MEASURE'`).get().n === 1, em.raw);
  const pvT3 = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will,
    choices: { [hinkle]: 'HOLD', [patel]: 'HOLD', [gomez]: tobin } } });
  ok('  "back at the barn by then": the same stop is now PAST HIS STATED END, and says so in words',
    pvT3.status === 200 && pvT3.data.blocked && pvT3.data.blocked.kind === 'PAST_DRIVER_END' && /back at the barn/.test(pvT3.data.blocked.what), pvT3.data && pvT3.data.blocked);
  const refused = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will, send: true,
    choices: { [hinkle]: 'HOLD', [patel]: 'HOLD', [gomez]: tobin }, override_reason: 'Tobin said it is fine' } });
  ok('  SEND past a stated end is REFUSED whatever the reason (owner hard rule 10/30), and nothing changed',
    refused.status === 409 && refused.error && refused.error.code === 'PAST_DRIVER_END' && JSON.stringify(w.stops()) === JSON.stringify(before.stops), refused.raw);
  await w.call('/api/operator/day-recovery', { body: { action: 'END_MEASURE', date: D, driver_id: tobin, end_measure: 'LAST_DELIVERY' } });
  w.raw.prepare(`UPDATE driver_availability SET estimated_end = '18:00', end_is_hard = 0 WHERE driver_id = ? AND delivery_date = ?`).run(tobin, D);

  console.log('\n==== 4. SEND: Hinkle held, Patel to Kellan, Gomez to Conrad ====');
  const choices = { [hinkle]: 'HOLD', [patel]: kellan, [gomez]: conrad };
  const pv4 = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will, choices } });
  const p4 = pv4.data;
  ok('the owner\'s choice previews: Kellan joins the crew, Conrad\'s day with Gomez, Hinkle held', pv4.status === 200 &&
    p4.effects.some((e) => e.driver_id === kellan && e.joins_crew) && p4.effects.some((e) => e.driver_id === conrad && e.gets.includes(gomez)) &&
    p4.held.length === 1 && p4.held[0] === hinkle, p4);
  const noChoice = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will, send: true,
    choices: { [patel]: kellan }, versions: p4.versions, override_reason: p4.needs_reason ? 'Conrad said yes by phone' : undefined } });
  ok('  SEND needs a choice for EVERY stop (a driver or Hold)', noChoice.status === 400 && noChoice.error.code === 'CHOOSE_EVERY_STOP', noChoice.raw);
  const stale = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will, send: true, choices,
    versions: { ...p4.versions, [conrad]: 99 }, override_reason: 'Conrad said yes by phone' } });
  ok('  a route that changed since the owner looked is refused with the new picture', stale.status === 409 && stale.error.code === 'ROUTE_CHANGED' &&
    stale.error.preview && stale.error.preview.stops, stale.raw);
  const send = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will, send: true, choices,
    versions: p4.versions, override_reason: p4.needs_reason ? 'Conrad said yes by phone' : undefined, reason: 'BREAKDOWN' } });
  ok('SEND lands in one batch and says what happened', send.status === 200 && send.data.sent === true && /Nobody else moved/.test(send.data.says), send.raw);
  const after = w.stops();
  const hinkleStop = after.find((s) => s.order_id === hinkle && s.driver_id === will);
  ok('  Hinkle (Warrick had set off for it) is kept on Warrick\'s route CLOSED: CANCELED, door_outcome DRIVER_OUT, $0',
    hinkleStop && hinkleStop.status === 'CANCELED' && hinkleStop.door_outcome === 'DRIVER_OUT' &&
    w.raw.prepare(`SELECT finalized_amount_cents AS c FROM route_stops WHERE id = ?`).get(hinkleStop.id).c === 0, hinkleStop);
  ok('  Patel and Gomez (nobody had worked on them) are off Warrick\'s route, remembered for his phone',
    !after.some((s) => s.driver_id === will && (s.order_id === patel || s.order_id === gomez)) &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM route_stop_tombstones WHERE order_id IN (?, ?) AND driver_id = ?`).get(patel, gomez, will).n === 2, after.filter((s) => s.driver_id === will));
  const willRoute = w.routes().find((r) => r.driver_id === will);
  ok('  Warrick\'s route moved on a version (his phone fetches it again) and stays as the record of his morning',
    willRoute.version === before.routes.find((r) => r.driver_id === will).version + 1 && willRoute.status === 'APPROVED', willRoute);
  const kellanRoute = w.routes().find((r) => r.driver_id === kellan);
  const kStops = after.filter((s) => s.driver_id === kellan);
  ok('  Kellan has a SENT route with Patel on it (snapshot, time, load)', kellanRoute && kellanRoute.status === 'APPROVED' &&
    kStops.length === 1 && kStops[0].order_id === patel && kStops[0].snap && Number.isFinite(kStops[0].planned_arrival_min) && kStops[0].load_index >= 1, kStops);
  const crew = await readCrewIntent(w.db, D);
  ok('  the crew: Kellan put back in (included), Warrick left out', !crew.exclude.includes(kellan) && crew.include.includes(kellan) && crew.exclude.includes(will), crew);
  const cStops = after.filter((s) => s.driver_id === conrad);
  ok('  Conrad has Gomez, on a new route version, with his own stops kept in his order', cStops.some((s) => s.order_id === gomez) &&
    w.routes().find((r) => r.driver_id === conrad).version === before.routes.find((r) => r.driver_id === conrad).version + 1 &&
    cStops.filter((s) => s.order_id !== gomez).map((s) => s.order_id).join() === before.stops.filter((s) => s.driver_id === conrad).map((s) => s.order_id).join(), cStops);
  const untouched = [bowman, brax, lowell, tobin].every((d) => {
    const r0 = before.routes.find((r) => r.driver_id === d), r1 = w.routes().find((r) => r.driver_id === d);
    const s0 = before.stops.filter((s) => s.driver_id === d), s1 = after.filter((s) => s.driver_id === d);
    return r0.version === r1.version && JSON.stringify(s0) === JSON.stringify(s1);
  });
  ok('  NOBODY ELSE MOVED: Bowman, Barrett, Lowell and Tobin: same route version, same stops, same snapshots', untouched, null);
  ok('  every customer is on exactly one live stop (16 - 1 held = 15 PENDING)', after.filter((s) => s.status === 'PENDING').length === 15 &&
    new Set(after.filter((s) => s.status === 'PENDING').map((s) => s.order_id)).size === 15, after.filter((s) => s.status === 'PENDING').length);
  ok('  a driver_outs row, a plan_commits row (the day re-approved), an audit row', w.raw.prepare(`SELECT COUNT(*) AS n FROM driver_outs`).get().n === 1 &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM plan_commits WHERE plan_id LIKE 'driver_out_%' AND status = 'COMMITTED'`).get().n === 1 &&
    w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'DRIVER_OUT'`).get().n === 1, null);
  const texts = w.raw.prepare(`SELECT order_id, kind, body, status FROM recovery_texts ORDER BY order_id`).all();
  const tx = (oid) => texts.find((t) => t.order_id === oid) || {};
  ok('THE TEXTS: a draft for every moved or held customer, none sent', tx(patel).kind === 'MOVED' && tx(gomez).kind === 'MOVED' &&
    tx(hinkle).kind === 'HELD' && texts.every((t) => t.status === 'DRAFT'), texts);
  ok('  Patel: "Hi Mr. Patel, quick update: Kellan will be bringing your Junior today, still|now between ..."',
    /^Hi Mr\. Patel, quick update: Kellan will be bringing your Junior today, (still|now) between \d{1,2}:\d{2} [AP]M and \d{1,2}:\d{2} [AP]M\./.test(tx(patel).body || ''), tx(patel));
  ok('  Gomez: Conrad is named, and the window he was told is kept or replaced in words', /Conrad will be bringing your Junior today, (still|now) between/.test(tx(gomez).body || ''), tx(gomez));
  ok('  Hinkle: waiting for a driver, in the owner\'s words', /^Hi Mr\. Hinkle, quick update: the driver who was bringing your Sophomore today had truck trouble/.test(tx(hinkle).body || ''), tx(hinkle));
  const gotTexts = await w.call('/api/operator/day-recovery?date=' + D);
  ok('  GET lists them for TODAY, and TEXT_DONE marks one sent', (gotTexts.data.texts || []).length === texts.length &&
    (await w.call('/api/operator/day-recovery', { body: { action: 'TEXT_DONE', text_id: gotTexts.data.texts.find((t) => t.order_id === patel).id, outcome: 'SENT' } })).status === 200 &&
    (await w.call('/api/operator/day-recovery?date=' + D)).data.texts.length === texts.length - 1, gotTexts.data.texts);
  const kPhone = await w.call('/api/driver/route/current?date=' + D, { token: w.tokens.get(kellan) });
  ok('  Kellan\'s phone gets his route with Patel on it', kPhone.status === 200 && JSON.stringify(kPhone.raw).includes(patel), kPhone.status);
  const late = await w.tap(will, hinkleStop.id, 'ARRIVED');
  const lr = late.data && late.data.results ? late.data.results[0] : (late.raw && late.raw.results ? late.raw.results[0] : null);
  ok('  a late tap from Warrick\'s phone on Hinkle is told it went to another driver (never "cancelled, do not deliver")',
    lr && lr.code === 'STOP_CANCELED' && /going to another driver/.test(lr.message), late.raw);
  const again = await w.call('/api/operator/day-recovery', { body: { action: 'DRIVER_OUT', date: D, driver_id: will } });
  ok('  DRIVER IS OUT again for Warrick: nothing left to move', again.status === 409 && again.error.code === 'NOTHING_LEFT', again.raw);

  console.log('\n==== 5. HELD: Hinkle waits for a driver ====');
  const holds = await activeHolds(w.db, D);
  ok('Hinkle is held: shown first on TODAY as "Needs a driver"', holds.length === 1 && holds[0].order_id === hinkle &&
    (gotTexts.data.holds || []).some((h) => h.order_id === hinkle), holds);
  const elig = await eligibleOrderIds(w.db, D);
  ok('  a whole-day approval does not demand him (it was "not a whole-day approval" on Sunday)', !elig.includes(hinkle) && elig.includes(patel) && elig.includes(gomez), elig);
  const co = await dayCloseout(w.db, D);
  ok('  the day cannot be closed out over him (HELD_STOP, blocking)', co.checks.some((c) => c.kind === 'HELD_STOP' && c.blocking && c.order_id === hinkle), co.checks);
  const choicesLA = await w.call('/api/operator/live-add?date=' + D);
  ok('  ADD TO DRIVER NOW offers Hinkle (today\'s order on no phone), and never Warrick (he is out)', (choicesLA.data.orders || []).some((o) => o.order_id === hinkle) &&
    !(choicesLA.data.drivers || []).some((d) => d.driver_id === will), choicesLA.data);
  const laPv = await w.call('/api/operator/live-add', { body: { date: D, driver_id: bowman, order_id: hinkle } });
  ok('  and previews him on Bowman (the closed stop on Warrick\'s route is not "already on a route": Sunday\'s ALREADY_ON_A_ROUTE)', laPv.status === 200 && laPv.data.order.id === hinkle, laPv.raw);
  const appr = await approveSentDay(w.call, D, 'idem-dr-1');
  ok('  REVIEW REPAIR + APPROVE_ALL goes through with a stop held (the day is approvable again)', appr.ok, appr.data);
  ok('  and that approval did not put anything back on Warrick (he is out)', !(appr.plan && appr.plan.assignments || []).some((a) => a.driver_id === will && (a.stops || []).length),
    appr.plan && appr.plan.assignments.map((a) => a.driver_id + ':' + a.stops.length));
  ok('  Warrick\'s closed Hinkle stop is still there, exactly as it was', w.raw.prepare(`SELECT status, door_outcome FROM route_stops WHERE id = ?`).get(hinkleStop.id).door_outcome === 'DRIVER_OUT', null);
  const stillHeld = (await activeHolds(w.db, D)).some((h) => h.order_id === hinkle);
  if (stillHeld) {
    const la = await w.call('/api/operator/live-add', { body: { date: D, driver_id: bowman, order_id: hinkle } });
    const laSend = await w.call('/api/operator/live-add', { body: { date: D, driver_id: bowman, order_id: hinkle, send: true,
      route_version: la.data.route_version, reason: la.data.needs_reason ? 'Bowman said yes by phone' : undefined } });
    ok('  Hinkle to Bowman with ADD TO DRIVER NOW', la.status === 200 && laSend.status === 200, laSend.raw);
  } else {
    ok('  the repair gave Hinkle a driver itself (any door ends a hold)', w.stops().some((s) => s.order_id === hinkle && s.status === 'PENDING'), null);
  }
  ok('  the hold ends by itself once he is on a route; the close-out no longer names him',
    (await activeHolds(w.db, D)).length === 0 && !(await dayCloseout(w.db, D)).checks.some((c) => c.kind === 'HELD_STOP'), null);
  const release = await w.call('/api/operator/day-recovery', { body: { action: 'RELEASE_HOLD', date: D, order_id: hinkle, reason: 'x' } });
  ok('  RELEASE_HOLD needs a reason', release.status === 400 && release.error.code === 'NEEDS_REASON', release.raw);

  console.log('\n==== 6. TRUCK SIZE: "Conrad\'s Colorado holds about 2 Juniors (driver said)" ====');
  const t0 = w.raw.prepare(`SELECT * FROM trucks WHERE driver_id = ?`).get(conrad);
  const cap0 = capacityOf((await trucksByDriver(w.db, { date: D })).get(conrad));
  const hash0 = await computeInputHash(w.db, D);
  const ts = await w.call('/api/operator/day-recovery', { body: { action: 'TRUCK_SIZE', date: D, driver_id: conrad, juniors: 2, said_by: 'DRIVER',
    note: 'Conrad: the Colorado took 2 Juniors stacked' } });
  const t1 = w.raw.prepare(`SELECT * FROM trucks WHERE driver_id = ?`).get(conrad);
  ok('the truck is planned at 2 Juniors now (was ' + cap0 + ')', ts.status === 200 && ts.data.planning_je === 2 && capacityOf((await trucksByDriver(w.db, { date: D })).get(conrad)) === 2, ts.raw);
  ok('  NOTHING ELSE on the truck changed (the POST-replaces-profile trap): year, make, model, VIN, bed, evidence',
    ['year', 'make', 'model', 'vin', 'bed_length_in', 'truck_type', 'truck_size', 'capacity_evidence', 'model_planning_je', 'name']
      .every((k) => String(t0[k]) === String(t1[k])), { before: t0, after: t1 });
  ok('  the evidence: who said it, kept in truck_capacity_statements and on the note; a plan made before it is stale',
    w.raw.prepare(`SELECT COUNT(*) AS n FROM truck_capacity_statements WHERE truck_id = ? AND juniors = 2 AND said_by = 'DRIVER'`).get(t1.id).n === 1 &&
    /About 2 Juniors \(driver said/.test(t1.evidence_note || '') && (await computeInputHash(w.db, D)) !== hash0, t1.evidence_note);
  const unknown = await w.driver('Rhett Thorne', { je: null });
  w.raw.prepare(`UPDATE trucks SET capacity_evidence = 'UNKNOWN', model_planning_je = NULL WHERE driver_id = ?`).run(unknown);
  const tu = await w.call('/api/operator/day-recovery', { body: { action: 'TRUCK_SIZE', date: D, driver_id: unknown, juniors: 1.5 } });
  ok('  a truck with no size at all becomes plannable at the number given (an owner estimate with the note)', tu.status === 200 &&
    capacityOf((await trucksByDriver(w.db, { date: D })).get(unknown)) === 1.5, tu.raw);
  const bad = await w.call('/api/operator/day-recovery', { body: { action: 'TRUCK_SIZE', date: D, driver_id: conrad, juniors: 40 } });
  ok('  a silly number is refused', bad.status === 400 && bad.error.code === 'BAD_SIZE', bad.raw);

  console.log('\n==== 7. the planner measures a stated end at the last delivery too (route-insert) ====');
  {
    setClock('2031-06-22T01:00:00.000Z');
    const D2 = '2031-06-22';
    const w2 = await world(D2);
    const a = await w2.driver('Alton Hale', { je: 2.45 }, { requested_start: '08:00', estimated_end: '18:00', end_is_hard: 0 });
    const b = await w2.driver('Ben Ortiz', { je: 2.45 });
    const o1 = w2.order('Henry Fox'), o2 = w2.order('Peter Grant'), extra = w2.order('Frank Moss');
    await w2.sendDay([{ driver_id: a, stops: [{ order_id: o1, planned_arrival_min: H('09:00'), planned_departure_min: H('09:50') }] },
      { driver_id: b, stops: [{ order_id: o2, planned_arrival_min: H('09:00'), planned_departure_min: H('09:50') }] }]);
    const free = await w2.call('/api/operator/route-insert', { body: { date: D2, driver_id: a, order_ids: [extra], after_order_id: o1 } });
    const lastDep = free.data && free.data.target && Math.max(...free.data.target.stops.map((s) => s.planned_departure_min || 0));
    ok('route-insert times the extra stop (soft end)', free.status === 200 && Number.isFinite(lastDep), free.raw);
    /* The tightest "till X" his last delivery can make: the solver finishes no earlier than this however it times his day. */
    const tryEnd = async (m) => {
      w2.raw.prepare(`UPDATE driver_availability SET estimated_end = ?, end_is_hard = 1, end_basis = 'STATED' WHERE driver_id = ?`).run(endHH(m), a);
      return w2.call('/api/operator/route-insert', { body: { date: D2, driver_id: a, order_ids: [extra], after_order_id: o1 } });
    };
    let endAt = lastDep;
    for (let i = 0; i < 40; i++) { if ((await tryEnd(endAt - 5)).status !== 200) break; endAt -= 5; }
    const fits = await tryEnd(endAt);
    ok('  "till ' + endHH(endAt) + '", last delivery done by then: ACCEPTED (Sunday it was PAST_DRIVER_END: the drive back was counted)',
      fits.status === 200, fits.raw);
    w2.raw.prepare(`UPDATE driver_availability SET end_measure = 'BACK_AT_BARN' WHERE driver_id = ?`).run(a);
    const barn = await w2.call('/api/operator/route-insert', { body: { date: D2, driver_id: a, order_ids: [extra], after_order_id: o1 } });
    ok('  "back at the barn by then": PAST_DRIVER_END, as before', barn.status === 409 && barn.error.code === 'PAST_DRIVER_END', barn.raw);
  }

  console.log('\n==== 8. the release ====');
  const files = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const sql = readFileSync(join(ROOT, 'migrations/0124_day_recovery.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('0124 is additive (ALTER ADD COLUMN and CREATE only), and 0122-0123 are left for wood-from-order-1',
    !/\b(DROP|UPDATE|DELETE)\b/i.test(sql) && files.includes('0124_day_recovery.sql') && !files.some((f) => /^012[23]_/.test(f)), files.slice(-3));
  const exp = readFileSync(join(ROOT, 'functions/api/operator/export.js'), 'utf8');
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  ok('Operator 5.0H.181.0, with TODAY\'s day-recovery card above ADD TO A DRIVER NOW, and its five doors',
    /OPERATOR_BUILD = 'Operator 5\.0H\.181\.0'/.test(op) && op.indexOf('id="dayRecoveryBody"') > 0 &&
    op.indexOf('id="dayRecoveryBody"') < op.indexOf('id="liveAddBody"') &&
    ['rcv-out', 'rcv-pick', 'rcv-truck', 'rcv-text-open', 'rcv-release', 'rcv-measure', 'rcv-extend'].every((a) => op.includes("act === '" + a + "'")), null);
  const rcvCss = css.slice(css.indexOf('/* day-recovery-1'));
  ok('  its CSS is rem only (a px size re-breaks large text)', rcvCss.length > 100 && !/\d+px/.test(rcvCss), null);
  ok('  the new tables are in the export', ['held_stops', 'driver_outs', 'recovery_texts', 'truck_capacity_statements'].every((t) => exp.includes(t + ': ')), null);
}
