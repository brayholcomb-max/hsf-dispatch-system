/* RAW LOCATION RETENTION: SUMMARIZE FIRST, THEN DELETE (location-retention-summarize-1).
 *
 * The owner's 90 days, kept by a job that learns before it forgets: "it should take the stats needed and then delete
 * once we get everything we need" (2026-10-15). Against every migration applied to an in-memory database:
 *
 *   THE FACTS      a fixture day of GPS fixes (barn, three stops, a dark stretch, a jump the phone check set aside)
 *                  gives the barn leave and return, each stop's arrive/leave/dwell, each leg's minutes and metres, a p95
 *                  speed that is not the top speed, and the source counts, with no coordinate anywhere in them
 *   AGREES WITH    the summary row's totals equal what the app already computes for that day (driverDayLocation), and
 *   THE APP        the long stops carry the same minutes with a place label instead of a coordinate
 *   ORDER          the summary is written, and marked complete, before the first raw row is deleted; the DELETE statement
 *                  itself refuses a row whose day has no complete summary
 *   NEVER LOSES    a day whose summary cannot be built is kept and flagged (a failed read is a failed day, not an empty
 *                  one), a held day is kept, a day inside 90 days keeps every row, rows that arrive late are kept
 *   SAFE TO RERUN  a second run changes nothing; a bounded run says more:true and the next carries on with the same facts
 *   OFF MEANS OFF  unset, 'keep', or under 7 days: nothing is read, summarized or deleted, even forced
 *   DRY RUN        the same decisions with every write refused (a read-only wrapper), and its counts are the real run's
 *
 *   node tests/backend/location-retention.test.mjs     (pure: no server) */
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { retentionDays, runLocationRetention, dryRunLocationRetention, deleteDayRows, readOnly, locationHolds,
         RETENTION_AUDIT_ACTION, FLAG_RETRY_HOURS } from '../../functions/_lib/location-retention.mjs';
import { computeDayFacts, percentile, stripCoordinates, FACTS_VERSION, STOP_VISIT_RADIUS_M }
  from '../../functions/_lib/location-facts.mjs';
import { driverDayLocation, retentionWords } from '../../functions/_lib/where-trucks.mjs';
import { haversineMetres } from '../../functions/_lib/location.mjs';
import { onRequestGet as settingsGet, onRequestPost as settingsPost } from '../../functions/api/operator/settings.js';
import { onRequestGet as dryRunGet } from '../../functions/api/operator/location-retention.js';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const near = (l, a, b, tol) => ok(l + '  got=' + a + ' want=' + b + ' (+/-' + tol + ')', Math.abs(a - b) <= tol, { got: a, want: b });

const TODAY = businessToday();
const OLD = addDays(TODAY, -100);       // past 90 days, a full route day
const OLD_OPEN = addDays(TODAY, -95);   // past 90 days, the session was never closed
const OLD_HELD = addDays(TODAY, -110);  // past 90 days, will be held
const OLD_FAIL = addDays(TODAY, -105);  // past 90 days, the read fails once
const EDGE = addDays(TODAY, -89);       // inside 90 days, a full route day
const TWO = addDays(TODAY, -2);         // inside 90 days, old enough to be summarized early
const RECENT = addDays(TODAY, -1);      // yesterday: never summarized early, never deleted

/* ===================================================================================================================
   THE FIXTURE DAY: barn -> S1 -> S2 -> S3 -> barn, built so every expected number is known by construction.
   A drive step is at most 45 s, so the fix before an arrival is hundreds of metres out (outside the 200 m radius)
   and the first fix inside the radius IS the arrival; a park fix every 3 minutes, so the last one IS the departure. */
const BARN = { lat: 34.2000, lng: -84.1000 };
const S1 = { lat: 34.2500, lng: -84.1000 };
const S2 = { lat: 34.2500, lng: -84.0400 };
const S3 = { lat: 34.2200, lng: -84.0100 };
const FAR = { lat: 34.4000, lng: -84.4000 };           // a stop the truck never went near
const hav = (a, b) => haversineMetres(a.lat, a.lng, b.lat, b.lng);
const lerp = (a, b, f) => ({ lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f });
const jit = (p, k) => ({ lat: p.lat + ((k % 3) - 1) * 0.00008, lng: p.lng + ((k % 2) ? 0.00006 : -0.00006) });
const stamp = (ms) => new Date(ms).toISOString();

function fixtureTrack(date) {
  const T0 = Date.parse(date + 'T13:00:00.000Z');
  const fixes = [];
  const exp = { legs: [], stops: [] };
  let t = T0, cur = BARN;
  const add = (tt, p, speed) => fixes.push({ t: tt, lat: p.lat, lng: p.lng, speed, quality: 'GOOD', source: 'NATIVE_BACKGROUND' });
  for (let k = 0; k <= 3; k++) add(T0 + k * 180000, jit(BARN, k), 0);      // at the barn, loading, 9 minutes
  t = T0 + 9 * 60000;
  exp.barnLeft = t;
  const drive = (to, mps) => {
    const len = hav(cur, to), dur = (len / mps) * 1000, n = Math.ceil(dur / 45000);
    for (let i = 1; i <= n; i++) add(t + (dur * i) / n, i === n ? to : lerp(cur, to, i / n), mps);
    const leg = { depart: t, arrive: t + dur, len, mps };
    t += dur; cur = to;
    return leg;
  };
  const park = (p, minutes, skip = []) => {
    for (let k = 1; k <= minutes / 3; k++) if (!skip.includes(k)) add(t + k * 180000, jit(p, k), 0);
    t += minutes * 60000;
  };
  exp.legs.push(drive(S1, 15)); exp.stops.push({ arrive: t, dwell: 39 }); park(S1, 39);
  exp.legs.push(drive(S2, 25)); exp.stops.push({ arrive: t, dwell: 24 }); park(S2, 24, [3, 4, 5]);   // dark from min 6 to 18
  exp.legs.push(drive(S3, 15)); exp.stops.push({ arrive: t, dwell: 36 }); park(S3, 36);
  exp.legs.push(drive(BARN, 20)); exp.barnReturned = t; park(BARN, 6);
  /* One wild reading on the way home: the top speed, but not the 95th percentile. */
  const homeFixes = fixes.filter((f) => f.speed === 20);
  homeFixes[2].speed = 40;
  exp.fixes = fixes;
  return exp;
}

