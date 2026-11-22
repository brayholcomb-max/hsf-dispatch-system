/* ADD TO DRIVER NOW — one same-day order onto one driver's live route (live-dispatch-1, owner 2026-11-07).
 *
 * WHY THIS EXISTS. Saturday 11/7 two same-day orders (Athens for Barrett, Verity for Bowman) were added to routes and
 * never reached a phone; the drivers were texted by hand. The doors into a sent day all failed at once:
 *   route-insert   refused correct, feasible adds: an ARRIVAL window (6:30-8:00 PM) judged as a must-FINISH-by
 *                  window (BREAKS_PROMISE), the driver's end measured as "back at the barn" when he goes home after his
 *                  last stop (PAST_DRIVER_END), and the route timed from a stale 3:42 PM tap instead of where he was;
 *   APPROVE_ALL    refused the explicit stop order (ALTERED_PLAN), and the day could not be approved at all once a
 *                  customer canceled at the door (day-commit closedAtDoorOn fixes that half);
 *   POST /routes/:id/stops  wrote a stop with no snapshot and no new route version, so no phone ever saw it.
 *
 * WHAT IT DOES. One Operator flow, for ONE driver, never re-solving and never touching anybody else:
 *   1. PREVIEW: the driver's route as it is now (done, closed at the door, started, still to come), where he is now
 *      (liveAnchor: the freshest of his phone's position, his last tap and his last barn event, timed from NOW), the
 *      order put at the position the Operator chose (or the one this suggests), a barn trip first when the wood is not
 *      on the truck, and the new ETA of every stop still to come against what that customer was promised:
 *        a window is kept by the ARRIVAL (6:30-8:00 PM means he gets there by 8:00), a done-by by the FINISH;
 *        what the customer was TOLD (the day-before text, time-windows.mjs toldFor) is the window when there is one;
 *        the driver's end is his LAST DELIVERY DONE (owner pay rule 11/2), checked against the end he stated; a
 *        stated hard end is the only end, and the barn's return limit only matters for a barn trip.
 *      Anything that would break is a WARNING in words, never a dead end.
 *   2. SEND: the same preview again on the server (the client's copy is never trusted); a warning needs a typed reason
 *      (8+ characters); the route version the Operator looked at must still be the route's version. Then ONE batch:
 *      this driver's route only (day-commit buildCommit scoped to him, his stops in the shown order, the loads shown,
 *      the ETAs shown), a plan_commits row for the whole day, a live_adds row, an audit row. Then his phone is told
 *      (driver-notify noteRouteApprovals), exactly as an approval tells it.
 */

import { newId, nowIso, selectIn } from './db.mjs';
import { committedPlan } from './committed-plan.mjs';
import { buildCommit, computeInputHash } from './day-commit.mjs';
import { computeTravelMatrix, orderMatrixPoint, gpsPoint } from './geo-adapter.mjs';
import { homeBasePoint } from './home-base.mjs';
import { liveLocationFor } from './tracking.mjs';
import { haversineMetres } from './location.mjs';
import { onboardInventory, canServeFromOnboard } from './onboard-inventory.mjs';
import { parseCommitment, commitmentInterval } from './commitments.mjs';
import { toldFor } from './time-windows.mjs';
import { getActiveStandards, forWood } from './standards.mjs';
import { woodContext } from './wood-type.mjs';
import { trucksByDriver, capacityOf } from './trucks.mjs';
import { readBarnSettings, assumptionOverrides } from './barn-settings.mjs';
import { serviceMinutesForItems, serviceMinutesFor, defaultAssumptions, juniorEquivalent, clockFromMinutes,
         hhmmToMinutes } from './optimizer/adapter.mjs';
import { businessDate, businessMinutes } from './business-date.mjs';
import { itemsSummary } from './order-items.mjs';
import { auditStatement } from './db.mjs';
import { OPERATOR_ACTOR } from './auth.mjs';
import { recordAnswer } from './availability-state.mjs';

export const LIVE_ADD_REASON_MIN = 8;
/* A phone position older than this is not "where he is" (the anchor below says so and uses his taps). */
export const LIVE_GPS_MAX_AGE_MIN = 20;
const WORK_EVENTS_STARTED = ['ARRIVED', 'PARKED', 'DELIVERED', 'PAYMENT', 'UNLOAD_STARTED', 'STACKED', 'PHOTO'];
const BARN_EVENTS = ['RETURNED_TO_BARN', 'LOAD_STARTED', 'WOOD_LOADED', 'LOAD_CONFIRMED', 'LOAD_COUNTED',
  'RELOAD_ARRIVED', 'ROUTE_RETURNED', 'LEFT_BARN', 'EXTRA_WOOD_ABOARD', 'RETURNED_TO_HANDOFF'];
const AT_BARN_EVENTS = new Set(['RETURNED_TO_BARN', 'LOAD_STARTED', 'WOOD_LOADED', 'LOAD_CONFIRMED', 'LOAD_COUNTED',
  'RELOAD_ARRIVED', 'ROUTE_RETURNED', 'EXTRA_WOOD_ABOARD']);

const first = (name) => String(name || 'The driver').trim().split(/\s+/)[0];
const clock = (m) => (Number.isFinite(m) ? clockFromMinutes(m) : null);
const etClock = (iso) => { const m = businessMinutes(new Date(iso)); return m === null ? null : clockFromMinutes(m); };
const round2 = (n) => Math.round(Number(n) * 100) / 100;

/* ---------------------------------------------------------------------------------------------------------------
   THE PROMISE, as the customer has it
   --------------------------------------------------------------------------------------------------------------- */
/* { text, measures: ARRIVAL | FINISH, intervals:[{start,end}], source } or null (no time promised). */
export function promiseOf(order, told) {
  if (told && Number.isFinite(told.start_min) && Number.isFinite(told.end_min)) {
    return { text: clock(told.start_min) + ' to ' + clock(told.end_min), measures: 'ARRIVAL',
      intervals: [{ start: told.start_min, end: told.end_min }], source: 'TOLD' };
  }
  const text = String((order && (order.time_commitment || order.time_window)) || '').trim();
  if (!text) return null;
  const c = parseCommitment(text);
  const iv = commitmentInterval(text);
  const intervals = iv && Array.isArray(iv.intervals) ? iv.intervals.filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end)) : [];
  if (!intervals.length) return null;
  /* ARRIVAL WINDOWS ARE ARRIVAL WINDOWS (owner 11/7): one plain window is kept by the arrival, whatever its width. A
     done-by ("before 5", "no later than 5"), a window with hours cut out of it or a promise of two windows is kept by
     the finish, as everywhere else (commitments.mjs measuresOf). */
  const finish = !c || c.kind !== 'WINDOW' || !!c.doneBy || !!(c.excluded && c.excluded.length) || intervals.length !== 1;
  return { text, measures: finish ? 'FINISH' : 'ARRIVAL', intervals, source: 'ORDER' };
}

