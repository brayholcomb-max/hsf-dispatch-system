/* WHAT A DAY OF RAW POSITIONS TEACHES, WRITTEN DOWN BEFORE THE POSITIONS GO (location-retention-summarize-1).
 *
 * Owner, 2026-10-15: raw location is deleted after 90 days, but "it should take the stats needed and then delete
 * once we get everything we need". So the question this file answers is: of everything a day of fixes can say,
 * what does HSF still need once the fixes are gone? Pure rules, no database: `location-retention.mjs` loads the
 * rows and hands them here, so every number can be proven against a fixture day without a server.
 *
 * WHAT IS KEPT, ALL FROM THE DAY'S GOOD FIXES AND NONE OF IT A PLACE
 *   barn           when the truck left the barn, every time it was back, and the last return after the last stop
 *   per stop       when it arrived (first fix within STOP_VISIT_RADIUS_M), when it left (last fix within), minutes between
 *   per leg        minutes from leaving one place to arriving at the next, minutes of it actually moving, minutes
 *                  stopped on the way, metres driven, and whether the phone went dark during it
 *   speed          the 95th percentile of moving readings and the top reading; speed is disclosed to drivers
 *   source counts  every raw row the day had, how many were good and how many the jump check set aside
 *   the day        the totals the app already computes (summarizeDay): moving, stopped, dark, distance, long stops
 *
 * WHAT IS NEVER KEPT HERE: a latitude, a longitude, a customer's name or address, or the shape of the route. A place
 * is named by its own record (the barn, or a route_stop_id), never by coordinates. The long stops the app already
 * reports carry where they were as coordinates; here they carry WHICH place instead (placeIdleGaps).
 *
 * WHAT IT DOES NOT DECIDE: it changes no standard and no pay. Taps stay the business authority (learning.mjs reads
 * them); these are the GPS-observed times next to the tapped ones, which is exactly what is needed when a tap was
 * entered hours late. Nothing in the planner reads them yet.
 *
 * THE EDGES, STATED SO THEY ARE NOT MISTAKEN FOR PRECISION: an arrival is the first fix that fell inside the radius,
 * so it is later than the real arrival by up to one sampling interval (45 s driving, 3 min parked), and a departure
 * is the last fix inside, so it is earlier than the real one by about the same. A stop whose fixes went quiet in the
 * middle is marked BRACKETED: the phone was in the same place on both sides of the silence. */
import { haversineMetres, accurateForMath } from './location.mjs';
import { MOVING_MPS, JITTER_M, DARK_GAP_SECONDS, summarizeDay } from './location-activity.mjs';

export const FACTS_VERSION = 1;
/* A customer's pin and the place a truck really stops differ by a driveway. */
export const STOP_VISIT_RADIUS_M = 200;
/* The barn is a property with a lot and a loading area, not a point. */
export const BARN_VISIT_RADIUS_M = 300;
/* Two visits to the same place with less than this between them are one visit (one wandering fix). */
const MERGE_GAP_SECONDS = 180;
/* The same sanity ceiling summarizeDay uses for a speed reading (about 156 mph). */
const MAX_SPEED_MPS = 70;

const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const ms = (s) => Date.parse(s.recorded_at);

/* The percentile by the nearest-rank rule, so it is always a reading that happened. */
export function percentile(values, p) {
  const v = (values || []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1));
  return v[i];
}

/* One entry per consecutive pair of fixes, indexed by the LATER fix. The rules are summarizeDay's, so the legs add
   up to the day. dt <= 0 (two fixes with one timestamp) is skipped exactly as summarizeDay skips it. */
function segmentsOf(good) {
  const segs = new Array(good.length).fill(null);
  for (let i = 1; i < good.length; i++) {
    const a = good[i - 1], b = good[i];
    const dt = (ms(b) - ms(a)) / 1000;
    if (!(dt > 0)) continue;
    const d = haversineMetres(Number(a.lat), Number(a.lng), Number(b.lat), Number(b.lng));
    const dark = dt > DARK_GAP_SECONDS;
    const seg = dark ? 0 : (d <= JITTER_M ? 0 : d / dt);
    const dev = num(b.speed_mps);
    const reading = dev !== null && dev >= 0 ? dev : (dark ? null : seg);
    segs[i] = { dt, d, dark, moving: !dark && seg >= MOVING_MPS, reading };
  }
  return segs;
}

/* Every stretch of consecutive good fixes within `radius` of a place. */
function runsAt(good, place, radius) {
  const runs = [];
  let cur = null;
  for (let i = 0; i < good.length; i++) {
    const inside = haversineMetres(Number(good[i].lat), Number(good[i].lng), place.lat, place.lng) <= radius;
    if (inside) {
      if (!cur) cur = { from: i, to: i, n: 1, bracketed: false };
      else {
        if ((ms(good[i]) - ms(good[cur.to])) / 1000 > DARK_GAP_SECONDS) cur.bracketed = true;
        cur.to = i; cur.n++;
      }
    } else if (cur) { runs.push(cur); cur = null; }
  }
  if (cur) runs.push(cur);
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && (ms(good[r.from]) - ms(good[last.to])) / 1000 <= MERGE_GAP_SECONDS) {
      last.to = r.to; last.n += r.n; last.bracketed = last.bracketed || r.bracketed;
    } else merged.push({ ...r });
  }
  return merged;
}