function world() {
  const { raw, db } = freshDb();
  const n = { loc: 0 };
  raw.prepare(`UPDATE load_points SET latitude = ?, longitude = ?, geocode_status = 'GEOCODED' WHERE id = 'barn'`).run(BARN.lat, BARN.lng);
  for (const id of ['drv_ret_a', 'drv_ret_b', 'drv_ret_c']) {
    ins(raw, 'drivers', { id, display_name: 'ZZ ' + id, active: 1, created_at: stamp(Date.now()), updated_at: stamp(Date.now()) });
  }
  const orders = {};
  const order = (id, p) => {
    ins(raw, 'orders', { id, canonical_key: 'key_' + id, customer_name: 'Zed Retention ' + id, order_status: 'COMPLETED',
      geocode_lat: p ? p.lat : null, geocode_lng: p ? p.lng : null, created_at: stamp(Date.now()), updated_at: stamp(Date.now()) });
    return id;
  };
  const route = (id, driver, date, points) => {
    ins(raw, 'routes', { id, route_date: date, driver_id: driver, status: 'APPROVED', version: 1,
      created_at: stamp(Date.now()), updated_at: stamp(Date.now()) });
    points.forEach((p, i) => {
      const oid = order('ord_' + id + '_' + i, p);
      ins(raw, 'route_stops', { id: 'stp_' + id + '_' + i, route_id: id, order_id: oid, stop_sequence: i + 1, status: 'COMPLETE',
        load_index: 1, created_at: stamp(Date.now()), updated_at: stamp(Date.now()) });
    });
  };
  const session = (driver, date, { open = false, practice = false } = {}) => {
    const id = 'trk_' + driver + '_' + date;
    ins(raw, 'driver_tracking_sessions', { id, driver_id: driver, delivery_date: date, started_at: date + 'T13:00:00.000Z',
      started_by: 'DEPARTED', ended_at: open ? null : date + 'T20:00:00.000Z', ended_by: open ? null : 'ROUTE_COMPLETE',
      provider: 'NATIVE_BACKGROUND', is_practice: practice ? 1 : 0, last_lat: 34.3, last_lng: -84.2, last_accuracy_m: 8,
      created_at: date + 'T13:00:00.000Z', updated_at: date + 'T20:00:00.000Z' });
    return id;
  };
  const put = (driver, date, sid, f) => {
    ins(raw, 'driver_locations', { id: 'loc_' + (++n.loc), session_id: sid, driver_id: driver, delivery_date: date,
      recorded_at: stamp(f.t), received_at: stamp(f.t), created_at: stamp(f.t), lat: f.lat, lng: f.lng, accuracy_m: 10,
      speed_mps: f.speed === undefined ? null : f.speed, speed_basis: f.speed === undefined ? null : 'DEVICE',
      source: f.source || 'NATIVE_BACKGROUND', quality: f.quality || 'GOOD' });
  };
  const fullDay = (driver, date, routeId, { open = false } = {}) => {
    const exp = fixtureTrack(date);
    route(routeId, driver, date, [S1, S2, S3, FAR]);
    const sid = session(driver, date, { open });
    exp.fixes.forEach((f) => put(driver, date, sid, f));
    for (let k = 0; k < 3; k++) put(driver, date, sid, { t: exp.fixes[5].t + 1000 * (k + 1), lat: 35.5, lng: -80.0, speed: 12, quality: 'QUARANTINED', source: 'WEB_FOREGROUND' });
    exp.goodRows = exp.fixes.length; exp.sessionId = sid;
    return exp;
  };
  /* A route-less little day: a few fixes parked at one spot. */
  const smallDay = (driver, date, count, { open = false } = {}) => {
    const sid = session(driver, date, { open });
    for (let i = 0; i < count; i++) put(driver, date, sid, { t: Date.parse(date + 'T14:00:00.000Z') + i * 180000, ...jit({ lat: 34.31, lng: -84.2 }, i), speed: 0 });
    return sid;
  };
  return { raw, db, fullDay, smallDay, put, session };
}

const setRetention = (raw, value) => raw.prepare(
  `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('location', ?, ?, 'test')
   ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`).run(JSON.stringify({ raw_retention_days: value }), new Date().toISOString());
const setHolds = (raw, holds) => raw.prepare(
  `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('location_holds', ?, ?, 'test')
   ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`).run(JSON.stringify({ holds }), new Date().toISOString());
const count = (raw, sql, ...a) => Number(raw.prepare(sql).get(...a).n);
const locs = (raw, driver, date) => count(raw, `SELECT COUNT(*) AS n FROM driver_locations WHERE driver_id = ? AND delivery_date = ?`, driver, date);
const summaryRow = (raw, driver, date) => raw.prepare(`SELECT * FROM driver_location_day_summary WHERE driver_id = ? AND delivery_date = ?`).get(driver, date);
const audits = (raw) => raw.prepare(`SELECT after_json FROM audit_log WHERE action = ? ORDER BY created_at`).all(RETENTION_AUDIT_ACTION).map((r) => JSON.parse(r.after_json));
const snapshot = (raw) => JSON.stringify({
  locs: raw.prepare(`SELECT id, quality FROM driver_locations ORDER BY id`).all(),
  sum: raw.prepare(`SELECT * FROM driver_location_day_summary ORDER BY driver_id, delivery_date`).all(),
  ses: raw.prepare(`SELECT id, ended_at, ended_by, last_lat FROM driver_tracking_sessions ORDER BY id`).all(),
  eta: raw.prepare(`SELECT id FROM driver_live_eta ORDER BY id`).all(),
  audit: count(raw, `SELECT COUNT(*) AS n FROM audit_log`) });

