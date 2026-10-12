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

/* WHAT HSF OWES OF A TIP, AND WHAT THE DRIVER ALREADY HAS (driver pay rules, owner 2026-10-11).
 *
 * A tip belongs to the driver and is NEVER revenue or expense. Drivers usually keep cash tips on the spot, so the tip a
 * driver recorded can be bigger than the tip money that ever reached HSF: Martha recorded $25 and the customer's Zelle
 * brought $5 above the price. The other $20 is cash she already has. HSF owes only the part that reached HSF.
 *
 *   recorded       the tip the driver reported, after any owner correction (effectiveTipSql)
 *   hsf_holds      tip money HSF's own ledger received: revenue_entries.tip_cents (an overpayment the owner stated as a tip)
 *                  plus any excess he classified DRIVER_TIP. This is the ONLY tip HSF owes, and it is a pass-through:
 *                  it is not in collected revenue and it is not an expense, because it is not HSF's money.
 *   kept_by_driver recorded less hsf_holds, never below zero: cash the driver already has. "Kept by driver (cash)."
 *
 * Pure arithmetic is exported for the screens and tests; `tipsHeldByHsf` reads the ledger. */
export function tipSplit({ recordedCents = 0, hsfHoldsCents = 0 } = {}) {
  const recorded = Math.max(0, Math.round(Number(recordedCents) || 0));
  const holds = Math.max(0, Math.round(Number(hsfHoldsCents) || 0));
  const kept = Math.max(0, recorded - holds);
  return { recorded_cents: recorded, hsf_holds_cents: holds, kept_by_driver_cents: kept };
}

/* Tip money HSF's ledger holds for each driver on a delivery day: Map(driver_id -> cents). Reads only. */
export async function tipsHeldByHsf(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT driver_id,
            COALESCE(SUM(COALESCE(tip_cents, 0)), 0) +
            COALESCE(SUM(CASE WHEN difference_class = 'DRIVER_TIP' AND difference_cents > 0 THEN difference_cents ELSE 0 END), 0) AS held
       FROM revenue_entries
      WHERE occurred_date = ? AND data_mode = 'PRODUCTION' AND status != 'VOID' AND driver_id IS NOT NULL
      GROUP BY driver_id`
  ).bind(date).all().catch(() => ({ results: [] }));
  return new Map(results.map((r) => [r.driver_id, Number(r.held) || 0]));
}

/* The same tip money, per delivery (day close-out, 2026-10-12): the pay text names the customer a tip came with
   ("$5 tip, the rest of the Mansworth tip, you kept $40 of the $45"). Map keyed 'stop:<route_stop_id>' or 'order:<order_id>'
   (a line written without a stop is found by its order). Reads only; the per-driver total above is the sum of these. */
export async function tipsHeldByDelivery(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT route_stop_id, order_id,
            COALESCE(SUM(COALESCE(tip_cents, 0)), 0) +
            COALESCE(SUM(CASE WHEN difference_class = 'DRIVER_TIP' AND difference_cents > 0 THEN difference_cents ELSE 0 END), 0) AS held
       FROM revenue_entries
      WHERE occurred_date = ? AND data_mode = 'PRODUCTION' AND status != 'VOID' AND driver_id IS NOT NULL
      GROUP BY route_stop_id, order_id`
  ).bind(date).all().catch(() => ({ results: [] }));
  const out = new Map();
  for (const r of results) {
    const key = r.route_stop_id ? 'stop:' + r.route_stop_id : (r.order_id ? 'order:' + r.order_id : null);
    if (key) out.set(key, (out.get(key) || 0) + (Number(r.held) || 0));
  }
  return out;
}
