/* ONE PRICE TRUTH — DISTANCE FEE (ported onto live in CR1 2026-09-21 from hotfix-distance-fee ed4384c; no migration).
 *
 * THE DEFECT. 5.0H.58 records an accepted long-distance fee on the order (`distance_state = FEE_ACCEPTED`,
 * `distance_fee_cents`) and deliberately keeps it apart from what the wood is worth. Nothing else ever read it:
 * approval froze the wood only, so the Driver was told to collect the wood, the ledger booked the wood, and a Driver
 * who collected the fee as well opened a false payment mismatch.
 *
 * THE RULE, read by every money surface:
 *
 *     CUSTOMER AMOUNT = PRODUCT + ACCEPTED SURCHARGE + TIMED EXTRA WORK   (a make-good: $0, whatever else is on the order)
 *
 *     PRODUCT           a person's total (`amount_override_cents`) when one was set, else the priced wood (`amount_due_cents`)
 *     ACCEPTED SURCHARGE `distance_fee_cents`, ONLY while `distance_state = 'FEE_ACCEPTED'` (a re-measure resets the state
 *                       and leaves the old figure in the column, so the column alone is never trusted)
 *     TIMED EXTRA WORK   `extra_work_cents` (0116, extra-work-hourly-1): rate x minutes to the nearest dollar, written by
 *                       _lib/extra-work.mjs once the work is timed; 0 before
 *
 * `orders.amount_due_cents` keeps meaning the wood (0052). `route_stops.finalized_amount_cents` and the ledger's
 * `amount_cents` mean the CUSTOMER AMOUNT. The fee's share of a charge stays derivable from the order; Stage J adds a
 * `surcharge_cents` column on top of this same file when it ships. Production held no fee when this was written, so no
 * earlier finalized amount or ledger line can already contain one: nothing is counted twice.
 */
import { newId, nowIso, auditStatement } from './db.mjs';
import { paymentObligationFor } from './payment-obligation.mjs';

export const PRICE_ORDER_COLUMNS =
  'o.amount_due_cents, o.amount_override_cents, o.distance_state, o.distance_fee_cents, o.pricing_treatment, o.service_recovery_id, ' +
  'o.extra_work_cents';

const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

/* The same rule in SQL, for readers that total in the database. Must agree with customerAmountFor. */
export const customerAmountSql = (alias = 'o') => {
  const p = alias ? alias + '.' : '';
  return `(CASE WHEN UPPER(COALESCE(${p}pricing_treatment, '')) = 'COMPLIMENTARY'
                OR (${p}service_recovery_id IS NOT NULL AND ${p}amount_override_cents = 0) THEN 0
           ELSE COALESCE(${p}amount_override_cents, ${p}amount_due_cents)
                + CASE WHEN ${p}distance_state = 'FEE_ACCEPTED' AND COALESCE(${p}distance_fee_cents, 0) > 0
                       THEN ${p}distance_fee_cents ELSE 0 END
                + CASE WHEN COALESCE(${p}extra_work_cents, 0) > 0 THEN ${p}extra_work_cents ELSE 0 END END)`;
};

/* A make-good is physical work with $0 revenue (decision 2026-09-14). */
export function isComplimentary(order) {
  if (!order) return false;
  if (String(order.pricing_treatment || '').toUpperCase() === 'COMPLIMENTARY') return true;
  return !!order.service_recovery_id && num(order.amount_override_cents) === 0;
}

export function acceptedSurchargeCents(order) {
  if (!order || String(order.distance_state || '').toUpperCase() !== 'FEE_ACCEPTED') return 0;
  const fee = num(order.distance_fee_cents);
  return fee !== null && fee > 0 ? Math.round(fee) : 0;
}

/* EXTRA WORK BY THE HOUR, ONCE TIMED (extra-work-hourly-1, migration 0116). `orders.extra_work_cents` is the charge the
   driver's (or the Operator's) recorded minutes made: rate x minutes to the nearest dollar (pricing.js extraWorkCents),
   written only by _lib/extra-work.mjs. NULL or 0 until the work is timed, so an order with extra work nobody has timed
   yet owes the product and the fee, and the phone asks for the time before the stop can finish. */
export function extraWorkChargeCents(order) {
  const c = num(order && order.extra_work_cents);
  return c !== null && c > 0 ? Math.round(c) : 0;
}

export function productCents(order) {
  if (!order) return null;
  const override = num(order.amount_override_cents);
  return override !== null ? override : num(order.amount_due_cents);
}

