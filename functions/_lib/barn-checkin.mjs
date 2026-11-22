/* AT THE BARN, AND WHERE THE PHONE WAS (barn-checkin-1, owner Bray, Sun 2026-11-22).
 *
 * "These guys need to login when they get to the barn." On 11/22 Milo tapped LOAD STARTED and the wood 2 seconds apart
 * at 9:13 AM while still driving in (he got to the barn after 10:00), and Desmond tapped both 3 seconds apart at 8:07 with
 * his phone offline and no GPS until 9:25. HSF filed both taps as barn arrivals and as loading time.
 *
 * WHAT THIS MODULE ANSWERS, and nothing else does:
 *
 *   judgeTap        where the phone was when a barn tap was made: ON_SITE, OFF_SITE, NO_LOCATION (no believable fix
 *                   within 10 minutes of the tap) or BARN_NOT_MAPPED (HSF has no coordinates to measure against). The fix
 *                   is the one the tap carried, else the nearest shared fix (driver_locations) within 10 minutes.
 *   recordCheckin   the driver's "I'm at the barn" tap: a BARN_ARRIVAL in shift_events (evidence CHECKIN:TAP) with that
 *                   judgement beside it.
 *   geofenceArrival the phone's own fixes entering the barn before the truck first left: a BARN_ARRIVAL from the server
 *                   (evidence GEOFENCE:ENTER). Only from sharing that started before leaving (a check-in or the driver
 *                   himself), never from sharing that started BECAUSE he left.
 *   loadFlags       a load's honesty flags: the stored OFF_SITE / NO_LOCATION of its barn taps, and IMPLAUSIBLE_GAP when
 *                   LOAD STARTED to LOAD READY (else to GO) took under two minutes.
 *   barnDay         per driver for a day: told barn time, check-in, honest arrival, minutes late, load minutes, flags.
 *
 * WHAT IT NEVER DOES: refuse a tap. Every load event is accepted exactly as before; the judgement and the flags are kept
 * beside it. A flagged load is never learned from, and an OFF_SITE tap is never a barn arrival (shift-evidence.mjs), but
 * the driver is never stopped from loading.
 *
 * WHY WOOD_LOADED IS NOT THE "LOADED" END OF THE GAP. The app asks which wood is on the truck on its own screen the moment
 * the load opens (app.js Screens.load: "WHICH WOOD FIRST"), so LOAD STARTED and WOOD LOADED a few seconds apart is the app
 * working as built, on every load. The end of loading is LOAD READY (LOAD_CONFIRMED), else GO (LEFT_BARN). */

import { haversineMetres } from './location.mjs';
import { BARN_VISIT_RADIUS_M } from './location-facts.mjs';
import { businessDate, businessClock } from './business-date.mjs';
import { plausibleClientTime } from './client-time.mjs';
import { selectIn } from './db.mjs';
import { shiftEventStatement, factsStatement, barnArrivalOf } from './shift-evidence.mjs';
import { withToldBarnTimes } from './told-barn-time.mjs';
import { barnLateness } from './barn-on-time.mjs';
import { loadEventRouteSql, loadEventDaySql } from './day-association.mjs';
import { GO_INFERRED_LOAD_NOTE } from './onboard-inventory.mjs';

/* The barn is a property, not a point (location-facts.mjs uses the same 300 m for its barn visits). */
export const BARN_RADIUS_M = BARN_VISIT_RADIUS_M;
/* A fix this vague says nothing about which property the phone is on. */
export const MAX_USABLE_ACCURACY_M = 1000;
/* How much of a fix's stated error is given the benefit of the doubt. */
export const ACCURACY_ALLOWANCE_CAP_M = 200;
/* A fix further than this from the tap in time is not evidence about the tap. */
export const FIX_WINDOW_MIN = 10;
/* LOAD STARTED to LOAD READY (or GO) faster than this is not a load. */
export const IMPLAUSIBLE_GAP_SECONDS = 120;
/* A geofence arrival needs a fix good enough to place the truck on the property. */
export const GEOFENCE_MAX_ACCURACY_M = 100;

