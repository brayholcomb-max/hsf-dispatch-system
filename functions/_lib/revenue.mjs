/* The revenue ledger.

   One rule underpins the whole file: **money is only money when someone can say
   where it came from**. Every entry carries a source_type, a data_mode, and —
   for imported history — the original numbers it was derived from.

   The second rule: a number nobody has explained does not get counted. A legacy
   row where Paid exceeds Due might be a tip, might be an extra service, might
   be a typo from two years ago. Until the owner says which, the difference sits
   in NEEDS REVIEW and contributes to no total. Quietly folding it into revenue
   would make the books look complete and be wrong. */

import { newId, nowIso, audit, dollarStringFromCents } from './db.mjs';

export const MODES = ['PRODUCTION', 'TRAINING', 'PRACTICE', 'SANDBOX', 'TEST'];
export const SOURCE_TYPES = ['APP_DELIVERY', 'MANUAL', 'LEGACY_REVENUE_TRACK', 'ADJUSTMENT'];
/* 5.0H.82: NO_PAYMENT_DUE is a complimentary make-good ($0 charged, nothing to
   chase). PAYMENT_UNKNOWN is a real charge on a delivery nobody has said was
   paid or unpaid; it is outstanding and unverified, never assumed paid. */
export const STATUSES = ['RECEIVED', 'UNPAID', 'PARTIAL', 'ADJUSTED', 'VOID', 'AWAITING_CONFIRMATION',
  'NO_PAYMENT_DUE', 'PAYMENT_UNKNOWN'];
export const DIFF_CLASSES = ['UNCLASSIFIED', 'DRIVER_TIP', 'HSF_REVENUE', 'OTHER'];

/* CLASSIFYING AN EXCESS, AND CHANGING ONE'S MIND ABOUT IT (OS1 review S4).
 *
 * The invariant, per row: HSF revenue (`collected` = the smaller of amount and received) counts the
 * excess exactly when the class is HSF_REVENUE, and a DRIVER_TIP excess is never in it. So:
 *
 *   -> HSF_REVENUE      the excess starts counting: amount and received become the cash actually
 *                       handed over. Where the excess already sits inside received (an app
 *                       delivery, ADD REVENUE, PAST SALE) it is not added again; on a legacy row
 *                       where it arrived on top, it is added once. Already HSF_REVENUE: no change.
 *   HSF_REVENUE -> any  the excess stops counting: amount returns to what the delivery was worth.
 *                       received keeps the cash actually handed over, so the excess now sits inside
 *                       it, and a later move back finds it there and never adds it twice.
 *   anything else       figures unchanged; only the class moves.
 *
 * Pure, so every transition is tested without a database. */
export function reclassifyFigures(row, cls) {
  const from = String((row && row.difference_class) || '').toUpperCase();
  const to = String(cls || '').toUpperCase();
  const excess = Math.max(0, Number((row && row.difference_cents) || 0));
  const amount = Number((row && row.amount_cents) || 0);
  const received = Number((row && row.received_cents) || 0);
  const counted = from === 'HSF_REVENUE';
  if (to === 'HSF_REVENUE') {
    if (counted) return { amount, received, already: true };
    if (!excess) return { amount, received };
    const inside = String(row.source_type) === 'APP_DELIVERY' || received >= amount + excess;
    const actual = inside ? received : received + excess;
    return { amount: actual, received: actual };
  }
  if (counted && excess) return { amount: Math.max(0, amount - excess), received };
  return { amount, received };
}

/* Only PRODUCTION is real money. Everything else exists so people can learn the
   app without moving a number the owner reports to anyone. */
export const REAL_MONEY_SQL = `data_mode = 'PRODUCTION' AND status != 'VOID'`;

export function normalizeMode(raw) {
  const m = String(raw || '').toUpperCase().trim();
  return MODES.includes(m) ? m : 'PRODUCTION';
}

