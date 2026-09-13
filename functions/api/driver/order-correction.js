/* /api/driver/order-correction — a driver changes what was actually delivered,
   line by line (5.0H.15, Gate 3).

   The order-change flow the Driver app has always had replaces the whole
   order: one package in, one package out. For a mixed order that is a lie —
   "Sophomore + Junior became Junior" does not say which of the two lines
   changed, and the price it produces is re-derived from a single package that
   never existed.

   So a correction here names the LINES. Add one, remove one, change a
   quantity, change a CUSTOM piece count. Everything else about the order is
   left alone.

   WHAT MAKES THIS SAFE:

     ONE PRICER. The total comes from the same canonical server pricer the
     Operator's screen uses. The phone never computes money; a browser that
     prices an order is a second pricing implementation waiting to disagree.

     ONE TRANSACTION. The item rows, the new total, the order revision, the
     audit row, and — if this order is on an approved route — the
     ORDER_CHANGED_AFTER_APPROVAL exception all commit together. A correction
     that changed the wood but not the money, or changed the money without
     telling the Operator their approved route moved, would be worse than no
     correction at all.

     IDEMPOTENT. The phone queues this offline and replays it. `write_key` makes
     the second arrival a no-op rather than a second correction.

     FAILS CLOSED ON A STALE READ. If the Operator edited the order while the
     driver was in the driveway, the correction is refused and says so, rather
     than overwriting a decision the driver never saw.

     POST { route_stop_id, items:[{package, quantity, custom_pieces}],
            reason, write_key, expected_revision } */

