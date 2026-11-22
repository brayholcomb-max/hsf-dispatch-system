/* MOVING STOPS FROM ONE DRIVER'S SENT ROUTE TO OTHER DRIVERS' PHONES — the shared core of DRIVER IS OUT (day-recovery-1,
 * driver-out.mjs: all of a driver's stops, and he leaves the crew) and MOVE A STOP (move-stop-1, move-stops.mjs: any of
 * his stops, and he stays). Factored out of driver-out.mjs so both doors rank, time, judge and write a move the same way.
 *
 *   dayDrivers        who is on the day: on a sent route, or said YES with no route (a spare, maybe left out of the crew).
 *   stopsToDo         a driver's PENDING stops on his sent route, each with what has been tapped on it.
 *   previewMoves      for each stop being moved, every possible receiver timed from where he is NOW with the live-add walk
 *                     (live-add.mjs: his phone, his last tap, the barn; a barn trip when the wood is not on his truck): the
 *                     effect on HIS day (added minutes, last delivery done, his stated end) and on his customers' TOLD
 *                     windows; the owner's choice (or a suggestion); every receiving route with its new times; the drafted
 *                     customer texts. Writes nothing.
 *   closeStatements   the moved stops leave the first route: removed with a tombstone (his phone is told), or kept CANCELED
 *                     with door_outcome DRIVER_OUT when something is recorded on them (0028's trigger keeps such a row).
 *   receiverCommit    each receiving driver's route through day-commit buildCommit scoped to him (onlyDriverIds): his stops
 *                     in the shown order with the shown loads and ETAs; NOBODY ELSE'S ROUTE IS TOUCHED.
 *   crewStatement / pinLiftStatement / dayCommitStatement   the crew, the pins of the moved orders to the first driver, and
 *                     the whole day's commitment (plan_commits) with only the changed routes replaced. */

import { selectIn } from './db.mjs';
import { buildCommit, computeInputHash } from './day-commit.mjs';
import { readDriverDay, roadFor, walk, serviceOf, jeOf, promiseOf } from './live-add.mjs';
import { canServeFromOnboard } from './onboard-inventory.mjs';
import { capacityOf } from './trucks.mjs';
import { readCrewIntent, normalizeIntent, isDefaultIntent } from './crew-intent.mjs';
import { recoveryText, TEXT_KINDS } from './recovery-texts.mjs';
import { clockFromMinutes, hhmmToMinutes } from './optimizer/adapter.mjs';
import { businessMinutes } from './business-date.mjs';
import { itemsSummary } from './order-items.mjs';
import { toldFor } from './time-windows.mjs';
import { DRIVES_SQL } from './roles.mjs';

export const HOLD = 'HOLD';
export const CANDIDATES_SHOWN = 4;

/* Taps that say nothing happened AT THE DOOR: a text about the drive, setting off, a take-back, a report to the office.
   Anything else recorded on a stop (ARRIVED, PARKED, UNLOAD_STARTED, DELIVERED, PHOTO, PAYMENT, COMPLETE, a review, a
   correction...) is work at the door, and a stop with work at the door is never moved by MOVE A STOP (move-stop-1). */
export const NOT_DOOR_WORK = ['CANCELLATION', 'ORDER_CHANGE', 'ETA_SENT', 'STARTED_DRIVING', 'UNDO', 'EXCEPTION', 'NOTE',
  'HELP_RELOAD', 'RELOAD', 'ROUTE_COMPLETE'];
const DOOR_WORDS = { ARRIVED: 'got there', PARKED: 'parked', UNLOAD_STARTED: 'started unloading', DELIVERED: 'delivered',
  PHOTO: 'took a photo', PAYMENT: 'recorded a payment', COMPLETE: 'finished it', REVIEW: 'recorded the review',
  REVIEW_STATUS: 'recorded the review', CORRECTION: 'corrected the order', DAMAGE: 'reported damage', COMPLAINT: 'reported a complaint',
  DOOR_CANCELED: 'closed it at the door' };

/* a < b, element by element (scores are small arrays of numbers, lower is better). */
const lexLess = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) return a[i] < b[i]; } return false; };
export const first = (name) => String(name || 'The driver').trim().split(/\s+/)[0];
const clock = (m) => (Number.isFinite(m) ? clockFromMinutes(m) : null);
const round2 = (n) => Math.round(Number(n) * 100) / 100;
/* A planned minute, or NaN when there is none (Number(null) is 0, which read as "12:00 AM"). */
const minOrNaN = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const etClock = (iso) => { const m = businessMinutes(new Date(iso)); return Number.isFinite(m) ? clockFromMinutes(m) : null; };

/* ---------------------------------------------------------------------------------------------------------------
   WHO IS ON THE DAY
   --------------------------------------------------------------------------------------------------------------- */
async function driversOut(db, date) {
  const { results = [] } = await db.prepare(`SELECT DISTINCT driver_id FROM driver_outs WHERE delivery_date = ?`).bind(date).all()
    .catch(() => ({ results: [] }));
  return new Set(results.map((r) => String(r.driver_id)));
}

