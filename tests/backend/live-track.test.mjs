/* LIVE TRACKING, IN NUMBERS (live-track-1, Operator 5.0H.178.0, Driver 4.42.0 / hsf-driver-v119).
 *
 * Owner (Bray), 2026-11-13: "We need full live tracking ... I want to see how fast they're moving and everything. It
 * should be really important that we're getting all the numbers from that." What this suite holds:
 *
 *   CADENCE     driving and closing in: every 10 s or 25 m (owner 11/13 night, "finest in the industry"); parked every
 *               60 s; a 10 s floor on the web page (the iPhone app, build 4, keeps its own 20 s floor); highest accuracy
 *   ACCURACY    a fix worse than 50 m draws the dot but never counts toward speed, miles, moving or stopped time; GPS
 *               speed when the phone gives one, else from consecutive fixes; the live line shows the dot's +/- m
 *   NUMBERS     NOW gets, per truck: speed now (or stopped how long), average moving speed, miles today, the age
 *   STOP TIMES  each stop the truck has been at today: arrived, left, minutes (GPS); the one he is at now counts up;
 *               a stop never visited or with no geocode is not listed
 *   WINDOW      the next stop's TOLD window, and late / early / on time from the live road ETA; with no ETA only "the
 *               window ended N min ago"; nothing at all while he is at the stop, or after the day is finished
 *   REFRESH     NOW asks every 20 s
 *   DRIVER      "Sharing your location with HSF while you deliver" while a real route shares, never in Practice; an
 *               iPhone in the browser is pointed at the HSF Driver app
 *
 *   node tests/backend/live-track.test.mjs     (pure: an in-memory database, no server) */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { windowWords, windowVerdict, liveNumbers, stopTimes, minClock, REFRESH_SECONDS, EARLY_SAY_MINUTES }
  from '../../functions/_lib/live-track.mjs';
import { CADENCE, cadenceFor, haversineMetres, MATH_ACCURACY_M, accurateForMath } from '../../functions/_lib/location.mjs';
import { speedFor, summarizeDay, mph } from '../../functions/_lib/location-activity.mjs';
import { whereTrucks } from '../../functions/_lib/where-trucks.mjs';
import { businessMinutes } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* ==================================================================================================================
   1. THE RULES
   ================================================================================================================== */
console.log('\n== cadence: every 10 s or 25 m while driving, every 60 s parked ==');
{
  eq('driving: every 10 s or 25 m, whichever first', [CADENCE.MOVING.every_seconds, CADENCE.MOVING.or_metres], [10, 25]);
  eq('closing in on a stop: the same', [CADENCE.NEAR_TARGET.every_seconds, CADENCE.NEAR_TARGET.or_metres], [10, 25]);
  eq('parked or at a stop: every 60 s', CADENCE.STATIONARY.every_seconds, 60);
  eq('the floor is 10 s', CADENCE.FLOOR_SECONDS, 10);
  ok('nothing faster than the floor', CADENCE.MOVING.every_seconds >= CADENCE.FLOOR_SECONDS &&
     CADENCE.NEAR_TARGET.every_seconds >= CADENCE.FLOOR_SECONDS);
  eq('a truck at 30 mph is sampled at the driving cadence', cadenceFor({ speed_mps: 13 }).every_seconds, 10);
  eq('a parked truck is not', cadenceFor({ speed_mps: 0 }).mode, 'STATIONARY');
  const web = readFileSync(join(ROOT, 'driver-location.mjs'), 'utf8');
  ok('the web page starts at the server\'s driving cadence before the server answers',
     /let cadence = \{ mode: 'MOVING', every_seconds: 10, or_metres: 25 \}/.test(web));
  ok('  and keeps the 10 s floor', /if \(sinceMs < 10000\) return false;/.test(web));
  ok('  highest accuracy, never a cached fix older than 5 s', /enableHighAccuracy: true, maximumAge: 5000/.test(web));
  const loc = readFileSync(join(ROOT, 'functions/_lib/location.mjs'), 'utf8');
  ok('  the iPhone app\'s own 20 s floor is said, not hidden', /20 s floor/.test(loc));
}