/* A database that records every statement, and one that can be told to fail on a statement. */
const recording = (db, log) => ({
  prepare: (sql) => { log.push(sql.replace(/\s+/g, ' ').trim()); return db.prepare(sql); },
  batch: (s) => db.batch(s)
});
function failing(db, pred) {
  const wrap = (st, sql, args) => ({
    bind: (...a) => wrap(st.bind(...a), sql, a),
    all: () => { if (pred(sql, args)) throw new Error('injected read failure'); return st.all(); },
    first: (c) => { if (pred(sql, args)) throw new Error('injected read failure'); return st.first(c); },
    run: () => { if (pred(sql, args)) throw new Error('injected failure'); return st.run(); }
  });
  return { prepare: (sql) => wrap(db.prepare(sql), sql, []), batch: (s) => db.batch(s) };
}

/* ===================================================================================================================
   1. THE FACTS, WITHOUT A DATABASE
   =================================================================================================================== */
console.log('\n== the facts of a fixture day: barn, stops, legs, speed, counts ==');
let FIX;
{
  const exp = fixtureTrack(OLD);
  const samples = exp.fixes.map((f) => ({ recorded_at: stamp(f.t), lat: f.lat, lng: f.lng, speed_mps: f.speed, accuracy_m: 10 }));
  const stops = [S1, S2, S3, FAR].map((p, i) => ({ route_stop_id: 'stp_' + i, order_id: 'ord_' + i, number: i + 1, load_index: 1, lat: p.lat, lng: p.lng }));
  const counts = { rows: samples.length + 3, good: samples.length, quarantined: 3, device_speed: samples.length, by_source: { NATIVE_BACKGROUND: samples.length, WEB_FOREGROUND: 3 } };
  const r = computeDayFacts({ samples, counts, stops, route: { id: 'rte_x', version: 1 }, barn: BARN, sessions: 1 });
  FIX = { exp, samples, stops, counts, r };
  const f = r.facts;
  eq('barn leave is the last fix at the barn before the first drive', r.barn_left_at, stamp(exp.barnLeft));
  eq('barn return is the first fix back at the barn after the last stop', r.barn_returned_at, stamp(exp.barnReturned));
  eq('three stops were seen, one never was', [f.stops.filter((s) => s.seen).length, f.unseen_stops], [3, 1]);
  for (let i = 0; i < 3; i++) {
    const s = f.stops[i];
    eq('stop ' + (i + 1) + ' arrival is the first fix inside the radius', s.arrive_at, stamp(exp.stops[i].arrive));
    eq('stop ' + (i + 1) + ' dwell minutes', s.dwell_min, exp.stops[i].dwell);
    eq('stop ' + (i + 1) + ' departure is arrival plus dwell', s.depart_at, stamp(exp.stops[i].arrive + exp.stops[i].dwell * 60000));
  }
  eq('the stop with fixes missing in the middle says BRACKETED, the others CONTINUOUS', f.stops.slice(0, 3).map((s) => s.evidence), ['CONTINUOUS', 'BRACKETED', 'CONTINUOUS']);
  eq('the stop the truck never went near is unseen, with the reason', [f.stops[3].seen, f.stops[3].reason], [false, 'NO_FIX_WITHIN_RADIUS']);
  eq('four legs: barn to 1, 1 to 2, 2 to 3, 3 to barn', f.legs.map((l) => l.from.kind + (l.from.ref || '') + '>' + l.to.kind + (l.to.ref || '')),
     ['BARN>STOPstp_0', 'STOPstp_0>STOPstp_1', 'STOPstp_1>STOPstp_2', 'STOPstp_2>BARN']);
  exp.legs.forEach((leg, i) => {
    near('leg ' + (i + 1) + ' drive minutes', f.legs[i].drive_min, (leg.arrive - leg.depart) / 60000, 0.06);
    near('leg ' + (i + 1) + ' moving minutes equal the drive (no stop on the way)', f.legs[i].moving_min, (leg.arrive - leg.depart) / 60000, 0.06);
    near('leg ' + (i + 1) + ' distance in metres', f.legs[i].distance_m, leg.len, 60);
    ok('leg ' + (i + 1) + ' was fully reported (no dark stretch)', f.legs[i].distance_complete === true && f.legs[i].dark_min === 0);
  });
  const moving = exp.fixes.filter((x) => x.speed >= 2 && x.speed < 70).map((x) => x.speed).sort((a, b) => a - b);
  const p95 = moving[Math.ceil(0.95 * moving.length) - 1];
  eq('p95 speed is the nearest-rank 95th of the moving readings', r.p95_speed_mps, p95);
  eq('the top speed is the one wild reading, and p95 is not it', [f.speed.max_mps, f.speed.p95_mps < f.speed.max_mps], [40, true]);
  eq('source counts: every row, good, set aside, by source', [f.built_from.rows, f.built_from.good, f.built_from.quarantined, f.built_from.by_source],
     [counts.rows, counts.good, 3, counts.by_source]);
  eq('the three long stops carry a place label, not a coordinate', f.idle_gaps.map((g) => g.place + ':' + (g.place_ref || '')), ['STOP:stp_0', 'STOP:stp_1', 'STOP:stp_2']);
  ok('the facts hold no latitude, no longitude and no name', !/"(lat|lng|latitude|longitude|customer_name)"/.test(JSON.stringify(f)) && !/34\.2\d{3}|-84\.\d{3}/.test(JSON.stringify(f)), JSON.stringify(f).slice(0, 200));
  eq('the totals are the app\'s own (summarizeDay)', f.totals, { moving_seconds: r.summary.moving_seconds, stopped_seconds: r.summary.stopped_seconds,
    dark_seconds: r.summary.dark_seconds, distance_m: r.summary.distance_m, avg_moving_speed_mps: r.summary.avg_moving_speed_mps });
  ok('legs and visits together do not exceed the day\'s distance', f.legs.reduce((a, l) => a + l.distance_m, 0) <= r.summary.distance_m + 1);
}

