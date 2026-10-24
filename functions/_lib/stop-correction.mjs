/* APPLYING A CORRECTION TO A STOP — the one implementation (P2R, 2026-09-21).
 *
 * This is the transaction `/api/driver/order-correction` used to run the moment a
 * driver pressed SAVE: new item lines on the ORDER, the order's amount, a stop
 * amendment, the stop's finalized amount, the revenue ledger, the revision bump
 * and an after-the-fact exception — all in one batch, on the driver's word.
 *
 * The transaction itself was right, and it is moved here unchanged. What was
 * wrong was WHO could run it. A driver who finds a Sophomore where HSF expected a
 * Junior has observed something real, and HSF must hear it at once; but the
 * ordered package and the money are canonical order truth, and the owner's rule is
 * that a driver never silently rewrites them. So the driver now PROPOSES
 * (order_correction_proposals), and this runs when Lyle or Bray APPROVES — the
 * same statements, the same guarantees, exactly once.
 *
 * Returns { ok, amountCents, raisedException, before } or { ok: false, detail }.
 */
import { existingDeliveryRevenueId } from './revenue.mjs';
import { newId, nowIso, auditStatement } from './db.mjs';
import { getStandardsByRev } from './standards.mjs';
import { customerAmountFor } from './price-truth.mjs';
import { priceItems, writeItemStatements, amountStatement, readItems, itemsSummary }
  from './order-items.mjs';