const seconds = (good, v) => (ms(good[v.to]) - ms(good[v.from])) / 1000;

/* WHICH PLACE a point is at, for the long stops: the barn, a stop of this route, or nowhere HSF knows. */
function placeOf(lat, lng, barn, stops) {
  if (barn && haversineMetres(lat, lng, barn.lat, barn.lng) <= BARN_VISIT_RADIUS_M) return { kind: 'BARN', ref: null };
  let best = null;
  for (const s of stops) {
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lng)) continue;
    const d = haversineMetres(lat, lng, s.lat, s.lng);
    if (d <= STOP_VISIT_RADIUS_M && (!best || d < best.d)) best = { d, kind: 'STOP', ref: s.route_stop_id };
  }
  return best ? { kind: best.kind, ref: best.ref } : { kind: 'OTHER', ref: null };
}

/** The long stops the app already reports, with WHICH PLACE in place of where. Coordinates are dropped. */
export function placeIdleGaps(idleGaps, barn, stops) {
  return (idleGaps || []).map((g) => {
    const p = placeOf(Number(g.lat), Number(g.lng), barn, stops);
    return { from: g.from, to: g.to, minutes: g.minutes, place: p.kind, place_ref: p.ref,
             activity: g.activity || null, evidence: g.evidence || null };
  });
}

/** Remove coordinates from a stored idle_gaps_json. Returns the new JSON text (or null if there was none). */
export function stripCoordinates(idleGapsJson) {
  if (idleGapsJson === null || idleGapsJson === undefined || idleGapsJson === '') return null;
  try {
    const list = JSON.parse(idleGapsJson);
    if (!Array.isArray(list)) return null;
    return JSON.stringify(list.map((g) => { const { lat, lng, ...rest } = g || {}; return rest; }));
  } catch { return null; }
}

/**
 * Everything a day of good fixes teaches.
 *
 *   samples   the day's GOOD fixes (any order)
 *   counts    { rows, good, quarantined, device_speed, by_source } over ALL the day's rows
 *   stops     [{ route_stop_id, order_id, number, load_index, lat, lng }] in driving order, or []
 *   route     { id, version } or null
 *   barn      { lat, lng } of the home base, or null (then the first fix of the day stands in for it)
 *   sessions  how many tracking sessions the day had
 *
 * Returns { facts, p95_speed_mps, barn_left_at, barn_returned_at, summary } where `summary` is summarizeDay's own
 * answer, the numbers the app already shows.
 */
