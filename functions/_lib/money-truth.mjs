/* MONEY TRUTH (5.0H.82) — business completion, economic truth, the tracker bridge.
 *
 * HSF Money (`revenue_entries`) is the canonical structured economic ledger.
 * Revenue Track v2 is a human-readable report of it, never operational
 * authority. This module keeps the invariants that make that true:
 *
 *   ONE CHARGE PER REAL ORDER. Every economic line for an order carries the
 *   stable key 'HSF-ORDER-<order id>', unique in the database. A replayed
 *   COMPLETE, a retried manual catch-up, reconciliation run twice and a tracker
 *   sync retried after a lost reply all land on the same line.
 *
 *   COMPLETION AND PAYMENT ARE SEPARATE. A delivery that happened is charged
 *   (or is complimentary) whether or not anybody knows it was paid. Expected is
 *   never verified: a charge with no payment evidence is PAYMENT_UNKNOWN, a
 *   driver's report is AWAITING_CONFIRMATION, and only a stated verification
 *   moves money into received.
 *
 *   A MAKE-GOOD IS WORK, NOT REVENUE. $0 charged, NO_PAYMENT_DUE, nothing to
 *   chase; any reference value is kept apart and never booked.
 *
 *   HISTORY IS NEVER OVERWRITTEN SILENTLY. Every change to a verified money
 *   fact writes old value, new value, who, when and why to economic_corrections
 *   in the same transaction as the change.
 *
 *   THE TRACKER IS THE OWNER'S, NEVER WRITTEN HERE (5.0H.84). Revenue Track v2 is
 *   informal and kept by hand. HSF only answers, when asked, with plain lines to
 *   add, correct or ask about, in the sheet's own words. No sync state, no hidden
 *   key column, nothing written. (5.0H.82's external_sync_state rows are kept as
 *   history and no longer written.)
 *
 * PRODUCTION only. Practice and test rows are never charged or previewed.
 */

import { newId, nowIso, audit } from './db.mjs';
import { statusFor } from './revenue.mjs';
import { customerAmountFor, customerAmountSql } from './price-truth.mjs';
import { findContradictions, historicalQuestions } from './reconcile.mjs';
import { discharge } from './obligations.mjs';
import { receivedCustodyStatements } from './cash-custody.mjs';
import { verifySplitPart, countInSplitCash } from './split-pay.mjs';

export const TRACKER_SYSTEM = 'REVENUE_TRACK_V2';
export const economicKey = (orderId) => 'HSF-ORDER-' + orderId;

const PROD_ORDER = `(o.data_mode IS NULL OR o.data_mode = 'PRODUCTION') AND o.practice_session_id IS NULL
  AND o.archived_at IS NULL`;
/* An order already has its economic line: by order, by key, or named by a lump
   a person recorded for several orders at once. */
const COVERED = `EXISTS (SELECT 1 FROM revenue_entries r WHERE r.status <> 'VOID'
  AND (r.order_id = o.id OR r.source_key = 'HSF-ORDER-' || o.id
       OR (r.covers_order_ids_json IS NOT NULL AND instr(r.covers_order_ids_json, '"' || o.id || '"') > 0)))`;

const iso = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const cents = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/* Money in hand from a payment row, by the rule COMPLETE already uses: cash or a
   check counts once it reached the business; an electronic payment counts once
   somebody verified it. A driver saying "Venmo" is not money. */
export function receivedFromPayment(pay, dueCents) {
  if (!pay) return 0;
  const method = String(pay.method || '').toUpperCase();
  const physical = method === 'CASH' || method === 'CHECK';
  const settled = ['VERIFIED', 'RECONCILED'].includes(String(pay.reconciliation_status || '').toUpperCase());
  const verified = pay.verified_amount_cents !== null && pay.verified_amount_cents !== undefined;
  const got = (physical && pay.custody_state === 'RECEIVED') || (!physical && settled && verified);
  if (!got) return 0;
  return verified ? Number(pay.verified_amount_cents) : (Number(dueCents) || 0);
}

/* ---------------------------------------------------------------- CONVERGE */

/* Every completed real delivery converges to exactly one economic line, and
   every existing line tied to one order carries that order's key. Bounded,
   guarded and idempotent: a second run changes nothing. */