/* Every driver with a sent route today or a YES (a spare): the drivers whose stops can be moved, and every possible
   receiver. `day_closed`: he tapped FINISH DAY (he takes nothing more). */
export async function dayDrivers(db, date) {
  const out = await driversOut(db, date);
  const crew = await readCrewIntent(db, date);
  const { results = [] } = await db.prepare(
    `SELECT d.id, d.display_name, r.id AS route_id, r.status AS route_status, r.version AS route_version,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status = 'PENDING') AS left_n,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status = 'COMPLETE') AS done_n,
            (SELECT c.closed_at FROM route_day_close c WHERE c.route_id = r.id) AS closed_at,
            a.response, a.requested_start, a.estimated_end, a.end_is_hard, a.end_measure
       FROM drivers d
       LEFT JOIN routes r ON r.driver_id = d.id AND r.route_date = ? AND r.status = 'APPROVED'
       LEFT JOIN driver_availability a ON a.driver_id = d.id AND a.delivery_date = ?
      WHERE d.active = 1 AND d.practice_session_id IS NULL AND ${DRIVES_SQL} AND (r.id IS NOT NULL OR a.response = 'YES')
      ORDER BY d.display_name`).bind(date, date).all().catch(() => ({ results: [] }));
  return results.map((d) => ({
    driver_id: d.id, name: d.display_name, has_route: !!d.route_id, route_id: d.route_id || null,
    route_version: d.route_id ? Number(d.route_version || 0) : 0,
    stops_left: Number(d.left_n || 0), stops_done: Number(d.done_n || 0),
    said_yes: String(d.response || '').toUpperCase() === 'YES',
    out: out.has(String(d.id)),
    day_closed: !!d.closed_at, day_closed_at: d.closed_at ? etClock(d.closed_at) : null,
    left_out_of_crew: crew.exclude.includes(String(d.id)),
    stated_end: d.estimated_end ? clock(hhmmToMinutes(d.estimated_end, null)) : null, end_is_hard: !!Number(d.end_is_hard),
    end_measure: String(d.end_measure || '').toUpperCase() === 'BACK_AT_BARN' ? 'BACK_AT_BARN' : 'LAST_DELIVERY'
  }));
}

/* ---------------------------------------------------------------------------------------------------------------
   A DRIVER'S STOPS STILL TO DO
   --------------------------------------------------------------------------------------------------------------- */
/* His sent route and its PENDING stops, in his order. Each stop carries:
     work_n      every event that is not a cancellation or an order change (DRIVER IS OUT's "worked": kept closed);
     event_n     every event at all (0028's delete trigger refuses a stop with any);
     door_n      work AT THE DOOR that was not taken back (NOT_DOOR_WORK above): MOVE A STOP refuses such a stop;
     door_last   the newest such tap and when, so the refusal says what he did;
     set_off     he texted his ETA or set off for it (not taken back). */
export async function stopsToDo(db, date, driverId) {
  const route = await db.prepare(`SELECT * FROM routes WHERE route_date = ? AND driver_id = ? AND status = 'APPROVED'`)
    .bind(date, driverId).first().catch(() => null);
  if (!route) return { route: null, stops: [] };
  const notDoor = NOT_DOOR_WORK.map((t) => "'" + t + "'").join(', ');
  const notUndone = `NOT EXISTS (SELECT 1 FROM completion_events u WHERE u.route_stop_id = e.route_stop_id AND u.event_type = 'UNDO'
                       AND json_extract(u.event_payload_json, '$.undoes_event_id') = e.event_id)`;
  const { results: stops = [] } = await db.prepare(
    `SELECT s.id, s.order_id, s.status, s.stop_sequence, s.load_index, s.visit_key, s.planned_arrival_min, s.planned_departure_min,
            o.customer_name, o.title, o.phone, o.address, o.geocode_lat AS lat, o.geocode_lng AS lng, o.package, o.service,
            o.custom_pieces, o.time_commitment, o.time_window, o.wood_type, o.order_status,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
               AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE')) AS work_n,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id) AS event_n,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
               AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE', 'ETA_SENT', 'STARTED_DRIVING', 'UNDO')) AS started_n,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
               AND e.event_type NOT IN (${notDoor}) AND ${notUndone}) AS door_n,
            (SELECT e.event_type || '|' || COALESCE(e.client_created_at, e.server_received_at) FROM completion_events e
              WHERE e.route_stop_id = s.id AND e.event_type NOT IN (${notDoor}) AND ${notUndone}
              ORDER BY COALESCE(e.client_created_at, e.server_received_at) DESC LIMIT 1) AS door_last,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
               AND e.event_type IN ('ETA_SENT', 'STARTED_DRIVING') AND ${notUndone}) AS set_off_n
       FROM route_stops s JOIN orders o ON o.id = s.order_id
      WHERE s.route_id = ? AND s.status = 'PENDING' ORDER BY s.stop_sequence, s.created_at`).bind(route.id).all()
    .catch(() => ({ results: [] }));
  for (const s of stops) {
    s.set_off = Number(s.set_off_n || 0) > 0;
    const [type, at] = String(s.door_last || '').split('|');
    s.door_tap = type ? { type, at: at || null, clock: at ? etClock(at) : null, words: DOOR_WORDS[type] || 'recorded ' + type.toLowerCase() } : null;
  }
  return { route, stops };
}