export function computeDayFacts({ samples = [], counts = {}, stops = [], route = null, barn = null, sessions = 0 } = {}) {
  const dated = (samples || []).filter((s) => Number.isFinite(Date.parse(s.recorded_at)))
    .sort((a, b) => ms(a) - ms(b));
  /* Visits, legs and speed read only fixes at 50 m or better (live-track-1); the summary counts every fix. */
  const good = dated.filter(accurateForMath);
  const summary = summarizeDay(dated);
  const segs = segmentsOf(good);

  /* THE BARN: the home base when it has coordinates; otherwise the first fix of the day (the session opens when the
     truck leaves the barn), said so in `basis` so nobody takes a guess for a record. */
  let barnPoint = null, barnBasis = 'NONE';
  if (barn && Number.isFinite(Number(barn.lat)) && Number.isFinite(Number(barn.lng))) {
    barnPoint = { lat: Number(barn.lat), lng: Number(barn.lng) }; barnBasis = 'HOME_BASE';
  } else if (good.length) {
    barnPoint = { lat: Number(good[0].lat), lng: Number(good[0].lng) }; barnBasis = 'FIRST_FIX';
  }

  const stopList = (stops || []).map((s) => ({ ...s, lat: num(s.lat), lng: num(s.lng) }));

  /* Barn visits. */
  const barnVisits = barnPoint ? runsAt(good, barnPoint, BARN_VISIT_RADIUS_M) : [];
  const lastIdx = good.length - 1;

  /* Stop visits: the longest time inside the stop's radius is the delivery; a drive-by is a shorter one. */
  const stopOut = [];
  const chosen = [];
  for (const s of stopList) {
    const base = { route_stop_id: s.route_stop_id, order_id: s.order_id || null,
                   number: s.number || null, load_index: s.load_index || null };
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lng)) { stopOut.push({ ...base, seen: false, reason: 'NO_POSITION' }); continue; }
    const runs = runsAt(good, s, STOP_VISIT_RADIUS_M);
    if (!runs.length) { stopOut.push({ ...base, seen: false, reason: 'NO_FIX_WITHIN_RADIUS' }); continue; }
    const pick = runs.slice().sort((a, b) => (seconds(good, b) - seconds(good, a)) || (b.n - a.n))[0];
    const entry = { ...base, seen: true, arrive_at: good[pick.from].recorded_at, depart_at: good[pick.to].recorded_at,
      dwell_min: r1(seconds(good, pick) / 60), fixes: pick.n, evidence: pick.bracketed ? 'BRACKETED' : 'CONTINUOUS' };
    stopOut.push(entry);
    chosen.push({ kind: 'STOP', ref: s.route_stop_id, from: pick.from, to: pick.to, entry });
  }
  /* Two stops at one address share one visit. Say so on both rather than count the same minutes twice. */
  chosen.sort((a, b) => a.from - b.from);
  for (let i = 1; i < chosen.length; i++) {
    const a = chosen[i - 1], b = chosen[i];
    if (b.from <= a.to) { a.entry.shares_visit_with = b.ref; b.entry.shares_visit_with = a.ref; }
  }

  /* The barn visits as the day saw them. A visit that runs to the last fix of the day has no leave yet. */
  const barnOut = barnVisits.map((v) => ({
    arrive_at: good[v.from].recorded_at,
    depart_at: v.to === lastIdx ? null : good[v.to].recorded_at,
    minutes: v.to === lastIdx ? null : r1(seconds(good, v) / 60),
    starts_the_day: v.from === 0, evidence: v.bracketed ? 'BRACKETED' : 'CONTINUOUS' }));

  const first = barnVisits[0];
  const barnLeftAt = first && first.from === 0 && first.to !== lastIdx ? good[first.to].recorded_at : null;
  const lastBarn = barnVisits[barnVisits.length - 1];
  const lastStopTo = chosen.length ? Math.max(...chosen.map((c) => c.to)) : -1;
  const barnReturnedAt = lastBarn && lastBarn.from > 0 && lastBarn.from > lastStopTo
    ? good[lastBarn.from].recorded_at : null;

  /* Legs: place to place, in the order the truck went. */
  const nodes = [
    ...barnVisits.map((v) => ({ kind: 'BARN', ref: null, from: v.from, to: v.to })),
    ...chosen.map((c) => ({ kind: c.kind, ref: c.ref, from: c.from, to: c.to }))
  ].sort((a, b) => a.from - b.from || a.to - b.to);
  const legs = [];
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1], b = nodes[i];
    if (b.from <= a.to) continue;                       // the same place, or one visit shared by two stops
    let moving = 0, stopped = 0, dark = 0, metres = 0;
    for (let k = a.to + 1; k <= b.from; k++) {
      const g = segs[k];
      if (!g) continue;
      if (g.dark) dark += g.dt;
      else if (g.moving) { moving += g.dt; metres += g.d; }
      else stopped += g.dt;
    }
    legs.push({ from: { kind: a.kind, ref: a.ref }, to: { kind: b.kind, ref: b.ref },
      depart_at: good[a.to].recorded_at, arrive_at: good[b.from].recorded_at,
      drive_min: r1((ms(good[b.from]) - ms(good[a.to])) / 60000), moving_min: r1(moving / 60),
      stopped_min: r1(stopped / 60), dark_min: r1(dark / 60), distance_m: Math.round(metres),
      distance_complete: dark === 0 });
  }

  /* Speed. */
  const readings = [];
  for (let i = 1; i < good.length; i++) {
    const g = segs[i];
    if (g && g.reading !== null && g.reading >= MOVING_MPS && g.reading < MAX_SPEED_MPS) readings.push(g.reading);
  }
  const p95 = percentile(readings, 95);

  const placedIdle = placeIdleGaps(summary.idle_gaps, barnPoint, stopList);
  const facts = {
    v: FACTS_VERSION,
    built_from: {
      rows: counts.rows ?? good.length, good: counts.good ?? good.length, quarantined: counts.quarantined ?? 0,
      device_speed_rows: counts.device_speed ?? 0, by_source: counts.by_source || {}, sessions,
      first_fix_at: summary.first_sample_at, last_fix_at: summary.last_sample_at
    },
    route: route ? { id: route.id, version: route.version ?? null } : null,
    basis: { barn: barnBasis, barn_radius_m: BARN_VISIT_RADIUS_M, stop_radius_m: STOP_VISIT_RADIUS_M },
    barn_visits: barnOut,
    stops: stopOut,
    unseen_stops: stopOut.filter((s) => !s.seen).length,
    legs,
    speed: { p95_mps: p95 === null ? null : r2(p95), max_mps: summary.max_speed_mps, moving_readings: readings.length },
    totals: { moving_seconds: summary.moving_seconds, stopped_seconds: summary.stopped_seconds,
              dark_seconds: summary.dark_seconds, distance_m: summary.distance_m,
              avg_moving_speed_mps: summary.avg_moving_speed_mps },
    idle_gaps: placedIdle
  };
  return { facts, p95_speed_mps: p95 === null ? null : r2(p95), barn_left_at: barnLeftAt,
           barn_returned_at: barnReturnedAt, summary };
}