/* How an arrival and a finish keep a promise: { verdict: ON_TIME | LATE | EARLY | NONE, late_min, wait_min, start } */
export function judgePromise(p, arrive, finishIfStartedAt) {
  if (!p) return { verdict: 'NONE', late_min: 0, wait_min: 0, start: arrive };
  const ivs = p.intervals.slice().sort((a, b) => a.start - b.start);
  /* The window this visit falls in: the first that is not already over by the measure. */
  for (const w of ivs) {
    const start = Math.max(arrive, w.start);
    const fin = finishIfStartedAt(start);
    const ok = p.measures === 'ARRIVAL' ? arrive <= w.end + 0.5 && start <= w.end + 0.5 : fin <= w.end + 0.5;
    if (ok) return { verdict: arrive < w.start - 0.5 ? 'EARLY' : 'ON_TIME', late_min: 0, wait_min: Math.max(0, w.start - arrive), start };
  }
  const last = ivs[ivs.length - 1];
  const late = p.measures === 'ARRIVAL' ? arrive - last.end : finishIfStartedAt(Math.max(arrive, last.start)) - last.end;
  return { verdict: 'LATE', late_min: Math.max(1, Math.round(late)), wait_min: 0, start: arrive };
}

/* ---------------------------------------------------------------------------------------------------------------
   WHERE HE IS NOW
   --------------------------------------------------------------------------------------------------------------- */
async function liveAnchor(db, { date, driverId, routeId, stops, nowMs }) {
  const ids = stops.map((s) => s.id);
  const evs = ids.length ? await selectIn(db, (q) =>
    `SELECT route_stop_id, event_type, COALESCE(client_created_at, server_received_at) AS at, server_received_at
       FROM completion_events WHERE route_stop_id IN (${q}) AND event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE')`, ids)
    .catch(() => []) : [];
  const atMs = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) && t <= nowMs + 120000 ? t : null; };
  let lastStop = null;
  for (const e of evs) {
    const t = atMs(e.at) || atMs(e.server_received_at);
    if (t === null) continue;
    if (!lastStop || t > lastStop.t) lastStop = { t, stop_id: e.route_stop_id, type: String(e.event_type).toUpperCase() };
  }
  const { results: loadEvs = [] } = routeId ? await db.prepare(
    `SELECT load_index, event, created_at FROM route_load_events WHERE route_id = ? ORDER BY created_at`
  ).bind(routeId).all().catch(() => ({ results: [] })) : { results: [] };
  let lastBarn = null;
  for (const e of loadEvs) {
    const t = atMs(e.created_at);
    if (t === null || !BARN_EVENTS.includes(String(e.event))) continue;
    if (!lastBarn || t >= lastBarn.t) lastBarn = { t, event: String(e.event), load_index: Number(e.load_index) };
  }
  const left = new Set(loadEvs.filter((e) => e.event === 'LEFT_BARN').map((e) => Number(e.load_index)));
  let gps = null;
  try {
    const live = await liveLocationFor(db, driverId, date, { now: nowMs });
    const s = live && live.sample;
    const t = s ? atMs(s.at) : null;
    if (s && t !== null && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng)) &&
        (nowMs - t) / 60000 <= LIVE_GPS_MAX_AGE_MIN && (s.accuracy_m === null || s.accuracy_m === undefined || Number(s.accuracy_m) <= 500)) {
      gps = { t, lat: Number(s.lat), lng: Number(s.lng) };
    }
  } catch { gps = null; }

  const byId = new Map(stops.map((s) => [s.id, s]));
  const newest = [gps && { kind: 'GPS', t: gps.t }, lastStop && { kind: 'STOP', t: lastStop.t }, lastBarn && { kind: 'BARN', t: lastBarn.t }]
    .filter(Boolean).sort((a, b) => b.t - a.t)[0] || null;
  const returnedSinceLeft = lastBarn && AT_BARN_EVENTS.has(lastBarn.event);
  const base = { left_loads: [...left], at_barn_now: false, current_load: null };
  if (lastBarn && lastBarn.event === 'LEFT_BARN') base.current_load = lastBarn.load_index;
  if (returnedSinceLeft) { base.at_barn_now = true; base.current_load = lastBarn.event === 'RETURNED_TO_BARN' || lastBarn.event === 'ROUTE_RETURNED' ? null : lastBarn.load_index; }
  /* Only the newest evidence says he is at the barn NOW; a stop or his phone after it says he is out. */
  if (newest && newest.kind !== 'BARN') base.at_barn_now = false;

  if (!newest) {
    return { ...base, kind: 'BARN', point: 'BARN', at_ms: null, says: 'Has not started: from the barn', at_barn_now: true };
  }
  if (newest.kind === 'GPS') {
    const ago = Math.round((nowMs - gps.t) / 60000);
    return { ...base, kind: 'GPS', point: { lat: gps.lat, lng: gps.lng }, at_ms: gps.t, at_barn_now: false,
      says: 'Where his phone was ' + (ago <= 1 ? 'just now' : ago + ' min ago') + ' (' + etClock(new Date(gps.t).toISOString()) + ')' };
  }
  if (newest.kind === 'BARN') {
    const words = { RETURNED_TO_BARN: 'back at the barn', LEFT_BARN: 'left the barn', LOAD_STARTED: 'loading at the barn',
      WOOD_LOADED: 'loaded at the barn', LOAD_CONFIRMED: 'loaded at the barn' }[lastBarn.event] || 'at the barn';
    return { ...base, kind: 'BARN', point: 'BARN', at_ms: lastBarn.t,
      says: 'At the barn: ' + words + ' ' + etClock(new Date(lastBarn.t).toISOString()) };
  }
  const st = byId.get(lastStop.stop_id) || null;
  const status = st ? String(st.status).toUpperCase() : '';
  const name = st ? st.customer_name || 'a customer' : 'a customer';
  const when = etClock(new Date(lastStop.t).toISOString());
  if (status === 'COMPLETE' || status === 'CANCELED') {
    return { ...base, kind: 'LAST_STOP', point: st, at_ms: lastStop.t, stop_id: st.id,
      says: (status === 'COMPLETE' ? 'Finished ' : 'Left ') + name + ' ' + when };
  }
  if (WORK_EVENTS_STARTED.includes(lastStop.type) || st.started) {
    return { ...base, kind: 'AT_CUSTOMER', point: st, at_ms: lastStop.t, stop_id: st.id, says: 'At ' + name + ' since ' + when };
  }
  /* Driving to somebody: from the last place he finished (a customer, or the barn), since he set off. */
  let lastDone = null;
  for (const e of evs) {
    const s2 = byId.get(e.route_stop_id);
    const t = atMs(e.at) || atMs(e.server_received_at);
    if (!s2 || t === null || !['COMPLETE', 'CANCELED'].includes(String(s2.status).toUpperCase())) continue;
    if (!lastDone || t > lastDone.t) lastDone = { t, order_id: s2.order_id };
  }
  const fromBarn = !lastDone || (lastBarn && lastBarn.t > lastDone.t);
  return { ...base, kind: 'DRIVING_TO', point: null, at_ms: lastStop.t, stop_id: st.id,
    from_order_id: fromBarn ? null : lastDone.order_id, driving_target: st.order_id,
    says: 'Driving to ' + name + ' since ' + when };
}

