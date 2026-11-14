/* WHAT EACH DRIVE REALLY TOOK, BESIDE WHAT WE PLANNED AND WHAT WE CHARGED (live-track-1, owner 2026-11-13 night).
 *
 * Owner: "getting how big the delivery fee is for the tracking ... information coming to us that we can make better
 * logistics decisions off of and that we're storing in a great way."
 *
 * ONE ROW PER COMPLETED STOP:
 *   from                 where the drive started: BARN, STOP <n>, or OTHER (a place that is neither)
 *   gps_drive_min        minutes from leaving that place to arriving at this stop, from the truck's own positions
 *   gps_moving_min       of which actually moving; gps_stopped_min stopped on the way (lights, fuel, food)
 *   gps_miles            miles driven (moving, accurate fixes only: location.mjs MATH_ACCURACY_M)
 *   gps_complete         no stretch of 10+ minutes without a position on that leg (else the miles are a floor)
 *   gps_dwell_min        minutes at the stop (arrive to leave)
 *   planned_drive_min    what the sent plan allowed for the same drive (route_stops planned arrival minus the planned
 *                        departure of the stop before, or the planned barn leave for the first stop of a load)
 *   drive_vs_plan_min    gps_drive_min - planned_drive_min (positive: took longer than planned)
 *   tapped_drive_min     the driver's own STARTED_DRIVING -> ARRIVED taps, beside the GPS
 *   quoted_road_min/mi   the road minutes / miles from the barn the long-distance quote measured (order_distance_quotes)
 *   distance_state, fee  the fee state and the fee charged (orders.distance_fee_cents; never part of the wood price)
 *   source               RAW (today's positions), STORED (the day's kept facts after raw positions were deleted), NONE
 *
 * A LEG IS MEASURED PLACE EDGE TO PLACE EDGE (location-facts.mjs): from the last fix inside the barn's 300 m (or the
 * stop's 200 m) to the first fix inside the next stop's 200 m. So a leg reads up to about 0.3 mi and a minute shorter than
 * door to door, the same way every time, which is what a comparison across days and drivers needs.
 *
 * STORED IN A GREAT WAY, WITHOUT KEEPING WHERE ANYBODY WAS. Every live position already stores its speed (speed_mps
 * and speed_basis, tracking.mjs). Raw positions live 90 days (owner rule); before they go, location-retention.mjs writes
 * each driver-day's facts (driver_location_day_summary.facts_json: per stop arrive / leave / dwell, per leg drive /
 * moving / stopped minutes and metres) and keeps them for ever, with no coordinate in them. This report reads the raw
 * positions while they exist and the kept facts after, through the same computeDayFacts rules, so a 2026 Saturday reads
 * the same in 2027. Read-only: nothing here writes. */
import { computeDayFacts } from './location-facts.mjs';
import { daySamples, customerLabel, townOf } from './where-trucks.mjs';
import { homeBasePoint } from './home-base.mjs';
import { businessMinutes } from './business-date.mjs';

export const MAX_REPORT_DAYS = 31;
const r1 = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 10) / 10);
const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

/** "8:15 AM", "08:15", "13:05" or an ISO instant -> minutes from midnight (business clock). Null when unreadable. */
export function minutesOfClock(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = String(v).trim();
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?$/.exec(t);
  if (m) {
    let h = Number(m[1]) % 24;
    if (m[3]) { const pm = /p/i.test(m[3]); h = (h % 12) + (pm ? 12 : 0); }
    return h * 60 + Number(m[2]);
  }
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? businessMinutes(ms) : null;
}

/**
 * What the sent plan allowed for each drive. `stops` in driving order: { stop_id, load_index, planned_arrival_min,
 * planned_departure_min }. `schedule` is routes.planned_schedule_json (parsed): load_segments[].leaves_barn by segment.
 * Returns Map(stop_id -> minutes or null).
 */
export function plannedDrives(stops, schedule) {
  const out = new Map();
  const leaves = new Map();
  for (const seg of (schedule && Array.isArray(schedule.load_segments) ? schedule.load_segments : [])) {
    const at = minutesOfClock(seg.leaves_barn);
    if (seg.segment !== undefined && at !== null) leaves.set(Number(seg.segment), at);
  }
  if (!leaves.size && schedule && schedule.starts_at_barn) {
    /* A one-load day with no segments: the barn start is when the truck leaves. */
    const at = minutesOfClock(schedule.starts_at_barn);
    if (at !== null) leaves.set(1, at);
  }
  let prev = null;
  for (const s of stops) {
    const arrive = num(s.planned_arrival_min);
    const load = num(s.load_index) || 1;
    let from = null;
    if (prev && (num(prev.load_index) || 1) === load) from = num(prev.planned_departure_min);
    else from = leaves.has(load) ? leaves.get(load) : null;
    out.set(s.stop_id, arrive !== null && from !== null && arrive >= from ? Math.round(arrive - from) : null);
    prev = s;
  }
  return out;
}

