/* A WRITE FROM A PHONE BELONGS TO THE DAY IT HAPPENED ON (driver-day-guard-1, 2026-10-06).
 *
 * WHAT HAPPENED ON 3 OCTOBER. Two of four drivers' phones carried the previous delivery day into
 * the new one. The Driver app lays a new day's route over the old shift, so the old route id and
 * the old return time survive on the phone:
 *
 *   Warrick    07:46 ET, LOAD_STARTED for load 1, posted to his 19 September route — a route that
 *           had been day-closed on 19 September. The server stored it there. His real 3 October
 *           route got no load-1 start, and with no departure either, no automatic pay row.
 *   Conrad  FINISH DAY on his 3 October route carried return_at 2026-10-02T14:55:15.366Z, copied
 *           to the millisecond from his 26 September close (made on 2 October). The server stored
 *           a return from the day before the delivery as the truth about the delivery.
 *
 * Nothing on the server asked the one question that would have caught both: DOES THIS WRITE
 * BELONG TO THIS ROUTE'S DAY? This module asks it, for load events, departures and day closes.
 * (livefix-2, 2026-10-11: and for the per-stop taps of /api/driver/events, where the question is whether a
 * stop that is already COMPLETE on an earlier day is being tapped again. See that endpoint.)
 *
 * THE DAY OF A WRITE is the business date (Georgia) of the moment the phone says it happened —
 * the phone's own clock, because a barn has no signal and a queued tap arrives hours later. A
 * phone clock that claims the future is not believed and the receipt is used instead. This is
 * deliberately NOT client-time.mjs's plausibility window: that one decides which time to STORE
 * (12 hours, never a week); this one only decides which DAY the tap belongs to, and a Saturday
 * tap that reaches the server on Monday still belongs to Saturday.
 *
 * WHAT IT NEVER DOES:
 *   - drop a write silently. A write that cannot be placed is kept, whole, as a quarantined
 *     driver event (an `exceptions` row the owner resolves on PROBLEMS, plus an audit row that
 *     carries the full payload);
 *   - move a write anywhere ambiguous. It is re-homed only to the driver's single approved
 *     production route on the day the write happened;
 *   - invent a time. A refused time is stored as unknown, and the card says so;
 *   - strand a phone. Every answer is one the live 4.20.0 phone treats as final (see the ship
 *     doc): a 200 it stops retrying, or, for a departure, the refusal it already shows. */

import { businessDate, businessClock } from './business-date.mjs';
import { newId, nowIso } from './db.mjs';
import { sha256Hex } from './auth.mjs';

/* How far ahead of the receipt a phone clock may be and still name the day. Matches the spirit of
   client-time.mjs's skew, a little wider because a day boundary is all that is at stake here. */
export const DAY_SKEW_MS = 10 * 60 * 1000;

export const QUARANTINE_TYPE = 'DRIVER_EVENT_QUARANTINED';
export const TIME_REFUSED_TYPE = 'DAY_CLOSE_TIME_REFUSED';

/* The instant a phone write describes: the phone's time when it parses and is not in the future,
   otherwise the receipt. Returns { at, basis }. */
export function writeInstant(clientIso, receiptIso) {
  const r = Date.parse(String(receiptIso || ''));
  const c = clientIso ? Date.parse(String(clientIso)) : NaN;
  if (Number.isFinite(c) && Number.isFinite(r) && c <= r + DAY_SKEW_MS) {
    return { at: new Date(c).toISOString(), basis: 'PHONE' };
  }
  return { at: Number.isFinite(r) ? new Date(r).toISOString() : nowIso(), basis: 'RECEIPT' };
}

/* The business date a phone write belongs to. */
export function writeDay(clientIso, receiptIso) {
  return businessDate(Date.parse(writeInstant(clientIso, receiptIso).at));
}

/* Only a real production route is guarded. Practice and fixture modes keep their own rules. */
function guarded(route) {
  if (!route || !route.route_date) return false;
  if (route.practice_session_id) return false;
  return String(route.data_mode || 'PRODUCTION').toUpperCase() === 'PRODUCTION';
}

/* A route whose day is over by the time this write happened. A route for a LATER day than the
   write is not this guard's business (starting next Saturday early is refused, by name, where
   it matters — work-state.mjs WRONG_DAY). */
export function routeIsBehind(route, day) {
  return guarded(route) && !!day && String(route.route_date) < String(day);
}

/* The driver's route for a day, when there is exactly one approved production route. Anything
   else (none, or two) is ambiguous and is never guessed at. */