/* ---------------------------------------------------------------------------------------------------------------
   THE DAY AS IT IS, FOR ONE DRIVER
   --------------------------------------------------------------------------------------------------------------- */
async function readWorld(db, env, { date, driverId, orderId, nowMs, syntheticRoad }) {
  const driver = await db.prepare(`SELECT id, display_name, active FROM drivers WHERE id = ?`).bind(driverId).first();
  if (!driver) return { refuse: { code: 'UNKNOWN_DRIVER', says: 'That driver is not on the roster.' } };
  const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return { refuse: { code: 'UNKNOWN_ORDER', says: 'That order does not exist.' } };
  const ost = String(order.order_status || '').toUpperCase();
  if (!['NEW', 'ACKNOWLEDGED', 'ASSIGNED'].includes(ost)) {
    return { refuse: { code: 'ORDER_NOT_OPEN', says: (order.customer_name || 'That order') + ' is ' + ost.toLowerCase() + ', so there is nothing to deliver.' } };
  }
  /* ON A ROUTE ALREADY? A stop that was put on a route and never sent (no snapshot, version 0: POST /routes/:id/stops,
     as Verity and Athens were on 11/7) never reached a phone, so it is taken over here: on this driver's route it is
     the stop this sends, on another driver's route it is removed in the same batch. A SENT stop is refused by name. */
  const { results: onRoutes = [] } = await db.prepare(
    `SELECT s.id, s.status, s.version, s.operational_snapshot_json IS NULL AS unsent_snap, r.driver_id, r.route_date,
            d.display_name
       FROM route_stops s JOIN routes r ON r.id = s.route_id LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.order_id = ? AND r.status != 'CANCELED' AND s.status = 'PENDING'`).bind(orderId).all().catch(() => ({ results: [] }));
  const unsentHere = [];
  const unsentElsewhere = [];
  for (const r of onRoutes) {
    const unsent = Number(r.version || 0) === 0 || Number(r.unsent_snap) === 1;
    if (r.route_date !== date) {
      return { refuse: { code: 'ON_ANOTHER_DAY', says: (order.customer_name || 'That order') + ' is on ' + first(r.display_name) +
        '’s route for ' + r.route_date + '. Take it off that day first.' } };
    }
    if (!unsent) {
      return { refuse: { code: 'ALREADY_ON_A_ROUTE', says: (order.customer_name || 'That order') + ' is already on ' +
        first(r.display_name) + '’s phone.' } };
    }
    if (String(r.driver_id) === String(driverId)) unsentHere.push(r.id); else unsentElsewhere.push(r.id);
  }
  const day = await readDriverDay(db, env, { date, driverId, extraOrderIds: [orderId], ignoreStopIds: unsentHere, nowMs, syntheticRoad });
  if (day.refuse) return day;
  return { ...day, order, unsentElsewhere };
}

/* ONE DRIVER'S DAY AS IT IS NOW (shared by ADD TO DRIVER NOW and DRIVER IS OUT, day-recovery-1): his route, his stops
   (worked or not), his stated hours, his truck, where he is, what is on his truck, the promises of his customers and of
   `extraOrderIds` (orders being brought to him). `ignoreStopIds` are stops of his that the caller is replacing.
   A driver with no route yet is fine when he said YES (a spare driver brought in for the day). */
export async function readDriverDay(db, env, { date, driverId, extraOrderIds = [], ignoreStopIds = [], nowMs, syntheticRoad = false }) {
  const sent = await committedPlan(db, date).catch(() => null);
  const driver = await db.prepare(`SELECT id, display_name, active FROM drivers WHERE id = ?`).bind(driverId).first();
  if (!driver) return { refuse: { code: 'UNKNOWN_DRIVER', says: 'That driver is not on the roster.' } };
  const route = await db.prepare(
    `SELECT * FROM routes WHERE route_date = ? AND driver_id = ? AND status != 'CANCELED'`).bind(date, driverId).first();
  if (!sent || !(sent.assignments || []).length) {
    if (!route || String(route.status).toUpperCase() !== 'APPROVED') {
      return { refuse: { code: 'NOT_SENT', says: 'This day has not been sent yet. Arrange it on ROUTES and send it there.' } };
    }
  }
  if (route && String(route.status).toUpperCase() !== 'APPROVED') {
    return { refuse: { code: 'ROUTE_NOT_SENT', says: first(driver.display_name) + '’s route is not sent yet. Send the day on ROUTES first.' } };
  }
  const avail = await db.prepare(`SELECT response, requested_start, estimated_end, end_is_hard, end_measure FROM driver_availability
    WHERE driver_id = ? AND delivery_date = ?`).bind(driverId, date).first().catch(() => null);
  if (!route && !(avail && String(avail.response).toUpperCase() === 'YES')) {
    return { refuse: { code: 'DRIVER_NOT_ON_DAY', says: first(driver.display_name) + ' is not driving this day (no YES on file). Record his answer first.' } };
  }
  const { results: stops = [] } = route ? await db.prepare(
    `SELECT s.*, o.customer_name, o.time_commitment, o.time_window, o.package, o.service, o.custom_pieces,
            o.geocode_lat AS lat, o.geocode_lng AS lng, o.address, o.wood_type AS order_wood,
            o.planned_date, o.requested_date,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
               AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE', 'ETA_SENT', 'STARTED_DRIVING', 'UNDO')) AS started_n,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
               AND e.event_type IN ('ETA_SENT', 'STARTED_DRIVING')) AS driving_n
       FROM route_stops s JOIN orders o ON o.id = s.order_id
      WHERE s.route_id = ? ORDER BY s.stop_sequence, s.created_at`).bind(route.id).all() : { results: [] };
  if (stops.some((s) => s.visit_key !== null && s.visit_key !== undefined)) {
    return { refuse: { code: 'SPLIT_ORDER', says: first(driver.display_name) + '’s route carries an order in trips or parts. Add this one with REVIEW REPAIR instead.' } };
  }
  for (const s of stops) { s.started = Number(s.started_n || 0) > 0; s.driving = Number(s.driving_n || 0) > 0; }
  /* A stop the caller is replacing (the never-sent stop of the order being added) is not a stop he already has. */
  for (let i = stops.length - 1; i >= 0; i--) if (ignoreStopIds.includes(stops[i].id)) stops.splice(i, 1);
  const truck = (await trucksByDriver(db, { date })).get(driverId) || null;
  const std = await getActiveStandards(db);
  const wood = await woodContext(db);
  const barn = await readBarnSettings(db);
  const assumptions = defaultAssumptions(assumptionOverrides(barn));
  const ids = [...new Set([...stops.map((s) => s.order_id), ...extraOrderIds])];
  const items = ids.length ? await selectIn(db, (q) => `SELECT order_id, package, quantity, custom_pieces FROM order_items
    WHERE order_id IN (${q}) ORDER BY order_id, seq`, ids).catch(() => []) : [];
  const itemsOf = new Map();
  for (const it of items) { if (!itemsOf.has(it.order_id)) itemsOf.set(it.order_id, []); itemsOf.get(it.order_id).push(it); }
  const told = ids.length ? await toldFor(db, ids, date).catch(() => new Map()) : new Map();
  const anchor = await liveAnchor(db, { date, driverId, routeId: route ? route.id : null, stops, nowMs });
  const inventory = await onboardInventory(db, date, { std }).catch(() => new Map());
  return { sent, driver, route, stops, avail, truck, std, wood, barn, assumptions, itemsOf, told, anchor,
    inventory: inventory.get(driverId) || null, syntheticRoad };
}

