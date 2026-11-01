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
import { customerAmountFor } from '../../_lib/price-truth.mjs';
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
    `SELECT s.id, s.order_id, s.status, s.route_id, s.standards_rev, s.wood_type,
            r.driver_id, r.status AS route_status, r.route_date,
            o.revision, o.customer_name, o.service, o.amount_override_cents,
            o.distance_state, o.distance_fee_cents, o.extra_work_cents, o.pricing_treatment, o.service_recovery_id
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

  /* A DRIVER PROPOSES; A PERSON DECIDES (P2R, 2026-09-21).
   *
   * This used to APPLY the correction the moment the driver pressed save: new
   * item lines on the ORDER, the order's amount, the stop's finalized amount and
   * the revenue ledger, all rewritten on the driver's word, with an exception
   * raised afterwards to say it had happened. The observation was always
   * legitimate — a driver who finds a Sophomore where HSF expected a Junior has
   * seen something real — but the ordered package and the money are canonical
   * order truth, and the owner's rule is that a driver never silently rewrites
   * them.
   *
   * So it is recorded as a PROPOSAL: exactly what was seen, what it would change,
   * and what it would cost. It becomes a card Lyle or Bray cannot miss, and the
   * same transaction runs, once, when one of them approves it
   * (`_lib/stop-correction.mjs`). Nothing about the order, the route or the
   * money moves until then. What the customer actually paid is a separate fact
   * the driver records at the door, and the money screen shows the difference
   * honestly until somebody decides. */
  const std = await getStandardsByRev(db, stop.standards_rev);
  const before = await readItems(db, stop.order_id);
  const priced = priceItems(std, normalized.items, { service: stop.service, woodType: stop.wood_type || null });
  /* What the customer would owe, accepted long-distance fee included (CR1). */
  const toCents = customerAmountFor(stop, { product: stop.amount_override_cents != null
    ? Number(stop.amount_override_cents) : priced.amount_due_cents }).customer_amount_cents;
  const fromRow = await db.prepare(
    `SELECT COALESCE(finalized_amount_cents, amount_due_cents) AS c FROM route_stops s
       JOIN orders o ON o.id = s.order_id WHERE s.id = ?`).bind(stopId).first().catch(() => null);
  const fromCents = fromRow && fromRow.c !== null && fromRow.c !== undefined ? Number(fromRow.c) : null;

  const ts = nowIso();

  /* A REPLAY IS ANSWERED BEFORE ANYTHING IS TOUCHED. The first version
     superseded older proposals and THEN tried the insert — so the phone's own
     offline retry of a proposal superseded that very proposal, the insert was
     ignored as a duplicate, and the one proposal Lyle was meant to decide on was
     gone. The write key is checked first; a replay changes nothing. */
  if (writeKey) {
    const seen = await db.prepare(
      `SELECT id, status FROM order_correction_proposals WHERE write_key = ?`).bind(writeKey).first();
    if (seen) {
      return ok({ applied: false, proposed: true, already_recorded: true,
        proposal_id: seen.id, status: seen.status, order_id: stop.order_id,
        note: 'Already sent to the Operator. Nothing was sent a second time.' });
    }
  }

  /* One open proposal per stop. A genuinely NEW one from the driver replaces the
     older one rather than stacking two different answers for Lyle to choose between. */
  await db.prepare(
    `UPDATE order_correction_proposals SET status = 'SUPERSEDED', decided_at = ?,
            decision_note = 'Replaced by a later proposal from the driver'
      WHERE route_stop_id = ? AND status = 'PROPOSED'`).bind(ts, stopId).run();

  const proposalId = newId('ocp');
  const res = await db.prepare(
    `INSERT OR IGNORE INTO order_correction_proposals
       (id, route_stop_id, order_id, driver_id, from_items_json, to_items_json,
        from_summary, to_summary, from_amount_cents, to_amount_cents, reason,
        expected_revision, write_key, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PROPOSED', ?)`
  ).bind(proposalId, stopId, stop.order_id, who.driverId,
    JSON.stringify(before.map((i) => ({ package: i.package, quantity: i.quantity,
      custom_pieces: i.custom_pieces }))),
    JSON.stringify(normalized.items.map((i) => ({ package: i.package, quantity: i.quantity,
      custom_pieces: i.custom_pieces === undefined ? null : i.custom_pieces }))),
    itemsSummary(before), itemsSummary(normalized.items), fromCents, toCents,
    String(body.reason).trim(), Number(stop.revision), writeKey || null, ts).run();

  if (!(res && res.meta && res.meta.changes)) {
    /* The same write key twice: the offline queue replaying. Same answer. */
    const seen = await db.prepare(
      `SELECT id, status FROM order_correction_proposals WHERE write_key = ?`).bind(writeKey).first();
    return ok({ applied: false, proposed: true, already_recorded: true,
      proposal_id: seen ? seen.id : null, status: seen ? seen.status : 'PROPOSED',
      order_id: stop.order_id,
      note: 'Already sent to the Operator. Nothing was sent a second time.' });
  }

  await db.batch([auditStatement(db, {
    actorType: 'DRIVER', actorId: who.driverId, action: 'DRIVER_CORRECTION_PROPOSED',
    entityType: 'order', entityId: stop.order_id,
    before: { summary: itemsSummary(before), amount_cents: fromCents },
    after: { summary: itemsSummary(normalized.items), amount_cents: toCents,
      reason: String(body.reason).trim(), write_key: writeKey || null, proposal_id: proposalId }
  })]);

  /* The ORDER is unchanged, and the reply says so plainly — the phone keeps
     showing what was approved, marked as waiting on a decision. */
  return ok({
    applied: false,
    proposed: true,
    proposal_id: proposalId,
    order_id: stop.order_id,
    items: before.map((i) => ({ package: i.package, quantity: i.quantity,
      custom_pieces: i.custom_pieces, seq: i.seq })),
    items_summary: itemsSummary(before),
    proposed_items_summary: itemsSummary(normalized.items),
    proposed_amount_cents: toCents,
    proposed_amount_display: '$' + (toCents / 100).toFixed(2),
    note: 'Sent to the Operator: ' + itemsSummary(before) + ' → ' +
      itemsSummary(normalized.items) + '. Nothing changes until they approve it.'
  });
});