export const VERDICTS = ['ON_SITE', 'OFF_SITE', 'NO_LOCATION', 'BARN_NOT_MAPPED'];
export const FLAGS = ['OFF_SITE', 'NO_LOCATION', 'IMPLAUSIBLE_GAP'];
/* The taps that say "I am at the barn loading". Each is judged against where the phone was. */
export const BARN_TAP_EVENTS = ['LOAD_STARTED', 'WOOD_LOADED', 'LOAD_COUNTED', 'LOAD_CONFIRMED'];
/* The taps the started-to-done gap is measured between. */
export const GAP_EVENTS = ['LOAD_STARTED', 'LOAD_CONFIRMED', 'LEFT_BARN'];
/* Sharing that began because the truck left cannot see it arrive. */
const LEAVING_STARTS = ['DEPARTED', 'LOAD_LEFT_BARN', 'AUTO_LEFT_BARN'];

export const CHECKIN_EVIDENCE = 'CHECKIN:TAP';
export const GEOFENCE_EVIDENCE = 'GEOFENCE:ENTER';

const ms = (x) => { const t = Date.parse(String(x || '')); return Number.isFinite(t) ? t : null; };
const iso = (t) => (t === null || t === undefined ? null : new Date(t).toISOString());
const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const clock = (at) => (at ? businessClock(Date.parse(at)) : null);
const minutesBetween = (a, b) => {
  const x = ms(a), y = ms(b);
  if (x === null || y === null || y < x) return null;
  return Math.round(((y - x) / 60000) * 10) / 10;
};

/* ------------------------------------------------------------------ WHERE THE PHONE WAS */

/* A fix the phone sent with the tap: { lat, lng, accuracy_m, at }. Null when it is not a position. */
export function fixFromBody(p, tapAt = null) {
  if (!p || typeof p !== 'object') return null;
  const lat = num(p.lat), lng = num(p.lng);
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  const acc = num(p.accuracy_m !== undefined ? p.accuracy_m : p.accuracy);
  const at = ms(p.at) !== null ? iso(ms(p.at)) : (tapAt || null);
  return { lat, lng, accuracy_m: acc !== null && acc >= 0 ? acc : null, at, source: 'TAP' };
}

/* The places that count as "at the barn" for this driver that day: every active barn with coordinates, and any reload
   point chosen for him that day. */
export async function barnPointsFor(db, { driverId = null, date = null } = {}) {
  try {
    const { results = [] } = await db.prepare(
      `SELECT id, label, latitude, longitude FROM load_points
        WHERE active = 1 AND latitude IS NOT NULL AND longitude IS NOT NULL
          AND (is_home_base = 1 OR kind = 'BARN'
               OR id IN (SELECT load_point_id FROM reload_point_choices
                          WHERE driver_id = ? AND delivery_date = ? AND cleared_at IS NULL))`
    ).bind(driverId, date).all();
    return results.map((r) => ({ id: r.id, label: r.label, lat: Number(r.latitude), lng: Number(r.longitude) }))
      .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  } catch { return []; }
}

/* The shared fix (driver_locations, GOOD only) nearest the tap in time, within FIX_WINDOW_MIN either side. */
export async function sharedFixNear(db, { driverId, date, atIso, windowMin = FIX_WINDOW_MIN }) {
  const t = ms(atIso);
  if (!driverId || t === null) return null;
  const lo = iso(t - windowMin * 60000), hi = iso(t + windowMin * 60000);
  try {
    const { results = [] } = await db.prepare(
      `SELECT lat, lng, accuracy_m, recorded_at FROM driver_locations
        WHERE driver_id = ? AND quality = 'GOOD' AND recorded_at >= ? AND recorded_at <= ?
          ${date ? 'AND delivery_date = ?' : ''}
        ORDER BY recorded_at ASC LIMIT 400`
    ).bind(driverId, lo, hi, ...(date ? [date] : [])).all();
    let best = null;
    for (const r of results) {
      const d = Math.abs(ms(r.recorded_at) - t);
      if (best === null || d < best.d) best = { d, r };
    }
    if (!best) return null;
    return { lat: Number(best.r.lat), lng: Number(best.r.lng), accuracy_m: num(best.r.accuracy_m), at: best.r.recorded_at,
      source: 'SHARED' };
  } catch { return null; }
}