/* Why a stop cannot be moved by MOVE A STOP, in words, or null. */
export function whyNotMovable(stop, driverName) {
  if (!stop) return 'That stop is not on his route.';
  if (stop.visit_key !== null && stop.visit_key !== undefined) {
    return (stop.customer_name || 'That order') + ' is in trips or parts. Move it with REVIEW REPAIR.';
  }
  if (Number(stop.door_n || 0) > 0) {
    const t = stop.door_tap;
    return first(driverName) + ' already ' + (t ? t.words + (t.clock ? ' at ' + t.clock : '') : 'started on it') + ' at ' +
      (stop.customer_name || 'this stop') + ', so it stays with him. Call him; if it is not happening, close it at the door.';
  }
  return null;
}

/* ---------------------------------------------------------------------------------------------------------------
   ONE RECEIVING DRIVER: his day now, and his day with some of the moved stops in it
   --------------------------------------------------------------------------------------------------------------- */
async function receiverOf(db, env, { date, driverId, moving, nowMs, syntheticRoad }) {
  const world = await readDriverDay(db, env, { date, driverId, extraOrderIds: moving.map((m) => m.order_id), nowMs, syntheticRoad });
  if (world.refuse) return { refuse: world.refuse };
  const capacity = capacityOf(world.truck);
  if (!(capacity > 0)) return { refuse: { code: 'NO_TRUCK', says: first(world.driver.display_name) + ' has no truck size HSF can plan with.' } };
  const history = world.stops.filter((s) => ['COMPLETE', 'CANCELED', 'SKIPPED'].includes(String(s.status).toUpperCase()));
  const pending = world.stops.filter((s) => String(s.status).toUpperCase() === 'PENDING');
  const anchorStop = world.anchor.stop_id || null;
  const locked = pending.filter((s) => s.started || (s.id === anchorStop && world.anchor.kind !== 'LAST_STOP'));
  const open = pending.filter((s) => !locked.includes(s));
  const entry = (s) => ({ order_id: s.order_id, stop_id: s.id, customer_name: s.customer_name, lat: s.lat, lng: s.lng,
    address: s.address, load_index: Number(s.load_index) || 1, je: Number(s.load_je) || round2(jeOf(world, s, s.order_id)),
    service: serviceOf(world, s, s.order_id), was_arrive: minOrNaN(s.planned_arrival_min),
    promise: promiseOf(s, world.told.get(s.order_id)), told: world.told.get(s.order_id) || null });
  const lockedEntries = locked.map((s) => ({ ...entry(s), locked: true,
    arrived_min: world.anchor.stop_id === s.id && world.anchor.kind === 'AT_CUSTOMER' && world.anchor.at_ms
      ? businessMinutes(new Date(world.anchor.at_ms)) : null }));
  const openEntries = open.map(entry);
  const newEntries = new Map(moving.map((m) => [m.order_id, { order_id: m.order_id, customer_name: m.customer_name, lat: m.lat,
    lng: m.lng, address: m.address, is_new: true, service: serviceOf(world, m, m.order_id),
    je: round2(jeOf(world, m, m.order_id)), was_arrive: minOrNaN(m.planned_arrival_min),
    promise: promiseOf(m, world.told.get(m.order_id)), told: world.told.get(m.order_id) || null }]));
  const road = await roadFor(env, db, world, nowMs, date, [...newEntries.values()]);
  const curLoad = lockedEntries.length ? lockedEntries[lockedEntries.length - 1].load_index
    : (world.anchor.current_load || (openEntries[0] ? openEntries[0].load_index : Math.max(1, ...history.map((s) => Number(s.load_index) || 1))));
  const baseline = walk(world, road, nowMs, openEntries.map((e) => ({ ...e })), { lockedFirst: lockedEntries });
  return { world, capacity, history, lockedEntries, openEntries, newEntries, road, curLoad, baseline };
}

/* Is the wood there? Per load that carries a new stop: a load already out on the road must find it aboard
   (onboard-inventory: spare wood counts), a load still to be loaded must fit the truck. */