/* `product` may be passed when the caller has just priced the wood (approval, a count at the door). */
export function customerAmountFor(order, { product } = {}) {
  const wood = product === undefined ? productCents(order) : num(product);
  const complimentary = isComplimentary(order);
  const fee = acceptedSurchargeCents(order);
  const surcharge = complimentary ? 0 : fee;
  const extra = complimentary ? 0 : extraWorkChargeCents(order);
  return {
    product_cents: complimentary ? 0 : wood,
    surcharge_cents: surcharge,
    /* extra-work-hourly-1: the timed extra work, a third part beside the product and the fee. */
    extra_work_cents: extra,
    customer_amount_cents: complimentary ? 0 : (wood === null ? null : wood + surcharge + extra),
    complimentary,
    ignored_surcharge_cents: complimentary ? fee : 0
  };
}

/* THE CUSTOMER TOTAL, AS A PERSON READS IT (fee-total-display-1, Lyle 2026-10-22).
 *
 * THE DEFECT. The money path already charged wood + accepted fee (above), but the Operator's order sheet header,
 * the ORDERS rows and an unsent day's route view printed the WOOD ("$109.00") for a customer who had said yes to a
 * $25 long-distance fee. Lyle: "the app is still not showing the trip charge in the total". A driver or an owner
 * reading $109 collects $109.
 *
 * THE RULE, for every screen that prints one order's amount: the figure is customerAmountFor (never a second sum),
 * with one small line saying what it is made of.
 *
 *   ACCEPTED   "$134.00" with "$109 Sophomore + $25 long-distance fee"
 *   PENDING    the wood only ("$109.00") with "+ $25 fee if they say yes": a proposal is not a charge
 *   otherwise  the figure, no line (local, waived, a make-good)
 *
 * `frozenCents` is a stop's frozen customer amount (a sent day): the figure is that frozen number, and the line
 * splits it by the order's accepted fee. `pendingFeeCents` comes from the fee sheet's own figure (customer-total.mjs). */
export const PENDING_FEE_STATES = ['AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED'];

/* 10900 -> "$109", 10627 -> "$106.27", 205763 -> "$2,057.63". */
export function shortMoney(cents) {
  const c = num(cents);
  if (c === null) return '';
  const abs = Math.abs(Math.round(c));
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = abs % 100;
  return (c < 0 ? '-' : '') + '$' + whole + (rest ? '.' + String(rest).padStart(2, '0') : '');
}

export function customerTotalView(order, { product, frozenCents, pendingFeeCents = null, label = null } = {}) {
  const amt = customerAmountFor(order || {}, product === undefined ? {} : { product });
  let customer = amt.customer_amount_cents;
  let surcharge = amt.surcharge_cents;
  let extra = amt.extra_work_cents || 0;
  let wood = amt.product_cents;
  const frozen = num(frozenCents);
  if (frozen !== null) {
    customer = frozen;
    surcharge = surcharge > 0 && frozen >= surcharge ? surcharge : 0;
    extra = extra > 0 && frozen - surcharge >= extra ? extra : 0;
    wood = frozen - surcharge - extra;
  }
  const state = String((order && order.distance_state) || '').toUpperCase();
  const pending = !amt.complimentary && surcharge === 0 && PENDING_FEE_STATES.includes(state);
  const pendingFee = pending ? num(pendingFeeCents) : null;
  const feeState = surcharge > 0 ? 'ACCEPTED' : (pending ? 'PENDING' : null);
  let line = null;
  if (feeState === 'ACCEPTED' && wood !== null) {
    line = shortMoney(wood) + (label ? ' ' + label : '') + ' + ' + shortMoney(surcharge) + ' long-distance fee';
  } else if (feeState === 'PENDING') {
    line = pendingFee !== null && pendingFee > 0 ? '+ ' + shortMoney(pendingFee) + ' fee if they say yes'
      : 'Long-distance fee not decided yet';
  }
  /* extra-work-hourly-1: timed extra work is said too ("$295 Junior + $20 long-distance fee + $39 extra work"). */
  if (extra > 0 && wood !== null) {
    line = (line && feeState === 'ACCEPTED' ? line : shortMoney(wood) + (label ? ' ' + label : '') +
      (line ? ' (' + line + ')' : '')) + ' + ' + shortMoney(extra) + ' extra work';
  }
  return {
    product_cents: wood,
    surcharge_cents: surcharge,
    extra_work_cents: extra,
    customer_amount_cents: customer,
    customer_amount_display: customer === null ? null : (customer < 0 ? '-' : '') +
      Math.floor(Math.abs(customer) / 100) + '.' + String(Math.abs(customer) % 100).padStart(2, '0'),
    fee_state: feeState,
    pending_fee_cents: pendingFee,
    fee_line: line
  };
}

export async function orderPriceRow(db, orderId) {
  return db.prepare(
    `SELECT o.id, ${PRICE_ORDER_COLUMNS}, o.amount_override_reason, o.order_status, o.data_mode,
            o.practice_session_id, o.archived_at
       FROM orders o WHERE o.id = ?`).bind(orderId).first();
}