/* ON_SITE when the fix, given up to ACCURACY_ALLOWANCE_CAP_M of its own stated error, is within BARN_RADIUS_M of a point. */
export function judgeFix(fix, points) {
  if (!points || !points.length) return { verdict: 'BARN_NOT_MAPPED', distance_m: null, fix: fix || null };
  if (!fix) return { verdict: 'NO_LOCATION', distance_m: null, fix: null, why: 'NO_FIX' };
  const acc = num(fix.accuracy_m);
  let d = null;
  for (const p of points) {
    const m = haversineMetres(fix.lat, fix.lng, p.lat, p.lng);
    if (d === null || m < d) d = m;
  }
  d = Math.round(d);
  if (acc !== null && acc > MAX_USABLE_ACCURACY_M) return { verdict: 'NO_LOCATION', distance_m: d, fix, why: 'TOO_VAGUE' };
  const allowance = Math.min(acc === null ? 0 : acc, ACCURACY_ALLOWANCE_CAP_M);
  return { verdict: d <= BARN_RADIUS_M + allowance ? 'ON_SITE' : 'OFF_SITE', distance_m: d, fix };
}

/* One barn tap, judged. `tapAt` is the tap's believed instant; `bodyPosition` is what the phone sent with it, if anything. */
export async function judgeTap(db, { driverId, date, tapAt, bodyPosition = null, points = null }) {
  const pts = points || await barnPointsFor(db, { driverId, date });
  const t = ms(tapAt);
  let tapFix = fixFromBody(bodyPosition, tapAt);
  if (tapFix && t !== null && ms(tapFix.at) !== null && Math.abs(ms(tapFix.at) - t) > FIX_WINDOW_MIN * 60000) tapFix = null;
  const shared = await sharedFixNear(db, { driverId, date, atIso: tapAt });
  const gap = (f) => (f && t !== null && ms(f.at) !== null ? Math.abs(ms(f.at) - t) : Infinity);
  const fix = tapFix && shared ? (gap(shared) < gap(tapFix) ? shared : tapFix) : (tapFix || shared);
  return judgeFix(fix, pts);
}

export function flagsOfVerdict(verdict) {
  return verdict === 'OFF_SITE' ? ['OFF_SITE'] : verdict === 'NO_LOCATION' ? ['NO_LOCATION'] : [];
}

/* The columns a judgement is stored as (shift_events and route_load_events, migration 0128). */
export function locationColumns(j) {
  const f = (j && j.fix) || null;
  return {
    lat: f ? f.lat : null, lng: f ? f.lng : null, accuracy_m: f ? num(f.accuracy_m) : null,
    fix_at: f ? f.at || null : null, fix_source: f ? f.source || null : null,
    barn_distance_m: j && j.distance_m !== undefined ? j.distance_m : null,
    location_verdict: j ? j.verdict || null : null
  };
}

/* ------------------------------------------------------------------ THE LOAD'S FLAGS */

const splitFlags = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
export const joinFlags = (list) => {
  const u = [...new Set((list || []).filter(Boolean))];
  return u.length ? u.join(',') : null;
};
const atOf = (e) => ms(e.at !== undefined ? e.at : e.created_at);

/* LOAD STARTED to its end (LOAD READY, else GO) in seconds, when both are there and the start is a real tap. */
export function startToDoneSeconds(evs) {
  const list = (evs || []).filter((e) => atOf(e) !== null).sort((a, b) => atOf(a) - atOf(b));
  const start = list.find((e) => e.event === 'LOAD_STARTED' && String(e.note || '') !== GO_INFERRED_LOAD_NOTE);
  const done = list.find((e) => e.event === 'LOAD_CONFIRMED') || list.find((e) => e.event === 'LEFT_BARN');
  if (!start || !done) return null;
  const s = (atOf(done) - atOf(start)) / 1000;
  return s >= 0 ? Math.round(s) : null;
}

/* Every flag on one load's events: what each barn tap stored, plus IMPLAUSIBLE_GAP from the times themselves (so a tap
   flushed out of order is still caught). */
export function loadFlags(evs) {
  const out = [];
  for (const e of evs || []) for (const f of splitFlags(e.honesty_flags)) out.push(f);
  const s = startToDoneSeconds(evs);
  if (s !== null && s < IMPLAUSIBLE_GAP_SECONDS) out.push('IMPLAUSIBLE_GAP');
  return [...new Set(out)].filter((f) => FLAGS.includes(f));
}