export function statusFor(amountCents, receivedCents, opts = {}) {
  const amt = Number(amountCents) || 0;
  const got = Number(receivedCents) || 0;
  /* NOTHING CHARGED, NOTHING RECEIVED: NO PAYMENT DUE, NEVER UNPAID (production 2026-10-22). A $0 COMPLIMENTARY delivery
     whose amount was re-confirmed as 0 (AMOUNT_CORRECTED) went from NO_PAYMENT_DUE to UNPAID through here, and TODAY
     raised a CRITICAL "Unpaid delivery · 0.00". */
  if (amt <= 0 && got <= 0) return 'NO_PAYMENT_DUE';
  if (got <= 0) {
    /* 5.0H — the owner's rule: a driver saying "Venmo" is not money arriving.
       A delivery where a payment was REPORTED but nobody has confirmed it sits
       in its own status, so it reads as "waiting on me to look" rather than as
       a customer who has not paid. Both are unpaid; only one is the customer's
       fault, and they need different follow-up. */
    /* A DRIVER'S "UNPAID" IS NOT A REPORTED PAYMENT (pay-later-1, production 2026-11-07). COMPLETE passed the door's
       method straight in, so a stop the driver marked UNPAID (Hilger 11/7, Kranz 11/1) was booked AWAITING_CONFIRMATION:
       "a payment to confirm" on the verify pile, never chased, no money text. money-truth.mjs already excluded it. */
    const reported = String(opts.reportedMethod || '').toUpperCase();
    return reported && reported !== 'UNPAID' ? 'AWAITING_CONFIRMATION' : 'UNPAID';
  }
  if (got >= amt) return 'RECEIVED';
  return 'PARTIAL';
}

/* A delivery that actually completed becomes one ledger entry, and stays one
   however many times the event is replayed. */
/* THE SAME LEDGER WRITE, AS A STATEMENT (5.0H.20, Part 1B).

   `upsertDeliveryRevenue` runs its own statement, which is fine when it is the
   only thing happening. It is not fine inside `driver/events.js`, where the
   event receipt and every side effect now have to commit as one transaction —
   a ledger write that ran separately could fail after the delivery was
   recorded, and the retry would find the event id and skip everything.

   Same decision, same shape, returned rather than run. The read it needs is
   done by the caller and passed in, so this function performs no I/O of its
   own and can sit in anybody's batch. */