console.log('\n== the edges of the rules ==');
{
  const { samples, counts } = FIX;
  const noBarn = computeDayFacts({ samples, counts, stops: [], barn: null });
  eq('no coordinates for the barn: the first fix stands in, and the facts say so', noBarn.facts.basis.barn, 'FIRST_FIX');
  eq('  and the barn times are still found', [!!noBarn.barn_left_at, !!noBarn.barn_returned_at], [true, true]);
  const none = computeDayFacts({ samples: [], counts: { rows: 0, good: 0 }, stops: [], barn: BARN });
  eq('no fixes at all: an empty, honest day', [none.facts.stops.length, none.facts.legs.length, none.barn_left_at, none.p95_speed_mps], [0, 0, null, null]);
  const twin = computeDayFacts({ samples, counts, barn: BARN, stops: [
    { route_stop_id: 'a', number: 1, lat: S3.lat, lng: S3.lng }, { route_stop_id: 'b', number: 2, lat: S3.lat + 0.0004, lng: S3.lng }] });
  eq('two stops at one address share one visit, said on both', [twin.facts.stops[0].shares_visit_with, twin.facts.stops[1].shares_visit_with], ['b', 'a']);
  eq('  and no zero-minute leg is invented between them', twin.facts.legs.filter((l) => l.from.ref && l.to.ref).length, 0);
  const noPos = computeDayFacts({ samples, counts, barn: BARN, stops: [{ route_stop_id: 'p', number: 1, lat: null, lng: null }] });
  eq('a stop with no geocode is unseen with its own reason', [noPos.facts.stops[0].seen, noPos.facts.stops[0].reason], [false, 'NO_POSITION']);
  const neverLeft = computeDayFacts({ barn: BARN, counts: { rows: 2, good: 2 }, samples: [
    { recorded_at: stamp(Date.parse(OLD + 'T13:00:00Z')), lat: BARN.lat, lng: BARN.lng }, { recorded_at: stamp(Date.parse(OLD + 'T13:03:00Z')), lat: BARN.lat, lng: BARN.lng }] });
  eq('a truck that never left has no leave and no return', [neverLeft.barn_left_at, neverLeft.barn_returned_at], [null, null]);
  eq('percentile: empty is null, nearest rank otherwise', [percentile([], 95), percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), percentile([5], 95)], [null, 10, 5]);
  const idle = JSON.stringify([{ from: 'a', to: 'b', minutes: 30, lat: 34.2, lng: -84.1, activity: 'AT_STOP' }]);
  eq('stripCoordinates drops lat and lng and keeps the rest', stripCoordinates(idle), JSON.stringify([{ from: 'a', to: 'b', minutes: 30, activity: 'AT_STOP' }]));
  eq('  and an absent value stays absent', [stripCoordinates(null), stripCoordinates('not json')], [null, null]);
}

/* ===================================================================================================================
   2. THE SETTING: ONLY A WHOLE NUMBER OF DAYS FROM 7 MEANS DELETE
   =================================================================================================================== */
console.log('\n== the setting ==');
{
  eq('unset is keep', retentionDays({ raw_retention_days: null }), null);
  eq('empty is keep', retentionDays({ raw_retention_days: '' }), null);
  eq("'keep' is keep", retentionDays({ raw_retention_days: 'keep' }), null);
  eq('3 days is not a period HSF accepts', retentionDays({ raw_retention_days: 3 }), null);
  eq('ninety and a half is not a whole number', retentionDays({ raw_retention_days: 90.5 }), null);
  eq('the owner\'s 90', retentionDays({ raw_retention_days: 90 }), 90);
  eq('no settings at all is keep', retentionDays(null), null);
  ok('the Operator is told the job deletes, and that the summary comes first', retentionWords({ raw_retention_days: 90 }).deletes === true && /summarized/.test(retentionWords({ raw_retention_days: 90 }).says));
  ok('  and that nothing is deleted while unset', retentionWords({ raw_retention_days: null }).deletes === false);
}

console.log('\n== off means off: unset, keep, under 7 days ==');
{
  const w = world();
  w.fullDay('drv_ret_a', OLD, 'rte_old');
  const before = snapshot(w.raw);
  const r1 = await runLocationRetention(w.db);
  eq('unset: the job does not run', [r1.ran, r1.reason], [false, 'KEEP']);
  setRetention(w.raw, 'keep');
  const r2 = await runLocationRetention(w.db, { force: true });
  eq("'keep': does not run, even forced", [r2.ran, r2.reason], [false, 'KEEP']);
  setRetention(w.raw, 2);
  const r3 = await runLocationRetention(w.db, { force: true });
  eq('a period under 7 days: does not run, even forced', r3.ran, false);
  eq('nothing was read into a summary, deleted, rolled or logged', snapshot(w.raw), before);
}

/* ===================================================================================================================
   3. THE JOB: SUMMARY FIRST, THEN DELETE
   =================================================================================================================== */
