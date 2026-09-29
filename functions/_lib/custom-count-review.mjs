/* A CUSTOM COUNT FAR FROM ITS ESTIMATE GOES IN FRONT OF LYLE (LD-3 review flag, 2026-09-29).
 *
 * A custom ("fill my space") stop is approved at an estimate; the driver's final count
 * reprices it at the door (driver/events.js, CORRECTION:driver-custom-count). A count of 20
 * against an estimate of 200 was a 90% price cut nobody saw: the collection matched the new
 * price, so not even PAYMENT_MISMATCH fired.
 *
 * WHAT THIS DOES — AND ONLY THIS. When a FINAL count deviates from the approved ESTIMATE (the
 * stop snapshot's estimated pieces — not the finalized amount, which the count itself rewrites)
 * by MORE than CUSTOM_COUNT_REVIEW_PCT, a WARN exception CUSTOM_COUNT_DEVIATION is opened for
 * Lyle. It carries the estimate (pieces and amount), the count, and the amount the count
 * produced. It does not change the price, does not block the delivery and does not pick the
 * owner's policy (price agreed before unloading vs finalized after the count): that decision is
 * tests/policy/ld3-custom-undercount.test.mjs, outside the gate.
 *
 * WHERE IT SHOWS. Operator TODAY (a PROBLEM_ card, exception-cards.mjs, owned by Lyle), the
 * PROBLEMS list, and the day's review (day-review.mjs) under "Needs a decision" — where
 * confirming the settlement names every deviation still unreviewed. Only a person resolving it
 * closes it; a later correction that brings the count back within the threshold closes it by
 * evidence.
 */

/* ONE CONSTANT, OWNER-TUNABLE LATER: how far (in percent of the estimate, either way) a final
   custom count may land before a person is asked to look. "More than": exactly 25% is quiet. */
export const CUSTOM_COUNT_REVIEW_PCT = 25;

export const CUSTOM_COUNT_DEVIATION = 'CUSTOM_COUNT_DEVIATION';

const money = (c) => '$' + (Number(c) / 100).toFixed(2);
const whole = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

/* The approved estimate, from the frozen stop snapshot: pieces, and what the customer was
   told to expect (the customer amount the stop was approved at). */
export function estimateFromSnapshot(snap) {
  const s = snap || {};
  let pieces = whole(s.custom_pieces);
  if (pieces === null && Array.isArray(s.items)) {
    const lines = s.items.filter((i) => String(i && i.package || '').toUpperCase() === 'CUSTOM');
    if (lines.length === 1) pieces = whole(lines[0].custom_pieces);
  }
  const cents = typeof s.amount_due_cents === 'number' ? s.amount_due_cents : null;
  return { pieces, cents };
}

/* The facts of one deviation, or null when the count is within the threshold (or there is no
   estimate to compare with — an unmeasured order cannot deviate from a number it never had).
   Integer comparison: |count − estimate| × 100 > PCT × estimate. */
export function countDeviation({ estimatePieces, estimateCents, countedPieces, proposedCents },
                               pct = CUSTOM_COUNT_REVIEW_PCT) {
  const est = whole(estimatePieces);
  const count = Math.max(0, Math.round(Number(countedPieces) || 0));
  if (!est) return null;
  const off = Math.abs(count - est);
  if (off * 100 <= pct * est) return null;
  const pctOff = Math.round(off * 100 / est);
  const facts = {
    estimate_pieces: est,
    estimate_cents: estimateCents === null || estimateCents === undefined ? null : Number(estimateCents),
    counted_pieces: count,
    proposed_cents: proposedCents === null || proposedCents === undefined ? null : Number(proposedCents),
    percent_off: pctOff,
    direction: count < est ? 'UNDER' : 'OVER',
    threshold_pct: pct
  };
  facts.message = deviationMessage(facts);
  return facts;
}