import { handler, ok, badRequest, notFound, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { existingDeliveryRevenueId } from '../../_lib/revenue.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { getActiveStandards, getStandardsByRev } from '../../_lib/standards.mjs';
import { normalizeItems, priceItems, writeItemStatements, amountStatement, readItems,
         itemsSummary } from '../../_lib/order-items.mjs';

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const stopId = String(body.route_stop_id || '').trim();
  if (!stopId) return badRequest('route_stop_id is required');
  if (!String(body.reason || '').trim()) {
    return badRequest('Say what changed at the door — the Operator has to be able ' +
      'to explain the new amount to the customer.');
  }

  /* The stop must be on THIS driver's route. A phone corrects its own work. */
  const stop = await db.prepare(
    `SELECT s.id, s.order_id, s.status, s.route_id, s.standards_rev,
            r.driver_id, r.status AS route_status, r.route_date,
            o.revision, o.customer_name, o.service, o.amount_override_cents
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE s.id = ?`
  ).bind(stopId).first();
  if (!stop) return notFound('No such stop');
  if (stop.driver_id !== who.driverId) return forbidden('That is not your stop');
  /* A CANCELLED CUSTOMER HAS NOTHING TO CORRECT (5.0H.21, Part 1).

     Accepting one wrote an amendment and a finalized amount against somebody
     who had called off — and, because an amendment is a recorded event, it then
     made the stop look worked and undeletable. The 0031 triggers refuse this at
     the database too, in case this read and a cancellation cross. */
  if (String(stop.status).toUpperCase() === 'CANCELED') {
    return badRequest((stop.customer_name || 'That customer') + ' cancelled. There ' +
      'is nothing to correct — this stop is no longer on your route.',
      { changed: false, canceled: true });
  }

  /* IDEMPOTENT REPLAY. Checked before anything else, so an offline queue that
     retries five times produces one correction and four identical answers. */
  const writeKey = String(body.write_key || '').trim();
  if (writeKey) {
    /* EXACT, NOT LIKE (5.0H.81B). The key was pasted into a LIKE pattern where
       `_` and `%` are wildcards, so one driver's key could match another key's
       audit row — answering "already recorded" and silently dropping a real
       correction to a customer's wood and price. `json_extract` compares the
       stored value itself. */
    const seen = await db.prepare(
      `SELECT id FROM audit_log WHERE action = 'DRIVER_ITEM_CORRECTION'
         AND json_extract(after_json, '$.write_key') = ?`).bind(writeKey).first();
    if (seen) {
      /* A REPLAY MUST ANSWER WITH THE SAME SHAPE AS THE FIRST ATTEMPT.

         This returned 200 with a summary string and NO item lines and NO
         amount. The phone's flush treats a 200 as success and applies the
         response to the stop — so a correction that had committed, whose reply
         was lost on the way back (which is the entire reason the queue exists),
         came back on replay and WIPED the driver's item lines and the price off
         the screen. The one path built for bad signal was the one that broke on
         it.

         The current state is read and returned in full, so applying a replay is
         the same as applying the original. (Codex audit round 3, 5.0H.21.) */
      const items = await readItems(db, stop.order_id);
      const finalized = await db.prepare(
        `SELECT finalized_amount_cents FROM route_stops WHERE id = ?`).bind(stopId).first();
      const cents = finalized && finalized.finalized_amount_cents !== null &&
                    finalized.finalized_amount_cents !== undefined
        ? Number(finalized.finalized_amount_cents) : null;
      return ok({ applied: false, already_applied: true,
        order_id: stop.order_id,
        items: items.map((i) => ({ package: i.package, quantity: i.quantity,
          custom_pieces: i.custom_pieces, seq: i.seq })),
        items_summary: itemsSummary(items),
        amount_due_cents: cents,
        amount_due_display: cents === null ? null : '$' + (cents / 100).toFixed(2),
        note: 'Already recorded. Nothing was changed a second time.' });
    }
  }

  if (body.expected_revision !== undefined && body.expected_revision !== null &&
      Number(body.expected_revision) !== Number(stop.revision)) {
    return badRequest('The Operator changed this order while you were here. ' +
      'Pull the latest and check before correcting it. Nothing was changed.',
      { reload_required: true, changed: false,
        current_revision: Number(stop.revision) });
  }

  const normalized = normalizeItems(body.items);
  if (normalized.error) return badRequest(normalized.error, { changed: false });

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
  const priced = priceItems(std, normalized.items, { service: stop.service });

  /* An override the Operator set by hand is a human decision and is not
     silently replaced by a recalculated total. */
  const amountCents = stop.amount_override_cents != null
    ? Number(stop.amount_override_cents) : priced.amount_due_cents;

  const ts = nowIso();
  const statements = [];

  const written = writeItemStatements(db, {
    orderId: stop.order_id, items: normalized.items,
    actorId: who.driverId, standardsRev: std.rev });
  statements.push(...written.statements);
  statements.push(amountStatement(db, stop.order_id, amountCents, ts));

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
            ?, ?, ?, ?, ?, ?, 'DRIVER', ?, ?, ?, ?`
  ).bind(
    newId('amd'), stopId, stop.order_id, stopId,
    JSON.stringify(normalized.items.map((i) => ({
      package: i.package, quantity: i.quantity,
      custom_pieces: i.custom_pieces === undefined ? null : i.custom_pieces }))),
    itemsSummary(normalized.items), amountCents, stop.service, std.rev,
    String(body.reason).trim(), who.driverId, Number(stop.revision),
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
  ).bind(amountCents, 'CORRECTION:driver', ts, ts, stopId));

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
  const ledgerId = await existingDeliveryRevenueId(db, stopId);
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
    ).bind(stopId).first();
    if (!open) {
      raisedException = true;
      statements.push(db.prepare(
        `INSERT INTO exceptions (id, type, route_stop_id, order_id, severity, message,
                                 resolved, created_at)
         VALUES (?, 'ORDER_CHANGED_AFTER_APPROVAL', ?, ?, 'HIGH', ?, 0, ?)`
      ).bind(newId('exc'), stopId, stop.order_id,
        stop.customer_name + ' — the driver corrected the order at the door: ' +
        itemsSummary(before) + ' → ' + itemsSummary(normalized.items) + '. ' +
        String(body.reason).trim(), ts));
    }
  }

  statements.push(auditStatement(db, {
    actorType: 'DRIVER', actorId: who.driverId, action: 'DRIVER_ITEM_CORRECTION',
    entityType: 'order', entityId: stop.order_id,
    before: { items: before.map((i) => ({ package: i.package, quantity: i.quantity,
      custom_pieces: i.custom_pieces })), summary: itemsSummary(before) },
    after: { items: normalized.items, summary: itemsSummary(normalized.items),
      amount_due_cents: amountCents, reason: String(body.reason).trim(),
      write_key: writeKey || null, route_status: stop.route_status }
  }));

  try {
    await db.batch(statements);
  } catch (err) {
    /* Nothing partial: the batch either replaced every line and the total, or
       left the old order exactly as it was. */
    return badRequest('That correction could not be saved. Nothing was changed — ' +
      'the order is still ' + itemsSummary(before) + '.',
      { changed: false, detail: String((err && err.message) || err) });
  }

  const after = await readItems(db, stop.order_id);
  return ok({
    applied: true,
    order_id: stop.order_id,
    items: after.map((i) => ({ package: i.package, quantity: i.quantity,
      custom_pieces: i.custom_pieces, seq: i.seq })),
    items_summary: itemsSummary(after),
    amount_due_cents: amountCents,
    amount_due_display: '$' + (amountCents / 100).toFixed(2),
    operator_notified: raisedException,
    note: raisedException
      ? 'Recorded. The Operator has been told the approved route changed.'
      : 'Recorded. The new total is $' + (amountCents / 100).toFixed(2) + '.'
  });
});