/* AN ORDER'S PRICE CHANGED; THE STOPS NOT YET DELIVERED FOLLOW IT (livefix-2, 2026-10-11).
 *
 * Statements, not a write: the order edit puts them in the SAME batch as the edit, so the order and the stop it
 * is on can never disagree. `order` is the order AS IT WILL BE after the edit (override, wood price, fee, treatment).
 *
 *   follows   a stop that is not COMPLETE/CANCELED, on a route that is not CANCELED, production data
 *   leaves    a COMPLETE stop (history), and a stop whose figure came from the driver's own count at the door
 *             (finalized_basis CORRECTION:...): somebody stood in the driveway and counted.
 *   writes    finalized_amount_cents (the one figure the Driver, the payment check and the revenue line read),
 *             the snapshot's amount / wood / fee / payment_obligation so a phone that has not downloaded yet gets
 *             a consistent stop, and one DRIVER_AMOUNT_FOLLOWS_PRICE audit row per stop with both numbers. */
export async function pendingStopRefreezeStatements(db, { orderId, order, actor, reason, ts }) {
  const out = { statements: [], stops: [] };
  const amount = customerAmountFor(order);
  const total = amount.customer_amount_cents;
  if (total === null) return out;
  const at = ts || nowIso();
  const { results: stops = [] } = await db.prepare(
    `SELECT s.id, s.finalized_amount_cents, s.finalized_basis, s.operational_snapshot_json
       FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.order_id = ? AND UPPER(s.status) NOT IN ('COMPLETE', 'CANCELED') AND r.status <> 'CANCELED'
        AND (s.data_mode IS NULL OR s.data_mode = 'PRODUCTION')`).bind(orderId).all();
  const personSet = order.amount_override_cents !== null && order.amount_override_cents !== undefined &&
    order.amount_override_cents !== '';
  const obligation = paymentObligationFor(total, personSet ? 'ORDER_TOTAL_OVERRIDE' : 'COMPUTED');
  for (const s of stops) {
    if (String(s.finalized_basis || '').startsWith('CORRECTION:')) continue;
    let snapNow = {};
    try { snapNow = s.operational_snapshot_json ? JSON.parse(s.operational_snapshot_json) : {}; } catch { snapNow = {}; }
    if (num(s.finalized_amount_cents) === total && num(snapNow.amount_due_cents) === total &&
        String(snapNow.payment_obligation || '') === obligation) continue;   // already agrees: write nothing
    out.statements.push(db.prepare(
      `UPDATE route_stops
          SET finalized_amount_cents = ?, finalized_basis = ?, finalized_at = ?,
              operational_snapshot_json = CASE WHEN json_valid(operational_snapshot_json)
                THEN json_set(operational_snapshot_json, '$.amount_due_cents', ?, '$.product_amount_cents', ?,
                              '$.surcharge_cents', ?, '$.payment_obligation', ?)
                ELSE operational_snapshot_json END,
              updated_at = ?
        WHERE id = ? AND UPPER(status) NOT IN ('COMPLETE', 'CANCELED')`
    ).bind(total, 'ORDER_EDIT:' + String(reason || 'PRICE').slice(0, 40), at,
      total, total - amount.surcharge_cents - (amount.extra_work_cents || 0), amount.surcharge_cents, obligation, at, s.id));
    out.statements.push(auditStatement(db, { actorType: 'OPERATOR', actorId: actor || 'operator',
      action: 'DRIVER_AMOUNT_FOLLOWS_PRICE', entityType: 'route_stop', entityId: s.id,
      before: { amount_cents: num(s.finalized_amount_cents) },
      after: { amount_cents: total, surcharge_cents: amount.surcharge_cents, reason: reason || null } }));
    out.stops.push({ stop_id: s.id, amount_cents: total, was_cents: num(s.finalized_amount_cents) });
  }
  return out;
}

/* A FEE WAS ANSWERED; MAKE EVERY DOWNSTREAM EXPECTATION AGREE WITHOUT REWRITING A PAYMENT.
 *
 *   stops   (only with `includePendingStops`) an approved stop not yet delivered gets the customer amount as its
 *           finalized figure — the one the Driver reads — and a stop that now owes money never stays "no payment due".
 *   ledger  the order's one keyed charge line moves to the new amount. Received money is never touched; the status
 *           follows what arrived (UNPAID/AWAITING, PARTIAL with the balance, or RECEIVED with any excess left
 *           UNCLASSIFIED for Bray). Old value, new value, who, when and why go to economic_corrections in the same
 *           transaction.
 *   never   a make-good line, a VOID line, an ADJUSTED line, a practice row. */