console.log('\n== a fix worse than 50 m draws the dot but never counts ==');
{
  eq('the line is 50 m', MATH_ACCURACY_M, 50);
  ok('8 m counts, 50 m counts, no accuracy counts', accurateForMath({ accuracy_m: 8 }) && accurateForMath({ accuracy_m: 50 }) &&
     accurateForMath({ accuracy_m: null }));
  ok('65 m does not', !accurateForMath({ accuracy_m: 65 }));
  const a = { recorded_at: '2026-12-05T17:00:00.000Z', lat: 34.2, lng: -84.1, accuracy_m: 8 };
  const b = { recorded_at: '2026-12-05T17:00:10.000Z', lat: 34.2012, lng: -84.1, accuracy_m: 8 };
  eq('GPS speed when the phone gives one', speedFor({ ...b, speed_mps: 13.4 }, a).basis, 'DEVICE');
  const c = speedFor(b, a);
  eq('  otherwise from consecutive fixes', c.basis, 'COMPUTED');
  ok('  133 m in 10 s is about 30 mph', Math.abs(mph(c.speed_mps) - 30) <= 1, c);
  eq('a 120 m fix has no speed, even its own', speedFor({ ...b, accuracy_m: 120, speed_mps: 13.4 }, a).basis, 'NONE');
  eq('  and no speed is worked out from it', speedFor(b, { ...a, accuracy_m: 120 }).basis, 'NONE');
  /* A drive of 10 fixes, 10 s apart, ~30 mph; one vague fix 400 m off the road in the middle. */
  const drive = [];
  for (let i = 0; i < 10; i++) drive.push({ recorded_at: new Date(Date.parse(a.recorded_at) + i * 10000).toISOString(),
    lat: 34.2 + i * 0.0012, lng: -84.1, accuracy_m: 8, speed_mps: 13.4 });
  const clean = summarizeDay(drive);
  const vague = summarizeDay([...drive, { recorded_at: new Date(Date.parse(a.recorded_at) + 45000).toISOString(),
    lat: 34.2054, lng: -84.0955, accuracy_m: 140, speed_mps: 40 }]);
  eq('the vague fix adds no miles', vague.distance_m, clean.distance_m);
  eq('  no top speed', vague.max_speed_mps, clean.max_speed_mps);
  eq('  no moving time', vague.moving_seconds, clean.moving_seconds);
  eq('  but it is a fix of the day', [vague.samples, vague.vague_samples], [11, 1]);
  const n = liveNumbers({ summary: clean, motion: { state: 'MOVING', mph: 30 }, seen: { live: true, age_seconds: 4 }, accuracy_m: 7.6 });
  eq('the live line says how accurate the dot is', n.accuracy_m, 8);
  ok('  "\u00b18 m"', / \u00b7 \u00b18 m$/.test(n.says), n);
  ok('  never on a phone that is not live', !/\u00b1/.test(liveNumbers({ summary: clean, motion: null, seen: { live: false }, accuracy_m: 8 }).says || ''));
}

console.log('\n== the told window in words ==');
{
  eq('morning', windowWords({ start_min: 600, end_min: 690 }), '10:00 – 11:30 AM');
  eq('across noon', windowWords({ start_min: 660, end_min: 810 }), '11:00 AM – 1:30 PM');
  eq('no window, no words', windowWords(null), null);
  eq('minutes to a clock', minClock(13 * 60 + 5), '1:05 PM');
}

console.log('\n== on time for the told window? ==');
{
  const W = { start_min: 600, end_min: 690 };   // 10:00 - 11:30
  const late = windowVerdict({ window: W, etaMin: 702 });
  eq('ETA 11:42 for 10-11:30: late', late && late.code, 'LATE');
  eq('  by 12 min', late && late.minutes, 12);
  ok('  in words', late && /^About 12 min late for 10:00 – 11:30 AM$/.test(late.says), late);
  eq('ETA 10:40: on time', (windowVerdict({ window: W, etaMin: 640 }) || {}).code, 'ON_TIME');
  eq('ETA 9:55, just before it opens: on time (not worth saying early)', (windowVerdict({ window: W, etaMin: 595 }) || {}).code, 'ON_TIME');
  const early = windowVerdict({ window: W, etaMin: 600 - EARLY_SAY_MINUTES - 15 });
  eq('ETA 9:30: early', early && early.code, 'EARLY');
  ok('  says when the window opens', early && /window opens 10:00 AM/.test(early.says), early);
  const over = windowVerdict({ window: W, etaMin: null, nowMin: 700 });
  eq('no road ETA, 11:40 now: the window has ended', over && over.code, 'LATE');
  eq('  basis is the clock, not an ETA', over && over.basis, 'WINDOW_ENDED');
  eq('no road ETA, window still open: nothing is guessed', windowVerdict({ window: W, etaMin: null, nowMin: 650 }), null);
  eq('at the stop already: nothing to predict', windowVerdict({ window: W, etaMin: 702, atStop: true }), null);
  eq('no told window: nothing', windowVerdict({ window: null, etaMin: 702 }), null);
}