/* The sentence stored on the exception. Written once here and read back by parseDeviation, so
   the wording and the parser cannot drift apart. */
export function deviationMessage(f) {
  return 'Estimated ' + f.estimate_pieces + ' pieces at ' +
    (f.estimate_cents === null ? 'an unrecorded amount' : money(f.estimate_cents)) +
    '; counted ' + f.counted_pieces + ' pieces (' + f.percent_off + '% ' +
    (f.direction === 'UNDER' ? 'under' : 'over') + '), which prices it at ' +
    (f.proposed_cents === null ? 'an unknown amount' : money(f.proposed_cents)) +
    '. Nothing was changed by this flag: the delivery and that price stand until a person decides.';
}

const MESSAGE = /^Estimated (\d+) pieces at (?:\$(\d+)\.(\d{2})|an unrecorded amount); counted (\d+) pieces \((\d+)% (under|over)\), which prices it at (?:\$(\d+)\.(\d{2})|an unknown amount)\./;
export function parseDeviation(message) {
  const m = MESSAGE.exec(String(message || ''));
  if (!m) return null;
  return {
    estimate_pieces: Number(m[1]),
    estimate_cents: m[2] === undefined ? null : Number(m[2]) * 100 + Number(m[3]),
    counted_pieces: Number(m[4]),
    percent_off: Number(m[5]),
    direction: m[6] === 'under' ? 'UNDER' : 'OVER',
    proposed_cents: m[7] === undefined ? null : Number(m[7]) * 100 + Number(m[8])
  };
}

/* The statements for one final count, to go in the SAME batch as the repricing that caused
   them. Deviating: keep one open item per stop, its words refreshed to the latest count.
   Within the threshold: an open item has stopped being true, so it is closed with the reason. */
export function deviationStatements(db, { stopId, orderId, snap, countedPieces, proposedCents, newId, ts }) {
  const est = estimateFromSnapshot(snap);
  const facts = countDeviation({ estimatePieces: est.pieces, estimateCents: est.cents,
    countedPieces, proposedCents });
  if (!facts) {
    if (!est.pieces) return [];
    return [db.prepare(
      `UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = 'SYSTEM', resolution_note = ?
        WHERE route_stop_id = ? AND type = ? AND resolved = 0`
    ).bind(ts, 'The count was corrected to ' + Math.round(Number(countedPieces) || 0) +
      ' pieces, within ' + CUSTOM_COUNT_REVIEW_PCT + '% of the ' + est.pieces + '-piece estimate.',
      stopId, CUSTOM_COUNT_DEVIATION)];
  }
  return [
    db.prepare(
      `UPDATE exceptions SET message = ? WHERE route_stop_id = ? AND type = ? AND resolved = 0`
    ).bind(facts.message, stopId, CUSTOM_COUNT_DEVIATION),
    db.prepare(
      `INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message, resolved, created_at)
       SELECT ?, ?, ?, 'WARN', ?, ?, 0, ?
        WHERE NOT EXISTS (SELECT 1 FROM exceptions
                           WHERE route_stop_id = ? AND type = ? AND resolved = 0)`
    ).bind(newId('exc'), stopId, orderId || null, CUSTOM_COUNT_DEVIATION, facts.message, ts,
      stopId, CUSTOM_COUNT_DEVIATION)
  ];
}

/* Open deviations on one delivery day, for the day's review. */
export async function openDeviationsOn(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT e.id, e.message, e.created_at, s.id AS stop_id, s.order_id, o.customer_name
       FROM exceptions e
       JOIN route_stops s ON s.id = e.route_stop_id
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND e.type = ? AND e.resolved = 0
      ORDER BY e.created_at`
  ).bind(date, CUSTOM_COUNT_DEVIATION).all();
  return results.map((r) => ({ exception_id: r.id, order_id: r.order_id, stop_id: r.stop_id,
    customer_name: r.customer_name, message: r.message, facts: parseDeviation(r.message) }));
}