function woodWarnings(R, list) {
  const out = [];
  const a = R.world.anchor;
  const loads = [...new Set(list.filter((x) => x.is_new).map((x) => x.load_index))];
  for (const li of loads) {
    const fresh = list.filter((x) => x.is_new && x.load_index === li);
    const onTheRoad = (a.left_loads || []).includes(li) && !a.at_barn_now && a.current_load === li;
    if (onTheRoad) {
      const need = round2(fresh.reduce((n, x) => n + (x.je || 0), 0));
      const can = canServeFromOnboard(R.world.inventory, need, { currentTruck: R.world.truck });
      if (!can.ok) out.push({ kind: 'NOT_ON_TRUCK', what: 'The wood for ' + fresh.map((x) => x.customer_name || 'this stop').join(' and ') +
        ' is not on ' + first(R.world.driver.display_name) + '’s truck: ' + can.why });
    } else {
      const total = round2(list.filter((x) => x.load_index === li).reduce((n, x) => n + (x.je || 0), 0) +
        R.lockedEntries.filter((x) => x.load_index === li).reduce((n, x) => n + (x.je || 0), 0));
      if (total > R.capacity + 0.05) out.push({ kind: 'OVER_TRUCK', what: 'Load ' + li + ' would be ' + total + ' Juniors and ' +
        first(R.world.driver.display_name) + '’s truck carries ' + round2(R.capacity) + '.' });
    }
  }
  return out;
}

/* The new stop at `pos` among the stops still to come, on the load before it or on a load of its own (a barn trip
   right before it; every later stop moves one load on). */
function arrange(R, list, pos, ownLoad, n) {
  const out = list.map((e) => ({ ...e }));
  const prev = pos > 0 ? out[pos - 1] : (R.lockedEntries.length ? R.lockedEntries[R.lockedEntries.length - 1] : null);
  const baseLoad = prev ? prev.load_index : (out[0] ? out[0].load_index : R.curLoad || 1);
  const x = { ...n };
  if (ownLoad) { x.load_index = baseLoad + 1; for (let i = pos; i < out.length; i++) out[i].load_index += 1; }
  else x.load_index = baseLoad;
  out.splice(pos, 0, x);
  return out;
}

/* Every new stop in its best place, one at a time (the order given), never reordering what he already had. */
function placeAll(R, nowMs, orderIds) {
  let list = R.openEntries.map((e) => ({ ...e }));
  for (const id of orderIds) {
    const n = R.newEntries.get(id);
    let best = null;
    for (let pos = 0; pos <= list.length; pos++) {
      for (const own of [false, true]) {
        const cand = arrange(R, list, pos, own, n);
        const w = walk(R.world, R.road, nowMs, cand, { lockedFirst: R.lockedEntries });
        const warnings = [...woodWarnings(R, cand), ...w.warnings];
        const score = [w.blocks.length * 1000 + warnings.length, w.last_finish_min ?? 1e9, own ? 1 : 0, pos];
        if (!best || lexLess(score, best.score)) best = { list: cand, walk: w, warnings, score };
      }
    }
    list = best.list;
  }
  const w = walk(R.world, R.road, nowMs, list, { lockedFirst: R.lockedEntries });
  return { list, walk: w, warnings: [...woodWarnings(R, list), ...w.warnings] };
}

/* What one arrangement does to this driver's day and to his customers' TOLD windows. */
function effectOf(R, placed) {
  const rows = placed.walk.rows.map((r) => {
    const e = R.newEntries.get(r.order_id) || [...R.openEntries, ...R.lockedEntries].find((x) => x.order_id === r.order_id) || {};
    const told = e.told || null;
    const keeps = told && Number.isFinite(told.start_min) ? r.arrive_min <= told.end_min + 0.5 : null;
    return { ...r, told: told && Number.isFinite(told.start_min) ? { start: clock(told.start_min), end: clock(told.end_min),
      start_min: told.start_min, end_min: told.end_min } : null, keeps_told: keeps };
  });
  const before = R.baseline.last_finish_min;
  const after = placed.walk.last_finish_min;
  return {
    rows,
    last_finish: placed.walk.last_finish, last_finish_min: after,
    /* Null for a driver with nothing else today (a spare): the whole day is new, said as "starts his day". */
    added_minutes: Number.isFinite(before) && Number.isFinite(after) ? Math.max(0, after - before) : null,
    blocked: placed.walk.blocks.length ? placed.walk.blocks[0] : null,
    warnings: placed.warnings,
    told_broken: rows.filter((r) => !r.is_new && r.keeps_told === false).map((r) => r.customer_name || 'A customer'),
    notes: placed.walk.notes
  };
}

function candidateWords(R, eff, mine) {
  const who = first(R.meta.name);
  const bits = [];
  bits.push((mine.barn_before ? 'barn trip, then ' : '') + 'there about ' + (mine.arrive || '?'));
  /* THE MOVED CUSTOMER'S OWN WINDOW (move-stop-1): inside what they were told, or later than it, said first. */
  if (mine.told && mine.keeps_told === true) bits.push('inside ' + mine.told.start + ' to ' + mine.told.end + ' (what they were told)');
  else if (mine.told && mine.keeps_told === false) bits.push('LATER than the ' + mine.told.start + ' to ' + mine.told.end + ' they were told');
  if (eff.added_minutes !== null && eff.added_minutes !== undefined) bits.push('adds ' + eff.added_minutes + ' min to ' + who + '’s day');
  else if (!R.meta.has_route) bits.push('starts ' + who + '’s day');
  bits.push('done about ' + (eff.last_finish || '?') + (R.meta.stated_end ? ' (he said ' + R.meta.stated_end + ')' : ''));
  if (eff.told_broken.length) bits.push(eff.told_broken.length + ' of his customers would be later than they were told');
  if (!R.meta.has_route) bits.push(R.meta.left_out_of_crew ? 'said yes, left out of the crew: he is put back in' : 'said yes, not driving yet');
  if (eff.blocked) bits.push('PAST HIS STATED END');
  return bits.join(' · ');
}