export function deliveryRevenueStatement(db, {
  existingId = null,
  routeStopId, orderId, driverId, customerName, amountCents,
  receivedCents = 0, paymentMethod = null, occurredDate,
  standardsRev = null, dataMode = 'PRODUCTION', createdBy = 'system', note = null,
  complimentary = false
}) {
  const sourceRef = 'stop:' + routeStopId;
  /* ONE ECONOMIC KEY PER REAL ORDER (5.0H.82). The same key reconciliation,
     manual catch-up and the tracker bridge use, so none of them can book this
     delivery a second time. */
  const sourceKey = orderId ? 'HSF-ORDER-' + orderId : null;
  const ts = nowIso();
  /* A COMPLIMENTARY MAKE-GOOD IS WORK, NOT REVENUE (5.0H.82). $0 charged and
     nothing to chase: statusFor(0, 0) said UNPAID, which put a free delivery in
     the customer-owes queue. */
  const amt = complimentary ? 0 : (Number(amountCents) || 0);
  const got = Number(receivedCents) || 0;
  const status = complimentary ? 'NO_PAYMENT_DUE' : statusFor(amt, got, { reportedMethod: paymentMethod });

  /* MONEY THAT ARRIVED AND WAS NOT EXPECTED HAS TO BE EXPLAINED.

     `difference_cents` and `difference_class` existed and nothing ever wrote
     them on a delivery line. So a customer handing over $300 against a $295
     delivery produced a RECEIVED row with $300 in it, a $5 difference recorded
     nowhere, and no prompt to say what the $5 was — a tip the driver should
     have, HSF revenue, or a mistake. Five dollars a time, across a season,
     unexplained in the books.

     Only an OVERPAYMENT is marked UNCLASSIFIED. An underpayment is already
     explained by the PARTIAL or UNPAID status and needs no second flag — and
     flagging it would put every part payment into the classification queue on
     top of the chase queue it is already in. */
  const difference = got - amt;
  const diffClass = difference > 0 ? 'UNCLASSIFIED' : null;

  if (existingId) {
    /* A REPLAY NEVER UNDOES A VERIFIED PAYMENT (5.0H.82). The line this updates
       may already carry money Bray verified (the payment screen, or a manual
       catch-up that got there before a phone's queued COMPLETE). Received money
       only ever rises here, and the status follows the money actually on the
       row, not the phone's older view of it. */
    return db.prepare(
      `UPDATE revenue_entries
          SET amount_cents = ?,
              /* A STATED VERIFICATION IS FINAL FOR THE PHONE (5.0H.82). Once Bray
                 has recorded what arrived (paid_raw_cents set), a replayed COMPLETE
                 reads the stop's payment row, which holds the total handed over, and
                 would fold a tip back into received revenue. It leaves received,
                 status and difference exactly as recorded. */
              received_cents = CASE WHEN paid_raw_cents IS NOT NULL THEN received_cents
                                    ELSE MAX(COALESCE(received_cents, 0), ?) END,
              status = CASE
                WHEN ? = 1 THEN 'NO_PAYMENT_DUE'
                WHEN paid_raw_cents IS NOT NULL THEN status
                WHEN MAX(COALESCE(received_cents, 0), ?) >= ? AND ? > 0 THEN 'RECEIVED'
                WHEN MAX(COALESCE(received_cents, 0), ?) > 0 THEN 'PARTIAL'
                ELSE ? END,
              payment_method = COALESCE(?, payment_method),
              customer_name = ?, driver_id = ?, occurred_date = ?, standards_rev = ?,
              data_mode = ?, note = COALESCE(?, note),
              difference_cents = CASE WHEN paid_raw_cents IS NOT NULL THEN difference_cents
                                      ELSE MAX(COALESCE(received_cents, 0), ?) - ? END,
              difference_class = COALESCE(?, difference_class),
              source_key = COALESCE(source_key, ?),
              charge_kind = ?,
              updated_at = ?
        WHERE id = ?`
    ).bind(amt, got,
      complimentary ? 1 : 0, got, amt, amt, got, status,
      paymentMethod, customerName || null,
      driverId || null, occurredDate, standardsRev, normalizeMode(dataMode), note,
      got, amt, diffClass,
      sourceKey, complimentary ? 'COMPLIMENTARY' : 'CHARGED', ts,
      existingId);
  }

  return db.prepare(
    `INSERT INTO revenue_entries
       (id, occurred_date, amount_cents, received_cents, status, payment_method,
        source_type, source_ref, order_id, route_stop_id, driver_id, customer_name,
        standards_rev, data_mode, note, created_by, created_at, updated_at,
        difference_cents, difference_class, source_key, charge_kind)
     VALUES (?, ?, ?, ?, ?, ?, 'APP_DELIVERY', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('rev'), occurredDate, amt, got, status, paymentMethod,
    sourceRef, orderId || null, routeStopId, driverId || null, customerName || null,
    standardsRev, normalizeMode(dataMode), note, createdBy, ts, ts,
    difference, diffClass, sourceKey, complimentary ? 'COMPLIMENTARY' : 'CHARGED');
}

/* The id of the ledger line a delivery's COMPLETE should update, or null.

   5.0H.82: the ORDER's economic line wins when one exists (a manual catch-up or
   reconciliation may have booked the charge before the phone's queued COMPLETE
   arrived, or the order was re-routed onto a second stop). Updating that line
   instead of inserting another is what keeps one charge per real order; an
   insert would also collide with the unique source key and abort the delivery. */
export async function existingDeliveryRevenueId(db, routeStopId, orderId = null) {
  if (orderId) {
    const byKey = await db.prepare(
      `SELECT id FROM revenue_entries WHERE source_key = ?`
    ).bind('HSF-ORDER-' + orderId).first();
    if (byKey) return byKey.id;
  }
  const row = await db.prepare(
    `SELECT id FROM revenue_entries WHERE source_type = 'APP_DELIVERY' AND source_ref = ?`
  ).bind('stop:' + routeStopId).first();
  return row ? row.id : null;
}

export async function upsertDeliveryRevenue(db, {
  routeStopId, orderId, driverId, customerName, amountCents,
  receivedCents = 0, paymentMethod = null, occurredDate,
  standardsRev = null, dataMode = 'PRODUCTION', createdBy = 'system', note = null
}) {
  const sourceRef = 'stop:' + routeStopId;
  const ts = nowIso();
  const amt = Number(amountCents) || 0;
  const got = Number(receivedCents) || 0;

  const existing = await db.prepare(
    `SELECT id FROM revenue_entries WHERE source_type = 'APP_DELIVERY' AND source_ref = ?`
  ).bind(sourceRef).first();

  if (existing) {
    await db.prepare(
      `UPDATE revenue_entries
          SET amount_cents = ?, received_cents = ?, status = ?, payment_method = ?,
              customer_name = ?, driver_id = ?, occurred_date = ?, standards_rev = ?,
              data_mode = ?, note = ?, updated_at = ?
        WHERE id = ?`
    ).bind(amt, got, statusFor(amt, got, { reportedMethod: paymentMethod }), paymentMethod, customerName || null,
      driverId || null, occurredDate, standardsRev, normalizeMode(dataMode), note, ts, existing.id).run();
    return { id: existing.id, created: false, updated: true };
  }

  const id = newId('rev');
  await db.prepare(
    `INSERT INTO revenue_entries
       (id, occurred_date, amount_cents, received_cents, status, payment_method,
        source_type, source_ref, order_id, route_stop_id, driver_id, customer_name,
        description, standards_rev, data_mode, created_by, created_at, updated_at, note)
     VALUES (?, ?, ?, ?, ?, ?, 'APP_DELIVERY', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, occurredDate, amt, got, statusFor(amt, got, { reportedMethod: paymentMethod }), paymentMethod, sourceRef,
    orderId || null, routeStopId, driverId || null, customerName || null,
    'Delivery', standardsRev, normalizeMode(dataMode), createdBy, ts, ts, note).run();

  return { id, created: true, updated: false };
}

/* The interpretation step for an imported legacy row, kept in one place so the
   rule is auditable rather than scattered through an importer.

   `Due` is what HSF said the job was worth, so that is what is recognised. Any
   excess payment is preserved and left unexplained on purpose. */
export function interpretLegacyRow({ dueCents, paidCents }) {
  const due = Number.isFinite(dueCents) ? dueCents : null;
  const paid = Number.isFinite(paidCents) ? paidCents : null;

  /* Nothing to go on. */
  if (due === null && paid === null) {
    return { amount_cents: 0, received_cents: 0, status: 'UNPAID', difference_cents: null, difference_class: null };
  }

  /* Paid but no Due recorded: the payment is the only evidence of value, so it
     is recognised — and flagged, because a sale with no price is worth a look. */
  if (due === null) {
    return {
      amount_cents: paid, received_cents: paid, status: 'RECEIVED',
      difference_cents: null, difference_class: 'UNCLASSIFIED',
      difference_note: 'No Due recorded on the original row — amount taken from Paid.'
    };
  }

  if (paid === null || paid === 0) {
    return { amount_cents: due, received_cents: 0, status: 'UNPAID', difference_cents: null, difference_class: null };
  }

  const diff = paid - due;
  if (diff === 0) {
    return { amount_cents: due, received_cents: due, status: 'RECEIVED', difference_cents: 0, difference_class: null };
  }
  if (diff < 0) {
    /* Underpaid: recognise the full amount, record what actually arrived. */
    return {
      amount_cents: due, received_cents: paid, status: 'PARTIAL',
      difference_cents: diff, difference_class: null
    };
  }
  /* Overpaid. Recognise ONLY what HSF charged; the excess waits for a human. */
  return {
    amount_cents: due, received_cents: due, status: 'RECEIVED',
    difference_cents: diff, difference_class: 'UNCLASSIFIED',
    difference_note: 'Paid ' + dollarStringFromCents(paid) + ' against ' +
      dollarStringFromCents(due) + ' due. The extra is not counted until it is classified.'
  };
}

/* Totals. Deliberately excludes anything not PRODUCTION, anything VOID, and
   every unclassified difference. */
export async function revenueTotals(db, { year = null } = {}) {
  const where = [REAL_MONEY_SQL];
  const binds = [];
  if (year) { where.push(`substr(occurred_date, 1, 4) = ?`); binds.push(String(year)); }

  const row = await db.prepare(
    `SELECT COUNT(*) AS entries,
            COALESCE(SUM(amount_cents), 0) AS captured_cents,
            COALESCE(SUM(received_cents), 0) AS received_cents,
            COALESCE(SUM(CASE WHEN status IN ('UNPAID','PARTIAL','AWAITING_CONFIRMATION','PAYMENT_UNKNOWN')
                              THEN amount_cents - received_cents ELSE 0 END), 0) AS outstanding_cents,
            COALESCE(SUM(CASE WHEN status = 'AWAITING_CONFIRMATION'
                              THEN amount_cents ELSE 0 END), 0) AS awaiting_cents
       FROM revenue_entries WHERE ${where.join(' AND ')}`
  ).bind(...binds).first();

  const review = await db.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(difference_cents), 0) AS cents
       FROM revenue_entries
      WHERE ${REAL_MONEY_SQL} AND difference_class = 'UNCLASSIFIED'
        ${year ? "AND substr(occurred_date, 1, 4) = ?" : ''}`
  ).bind(...(year ? [String(year)] : [])).first();

  /* THE CATEGORIES LYLE READS (Revenue Truth 2). "Captured" was the sum of what deliveries were
     worth, and it was being read as money collected. Those differ whenever something is owed, and
     the owner's ledger counts money paid. So each kind of money now has its own figure:
       collected   HSF revenue that actually arrived: the smaller of received and charged per entry.
                   Money paid over the price is NOT in it until someone classifies it.
       tips        the drivers' money. Stated tips plus excesses classified as DRIVER_TIP.
       make_goods  free deliveries: a count, never revenue. */
  const cat = await db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN received_cents > amount_cents THEN amount_cents
                              ELSE received_cents END), 0) AS collected_cents,
            COALESCE(SUM(COALESCE(tip_cents, 0)), 0) +
            COALESCE(SUM(CASE WHEN difference_class = 'DRIVER_TIP' AND difference_cents > 0
                              THEN difference_cents ELSE 0 END), 0) AS tips_cents,
            COALESCE(SUM(CASE WHEN charge_kind = 'COMPLIMENTARY' OR status = 'NO_PAYMENT_DUE'
                              THEN 1 ELSE 0 END), 0) AS make_goods,
            COALESCE(SUM(CASE WHEN source_type = 'PAST_SALE' THEN 1 ELSE 0 END), 0) AS past_sales
       FROM revenue_entries WHERE ${where.join(' AND ')}`
  ).bind(...binds).first();
  const collected = Number((cat && cat.collected_cents) || 0);
  const tips = Number((cat && cat.tips_cents) || 0);

  const awaiting = Number((row && row.awaiting_cents) || 0);
  const captured = Number((row && row.captured_cents) || 0);
  const received = Number((row && row.received_cents) || 0);
  const outstanding = Number((row && row.outstanding_cents) || 0);
  const reviewCents = Number((review && review.cents) || 0);

  return {
    entries: Number((row && row.entries) || 0),
    captured_cents: captured, captured_display: dollarStringFromCents(captured),
    received_cents: received, received_display: dollarStringFromCents(received),
    outstanding_cents: outstanding, outstanding_display: dollarStringFromCents(outstanding),
    awaiting_confirmation_cents: awaiting,
    awaiting_confirmation_display: dollarStringFromCents(awaiting),
    needs_review_count: Number((review && review.n) || 0),
    needs_review_cents: reviewCents,
    needs_review_display: dollarStringFromCents(reviewCents),
    collected_cents: collected, collected_display: dollarStringFromCents(collected),
    tips_cents: tips, tips_display: dollarStringFromCents(tips),
    make_goods: Number((cat && cat.make_goods) || 0),
    past_sales: Number((cat && cat.past_sales) || 0),
    /* Said out loud on the screen, because a revenue figure with an unstated
       basis is the kind of number people quote later. */
    basis: 'App-captured deliveries plus manual and imported entries. ' +
      'Historical completeness depends on what has been imported. ' +
      'Unclassified overpayments are excluded until someone says what they were.'
  };
}

