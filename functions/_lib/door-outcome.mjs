/* CLOSED AT THE DOOR: the customer canceled or refused when the driver was there (live-dispatch-1, migration 0121).
 *
 * WHY. Saturday 11/7 Dan canceled at the door after Bowman had tapped PARKED. The driver app had no way to say so to
 * HSF (its "change" flow only opened a problem card), so the Operator set the ORDER to CANCELED, and the stop became
 * a canceled stop with work on it: undeletable by the database (0029), "not worked" by the endpoints (worked.mjs), and
 * from then on every approval of the day failed. Two same-day orders never reached a phone.
 *
 * WHAT A DOOR OUTCOME IS. One explicit close of one stop, by the driver at the door or by the Operator for him:
 *   the stop       status CANCELED (so 0029/0031 keep every payment, revenue line and later tap off it), $0 finalized
 *                  (basis DOOR_OUTCOME), door_outcome CANCELED_AT_DOOR | REFUSED_AT_DOOR, the reason in words, when,
 *                  and who said it (DRIVER | OPERATOR). It stays on the route for good (day-commit closedAtDoorOn).
 *   the order      CANCELED, unless it was delivered or another live stop of it is still to do (a split part).
 *   the Operator   one WARN card "Mr. X canceled at the door (Bowman): <reason>. The wood is still on his truck."
 * A stop already CANCELED (the Operator canceled the order first, as on 11/7) only gains the outcome and the reason.
 * A COMPLETE stop is never closed: a delivery that happened is corrected, not canceled. */

import { newId } from './db.mjs';

export const DOOR_OUTCOMES = Object.freeze({ CANCELED_AT_DOOR: 'CANCELED_AT_DOOR', REFUSED_AT_DOOR: 'REFUSED_AT_DOOR' });

/* The reasons a driver can tap, in plain words. OTHER needs words of his own. */
export const DOOR_REASONS = Object.freeze({
  CHANGED_MIND: 'Changed their mind',
  NOT_WHAT_ORDERED: 'Not what they ordered',
  WOOD_QUALITY: 'Did not want this wood',
  CANT_PAY: 'Could not pay',
  NO_ROOM: 'No place to put it',
  OTHER: 'Other'
});

/* { outcome, reasonCode, reason } from what a phone or the Operator sent, or { error } in words. */
export function readDoorOutcome(body) {
  const b = body || {};
  const outcome = String(b.outcome || b.door_outcome || DOOR_OUTCOMES.CANCELED_AT_DOOR).toUpperCase();
  if (!DOOR_OUTCOMES[outcome]) return { error: 'Say whether they canceled or refused at the door.' };
  const code = String(b.reason_code || '').toUpperCase();
  const typed = String(b.reason || b.note || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (code && !DOOR_REASONS[code]) return { error: 'That reason is not one HSF knows. Pick one, or type it.' };
  if ((!code || code === 'OTHER') && !typed) return { error: 'Say why, in a few words.' };
  const reason = code && code !== 'OTHER' ? DOOR_REASONS[code] + (typed ? ': ' + typed : '') : typed;
  return { outcome, reasonCode: code || 'OTHER', reason };
}

export function doorOutcomeWords(outcome) {
  return String(outcome || '').toUpperCase() === DOOR_OUTCOMES.REFUSED_AT_DOOR ? 'refused at the door' : 'canceled at the door';
}

/* The statements that close one stop. `stop` needs id, order_id, status; `name` and `driverName` are for the card.
   The caller adds them to the batch it already writes (the driver's event receipt, or the Operator's audit). */
export function closeAtDoorStatements(db, { stop, outcome, reason, by, ts, name = null, driverName = null }) {
  const out = [];
  const already = String(stop.status || '').toUpperCase() === 'CANCELED';
  const canceledReason = 'Customer ' + doorOutcomeWords(outcome) + ': ' + reason;
  if (already) {
    /* Canceled first (the order), the outcome and its reason are added now; nothing else about the stop moves. */
    out.push(db.prepare(
      `UPDATE route_stops SET door_outcome = ?, door_outcome_reason = ?, door_outcome_at = ?, door_outcome_by = ?,
              updated_at = ?
        WHERE id = ? AND status = 'CANCELED'`
    ).bind(outcome, reason, ts, by, ts, stop.id));
  } else {
    out.push(db.prepare(
      `UPDATE route_stops
          SET status = 'CANCELED', canceled_at = ?, canceled_reason = ?,
              door_outcome = ?, door_outcome_reason = ?, door_outcome_at = ?, door_outcome_by = ?,
              finalized_amount_cents = 0, finalized_basis = 'DOOR_OUTCOME', finalized_at = ?, updated_at = ?
        WHERE id = ? AND status = 'PENDING'`
    ).bind(ts, canceledReason, outcome, reason, ts, by, ts, ts, stop.id));
  }
  /* The order is canceled when nothing else of it is still to do and it was not delivered. */
  out.push(db.prepare(
    `UPDATE orders SET order_status = 'CANCELED', updated_at = ?
      WHERE id = ? AND order_status NOT IN ('COMPLETED', 'CANCELED')
        AND NOT EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                         WHERE s.order_id = ? AND s.id != ? AND s.status = 'PENDING' AND r.status != 'CANCELED')`
  ).bind(ts, stop.order_id, stop.order_id, stop.id));
  const who = String(driverName || '').trim().split(/\s+/)[0] || null;
  out.push(db.prepare(
    `INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message, resolved, created_at)
     SELECT ?, ?, ?, 'WARN', 'CANCELED_AT_DOOR', ?, 0, ?
      WHERE NOT EXISTS (SELECT 1 FROM exceptions WHERE route_stop_id = ? AND type = 'CANCELED_AT_DOOR' AND resolved = 0)`
  ).bind(newId('exc'), stop.id, stop.order_id,
    (name || 'The customer') + ' ' + doorOutcomeWords(outcome) + (who ? ' (' + who + ')' : '') + ': ' + reason +
      '. $0 for this stop. Any wood for it is still on the truck.',
    ts, stop.id));
  return out;
}