/* ---------------------------------------------------------------------------------------------------------------
   THE PREVIEW (shared): `stops` are the stops leaving `fromDriverId`'s route; `choices` { order_id: driver_id | HOLD }
   for the ones the owner picked (the rest get a suggestion, or HOLD when nobody can take them inside his hours).
   --------------------------------------------------------------------------------------------------------------- */
export async function previewMoves(db, env, { date, fromDriverId, roster, stops, choices = {}, heldWhy = 'OTHER',
  nowMs = Date.now(), syntheticRoad = false }) {
  const items = await selectIn(db, (q) => `SELECT order_id, package, quantity, custom_pieces FROM order_items
    WHERE order_id IN (${q}) ORDER BY order_id, seq`, stops.map((s) => s.order_id)).catch(() => []);
  const linesOf = new Map();
  for (const it of items) { if (!linesOf.has(it.order_id)) linesOf.set(it.order_id, []); linesOf.get(it.order_id).push(it); }
  const crew = await readCrewIntent(db, date);
  const toldNow = await toldFor(db, stops.map((s) => s.order_id), date).catch(() => new Map());
  /* Everyone who could take a stop: on a sent route or YES with no route; not him, not a driver who is out, not a driver
     who has closed his day (move-stop-1: he tapped FINISH DAY and went home). */
  const pool = roster.filter((d) => String(d.driver_id) !== String(fromDriverId) && !d.out && (d.has_route || d.said_yes));
  const receivers = new Map();
  const unavailable = [];
  for (const d of pool) {
    if (d.day_closed) { unavailable.push({ driver_id: d.driver_id, name: d.name, why: first(d.name) + ' finished his day' + (d.day_closed_at ? ' at ' + d.day_closed_at : '') + '.' }); continue; }
    const R = await receiverOf(db, env, { date, driverId: d.driver_id, moving: stops, nowMs, syntheticRoad });
    if (R.refuse) { unavailable.push({ driver_id: d.driver_id, name: d.name, why: R.refuse.says }); continue; }
    R.meta = d;
    receivers.set(String(d.driver_id), R);
  }
  /* Each stop, alone, on each receiver: the candidates the owner chooses from. */
  const stopViews = [];
  for (const s of stops) {
    const cands = [];
    for (const [id, R] of receivers) {
      const placed = placeAll(R, nowMs, [s.order_id]);
      const eff = effectOf(R, placed);
      const mine = eff.rows.find((r) => r.order_id === s.order_id) || {};
      cands.push({ driver_id: id, name: R.meta.name, spare: !R.meta.has_route, left_out_of_crew: R.meta.left_out_of_crew,
        arrive: mine.arrive || null, arrive_min: mine.arrive_min ?? null, verdict: mine.verdict || 'NONE', late_min: mine.late_min || 0,
        keeps_told: mine.keeps_told ?? null, barn_trip: !!mine.barn_before,
        last_finish: eff.last_finish, added_minutes: eff.added_minutes, stated_end: R.meta.stated_end, end_is_hard: R.meta.end_is_hard,
        past_end: !!eff.blocked, warnings: eff.warnings.length, told_broken: eff.told_broken.length,
        says: candidateWords(R, eff, mine) });
    }
    /* RANKED: inside his stated end first, then what breaks nothing, then the moved customer kept inside what they were
       told, then nobody else's told window broken, then the earliest arrival, then the least added to his day. */
    const toldRank = (c) => (c.keeps_told === false ? 1 : 0);
    cands.sort((a, b) => (a.past_end - b.past_end) || (a.warnings - b.warnings) || (toldRank(a) - toldRank(b)) ||
      (a.told_broken - b.told_broken) || ((a.arrive_min ?? 1e9) - (b.arrive_min ?? 1e9)) ||
      ((a.added_minutes ?? 1e9) - (b.added_minutes ?? 1e9)) || String(a.name).localeCompare(String(b.name)));
    stopViews.push({ order_id: s.order_id, stop_id: s.id, customer_name: s.customer_name,
      items: itemsSummary((linesOf.get(s.order_id) || []).map((i) => ({ package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces }))) || s.package || null,
      address: s.address || null, was_arrive: clock(minOrNaN(s.planned_arrival_min)),
      promise: (() => { const pr = promiseOf(s, toldNow.get(s.order_id)); return pr ? { text: pr.text, measures: pr.measures, source: pr.source } : null; })(),
      started: Number(s.started_n || 0) > 0, worked: Number(s.work_n || 0) > 0, set_off: !!s.set_off,
      candidates: cands.slice(0, CANDIDATES_SHOWN), more_candidates: Math.max(0, cands.length - CANDIDATES_SHOWN),
      all_candidate_ids: cands.map((c) => c.driver_id) });
  }
  /* THE CHOICE: what the owner tapped, else the suggestion (greedy: each stop, in the first driver's order, to the receiver
     whose day takes it best with what has already been given to him). */
  const chosen = new Map();
  const given = new Map();
  for (const sv of stopViews) {
    const raw = choices && Object.prototype.hasOwnProperty.call(choices, sv.order_id) ? choices[sv.order_id] : null;
    const want = raw === null || raw === undefined || raw === '' || String(raw).toUpperCase() === 'SUGGEST' ? null : String(raw);
    if (want === HOLD) { chosen.set(sv.order_id, HOLD); continue; }
    if (want && receivers.has(want)) { chosen.set(sv.order_id, want); given.set(want, [...(given.get(want) || []), sv.order_id]); continue; }
    if (want) {
      const u = unavailable.find((x) => String(x.driver_id) === want);
      return { ok: false, code: 'NOT_A_CHOICE', says: (u ? u.why + ' ' : '') + 'That driver cannot take ' + (sv.customer_name || 'this stop') + ' today.' };
    }
    let best = null;
    for (const [id, R] of receivers) {
      const placed = placeAll(R, nowMs, [...(given.get(id) || []), sv.order_id]);
      const eff = effectOf(R, placed);
      const mine = eff.rows.find((r) => r.order_id === sv.order_id) || {};
      const score = [eff.blocked ? 1 : 0, eff.warnings.length, eff.told_broken.length, mine.arrive_min ?? 1e9, eff.last_finish_min ?? 1e9];
      if (!best || lexLess(score, best.score)) best = { id, score };
    }
    if (!best || best.score[0]) { chosen.set(sv.order_id, HOLD); continue; }   /* nobody can take it inside his hours: held */
    chosen.set(sv.order_id, best.id);
    given.set(best.id, [...(given.get(best.id) || []), sv.order_id]);
    sv.suggested = best.id;
  }
  for (const sv of stopViews) { sv.choice = chosen.get(sv.order_id); if (sv.suggested === undefined) sv.suggested = null; }
  /* THE WHOLE CHOICE, PER RECEIVING DRIVER. */
  const effects = [];
  const arrangements = new Map();
  for (const [id, ids] of given) {
    const R = receivers.get(id);
    const placed = placeAll(R, nowMs, ids);
    const eff = effectOf(R, placed);
    arrangements.set(id, { R, placed });
    effects.push({ driver_id: id, name: R.meta.name, spare: !R.meta.has_route, joins_crew: !R.meta.has_route,
      left_out_of_crew: R.meta.left_out_of_crew, route_version: R.world.route ? Number(R.world.route.version || 0) : 0,
      gets: ids, stops: eff.rows, last_finish: eff.last_finish, added_minutes: eff.added_minutes,
      stated_end: R.meta.stated_end, stated_end_is_hard: R.meta.end_is_hard, end_measure: R.meta.end_measure,
      blocked: eff.blocked, warnings: eff.warnings, notes: eff.notes, told_broken: eff.told_broken });
  }
  const held = stopViews.filter((sv) => chosen.get(sv.order_id) === HOLD).map((sv) => sv.order_id);
  /* THE TEXTS: every customer whose driver changed, whose new time is outside what they were told, or who is held. */
  const nowMin = businessMinutes(new Date(nowMs));
  const byOrder = new Map(stops.map((s) => [s.order_id, s]));
  const texts = [];
  for (const e of effects) {
    for (const r of e.stops) {
      const moved = e.gets.includes(r.order_id);
      if (!moved && r.keeps_told !== false) continue;
      const o = moved ? byOrder.get(r.order_id) : null;
      const info = o || await db.prepare(`SELECT customer_name, title, phone FROM orders WHERE id = ?`).bind(r.order_id).first().catch(() => null) || {};
      const lines = linesOf.get(r.order_id) || (await db.prepare(`SELECT package, quantity FROM order_items WHERE order_id = ? ORDER BY seq`)
        .bind(r.order_id).all().catch(() => ({ results: [] }))).results;
      const t = recoveryText({ kind: moved ? TEXT_KINDS.MOVED : TEXT_KINDS.TIME, customerName: info.customer_name, customerTitle: info.title,
        driverName: e.name, lines, told: r.told, arriveMin: r.arrive_min, nowMin });
      texts.push({ order_id: r.order_id, customer_name: info.customer_name || r.customer_name || null, phone: info.phone || null,
        kind: t.kind, body: t.body, blocked_reason: t.blocked_reason, still: t.still, driver_name: e.name });
    }
  }
  for (const id of held) {
    const o = byOrder.get(id) || {};
    const t = recoveryText({ kind: TEXT_KINDS.HELD, customerName: o.customer_name, customerTitle: o.title, lines: linesOf.get(id) || [],
      why: heldWhy === 'BREAKDOWN' ? 'BREAKDOWN' : 'OTHER' });
    texts.push({ order_id: id, customer_name: o.customer_name || null, phone: o.phone || null, kind: t.kind, body: t.body,
      blocked_reason: t.blocked_reason, still: null, driver_name: null });
  }
  const warnings = effects.flatMap((e) => e.warnings.map((w) => ({ ...w, driver_id: e.driver_id })));
  const blocked = effects.find((e) => e.blocked) || null;
  const moves = effects.flatMap((e) => e.gets.map((oid) => ({ order_id: oid, to: e.name })));
  return {
    ok: true, stopViews, effects, held, texts, unavailable, crew, warnings,
    blocked: blocked ? { driver_id: blocked.driver_id, name: blocked.name, ...blocked.blocked } : null,
    moves, byOrder, linesOf, arrangements
  };
}

