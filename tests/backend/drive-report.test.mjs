/* WHAT EACH DRIVE REALLY TOOK, BESIDE THE PLAN AND THE FEE (live-track-1, owner 2026-11-13 night).
 *
 * Owner: "getting how big the delivery fee is for the tracking ... information coming to us that we can make better
 * logistics decisions off of and that we're storing in a great way." What this suite holds, on a real schema in memory:
 *
 *   PER STOP      a completed stop gets the real drive to it (from BARN or the stop before): GPS minutes, moving, stopped,
 *                 miles, time at the stop; the plan's minutes for the same drive and the difference; the driver's taps;
 *                 the quote's road minutes/miles from the barn and the fee charged
 *   ONLY FACTS    a stop not completed is not a row; a stop the truck was never seen at has no GPS numbers (null), never 0
 *   KEPT          after the raw positions are deleted (90 days), the kept facts give the same rows (source STORED)
 *   SPEED STORED  every live position stores its speed and its basis
 *   ENDPOINT      JSON with totals, or CSV; operator only; at most 31 days; read-only
 *
 *   node tests/backend/drive-report.test.mjs     (pure: no server) */
import { freshDb, ins } from './_memory-db.mjs';
import { driveReport, plannedDrives, minutesOfClock, toCsv, reportTotals, REPORT_COLUMNS }
  from '../../functions/_lib/drive-report.mjs';
import { computeDayFacts } from '../../functions/_lib/location-facts.mjs';
import { haversineMetres } from '../../functions/_lib/location.mjs';
import { onRequestGet as reportGet } from '../../functions/api/operator/drive-report.js';
import { onRequestPost as locationPost } from '../../functions/api/driver/location.js';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const near = (l, a, b, tol) => ok(l + '  got=' + a + ' want=' + b + ' (+/-' + tol + ')', a !== null && Math.abs(a - b) <= tol, { got: a, want: b });

console.log('\n== the plan’s minutes for each drive ==');
{
  eq('clock words', [minutesOfClock('8:15 AM'), minutesOfClock('12:25 PM'), minutesOfClock('13:05'), minutesOfClock('12:00 AM')],
    [495, 745, 785, 0]);
  const stops = [
    { stop_id: 's1', load_index: 1, planned_arrival_min: 520, planned_departure_min: 570 },
    { stop_id: 's2', load_index: 1, planned_arrival_min: 595, planned_departure_min: 640 },
    { stop_id: 's3', load_index: 2, planned_arrival_min: 760, planned_departure_min: 800 }];
  const p = plannedDrives(stops, { load_segments: [{ segment: 1, leaves_barn: '8:15 AM' }, { segment: 2, leaves_barn: '12:10 PM' }] });
  eq('first stop of a load: from the planned barn leave; then from the stop before', [p.get('s1'), p.get('s2'), p.get('s3')], [25, 25, 30]);
  eq('no schedule: the first stop has no planned drive, the next still does', [...plannedDrives(stops, null).values()], [null, 25, null]);
}

/* ==================================================================================================================
   A DAY: barn -> S1 (stop 1, 30 min) -> S2 (stop 2, long distance, $30 fee) ; stop 3 never reached
   ================================================================================================================== */
const DATE = '2026-12-05';
const T0 = Date.parse(DATE + 'T14:00:00.000Z');           // 9:00 AM EST at the barn
const BARN = { lat: 34.2000, lng: -84.1000 };
const S1 = { lat: 34.2400, lng: -84.1000 };
const S2 = { lat: 34.2400, lng: -84.0300 };
const S3 = { lat: 34.3000, lng: -84.2000 };
const iso = (ms) => new Date(ms).toISOString();
const lerp = (a, b, f) => ({ lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f });

