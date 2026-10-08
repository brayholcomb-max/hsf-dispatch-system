/* THE TIP A DRIVER IS HELD TO, AFTER A CORRECTION (data-repair-1, B).
 *
 * payment_status.tip_cents is the driver's own report and is never edited: the Driver app writes it as
 * a running maximum (driver/events.js) and a tip typed wrong could only ever go UP. A correction is a
 * row in tip_corrections; the latest CORRECTION row for a delivery is the tip every reader uses, and
 * with no correction the reader sees exactly the driver's figure, so nothing changes until a repair is
 * made.
 *
 * A tip is the driver's money and never HSF revenue. Correcting it moves no HSF figure (due, received,
 * the ledger line, deposits); it moves what the driver is held to, and when the driver already has more
 * (or less) than the corrected tip it leaves a BALANCE that stays on the owner's list until he settles
 * it. Money already paid to the driver is never rewritten: the balance is a new fact beside it. */

/* The tip for a delivery as every reader sees it. `stop` is a SQL expression for the route_stop id and
   `raw` the expression for the driver's reported figure (payment_status.tip_cents). */
export const effectiveTipSql = (stop, raw) =>
  `COALESCE((SELECT t.new_tip_cents FROM tip_corrections t
              WHERE t.route_stop_id = ${stop} AND t.kind = 'CORRECTION'
              ORDER BY t.created_at DESC, t.rowid DESC LIMIT 1), ${raw})`;

/* The effective tip for one delivery, with the correction behind it. */
export async function tipOf(db, routeStopId) {
  const pay = await db.prepare(`SELECT tip_cents FROM payment_status WHERE route_stop_id = ?`).bind(routeStopId).first();
  const last = await db.prepare(
    `SELECT * FROM tip_corrections WHERE route_stop_id = ? AND kind = 'CORRECTION'
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).bind(routeStopId).first();
  const raw = pay ? Number(pay.tip_cents || 0) : 0;
  return { raw_cents: raw, effective_cents: last ? Number(last.new_tip_cents) : raw, correction: last || null };
}

/* Balances a correction left and nobody has settled. Only the LATEST correction for a delivery counts (a
   later correction replaces the owner's earlier statement of what the driver has), and a SETTLEMENT row
   closes it. */
export async function openTipBalances(db, { limit = 20 } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT t.id, t.route_stop_id, t.order_id, t.driver_id, t.delivery_date, t.old_tip_cents, t.new_tip_cents,
            t.driver_received_cents, t.balance_cents, t.reason, t.actor, t.created_at,
            d.display_name AS driver_name, o.customer_name
       FROM tip_corrections t
       LEFT JOIN drivers d ON d.id = t.driver_id
       LEFT JOIN orders o ON o.id = t.order_id
      WHERE t.kind = 'CORRECTION' AND t.balance_cents <> 0
        AND NOT EXISTS (SELECT 1 FROM tip_corrections n WHERE n.route_stop_id = t.route_stop_id AND n.kind = 'CORRECTION'
                          AND (n.created_at > t.created_at OR (n.created_at = t.created_at AND n.rowid > t.rowid)))
        AND NOT EXISTS (SELECT 1 FROM tip_corrections s WHERE s.kind = 'SETTLEMENT' AND s.settles_id = t.id)
      ORDER BY t.delivery_date DESC, t.created_at DESC LIMIT ?`).bind(limit).all();
  return results;
}