/* ---------------------------------------------------------------------------------------------------------------
   SEND (shared pieces, in the caller's one batch)
   --------------------------------------------------------------------------------------------------------------- */
/* The moved stops leave the first route. `keep(s)`: kept CANCELED (door_outcome DRIVER_OUT, $0) with `words`, else
   removed with a tombstone so his phone is told. His route moves on a version so his phone fetches it again; with nothing
   left on it, it is canceled. */
export function closeStatements(db, { stops, routeId, keep, words, ts }) {
  const statements = [];
  const how = new Map();
  for (const s of stops) {
    if (keep(s)) {
      const w = words(s);
      statements.push(db.prepare(
        `UPDATE route_stops
            SET status = 'CANCELED', canceled_at = ?, canceled_reason = ?,
                door_outcome = 'DRIVER_OUT', door_outcome_reason = ?, door_outcome_at = ?, door_outcome_by = 'OPERATOR',
                finalized_amount_cents = 0, finalized_basis = 'DRIVER_OUT', finalized_at = ?, updated_at = ?
          WHERE id = ? AND status = 'PENDING'`).bind(ts, w, w, ts, ts, ts, s.id));
      how.set(s.order_id, 'CLOSED');
    } else {
      statements.push(db.prepare(
        `INSERT OR REPLACE INTO route_stop_tombstones (stop_id, order_id, route_id, driver_id, removed_at)
         SELECT s.id, s.order_id, s.route_id, r.driver_id, ? FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`
      ).bind(ts, s.id));
      statements.push(db.prepare(`DELETE FROM route_stops WHERE id = ? AND status = 'PENDING'`).bind(s.id));
      how.set(s.order_id, 'REMOVED');
    }
  }
  statements.push(db.prepare(`UPDATE routes SET version = version + 1, updated_at = ? WHERE id = ? AND status = 'APPROVED'`).bind(ts, routeId));
  statements.push(db.prepare(`UPDATE routes SET status = 'CANCELED', updated_at = ? WHERE id = ? AND status = 'APPROVED'
    AND NOT EXISTS (SELECT 1 FROM route_stops WHERE route_id = ?)`).bind(ts, routeId, routeId));
  return { statements, how };
}