export async function auditRevenue(db, actor, action, entityId, after) {
  await audit(db, {
    actorType: 'OPERATOR', actorId: actor, action,
    entityType: 'revenue_entry', entityId, after
  });
}

/* COMPLETED, BUT NOTHING SAYS WHAT WAS DELIVERED OR PAID (Revenue Truth 2).
   The order sheet's status field could say COMPLETED without recording a delivery or a cent,
   and two real 2026 sales sat outside revenue that way. Any such order is listed here so the
   money screen can ask for the one thing missing. Orders only: past sales have no order. */
export async function completedWithoutRecord(db, { year = null } = {}) {
  const binds = [];
  let yearSql = '';
  if (year) {
    yearSql = ` AND substr(COALESCE(o.planned_date, o.requested_date, o.created_at), 1, 4) = ?`;
    binds.push(String(year));
  }
  const { results = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.package,
            COALESCE(o.amount_override_cents, o.amount_due_cents) AS due_cents,
            COALESCE(o.planned_date, o.requested_date) AS delivery_date, o.updated_at
       FROM orders o
      WHERE o.order_status = 'COMPLETED'
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
        AND o.practice_session_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM past_deliveries p WHERE p.order_id = o.id)
        AND NOT EXISTS (SELECT 1 FROM revenue_entries r
                         WHERE r.status != 'VOID'
                           AND (r.order_id = o.id
                                OR (r.covers_order_ids_json IS NOT NULL
                                    AND instr(r.covers_order_ids_json, '"' || o.id || '"') > 0)))
        AND NOT EXISTS (SELECT 1 FROM route_stops s WHERE s.order_id = o.id AND s.status = 'COMPLETE')` +
      yearSql + ` ORDER BY delivery_date DESC LIMIT 100`
  ).bind(...binds).all();
  return results.map((o) => ({
    order_id: o.id, customer_name: o.customer_name, package: o.package,
    delivery_date: o.delivery_date,
    due_display: o.due_cents === null ? null : dollarStringFromCents(o.due_cents),
    says: 'Marked completed, but no delivery or payment is recorded, so it is not in revenue.',
    do_this: 'Open the order and record the delivery: when, and how much money came in.'
  }));
}
