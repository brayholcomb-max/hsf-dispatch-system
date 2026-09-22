/* A MAKE-GOOD THAT WAS DELIVERED IS FINISHED (CL1, 2026-09-22).
 *
 * `service_recovery.status` has allowed FULFILLED since migration 0059 and nothing has ever
 * written it. So a make-up delivery that actually happened stayed SCHEDULED, and SCHEDULED counts
 * as owed everywhere it is read:
 *
 *   review-request.mjs      blocks the review ask      (OPEN_SERVICE_ISSUE)
 *   customer-follow-up.mjs  blocks the next-day check-in
 *   operator-events.mjs     keeps a CUSTOMER_ISSUE event open
 *   back-office.mjs         keeps a SERVICE_RECOVERY_DUE card
 *
 * Production carries exactly one such case: opened 2026-09-09, its make-good order COMPLETED and
 * its stop COMPLETE, still reading SCHEDULED. That customer has been silently barred from a
 * follow-up and a review ask ever since, and the only exit the app offered was CANCEL — which
 * says HSF no longer owes the delivery, about a delivery it made.
 *
 * TWO WAYS A CASE CLOSES, and they are different kinds of fact:
 *
 *   THE DELIVERY ITSELF    the make-good order is COMPLETED and its stop is COMPLETE. HSF already
 *                          holds the evidence, so it closes the case itself and says so
 *                          (`SYSTEM:MAKE_GOOD_DELIVERED`). This is a derivation, not a judgement.
 *   A PERSON SAYS SO       Bray or Lyle settled it another way: talked to the customer, credited
 *                          them, or decided nothing is owed. That is a human fact with a name on
 *                          it and it is never derived.
 *
 * WHAT THIS DOES NOT DO: it never closes a case because time passed, because the customer went
 * quiet, or because nobody wants to look at the card. A case with no evidence stays open. */
import { nowIso, audit } from './db.mjs';

/* The whole vocabulary. Small on purpose: this is an operating record, not a CRM. */
export const RESOLUTIONS = {
  MAKE_GOOD_DELIVERED: 'MAKE_GOOD_DELIVERED',       // the wood went out and the app saw it
  RESOLVED_WITH_CUSTOMER: 'RESOLVED_WITH_CUSTOMER', // talked to them, they are satisfied
  REFUND_OR_CREDIT: 'REFUND_OR_CREDIT',             // money moved instead of wood
  NO_ACTION_NEEDED: 'NO_ACTION_NEEDED'              // looked at it, nothing is owed
};
export const RESOLUTION_WORDS = {
  MAKE_GOOD_DELIVERED: 'The make-up delivery was made.',
  RESOLVED_WITH_CUSTOMER: 'Settled with the customer.',
  REFUND_OR_CREDIT: 'Refunded or credited instead.',
  NO_ACTION_NEEDED: 'Looked at it, nothing was owed.'
};
/* Both spellings of cancelled are live in this database (the table's CHECK says CANCELLED, orders
   say CANCELED), so every "still owed" test has to name both. */
export const CLOSED_STATES = ['FULFILLED', 'CANCELLED', 'CANCELED', 'RESOLVED'];

const SYSTEM_ACTOR = 'SYSTEM:MAKE_GOOD_DELIVERED';

/* WHICH OPEN CASES THE DELIVERY ITSELF HAS ALREADY ANSWERED.
   One statement, no loop: a case whose fulfilment order is COMPLETED and whose route stop was
   completed in the app. A stop that a person marked complete off-app counts too — the order
   status is the business fact; the stop is the corroboration when there is one. */