/* Each receiving driver's route, and nobody else's, through buildCommit scoped to the receivers. `basis` is the
   times_basis written on the route (DRIVER_OUT, MOVE_STOPS). */
export async function receiverCommit(db, { date, effects, arrangements, basis, actorId }) {
  const assignments = [];
  for (const e of effects) {
    const { R, placed } = arrangements.get(String(e.driver_id));
    const times = new Map(placed.walk.rows.map((r) => [r.order_id, r]));
    const hist = R.history.filter((s) => String(s.status).toUpperCase() !== 'CANCELED').map((s) => ({ order_id: s.order_id,
      load_index: Number(s.load_index) || 1, planned_arrival_min: s.planned_arrival_min ?? null, planned_departure_min: s.planned_departure_min ?? null }));
    const live = [...R.lockedEntries, ...placed.list].map((x) => {
      const t = times.get(x.order_id) || {};
      return { order_id: x.order_id, load_index: x.load_index,
        planned_arrival_min: Number.isFinite(t.arrive_min) ? t.arrive_min : null,
        planned_departure_min: Number.isFinite(t.finish_min) ? t.finish_min : null };
    });
    let base = {};
    try { base = JSON.parse((R.world.route && R.world.route.planned_schedule_json) || 'null') || {}; } catch { base = {}; }
    assignments.push({ driver_id: e.driver_id, explicit_loads: true, times_basis: basis,
      starts_at_barn: base.starts_at_barn || null, finishes: placed.walk.last_finish || base.finishes || null,
      paid_minutes: base.paid_minutes ?? null, load_segments: base.load_segments || null, stops: [...hist, ...live] });
  }
  if (!assignments.length) return { statements: [], committedState: { routes: [], removed_stops: [] }, assignments };
  const built = await buildCommit(db, { date, assignments, actorId, onlyDriverIds: assignments.map((a) => a.driver_id) });
  return { statements: built.statements, committedState: built.committedState, assignments };
}

