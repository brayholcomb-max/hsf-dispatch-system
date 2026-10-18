/* ONE ROUTE ROW PER DRIVER PER DAY, CANCELED ONES INCLUDED (replan-after-drop-1).
 *
 * idx_routes_driver_day (0001) is UNIQUE on (route_date, driver_id) whatever the status. Approval now
 * cancels a route it empties (a driver who dropped out), so a driver who is put back on that day by
 * hand, by a suggestion or by a reassignment must get that row back as a DRAFT; inserting a second row
 * fails the whole batch on the constraint. Every caller already looked for a live route first and only
 * asks here when there is none.
 *
 * Returns { routeId, statement }: the id to hang stops on, and the one statement that makes the row a
 * DRAFT (an INSERT for a new row, an UPDATE for a canceled one), for the caller's own batch. */
import { newId } from './db.mjs';

export async function draftRouteRow(db, { date, driverId, ts }) {
  const canceled = await db.prepare(
    `SELECT id FROM routes WHERE route_date = ? AND driver_id = ? AND status = 'CANCELED'`
  ).bind(date, driverId).first().catch(() => null);
  if (canceled && canceled.id) {
    return { routeId: canceled.id, revived: true, statement: db.prepare(
      `UPDATE routes SET status = 'DRAFT', updated_at = ? WHERE id = ? AND status = 'CANCELED'`
    ).bind(ts, canceled.id) };
  }
  const routeId = newId('rte');
  return { routeId, revived: false, statement: db.prepare(
    `INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
     VALUES (?, ?, ?, 'DRAFT', 0, ?, ?)`
  ).bind(routeId, date, driverId, ts, ts) };
}