async function world() {
  const { raw, db } = freshDb();
  const TS = iso(T0 - 86400000);
  raw.prepare(`UPDATE load_points SET latitude = ?, longitude = ?, geocode_status = 'GEOCODED' WHERE is_home_base = 1`).run(BARN.lat, BARN.lng);
  ins(raw, 'drivers', { id: 'drv_dr', display_name: 'ZZ Driveline', phone: '(555) 019-0102', active: 1, created_at: TS, updated_at: TS });
  ins(raw, 'driver_devices', { id: 'dev_dr', driver_id: 'drv_dr', device_token_hash: await sha256Hex('tok_dr'), active: 1, created_at: TS });
  ins(raw, 'routes', { id: 'rte_dr', route_date: DATE, driver_id: 'drv_dr', status: 'APPROVED', version: 1, created_at: TS, updated_at: TS,
    planned_schedule_json: JSON.stringify({ starts_at_barn: '8:45 AM', load_segments: [{ segment: 1, leaves_barn: '9:15 AM' }] }) });
  /* Plan: leave 9:15, S1 9:25-10:00 (10 min drive), S2 10:20 (20 min drive), S3 11:30. */
  const plan = [[565, 600], [620, 665], [690, 720]];
  [['Ann Parker', S1, 'COMPLETE', null, null], ['Bo Reedley', S2, 'COMPLETE', 'FEE_ACCEPTED', 3000], ['Cy Mossman', S3, 'PENDING', null, null]]
    .forEach(([name, p, status, dstate, fee], i) => {
      ins(raw, 'orders', { id: 'ord_dr' + i, canonical_key: 'key_dr' + i, customer_name: name, order_status: 'SCHEDULED',
        address: (100 + i) + ' Invented Drive Rd, Dawsonville, GA 30534', geocode_lat: p.lat, geocode_lng: p.lng,
        distance_state: dstate, distance_fee_cents: fee, created_at: TS, updated_at: TS });
      ins(raw, 'route_stops', { id: 'stp_dr' + i, route_id: 'rte_dr', order_id: 'ord_dr' + i, stop_sequence: i + 1, status,
        load_index: 1, planned_arrival_min: plan[i][0], planned_departure_min: plan[i][1], created_at: TS, updated_at: TS });
    });
  ins(raw, 'order_distance_quotes', { id: 'odq_dr1', order_id: 'ord_dr1', quote_version: 1, address_measured: '101 Invented Drive Rd',
    road_minutes: 52.4, road_miles: 38.6, road_basis: 'REAL_ROAD_DATA', state: 'FEE_ACCEPTED', created_at: TS });
  ins(raw, 'order_distance_quotes', { id: 'odq_dr2', order_id: 'ord_dr1', quote_version: 2, address_measured: '101 Invented Drive Rd',
    road_minutes: 54.0, road_miles: 39.1, road_basis: 'REAL_ROAD_DATA', state: 'FEE_ACCEPTED', created_at: TS });

  /* The truck: barn 9:00-9:20, drive to S1 at 30 mph, 30 min there, drive to S2 with a 4-minute stop on the way. */
  const fixes = [];
  const add = (t, p, speed, acc = 6) => fixes.push({ t, ...p, speed, acc });
  for (let k = 0; k <= 4; k++) add(T0 + k * 5 * 60000, BARN, 0);
  let t = T0 + 20 * 60000;
  const drive = (from, to, mps, pauseAt = null) => {
    const len = haversineMetres(from.lat, from.lng, to.lat, to.lng), dur = (len / mps) * 1000, n = Math.ceil(dur / 10000);
    for (let i = 1; i <= n; i++) {
      const p = i === n ? to : lerp(from, to, i / n);
      add(t + (dur * i) / n, p, mps);
      if (pauseAt !== null && i === pauseAt) {           // 4 minutes still at a light / the gas station
        for (let k = 1; k <= 4; k++) add(t + (dur * i) / n + k * 60000, p, 0);
        t += 4 * 60000;
      }
    }
    t += dur;
    return dur;
  };
  const leg1 = drive(BARN, S1, 13.4);
  const arriveS1 = t;
  for (let k = 1; k <= 30; k++) add(arriveS1 + k * 60000, S1, 0);
  t = arriveS1 + 30 * 60000;
  const leaveS1 = t;
  /* One vague fix on the way (120 m): drawn, never counted. */
  const leg2 = drive(S1, S2, 13.4, 10);
  fixes.splice(fixes.length - 5, 0, { t: leaveS1 + 200000, ...lerp(S1, S2, 0.47), speed: 30, acc: 120 });
  const arriveS2 = t;
  for (let k = 1; k <= 25; k++) add(arriveS2 + k * 60000, S2, 0);
  fixes.sort((a, b) => a.t - b.t);
  ins(raw, 'driver_tracking_sessions', { id: 'trk_dr', driver_id: 'drv_dr', route_id: 'rte_dr', delivery_date: DATE,
    started_at: iso(T0 + 19 * 60000), started_by: 'DEPARTED', provider: 'NATIVE_BACKGROUND', is_practice: 0,
    ended_at: iso(arriveS2 + 26 * 60000), ended_by: 'DAY_CLOSED', created_at: iso(T0), updated_at: iso(T0) });
  fixes.forEach((f, i) => ins(raw, 'driver_locations', { id: 'loc_dr' + i, session_id: 'trk_dr', driver_id: 'drv_dr',
    delivery_date: DATE, recorded_at: iso(f.t), received_at: iso(f.t), created_at: iso(f.t), lat: f.lat, lng: f.lng,
    accuracy_m: f.acc, speed_mps: f.speed, speed_basis: 'DEVICE', source: 'NATIVE_BACKGROUND', quality: 'GOOD' }));
  const ev = (id, stop, type, at) => ins(raw, 'completion_events', { event_id: id, route_stop_id: stop, event_type: type,
    client_created_at: iso(at), server_received_at: iso(at) });
  ev('e1', 'stp_dr0', 'STARTED_DRIVING', T0 + 19 * 60000);
  ev('e2', 'stp_dr0', 'ARRIVED', arriveS1 + 60000);
  ev('e3', 'stp_dr1', 'STARTED_DRIVING', leaveS1 + 30000);
  ev('e4', 'stp_dr1', 'ARRIVED', arriveS2 + 90000);
  return { raw, db, leg1, leg2, arriveS1, leaveS1, arriveS2 };
}

