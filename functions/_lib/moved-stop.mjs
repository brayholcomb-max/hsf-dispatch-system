/* A STOP LEFT BEHIND ON THE OLD DAY WHEN ITS ORDER MOVES (live-dispatch-1, production Sat 2026-11-07).
 *
 * Aubrey was moved from Sat 11/7 to Sun 11/8 with POST /orders/:id/move ("moved: true, affects_route"). Her Saturday
 * stop stayed PENDING on Bowman's route, and day-inputs keeps any order with a PENDING stop on another day out of a day
 * (NOT EXISTS ... s2.status = 'PENDING'), so Sunday could not plan her. The Saturday stop could not be removed either:
 * that route also held Dan's worked, canceled stop, and every approval of Saturday failed.
 *
 * Moving an order now closes what it left behind, in the SAME batch as the move:
 *   a PENDING stop nobody worked on is removed (remembered in route_stop_tombstones, so a phone that still holds it is
 *     told it left his route), exactly as an approval removes a stop it no longer keeps;
 *   a PENDING stop with work on it (ETA sent, driving, parked: Aubrey's had ETA_SENT and STARTED_DRIVING) is kept for
 *     history as a CLOSED stop: status CANCELED, door_outcome MOVED, the reason "Moved to <day>", $0. Every approval
 *     keeps it as it is (day-commit closedAtDoorOn) and no payment or delivery can be recorded on it (0029 / 0031).
 * The order itself is not canceled: it is plannable on its new day at once. */

import { nowIso } from './db.mjs';

export const MOVED_OUTCOME = 'MOVED';

export async function closeStopsLeftBehind(db, { orderId, newDate, ts = nowIso(), by = 'OPERATOR' }) {
  const { results: left = [] } = await db.prepare(
    `SELECT s.id, s.route_id, r.route_date, r.driver_id,
            (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
               AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE')) AS work
       FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.order_id = ? AND s.status = 'PENDING' AND r.status != 'CANCELED' AND r.route_date != ?`
  ).bind(orderId, newDate).all().catch(() => ({ results: [] }));
  const statements = [];
  const closed = [], removed = [];
  for (const s of left) {
    const reason = 'Moved to ' + newDate;
    if (Number(s.work || 0) > 0) {
      statements.push(db.prepare(
        `UPDATE route_stops
            SET status = 'CANCELED', canceled_at = ?, canceled_reason = ?,
                door_outcome = 'MOVED', door_outcome_reason = ?, door_outcome_at = ?, door_outcome_by = ?,
                finalized_amount_cents = 0, finalized_basis = 'MOVED', finalized_at = ?, updated_at = ?
          WHERE id = ? AND status = 'PENDING'`
      ).bind(ts, reason, reason, ts, by, ts, ts, s.id));
      closed.push({ stop_id: s.id, route_date: s.route_date, driver_id: s.driver_id });
    } else {
      statements.push(db.prepare(
        `INSERT OR REPLACE INTO route_stop_tombstones (stop_id, order_id, route_id, driver_id, removed_at)
         SELECT s.id, s.order_id, s.route_id, r.driver_id, ? FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`
      ).bind(ts, s.id));
      statements.push(db.prepare(`DELETE FROM route_stops WHERE id = ? AND status = 'PENDING'`).bind(s.id));
      removed.push({ stop_id: s.id, route_date: s.route_date, driver_id: s.driver_id });
    }
  }
  /* The route moves on a version, so a phone holding the old one fetches the route again. */
  for (const rid of new Set(left.map((s) => s.route_id))) {
    statements.push(db.prepare(`UPDATE routes SET version = version + 1, updated_at = ? WHERE id = ? AND status = 'APPROVED'`)
      .bind(ts, rid));
  }
  return { statements, closed, removed };
}