export async function applyStopCorrection(db, {
  stop, items, reason, writeKey = null,
  actorType = 'OPERATOR', actorId = 'operator', auditAction = 'CORRECTION_APPROVED'
}) {
  /* PRICED AT THE STANDARDS THIS DAY WAS SOLD AT (5.0H.21).

     This used the ACTIVE standards. Raise the Junior price on Thursday and a
     driver correcting a Saturday that was quoted, approved and half-delivered
     under the old numbers would have re-priced it at the new ones — the
     customer charged something they were never quoted, on the strength of a
     correction about which WOOD was delivered.

     The stop carries the revision it was frozen at. That is the one this
     correction prices against, and it is recorded on the amendment. */
  const std = await getStandardsByRev(db, stop.standards_rev);
  const before = await readItems(db, stop.order_id);
  /* In the wood the stop goes out as (wood-type-1): a corrected custom line is priced on its curve. */
  const priced = priceItems(std, items, { service: stop.service, woodType: stop.wood_type || null });

  /* An override the Operator set by hand is a human decision and is not
     silently replaced by a recalculated total. */
  const woodCents = stop.amount_override_cents != null
    ? Number(stop.amount_override_cents) : priced.amount_due_cents;
  /* THE ORDER KEEPS THE WOOD; THE DRIVER'S FIGURE, THE AMENDMENT AND THE CHARGE
     CARRY WHAT THE CUSTOMER OWES (CR1) — so a correction about which wood was
     delivered never drops an accepted long-distance fee. */
  const amountCents = customerAmountFor(stop, { product: woodCents }).customer_amount_cents ?? woodCents;

  const ts = nowIso();
  const statements = [];

  const written = writeItemStatements(db, {
    orderId: stop.order_id, items: items,
    actorId, standardsRev: std.rev });
  statements.push(...written.statements);
  statements.push(amountStatement(db, stop.order_id, woodCents, ts));

  /* THE CORRECTION IS AN AMENDMENT, NOT AN EDIT (5.0H.18).

     5.0H.16 tried to rewrite `operational_snapshot_json` in place. That was
     wrong twice over: the rewrite silently did not take (so the correction
     reverted on the next route download), and it would have destroyed the only
     record of what the Operator actually approved.

     The snapshot stays exactly as it was. This adds a row that supersedes it,
     so the system answers both questions truthfully — what was approved, and
     what the driver must now deliver. The route download composes the two.

     `seq` is taken inside the batch from the current maximum, and the unique
     index on (route_stop_id, seq) means two simultaneous corrections cannot
     both claim the same sequence: the loser is refused and told to reload. */
  statements.push(db.prepare(
    `INSERT INTO route_stop_amendments
       (id, route_stop_id, order_id, seq, items_json, items_summary,
        amount_due_cents, service, standards_rev, reason, actor_type, actor_id,
        order_revision, write_key, created_at)
     SELECT ?, ?, ?,
            COALESCE((SELECT MAX(seq) FROM route_stop_amendments WHERE route_stop_id = ?), 0) + 1,
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?`
  ).bind(
    newId('amd'), stop.id, stop.order_id, stop.id,
    JSON.stringify(items.map((i) => ({
      package: i.package, quantity: i.quantity,
      custom_pieces: i.custom_pieces === undefined ? null : i.custom_pieces }))),
    itemsSummary(items), amountCents, stop.service, std.rev,
    String(reason).trim(), actorType, actorId, Number(stop.revision),
    writeKey || null, ts));

  /* THE CORRECTION IS THE NEW FINAL AMOUNT (5.0H.21, Part 2).

     The amendment recorded what changed at the door. What it did NOT do was
     move the one figure everything downstream reads — so a mixed order
     corrected from "Sophomore + Junior" to "2 Juniors" was $590 on the phone
     and $404 on the Operator's money screen and in the revenue ledger.

     Written in the same batch as the amendment, so the record of the change and
     the amount it produced can never disagree. */
  statements.push(db.prepare(
    `UPDATE route_stops
        SET finalized_amount_cents = ?, finalized_basis = ?, finalized_at = ?,
            updated_at = ?
      WHERE id = ?`
  ).bind(amountCents, 'CORRECTION:driver', ts, ts, stop.id));

  /* AND THE LEDGER, IF THE SALE HAS ALREADY BEEN RECORDED.

     A correction is normally made before the stop is completed, so the ledger
     line does not exist yet and the completion writes it from the finalized
     amount. But a driver can correct a stop AFTER completing it — they realise
     at the next house that they miscounted — and then the revenue line already
     exists, at the old figure. The finalized amount moved and the ledger did
     not, which is the exact disagreement this pass exists to end, arriving
     through the one door nobody had checked.

     Written in the same batch as the amount it follows, so the two cannot
     diverge. If no line exists yet this does nothing. (Codex audit round 2,
     5.0H.21.) */
  const ledgerId = await existingDeliveryRevenueId(db, stop.id);
  if (ledgerId) {
    /* ONLY THE AMOUNT MOVES, AND IT MOVES WITHOUT A READ.

       The first version of this read the row's received_cents, method, date and
       note and then wrote all of them back. Between that read and this batch the
       Operator can confirm the payment — and the write-back would then restore
       the stale zero receipt and erase the confirmation. A correction to what
       the wood was worth has no business touching what arrived.

       So: one statement, no read, changing only what this correction actually
       decides. The status is recomputed in SQL from whatever `received_cents`
       is at write time, so it stays consistent without anyone having read it.
       An UNPAID or awaiting row keeps its own status — a repricing does not
       resolve a payment question. (Codex audit round 3, 5.0H.21.) */
    statements.push(db.prepare(
      `UPDATE revenue_entries
          SET amount_cents = ?,
              status = CASE
                WHEN received_cents >= ? THEN 'RECEIVED'
                WHEN received_cents > 0  THEN 'PARTIAL'
                ELSE status
              END,
              note = COALESCE(note, '') || ?,
              updated_at = ?
        WHERE id = ?`
    ).bind(amountCents, amountCents,
      '\nRepriced to ' + (amountCents / 100).toFixed(2) +
        ' by a driver correction at the customer.',
      ts, ledgerId));
  }

  /* The revision moves, so an Operator screen opened before this correction
     is told to reload rather than writing over it. */
  statements.push(db.prepare(
    `UPDATE orders SET revision = revision + 1, updated_at = ? WHERE id = ?`
  ).bind(ts, stop.order_id));

  /* AN APPROVED ROUTE THAT MOVED HAS TO SAY SO.

     If this stop is on a route the Operator already approved and sent, the
     wood and the money just changed underneath that approval. The exception is
     written in the SAME batch — an approved day that quietly changed is the
     failure this whole contract exists to prevent. */
  let raisedException = false;
  if (stop.route_status === 'APPROVED') {
    const open = await db.prepare(
      `SELECT id FROM exceptions
        WHERE route_stop_id = ? AND type = 'ORDER_CHANGED_AFTER_APPROVAL' AND resolved = 0`
    ).bind(stop.id).first();
    if (!open) {
      raisedException = true;
      statements.push(db.prepare(
        `INSERT INTO exceptions (id, type, route_stop_id, order_id, severity, message,
                                 resolved, created_at)
         VALUES (?, 'ORDER_CHANGED_AFTER_APPROVAL', ?, ?, 'HIGH', ?, 0, ?)`
      ).bind(newId('exc'), stop.id, stop.order_id,
        stop.customer_name + ' — the driver corrected the order at the door: ' +
        itemsSummary(before) + ' → ' + itemsSummary(items) + '. ' +
        String(reason).trim(), ts));
    }
  }

  statements.push(auditStatement(db, {
    actorType, actorId, action: auditAction,
    entityType: 'order', entityId: stop.order_id,
    before: { items: before.map((i) => ({ package: i.package, quantity: i.quantity,
      custom_pieces: i.custom_pieces })), summary: itemsSummary(before) },
    after: { items: items, summary: itemsSummary(items),
      amount_due_cents: amountCents, reason: String(reason).trim(),
      write_key: writeKey || null, route_status: stop.route_status }
  }));

  try {
    await db.batch(statements);
  } catch (err) {
    /* Nothing partial: the batch either replaced every line and the total, or
       left the old order exactly as it was. */
    return { ok: false, before, detail: String((err && err.message) || err) };
  }


  return { ok: true, amountCents, raisedException, before };
}