console.log('\n== the numbers at a glance ==');
{
  const summary = { samples: 120, distance_m: 68000, avg_moving_speed_mps: 13.9, max_speed_mps: 24.6,
    moving_seconds: 4900, stopped_seconds: 3600 };
  const moving = liveNumbers({ summary, motion: { state: 'MOVING', mph: 34 }, seen: { live: true, age_seconds: 12 } });
  eq('speed now', moving.mph_now, 34);
  eq('average moving speed', moving.avg_moving_mph, 31);
  eq('miles today', moving.miles_today, 42.3);
  eq('top speed', moving.top_mph, 55);
  eq('age of the position', moving.age_seconds, 12);
  eq('  one line', moving.says, '34 mph now · avg 31 mph moving · 42.3 mi today');
  const parked = liveNumbers({ summary, motion: { state: 'STOPPED', mph: 0, seconds: 720, says: 'Stopped 12 min' },
    seen: { live: true, age_seconds: 30 } });
  eq('parked: stopped how long, first', parked.says.split(' · ')[0], 'Stopped 12 min');
  eq('  speed now is 0', parked.mph_now, 0);
  const stale = liveNumbers({ summary, motion: { state: 'MOVING', mph: 40 }, seen: { live: false, age_seconds: 1500 } });
  eq('a stale phone has no "now" speed', stale.mph_now, null);
  ok('  but the day\'s numbers stand', /^avg 31 mph moving · 42\.3 mi today$/.test(stale.says), stale);
  eq('no fixes today: nothing to say', liveNumbers({ summary: { samples: 0, distance_m: 0 }, motion: null, seen: null }).says, null);
}

/* ==================================================================================================================
   2. ONE TRUCK ON A REAL SCHEMA: barn -> stop 1 (30 min) -> driving to stop 2, told 1:00 - 1:30 PM
   ================================================================================================================== */
const DATE = '2026-12-05';
/* 1:05 PM in Georgia on DATE (EST, UTC-5). */
const NOW = Date.parse(DATE + 'T18:05:00.000Z');
const BARN = { lat: 34.2000, lng: -84.1000 };
const S1 = { lat: 34.2400, lng: -84.1000 };
const S2 = { lat: 34.2400, lng: -84.0300 };
const S3 = { lat: 34.3000, lng: -84.2000 };    // never visited
const iso = (ms) => new Date(ms).toISOString();
const lerp = (a, b, f) => ({ lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f });