console.log('\n== 90 days: a summary is written, marked complete, and only then are the old rows deleted ==');
{
  const w = world();
  const exp = w.fullDay('drv_ret_a', OLD, 'rte_old');
  w.fullDay('drv_ret_a', EDGE, 'rte_edge');
  w.smallDay('drv_ret_a', TWO, 5);
  w.smallDay('drv_ret_a', RECENT, 4);
  w.smallDay('drv_ret_b', OLD_OPEN, 6, { open: true });
  ins(w.raw, 'driver_live_eta', { id: 'eta_old', driver_id: 'drv_ret_a', delivery_date: OLD, computed_at: OLD + 'T15:00:00Z', from_lat: 34.2, from_lng: -84.1,
    from_sample_at: OLD + 'T14:59:00Z', target_kind: 'CUSTOMER', basis: 'ESTIMATE', created_at: OLD + 'T15:00:00Z', updated_at: OLD + 'T15:00:00Z' });
  ins(w.raw, 'driver_live_eta', { id: 'eta_new', driver_id: 'drv_ret_a', delivery_date: RECENT, computed_at: RECENT + 'T15:00:00Z', from_lat: 34.2, from_lng: -84.1,
    from_sample_at: RECENT + 'T14:59:00Z', target_kind: 'CUSTOMER', basis: 'ESTIMATE', created_at: RECENT + 'T15:00:00Z', updated_at: RECENT + 'T15:00:00Z' });
  ins(w.raw, 'employee_work', { id: 'ew_ret_1', driver_id: 'drv_ret_a', work_date: OLD, source: 'APP_DERIVED', created_at: OLD + 'T21:00:00Z' });
  const oldRows = locs(w.raw, 'drv_ret_a', OLD), edgeRows = locs(w.raw, 'drv_ret_a', EDGE);
  const twoRows = locs(w.raw, 'drv_ret_a', TWO), recentRows = locs(w.raw, 'drv_ret_a', RECENT);
  const pay = count(w.raw, `SELECT COUNT(*) AS n FROM employee_work`);
  ok('the fixture has the rows it should', oldRows === exp.fixes.length + 3 && oldRows > 40, oldRows);

  /* The app's own answer for the day, taken BEFORE the job touches it. */
  const app = await driverDayLocation(w.db, 'drv_ret_a', OLD);
  setRetention(w.raw, 90);
  const log = [];
  const res = await runLocationRetention(recording(w.db, log), { now: Date.now() });
  ok('the job ran', res.ran === true, res);

  const firstFacts = log.findIndex((s) => /^UPDATE driver_location_day_summary SET facts_version/.test(s));
  const firstDelete = log.findIndex((s) => /^DELETE FROM driver_locations/.test(s));
  ok('the facts were written before the first raw delete', firstFacts >= 0 && firstDelete > firstFacts, { firstFacts, firstDelete });
  eq('the old day\'s raw rows are gone', locs(w.raw, 'drv_ret_a', OLD), 0);
  const row = summaryRow(w.raw, 'drv_ret_a', OLD);
  ok('its summary says complete, with the raw row count it was built from, and what was deleted',
    row.facts_complete_at && row.facts_version === FACTS_VERSION && row.raw_rows === oldRows && row.raw_deleted_rows === oldRows && row.quarantined_rows === 3 && !!row.raw_deleted_at, row);
  eq('the barn times are columns too', [row.barn_left_at, row.barn_returned_at], [stamp(exp.barnLeft), stamp(exp.barnReturned)]);
  const facts = JSON.parse(row.facts_json);
  eq('the stored facts are the fixture\'s', [facts.stops.filter((s) => s.seen).map((s) => s.dwell_min), facts.legs.length, facts.route.id], [[39, 24, 36], 4, 'rte_old']);
  eq('the stored p95 matches the facts', row.p95_speed_mps, facts.speed.p95_mps);

  console.log('-- the summary matches what the app already computes for that day');
  eq('samples (good fixes)', row.samples, app.samples);
  eq('first and last fix', [row.first_sample_at, row.last_sample_at], [app.first_sample_at, app.last_sample_at]);
  eq('moving, stopped and dark seconds', [row.moving_seconds, row.stopped_seconds, row.dark_seconds], [app.moving_seconds, app.stopped_seconds, app.dark_seconds]);
  eq('distance and top speed and average moving speed', [row.distance_m, row.max_speed_mps, row.avg_moving_speed_mps], [app.distance_m, app.max_speed_mps, app.avg_moving_speed_mps]);
  eq('the long stops: same count, same minutes, same evidence', JSON.parse(row.idle_gaps_json).map((g) => [g.from, g.to, g.minutes, g.evidence]),
     app.idle_gaps.map((g) => [g.from, g.to, g.minutes, g.evidence]));
  eq('the dark stretch is kept as the app sees it', JSON.parse(row.dark_gaps_json), app.dark_gaps);
  ok('the stored long stops no longer carry where (no lat, no lng)', !/"(lat|lng)"/.test(row.idle_gaps_json), row.idle_gaps_json);
  eq('the status is FINAL and the day is not practice', [row.status, row.is_practice], ['FINAL', 0]);

  console.log('-- what else went, and what stayed');
  eq('the cached ETA of the old day went, the new one stayed', [count(w.raw, `SELECT COUNT(*) AS n FROM driver_live_eta WHERE id = 'eta_old'`), count(w.raw, `SELECT COUNT(*) AS n FROM driver_live_eta WHERE id = 'eta_new'`)], [0, 1]);
  const ses = w.raw.prepare(`SELECT last_lat, ended_by FROM driver_tracking_sessions WHERE id = ?`).get('trk_drv_ret_a_' + OLD);
  eq('the old closed session stays; only its last position is blanked', [ses.last_lat, ses.ended_by], [null, 'ROUTE_COMPLETE']);
  eq('yesterday\'s session keeps its last position', w.raw.prepare(`SELECT last_lat FROM driver_tracking_sessions WHERE id = ?`).get('trk_drv_ret_a_' + RECENT).last_lat, 34.3);
  eq('pay and hours are untouched', count(w.raw, `SELECT COUNT(*) AS n FROM employee_work`), pay);

  console.log('-- inside 90 days nothing is deleted');
  eq('the day 89 days back keeps every row', locs(w.raw, 'drv_ret_a', EDGE), edgeRows);
  eq('the day 2 days back keeps every row', locs(w.raw, 'drv_ret_a', TWO), twoRows);
  eq('yesterday keeps every row', locs(w.raw, 'drv_ret_a', RECENT), recentRows);
  const edgeSum = summaryRow(w.raw, 'drv_ret_a', EDGE);
  ok('the 89-day day was summarized early and kept (found now, not on day 90)', !!edgeSum.facts_complete_at && edgeSum.raw_deleted_rows === 0 && edgeSum.raw_rows === edgeRows, edgeSum);
  ok('the 2-day-old day was summarized early too', !!summaryRow(w.raw, 'drv_ret_a', TWO).facts_complete_at);
  eq('yesterday was not summarized (it could still be running)', summaryRow(w.raw, 'drv_ret_a', RECENT), undefined);

  console.log('-- a session left open on a day this old is closed as DAY_ROLLED, then the day is summarized and deleted');
  const open = w.raw.prepare(`SELECT ended_at, ended_by FROM driver_tracking_sessions WHERE id = ?`).get('trk_drv_ret_b_' + OLD_OPEN);
  eq('rolled by the rule the screen already uses', [!!open.ended_at, open.ended_by], [true, 'DAY_ROLLED']);
  eq('its rows are gone, its summary stays and is complete', [locs(w.raw, 'drv_ret_b', OLD_OPEN), !!summaryRow(w.raw, 'drv_ret_b', OLD_OPEN).facts_complete_at], [0, true]);
  eq('a day with no route has facts with no route and no stops, still complete', [JSON.parse(summaryRow(w.raw, 'drv_ret_b', OLD_OPEN).facts_json).route, JSON.parse(summaryRow(w.raw, 'drv_ret_b', OLD_OPEN).facts_json).stops.length], [null, 0]);

  console.log('-- one audit row, counts only');
  const a = audits(w.raw);
  eq('one audit row', a.length, 1);
  ok('it carries counts and no position, name or id', a[0].deleted === oldRows + 6 && a[0].driver_days_deleted === 2 && a[0].summaries_built === 4 && !/"lat"|"lng"|ZZ|Zed|drv_/.test(JSON.stringify(a[0])), a[0]);

  console.log('-- re-running changes nothing');
  const snap = snapshot(w.raw);
  const again = await runLocationRetention(w.db, { now: Date.now() });
  eq('the daily guard stops a second run', [again.ran, again.reason], [false, 'RAN_RECENTLY']);
  const forced = await runLocationRetention(w.db, { now: Date.now() + 60000, force: true });
  eq('forced: nothing built, nothing deleted', [forced.summaries_built, forced.deleted, forced.driver_days_deleted, forced.sessions_rolled], [0, 0, 0, 0]);
  const s2 = JSON.parse(snap), s3 = JSON.parse(snapshot(w.raw));
  eq('every row, summary and session is exactly as it was (only the audit log grew)', [s3.locs, s3.sum, s3.ses, s3.eta], [s2.locs, s2.sum, s2.ses, s2.eta]);
  eq('the forced run wrote one more audit row and nothing else', s3.audit, s2.audit + 1);

  console.log('-- a retired day is never written back to zero by a screen that reads it');
  const before = summaryRow(w.raw, 'drv_ret_a', OLD);
  const viewed = await driverDayLocation(w.db, 'drv_ret_a', OLD, { persist: 'ALWAYS' });
  eq('reading the day finds no fixes', viewed.samples, 0);
  eq('and the stored summary is untouched by it', summaryRow(w.raw, 'drv_ret_a', OLD), before);
}