console.log('\n== one day, one row per completed stop ==');
let rawRows = null;
{
  const w = await world();
  const rows = await driveReport(w.db, { from: DATE, to: DATE });
  rawRows = rows;
  eq('two completed stops, two rows (stop 3 was not delivered)', rows.map((r) => r.stop), [1, 2]);
  const [a, b] = rows;
  eq('stop 1 is driven from the barn, stop 2 from stop 1', [a.from, b.from], ['BARN', 'STOP 1']);
  eq('  named by last name and town, never the street', [a.customer, a.town, b.customer], ['Parker', 'Dawsonville', 'Reedley']);
  /* A LEG IS PLACE EDGE TO PLACE EDGE: from the last fix inside the barn's 300 m to the first inside the stop's 200 m. */
  const edge1 = haversineMetres(BARN.lat, BARN.lng, S1.lat, S1.lng) - 300 - 200;
  near('stop 1: GPS drive minutes = the drive between the barn\u2019s edge and the stop\u2019s', a.gps_drive_min, edge1 / 13.4 / 60, 0.4);
  near('  miles: the same stretch', a.gps_miles, edge1 / 1609.344, 0.1);
  near('  30 minutes at the stop', a.gps_dwell_min, 30, 0.5);
  eq('  the plan allowed 10 minutes (9:15 leave, 9:25 arrive)', a.planned_drive_min, 10);
  near('  against the plan', a.drive_vs_plan_min, a.gps_drive_min - 10, 0.01);
  near('  the driver’s own taps', a.tapped_drive_min, (w.arriveS1 + 60000 - (T0 + 19 * 60000)) / 60000, 0.2);
  eq('  a local stop: no quote, no fee', [a.quoted_road_min, a.fee_cents], [null, null]);
  near('stop 2: GPS drive includes the 4-minute stop on the way', b.gps_drive_min, (w.leg2 + 4 * 60000) / 60000, 0.4);
  near('  of which stopped about 4 minutes', b.gps_stopped_min, 4, 0.5);
  near('  moving about the drive itself', b.gps_moving_min, w.leg2 / 60000, 0.4);
  near('  the vague 120 m fix adds no miles', b.gps_miles, (haversineMetres(S1.lat, S1.lng, S2.lat, S2.lng) - 400) / 1609.344, 0.1);
  eq('  the plan allowed 20 minutes', b.planned_drive_min, 20);
  eq('  the NEWEST quote: 54 road minutes, 39.1 mi from the barn', [b.quoted_road_min, b.quoted_road_miles], [54, 39.1]);
  eq('  and the fee charged', [b.distance_state, b.fee_cents], ['FEE_ACCEPTED', 3000]);
  eq('  every leg was fully seen', [a.gps_complete, b.gps_complete], [true, true]);
  eq('  from the raw positions', [a.source, b.source], ['RAW', 'RAW']);
  const tot = reportTotals(rows);
  eq('totals: 2 stops, both with GPS, $30 of fee on 1 long-distance stop', [tot.stops, tot.with_gps, tot.fee_cents, tot.long_distance_stops],
    [2, 2, 3000, 1]);
}