export async function onlyRouteFor(db, driverId, day, columns = 'id') {
  const { results = [] } = await db.prepare(
    `SELECT ${columns} FROM routes
      WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED'
        AND practice_session_id IS NULL
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`
  ).bind(driverId, day).all();
  return { route: results.length === 1 ? results[0] : null, count: results.length };
}

export async function isDayClosed(db, routeId) {
  const row = await db.prepare(`SELECT route_id FROM route_day_close WHERE route_id = ?`)
    .bind(routeId).first();
  return !!row;
}

/* A stable id for a quarantined write, so a replay of the same queued tap is the same record. */
async function quarantineId(kind, writeKey) {
  if (!writeKey) return newId('exq');
  return 'exq_' + (await sha256Hex(kind + '\u0000' + writeKey)).slice(0, 32);
}

/* KEEP THE WRITE, WHOLE, AND TELL THE OWNER (never a silent drop).
 *
 * One `exceptions` row (open, WARN, route_stop_id NULL) is the card: TODAY shows it, PROBLEMS
 * resolves it with a note. One audit row carries everything the phone sent, so the owner — or a
 * later repair — has the exact fact and not a summary of it. Idempotent by the phone's write key:
 * the queue replays, and a replay is the same quarantined event. */
export async function quarantineDriverWrite(db, {
  kind, driverId, route, day, at, basis, reason, message, payload, writeKey, type = QUARANTINE_TYPE
}) {
  const id = await quarantineId(type + ':' + kind, writeKey ? String(writeKey) : '');
  const seen = await db.prepare(`SELECT id, created_at FROM exceptions WHERE id = ?`).bind(id).first();
  if (seen) return { id, already: true, created_at: seen.created_at };
  const ts = nowIso();
  await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO exceptions (id, route_stop_id, severity, type, message, resolved, created_at)
       VALUES (?, NULL, 'WARN', ?, ?, 0, ?)`
    ).bind(id, type, String(message || '').slice(0, 900), ts),
    db.prepare(
      `INSERT INTO audit_log
         (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
       VALUES (?, 'DRIVER', ?, ?, 'driver_event', ?, NULL, ?, ?)`
    ).bind(newId('aud'), driverId || null, type, id, JSON.stringify({
      kind, reason,
      posted_route_id: route ? route.id : null,
      posted_route_date: route ? route.route_date : null,
      write_day: day || null, happened_at: at || null, time_basis: basis || null,
      write_key: writeKey || null,
      /* Everything the phone sent, minus nothing: the owner decides from the fact itself. */
      payload: payload || null
    }), ts)
  ]);
  return { id, already: false, created_at: ts };
}

/* Words for times on cards: "10/3, 7:46 AM", read through the one business clock (business-date.mjs)
   so this file never holds a timezone policy of its own. */
export function etClock(iso) {
  const ms = Date.parse(String(iso || ''));
  if (!Number.isFinite(ms)) return String(iso || '');
  const day = businessDate(ms);
  const clock = businessClock(ms);
  if (!day || !clock) return new Date(ms).toISOString();
  const [, m, d] = day.split('-');
  return Number(m) + '/' + Number(d) + ', ' + clock;
}

/* --------------------------------------------------------------------------
   DAY CLOSE: WHICH TIMES ARE TRUE
   -------------------------------------------------------------------------- */

/* A return time from a day BEFORE the route's own day is not a return from this route. That is
   Conrad's 3 October close carrying 2 October's return to the millisecond. Only judged once the
   route's day has actually arrived (route_date on or before the close's day), so a route for a
   later day is left exactly as it always was. Returns null when the time stands, or the reason. */
export function refusedReturnAt({ route, returnAt, closeDay }) {
  if (!guarded(route) || !returnAt) return null;
  const ms = Date.parse(String(returnAt));
  if (!Number.isFinite(ms)) return null;
  const routeDay = String(route.route_date);
  if (!closeDay || routeDay > String(closeDay)) return null;
  const returnDay = businessDate(ms);
  if (returnDay && returnDay < routeDay) return 'RETURN_BEFORE_ROUTE_DAY';
  return null;
}

/* A close whose own time is from before the route's day cannot be the close of that day. */
export function refusedClosedAt({ route, closedAt, receiptDay }) {
  if (!guarded(route) || !closedAt) return null;
  const ms = Date.parse(String(closedAt));
  if (!Number.isFinite(ms)) return null;
  const routeDay = String(route.route_date);
  if (!receiptDay || routeDay > String(receiptDay)) return null;
  const day = businessDate(ms);
  return day && day < routeDay ? 'CLOSE_BEFORE_ROUTE_DAY' : null;
}