export async function convergeLedger(db, { actor = 'SYSTEM:money-truth', limit = 200 } = {}) {
  const ts = nowIso();
  const created = [], keyed = [], questions = [];

  /* THE SECOND QUESTION IS ASKED WITH THE FIRST (OCP1). Which ledger lines have no key yet does
     not depend on the first loop unless that loop booked a line — so it is read up front, in the
     same round trip, and read again only when something was actually booked. On an ordinary
     load nothing is, and TODAY saves a round trip. */
  const unkeyedRead = () => db.prepare(
    `SELECT order_id, COUNT(*) AS n, MIN(id) AS one_id,
            SUM(CASE WHEN source_key IS NULL THEN 0 ELSE 1 END) AS keyed
       FROM revenue_entries
      WHERE status <> 'VOID' AND order_id IS NOT NULL AND data_mode = 'PRODUCTION'
      GROUP BY order_id
     HAVING SUM(CASE WHEN source_key IS NULL THEN 1 ELSE 0 END) > 0
      LIMIT ?`
  ).bind(limit).all();
  const unkeyedFirst = unkeyedRead();
  unkeyedFirst.catch(() => {});

  const { results: rows = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.amount_due_cents, o.amount_override_cents,
            o.distance_state, o.distance_fee_cents, o.extra_work_cents, o.service_recovery_id, o.pricing_treatment AS order_pricing_treatment,
            o.planned_date, o.requested_date,
            p.delivered_on, p.payment_state, p.payment_method, p.amount_cents AS pd_amount,
            p.driver_id AS pd_driver,
            sr.pricing_treatment, sr.charge_cents AS recovery_charge_cents
       FROM orders o
       LEFT JOIN past_deliveries p ON p.order_id = o.id
       LEFT JOIN service_recovery sr ON (sr.id = o.service_recovery_id OR sr.fulfilled_order_id = o.id)
      WHERE ${PROD_ORDER} AND o.order_status = 'COMPLETED'
        AND (p.id IS NOT NULL OR EXISTS (
              SELECT 1 FROM route_stops s JOIN completion_events e ON e.route_stop_id = s.id
               WHERE s.order_id = o.id AND e.event_type = 'COMPLETE'))
        AND NOT ${COVERED}
      LIMIT ?`
  ).bind(limit).all();

  const seen = new Set();
  for (const o of rows) {
    if (seen.has(o.id)) continue;
    seen.add(o.id);

    const stop = await db.prepare(
      `SELECT s.id, s.finalized_amount_cents, s.operational_snapshot_json, r.route_date, r.driver_id,
              (SELECT 1 FROM completion_events e WHERE e.route_stop_id = s.id
                 AND e.event_type = 'COMPLETE' LIMIT 1) AS app_complete
         FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE s.order_id = ? AND UPPER(s.status) <> 'CANCELED'
          AND (s.data_mode IS NULL OR s.data_mode = 'PRODUCTION') AND s.practice_session_id IS NULL
        /* A split order (order-split-trips-1) has a stop per trip; the trip that collects is the
           last one (visit_index = visit_count) and is the one the ledger line belongs to. A part of an
           Operator split across drivers (split-order-1) collects where its snapshot says (visit.final),
           which need not be the last to arrive. */
        ORDER BY app_complete DESC,
                 CASE WHEN s.visit_count > 1 AND json_valid(s.operational_snapshot_json)
                           AND json_extract(s.operational_snapshot_json, '$.visit.split') IN (1, 'true')
                      THEN (CASE WHEN json_extract(s.operational_snapshot_json, '$.visit.final') IN (1, 'true') THEN 0 ELSE 2 END)
                      WHEN s.visit_count > 1 AND s.visit_index = s.visit_count THEN 0
                      WHEN s.visit_count > 1 THEN 2 ELSE 1 END,
                 s.updated_at DESC LIMIT 1`
    ).bind(o.id).first();

    let snap = {};
    try { snap = stop && stop.operational_snapshot_json ? JSON.parse(stop.operational_snapshot_json) : {}; } catch { snap = {}; }
    const noPaymentDue = String(snap.payment_obligation || '').toUpperCase() === 'NO_PAYMENT_DUE';
    const complimentary = String(o.pricing_treatment || '').toUpperCase() === 'COMPLIMENTARY' ||
      (o.pricing_treatment !== null && o.pricing_treatment !== undefined && Number(o.recovery_charge_cents) === 0) ||
      (noPaymentDue && String(snap.work_kind || '').toUpperCase() === 'MAKE_GOOD');
    const zero = complimentary || noPaymentDue;

    const due = zero ? 0
      : (cents(stop && stop.finalized_amount_cents) ?? customerAmountFor({ ...o, pricing_treatment: o.order_pricing_treatment }).customer_amount_cents);
    if (due === null) { questions.push({ type: 'CHARGE_UNKNOWN', order_id: o.id }); continue; }

    const appEvidence = !!(stop && stop.app_complete);
    const date = o.delivered_on || (stop && stop.route_date) || o.planned_date || o.requested_date;
    if (!iso(date)) { questions.push({ type: 'DELIVERY_DATE_UNKNOWN', order_id: o.id }); continue; }

    let received = 0, status, method = null, verificationSource = null;
    if (zero) {
      status = 'NO_PAYMENT_DUE';
    } else if (appEvidence) {
      const pay = await db.prepare(
        `SELECT method, verified_amount_cents, custody_state, reconciliation_status
           FROM payment_status WHERE route_stop_id = ?`).bind(stop.id).first();
      method = pay && pay.method ? String(pay.method).toUpperCase() : null;
      received = receivedFromPayment(pay, due);
      /* The same rule COMPLETE applies when it writes the line itself, so a
         delivery booked late reads exactly like one booked on time. */
      status = statusFor(due, received, { reportedMethod: method && method !== 'UNPAID' ? method : null });
      if (received > 0) verificationSource = 'APP_PAYMENT_VERIFIED';
    } else {
      const state = String(o.payment_state || '').toUpperCase();
      method = o.payment_method ? String(o.payment_method).toUpperCase() : null;
      if (state === 'UNPAID') status = 'UNPAID';
      else if (state === 'PAID' && Number(o.pd_amount) > 0) {
        received = Math.min(Number(o.pd_amount), due);
        status = statusFor(due, received);
        verificationSource = 'MANUAL_STATEMENT';
      } else status = 'PAYMENT_UNKNOWN';
    }

    const key = economicKey(o.id);
    const res = await db.prepare(
      `INSERT OR IGNORE INTO revenue_entries
         (id, occurred_date, amount_cents, received_cents, status, payment_method,
          source_type, source_ref, source_key, charge_kind, order_id, route_stop_id, driver_id,
          customer_name, description, data_mode, note, created_by, created_at, updated_at,
          payment_verification_source, difference_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PRODUCTION', ?, ?, ?, ?, ?, ?)`
    ).bind(newId('rev'), date, due, received, status, method,
      appEvidence ? 'APP_DELIVERY' : 'MANUAL_CONFIRMED',
      appEvidence ? 'stop:' + stop.id : 'order:' + o.id,
      key, complimentary ? 'COMPLIMENTARY' : 'CHARGED',
      o.id, stop ? stop.id : null, (stop && stop.driver_id) || o.pd_driver || null,
      o.customer_name || null, complimentary ? 'Make-good delivery (no charge)' : 'Delivery',
      'Booked by reconciliation: the delivery completed and its ledger line was missing.',
      actor, ts, ts, verificationSource, received - due
    ).run();
    if (res && res.meta && res.meta.changes) {
      created.push({ order_id: o.id, source_key: key, amount_cents: due, received_cents: received, status });
      await audit(db, { actorType: 'SYSTEM', actorId: actor, action: 'RECONCILED_LEDGER_ENTRY_CREATED',
        entityType: 'order', entityId: o.id,
        after: { source_key: key, amount_cents: due, received_cents: received, status,
          basis: appEvidence ? 'APP_COMPLETE' : 'MANUAL_CONFIRMED' } });
    }
  }

  /* Existing lines for one order learn that order's key. Two live lines for one
     order are never picked between: that is a data question for a person. */
  /* Asked before the first loop ran; asked again only if that loop booked anything (OCP1). */
  const { results: unkeyed = [] } = created.length ? await unkeyedRead() : await unkeyedFirst;
  for (const u of unkeyed) {
    if (Number(u.n) > 1) { questions.push({ type: 'DUPLICATE_CHARGE', order_id: u.order_id, entries: Number(u.n) }); continue; }
    const key = economicKey(u.order_id);
    try {
      const res = await db.prepare(
        `UPDATE revenue_entries
            SET source_key = ?,
                charge_kind = COALESCE(charge_kind,
                  CASE WHEN status = 'NO_PAYMENT_DUE' THEN 'COMPLIMENTARY' ELSE 'CHARGED' END),
                updated_at = ?
          WHERE id = ? AND source_key IS NULL
            AND NOT EXISTS (SELECT 1 FROM revenue_entries x WHERE x.source_key = ?)`
      ).bind(key, ts, u.one_id, key).run();
      if (res && res.meta && res.meta.changes) {
        keyed.push({ order_id: u.order_id, source_key: key });
        await audit(db, { actorType: 'SYSTEM', actorId: actor, action: 'RECONCILED_LEDGER_KEY_SET',
          entityType: 'revenue_entry', entityId: u.one_id, after: { source_key: key } });
      }
    } catch { questions.push({ type: 'DUPLICATE_CHARGE', order_id: u.order_id, entries: 2 }); }
  }

  return { created, keyed, questions };
}