/**
 * The rows for one route. Pure.
 *   route     { id, route_date, driver_name }
 *   stops     driving order: { stop_id, order_id, status, load_index, planned_arrival_min, planned_departure_min,
 *             customer_name, address, distance_state, distance_fee_cents }
 *   facts     computeDayFacts(...).facts, or the stored facts_json, or null
 *   source    RAW | STORED | NONE
 *   schedule  planned_schedule_json (parsed) or null
 *   taps      Map(stop_id -> { started_driving, arrived }) ISO
 *   quotes    Map(order_id -> { road_minutes, road_miles })
 */
export function stopRows({ route, stops = [], facts = null, source = 'NONE', schedule = null, taps = new Map(),
                           quotes = new Map() }) {
  const planned = plannedDrives(stops, schedule);
  const number = new Map(stops.map((s, i) => [s.stop_id, i + 1]));
  const legTo = new Map(), visit = new Map();
  for (const l of (facts && facts.legs) || []) if (l.to && l.to.kind === 'STOP') legTo.set(l.to.ref, l);
  for (const v of (facts && facts.stops) || []) if (v.seen) visit.set(v.route_stop_id, v);
  const rows = [];
  for (const s of stops) {
    if (!['COMPLETE', 'COMPLETED'].includes(String(s.status || '').toUpperCase())) continue;
    const leg = legTo.get(s.stop_id) || null;
    const from = !leg ? null : (leg.from.kind === 'BARN' ? 'BARN'
      : (leg.from.kind === 'STOP' && number.has(leg.from.ref) ? 'STOP ' + number.get(leg.from.ref) : 'OTHER'));
    const tap = taps.get(s.stop_id) || {};
    const tapMin = tap.started_driving && tap.arrived
      ? (Date.parse(tap.arrived) - Date.parse(tap.started_driving)) / 60000 : null;
    const plan = planned.get(s.stop_id);
    const q = quotes.get(s.order_id) || {};
    const v = visit.get(s.stop_id) || null;
    rows.push({
      date: route.route_date, driver: route.driver_name || null, route_id: route.id, load: num(s.load_index) || 1,
      stop: number.get(s.stop_id), order_id: s.order_id, customer: customerLabel(s.customer_name), town: townOf(s.address),
      from,
      gps_drive_min: leg ? r1(leg.drive_min) : null,
      gps_moving_min: leg ? r1(leg.moving_min) : null,
      gps_stopped_min: leg ? r1(leg.stopped_min) : null,
      gps_miles: leg ? r1(leg.distance_m / 1609.344) : null,
      gps_complete: leg ? !!leg.distance_complete : null,
      gps_dwell_min: v ? r1(v.dwell_min) : null,
      planned_drive_min: plan === undefined ? null : plan,
      drive_vs_plan_min: leg && plan !== null && plan !== undefined ? r1(leg.drive_min - plan) : null,
      tapped_drive_min: tapMin !== null && tapMin >= 0 && tapMin < 600 ? r1(tapMin) : null,
      quoted_road_min: r1(q.road_minutes), quoted_road_miles: r1(q.road_miles),
      distance_state: s.distance_state || null,
      fee_cents: num(s.distance_fee_cents),
      source
    });
  }
  return rows;
}

const q = (db, sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results || []).catch(() => []);