export async function recoveriesDelivered(db, { dataMode = 'PRODUCTION' } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT r.id, r.original_order_id, r.fulfilled_order_id, o.customer_name,
            (SELECT MAX(s.updated_at) FROM route_stops s
              WHERE s.order_id = r.fulfilled_order_id AND s.status = 'COMPLETE') AS delivered_at
       FROM service_recovery r
       JOIN orders o ON o.id = r.fulfilled_order_id
      WHERE r.status NOT IN (${CLOSED_STATES.map(() => '?').join(',')})
        AND COALESCE(r.data_mode, 'PRODUCTION') = ?
        AND o.order_status = 'COMPLETED'
        AND o.archived_at IS NULL`
  ).bind(...CLOSED_STATES, dataMode).all();
  return results;
}

/* Close what the evidence closes. Idempotent: the WHERE clause only matches a case that is still
   open, so a second run changes nothing and reports nothing. */
export async function closeDeliveredRecoveries(db, { dataMode = 'PRODUCTION', now } = {}) {
  const due = await recoveriesDelivered(db, { dataMode });
  if (!due.length) return { closed: 0, ids: [] };
  const ts = now || nowIso();
  const closed = [];
  for (const r of due) {
    const res = await db.prepare(
      `UPDATE service_recovery
          SET status = 'FULFILLED', fulfilled_at = COALESCE(fulfilled_at, ?),
              resolution = COALESCE(resolution, ?), resolved_by = COALESCE(resolved_by, ?),
              updated_at = ?
        WHERE id = ? AND status NOT IN (${CLOSED_STATES.map(() => '?').join(',')})`
    ).bind(r.delivered_at || ts, RESOLUTIONS.MAKE_GOOD_DELIVERED, SYSTEM_ACTOR, ts, r.id, ...CLOSED_STATES)
      .run().catch(() => null);
    if (res && res.meta && res.meta.changes) {
      closed.push(r.id);
      await audit(db, { actorType: 'SYSTEM', actorId: SYSTEM_ACTOR, action: 'SERVICE_RECOVERY_FULFILLED',
        entityType: 'service_recovery', entityId: r.id,
        before: { status: 'OPEN_OR_SCHEDULED' },
        after: { status: 'FULFILLED', resolution: RESOLUTIONS.MAKE_GOOD_DELIVERED,
          evidence: 'the make-up order was completed' } }).catch(() => null);
    }
  }
  return { closed: closed.length, ids: closed };
}

/* A PERSON SETTLED IT. The resolution must be one of the four, and it is recorded with their
   name. A case that is already closed is left exactly as it was — the first answer stands, and
   the caller is told rather than silently overwritten. */
export async function resolveRecovery(db, { id, resolution, note, actor, now }) {
  if (!id) return { ok: false, code: 'RECOVERY_REQUIRED' };
  if (!RESOLUTIONS[resolution]) {
    return { ok: false, code: 'BAD_RESOLUTION',
      message: 'resolution must be one of ' + Object.keys(RESOLUTIONS).join(', ') };
  }
  const row = await db.prepare(`SELECT * FROM service_recovery WHERE id = ?`).bind(id).first();
  if (!row) return { ok: false, code: 'NO_SUCH_RECOVERY' };
  if (CLOSED_STATES.includes(String(row.status || '').toUpperCase())) {
    return { ok: true, already: true, status: row.status, resolution: row.resolution };
  }
  const ts = now || nowIso();
  const who = actor || 'operator';
  await db.prepare(
    `UPDATE service_recovery
        SET status = 'FULFILLED', fulfilled_at = COALESCE(fulfilled_at, ?), resolution = ?,
            resolved_by = ?, notes = CASE WHEN ? IS NULL OR ? = '' THEN notes
                                          ELSE COALESCE(notes || ' ', '') || ? END,
            updated_at = ?
      WHERE id = ?`
  ).bind(ts, resolution, who, note || null, note || null, note || null, ts, id).run();
  await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'SERVICE_RECOVERY_RESOLVED',
    entityType: 'service_recovery', entityId: id,
    before: { status: row.status }, after: { status: 'FULFILLED', resolution } }).catch(() => null);
  return { ok: true, status: 'FULFILLED', resolution, resolved_by: who,
    says: RESOLUTION_WORDS[resolution] };
}

/* Is this customer's order still waiting on a make-good? The one question the follow-up and the
   review ask both ask, answered the same way in both places. */
export function isStillOwed(recoveryRow) {
  if (!recoveryRow) return false;
  return !CLOSED_STATES.includes(String(recoveryRow.status || '').toUpperCase());
}