console.log('\n== the DELETE statement itself refuses a day with no complete summary ==');
{
  const w = world();
  w.fullDay('drv_ret_a', OLD, 'rte_old');
  const rows = locs(w.raw, 'drv_ret_a', OLD);
  const gone = await deleteDayRows(w.db, 'drv_ret_a', OLD, { budget: 5000, batchSize: 500, now: Date.now() });
  eq('no summary row at all: nothing deleted', [gone, locs(w.raw, 'drv_ret_a', OLD)], [0, rows]);
  w.raw.prepare(`INSERT INTO driver_location_day_summary (driver_id, delivery_date, computed_at, status) VALUES ('drv_ret_a', ?, ?, 'FINAL')`).run(OLD, new Date().toISOString());
  const gone2 = await deleteDayRows(w.db, 'drv_ret_a', OLD, { budget: 5000, batchSize: 500, now: Date.now() });
  eq('a summary that is not marked complete: nothing deleted', [gone2, locs(w.raw, 'drv_ret_a', OLD)], [0, rows]);
  w.raw.prepare(`UPDATE driver_location_day_summary SET facts_version = ?, facts_complete_at = ? WHERE driver_id = 'drv_ret_a' AND delivery_date = ?`).run(FACTS_VERSION, OLD + 'T00:00:00.000Z', OLD);
  const gone3 = await deleteDayRows(w.db, 'drv_ret_a', OLD, { budget: 5000, batchSize: 500, now: Date.now() });
  eq('rows written after the summary was marked complete are not covered by it: nothing deleted', [gone3, locs(w.raw, 'drv_ret_a', OLD)], [0, rows]);
  w.raw.prepare(`UPDATE driver_location_day_summary SET facts_complete_at = ? WHERE driver_id = 'drv_ret_a' AND delivery_date = ?`).run(new Date().toISOString(), OLD);
  const gone4 = await deleteDayRows(w.db, 'drv_ret_a', OLD, { budget: 5000, batchSize: 500, now: Date.now() });
  eq('a complete summary covering the rows: deleted', [gone4, locs(w.raw, 'drv_ret_a', OLD)], [rows, 0]);
}