console.log('\n== after the raw positions are deleted: the kept facts give the same rows ==');
{
  const w = await world();
  const samples = w.raw.prepare(`SELECT * FROM driver_locations WHERE driver_id = 'drv_dr' ORDER BY recorded_at`).all();
  const stops = w.raw.prepare(`SELECT s.id, s.order_id, s.stop_sequence, s.load_index, o.geocode_lat AS lat, o.geocode_lng AS lng
    FROM route_stops s JOIN orders o ON o.id = s.order_id WHERE s.route_id = 'rte_dr' ORDER BY s.stop_sequence`).all();
  const facts = computeDayFacts({ samples, barn: BARN, route: { id: 'rte_dr', version: 1 },
    stops: stops.map((s, i) => ({ route_stop_id: s.id, order_id: s.order_id, number: i + 1, load_index: s.load_index, lat: s.lat, lng: s.lng })) }).facts;
  ins(w.raw, 'driver_location_day_summary', { driver_id: 'drv_dr', delivery_date: DATE, computed_at: iso(T0), status: 'FINAL',
    is_practice: 0, sessions: 1, samples: samples.length, facts_json: JSON.stringify(facts), facts_complete_at: iso(T0) });
  w.raw.prepare(`DELETE FROM driver_locations`).run();
  const rows = await driveReport(w.db, { from: DATE, to: DATE });
  eq('source STORED', rows.map((r) => r.source), ['STORED', 'STORED']);
  const pick = (r) => [r.from, r.gps_drive_min, r.gps_miles, r.gps_dwell_min, r.planned_drive_min, r.fee_cents];
  eq('  the same numbers as from the raw positions', rows.map(pick), rawRows.map(pick));
  const coords = JSON.stringify(rows);
  ok('  and no coordinate anywhere in the report', !/34\.2|-84\.|"lat"|"lng"/.test(coords));
}

console.log('\n== no positions at all: the row is there, the GPS numbers are unknown, never 0 ==');
{
  const w = await world();
  w.raw.prepare(`DELETE FROM driver_locations`).run();
  const rows = await driveReport(w.db, { from: DATE, to: DATE });
  eq('two rows, source NONE', rows.map((r) => r.source), ['NONE', 'NONE']);
  eq('  GPS minutes and miles are null', rows.map((r) => [r.gps_drive_min, r.gps_miles]), [[null, null], [null, null]]);
  eq('  the plan and the taps are still there', rows.map((r) => r.planned_drive_min), [10, 20]);
  ok('  taps too', rows.every((r) => r.tapped_drive_min !== null));
}