/** Every completed stop on approved production routes between two dates (inclusive). Read-only. */
export async function driveReport(db, { from, to } = {}) {
  const routes = await q(db,
    `SELECT r.id, r.route_date, r.driver_id, r.version, r.planned_schedule_json, d.display_name AS driver_name
       FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date BETWEEN ? AND ? AND r.status = 'APPROVED' AND r.practice_session_id IS NULL
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
      ORDER BY r.route_date, d.display_name`, from, to);
  const home = await homeBasePoint(db).catch(() => null);
  const barn = home && typeof home.latitude === 'number' ? { lat: home.latitude, lng: home.longitude } : null;
  const rows = [];
  for (const r of routes) {
    const stops = await q(db,
      `SELECT s.id AS stop_id, s.order_id, s.status, s.load_index, s.stop_sequence, s.planned_arrival_min,
              s.planned_departure_min, o.customer_name, o.address, o.geocode_lat AS lat, o.geocode_lng AS lng,
              o.distance_state, o.distance_fee_cents
         FROM route_stops s JOIN orders o ON o.id = s.order_id
        WHERE s.route_id = ? ORDER BY COALESCE(s.load_index, 1), s.stop_sequence`, r.id);
    if (!stops.length) continue;
    let schedule = null;
    try { schedule = r.planned_schedule_json ? JSON.parse(r.planned_schedule_json) : null; } catch { schedule = null; }

    /* The facts: from the raw positions while they exist, else what was kept. */
    let facts = null, source = 'NONE';
    const samples = await daySamples(db, r.driver_id, r.route_date);
    if (samples.length) {
      facts = computeDayFacts({ samples, barn, route: { id: r.id, version: r.version },
        stops: stops.map((s, i) => ({ route_stop_id: s.stop_id, order_id: s.order_id, number: i + 1,
          load_index: s.load_index, lat: s.lat, lng: s.lng })) }).facts;
      source = 'RAW';
    } else {
      const kept = (await q(db, `SELECT facts_json FROM driver_location_day_summary
        WHERE driver_id = ? AND delivery_date = ? AND facts_json IS NOT NULL`, r.driver_id, r.route_date))[0];
      try { facts = kept ? JSON.parse(kept.facts_json) : null; } catch { facts = null; }
      if (facts) source = 'STORED';
    }

    const taps = new Map();
    const ids = stops.map((s) => s.stop_id);
    for (let i = 0; i < ids.length; i += 80) {
      const part = ids.slice(i, i + 80);
      const evs = await q(db, `SELECT route_stop_id, event_type, MIN(COALESCE(client_created_at, server_received_at)) AS at
          FROM completion_events WHERE route_stop_id IN (${part.map(() => '?').join(',')})
           AND event_type IN ('STARTED_DRIVING', 'ARRIVED') GROUP BY route_stop_id, event_type`, ...part);
      for (const e of evs) {
        const t = taps.get(e.route_stop_id) || {};
        if (e.event_type === 'STARTED_DRIVING') t.started_driving = e.at; else t.arrived = e.at;
        taps.set(e.route_stop_id, t);
      }
    }
    const quotes = new Map();
    const oids = [...new Set(stops.map((s) => s.order_id))];
    for (let i = 0; i < oids.length; i += 80) {
      const part = oids.slice(i, i + 80);
      const qs = await q(db, `SELECT order_id, road_minutes, road_miles, quote_version FROM order_distance_quotes
          WHERE order_id IN (${part.map(() => '?').join(',')}) AND road_minutes IS NOT NULL
          ORDER BY order_id, quote_version`, ...part);
      for (const x of qs) quotes.set(x.order_id, x);   // newest version last, so it wins
    }
    rows.push(...stopRows({ route: r, stops, facts, source, schedule, taps, quotes }));
  }
  return rows;
}

/* THE COLUMNS, IN ORDER, for the CSV. */
export const REPORT_COLUMNS = ['date', 'driver', 'route_id', 'load', 'stop', 'order_id', 'customer', 'town', 'from',
  'gps_drive_min', 'gps_moving_min', 'gps_stopped_min', 'gps_miles', 'gps_complete', 'gps_dwell_min',
  'planned_drive_min', 'drive_vs_plan_min', 'tapped_drive_min', 'quoted_road_min', 'quoted_road_miles',
  'distance_state', 'fee_cents', 'source'];

export function toCsv(rows) {
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [REPORT_COLUMNS.join(','), ...rows.map((r) => REPORT_COLUMNS.map((c) => cell(r[c])).join(','))].join('\n') + '\n';
}

/** The totals that answer "how did the day go against the plan and the fee". */
export function reportTotals(rows) {
  const withBoth = rows.filter((r) => r.gps_drive_min !== null && r.planned_drive_min !== null);
  const sum = (a, k) => a.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  return {
    stops: rows.length,
    with_gps: rows.filter((r) => r.gps_drive_min !== null).length,
    gps_drive_min: r1(sum(rows, 'gps_drive_min')),
    gps_miles: r1(sum(rows, 'gps_miles')),
    planned_vs_gps_stops: withBoth.length,
    drive_vs_plan_min: r1(sum(withBoth, 'drive_vs_plan_min')),
    fee_cents: sum(rows, 'fee_cents'),
    long_distance_stops: rows.filter((r) => num(r.fee_cents) > 0).length
  };
}
