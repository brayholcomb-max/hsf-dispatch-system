/* DRIVER IS OUT — move a driver's remaining stops to other drivers in one action (day-recovery-1, owner Sunday 2026-11-08).
 *
 * WHAT HAPPENED. Warrick F's truck broke down at 8:15 AM with three stops. Reassigning them took about ten API calls:
 *   route-insert refused ALREADY_ON_A_ROUTE (the stops were still on Warrick's route), so each had to be taken off first;
 *   APPROVE_ALL refused the day because one of them (Hinkle) had nobody yet ("not a whole-day approval"), so Hinkle was
 *   parked on the broken driver's route;
 *   route-insert refused DRIVER_NOT_ON_DAY / EXCLUDED for Kellan, who had said YES but was left out of the crew, so the
 *   crew had to be edited first;
 *   PAST_DRIVER_END counted the drive back to the barn for a driver whose "till 4" means his last delivery is done by 4;
 *   every moved customer's text was written by hand.
 * Owner: "the app needs to be better for the stuff we typically do, I cant emphasis this anymore!!!"
 *
 * WHAT THIS DOES. One flow, one tap on the driver:
 *   PREVIEW  his stops still to do (PENDING on his sent route), and for each the best other drivers: everyone on a sent
 *            route today, AND every driver who said YES and has no route (a spare left out of the crew: chosen, he is put
 *            back in the crew in the same batch). Each candidate is timed from where he is NOW with the live-add walk
 *            (live-add.mjs: his phone, his last tap, the barn; a barn trip when the wood is not on his truck), with the
 *            effect on HIS day (added minutes, last delivery done, his stated end) and on his customers' TOLD windows.
 *            The owner taps a driver per stop, or "Hold (no driver yet)". The preview of the whole choice shows every
 *            changed route, every customer's new time against what they were told, and the update texts.
 *   SEND     the same preview again on the server (the client is never trusted), refused past any driver's stated end
 *            (owner hard rule 10/30: "He agreed: save his new end" is the one tap, live-add EXTEND_END), a typed reason
 *            when a promise breaks, and the route versions the owner looked at. Then ONE batch:
 *              the out driver's stops are CLOSED: a stop nobody worked on is removed (tombstone, so his phone is told), a
 *                stop with work on it is kept CANCELED with door_outcome DRIVER_OUT ($0); his route moves on a version
 *                (canceled when nothing is left on it);
 *              each receiving driver's route is written by day-commit buildCommit scoped to him (onlyDriverIds), his
 *                stops in the shown order with the shown loads and ETAs; NOBODY ELSE'S ROUTE IS TOUCHED;
 *              held stops are recorded (held-stops.mjs) so the day can be approved and closed honestly;
 *              the crew: the out driver left out, a chosen spare put in;
 *              pins of the moved orders to the out driver are lifted;
 *              a driver_outs row, the drafted texts (recovery_texts, never sent), an audit row, and a plan_commits row
 *              with the whole day's commitment (the day re-approved: only the changed routes replaced, as live-add does).
 *            Then the changed phones are told (driver-notify), exactly as an approval tells them. */

import { newId, nowIso, selectIn, auditStatement } from './db.mjs';
import { buildCommit, computeInputHash } from './day-commit.mjs';
import { readDriverDay, roadFor, walk, serviceOf, jeOf, promiseOf, LIVE_ADD_REASON_MIN } from './live-add.mjs';
import { canServeFromOnboard } from './onboard-inventory.mjs';
import { capacityOf } from './trucks.mjs';
import { readCrewIntent, normalizeIntent, isDefaultIntent } from './crew-intent.mjs';
import { holdStatements, activeHolds } from './held-stops.mjs';
import { recoveryText, textStatements, TEXT_KINDS } from './recovery-texts.mjs';
import { clockFromMinutes, hhmmToMinutes } from './optimizer/adapter.mjs';
import { businessMinutes } from './business-date.mjs';
import { itemsSummary } from './order-items.mjs';
import { toldFor } from './time-windows.mjs';
import { OPERATOR_ACTOR } from './auth.mjs';
import { DRIVES_SQL } from './roles.mjs';

export const HOLD = 'HOLD';
export const OUT_REASONS = Object.freeze({ BREAKDOWN: 'Truck broke down', SICK: 'Sick or hurt', OTHER: 'Can’t finish the day' });
export const CANDIDATES_SHOWN = 4;