/* ---------------------------------------------------------------- PAYMENT */

/* A VERIFIED PAYMENT CLOSES THE PROBLEM ABOUT THE PAYMENT (5.0H.84).

   The driver's "Venmo, amount not seen" opens a PAYMENT_UNVERIFIED problem on the
   stop. The money screen's own verify path closed it (5.0H.21); this path did
   not, so after the owner confirmed the Sep 5 payment the problem stayed on
   Bray's list for money that was already verified. Any stated verification
   answers "unverified"; UNPAID and a mismatch are answered once the charge is
   received in full. Idempotent, and never a reason for the payment to fail. */
async function settleStopProblems(db, { stopId, status, source, ts }) {
  if (!stopId) return 0;
  const types = status === 'RECEIVED' || status === 'NO_PAYMENT_DUE'
    ? ['PAYMENT_UNVERIFIED', 'UNPAID', 'PAYMENT_MISMATCH'] : ['PAYMENT_UNVERIFIED'];
  try {
    const r = await db.prepare(
      `UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = 'money-truth', resolution_note = ?
        WHERE route_stop_id = ? AND resolved = 0 AND type IN (${types.map(() => '?').join(',')})`
    ).bind(ts, 'Payment verified (' + String(source).toUpperCase() + ').', stopId, ...types).run();
    return (r && r.meta && r.meta.changes) || 0;
  } catch { return 0; }
}

/* A stated payment fact for one order's charge. Due, received, money handed
   over, tip and unexplained overpayment are kept apart; the change and its
   history commit together; the same statement twice changes nothing. */
