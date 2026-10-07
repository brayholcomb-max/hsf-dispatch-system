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

/* The business recorded this payment RECEIVED: the driver no longer holds it.
   Kept as a single statement for callers written against it; the ledger now carries the money
   forward as well, which is `receivedCustodyStatements`. */
export function receivedCustodyStatement(db, { stopId, ts, who }) {
  return db.prepare(
    `UPDATE cash_custody SET status = 'SETTLED', updated_at = ?,
            handed_over_at = COALESCE(handed_over_at, ?), received_by = COALESCE(received_by, ?),
            notes = COALESCE(notes, '') || ' Recorded received by ' || ? || '.'
      WHERE route_stop_id = ? AND status = 'OPEN' AND held_by_kind = 'DRIVER'`
  ).bind(ts, ts, who || 'the operator', who || 'the operator', stopId);
}

/* RECEIVED IS NOT BANKED (MB1). Settling the driver's row used to be the end of the trail, so
   the moment cash reached the house it left the record and nobody could say how much was sitting
   there. The same ledger now carries it one link further: the driver's row settles, and an OWNER
   row opens for the same money, which the deposit queue reads and a deposit settles.

   Only a counted figure is carried forward. A row that never had an amount (the driver said
   "cash" and nobody said how much) settles and stops there — carrying an invoice figure into
   "cash in the house" would be inventing money that may never have existed.

   THE OWNER'S COUNT IS A COUNTED FIGURE (money-books-fixes-1, B1). The VERIFY door on MONEY →
   Needs attention counts the cash in at a figure Bray typed, and this carried forward only a figure
   the DRIVER had typed. So two shapes fell out of the trail with the money "received" and never in
   the house or the deposit queue: the driver said "cash" with no amount (EXPECTED_ONLY), and the
   driver reported Venmo / Zelle / unpaid and the owner recorded CASH (no driver row at all).
   Production had nine deliveries, $2,313.77, in that state on 2026-10-07. `countedCents` is the
   figure the person recording the receipt counted; when it is given it is the money in the house,
   exactly as I HAVE IT with an amount does (back-office custody.settle). Without it, the old rule
   stands: only a driver's VERIFIED figure is carried.

   ONE TRAIL, IDEMPOTENT. Nothing is inserted when this stop already has cash in the house or in
   the bank (an OWNER or DEPOSITED row, from this path, from I HAVE IT, or typed by hand), so a
   repeat, or the two doors used one after the other, never doubles the custody. */
export function receivedCustodyStatements(db, { stopId, ts, who, newId, countedCents = null, instrument = null }) {
  const counted = Number.isInteger(countedCents) && countedCents > 0 ? countedCents : null;
  const instr = String(instrument || '').toUpperCase() === 'CHECK' ? 'CHECK' : 'CASH';
  const name = who || 'the operator';
  return [
    receivedCustodyStatement(db, { stopId, ts, who }),
    db.prepare(
      `INSERT INTO cash_custody (id, amount_cents, expected_cents, amount_source, instrument,
         route_stop_id, order_id, held_by_kind, held_by_identity, source, status, supersedes_id,
         notes, data_mode, entered_by, created_at, updated_at)
       SELECT ?, v.amt, v.exp, 'VERIFIED', COALESCE(v.instr, ?), s.id, s.order_id, 'OWNER', ?,
              COALESCE(v.src, 'MANUAL_CONFIRMED'), 'OPEN', v.cid,
              'Counted in by ' || ? || '. Waiting to be deposited.',
              COALESCE(v.dm, r.data_mode, 'PRODUCTION'), ?, ?, ?
         FROM route_stops s
         JOIN routes r ON r.id = s.route_id
         JOIN (SELECT COALESCE(?, (SELECT CASE WHEN c.amount_source = 'VERIFIED' THEN c.amount_cents END
                                     FROM cash_custody c
                                    WHERE c.route_stop_id = ? AND c.held_by_kind = 'DRIVER' AND c.status = 'SETTLED'
                                    ORDER BY c.updated_at DESC, c.created_at DESC LIMIT 1)) AS amt,
                      d.id AS cid, d.expected_cents AS exp, d.instrument AS instr, d.source AS src, d.data_mode AS dm
                 FROM (SELECT 1) one
                 LEFT JOIN (SELECT * FROM cash_custody c
                             WHERE c.route_stop_id = ? AND c.held_by_kind = 'DRIVER' AND c.status = 'SETTLED'
                             ORDER BY c.updated_at DESC, c.created_at DESC LIMIT 1) d ON 1 = 1) v
        WHERE s.id = ? AND COALESCE(v.amt, 0) > 0
          AND NOT EXISTS (SELECT 1 FROM cash_custody o WHERE o.route_stop_id = s.id
                            AND o.held_by_kind IN ('OWNER', 'DEPOSITED') AND o.status <> 'VOID')
          AND NOT EXISTS (SELECT 1 FROM cash_custody o WHERE v.cid IS NOT NULL AND o.supersedes_id = v.cid)`
    ).bind(newId ? newId('csh') : 'csh_' + stopId + '_owner', instr, name, name, name, ts, ts,
      counted, stopId, stopId, stopId)
  ];
}

/* The owner banked what was in the house. One statement, and depositing twice is not possible:
   only an OPEN owner row can be settled. */
export function depositStatement(db, { ids, ts, who, reference }) {
  const list = (ids || []).filter(Boolean);
  if (!list.length) return null;
  return db.prepare(
    `UPDATE cash_custody
        SET status = 'SETTLED', held_by_kind = 'DEPOSITED', deposited_at = ?, deposit_reference = ?,
            updated_at = ?, notes = COALESCE(notes, '') || ' Deposited by ' || ? || '.'
      WHERE status = 'OPEN' AND held_by_kind = 'OWNER'
        AND id IN (${list.map(() => '?').join(',')})`
  ).bind(ts, reference || null, ts, who || 'the operator', ...list);
}