/* The flags a load event gets at the moment it is stored. `existing` are the load's rows already on file. */
export function flagsForNewEvent({ event, verdict = null, existing = [], at, note = null }) {
  const flags = BARN_TAP_EVENTS.includes(event) ? flagsOfVerdict(verdict) : [];
  if (GAP_EVENTS.includes(event)) {
    const s = startToDoneSeconds([...existing, { event, at, note }]);
    if (s !== null && s < IMPLAUSIBLE_GAP_SECONDS) flags.push('IMPLAUSIBLE_GAP');
  }
  return [...new Set(flags)];
}

/* ------------------------------------------------------------------ THE CHECK-IN */

const practice = (route) => !!route && (!!route.practice_session_id ||
  String(route.data_mode || 'PRODUCTION').toUpperCase() === 'PRACTICE');

/* "I'm at the barn". Recorded whatever the phone's position says; the judgement is kept beside it. A tap made on another
   day than the route's is not this route's arrival and is not stored. */
export async function recordCheckin(db, { route, driverId, deviceId = null, clientAt = null, receivedAt, writeKey = null,
  position = null }) {
  if (!route || practice(route)) return { recorded: false, reason: 'PRACTICE' };
  const believed = plausibleClientTime(clientAt, receivedAt);
  const at = believed || receivedAt;
  if (businessDate(ms(at)) !== route.route_date) return { recorded: false, reason: 'NOT_THAT_DAY', at };
  const j = await judgeTap(db, { driverId, date: route.route_date, tapAt: at, bodyPosition: position });
  const key = String(writeKey || '').trim() || ('checkin:' + route.id + ':' + at);
  const r = await shiftEventStatement(db, { route, driverId, event: 'BARN_ARRIVAL', occurredAt: at, source: 'PHONE',
    timeBasis: believed ? 'PHONE' : 'RECEIPT', evidence: CHECKIN_EVIDENCE, clientKey: key, clientAt,
    recordedAt: receivedAt, deviceId, location: j }).run();
  const wrote = !!(r && r.meta && r.meta.changes);
  return { recorded: wrote, already_recorded: !wrote, at, verdict: j.verdict, distance_m: j.distance_m,
    flags: flagsOfVerdict(j.verdict) };
}

/* The driver's check-in for a route, as stored: the earliest CHECKIN:TAP row, with its judgement. */
export async function checkinFor(db, routeId) {
  const r = await db.prepare(
    `SELECT occurred_at, location_verdict, barn_distance_m, accuracy_m, fix_source, recorded_at FROM shift_events
      WHERE route_id = ? AND event = 'BARN_ARRIVAL' AND evidence = ?
      ORDER BY occurred_at ASC, rowid ASC LIMIT 1`).bind(routeId, CHECKIN_EVIDENCE).first().catch(() => null);
  return r ? { at: r.occurred_at, clock: clock(r.occurred_at), verdict: r.location_verdict || null,
    distance_m: r.barn_distance_m === null ? null : Number(r.barn_distance_m), recorded_at: r.recorded_at } : null;
}

/* ------------------------------------------------------------------ THE GEOFENCE */

/* After a batch of fixes lands: the first good fix on the barn property, before the truck first left, from sharing that
   did not start because he left, is a barn arrival from the server. One per route; never throws. */