export function serviceOf(world, o, orderId) {
  const lines = world.itemsOf.get(orderId) || null;
  return (lines && lines.length
    ? serviceMinutesForItems(lines.map((i) => ({ package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces })),
        o.service, world.assumptions, world.std)
    : serviceMinutesFor(o.package, o.service, world.assumptions)) || 45;
}
export function jeOf(world, o, orderId) {
  const ostd = forWood(world.std, world.wood.of({ wood_type: o.wood_type || o.order_wood || null, planned_date: null }));
  const lines = world.itemsOf.get(orderId) || null;
  if (lines && lines.length) return lines.reduce((n, it) => n + (Number(it.quantity) || 1) * juniorEquivalent(it.package, ostd, it.custom_pieces), 0);
  return juniorEquivalent(o.package, ostd, o.custom_pieces);
}

/* ---------------------------------------------------------------------------------------------------------------
   THE WALK: from where he is now, through the stops in the order given, timed and judged
   --------------------------------------------------------------------------------------------------------------- */
export async function roadFor(env, db, world, nowMs, date, extraOrders) {
  const barnPt = await homeBasePoint(db);
  const points = [barnPt || { address: '' }];
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const coords = [barnPt && Number.isFinite(barnPt.latitude) ? { lat: barnPt.latitude, lng: barnPt.longitude } : null];
  const index = new Map();
  let anchorIdx = null;
  const origins = [];
  if (world.anchor.point && world.anchor.point !== 'BARN' && !world.anchor.point.order_id && Number.isFinite(world.anchor.point.lat)) {
    const g = gpsPoint(world.anchor.point.lat, world.anchor.point.lng);
    if (g) { anchorIdx = points.length; origins.push(points.length); points.push(g);
      coords.push({ lat: world.anchor.point.lat, lng: world.anchor.point.lng }); }
  }
  for (const s of [...world.stops, ...extraOrders]) {
    if (index.has(s.order_id)) continue;
    index.set(s.order_id, points.length);
    points.push(orderMatrixPoint({ address: s.address, geocode_lat: s.lat, geocode_lng: s.lng }));
    const la = num(s.lat), ln = num(s.lng);
    coords.push(la !== null && ln !== null && !(la === 0 && ln === 0) ? { lat: la, lng: ln } : null);
  }
  let matrix = null, basis = 'ESTIMATED';
  try {
    const road = await computeTravelMatrix(env, db, points, { mode: 'ROAD_NETWORK', syntheticRoad: !!world.syntheticRoad,
      departAt: new Date(nowMs).toISOString(), originsOnly: origins, screen: 'live-add', date });
    if (road && road.ok && road.matrix) { matrix = road.matrix; basis = road.matrix.basis || 'ROAD'; }
    else if (road && road.fallback_matrix) { matrix = road.fallback_matrix; basis = 'ESTIMATED'; }
  } catch { matrix = null; }
  const ll = (i) => coords[i] || null;
  const nowMin = businessMinutes(new Date(nowMs));
  const leg = (a, b) => {
    if (a === null || b === null || a === undefined || b === undefined) return 15;
    if (a === b) return 0;
    if (matrix) { try { const m = matrix.minutes(a, b, nowMin); if (Number.isFinite(m)) return m; } catch { /* estimate */ } }
    const pa = ll(a), pb = ll(b);
    /* An honest estimate from the map distance: ~35 mph on the road, 1.3x the straight line. */
    if (pa && pb) return Math.max(3, Math.round(haversineMetres(pa.lat, pa.lng, pb.lat, pb.lng) * 1.3 / 1609.34 / 35 * 60));
    return a === 0 || b === 0 ? 15 : 12;
  };
  return { leg, index, anchorIdx, basis };
}

/* One arrangement: `open` (the stops still to come, new one inside, each { order_id, load_index, ... }) walked from
   the anchor. Returns per-stop times and verdicts, the warnings, and the finish. */