console.log('\n== every live position stores its speed ==');
{
  const { raw, db } = freshDb();
  const TS = new Date().toISOString(), today = businessToday();
  ins(raw, 'drivers', { id: 'drv_sp', display_name: 'ZZ Speedy', phone: '(555) 019-0103', active: 1, created_at: TS, updated_at: TS });
  ins(raw, 'driver_devices', { id: 'dev_sp', driver_id: 'drv_sp', device_token_hash: await sha256Hex('tok_sp'), active: 1, created_at: TS });
  ins(raw, 'orders', { id: 'ord_sp', canonical_key: 'k_sp', customer_name: 'ZZ Cust', order_status: 'SCHEDULED', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_sp', route_date: today, driver_id: 'drv_sp', status: 'APPROVED', version: 1, created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_sp', route_id: 'rte_sp', order_id: 'ord_sp', stop_sequence: 1, status: 'PENDING', load_index: 1, created_at: TS, updated_at: TS });
  const post = async (body) => (await (await locationPost({ request: new Request('https://x/api/driver/location', { method: 'POST',
    headers: { Authorization: 'Bearer tok_sp', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    env: { HSF_DB: db }, params: {}, waitUntil: () => {} })).json());
  const st = await post({ action: 'START', route_id: 'rte_sp', date: today, provider: 'NATIVE_BACKGROUND' });
  ok('sharing starts', st && st.tracking === true, st);
  const t = Date.now() - 60000;
  const r = await post({ samples: [
    { write_key: 'sp1', recorded_at: iso(t), lat: 34.2, lng: -84.1, accuracy_m: 6, speed_mps: 12.5 },
    { write_key: 'sp2', recorded_at: iso(t + 10000), lat: 34.2011, lng: -84.1, accuracy_m: 6 },
    { write_key: 'sp3', recorded_at: iso(t + 20000), lat: 34.2022, lng: -84.1, accuracy_m: 140 }] });
  eq('three accepted', r && r.accepted, 3);
  const rows = raw.prepare(`SELECT write_key, speed_mps, speed_basis FROM driver_locations ORDER BY recorded_at`).all();
  eq('the phone’s GPS speed, kept as the phone’s', [rows[0].speed_mps, rows[0].speed_basis], [12.5, 'DEVICE']);
  ok('  none from the phone: worked out from the fix before (about 12 m/s)', rows[1].speed_basis === 'COMPUTED' &&
     Math.abs(rows[1].speed_mps - 12.2) < 0.6, rows[1]);
  eq('  a 140 m fix is stored with no speed (never a guess)', [rows[2].speed_mps, rows[2].speed_basis], [null, 'NONE']);
  eq('the next session cadence after a moving fix: every 10 s or 25 m', [r.next_sample && r.next_sample.every_seconds, r.next_sample && r.next_sample.or_metres], [10, 25]);
}

console.log('\n== the endpoint ==');
{
  const w = await world();
  const call = (qs, token = 't') => reportGet({ request: new Request('https://x/api/operator/drive-report' + qs,
    { headers: { Authorization: 'Bearer ' + token } }), env: { HSF_DB: w.db, HSF_OPERATOR_TOKEN: 't' }, params: {}, waitUntil: () => {} });
  const j = await (await call('?from=' + DATE)).json();
  eq('JSON: rows and totals for one day', [j.ok, j.rows && j.rows.length, j.totals && j.totals.stops], [true, 2, 2]);
  const csvRes = await call('?from=' + DATE + '&to=' + DATE + '&format=csv');
  const csv = await csvRes.text();
  eq('CSV header', csv.split('\n')[0], REPORT_COLUMNS.join(','));
  eq('  two data rows', csv.trim().split('\n').length, 3);
  ok('  a spreadsheet download', /text\/csv/.test(csvRes.headers.get('Content-Type') || '') && /hsf-drives-2026-12-05\.csv/.test(csvRes.headers.get('Content-Disposition') || ''));
  eq('a driver’s token is refused', (await call('?from=' + DATE, 'tok_dr')).status >= 400, true);
  eq('more than 31 days is refused', (await call('?from=2026-10-01&to=2026-12-05')).status, 400);
  eq('a bad date is refused', (await call('?from=12/5')).status, 400);
  const before = w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log`).get().n;
  await call('?from=' + DATE);
  eq('read-only: nothing written', w.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log`).get().n, before);
  eq('toCsv quotes a comma', toCsv([{ customer: 'Smith, Jr', date: DATE }]).split('\n')[1].split('"')[1], 'Smith, Jr');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