export async function recordPaymentTruth(db, {
  orderId, paidCents, method = null, source, paymentDate = null, tipCents = 0, actor, reason = null
}) {
  const paid = Number(paidCents);
  if (!orderId) return { ok: false, code: 'ORDER_REQUIRED' };
  if (!Number.isInteger(paid) || paid < 0) return { ok: false, code: 'BAD_AMOUNT' };
  if (!source) return { ok: false, code: 'SOURCE_REQUIRED' };
  if (paymentDate !== null && paymentDate !== undefined && paymentDate !== '' && !iso(paymentDate)) {
    return { ok: false, code: 'BAD_PAYMENT_DATE' };
  }
  const key = economicKey(orderId);
  const entry = await db.prepare(
    `SELECT * FROM revenue_entries
      WHERE status <> 'VOID' AND (source_key = ? OR (source_key IS NULL AND order_id = ?))
      ORDER BY CASE WHEN source_key = ? THEN 0 ELSE 1 END LIMIT 1`
  ).bind(key, orderId, key).first();
  if (!entry) return { ok: false, code: 'NO_CHARGE' };

  /* ONE DELIVERY PAID TWO WAYS (split-pay-1). The statement is about one part: the method says which (Venmo or Zelle
     seen in the account, or the cash / check counted in), and the figure is that part. The charge line follows the
     parts; nothing here overwrites the stop's SPLIT with one method. */
  if (entry.route_stop_id && String(entry.payment_method || '').toUpperCase() === 'SPLIT') {
    const m = method ? String(method).toUpperCase() : null;
    const r = m === 'CASH' || m === 'CHECK'
      ? await countInSplitCash(db, { stopId: entry.route_stop_id, countedCents: paid, who: actor || 'OPERATOR' })
      : await verifySplitPart(db, { stopId: entry.route_stop_id, method: m, amountCents: paid, who: actor || 'OPERATOR' });
    if (!r.ok) return { ok: false, code: r.code === 'WHICH_PART' ? 'SPLIT_WHICH_PART' : r.code, entry_id: entry.id };
    const now = await db.prepare(`SELECT status, received_cents, amount_cents FROM revenue_entries WHERE id = ?`).bind(entry.id).first();
    return { ok: true, changed: !r.already, split: true, entry_id: entry.id, source_key: entry.source_key || key,
      status: now && now.status, received_cents: now ? Number(now.received_cents || 0) : null,
      due_cents: now ? Number(now.amount_cents || 0) : null,
      outstanding_cents: now ? Math.max(0, Number(now.amount_cents || 0) - Number(now.received_cents || 0)) : null,
      tip_cents: 0, unexplained_overpayment_cents: 0 };
  }

  const due = Number(entry.amount_cents) || 0;
  const complimentary = entry.charge_kind === 'COMPLIMENTARY' || entry.status === 'NO_PAYMENT_DUE';
  const received = Math.min(paid, due);
  const over = paid - received;
  const tip = Math.min(Math.max(0, Math.round(Number(tipCents) || 0)), over);
  const unexplained = over - tip;
  /* AN OWNER CORRECTION IS THE AUTHORITY (money-books-fixes-1, B3). A line the owner ADJUSTED
     (CORRECT BALANCE, or a write-off) says what this delivery was worth, and price-truth will never
     move it again. A payment statement that agrees with it changes nothing about that; one that
     disagrees would quietly turn the line back into RECEIVED with an UNCLASSIFIED difference and
     undo the correction. It is refused, by name, and nothing is written. */
  const adjusted = String(entry.status) === 'ADJUSTED';
  /* Both figures are the owner's: what was received, and what was handed over. A stale $395 typed
     against a line corrected to $355 receives the same $355 and would book the other $40 as an
     UNCLASSIFIED overpayment (and count $395 into the house) — the correction undone by another road. */
  const priorPaid = entry.paid_raw_cents === null || entry.paid_raw_cents === undefined
    ? Number(entry.received_cents || 0) : Number(entry.paid_raw_cents);
  if (adjusted && (received !== Number(entry.received_cents || 0) || paid !== priorPaid)) {
    return { ok: false, code: 'OWNER_ADJUSTED', entry_id: entry.id,
      amount_cents: due, received_cents: Number(entry.received_cents || 0) };
  }
  const priorClass = entry.difference_class;
  const next = {
    received_cents: received,
    paid_raw_cents: paid,
    tip_cents: tip,
    difference_cents: paid - tip - due,
    difference_class: unexplained > 0
      ? (priorClass && Number(entry.difference_cents) === paid - tip - due ? priorClass : 'UNCLASSIFIED')
      : (priorClass === 'UNCLASSIFIED' ? null : priorClass),
    payment_method: method ? String(method).toUpperCase() : entry.payment_method,
    payment_verification_source: String(source).toUpperCase(),
    payment_date: paymentDate || entry.payment_date || null,
    status: complimentary ? 'NO_PAYMENT_DUE' : (adjusted ? 'ADJUSTED' : statusFor(due, received))
  };
  const same = (a, b) => (a === null || a === undefined ? null : String(a)) === (b === null || b === undefined ? null : String(b));
  const changed = Object.keys(next).filter((k) => !same(entry[k], next[k]));
  if (!changed.length) {
    /* Saying it again still closes a problem an earlier write left open. */
    await settleStopProblems(db, { stopId: entry.route_stop_id, status: entry.status, source, ts: nowIso() });
    return { ok: true, changed: false, entry_id: entry.id, source_key: entry.source_key || key, status: entry.status };
  }

  const ts = nowIso();
  const who = actor || 'OPERATOR';
  const statements = [db.prepare(
    `UPDATE revenue_entries SET ${changed.map((k) => k + ' = ?').join(', ')},
            source_key = COALESCE(source_key, ?), updated_at = ?
      WHERE id = ? AND updated_at = ?`
  ).bind(...changed.map((k) => next[k]), key, ts, entry.id, entry.updated_at)];
  /* History commits only if the change did: each row is conditional on the line
     now carrying this write's timestamp. */
  for (const k of changed) {
    statements.push(db.prepare(
      `INSERT INTO economic_corrections
         (id, revenue_entry_id, source_key, field, old_value, new_value, actor, source, reason, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM revenue_entries WHERE id = ? AND updated_at = ?)`
    ).bind(newId('ecor'), entry.id, entry.source_key || key, k,
      entry[k] === null || entry[k] === undefined ? null : String(entry[k]),
      next[k] === null || next[k] === undefined ? null : String(next[k]),
      who, String(source).toUpperCase(), reason, ts, entry.id, ts));
  }
  /* One truth for the stop too, so the day's money screen stops asking. */
  if (entry.route_stop_id) {
    const m = String(next.payment_method || '').toUpperCase();
    /* A TIP IS THE DRIVER'S, AND VERIFYING A PAYMENT MUST NOT TAKE IT (MB1). The tip column was
       written with this verification's own figure, which for a payment of exactly the amount due
       is zero — so counting in the cash on a stop where the driver had recorded a $20 tip erased
       the $20. The door the driver uses has always kept the larger figure (driver/events.js),
       and so does this one. */
    statements.push(db.prepare(
      `INSERT INTO payment_status (route_stop_id, method, verified_amount_cents, tip_cents,
                                   reconciliation_status, custody_state, custody_updated_at,
                                   updated_at, verified_by, verified_at)
       SELECT ?, ?, ?, ?, 'RECONCILED', ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM revenue_entries WHERE id = ? AND updated_at = ?)
       ON CONFLICT(route_stop_id) DO UPDATE SET
         method = excluded.method, verified_amount_cents = excluded.verified_amount_cents,
         tip_cents = MAX(COALESCE(payment_status.tip_cents, 0), COALESCE(excluded.tip_cents, 0)),
         reconciliation_status = excluded.reconciliation_status,
         custody_state = excluded.custody_state, custody_updated_at = excluded.custody_updated_at,
         updated_at = excluded.updated_at, verified_by = excluded.verified_by, verified_at = excluded.verified_at`
    ).bind(entry.route_stop_id, m || null, paid, tip,
      m === 'CASH' || m === 'CHECK' ? 'RECEIVED' : 'N/A', ts, ts, who, ts, entry.id, ts));
    /* THE LEDGER HEARS ABOUT IT TOO (MB1). This path set custody_state = 'RECEIVED' on the
       payment and left the `cash_custody` row OPEN, so the day-after review and the CASH STILL
       WITH A DRIVER card went on reporting money this screen had just counted in. The other
       door (MONEY → CASH RECEIVED) has settled the ledger since CR1; this one did not. */
    if (m === 'CASH' || m === 'CHECK') {
      /* B1: the figure counted here is the money in the house. The driver's tip is his and is not
         HSF cash, so it is left out; what remains is what this person says he has. */
      statements.push(...receivedCustodyStatements(db, {
        stopId: entry.route_stop_id, ts, who, newId, countedCents: paid - tip, instrument: m
      }));
    }
  }
  const results = await db.batch(statements);
  const applied = results && results[0] && results[0].meta && results[0].meta.changes;
  if (!applied) return { ok: false, code: 'CHANGED_UNDERNEATH' };

  try {
    await discharge(db, { type: 'VERIFY_PAYMENT', entityType: 'revenue_entry', entityId: entry.id,
      by: who, evidence: 'money-truth:' + String(source).toUpperCase() });
  } catch { /* the payment is recorded either way */ }
  await settleStopProblems(db, { stopId: entry.route_stop_id, status: next.status, source, ts });
  await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'PAYMENT_TRUTH_RECORDED',
    entityType: 'revenue_entry', entityId: entry.id,
    before: Object.fromEntries(changed.map((k) => [k, entry[k]])),
    after: Object.fromEntries(changed.map((k) => [k, next[k]])) });
  return { ok: true, changed: true, entry_id: entry.id, source_key: entry.source_key || key,
    fields: changed, status: next.status, received_cents: received, due_cents: due,
    outstanding_cents: complimentary ? 0 : Math.max(0, due - received), tip_cents: tip,
    unexplained_overpayment_cents: unexplained };
}

/* A money line a person recorded for several orders names the orders it covers.
   Nothing is split or re-booked; confirming those orders later finds it. */