export function walk(world, road, nowMs, open, { lockedFirst = [] } = {}) {
  const nowMin = businessMinutes(new Date(nowMs));
  const a = world.anchor;
  let t = nowMin;
  let cur = a.point === 'BARN' || !a.point ? 0 : (a.point.order_id ? road.index.get(a.point.order_id) : road.anchorIdx);
  if (a.kind === 'DRIVING_TO') cur = a.from_order_id ? road.index.get(a.from_order_id) : 0;
  if (cur === undefined || cur === null) cur = 0;
  const atBarnStart = cur === 0;
  /* Before the day starts, the barn time he was told is the floor. */
  if (atBarnStart && a.kind === 'BARN' && !a.at_ms) {
    const startMin = world.avail && world.avail.requested_start ? hhmmToMinutes(world.avail.requested_start, null) : null;
    if (Number.isFinite(startMin) && startMin > t) t = startMin;
  }
  let curLoad = a.current_load;
  const loaded = new Set(a.left_loads || []);
  const rows = [];
  const warnings = [];
  const loadMinutes = (je) => Math.round(world.assumptions.loadWorkBaseMinutes + world.assumptions.loadWorkPerJEMinutes * je);
  const jeByLoad = new Map();
  for (const s of open) jeByLoad.set(s.load_index, (jeByLoad.get(s.load_index) || 0) + (s.je || 0));
  const latestBarn = world.barn.latest_return_min;
  for (const s of [...lockedFirst, ...open]) {
    const idx = road.index.get(s.order_id);
    let barnBefore = false;
    if (s.locked) curLoad = s.load_index;
    if (!s.locked && curLoad !== s.load_index) {
      /* A barn trip: drive back, load this load, drive on. The load he is out with (or loading) is on the truck. */
      {
        barnBefore = true;
        t += road.leg(cur, 0);
        if (t > latestBarn + 0.5) {
          warnings.push({ kind: 'BARN_LATE', order_id: s.order_id,
            what: 'He would be back at the barn about ' + clock(t) + ', after the barn’s ' + clock(latestBarn) + ' limit, to load ' + (s.customer_name || 'this stop') + '.' });
        }
        t += loadMinutes(jeByLoad.get(s.load_index) || s.je || 1);
        cur = 0;
        curLoad = s.load_index;
        loaded.add(s.load_index);
      }
    }
    let arrive;
    if (s.locked && s.arrived_min !== null && s.arrived_min !== undefined) arrive = s.arrived_min;
    else if (s.locked && a.kind === 'DRIVING_TO' && s.order_id === a.driving_target && a.at_ms) {
      /* He set off at a known time from a known place: there when that drive is done, and never before now. */
      arrive = Math.max(nowMin + 1, businessMinutes(new Date(a.at_ms)) + road.leg(cur, idx));
    } else arrive = t + road.leg(cur, idx);
    const service = s.service || 45;
    const p = s.promise;
    const j = judgePromise(p, arrive, (st) => st + service);
    const start = s.locked && s.arrived_min !== null && s.arrived_min !== undefined ? arrive : j.start;
    let finish = start + service;
    if (s.locked && finish < nowMin) finish = nowMin;           /* still there: not done yet */
    rows.push({ order_id: s.order_id, customer_name: s.customer_name || null, is_new: !!s.is_new, locked: !!s.locked,
      load_index: s.load_index, barn_before: barnBefore, arrive_min: Math.round(arrive), finish_min: Math.round(finish),
      arrive: clock(arrive), finish: clock(finish), wait_min: Math.round(j.wait_min || 0),
      was_arrive: Number.isFinite(s.was_arrive) ? clock(s.was_arrive) : null,
      promise: p ? { text: p.text, measures: p.measures, source: p.source } : null,
      verdict: j.verdict, late_min: j.late_min });
    if (j.verdict === 'LATE') {
      warnings.push({ kind: 'BREAKS_PROMISE', order_id: s.order_id,
        what: (s.customer_name || 'A customer') + ' was promised ' + (p.measures === 'ARRIVAL' ? 'an arrival ' : 'done by ') +
          p.text + '; he would ' + (p.measures === 'ARRIVAL' ? 'get there about ' + clock(arrive) : 'finish about ' + clock(finish)) +
          ' (' + j.late_min + ' min late).' });
    }
    t = finish;
    cur = idx;
  }
  const lastFinish = rows.length ? rows[rows.length - 1].finish_min : null;
  /* HIS END IS HIS LAST DELIVERY DONE (owner pay rule 11/2), checked against the end he said. Only a hard end binds.
     WHERE IT IS MEASURED (day-recovery-1, 0124 end_measure): LAST_DELIVERY (the default: "till 4" and he goes home) at
     his last stop's finish; BACK_AT_BARN with the drive back to the barn added. */
  const endMin = world.avail && world.avail.estimated_end ? hhmmToMinutes(world.avail.estimated_end, null) : null;
  const hardEnd = !!(world.avail && Number(world.avail.end_is_hard));
  const atBarn = String((world.avail && world.avail.end_measure) || '').toUpperCase() === 'BACK_AT_BARN';
  const measured = Number.isFinite(lastFinish) && atBarn ? Math.round(lastFinish + road.leg(cur, 0)) : lastFinish;
  const notes = [];
  const blocks = [];
  if (Number.isFinite(endMin) && Number.isFinite(measured) && measured > endMin + 0.5) {
    if (hardEnd) {
      /* OWNER HARD RULE 10/30: a driver's stated end is never exceeded; overflow means ask Bray. Measured at his LAST
         DELIVERY DONE (the pay rule) unless he said he must be back at the barn by it. A refusal, not a warning: no typed
         reason gets past it. */
      blocks.push({ kind: 'PAST_DRIVER_END', stated_end: clock(endMin), needs_until: clock(measured), needs_until_min: measured,
        end_measure: atBarn ? 'BACK_AT_BARN' : 'LAST_DELIVERY',
        what: 'Past ' + first(world.driver.display_name) + '\u2019s stated end ' + clock(endMin) + ': ' +
          (atBarn ? 'he would be back at the barn about ' : 'his last delivery would be done about ') +
          clock(measured) + '. Ask Bray, or ask ' + first(world.driver.display_name) + ' to extend.' });
    } else {
      notes.push(first(world.driver.display_name) + ' thought he would be done about ' + clock(endMin) + '; this makes it about ' + clock(measured) + '.');
    }
  }
  return { rows, warnings, blocks, notes, last_finish_min: lastFinish, last_finish: clock(lastFinish),
    end_measure: atBarn ? 'BACK_AT_BARN' : 'LAST_DELIVERY', end_check_min: measured };
}

/* ---------------------------------------------------------------------------------------------------------------
   THE PREVIEW
   --------------------------------------------------------------------------------------------------------------- */
