/* HSF CASH STILL OUT THERE — ONE LEDGER, KEPT IN STEP (CR1, 2026-09-21).
 *
 * Two records describe cash, and they answer different questions:
 *
 *   payment_status.custody_state   per payment: WITH_DRIVER / RECEIVED / N/A.
 *                                  "Has the business got THIS payment?"
 *   cash_custody                   the ledger of HSF cash that a delivery says was
 *                                  collected and nobody has recorded reaching the
 *                                  business — what the day-after review reads as
 *                                  "cash the driver has not handed back".
 *
 * This file does not add a third. It keeps the ledger in step with the payment:
 *
 *   - the driver reports CASH/CHECK        → an OPEN row, held by that driver, at once
 *     (it used to appear only at FINISH DAY, so a day nobody finished showed $0 out
 *     while the driver was carrying the money — both drivers on 2026-09-19);
 *   - the driver corrects it to non-cash   → that app-derived row is VOID;
 *   - the business records it RECEIVED    → that row is SETTLED.
 *
 * Every statement is idempotent SQL, so it rides in the same batch as the event
 * that caused it and a replayed event changes nothing.
 *
 * TIPS NEVER ENTER. The amount is the verified business amount the driver typed,
 * or — when he typed none — what the customer owed (EXPECTED_ONLY, reported as
 * "unreported", never as cash he is carrying). A tip is on payment_status.tip_cents
 * and is not read here. UNKNOWN STAYS UNKNOWN: no amount and nothing owed opens
 * nothing. */

export const PHYSICAL_METHODS = ['CASH', 'CHECK'];

/* What the customer owed for this stop, as the day-close has always read it. */
const EXPECTED_SQL = `(SELECT COALESCE(s.finalized_amount_cents, o.amount_due_cents)
                         FROM route_stops s JOIN orders o ON o.id = s.order_id WHERE s.id = ?)`;

/* The statements a driver's PAYMENT event adds to its own batch. */
export function driverPaymentCustodyStatements(db, { stopId, method, cents, newId, ts }) {
  const m = String(method || '').toUpperCase();
  const verified = Number.isFinite(cents) && cents > 0 ? Math.round(cents) : null;
  if (!PHYSICAL_METHODS.includes(m)) {
    /* Reported as cash, then corrected to Venmo/Zelle/unpaid: the cash the
       driver was said to carry never existed. Only a row this path created is
       touched — anything a person recorded is theirs to change. */
    return [db.prepare(
      `UPDATE cash_custody SET status = 'VOID', updated_at = ?,
              notes = 'The driver corrected the payment to ' || ? || '; no cash was carried.'
        WHERE route_stop_id = ? AND status = 'OPEN' AND held_by_kind = 'DRIVER'
          AND source = 'APP_DERIVED'`).bind(ts, m || 'no payment', stopId)];
  }
  return [
    /* A correction of the figure updates the open row rather than adding a second. */
    ...(verified !== null ? [db.prepare(
      `UPDATE cash_custody SET amount_cents = ?, amount_source = 'VERIFIED', instrument = ?, updated_at = ?
        WHERE route_stop_id = ? AND status = 'OPEN' AND held_by_kind = 'DRIVER'
          AND source = 'APP_DERIVED'`).bind(verified, m, ts, stopId)] : []),
    db.prepare(
      `INSERT INTO cash_custody (id, amount_cents, expected_cents, amount_source, instrument,
         route_stop_id, order_id, held_by_kind, held_by_driver_id, source, status, notes,
         data_mode, entered_by, created_at, updated_at)
       SELECT ?, amt, exp, src, ?, s.id, s.order_id, 'DRIVER', r.driver_id, 'APP_DERIVED', 'OPEN',
              CASE WHEN src = 'VERIFIED'
                   THEN 'The driver reported taking this cash at the door.'
                   ELSE 'The driver reported cash. Nobody has recorded how much, so this is what the customer owed.' END,
              COALESCE(r.data_mode, 'PRODUCTION'), 'DRIVER_PAYMENT', ?, ?
         FROM (SELECT COALESCE(?, ${EXPECTED_SQL}) AS amt, ${EXPECTED_SQL} AS exp,
                      CASE WHEN ? IS NOT NULL THEN 'VERIFIED' ELSE 'EXPECTED_ONLY' END AS src) v
         JOIN route_stops s ON s.id = ?
         JOIN routes r ON r.id = s.route_id
        WHERE v.amt > 0
          AND NOT EXISTS (SELECT 1 FROM cash_custody c WHERE c.route_stop_id = s.id AND c.status = 'OPEN')
          AND NOT EXISTS (SELECT 1 FROM payment_status p WHERE p.route_stop_id = s.id
                            AND p.custody_state = 'RECEIVED')`
    ).bind(newId('csh'), m, ts, ts, verified, stopId, stopId, verified, stopId)
  ];
}

/* The business recorded this payment RECEIVED: the driver no longer holds it. */
export function receivedCustodyStatement(db, { stopId, ts, who }) {
  return db.prepare(
    `UPDATE cash_custody SET status = 'SETTLED', updated_at = ?,
            notes = COALESCE(notes, '') || ' Recorded received by ' || ? || '.'
      WHERE route_stop_id = ? AND status = 'OPEN' AND held_by_kind = 'DRIVER'`
  ).bind(ts, who || 'the operator', stopId);
}
