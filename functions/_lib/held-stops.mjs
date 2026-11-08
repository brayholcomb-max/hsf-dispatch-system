/* A STOP HELD FOR A DRIVER (day-recovery-1, owner Sunday 2026-11-08).
 *
 * Warrick F's truck broke down at 8:15 AM with three stops. One of them (Hinkle) had nobody to take it yet, and the whole-day
 * approval refused the day because Hinkle was on no route ("This is not a whole-day approval"). The only way through was to
 * park Hinkle on the broken driver's route, where his phone still showed it.
 *
 * A HELD stop is a delivery that is still owed today and is waiting for a driver:
 *   it is ACTIVE while held_stops.released_at is NULL and the order has no live (PENDING) stop on any route that day;
 *   giving it a driver by any door (ADD TO DRIVER NOW, a repair, DRIVER IS OUT) ends the hold by itself;
 *   while it is active a whole-day approval may leave it out (day-commit eligibleOrderIds), TODAY shows it FIRST as
 *   "Needs a driver", and the day cannot be closed out (day-closeout HELD_STOP). It is never silently dropped.
 *   Releasing it by hand (POST day-recovery RELEASE_HOLD) needs a reason: moved to another day, canceled, delivered. */

import { newId, nowIso, auditStatement } from './db.mjs';

/* The SQL that says "this order has a live stop on this day". */
const liveStopSql = (orderCol, dateParam = '?') =>
  `EXISTS (SELECT 1 FROM route_stops s2 JOIN routes r2 ON r2.id = s2.route_id
            WHERE s2.order_id = ${orderCol} AND s2.status = 'PENDING' AND r2.status != 'CANCELED' AND r2.route_date = ${dateParam})`;

/* Every active hold on a day, with the customer, oldest first. */
export async function activeHolds(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT h.id, h.order_id, h.from_driver_id, h.reason, h.held_at, h.driver_out_id,
            o.customer_name, o.address, o.package, o.time_commitment, o.time_window, o.order_status,
            d.display_name AS from_driver_name
       FROM held_stops h
       JOIN orders o ON o.id = h.order_id
       LEFT JOIN drivers d ON d.id = h.from_driver_id
      WHERE h.delivery_date = ? AND h.released_at IS NULL
        AND o.order_status NOT IN ('CANCELED', 'COMPLETED')
        AND NOT ${liveStopSql('h.order_id')}
      ORDER BY h.held_at, h.id`).bind(date, date).all().catch(() => ({ results: [] }));
  /* One line per order, whichever hold came first. */
  const seen = new Set();
  return results.filter((r) => (seen.has(r.order_id) ? false : (seen.add(r.order_id), true)));
}

export async function activeHeldOrderIds(db, date) {
  return new Set((await activeHolds(db, date)).map((h) => String(h.order_id)));
}

/* The statements that hold an order on a day (in the caller's batch). */
export function holdStatements(db, { date, orderId, fromDriverId = null, fromStopId = null, reason = null, driverOutId = null,
  by = 'operator', ts = nowIso() }) {
  const id = newId('hld');
  return { id, statements: [
    db.prepare(`INSERT INTO held_stops (id, delivery_date, order_id, from_driver_id, from_stop_id, reason, driver_out_id, held_at, held_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, date, orderId, fromDriverId, fromStopId, reason, driverOutId, ts, by)
  ] };
}

/* Ends a hold by hand, with a reason (moved to another day, canceled, delivered some other way). */
export async function releaseHold(db, { date, orderId, reason, by = 'operator' }) {
  const why = String(reason || '').replace(/\s+/g, ' ').trim();
  if (why.length < 4) return { ok: false, status: 400, code: 'NEEDS_REASON', says: 'Say why this delivery no longer needs a driver today.' };
  const ts = nowIso();
  const r = await db.prepare(`SELECT id FROM held_stops WHERE delivery_date = ? AND order_id = ? AND released_at IS NULL`)
    .bind(date, orderId).first().catch(() => null);
  if (!r) return { ok: false, status: 404, code: 'NOT_HELD', says: 'That delivery is not waiting for a driver.' };
  await db.batch([
    db.prepare(`UPDATE held_stops SET released_at = ?, released_by = ?, release_reason = ?
                 WHERE delivery_date = ? AND order_id = ? AND released_at IS NULL`).bind(ts, by, why, date, orderId),
    auditStatement(db, { actorType: 'OPERATOR', actorId: by, action: 'HELD_STOP_RELEASED', entityType: 'order', entityId: orderId,
      after: { date, reason: why } })
  ]);
  return { ok: true, says: 'It no longer needs a driver today.' };
}