export async function geofenceArrival(db, { session }) {
  try {
    if (!session || Number(session.is_practice) === 1) return null;
    if (LEAVING_STARTS.includes(String(session.started_by || '').toUpperCase())) return null;
    const { results: routes = [] } = await db.prepare(
      `SELECT id, driver_id, route_date, data_mode, practice_session_id, load_count FROM routes
        WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED' AND practice_session_id IS NULL`
    ).bind(session.driver_id, session.delivery_date).all();
    if (routes.length !== 1 || practice(routes[0])) return null;
    const route = routes[0];
    const had = await db.prepare(
      `SELECT 1 AS x FROM shift_events WHERE route_id = ? AND event = 'BARN_ARRIVAL' AND evidence = ? LIMIT 1`
    ).bind(route.id, GEOFENCE_EVIDENCE).first();
    if (had) return null;
    const left = await db.prepare(
      `SELECT MIN(t) AS t FROM (
         SELECT departed_at AS t FROM route_departures WHERE route_id = ?
         UNION ALL
         SELECT COALESCE(client_created_at, created_at) AS t FROM route_load_events WHERE route_id = ? AND event = 'LEFT_BARN')`
    ).bind(route.id, route.id).first();
    const points = await barnPointsFor(db, { driverId: route.driver_id, date: route.route_date });
    if (!points.length) return null;
    const { results: fixes = [] } = await db.prepare(
      `SELECT l.lat, l.lng, l.accuracy_m, l.recorded_at FROM driver_locations l
         JOIN driver_tracking_sessions s ON s.id = l.session_id
        WHERE l.driver_id = ? AND l.delivery_date = ? AND l.quality = 'GOOD'
          AND s.is_practice = 0 AND s.started_by NOT IN ('DEPARTED', 'LOAD_LEFT_BARN', 'AUTO_LEFT_BARN')
          ${left && left.t ? 'AND l.recorded_at < ?' : ''}
        ORDER BY l.recorded_at ASC LIMIT 500`
    ).bind(route.driver_id, route.route_date, ...(left && left.t ? [left.t] : [])).all();
    const hit = fixes.find((f) => {
      const acc = num(f.accuracy_m);
      if (acc !== null && acc > GEOFENCE_MAX_ACCURACY_M) return false;
      if (businessDate(ms(f.recorded_at)) !== route.route_date) return false;
      return points.some((p) => haversineMetres(Number(f.lat), Number(f.lng), p.lat, p.lng) <= BARN_RADIUS_M);
    });
    if (!hit) return null;
    const fix = { lat: Number(hit.lat), lng: Number(hit.lng), accuracy_m: num(hit.accuracy_m), at: hit.recorded_at,
      source: 'SHARED' };
    const j = judgeFix(fix, points);
    const r = await shiftEventStatement(db, { route, driverId: route.driver_id, event: 'BARN_ARRIVAL',
      occurredAt: hit.recorded_at, source: 'SERVER', timeBasis: 'PHONE', evidence: GEOFENCE_EVIDENCE,
      clientKey: 'geofence:' + route.id, recordedAt: new Date().toISOString(), location: j }).run();
    return { recorded: !!(r && r.meta && r.meta.changes), at: hit.recorded_at, route_id: route.id };
  } catch { return null; }
}

/* ------------------------------------------------------------------ WHAT THE OFFICE SEES */

/* Per driver on `date`: told barn time, check-in (and where the phone was), the honest barn arrival HSF stands behind,
   minutes late, minutes at the barn before the truck first left, each load with its flags, and every flag on the day. */