console.log('\n== a day that cannot be summarized is kept and flagged, never deleted ==');
{
  const w = world();
  w.fullDay('drv_ret_a', OLD, 'rte_old');
  w.smallDay('drv_ret_c', OLD_FAIL, 7);
  setRetention(w.raw, 90);
  const failOnC = (sql, args) => /FROM driver_tracking_sessions WHERE driver_id = \? AND delivery_date = \?/.test(sql) && args[0] === 'drv_ret_c';
  const now = Date.now();
  const r1 = await runLocationRetention(failing(w.db, failOnC), { now });
  eq('the day that could not be read was not deleted', locs(w.raw, 'drv_ret_c', OLD_FAIL), 7);
  eq('the other day was', locs(w.raw, 'drv_ret_a', OLD), 0);
  eq('it is flagged, and counted', [summaryRow(w.raw, 'drv_ret_c', OLD_FAIL).retention_flag, r1.summaries_failed], ['SUMMARY_FAILED', 1]);
  ok('  with no completion mark', !summaryRow(w.raw, 'drv_ret_c', OLD_FAIL).facts_complete_at);
  const r2 = await runLocationRetention(w.db, { now: now + 3600000, force: true });
  eq('a day flagged within the last 24 hours is left alone, and counted', [r2.flag_waiting, locs(w.raw, 'drv_ret_c', OLD_FAIL)], [1, 7]);
  const r3 = await runLocationRetention(w.db, { now: now + (FLAG_RETRY_HOURS + 1) * 3600000, force: true });
  eq('once the read works and the back-off has passed, it is summarized and deleted', [locs(w.raw, 'drv_ret_c', OLD_FAIL), !!summaryRow(w.raw, 'drv_ret_c', OLD_FAIL).facts_complete_at, summaryRow(w.raw, 'drv_ret_c', OLD_FAIL).retention_flag], [0, true, null]);
  ok('  and the flag count was in the audit row of the failing run', audits(w.raw)[0].summaries_failed === 1, audits(w.raw)[0]);

  console.log('-- a read that quietly returns nothing is a failed day too');
  const w2 = world();
  w2.smallDay('drv_ret_a', OLD, 6);
  setRetention(w2.raw, 90);
  /* The GOOD-fixes read answers "none" (as a swallowed error would), while the table still holds the rows. */
  const emptyReads = { prepare: (sql) => {
    const st = w2.db.prepare(sql);
    if (!/quality = 'GOOD'\s+ORDER BY recorded_at/.test(sql)) return st;
    return { bind: () => ({ all: async () => ({ results: [] }) }) };
  }, batch: (s) => w2.db.batch(s) };
  const r4 = await runLocationRetention(emptyReads, { now });
  eq('samples that read as none while the table has them: kept, flagged', [locs(w2.raw, 'drv_ret_a', OLD), r4.summaries_failed, summaryRow(w2.raw, 'drv_ret_a', OLD).retention_flag], [6, 1, 'SUMMARY_FAILED']);
}

console.log('\n== an open dispute or incident hold keeps the day ==');
{
  const w = world();
  w.fullDay('drv_ret_a', OLD, 'rte_old');
  w.smallDay('drv_ret_b', OLD_HELD, 5);
  w.smallDay('drv_ret_a', OLD_HELD, 4);
  setRetention(w.raw, 90);
  setHolds(w.raw, [{ from: OLD_HELD, to: OLD_HELD, driver_id: 'drv_ret_a', reason: 'incident' }, { from: 'garbage', to: 'x', reason: 'ignored' }]);
  eq('only well-formed holds count', (await locationHolds(w.db)).length, 1);
  const r = await runLocationRetention(w.db, { now: Date.now() });
  eq('the held driver-day keeps every row', locs(w.raw, 'drv_ret_a', OLD_HELD), 4);
  eq('another driver the same day does not', locs(w.raw, 'drv_ret_b', OLD_HELD), 0);
  eq('and the held count says so', r.held, 1);
  ok('the held day was still summarized (the stats are safe), only not deleted', !!summaryRow(w.raw, 'drv_ret_a', OLD_HELD).facts_complete_at && summaryRow(w.raw, 'drv_ret_a', OLD_HELD).raw_deleted_rows === 0);
  setHolds(w.raw, []);
  await runLocationRetention(w.db, { now: Date.now() + 60000, force: true });
  eq('released: the next run deletes it', locs(w.raw, 'drv_ret_a', OLD_HELD), 0);
}

console.log('\n== bounded runs: a small budget stops, says so, and the next run carries on with the same facts ==');
{
  const w = world();
  const exp = w.fullDay('drv_ret_a', OLD, 'rte_old');
  const total = locs(w.raw, 'drv_ret_a', OLD);
  setRetention(w.raw, 90);
  const r1 = await runLocationRetention(w.db, { now: Date.now(), maxRows: 10, batchSize: 4 });
  eq('a run bounded to 10 rows deletes 10 and says more', [r1.deleted, r1.more, locs(w.raw, 'drv_ret_a', OLD)], [10, true, total - 10]);
  const mid = summaryRow(w.raw, 'drv_ret_a', OLD);
  eq('the complete summary was written first, and counts what has gone', [!!mid.facts_complete_at, mid.raw_rows, mid.raw_deleted_rows], [true, total, 10]);
  const r2 = await runLocationRetention(w.db, { now: Date.now() + 1000, maxRows: 10, batchSize: 4 });
  eq('more:true is not held back by the daily guard: the next run continues', [r2.ran, r2.deleted, r2.more], [true, 10, true]);
  const rest = await runLocationRetention(w.db, { now: Date.now() + 2000 });
  eq('the last run finishes the day', [locs(w.raw, 'drv_ret_a', OLD), rest.more], [0, false]);
  const end = summaryRow(w.raw, 'drv_ret_a', OLD);
  eq('the facts are the ones written before any row went', [end.facts_json === mid.facts_json, end.raw_deleted_rows, end.raw_rows], [true, total, total]);

  console.log('-- a row that turns up after deletion began is kept and flagged, and nothing is rebuilt from a half-day');
  const w2 = world();
  w2.fullDay('drv_ret_a', OLD, 'rte_old');
  setRetention(w2.raw, 90);
  await runLocationRetention(w2.db, { now: Date.now(), maxRows: 10, batchSize: 4 });
  const factsBefore = summaryRow(w2.raw, 'drv_ret_a', OLD).facts_json;
  w2.put('drv_ret_a', OLD, 'trk_drv_ret_a_' + OLD, { t: Date.parse(OLD + 'T23:00:00Z'), ...S1, speed: 0 });
  w2.raw.prepare(`UPDATE driver_locations SET created_at = ? WHERE id = (SELECT id FROM driver_locations ORDER BY rowid DESC LIMIT 1)`).run(new Date(Date.now() + 5000).toISOString());
  const rl = await runLocationRetention(w2.db, { now: Date.now() + 10000, force: true });
  ok('the covered rows went, the late row is still there, the day is flagged LATE_ROWS, and the facts were not rebuilt',
    locs(w2.raw, 'drv_ret_a', OLD) === 1 && summaryRow(w2.raw, 'drv_ret_a', OLD).retention_flag === 'LATE_ROWS' && summaryRow(w2.raw, 'drv_ret_a', OLD).facts_json === factsBefore && rl.late_rows >= 1,
    { left: locs(w2.raw, 'drv_ret_a', OLD), flag: summaryRow(w2.raw, 'drv_ret_a', OLD).retention_flag });
}