export async function convergeChargeExpectation(db, { orderId, actor, reason, includePendingStops = false }) {
  const o = await orderPriceRow(db, orderId);
  if (!o) return { found: false };
  if ((o.data_mode && o.data_mode !== 'PRODUCTION') || o.practice_session_id) return { found: true, skipped: 'NOT_PRODUCTION' };
  const amount = customerAmountFor(o);
  const total = amount.customer_amount_cents;
  const out = { found: true, order_id: orderId, customer_amount_cents: total, surcharge_cents: amount.surcharge_cents,
    stops_updated: 0, ledger: null };
  if (total === null) return { ...out, unknown: true };
  const ts = nowIso();
  const statements = [];

  if (includePendingStops) {
    const { results: stops = [] } = await db.prepare(
      `SELECT s.id, s.finalized_amount_cents, json_extract(s.operational_snapshot_json, '$.payment_obligation') AS obligation
         FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE s.order_id = ? AND UPPER(s.status) NOT IN ('COMPLETE', 'CANCELED') AND r.status <> 'CANCELED'
          AND (s.data_mode IS NULL OR s.data_mode = 'PRODUCTION')`).bind(orderId).all();
    for (const s of stops) {
      const owesNow = total > 0 && String(s.obligation || '') === 'NO_PAYMENT_DUE';
      if (num(s.finalized_amount_cents) === total && !owesNow) continue;
      statements.push(db.prepare(
        `UPDATE route_stops
            SET finalized_amount_cents = ?, finalized_basis = ?, finalized_at = ?,
                operational_snapshot_json = CASE WHEN ? = 1
                  THEN json_set(COALESCE(operational_snapshot_json, '{}'), '$.payment_obligation', 'PAYMENT_DUE')
                  ELSE operational_snapshot_json END,
                updated_at = ?
          WHERE id = ? AND UPPER(status) NOT IN ('COMPLETE', 'CANCELED')`
      ).bind(total, 'PRICE_TRUTH:' + String(reason || 'CHANGE').slice(0, 40), ts, owesNow ? 1 : 0, ts, s.id));
      statements.push(auditStatement(db, { actorType: 'SYSTEM', actorId: actor || 'price-truth', action: 'DRIVER_AMOUNT_FOLLOWS_PRICE',
        entityType: 'route_stop', entityId: s.id,
        before: { amount_cents: num(s.finalized_amount_cents) }, after: { amount_cents: total, surcharge_cents: amount.surcharge_cents, reason: reason || null } }));
      out.stops_updated++;
    }
  }

  const line = await db.prepare(
    `SELECT id, amount_cents, received_cents, paid_raw_cents, status, charge_kind
       FROM revenue_entries WHERE source_key = ? AND status <> 'VOID' AND data_mode = 'PRODUCTION' LIMIT 1`
  ).bind('HSF-ORDER-' + orderId).first();
  if (line && !amount.complimentary && line.charge_kind !== 'COMPLIMENTARY' &&
      !['NO_PAYMENT_DUE', 'ADJUSTED'].includes(String(line.status))) {
    const old = Number(line.amount_cents) || 0;
    const got = Number(line.received_cents) || 0;
    if (old !== total) {
      const status = got <= 0 ? (line.status === 'AWAITING_CONFIRMATION' ? 'AWAITING_CONFIRMATION' : 'UNPAID')
        : (got >= total ? 'RECEIVED' : 'PARTIAL');
      const handed = num(line.paid_raw_cents) ?? got;
      const difference = handed - total;
      statements.push(db.prepare(
        `UPDATE revenue_entries
            SET amount_cents = ?, status = ?, difference_cents = ?,
                difference_class = CASE WHEN ? > 0 THEN COALESCE(difference_class, 'UNCLASSIFIED') ELSE difference_class END,
                updated_at = ?
          WHERE id = ? AND amount_cents = ?`
      ).bind(total, status, difference, difference, ts, line.id, old));
      statements.push(db.prepare(
        `INSERT INTO economic_corrections (id, revenue_entry_id, source_key, field, old_value, new_value, actor, source, reason, created_at)
         VALUES (?, ?, ?, 'amount_cents', ?, ?, ?, 'PRICE_TRUTH', ?, ?)`
      ).bind(newId('ecor'), line.id, 'HSF-ORDER-' + orderId, String(old), String(total), actor || 'price-truth',
        String(reason || 'The order price changed.').slice(0, 300), ts));
      out.ledger = { entry_id: line.id, old_amount_cents: old, new_amount_cents: total, received_cents: got, status,
        balance_cents: Math.max(total - got, 0), overpaid_cents: Math.max(got - total, 0) };
    }
  }
  if (statements.length) await db.batch(statements);
  return out;
}