export async function linkLedgerEntry(db, { entryId, orderIds, actor, reason }) {
  const ids = [...new Set((orderIds || []).map((x) => String(x || '').trim()).filter(Boolean))].sort();
  if (!entryId || !ids.length) return { ok: false, code: 'ENTRY_AND_ORDERS_REQUIRED' };
  if (!reason) return { ok: false, code: 'REASON_REQUIRED' };
  const entry = await db.prepare(`SELECT * FROM revenue_entries WHERE id = ? AND status <> 'VOID'`).bind(entryId).first();
  if (!entry) return { ok: false, code: 'NO_SUCH_ENTRY' };
  if (entry.order_id) return { ok: false, code: 'ENTRY_ALREADY_BELONGS_TO_AN_ORDER' };
  const json = JSON.stringify(ids);
  if (entry.covers_order_ids_json === json) return { ok: true, changed: false, entry_id: entryId };
  if (entry.covers_order_ids_json) return { ok: false, code: 'ENTRY_ALREADY_LINKED' };
  const { results: found = [] } = await db.prepare(
    `SELECT id FROM orders WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
  if (found.length !== ids.length) return { ok: false, code: 'NO_SUCH_ORDER' };
  const ts = nowIso();
  const results = await db.batch([
    db.prepare(`UPDATE revenue_entries SET covers_order_ids_json = ?, updated_at = ?
                 WHERE id = ? AND covers_order_ids_json IS NULL AND order_id IS NULL`).bind(json, ts, entryId),
    db.prepare(`INSERT INTO economic_corrections
                  (id, revenue_entry_id, source_key, field, old_value, new_value, actor, source, reason, created_at)
                SELECT ?, ?, NULL, 'covers_order_ids_json', NULL, ?, ?, 'OWNER_LINK', ?, ?
                 WHERE EXISTS (SELECT 1 FROM revenue_entries WHERE id = ? AND covers_order_ids_json = ?)`)
      .bind(newId('ecor'), entryId, json, actor || 'OPERATOR', reason, ts, entryId, json),
    /* THE LINK IS ON THE AUDIT TRAIL TOO (ops-integrity-1, books B8): who linked which money line to
       which orders, and what it said before and after. Same batch, written only if the link was. */
    db.prepare(`INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
                SELECT ?, 'OPERATOR', ?, 'REVENUE_ENTRY_LINKED', 'revenue_entry', ?, ?, ?, ?
                 WHERE EXISTS (SELECT 1 FROM revenue_entries WHERE id = ? AND covers_order_ids_json = ? AND updated_at = ?)`)
      .bind(newId('aud'), actor || 'OPERATOR', entryId,
        JSON.stringify({ covers_order_ids: null, amount_cents: entry.amount_cents, occurred_date: entry.occurred_date }),
        JSON.stringify({ covers_order_ids: ids, reason }), ts, entryId, json, ts)
  ]);
  const applied = results && results[0] && results[0].meta && results[0].meta.changes;
  return applied ? { ok: true, changed: true, entry_id: entryId, covers: ids } : { ok: false, code: 'CHANGED_UNDERNEATH' };
}

/* ---------------------------------------------------------------- BRAY'S QUEUE */

const PAY_OPEN = `('AWAITING_CONFIRMATION','PAYMENT_UNKNOWN','UNPAID','PARTIAL')`;

export async function moneyNeeds(db, { today, trackerFrom = '2026-01-01' } = {}) {
  /* The four independent reads start together (OCP1): one round trip, not four. */
  const quiet = (p) => { p.catch(() => {}); return p; };
  const dupesP = quiet(db.prepare(
    `SELECT order_id, COUNT(*) AS n FROM revenue_entries
      WHERE status <> 'VOID' AND data_mode = 'PRODUCTION' AND order_id IS NOT NULL
      GROUP BY order_id HAVING COUNT(*) > 1`
  ).all());
  const findingsP = today ? quiet(findContradictions(db, { today })) : Promise.resolve([]);
  const paymentsP = quiet(db.prepare(
    `SELECT id, order_id, source_key, occurred_date, amount_cents, received_cents, status, payment_method,
            customer_name,
            /* What the driver reported at the door, so a confirmation starts from it (DP1). */
            (SELECT p.verified_amount_cents FROM payment_status p
              WHERE p.route_stop_id = revenue_entries.route_stop_id) AS reported_cents,
            (SELECT p.method FROM payment_status p
              WHERE p.route_stop_id = revenue_entries.route_stop_id) AS reported_method,
            /* Where reported cash is (money-texts-1: "cash not handed in" is its own group). */
            (SELECT p.custody_state FROM payment_status p
              WHERE p.route_stop_id = revenue_entries.route_stop_id) AS reported_custody
       FROM revenue_entries
      WHERE data_mode = 'PRODUCTION' AND status IN ${PAY_OPEN}
        AND COALESCE(charge_kind, 'CHARGED') <> 'COMPLIMENTARY' AND order_id IS NOT NULL
      ORDER BY occurred_date DESC, created_at DESC LIMIT 200`
  ).all());
  /* The count is the real count. The list is capped for the screen, and a capped
     length would under-report the work once there are more than 200. */
  const payCountP = quiet(db.prepare(
    `SELECT COUNT(*) AS n FROM revenue_entries
      WHERE data_mode = 'PRODUCTION' AND status IN ${PAY_OPEN}
        AND COALESCE(charge_kind, 'CHARGED') <> 'COMPLIMENTARY' AND order_id IS NOT NULL`
  ).first());
  const { results: payments = [] } = await paymentsP;
  const payCount = await payCountP;
  /* THE PILE, SPLIT (money-texts-1). What only needs the owner to look, by method, apart from the real problems. */
  for (const p of payments) Object.assign(p, verifyBucket(p));
  const look = payments.filter((p) => p.verify_bucket === 'LOOK');

  const findings = await findingsP;
  const historical = historicalQuestions(findings);

  /* NO REVENUE TRACK COUNT (5.0H.84). Revenue Track v2 is the owner's informal,
     human-maintained sheet. It is never an HSF obligation, so "deliveries not
     confirmed in Revenue Track" is not work anybody owes. HSF only offers lines
     to add or correct when asked (TRACKER_PREVIEW). */

  const questions = [];
  const { results: dupes = [] } = await dupesP;
  for (const d of dupes) questions.push({ type: 'DUPLICATE_CHARGE', order_id: d.order_id, entries: Number(d.n) });

  /* A person's unlinked money line whose amount is exactly what a listed past
     day's open orders were due: ask once whether it covers them, rather than
     letting that day's confirmation book the money a second time. */
  for (const h of historical) {
    if (!h.order_ids.length || !iso(h.date)) continue;
    const { results: dues = [] } = await db.prepare(
      `SELECT id, ${customerAmountSql('')} AS due FROM orders
        WHERE id IN (${h.order_ids.map(() => '?').join(',')})`).bind(...h.order_ids).all();
    const total = dues.reduce((n, r) => n + (Number(r.due) || 0), 0);
    if (!total) continue;
    const { results: lumps = [] } = await db.prepare(
      `SELECT id, occurred_date, amount_cents, received_cents, source_type FROM revenue_entries
        WHERE status <> 'VOID' AND data_mode = 'PRODUCTION' AND order_id IS NULL
          AND covers_order_ids_json IS NULL AND amount_cents = ?
          AND occurred_date BETWEEN date(?, '-3 days') AND date(?, '+3 days')
          /* AN OWNER WHO UNLINKED A SALE HAS ANSWERED THIS QUESTION (data-repair-1, A): it is a stand-alone
             sale, so the same $ amount is never asked about again. */
          AND NOT EXISTS (SELECT 1 FROM economic_corrections c
                           WHERE c.revenue_entry_id = revenue_entries.id AND c.source = 'OWNER_UNLINK')`
    ).bind(total, h.date, h.date).all();
    for (const l of lumps) {
      questions.push({ type: 'UNLINKED_MONEY_MAY_COVER_ORDERS', entry_id: l.id, business_date: h.date,
        entry_date: l.occurred_date, amount_cents: Number(l.amount_cents), received_cents: Number(l.received_cents),
        order_ids: h.order_ids, orders_due_cents: total });
    }
  }

  return {
    counts: {
      payments_to_verify: Number((payCount && payCount.n) || 0),
      payments_to_look: look.length,
      payment_problems: payments.length - look.length,
      historical_deliveries_to_confirm: historical.reduce((n, h) => n + h.count, 0),
      data_questions: questions.length
    },
    payments, historical, data_questions: questions,
    look_groups: lookGroups(look)
  };
}

/* ONE PAYMENT IN THE VERIFY PILE: does it only need the owner to look, or is it a real problem? (money-texts-1)
 *
 *   LOOK      the driver reported Cash, Venmo, Zelle or a check FOR THE FULL AMOUNT and nobody has confirmed it yet:
 *             cash not handed in, Venmo or Zelle not seen in the account. The owner looks and confirms.
 *   PROBLEM   not paid, short, an amount nobody recorded, or nobody said: money HSF may never get without a text.
 *             These are on Still owed with the text to send.
 * Pure. `reported_cents` / `reported_method` / `reported_custody` are what the driver said at the door. */
export function verifyBucket(p) {
  const status = String((p && p.status) || '').toUpperCase();
  const method = String((p && (p.reported_method || p.payment_method)) || '').toUpperCase();
  const due = Math.max(0, Number(p && p.amount_cents) || 0) - Math.max(0, Number(p && p.received_cents) || 0);
  const rc = p && p.reported_cents !== null && p.reported_cents !== undefined ? Number(p.reported_cents) : null;
  const paidMethod = ['CASH', 'VENMO', 'ZELLE', 'CHECK'].includes(method);
  if (status === 'AWAITING_CONFIRMATION' && paidMethod && rc !== null && rc >= due && due > 0) {
    const custody = String((p && p.reported_custody) || '').toUpperCase();
    return { verify_bucket: 'LOOK', look_method: method,
      look_words: method === 'CASH' ? (custody === 'RECEIVED' ? 'Cash handed in, not counted' : 'Cash not handed in yet')
        : method === 'CHECK' ? 'Check not deposited yet'
        : (method === 'VENMO' ? 'Venmo not confirmed' : 'Zelle not confirmed') };
  }
  const why = status === 'UNPAID' ? (method === 'UNPAID' ? 'Not paid' : 'Nobody said if they paid')
    : status === 'PARTIAL' ? 'Short'
    : status === 'PAYMENT_UNKNOWN' && !method ? 'Nobody said if they paid'
    : rc === null ? (method ? method.charAt(0) + method.slice(1).toLowerCase() + ' reported, amount unknown' : 'Amount unknown')
    : rc < due ? 'Short at the door' : 'Needs a look';
  return { verify_bucket: 'PROBLEM', problem_words: why };
}

/* The LOOK pile by method, in the order the owner checks: cash, Venmo, Zelle, checks. */
export function lookGroups(look) {
  const order = ['CASH', 'VENMO', 'ZELLE', 'CHECK'];
  const words = { CASH: 'Cash', VENMO: 'Venmo', ZELLE: 'Zelle', CHECK: 'Checks' };
  return order.map((m) => {
    const rows = (look || []).filter((p) => p.look_method === m);
    return { method: m, words: words[m], count: rows.length,
      cents: rows.reduce((n, p) => n + (Number(p.reported_cents) || 0), 0), order_ids: rows.map((p) => p.order_id) };
  }).filter((g) => g.count);
}

/* ---------------------------------------------------------------- TRACKER BRIDGE */

/* Tracker cells as the sheet historically wrote them: "295", "$590", "free". An
   unreadable cell is undefined, never zero. */
export function trackerCents(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  if (!s) return null;
  if (/^free$/i.test(s)) return 0;
  const t = s.replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return undefined;
  return Math.round(parseFloat(t) * 100);
}

export function trackerDate(raw, fallbackYear) {
  const s = String(raw || '').trim();
  if (iso(s)) return s;
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?/);
  if (!m) return null;
  let y = m[3] || String(fallbackYear || '');
  if (!y) return null;
  if (y.length === 2) y = '20' + y;
  return y + '-' + String(m[1]).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0');
}

/* Digits stay: "Unit 2" and "Unit 3" are different people, and stripping them
   made distinct names identical, so a tie silently picked a row. */
const tokens = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1);
/* Exported for rev365-1's app-vs-sheet reconciliation (revenue-365.mjs): the same idea of "the same person". */
export function nameScore(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.length || !B.length) return 0;
  const hits = A.filter((w) => B.includes(w));
  /* A real name word has to be shared. A number alone (a house number, a year, an
     id) is never evidence two names are the same person; it only separates
     names that are otherwise equal. */
  if (!hits.some((w) => w.length >= 3 && /[a-z]/.test(w))) return 0;
  return hits.length / Math.max(A.length, B.length);
}
const dayNum = (d) => Math.round(Date.parse(d + 'T12:00:00Z') / 86400000);
const juniors = (t) => { const m = String(t || '').match(/(\d+)\s*x?\s*j(?:r|unior)/i); return m ? Number(m[1]) : null; };

const PAYMENT_WORDS = {
  RECEIVED: 'VERIFIED', PARTIAL: 'PARTIAL', AWAITING_CONFIRMATION: 'UNVERIFIED', UNPAID: 'OUTSTANDING',
  PAYMENT_UNKNOWN: 'UNKNOWN', NO_PAYMENT_DUE: 'NO_PAYMENT_DUE', ADJUSTED: 'WRITTEN_OFF'
};

/* What the tracker should show, from HSF truth: one intended row per real order
   on or after `from`, including listed past deliveries HSF has not confirmed. */
export async function trackerIntents(db, { from, today }) {
  const intents = [];
  const { results: entries = [] } = await db.prepare(
    `SELECT r.*, (SELECT GROUP_CONCAT(COALESCE(i.quantity, 1) || 'x ' || i.package || CASE WHEN i.custom_pieces IS NOT NULL THEN '@' || i.custom_pieces ELSE '' END, ' + ')
                    FROM order_items i WHERE i.order_id = r.order_id) AS items,
            o.package AS order_package
       FROM revenue_entries r LEFT JOIN orders o ON o.id = r.order_id
      WHERE r.data_mode = 'PRODUCTION' AND r.status <> 'VOID' AND r.occurred_date >= ?
        AND (r.order_id IS NOT NULL OR r.covers_order_ids_json IS NOT NULL)
      ORDER BY r.occurred_date, r.created_at`
  ).bind(from).all();

  const paidOf = (r) => {
    if (r.status === 'NO_PAYMENT_DUE') return cents(r.paid_raw_cents);
    if (r.status === 'RECEIVED' || r.status === 'PARTIAL' || Number(r.received_cents) > 0) {
      return cents(r.paid_raw_cents) ?? Number(r.received_cents);
    }
    return null;
  };

  for (const r of entries) {
    if (r.order_id) {
      intents.push({ source_key: r.source_key || economicKey(r.order_id), order_id: r.order_id,
        business_date: r.occurred_date, name: r.customer_name || '', order_text: r.items || r.order_package || '',
        due_cents: Number(r.amount_cents) || 0, paid_cents: paidOf(r),
        payment_status: PAYMENT_WORDS[r.status] || r.status,
        complimentary: r.charge_kind === 'COMPLIMENTARY' || r.status === 'NO_PAYMENT_DUE', confirmed: true });
      continue;
    }
    let covered = [];
    try { covered = JSON.parse(r.covers_order_ids_json) || []; } catch { covered = []; }
    if (!covered.length) continue;
    const { results: os = [] } = await db.prepare(
      `SELECT o.id, o.customer_name, o.package, ${customerAmountSql('o')} AS due,
              (SELECT GROUP_CONCAT(COALESCE(i.quantity, 1) || 'x ' || i.package || CASE WHEN i.custom_pieces IS NOT NULL THEN '@' || i.custom_pieces ELSE '' END, ' + ') FROM order_items i WHERE i.order_id = o.id) AS items
         FROM orders o WHERE o.id IN (${covered.map(() => '?').join(',')})`).bind(...covered).all();
    const total = os.reduce((n, o) => n + (Number(o.due) || 0), 0);
    const fullyPaid = Number(r.received_cents) === total && total > 0;
    for (const o of os) {
      intents.push({ source_key: economicKey(o.id), order_id: o.id, business_date: r.occurred_date,
        name: o.customer_name || '', order_text: o.items || o.package || '', due_cents: Number(o.due) || 0,
        paid_cents: fullyPaid ? Number(o.due) || 0 : null,
        payment_status: fullyPaid ? 'VERIFIED' : 'UNVERIFIED', complimentary: false, confirmed: true,
        covered_by_entry: r.id });
    }
  }

  const have = new Set(intents.map((i) => i.order_id));
  const findings = today ? await findContradictions(db, { today }) : [];
  const unconfirmed = [...new Set(findings
    .filter((f) => f.class === 'MANUAL_HISTORICAL_CONFIRMATION_NEEDED' && f.order_id && !have.has(f.order_id))
    .map((f) => f.order_id))];
  if (unconfirmed.length) {
    const { results: os = [] } = await db.prepare(
      `SELECT o.id, o.customer_name, o.package, COALESCE(o.planned_date, o.requested_date) AS d,
              ${customerAmountSql('o')} AS due, o.service_recovery_id,
              (SELECT GROUP_CONCAT(COALESCE(i.quantity, 1) || 'x ' || i.package || CASE WHEN i.custom_pieces IS NOT NULL THEN '@' || i.custom_pieces ELSE '' END, ' + ') FROM order_items i WHERE i.order_id = o.id) AS items
         FROM orders o WHERE o.id IN (${unconfirmed.map(() => '?').join(',')})`).bind(...unconfirmed).all();
    for (const o of os) {
      if (!iso(o.d) || o.d < from) continue;
      intents.push({ source_key: economicKey(o.id), order_id: o.id, business_date: o.d, name: o.customer_name || '',
        order_text: o.items || o.package || '', due_cents: Number(o.due) || 0, paid_cents: null,
        payment_status: 'UNKNOWN', complimentary: !!o.service_recovery_id && Number(o.due) === 0, confirmed: false });
    }
  }
  return intents.sort((a, b) => String(a.business_date).localeCompare(String(b.business_date)));
}

/* THE SHEET'S OWN WORDS FOR AN ORDER (5.0H.84). "1x JUNIOR" becomes "Junior",
   "2x JUNIOR" becomes "2 x Jr", a make-good says what it was. The owner copies
   these by hand, so they read like the rows already there. */
const PKG_ONE = { FRESHMAN: 'Freshman', SOPHOMORE: 'Sophomore', JUNIOR: 'Junior', SENIOR: 'Senior' };
const PKG_MANY = { FRESHMAN: 'Fresh', SOPHOMORE: 'Soph', JUNIOR: 'Jr', SENIOR: 'Senior' };
export function simpleOrder(orderText, { complimentary = false } = {}) {
  const parts = String(orderText || '').split('+').map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = /^(\d+)\s*x\s*([A-Z_]+)(?:@(\d+))?$/i.exec(x);
    if (!m) return x;
    const q = Number(m[1]), pkg = m[2].toUpperCase(), pieces = m[3] ? Number(m[3]) : null;
    if (pkg === 'CUSTOM') {
      return (complimentary ? 'Custom make-good' : 'Custom') + (pieces ? ' - ' + pieces + ' pieces' : '');
    }
    const one = PKG_ONE[pkg] || (pkg.charAt(0) + pkg.slice(1).toLowerCase());
    return q > 1 ? q + ' x ' + (PKG_MANY[pkg] || one) : one;
  });
  return parts.join(' + ');
}

/* Compare HSF's intended rows with the tracker as it stands. Pure: the same
   inputs always give the same answer, and nothing is written anywhere.

   REVENUE TRACK V2 IS THE OWNER'S INFORMAL SHEET (5.0H.84). HSF Money is the
   structured truth; the tracker is kept by hand, in its own words. So this
   never proposes a hidden HSF column, never treats a row as wrong because it
   lacks HSF's bookkeeping, and never argues with the owner's own figures (a
   Paid that includes a tip, a discounted Due). It answers three things only:

     ADD      a confirmed delivery with no row
     CORRECT  a row HSF can fix with certainty: its date, or a blank Paid now
              that the payment is known
     ASK      something only the owner can settle (two rows fit, or the row
              describes a different order); nothing is changed on a guess

   A delivery HSF has not confirmed is HSF's own open question, not a tracker
   line. */
export function planTracker(intents, trackerRows, { fallbackYear = null, from = null } = {}) {
  const rows = (trackerRows || []).map((t, i) => ({
    ordinal: t.row_ordinal || t.sheet_row_ordinal || i + 1,
    name: t.name || '', order: t.order || '',
    raw_date: t.date === undefined || t.date === null ? '' : String(t.date),
    date: trackerDate(t.date, fallbackYear), due: trackerCents(t.due), paid: trackerCents(t.paid), used: false
  }));
  const plan = [];
  const money = (c) => String(Math.round(Number(c)) % 100 === 0 ? Number(c) / 100 : (Number(c) / 100).toFixed(2));
  for (const it of intents) {
    const order = simpleOrder(it.order_text, { complimentary: it.complimentary });
    const due = it.complimentary ? 0 : it.due_cents;
    const base = { source_key: it.source_key, order_id: it.order_id, business_date: it.business_date,
      name: it.name, order_text: order, due_cents: due, paid_cents: it.paid_cents,
      payment_status: it.payment_status, complimentary: it.complimentary };
    if (!it.confirmed) {
      plan.push({ ...base, action: 'HSF_QUESTION', existing_tracker_row: null, matched_by: null,
        corrections: [], asks: [], issues: ['HSF has not confirmed this delivery yet'], would_write: null });
      continue;
    }
    /* THE ROW THAT IS THIS DELIVERY: its Due first, then its date, then the name
       (5.0H.84). A name alone ranked first used to cross one customer's two
       deliveries: the $590 order matched the $0 make-good row (spelled exactly
       as HSF spells the name) instead of its own row (spelled a little
       differently), and the helper proposed swapping two correct dates. A
       person's spelling varies; the money and the day are what identify a
       delivery. Two rows that still fit equally are never guessed between. */
    let match = null, ambiguous = false;
    const scored = rows.filter((t) => !t.used && t.date && it.business_date &&
        nameScore(t.name, it.name) >= 0.5 && Math.abs(dayNum(t.date) - dayNum(it.business_date)) <= 10)
      .map((t) => ({ t, s: nameScore(t.name, it.name), dueOk: t.due === due,
        gap: Math.abs(dayNum(t.date) - dayNum(it.business_date)) }))
      .sort((a, b) => (Number(b.dueOk) - Number(a.dueOk)) || (a.gap - b.gap) || (b.s - a.s));
    if (scored.length) {
      const [best, next] = scored;
      if (next && next.s === best.s && next.dueOk === best.dueOk && next.gap === best.gap) ambiguous = true;
      else match = best.t;
    }
    if (match) match.used = true;

    const corrections = [], asks = [];
    if (ambiguous) asks.push('more than one row could be this delivery');
    if (match) {
      if (match.date !== it.business_date) {
        corrections.push({ field: 'Date', current: match.raw_date, next: it.business_date });
      }
      if (match.paid === null && it.paid_cents !== null && it.paid_cents !== undefined) {
        corrections.push({ field: 'Paid', current: '', next: money(it.paid_cents) });
      }
      if (match.due !== null && match.due !== undefined && match.due !== due && !match.dueOk) {
        asks.push('Due is ' + money(match.due) + ' on the sheet and ' + money(due) + ' in HSF');
      }
      const tj = juniors(match.order), hj = juniors(it.order_text) ?? (/junior/i.test(it.order_text) ? 1 : null);
      if (tj !== null && hj !== null && tj !== hj) {
        asks.push('the sheet says ' + tj + ' Junior' + (tj === 1 ? '' : 's') + ', HSF says ' + hj);
      }
    }
    let action;
    if (!match && !ambiguous) action = 'ADD';
    else if (corrections.length) action = 'CORRECT';
    else if (asks.length) action = 'ASK';
    else action = 'NO_CHANGE';
    plan.push({ ...base, action, existing_tracker_row: match ? match.ordinal : null,
      matched_by: match ? 'NAME_AND_DATE' : null, corrections, asks, issues: asks,
      would_write: action === 'ADD'
        ? { Name: it.name, Date: it.business_date, Order: order, Due: money(due),
            Paid: it.complimentary ? '0' : (it.paid_cents === null || it.paid_cents === undefined ? '' : money(it.paid_cents)) }
        : null });
  }
  const trackerOnly = rows.filter((t) => !t.used && (!from || !t.date || t.date >= from))
    .map((t) => ({ tracker_row: t.ordinal, date: t.date, action: 'LEAVE_ALONE', note: 'no HSF order matched' }));
  const counts = { NO_CHANGE: 0, ADD: 0, CORRECT: 0, ASK: 0, HSF_QUESTION: 0 };
  for (const p of plan) counts[p.action]++;
  return { plan, tracker_only: trackerOnly, counts };
}

/* The lines a person copies, in the sheet's own columns and nothing else. */
export function trackerLines(plan) {
  const add = [], correct = [], ask = [];
  for (const p of plan || []) {
    if (p.action === 'ADD' && p.would_write) {
      const w = p.would_write;
      add.push([w.Name, w.Date, w.Order, w.Due, w.Paid].join(' | '));
    }
    for (const c of p.corrections || []) {
      correct.push(p.name + ' | ' + c.field + ': ' + (c.current === '' ? 'blank' : c.current) + ' -> ' + c.next);
    }
    for (const a of p.asks || []) ask.push(p.name + ' | ' + a);
  }
  return { add, correct, ask };
}