console.log('\n== the dry run: the same decisions, every write refused, and its counts are the real run\'s ==');
{
  const w = world();
  const exp = w.fullDay('drv_ret_a', OLD, 'rte_old');
  w.smallDay('drv_ret_b', OLD_OPEN, 6, { open: true });
  w.fullDay('drv_ret_a', EDGE, 'rte_edge');
  w.smallDay('drv_ret_a', RECENT, 4);
  /* NOT set: the dry run must work before the owner chooses a period. */
  const snap = snapshot(w.raw);
  const dry = await dryRunLocationRetention(w.db, { days: 90 });
  eq('a dry run changes nothing at all (rows, summaries, sessions, ETAs, audit log)', snapshot(w.raw), snap);
  const totalOld = locs(w.raw, 'drv_ret_a', OLD) + locs(w.raw, 'drv_ret_b', OLD_OPEN);
  eq('it says what it would summarize and delete', [dry.dry_run, dry.ran, dry.rows_to_delete, dry.driver_days_deleted], [true, false, totalOld, 2]);
  eq('  that 3 days need a summary built (two old, one early), one open session would be rolled', [dry.summaries_built, dry.sessions_rolled], [3, 1]);
  eq('  and where the data starts and when the first day becomes eligible', [dry.oldest_raw_date, dry.first_eligible_on, dry.raw_rows_total], [OLD, addDays(OLD, 91), count(w.raw, `SELECT COUNT(*) AS n FROM driver_locations`)]);
  eq('  and that the setting is not yet on', dry.setting, null);
  let refused = null;
  try { await readOnly(w.db).prepare(`DELETE FROM driver_locations`).run(); } catch (e) { refused = String(e.message); }
  ok('the read-only wrapper refuses a delete', /READ_ONLY/.test(refused || ''), refused);
  let refusedBatch = null;
  try { readOnly(w.db).batch([]); } catch (e) { refusedBatch = String(e.message); }
  ok('  and a batch', /READ_ONLY/.test(refusedBatch || ''));

  setRetention(w.raw, 90);
  const real = await runLocationRetention(w.db, { now: Date.now() });
  eq('the real run does exactly what the dry run said', [real.deleted, real.driver_days_deleted, real.summaries_built, real.sessions_rolled], [dry.rows_to_delete, dry.driver_days_deleted, dry.summaries_built, dry.sessions_rolled]);

  console.log('-- the endpoint: counts only, Operator only, no writes');
  const w2 = world();
  w2.fullDay('drv_ret_a', OLD, 'rte_old');
  const env = { HSF_DB: w2.db, HSF_OPERATOR_TOKEN: 'test-admin' };
  const OP = { Authorization: 'Bearer test-admin' };
  const call = async (path, headers = OP) => { const res = await dryRunGet({ request: new Request('https://hsf.test' + path, { headers }), env, params: {} }); return { status: res.status, data: await res.json().catch(() => null) }; };
  const snap2 = snapshot(w2.raw);
  const got = await call('/api/operator/location-retention?days=90');
  eq('answers', [got.status, got.data.dry_run, got.data.rows_to_delete, got.data.setting], [200, true, locs(w2.raw, 'drv_ret_a', OLD), null]);
  eq('and wrote nothing', snapshot(w2.raw), snap2);
  ok('the answer holds counts and dates only', !/"lat"|"lng"|ZZ|Zed|drv_|rte_/.test(JSON.stringify(got.data)), JSON.stringify(got.data).slice(0, 300));
  eq('no token is refused', (await call('/api/operator/location-retention?days=90', {})).status, 401);
  eq('a period under 7 days is refused', (await call('/api/operator/location-retention?days=3')).status, 400);
  eq('a period that is not a number is refused', (await call('/api/operator/location-retention?days=soon')).status, 400);
}

console.log('\n== holds through the settings endpoint: validated, and choosing the period never wipes them ==');
{
  const w = world();
  const env = { HSF_DB: w.db, HSF_OPERATOR_TOKEN: 'test-admin' };
  const OP = { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' };
  const post = async (key, value) => { const res = await settingsPost({ request: new Request('https://hsf.test/api/operator/settings', { method: 'POST', headers: OP, body: JSON.stringify({ key, value }) }), env, params: {} }); return { status: res.status, data: await res.json().catch(() => null) }; };
  const hold = { from: OLD, to: OLD, driver_id: 'drv_ret_a', reason: 'dispute about the load' };
  eq('a hold is accepted', (await post('location_holds', { holds: [hold] })).status, 200);
  eq('a hold with a backwards range is refused', (await post('location_holds', { holds: [{ from: OLD, to: addDays(OLD, -1) }] })).status, 400);
  eq('a hold with no date is refused', (await post('location_holds', { holds: [{ reason: 'x' }] })).status, 400);
  eq('holds must be a list', (await post('location_holds', { holds: 'all' })).status, 400);
  eq('the owner chooses 90 days', (await post('location', { raw_retention_days: 90 })).status, 200);
  eq('and the hold is still there', (await locationHolds(w.db)).map((h) => [h.from, h.to, h.driver_id, h.reason]), [[OLD, OLD, 'drv_ret_a', 'dispute about the load']]);
  const g = await settingsGet({ request: new Request('https://hsf.test/api/operator/settings', { headers: OP }), env, params: {} });
  const gs = (await g.json()).settings;
  eq('the settings read back the period and the holds', [gs.location.raw_retention_days, gs.location_holds.holds.length], [90, 1]);
  eq('clearing the holds works', (await post('location_holds', { holds: [] })).status, 200);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