export async function liveAddPreview(db, env, { date, driverId, orderId, position = null, newLoad = null,
  nowMs = Date.now(), syntheticRoad = false }) {
  const world = await readWorld(db, env, { date, driverId, orderId, nowMs, syntheticRoad });
  if (world.refuse) return { ok: false, ...world.refuse };
  const { order, stops, driver } = world;
  const capacity = capacityOf(world.truck);
  if (!(capacity > 0)) {
    return { ok: false, code: 'NO_TRUCK', says: first(driver.display_name) + ' has no truck HSF can plan with today. Fix the truck first.' };
  }
  const newOne = { order_id: order.id, customer_name: order.customer_name, lat: order.geocode_lat, lng: order.geocode_lng,
    address: order.address, is_new: true,
    service: serviceOf(world, order, order.id), je: round2(jeOf(world, order, order.id)),
    promise: promiseOf(order, world.told.get(order.id)) };
  if (!(newOne.je > 0)) return { ok: false, code: 'NO_SIZE', says: (order.customer_name || 'That order') + ' has no size HSF can read. Fix the order first.' };

  /* His stops: history (done, closed), locked (he has started it), and the ones still to come, in the sent order. */
  const history = stops.filter((s) => ['COMPLETE', 'CANCELED', 'SKIPPED'].includes(String(s.status).toUpperCase()));
  const pending = stops.filter((s) => String(s.status).toUpperCase() === 'PENDING');
  const anchorStop = world.anchor.stop_id || null;
  const locked = pending.filter((s) => s.started || (s.id === anchorStop && world.anchor.kind !== 'LAST_STOP'));
  const open = pending.filter((s) => !locked.includes(s));
  const entry = (s) => ({ order_id: s.order_id, stop_id: s.id, customer_name: s.customer_name, lat: s.lat, lng: s.lng,
    address: s.address,
    load_index: Number(s.load_index) || 1, je: Number(s.load_je) || round2(jeOf(world, s, s.order_id)),
    service: serviceOf(world, s, s.order_id),
    /* No planned time is no time (Number(null) is 0, which read as "was 12:00 AM"; move-stop-1). */
    was_arrive: s.planned_arrival_min === null || s.planned_arrival_min === undefined ? NaN : Number(s.planned_arrival_min),
    promise: promiseOf(s, world.told.get(s.order_id)) });
  const lockedEntries = locked.map((s) => ({ ...entry(s), locked: true,
    arrived_min: world.anchor.stop_id === s.id && world.anchor.kind === 'AT_CUSTOMER' && world.anchor.at_ms
      ? businessMinutes(new Date(world.anchor.at_ms)) : null }));
  const openEntries = open.map(entry);
  const road = await roadFor(env, db, world, nowMs, date, [newOne]);

  /* The load he is on now, else the load of the next stop, else 1. */
  const curLoad = lockedEntries.length ? lockedEntries[lockedEntries.length - 1].load_index
    : (world.anchor.current_load || (openEntries[0] ? openEntries[0].load_index : Math.max(1, ...history.map((s) => Number(s.load_index) || 1))));

  /* One arrangement = the new stop at `pos` among the stops still to come, on the load before it, or on a new load
     of its own (a barn trip right before it; every later stop moves one load on). */
  const arrange = (pos, ownLoad) => {
    const list = openEntries.map((e) => ({ ...e }));
    const prev = pos > 0 ? list[pos - 1] : (lockedEntries.length ? lockedEntries[lockedEntries.length - 1] : null);
    const baseLoad = prev ? prev.load_index : (list[0] ? list[0].load_index : curLoad);
    const n = { ...newOne };
    if (ownLoad) {
      n.load_index = baseLoad + 1;
      for (let i = pos; i < list.length; i++) list[i].load_index += 1;
    } else {
      n.load_index = baseLoad;
    }
    list.splice(pos, 0, n);
    return list;
  };
  /* Is the wood there? A load already out of the barn has only its own wood plus what is spare aboard
     (onboard-inventory.mjs: a canceled customer's wood counts); a load still to be loaded must fit the truck. */
  const woodWarnings = (list) => {
    const out = [];
    const n = list.find((x) => x.is_new);
    const sameLoad = list.filter((x) => x.load_index === n.load_index);
    const leftAlready = (world.anchor.left_loads || []).includes(n.load_index) && !world.anchor.at_barn_now &&
      world.anchor.current_load === n.load_index;
    if (leftAlready) {
      const can = canServeFromOnboard(world.inventory, n.je, { currentTruck: world.truck });
      if (!can.ok) out.push({ kind: 'NOT_ON_TRUCK', what: 'The wood for ' + (n.customer_name || 'this order') + ' is not on ' +
        first(driver.display_name) + '’s truck: ' + can.why + ' Choose "Barn trip first".' });
    } else {
      const total = round2(sameLoad.reduce((x, s) => x + (s.je || 0), 0) +
        lockedEntries.filter((x) => x.load_index === n.load_index).reduce((x, s) => x + (s.je || 0), 0));
      if (total > capacity + 0.05) out.push({ kind: 'OVER_TRUCK', what: 'That load would be ' + total + ' Juniors and ' +
        first(driver.display_name) + '’s truck carries ' + round2(capacity) + '. Choose "Barn trip first".' });
    }
    return out;
  };
  const evaluate = (pos, ownLoad) => {
    const list = arrange(pos, ownLoad);
    const w = walk(world, road, nowMs, list, { lockedFirst: lockedEntries });
    const warnings = [...woodWarnings(list), ...w.warnings];
    return { pos, ownLoad, list, walk: w, warnings };
  };
  const options = [];
  for (let pos = 0; pos <= openEntries.length; pos++) for (const own of [false, true]) options.push(evaluate(pos, own));
  const baseline = walk(world, road, nowMs, openEntries.map((e) => ({ ...e })), { lockedFirst: lockedEntries });
  const score = (o) => [o.walk.blocks.length * 1000 + o.warnings.length, o.walk.last_finish_min ?? 1e9];
  const best = options.slice().sort((a, b) => {
    const x = score(a), y = score(b);
    return x[0] - y[0] || x[1] - y[1] || (a.ownLoad === b.ownLoad ? 0 : a.ownLoad ? 1 : -1) || a.pos - b.pos;
  })[0];
  const wantPos = position === null || position === undefined || position === '' ? best.pos
    : Math.max(0, Math.min(openEntries.length, Math.round(Number(position))));
  const wantOwn = newLoad === null || newLoad === undefined ? (position === null || position === undefined || position === ''
    ? best.ownLoad : (options.find((o) => o.pos === wantPos && !o.ownLoad).warnings.some((w) => w.kind === 'OVER_TRUCK' || w.kind === 'NOT_ON_TRUCK')))
    : !!newLoad;
  const chosen = options.find((o) => o.pos === wantPos && o.ownLoad === wantOwn);

  const slotLabel = (pos) => pos === 0 ? (lockedEntries.length ? 'Right after ' + (lockedEntries[lockedEntries.length - 1].customer_name || 'this stop') : 'First')
    : 'After ' + (openEntries[pos - 1].customer_name || 'stop ' + pos);
  const slots = [];
  for (let pos = 0; pos <= openEntries.length; pos++) {
    const plain = options.find((o) => o.pos === pos && !o.ownLoad);
    const own = options.find((o) => o.pos === pos && o.ownLoad);
    slots.push({ position: pos, label: slotLabel(pos), last_finish: plain.walk.last_finish,
      warnings: plain.warnings.length, barn_trip_warnings: own.warnings.length, past_end: plain.walk.blocks.length > 0,
      suggested: pos === best.pos });
  }
  const added = Number.isFinite(baseline.last_finish_min) && Number.isFinite(chosen.walk.last_finish_min)
    ? Math.max(0, chosen.walk.last_finish_min - baseline.last_finish_min) : null;
  const doneRows = history.map((s) => ({ order_id: s.order_id, customer_name: s.customer_name || null,
    status: String(s.status).toUpperCase() === 'COMPLETE' ? 'DONE' : 'CLOSED', load_index: Number(s.load_index) || 1 }));
  const nn = chosen.walk.rows.find((r) => r.is_new) || {};
  return {
    ok: true,
    delivery_date: date,
    driver: { id: driver.id, name: driver.display_name },
    order: { id: order.id, customer_name: order.customer_name, je: newOne.je, service_minutes: newOne.service,
      promise: newOne.promise ? { text: newOne.promise.text, measures: newOne.promise.measures } : null,
      items: itemsSummary((world.itemsOf.get(order.id) || []).map((i) => ({ package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces }))) || order.package || null },
    anchor: { kind: world.anchor.kind, says: world.anchor.says },
    route_id: world.route ? world.route.id : null,
    route_version: world.route ? Number(world.route.version || 0) : 0,
    position: chosen.pos, new_load: chosen.ownLoad,
    suggested: { position: best.pos, new_load: best.ownLoad },
    slots,
    done: doneRows,
    stops: chosen.walk.rows,
    new_stop: { arrive: nn.arrive || null, finish: nn.finish || null, barn_before: !!nn.barn_before, load_index: nn.load_index || null },
    last_finish: chosen.walk.last_finish,
    added_minutes: added,
    stated_end: world.avail && world.avail.estimated_end ? clock(hhmmToMinutes(world.avail.estimated_end, null)) : null,
    stated_end_is_hard: !!(world.avail && Number(world.avail.end_is_hard)),
    warnings: chosen.warnings,
    /* A REFUSAL (owner hard rule 10/30): past his stated end. SEND is refused until he agrees to a later end
       (POST { action: 'EXTEND_END' }) or the stop goes where it fits. */
    blocked: chosen.walk.blocks.length ? chosen.walk.blocks[0] : null,
    notes: chosen.walk.notes,
    needs_reason: chosen.warnings.length > 0,
    road_basis: road.basis,
    says: (order.customer_name || 'The order') + ' about ' + (nn.arrive || '?') + (nn.barn_before ? ' (barn trip first)' : '') +
      ' on ' + first(driver.display_name) + '’s route; his last delivery done about ' + (chosen.walk.last_finish || '?') + '.' +
      (chosen.walk.blocks.length ? ' ' + chosen.walk.blocks[0].what
        : chosen.warnings.length ? ' ' + chosen.warnings.length + (chosen.warnings.length === 1 ? ' thing breaks' : ' things break') + ': say why to send it anyway.' : ' Every promise holds.'),
    _arrangement: chosen.list, _locked: lockedEntries, _history: history, _world: world
  };
}