export async function barnDay(db, date, { dataMode = 'PRODUCTION' } = {}) {
  let facts = [];
  try {
    const { results = [] } = await factsStatement(db,
      `r.route_date = ? AND r.status = 'APPROVED' AND COALESCE(r.data_mode, 'PRODUCTION') = ?`, [date, dataMode]).all();
    facts = results;
  } catch { return []; }
  if (!facts.length) return [];
  await withToldBarnTimes(db, facts);
  const ids = facts.map((f) => f.route_id);
  const [arrivals, loadRows] = await Promise.all([
    selectIn(db, (q) => `SELECT route_id, evidence, occurred_at, source, location_verdict, barn_distance_m, accuracy_m
        FROM shift_events WHERE event = 'BARN_ARRIVAL' AND route_id IN (${q}) ORDER BY occurred_at ASC, rowid ASC`, ids)
      .catch(() => []),
    db.prepare(`SELECT ${loadEventRouteSql('le')} AS route_id, le.load_index, le.event, le.note, le.honesty_flags,
              le.location_verdict, le.barn_distance_m, COALESCE(le.client_created_at, le.created_at) AS at
         FROM route_load_events le WHERE ${loadEventDaySql('le')} = ? ORDER BY at ASC, le.rowid ASC`).bind(date).all()
      .then((r) => r.results || [], () => [])
  ]);
  const out = [];
  for (const f of facts) {
    const mine = arrivals.filter((a) => a.route_id === f.route_id);
    const tap = mine.find((a) => a.evidence === CHECKIN_EVIDENCE) || null;
    const fence = mine.find((a) => a.evidence === GEOFENCE_EVIDENCE) || null;
    const arrivedAt = barnArrivalOf(f);
    const arrivalRow = arrivedAt ? mine.find((a) => ms(a.occurred_at) === ms(arrivedAt)) : null;
    const late = barnLateness(f);
    const evs = loadRows.filter((e) => e.route_id === f.route_id);
    const byLoad = new Map();
    for (const e of evs) {
      const k = Number(e.load_index) || 1;
      if (!byLoad.has(k)) byLoad.set(k, []);
      byLoad.get(k).push(e);
    }
    const loads = [];
    let prevReturn = null;
    for (const k of [...byLoad.keys()].sort((a, b) => a - b)) {
      const le = byLoad.get(k);
      const first = (name) => { const r = le.find((e) => e.event === name && (name !== 'LOAD_STARTED' ||
        String(e.note || '') !== GO_INFERRED_LOAD_NOTE)); return r ? r.at : null; };
      const started = first('LOAD_STARTED'), confirmed = first('LOAD_CONFIRMED'), leftAt = first('LEFT_BARN');
      const from = k === 1 ? (arrivedAt || started) : (prevReturn || started);
      const flags = loadFlags(le);
      loads.push({ load_index: k, started_at: started, wood_at: first('WOOD_LOADED'), confirmed_at: confirmed,
        left_barn_at: leftAt, returned_at: first('RETURNED_TO_BARN'),
        started_to_done_seconds: startToDoneSeconds(le),
        barn_minutes: minutesBetween(from, leftAt || (k === 1 ? f.departed_at : null)),
        barn_minutes_from: from ? (k === 1 && arrivedAt ? 'ARRIVAL' : (k > 1 && prevReturn ? 'RETURN' : 'LOAD_STARTED')) : null,
        flags, learnable: flags.length === 0 });
      prevReturn = first('RETURNED_TO_BARN');
    }
    const load1 = loads.find((l) => l.load_index === 1) || null;
    const firstLeft = [ms(f.departed_at), load1 ? ms(load1.left_barn_at) : null].filter((t) => t !== null);
    const leftAt = firstLeft.length ? iso(Math.min(...firstLeft)) : null;
    const startAt = arrivedAt || (load1 ? load1.started_at : null);
    const flags = [];
    if (!tap) flags.push('NO_CHECKIN');
    else if (tap.location_verdict === 'OFF_SITE') flags.push('CHECKIN_OFF_SITE');
    else if (tap.location_verdict === 'NO_LOCATION') flags.push('CHECKIN_NO_LOCATION');
    for (const l of loads) for (const x of l.flags) flags.push('LOAD_' + l.load_index + '_' + x);
    out.push({
      route_id: f.route_id, driver_id: f.driver_id, driver_name: f.driver_name || null, route_date: f.route_date,
      told_barn_at: f.told_barn_at || null, told_barn_clock: f.told_barn_clock || clock(f.told_barn_at),
      told_source: f.told_barn_source || null,
      checked_in_at: tap ? tap.occurred_at : null, checked_in_clock: tap ? clock(tap.occurred_at) : null,
      checkin_verdict: tap ? tap.location_verdict || null : null,
      checkin_distance_m: tap && tap.barn_distance_m !== null ? Number(tap.barn_distance_m) : null,
      geofence_arrived_at: fence ? fence.occurred_at : null, geofence_arrived_clock: fence ? clock(fence.occurred_at) : null,
      arrived_at: arrivedAt, arrived_clock: clock(arrivedAt),
      arrival_basis: arrivalRow ? arrivalRow.evidence : (arrivedAt ? 'LOAD_EVENT' : null),
      minutes_late: late.judged ? late.minutes_late : null, on_time: late.judged ? late.on_time : null,
      late_not_judged: late.judged ? null : late.why,
      left_barn_at: leftAt, left_barn_clock: clock(leftAt),
      load_minutes: minutesBetween(startAt, leftAt),
      load_minutes_from: startAt ? (arrivedAt ? 'ARRIVAL' : 'LOAD_STARTED') : null,
      loads, flags
    });
  }
  return out.sort((a, b) => String(a.driver_name || '').localeCompare(String(b.driver_name || '')));
}