function world({ closed = false } = {}) {
  const { raw, db } = freshDb();
  const TS = iso(NOW - 6 * 3600000);
  raw.prepare(`UPDATE load_points SET latitude = ?, longitude = ?, geocode_status = 'GEOCODED' WHERE is_home_base = 1`).run(BARN.lat, BARN.lng);
  ins(raw, 'drivers', { id: 'drv_lt', display_name: 'ZZ Livetrack', phone: '(555) 019-0101', active: 1, created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_lt', route_date: DATE, driver_id: 'drv_lt', status: 'APPROVED', version: 1, created_at: TS, updated_at: TS });
  const stops = [['Ann Parker', S1, 'COMPLETE'], ['Bo Reedley', S2, 'PENDING'], ['Cy Mossman', S3, 'PENDING']];
  stops.forEach(([name, p, status], i) => {
    ins(raw, 'orders', { id: 'ord_lt' + i, canonical_key: 'key_lt' + i, customer_name: name, order_status: 'SCHEDULED',
      address: (100 + i) + ' Invented Track Rd, Cumming, GA 30040', geocode_lat: p.lat, geocode_lng: p.lng, created_at: TS, updated_at: TS });
    ins(raw, 'route_stops', { id: 'stp_lt' + i, route_id: 'rte_lt', order_id: 'ord_lt' + i, stop_sequence: i + 1, status,
      load_index: 1, planned_arrival_min: 600 + i * 90, created_at: TS, updated_at: TS });
  });
  /* Stop 2 was told 1:00 - 1:30 PM in the day-before text. */
  ins(raw, 'customer_message_snapshots', { communication_id: 'com_lt1', order_id: 'ord_lt1', route_stop_id: 'stp_lt1',
    route_id: 'rte_lt', route_version: 1, driver_id: 'drv_lt', delivery_date: DATE, range_start_min: 780, range_end_min: 810,
    sent_at: iso(NOW - 20 * 3600000), created_at: iso(NOW - 20 * 3600000) });

  /* The day: at the barn 12:05-12:25, drive to S1 (20 s fixes, ~30 mph), park 30 min, drive toward S2 until now. */
  /* 12:05 PM: 20 min at the barn, ~5.5 min to S1, 30 min there, then 4 of the ~8 min to S2 by 1:05 PM. */
  const T0 = NOW - 60 * 60000;
  const fixes = [];
  const add = (t, p, speed) => fixes.push({ t, ...p, speed });
  for (let k = 0; k <= 4; k++) add(T0 + k * 5 * 60000, BARN, 0);
  let t = T0 + 20 * 60000;
  const drive = (from, to, mps, untilMs = Infinity) => {
    const len = haversineMetres(from.lat, from.lng, to.lat, to.lng), dur = (len / mps) * 1000, n = Math.ceil(dur / 20000);
    for (let i = 1; i <= n; i++) { const at = t + (dur * i) / n; if (at > untilMs) break; add(at, i === n ? to : lerp(from, to, i / n), mps); }
    t += dur;
  };
  drive(BARN, S1, 13.4);
  const arriveS1 = t;
  for (let k = 1; k <= 10; k++) add(arriveS1 + k * 180000, S1, 0);   // a fix every 3 min, 30 min
  t = arriveS1 + 30 * 60000;
  const leaveS1 = t;
  drive(S1, S2, 13.4, NOW - 10000);                                   // still driving; the last fix 10 s or more ago

  const sid = 'trk_lt';
  ins(raw, 'driver_tracking_sessions', { id: sid, driver_id: 'drv_lt', route_id: 'rte_lt', delivery_date: DATE,
    started_at: iso(T0 + 19 * 60000), started_by: 'DEPARTED', provider: 'NATIVE_BACKGROUND', is_practice: 0,
    ended_at: closed ? iso(NOW - 60000) : null, ended_by: closed ? 'DAY_CLOSED' : null,
    created_at: iso(T0), updated_at: iso(NOW) });
  fixes.forEach((f, i) => ins(raw, 'driver_locations', { id: 'loc_lt' + i, session_id: sid, driver_id: 'drv_lt', delivery_date: DATE,
    recorded_at: iso(f.t), received_at: iso(f.t), created_at: iso(f.t), lat: f.lat, lng: f.lng, accuracy_m: 8,
    speed_mps: f.speed, speed_basis: 'DEVICE', source: 'NATIVE_BACKGROUND', quality: 'GOOD' }));

  ins(raw, 'route_departures', { id: 'dep_lt', route_id: 'rte_lt', driver_id: 'drv_lt', delivery_date: DATE,
    departed_at: iso(T0 + 20 * 60000), created_at: iso(T0), updated_at: iso(T0) });
  const ev = (id, stop, type, at) => ins(raw, 'completion_events', { event_id: id, route_stop_id: stop, event_type: type,
    client_created_at: iso(at), server_received_at: iso(at) });
  ev('ev_lt1', 'stp_lt0', 'ARRIVED', arriveS1 + 30000);
  ev('ev_lt2', 'stp_lt0', 'COMPLETE', leaveS1 - 60000);
  ev('ev_lt3', 'stp_lt1', 'STARTED_DRIVING', leaveS1 + 20000);
  if (closed) ins(raw, 'route_day_close', { route_id: 'rte_lt', driver_id: 'drv_lt', delivery_date: DATE,
    closed_at: iso(NOW - 60000), received_at: iso(NOW - 60000), closed_by: 'DRIVER', created_at: iso(NOW - 60000) });
  return { raw, db, arriveS1, leaveS1 };
}

console.log('\n== one truck, mid-route: the numbers Lyle sees ==');
{
  const { db, arriveS1, leaveS1 } = world();
  /* The live road ETA, as where-trucks.js hands it over: stop 2 at 1:42 PM. */
  const etaIso = iso(NOW + 37 * 60000);
  let etaAsked = 0;
  const drivers = await whereTrucks(db, DATE, { now: NOW, liveEtaFor: async () => { etaAsked++; return { arrives: '1:42 PM', basis: 'ROUTES', eta_iso: etaIso }; } });
  eq('one truck', drivers.length, 1);
  const d = drivers[0] || {};
  eq('he is live', d.seen && d.seen.state, 'LIVE');
  eq('driving to stop 2, from his own taps', d.activity && d.activity.code, 'DRIVING_TO_STOP');
  ok('the live block is there', !!d.live, d);
  const l = d.live || {};
  ok('speed now about 30 mph', l.mph_now >= 29 && l.mph_now <= 31, l);
  ok('average moving speed about 30 mph', l.avg_moving_mph >= 28 && l.avg_moving_mph <= 31, l);
  ok('miles today is the barn-to-S1 drive plus the part of the S1-S2 drive so far', l.miles_today > 2.5 && l.miles_today < 8, l);
  ok('the position is seconds old', l.age_seconds !== null && l.age_seconds < 60, l);
  ok('one line for the row', /mph now · avg \d+ mph moving · [\d.]+ mi today · ±8 m$/.test(l.says || ''), l);
  eq('  the dot\u2019s accuracy', l.accuracy_m, 8);

  const st = d.stop_times || [];
  eq('time at each stop: one stop visited so far', st.length, 1);
  const s1 = st[0] || {};
  eq('  stop 1', s1.n, 1);
  eq('  named by the last name only', s1.name, 'Parker');
  ok('  about 30 minutes there', s1.dwell_min >= 29 && s1.dwell_min <= 31, s1);
  ok('  arrived within 20 s of the real arrival', Math.abs(Date.parse(s1.arrive_at) - arriveS1) <= 20000, { got: s1.arrive_at, want: iso(arriveS1) });
  ok('  left within 20 s of the real leave', Math.abs(Date.parse(s1.leave_at) - leaveS1) <= 20000, { got: s1.leave_at, want: iso(leaveS1) });
  eq('  he is not there now', s1.here_now, false);
  ok('  in words', /^Stop 1 · Parker: \d+ min \(\d+:\d\d [AP]M – \d+:\d\d [AP]M\)$/.test(s1.says || ''), s1);
  ok('the barn is not a stop, and stop 3 (never visited) is not listed', st.every((x) => x.n === 1));

  const n = d.next || {};
  eq('next is stop 2', n.stop_number, 2);
  eq('  with the window the customer was told', n.window, { start_min: 780, end_min: 810 });
  eq('  in words', n.window_says, '1:00 – 1:30 PM');
  eq('  the road ETA was asked for', etaAsked, 1);
  eq('  ETA 1:42 for 1:00 - 1:30: late', n.verdict && n.verdict.code, 'LATE');
  eq('  by 12 min', n.verdict && n.verdict.minutes, 12);
  eq('  the ETA is still shown as it was', n.eta, '1:42 PM');
}

console.log('\n== no road ETA: only what the clock says ==');
{
  const { db } = world();
  const d = (await whereTrucks(db, DATE, { now: NOW, liveEtaFor: null }))[0] || {};
  eq('window 1:00 - 1:30 still open at 1:05, no ETA: nothing is guessed', d.next && d.next.verdict, null);
  const later = Date.parse(DATE + 'T18:50:00.000Z');   // 1:50 PM
  const d2 = (await whereTrucks(db, DATE, { now: later, liveEtaFor: null }))[0] || {};
  eq('at 1:50, the window ended', d2.next && d2.next.verdict && d2.next.verdict.code, 'LATE');
  eq('  20 min ago', d2.next && d2.next.verdict && d2.next.verdict.minutes, 20);
  eq('  said as the clock, not an ETA', d2.next && d2.next.verdict && d2.next.verdict.basis, 'WINDOW_ENDED');
  ok('a stale phone has no "now" speed', d2.live && d2.live.mph_now === null, d2.live);
}

console.log('\n== at a stop now: the minutes count up ==');
{
  const { raw, db, arriveS1 } = world();
  /* Rewind: it is 20 minutes after he got to stop 1, and he has not finished it. */
  const at = arriveS1 + 20 * 60000 + 30000;
  raw.prepare(`DELETE FROM driver_locations WHERE recorded_at > ?`).run(iso(at - 30000));
  raw.prepare(`DELETE FROM completion_events WHERE event_type <> 'ARRIVED'`).run();
  raw.prepare(`UPDATE route_stops SET status = 'PENDING' WHERE id = 'stp_lt0'`).run();
  const d = (await whereTrucks(db, DATE, { now: at, liveEtaFor: async () => ({ arrives: 'x', basis: 'ROUTES', eta_iso: iso(at) }) }))[0] || {};
  eq('at stop 1', d.activity && d.activity.code, 'AT_STOP');
  const s1 = (d.stop_times || [])[0] || {};
  eq('  he is there now', s1.here_now, true);
  ok('  20 min so far', s1.dwell_min >= 19 && s1.dwell_min <= 21, s1);
  ok('  in words', /^Stop 1 · Parker: here \d+ min so far \(since \d+:\d\d [AP]M\)$/.test(s1.says || ''), s1);
  eq('  no leave time yet', s1.leave, null);
  eq('no window verdict while he is at the stop', d.next && d.next.verdict, null);
  ok('  parked: speed now 0', d.live && d.live.mph_now === 0, d.live);
}

console.log('\n== FINISH DAY: the day\'s numbers stay, nothing is "now" ==');
{
  const { db } = world({ closed: true });
  const d = (await whereTrucks(db, DATE, { now: NOW, liveEtaFor: null }))[0] || {};
  eq('finished', d.seen && d.seen.state, 'FINISHED');
  eq('no speed now', d.live && d.live.mph_now, null);
  ok('miles today kept', d.live && d.live.miles_today > 2.5, d.live);
  eq('no window verdict after the day is finished', d.next ? d.next.verdict : null, null);
}

/* ==================================================================================================================
   3. THE SCREENS
   ================================================================================================================== */
console.log('\n== NOW asks every 20 s; the Operator draws it ==');
{
  eq('refresh every 20 s', REFRESH_SECONDS, 20);
  const ep = readFileSync(join(ROOT, 'functions/api/operator/where-trucks.js'), 'utf8');
  ok('where-trucks answers refresh_seconds from live-track.mjs', /refresh_seconds: REFRESH_SECONDS/.test(ep) && /from '..\/..\/_lib\/live-track.mjs'/.test(ep));
  ok('  and hands the road ETA\'s instant over for the verdict', /eta_iso: e\.eta_iso/.test(ep));
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('the row shows the live numbers and the verdict', /nowLiveHtml\(d\) \+ nowVerdictHtml\(d\.next\)/.test(op));
  ok('the driver page shows the told window', /window ' \+ esc\(d\.next\.window_says\)/.test(op));
  ok('his day shows the time at each stop', /nowStopTimesHtml\(d\) \+/.test(op) && /Time at each stop/.test(op));
  ok('Operator 5.0H.181.0 (live-track-1 was 5.0H.178.0)', /OPERATOR_BUILD = 'Operator 5\.0H\.181\.0'/.test(op));
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  const block = (css.match(/\.trk-live \{[^}]*\}/) || [''])[0];
  ok('Operator CSS for the line is rem, never px (large text)', block && !/\dpx/.test(block), block);
}

console.log('\n== the driver is told, every screen, while it shares ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('"Sharing your location with HSF while you deliver"', /Sharing your location with HSF while you deliver/.test(app));
  ok('  drawn above every screen', /main\.innerHTML = locationLiveLineHtml\(\{ noLiveLine: !!view\.noLiveLine \}\) \+ \(view\.html \|\| ''\);/.test(app));
  const fn = (app.match(/function locationLiveLineHtml\(opts\) \{[\s\S]*?\n  \}/) || [''])[0];
  ok('  never in Practice', /if \(practiceState\.active\) return '';/.test(fn));
  ok('  only while sharing (the location guard aside)', /if \(!st \|\| !st\.sharing \|\| \(opts && opts\.noLiveLine\)\) return guard;/.test(fn));
  /* weekend-1 gate 11/14: the arrival-time page before a time is in leaves out only the green line (the map button and
     the minutes must fit without scrolling); the guard (LOCATION OFF, the ask) is still drawn there. */
  ok('  left out only on the arrival-time page before a time is in, and the guard still drawn', /noLiveLine: !told,/.test(app) &&
     /noLiveLine: !!body\.noLiveLine,/.test(app) && (app.match(/noLiveLine/g) || []).length === 6);
  ok('  an iPhone in the browser is pointed at the HSF Driver app', /locIphoneWeb\(st\)/.test(fn) && /function locIphoneWeb[\s\S]{0,200}WEB_FOREGROUND[\s\S]{0,120}iPhone/.test(app) &&
     /apps\.apple\.com\/us\/app\/high-school-firewood-driver\/id6820266248/.test(app));
  ok('Driver 4.44.0 (live-track-1 was 4.42.0)', /var APP_BUILD = 'Driver build 4\.44\.0'/.test(app));
  ok('hsf-driver-v121 (live-track-1 was v119)', /self\.HSF_CACHE = 'hsf-driver-v121'/.test(readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')) &&
     /Driver build 4\.44\.0 \/ hsf-driver-v121/.test(readFileSync(join(ROOT, 'service-worker.js'), 'utf8')));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