/* What a preview looks like to the screen: everything but the private working parts. */
export function publicPreview(p) {
  if (!p || !p.ok) return p;
  const { _arrangement, _locked, _history, _world, ...rest } = p;
  return rest;
}

/* ---------------------------------------------------------------------------------------------------------------
   SEND
   --------------------------------------------------------------------------------------------------------------- */
export async function liveAddCommit(db, env, { date, driverId, orderId, position, newLoad, routeVersion, reason,
  nowMs = Date.now(), syntheticRoad = false, actorId = 'operator' }) {
  const p = await liveAddPreview(db, env, { date, driverId, orderId, position, newLoad, nowMs, syntheticRoad });
  if (!p.ok) return { ok: false, status: 409, code: p.code, says: p.says };
  if (routeVersion !== null && routeVersion !== undefined && Number(routeVersion) !== p.route_version) {
    return { ok: false, status: 409, code: 'ROUTE_CHANGED', says: first(p.driver.name) + '’s route changed since you looked. Here is the new picture; check it and send again.',
      preview: publicPreview(p) };
  }
  if (p.blocked) {
    return { ok: false, status: 409, code: 'PAST_DRIVER_END', says: p.blocked.what, preview: publicPreview(p) };
  }
  const why = String(reason || '').replace(/\s+/g, ' ').trim();
  if (p.needs_reason && why.length < LIVE_ADD_REASON_MIN) {
    return { ok: false, status: 409, code: 'NEEDS_REASON', says: 'This breaks ' + (p.warnings.length === 1 ? 'one thing' : p.warnings.length + ' things') +
      '. Type why it is OK to send it anyway (for example "Bowman said yes by phone").', preview: publicPreview(p) };
  }
  const world = p._world;
  const timesByOrder = new Map(p.stops.map((r) => [r.order_id, r]));
  /* His route, in the order shown: history as it is (buildCommit leaves a COMPLETE stop alone and skips a closed one),
     then the started stops and the ones still to come with the ETAs shown, on the loads shown. */
  const histStops = p._history.filter((s) => String(s.status).toUpperCase() !== 'CANCELED').map((s) => ({
    order_id: s.order_id, load_index: Number(s.load_index) || 1,
    planned_arrival_min: s.planned_arrival_min ?? null, planned_departure_min: s.planned_departure_min ?? null }));
  const live = [...p._locked, ...p._arrangement].map((e) => {
    const t = timesByOrder.get(e.order_id) || {};
    return { order_id: e.order_id, load_index: e.load_index,
      planned_arrival_min: Number.isFinite(t.arrive_min) ? t.arrive_min : null,
      planned_departure_min: Number.isFinite(t.finish_min) ? t.finish_min : null };
  });
  let baseline = {};
  try { baseline = JSON.parse((world.route && world.route.planned_schedule_json) || 'null') || {}; } catch { baseline = {}; }
  const assignment = { driver_id: driverId, explicit_loads: true, times_basis: 'LIVE_ADD',
    starts_at_barn: baseline.starts_at_barn || null, finishes: p.last_finish || baseline.finishes || null,
    paid_minutes: baseline.paid_minutes ?? null, load_segments: baseline.load_segments || null,
    stops: [...histStops, ...live] };
  const { statements, committedState } = await buildCommit(db, { date, assignments: [assignment], actorId, onlyDriverIds: [driverId] });
  /* A never-sent stop of this order on another driver's route goes, in the same batch (it never reached a phone). */
  for (const id of world.unsentElsewhere || []) {
    statements.unshift(db.prepare(`DELETE FROM route_stops WHERE id = ? AND status = 'PENDING' AND
      (version = 0 OR operational_snapshot_json IS NULL)`).bind(id));
  }

  const ts = nowIso();
  const inputHash = await computeInputHash(db, date).catch(() => null);
  /* The whole day's commitment, with only his route replaced, so the next approval's "promised" set is the real one. */
  const prev = await db.prepare(`SELECT committed_state_json FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED'
    ORDER BY created_at DESC LIMIT 1`).bind(date).first().catch(() => null);
  let prevState = null;
  try { prevState = prev && prev.committed_state_json ? JSON.parse(prev.committed_state_json) : null; } catch { prevState = null; }
  const dayState = { delivery_date: date, live_add: true,
    routes: [...((prevState && prevState.routes) || []).filter((r) => String(r.driver_id) !== String(driverId)), ...committedState.routes],
    removed_stops: committedState.removed_stops || [], canceled_routes: [] };
  const commitId = newId('pcm');
  const liveId = newId('lad');
  const routeOut = committedState.routes.find((r) => String(r.driver_id) === String(driverId)) || {};
  const result = { live_add_id: liveId, delivery_date: date, driver_id: driverId, order_id: orderId,
    route_id: routeOut.route_id || p.route_id, route_version: routeOut.version || null, sent_at: ts,
    stops: (routeOut.stops || []).length, warnings: p.warnings, override_reason: p.needs_reason ? why : null };
  statements.push(db.prepare(
    `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key, status, committed_state_json,
       result_json, statement_count, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'COMMITTED', ?, ?, ?, ?, ?)`
  ).bind(commitId, date, 'live_add_' + liveId, inputHash || '-', 'live_add:' + liveId, JSON.stringify(dayState),
    JSON.stringify(result), statements.length + 3, ts, actorId));
  statements.push(db.prepare(
    `INSERT INTO live_adds (id, delivery_date, driver_id, route_id, order_id, position, new_load, route_version,
       anchor_kind, warnings_json, override_reason, preview_json, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(liveId, date, driverId, result.route_id || '-', orderId, p.position, p.new_load ? 1 : 0, result.route_version,
    p.anchor.kind, JSON.stringify(p.warnings), p.needs_reason ? why : null,
    JSON.stringify({ stops: p.stops, last_finish: p.last_finish, says: p.says, road_basis: p.road_basis }), actorId, ts));
  /* A same-day order the Operator adds today is booked on today (it may have been typed for another day). */
  statements.push(db.prepare(`UPDATE orders SET planned_date = ?, updated_at = ? WHERE id = ?
    AND COALESCE(planned_date, requested_date, '') != ?`).bind(date, ts, orderId, date));
  statements.push(auditStatement(db, { actorType: OPERATOR_ACTOR, actorId, action: 'LIVE_ADD', entityType: 'route',
    entityId: result.route_id || null, before: { route_version: p.route_version },
    after: { order_id: orderId, position: p.position, new_load: p.new_load, warnings: p.warnings.map((w) => w.kind),
      reason: p.needs_reason ? why : null } }));
  try {
    await db.batch(statements);
  } catch (err) {
    return { ok: false, status: 500, code: 'NOT_SENT', says: 'Nothing was sent and nothing changed. ' + String((err && err.message) || err) };
  }
  return { ok: true, ...result, preview: publicPreview(p),
    says: (p.order.customer_name || 'The order') + ' is on ' + first(p.driver.name) + '’s phone, about ' +
      (p.new_stop.arrive || '?') + '. Nobody else moved.' };
}

/* ---------------------------------------------------------------------------------------------------------------
   WHAT CAN BE ADDED, AND TO WHOM (the flow's first two screens)
   --------------------------------------------------------------------------------------------------------------- */
export async function liveAddChoices(db, { date, nowMs = Date.now() }) {
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.package, o.address, o.time_commitment, o.time_window, o.order_status, o.created_at,
            COALESCE(o.planned_date, o.requested_date) AS on_date
       FROM orders o
      WHERE o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0 AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.order_status IN ('NEW', 'ACKNOWLEDGED', 'ASSIGNED')
        AND COALESCE(o.planned_date, o.requested_date) = ?
        AND NOT EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                         WHERE s.order_id = o.id AND r.status != 'CANCELED' AND s.status = 'PENDING'
                           AND s.version > 0 AND s.operational_snapshot_json IS NOT NULL)
      ORDER BY o.created_at DESC`).bind(date).all().catch(() => ({ results: [] }));
  const items = orders.length ? await selectIn(db, (q) => `SELECT order_id, package, quantity, custom_pieces FROM order_items
    WHERE order_id IN (${q}) ORDER BY order_id, seq`, orders.map((o) => o.id)).catch(() => []) : [];
  const itemsOf = new Map();
  for (const it of items) { if (!itemsOf.has(it.order_id)) itemsOf.set(it.order_id, []); itemsOf.get(it.order_id).push(it); }
  const { results: drivers = [] } = await db.prepare(
    `SELECT d.id, d.display_name, r.id AS route_id, r.status AS route_status,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status = 'PENDING') AS left_n,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status = 'COMPLETE') AS done_n,
            a.estimated_end, a.end_is_hard, a.response
       FROM drivers d
       LEFT JOIN routes r ON r.driver_id = d.id AND r.route_date = ? AND r.status = 'APPROVED'
       LEFT JOIN driver_availability a ON a.driver_id = d.id AND a.delivery_date = ?
      WHERE d.active = 1 AND (r.id IS NOT NULL OR a.response = 'YES')
        /* A driver who is out for the day (day-recovery-1 DRIVER IS OUT) takes nothing more. */
        AND NOT EXISTS (SELECT 1 FROM driver_outs x WHERE x.driver_id = d.id AND x.delivery_date = ?)
      ORDER BY d.display_name`).bind(date, date, date).all().catch(() => ({ results: [] }));
  const sent = await db.prepare(`SELECT COUNT(*) AS n FROM routes WHERE route_date = ? AND status = 'APPROVED'`).bind(date).first()
    .catch(() => ({ n: 0 }));
  return {
    delivery_date: date,
    today: businessDate(new Date(nowMs)) === date,
    sent: Number((sent && sent.n) || 0) > 0,
    orders: orders.map((o) => ({ order_id: o.id, customer_name: o.customer_name, address: o.address || null,
      items: itemsSummary((itemsOf.get(o.id) || []).map((i) => ({ package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces }))) || o.package || null,
      window: o.time_commitment || o.time_window || null })),
    drivers: drivers.map((d) => ({ driver_id: d.id, name: d.display_name, has_route: !!d.route_id,
      stops_left: Number(d.left_n || 0), stops_done: Number(d.done_n || 0),
      stated_end: d.estimated_end ? clock(hhmmToMinutes(d.estimated_end, null)) : null, end_is_hard: !!Number(d.end_is_hard) }))
  };
}

/* HE AGREED TO A LATER END (live-dispatch-1): the one tap after a PAST_DRIVER_END refusal, when the driver said yes. Through
   the one availability writer (availability-state.mjs recordAnswer): still CAN DRIVE, his start as it was, the new end
   stated and hard, audited with the reason. Then the Operator asks for the preview again. */
export async function extendDriverEnd(db, { date, driverId, newEnd, actor = 'operator' }) {
  if (!/^\d{1,2}:\d{2}$/.test(String(newEnd || ''))) return { ok: false, status: 400, code: 'BAD_TIME', says: 'Give the new end like 21:30.' };
  const row = await db.prepare(`SELECT response, requested_start, estimated_end FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`)
    .bind(driverId, date).first().catch(() => null);
  if (!row || String(row.response).toUpperCase() !== 'YES') return { ok: false, status: 409, code: 'NOT_DRIVING', says: 'He has no yes on file for this day.' };
  const [h, m] = String(newEnd).split(':').map(Number);
  const end = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  if (row.estimated_end && end <= String(row.estimated_end)) return { ok: false, status: 400, code: 'NOT_LATER', says: 'The new end has to be later than ' + row.estimated_end + '.' };
  try {
    await recordAnswer(db, { date, driverId, state: 'CAN_DRIVE', window: { start: row.requested_start || null, end, end_is_hard: true },
      source: 'OWNER', actor, reason: 'He agreed to work until ' + end + ' for a same-day add (live-dispatch-1)' });
  } catch (err) {
    return { ok: false, status: 400, code: 'NOT_SAVED', says: String((err && err.message) || err) };
  }
  return { ok: true, estimated_end: end, says: 'Saved: he can work until ' + clock(h * 60 + m) + '. Check the times again, then send.' };
}