/* a < b, element by element (scores are small arrays of numbers, lower is better). */
const lexLess = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) return a[i] < b[i]; } return false; };
const first = (name) => String(name || 'The driver').trim().split(/\s+/)[0];
const clock = (m) => (Number.isFinite(m) ? clockFromMinutes(m) : null);
const round2 = (n) => Math.round(Number(n) * 100) / 100;

/* ---------------------------------------------------------------------------------------------------------------
   WHO IS ON THE DAY
   --------------------------------------------------------------------------------------------------------------- */
async function driversOut(db, date) {
  const { results = [] } = await db.prepare(`SELECT DISTINCT driver_id FROM driver_outs WHERE delivery_date = ?`).bind(date).all()
    .catch(() => ({ results: [] }));
  return new Set(results.map((r) => String(r.driver_id)));
}

/* The drivers DRIVER IS OUT can be opened for (a sent route with something still to do), and every possible receiver:
   on a sent route today, or YES with no route (a spare, maybe left out of the crew). */
export async function dayDrivers(db, date) {
  const out = await driversOut(db, date);
  const crew = await readCrewIntent(db, date);
  const { results = [] } = await db.prepare(
    `SELECT d.id, d.display_name, r.id AS route_id, r.status AS route_status, r.version AS route_version,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status = 'PENDING') AS left_n,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status = 'COMPLETE') AS done_n,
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
    left_out_of_crew: crew.exclude.includes(String(d.id)),
    stated_end: d.estimated_end ? clock(hhmmToMinutes(d.estimated_end, null)) : null, end_is_hard: !!Number(d.end_is_hard),
    end_measure: String(d.end_measure || '').toUpperCase() === 'BACK_AT_BARN' ? 'BACK_AT_BARN' : 'LAST_DELIVERY'
  }));
}

/* ---------------------------------------------------------------------------------------------------------------
   THE OUT DRIVER'S STOPS STILL TO DO
   --------------------------------------------------------------------------------------------------------------- */
async function outStops(db, date, driverId) {
  const route = await db.prepare(`SELECT * FROM routes WHERE route_date = ? AND driver_id = ? AND status = 'APPROVED'`)
    .bind(date, driverId).first().catch(() => null);
  if (!route) return { route: null, stops: [] };
  const { results: stops = [] } = await db.prepare(
    `SELECT s.id, s.order_id, s.status, s.stop_sequence, s.load_index, s.visit_key, s.planned_arrival_min, s.planned_departure_min,
            o.customer_name, o.title, o.phone, o.address, o.geocode_lat AS lat, o.geocode_lng AS lng, o.package, o.service,
            o.custom_pieces, o.time_commitment, o.time_window, o.wood_type, o.order_status,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
               AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE')) AS work_n,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
               AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE', 'ETA_SENT', 'STARTED_DRIVING', 'UNDO')) AS started_n
       FROM route_stops s JOIN orders o ON o.id = s.order_id
      WHERE s.route_id = ? AND s.status = 'PENDING' ORDER BY s.stop_sequence, s.created_at`).bind(route.id).all()
    .catch(() => ({ results: [] }));
  return { route, stops };
}

/* ---------------------------------------------------------------------------------------------------------------
   ONE RECEIVING DRIVER: his day now, and his day with some of the out driver's stops in it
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
    service: serviceOf(world, s, s.order_id), was_arrive: Number(s.planned_arrival_min),
    promise: promiseOf(s, world.told.get(s.order_id)), told: world.told.get(s.order_id) || null });
  const lockedEntries = locked.map((s) => ({ ...entry(s), locked: true,
    arrived_min: world.anchor.stop_id === s.id && world.anchor.kind === 'AT_CUSTOMER' && world.anchor.at_ms
      ? businessMinutes(new Date(world.anchor.at_ms)) : null }));
  const openEntries = open.map(entry);
  const newEntries = new Map(moving.map((m) => [m.order_id, { order_id: m.order_id, customer_name: m.customer_name, lat: m.lat,
    lng: m.lng, address: m.address, is_new: true, service: serviceOf(world, m, m.order_id),
    je: round2(jeOf(world, m, m.order_id)), was_arrive: Number(m.planned_arrival_min),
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

/* ---------------------------------------------------------------------------------------------------------------
   THE PREVIEW
   --------------------------------------------------------------------------------------------------------------- */
export async function driverOutPreview(db, env, { date, driverId, choices = {}, reason = 'BREAKDOWN', nowMs = Date.now(),
  syntheticRoad = false }) {
  const roster = await dayDrivers(db, date);
  const me = roster.find((d) => String(d.driver_id) === String(driverId));
  if (!me) return { ok: false, code: 'NOT_ON_DAY', says: 'That driver is not on today’s day.' };
  const { route, stops } = await outStops(db, date, driverId);
  if (!route) return { ok: false, code: 'NO_ROUTE', says: first(me.name) + ' has no route sent today.' };
  if (!stops.length) return { ok: false, code: 'NOTHING_LEFT', says: first(me.name) + ' has nothing left to deliver today.' };
  if (stops.some((s) => s.visit_key !== null && s.visit_key !== undefined)) {
    return { ok: false, code: 'SPLIT_ORDER', says: first(me.name) + '’s route carries an order in trips or parts. Move those with REVIEW REPAIR.' };
  }
  const items = await selectIn(db, (q) => `SELECT order_id, package, quantity, custom_pieces FROM order_items
    WHERE order_id IN (${q}) ORDER BY order_id, seq`, stops.map((s) => s.order_id)).catch(() => []);
  const linesOf = new Map();
  for (const it of items) { if (!linesOf.has(it.order_id)) linesOf.set(it.order_id, []); linesOf.get(it.order_id).push(it); }
  const crew = await readCrewIntent(db, date);
  const toldNow = await toldFor(db, stops.map((s) => s.order_id), date).catch(() => new Map());
  /* Everyone who could take a stop: on a sent route or YES with no route; not him, not another driver who is out. */
  const pool = roster.filter((d) => String(d.driver_id) !== String(driverId) && !d.out && (d.has_route || d.said_yes));
  const receivers = new Map();
  const unavailable = [];
  for (const d of pool) {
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
    cands.sort((a, b) => (a.past_end - b.past_end) || (a.warnings - b.warnings) || (a.told_broken - b.told_broken) ||
      ((a.arrive_min ?? 1e9) - (b.arrive_min ?? 1e9)) || ((a.added_minutes ?? 1e9) - (b.added_minutes ?? 1e9)) || String(a.name).localeCompare(String(b.name)));
    stopViews.push({ order_id: s.order_id, stop_id: s.id, customer_name: s.customer_name,
      items: itemsSummary((linesOf.get(s.order_id) || []).map((i) => ({ package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces }))) || s.package || null,
      address: s.address || null, was_arrive: clock(Number(s.planned_arrival_min)),
      promise: (() => { const pr = promiseOf(s, toldNow.get(s.order_id)); return pr ? { text: pr.text, measures: pr.measures, source: pr.source } : null; })(),
      started: Number(s.started_n || 0) > 0, worked: Number(s.work_n || 0) > 0,
      candidates: cands.slice(0, CANDIDATES_SHOWN), more_candidates: Math.max(0, cands.length - CANDIDATES_SHOWN),
      all_candidate_ids: cands.map((c) => c.driver_id) });
  }
  /* THE CHOICE: what the owner tapped, else the suggestion (greedy: each stop, in his old order, to the receiver whose day
     takes it best with what has already been given to him). */
  const chosen = new Map();
  const given = new Map();
  for (const sv of stopViews) {
    const want = choices && Object.prototype.hasOwnProperty.call(choices, sv.order_id) ? String(choices[sv.order_id]) : null;
    if (want === HOLD) { chosen.set(sv.order_id, HOLD); continue; }
    if (want && receivers.has(want)) { chosen.set(sv.order_id, want); given.set(want, [...(given.get(want) || []), sv.order_id]); continue; }
    if (want) return { ok: false, code: 'NOT_A_CHOICE', says: 'That driver cannot take ' + (sv.customer_name || 'this stop') + ' today.' };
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
      why: String(reason || '').toUpperCase() === 'BREAKDOWN' ? 'BREAKDOWN' : 'OTHER' });
    texts.push({ order_id: id, customer_name: o.customer_name || null, phone: o.phone || null, kind: t.kind, body: t.body,
      blocked_reason: t.blocked_reason, still: null, driver_name: null });
  }
  const warnings = effects.flatMap((e) => e.warnings.map((w) => ({ ...w, driver_id: e.driver_id })));
  const blocked = effects.find((e) => e.blocked) || null;
  const moves = effects.flatMap((e) => e.gets.map((oid) => ({ order_id: oid, to: e.name })));
  return {
    ok: true, delivery_date: date,
    driver: { id: me.driver_id, name: me.name, route_id: route.id, route_version: Number(route.version || 0) },
    reason: String(reason || 'BREAKDOWN').toUpperCase(),
    stops: stopViews, effects, held, texts, unavailable,
    crew_left_out: crew.exclude,
    warnings, needs_reason: warnings.length > 0,
    blocked: blocked ? { driver_id: blocked.driver_id, name: blocked.name, ...blocked.blocked } : null,
    versions: Object.fromEntries([[String(me.driver_id), Number(route.version || 0)], ...effects.map((e) => [String(e.driver_id), e.route_version])]),
    says: moves.map((m) => (byOrder.get(m.order_id) || {}).customer_name + ' to ' + first(m.to)).join(', ') +
      (held.length ? (moves.length ? '; ' : '') + held.length + ' held for a driver' : '') + '. Nobody else moves.',
    _stops: stops, _arrangements: arrangements, _route: route, _linesOf: linesOf
  };
}

function candidateWords(R, eff, mine) {
  const who = first(R.meta.name);
  const bits = [];
  bits.push((mine.barn_before ? 'barn trip, then ' : '') + 'there about ' + (mine.arrive || '?'));
  if (eff.added_minutes !== null && eff.added_minutes !== undefined) bits.push('adds ' + eff.added_minutes + ' min to ' + who + '’s day');
  else if (!R.meta.has_route) bits.push('starts ' + who + '’s day');
  bits.push('done about ' + (eff.last_finish || '?') + (R.meta.stated_end ? ' (he said ' + R.meta.stated_end + ')' : ''));
  if (eff.told_broken.length) bits.push(eff.told_broken.length + ' of his customers would be later than they were told');
  if (!R.meta.has_route) bits.push(R.meta.left_out_of_crew ? 'said yes, left out of the crew: he is put back in' : 'said yes, not driving yet');
  if (eff.blocked) bits.push('PAST HIS STATED END');
  return bits.join(' · ');
}

export function publicOutPreview(p) {
  if (!p || !p.ok) return p;
  const { _stops, _arrangements, _route, _linesOf, ...rest } = p;
  return rest;
}

/* ---------------------------------------------------------------------------------------------------------------
   SEND
   --------------------------------------------------------------------------------------------------------------- */
export async function driverOutCommit(db, env, { date, driverId, choices = {}, reason = 'BREAKDOWN', overrideReason = null,
  versions = null, nowMs = Date.now(), syntheticRoad = false, actorId = 'operator' }) {
  const p = await driverOutPreview(db, env, { date, driverId, choices, reason, nowMs, syntheticRoad });
  if (!p.ok) return { ok: false, status: 409, code: p.code, says: p.says };
  /* Every choice is made explicitly at SEND: what the owner saw is what goes. */
  for (const sv of p.stops) {
    if (!choices || !Object.prototype.hasOwnProperty.call(choices, sv.order_id)) {
      return { ok: false, status: 400, code: 'CHOOSE_EVERY_STOP', says: 'Choose a driver (or Hold) for ' + (sv.customer_name || 'every stop') + '.', preview: publicOutPreview(p) };
    }
  }
  if (versions && typeof versions === 'object') {
    for (const [id, v] of Object.entries(p.versions)) {
      if (versions[id] !== undefined && Number(versions[id]) !== Number(v)) {
        return { ok: false, status: 409, code: 'ROUTE_CHANGED', says: 'A route changed since you looked. Here is the new picture; check it and send again.',
          preview: publicOutPreview(p) };
      }
    }
  }
  if (p.blocked) {
    return { ok: false, status: 409, code: 'PAST_DRIVER_END', says: p.blocked.what, preview: publicOutPreview(p) };
  }
  const why = String(overrideReason || '').replace(/\s+/g, ' ').trim();
  if (p.needs_reason && why.length < LIVE_ADD_REASON_MIN) {
    return { ok: false, status: 409, code: 'NEEDS_REASON', says: 'This breaks ' + (p.warnings.length === 1 ? 'one thing' : p.warnings.length + ' things') +
      '. Type why it is OK to send it anyway (for example "Conrad said yes by phone").', preview: publicOutPreview(p) };
  }
  const ts = nowIso();
  const outId = newId('dro');
  const reasonWords = OUT_REASONS[p.reason] || OUT_REASONS.OTHER;
  const statements = [];
  /* 1. HIS STOPS ARE CLOSED FIRST (one live stop per order, 0103): removed if nobody worked on them, else kept closed. */
  const targetOf = (oid) => { const c = String(choices[oid]); return c === HOLD ? null : c; };
  const nameOf = new Map(p.effects.map((e) => [String(e.driver_id), e.name]));
  for (const s of p._stops) {
    const to = targetOf(s.order_id);
    const where = to ? 'moved to ' + first(nameOf.get(to)) : 'held for a driver';
    if (Number(s.work_n || 0) > 0) {
      const words = 'Driver out (' + reasonWords.toLowerCase() + '): ' + where;
      statements.push(db.prepare(
        `UPDATE route_stops
            SET status = 'CANCELED', canceled_at = ?, canceled_reason = ?,
                door_outcome = 'DRIVER_OUT', door_outcome_reason = ?, door_outcome_at = ?, door_outcome_by = 'OPERATOR',
                finalized_amount_cents = 0, finalized_basis = 'DRIVER_OUT', finalized_at = ?, updated_at = ?
          WHERE id = ? AND status = 'PENDING'`).bind(ts, words, words, ts, ts, ts, s.id));
    } else {
      statements.push(db.prepare(
        `INSERT OR REPLACE INTO route_stop_tombstones (stop_id, order_id, route_id, driver_id, removed_at)
         SELECT s.id, s.order_id, s.route_id, r.driver_id, ? FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`
      ).bind(ts, s.id));
      statements.push(db.prepare(`DELETE FROM route_stops WHERE id = ? AND status = 'PENDING'`).bind(s.id));
    }
  }
  /* His route moves on a version so his phone fetches it again; with nothing left on it, it is canceled. */
  statements.push(db.prepare(`UPDATE routes SET version = version + 1, updated_at = ? WHERE id = ? AND status = 'APPROVED'`).bind(ts, p._route.id));
  statements.push(db.prepare(`UPDATE routes SET status = 'CANCELED', updated_at = ? WHERE id = ? AND status = 'APPROVED'
    AND NOT EXISTS (SELECT 1 FROM route_stops WHERE route_id = ?)`).bind(ts, p._route.id, p._route.id));

  /* 2. EACH RECEIVING DRIVER'S ROUTE, AND NOBODY ELSE'S. */
  const assignments = [];
  for (const e of p.effects) {
    const { R, placed } = p._arrangements.get(String(e.driver_id));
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
    assignments.push({ driver_id: e.driver_id, explicit_loads: true, times_basis: 'DRIVER_OUT',
      starts_at_barn: base.starts_at_barn || null, finishes: placed.walk.last_finish || base.finishes || null,
      paid_minutes: base.paid_minutes ?? null, load_segments: base.load_segments || null, stops: [...hist, ...live] });
  }
  let committedState = { routes: [], removed_stops: [] };
  if (assignments.length) {
    const built = await buildCommit(db, { date, assignments, actorId, onlyDriverIds: assignments.map((a) => a.driver_id) });
    statements.push(...built.statements);
    committedState = built.committedState;
  }

  /* 3. HELD STOPS. */
  for (const id of p.held) {
    const s = p._stops.find((x) => x.order_id === id);
    statements.push(...holdStatements(db, { date, orderId: id, fromDriverId: driverId, fromStopId: s ? s.id : null,
      reason: reasonWords, driverOutId: outId, by: actorId, ts }).statements);
  }

  /* 4. THE CREW: he is out; a spare who takes a stop is in. */
  const crew = await readCrewIntent(db, date);
  const joining = p.effects.filter((e) => e.spare).map((e) => String(e.driver_id));
  const nextCrew = normalizeIntent({ ...crew,
    exclude: [...crew.exclude.filter((id) => !joining.includes(id)), String(driverId)],
    include: [...crew.include.filter((id) => id !== String(driverId)), ...joining] });
  /* A driver pinned to work cannot be left out (crew-intent validateIntent): the moved orders' pins to him go first. */
  const movedIds = p._stops.map((s) => s.order_id);
  statements.push(db.prepare(`UPDATE route_order_pins SET removed_at = ?, removed_by = ?
    WHERE delivery_date = ? AND target_driver_id = ? AND removed_at IS NULL
      AND order_id IN (${movedIds.map(() => '?').join(',')})`).bind(ts, actorId, date, driverId, ...movedIds));
  statements.push(isDefaultIntent(nextCrew)
    ? db.prepare(`DELETE FROM operator_settings WHERE key = ?`).bind('crew_intent:' + date)
    : db.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .bind('crew_intent:' + date, JSON.stringify(nextCrew), ts, actorId));

  /* 5. THE RECORD: driver_outs, the drafted texts, the day's commitment, the audit. */
  const moves = p.effects.flatMap((e) => e.gets.map((oid) => ({ order_id: oid, to_driver_id: e.driver_id })));
  statements.push(db.prepare(`INSERT INTO driver_outs (id, delivery_date, driver_id, reason, moves_json, held_json, crew_added_json,
      override_reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(outId, date, driverId, p.reason, JSON.stringify(moves), JSON.stringify(p.held), JSON.stringify(joining),
      p.needs_reason ? why : null, actorId, ts));
  statements.push(...textStatements(db, { date, driverOutId: outId, drafts: p.texts, ts }));
  const prev = await db.prepare(`SELECT committed_state_json FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED'
    ORDER BY created_at DESC LIMIT 1`).bind(date).first().catch(() => null);
  let prevState = null;
  try { prevState = prev && prev.committed_state_json ? JSON.parse(prev.committed_state_json) : null; } catch { prevState = null; }
  const changed = new Set(assignments.map((a) => String(a.driver_id)));
  const gone = new Set(movedIds.map(String));
  const keptRoutes = ((prevState && prevState.routes) || []).filter((r) => !changed.has(String(r.driver_id)))
    .map((r) => (String(r.driver_id) === String(driverId) ? { ...r, stops: (r.stops || []).filter((st) => !gone.has(String(st.order_id))) } : r))
    .filter((r) => String(r.driver_id) !== String(driverId) || (r.stops || []).length);
  const dayState = { delivery_date: date, driver_out: { driver_id: driverId, id: outId }, held: p.held,
    routes: [...keptRoutes, ...committedState.routes], removed_stops: committedState.removed_stops || [], canceled_routes: [] };
  const inputHash = await computeInputHash(db, date).catch(() => null);
  const commitId = newId('pcm');
  const result = { driver_out_id: outId, delivery_date: date, driver_id: driverId, moves, held: p.held, crew_added: joining,
    routes: committedState.routes.map((r) => ({ route_id: r.route_id, driver_id: r.driver_id, version: r.version, stops: (r.stops || []).length })),
    texts: p.texts.length, sent_at: ts, override_reason: p.needs_reason ? why : null };
  statements.push(db.prepare(
    `INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key, status, committed_state_json,
       result_json, statement_count, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'COMMITTED', ?, ?, ?, ?, ?)`
  ).bind(commitId, date, 'driver_out_' + outId, inputHash || '-', 'driver_out:' + outId, JSON.stringify(dayState),
    JSON.stringify(result), statements.length + 2, ts, actorId));
  statements.push(auditStatement(db, { actorType: OPERATOR_ACTOR, actorId, action: 'DRIVER_OUT', entityType: 'driver', entityId: driverId,
    before: { route_id: p._route.id, route_version: p.driver.route_version },
    after: { date, reason: p.reason, moves, held: p.held, crew_added: joining, override_reason: p.needs_reason ? why : null } }));
  try {
    await db.batch(statements);
  } catch (err) {
    return { ok: false, status: 500, code: 'NOT_SENT', says: 'Nothing was sent and nothing changed. ' + String((err && err.message) || err) };
  }
  return { ok: true, ...result, preview: publicOutPreview(p),
    says: [moves.length ? moves.length + (moves.length === 1 ? ' stop is' : ' stops are') + ' on the new drivers’ phones' : null,
      p.held.length ? p.held.length + ' waiting for a driver (top of TODAY)' : null,
      p.texts.length ? p.texts.length + (p.texts.length === 1 ? ' customer text is' : ' customer texts are') + ' ready for you to send' : null]
      .filter(Boolean).join('. ') + '. Nobody else moved.' };
}

/* What TODAY's day-recovery card needs in one read. */
export async function recoveryDay(db, date) {
  const drivers = await dayDrivers(db, date);
  const holds = await activeHolds(db, date);
  return { drivers, holds };
}