/* The crew after the move: `leaving` left out (DRIVER IS OUT), every spare who takes a stop put in. */
export async function crewStatement(db, { date, joining = [], leaving = null, ts, actorId }) {
  const crew = await readCrewIntent(db, date);
  const nextCrew = normalizeIntent({ ...crew,
    exclude: [...crew.exclude.filter((id) => !joining.includes(id)), ...(leaving ? [String(leaving)] : [])],
    include: [...crew.include.filter((id) => !leaving || id !== String(leaving)), ...joining] });
  const same = JSON.stringify(normalizeIntent(crew)) === JSON.stringify(nextCrew);
  if (same && !leaving) return null;
  return isDefaultIntent(nextCrew)
    ? db.prepare(`DELETE FROM operator_settings WHERE key = ?`).bind('crew_intent:' + date)
    : db.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .bind('crew_intent:' + date, JSON.stringify(nextCrew), ts, actorId);
}

/* A moved order's pin to the first driver is lifted, or the next approval would put it back on his route (and a driver
   pinned to work cannot be left out of the crew: crew-intent validateIntent). */
export function pinLiftStatement(db, { date, fromDriverId, orderIds, ts, actorId }) {
  return db.prepare(`UPDATE route_order_pins SET removed_at = ?, removed_by = ?
    WHERE delivery_date = ? AND target_driver_id = ? AND removed_at IS NULL
      AND order_id IN (${orderIds.map(() => '?').join(',')})`).bind(ts, actorId, date, fromDriverId, ...orderIds);
}

/* The whole day's commitment with only the changed routes replaced: the receivers' new routes, the first driver's route
   without the moved stops (dropped entirely when `dropFrom` and nothing is left), everybody else's as it was. */
export async function dayCommitStatement(db, { date, fromDriverId, movedIds, changedIds, committedState, stateExtra = {},
  planId, idempotencyKey, result, statementCount, ts, actorId, commitId }) {
  const prev = await db.prepare(`SELECT committed_state_json FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED'
    ORDER BY created_at DESC LIMIT 1`).bind(date).first().catch(() => null);
  let prevState = null;
  try { prevState = prev && prev.committed_state_json ? JSON.parse(prev.committed_state_json) : null; } catch { prevState = null; }
  const changed = new Set(changedIds.map(String));
  const gone = new Set(movedIds.map(String));
  const keptRoutes = ((prevState && prevState.routes) || []).filter((r) => !changed.has(String(r.driver_id)))
    .map((r) => (String(r.driver_id) === String(fromDriverId) ? { ...r, stops: (r.stops || []).filter((st) => !gone.has(String(st.order_id))) } : r))
    .filter((r) => String(r.driver_id) !== String(fromDriverId) || (r.stops || []).length);
  const dayState = { delivery_date: date, ...stateExtra,
    routes: [...keptRoutes, ...committedState.routes], removed_stops: committedState.removed_stops || [], canceled_routes: [] };
  const inputHash = await computeInputHash(db, date).catch(() => null);
  return db.prepare(
    `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key, status, committed_state_json,
       result_json, statement_count, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'COMMITTED', ?, ?, ?, ?, ?)`
  ).bind(commitId, date, planId, inputHash || '-', idempotencyKey, JSON.stringify(dayState),
    JSON.stringify(result), statementCount, ts, actorId);
}

/* The client never decides: every stop chosen, the routes as the owner saw them, never past a stated end, a reason for a
   broken promise. Null when the send may go ahead, else the refusal. */
export function sendRefusal({ stopViews, choices, versions, previewVersions, blocked, needsReason, warningsCount = 1, why, minReason,
  publicPreview }) {
  for (const sv of stopViews) {
    const c = choices && Object.prototype.hasOwnProperty.call(choices, sv.order_id) ? choices[sv.order_id] : null;
    if (c === null || c === undefined || c === '' || String(c).toUpperCase() === 'SUGGEST') {
      return { ok: false, status: 400, code: 'CHOOSE_EVERY_STOP', says: 'Choose a driver (or Hold) for ' + (sv.customer_name || 'every stop') + '.', preview: publicPreview };
    }
  }
  if (versions && typeof versions === 'object') {
    for (const [id, v] of Object.entries(previewVersions)) {
      if (versions[id] !== undefined && Number(versions[id]) !== Number(v)) {
        return { ok: false, status: 409, code: 'ROUTE_CHANGED', says: 'A route changed since you looked. Here is the new picture; check it and send again.',
          preview: publicPreview };
      }
    }
  }
  if (blocked) return { ok: false, status: 409, code: 'PAST_DRIVER_END', says: blocked.what, preview: publicPreview };
  if (needsReason && why.length < minReason) {
    return { ok: false, status: 409, code: 'NEEDS_REASON', says: 'This breaks ' + (warningsCount === 1 ? 'one thing' : warningsCount + ' things') +
      '. Type why it is OK to send it anyway (for example "Conrad said yes by phone").', preview: publicPreview };
  }
  return null;
}
