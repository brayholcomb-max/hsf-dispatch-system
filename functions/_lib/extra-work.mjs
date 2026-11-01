/* EXTRA WORK BY THE HOUR (extra-work-hourly-1, migration 0116; Operator 5.0H.157.0 / Driver 4.31.0).
 *
 * Sun 2026-11-01: a customer agreed to "$315 ($295 Junior + $20 long-distance fee) plus $32 an hour for moving the
 * old wood out of his porch rack". Conrad timed it at 1 h 13 min; the phone's payment screen could only say $315, the
 * customer paid $315, and the $39 was never collected.
 *
 * THE LINE. One live `order_extra_work` row per order, written by a person on the order sheet: what the work is, the
 * rate per hour (default $32, pricing.js EXTRA_WORK_DEFAULT_RATE_CENTS) and an optional estimate. It is read LIVE by
 * the driver's route download (never frozen into the approval), so a line added after the day was sent reaches the
 * phone on its next sync.
 *
 * THE TIME. The driver records the minutes at the door (a Start/Stop timer, or typed) and the stop cannot be finished
 * without them. They travel in the PAYMENT and COMPLETE events (`extra_work_minutes`, `extra_work_source`), through the
 * same offline queue as everything else the phone records. The Operator can also enter the minutes on the order
 * (OPERATOR), which is how a stop finished on an older phone, or the 11/1 Sunday itself, is put right.
 *
 * THE MONEY. charge = rate x minutes to the nearest dollar (pricing.js extraWorkCents, the one implementation the phone
 * uses too). It becomes part of the CUSTOMER AMOUNT exactly the way an accepted long-distance fee is (price-truth.mjs):
 * `orders.extra_work_cents` holds it, and when it changes, everything already frozen from the customer amount moves by
 * the SAME difference in the SAME batch:
 *
 *   the collecting stop     finalized_amount_cents (the figure the driver collects, the payment check and the revenue
 *                           line read); once the stop is finished the change is an audited correction
 *                           (finalized_basis CORRECTION:extra-work, the only way 0030 lets a finished amount move)
 *   the revenue line        amount_cents, with an economic_corrections row; money already received is NEVER touched,
 *                           so a stop finished before the charge was collected shows the rest as still owed
 *   the audit log           EXTRA_WORK_TIME_RECORDED with the minutes, the rate, the old and new charge
 *
 * Pure statement builders plus small reads. Nothing here sends anything to anybody. */
import Pricing from '../../pricing.js';
import { newId, nowIso, auditStatement } from './db.mjs';

export const EXTRA_WORK_DEFAULT_RATE_CENTS = Pricing.EXTRA_WORK_DEFAULT_RATE_CENTS;
export const MAX_EXTRA_WORK_MINUTES = 24 * 60;
export const MAX_RATE_CENTS = 100000;          // $1,000 an hour: anything above is a typo
export const SOURCES = ['TIMER', 'TYPED', 'OPERATOR'];

export function extraWorkCents(rateCentsPerHour, minutes) { return Pricing.extraWorkCents(rateCentsPerHour, minutes); }
export function minutesWords(m) { return Pricing.minutesWords(m); }

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
const dollars = (c) => '$' + (Math.round(Number(c) || 0) / 100).toFixed(2).replace(/\.00$/, '');

/* Minutes as a person types them: 73, "73", "1:13", "1h 13m", "1 h 13 min", "2h". Null when it is not a time. */
export function parseMinutes(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 && v <= MAX_EXTRA_WORK_MINUTES ? Math.round(v) : null;
  const t = String(v).trim().toLowerCase();
  if (!t) return null;
  let m = null;
  let x;
  if ((x = /^(\d{1,2}):(\d{1,2})$/.exec(t))) m = Number(x[1]) * 60 + Number(x[2]);
  else if ((x = /^(\d{1,2})\s*h(?:ours?|rs?)?\s*(?:(\d{1,3})\s*m(?:in(?:utes?|s)?)?)?$/.exec(t))) m = Number(x[1]) * 60 + Number(x[2] || 0);
  else if ((x = /^(\d{1,4})\s*(?:m|min|mins|minutes?)?$/.exec(t))) m = Number(x[1]);
  return m !== null && m >= 0 && m <= MAX_EXTRA_WORK_MINUTES ? m : null;
}

/* A rate as a person types it: dollars ("32", "$32.50") or, from a program, `rate_cents` as an integer. */
export function parseRateCents({ rate_cents, rate } = {}) {
  if (rate_cents !== undefined && rate_cents !== null && rate_cents !== '') {
    const c = Number(rate_cents);
    return Number.isInteger(c) && c > 0 && c <= MAX_RATE_CENTS ? c : null;
  }
  if (rate === undefined || rate === null || rate === '') return undefined;
  const cleaned = String(rate).replace(/[^0-9.]/g, '');
  const n = Number(cleaned);
  if (!cleaned || !Number.isFinite(n)) return null;
  const c = Math.round(n * 100);
  return c > 0 && c <= MAX_RATE_CENTS ? c : null;
}

/* What every screen shows about one line. */
export function extraWorkView(row) {
  if (!row) return null;
  const rate = Number(row.rate_cents_per_hour) || 0;
  const minutes = num(row.minutes);
  const charge = minutes === null ? null : (num(row.charge_cents) ?? extraWorkCents(rate, minutes));
  const est = num(row.estimate_minutes);
  return {
    id: row.id,
    order_id: row.order_id,
    description: row.description,
    rate_cents: rate,
    rate_words: dollars(rate) + ' an hour',
    estimate_minutes: est,
    estimate_words: est === null ? null : 'about ' + minutesWords(est),
    estimate_cents: est === null ? null : extraWorkCents(rate, est),
    minutes,
    minutes_words: minutes === null ? null : minutesWords(minutes),
    minutes_source: row.minutes_source || null,
    minutes_by: row.minutes_by || null,
    minutes_at: row.minutes_at || null,
    charge_cents: charge,
    timed: minutes !== null,
    /* One line: "Move old wood out of porch rack: 1 h 13 min at $32 an hour = $39" / "...: $32 an hour, not timed yet" */
    words: row.description + ': ' + (minutes === null
      ? dollars(rate) + ' an hour, not timed yet'
      : minutesWords(minutes) + ' at ' + dollars(rate) + ' an hour = ' + dollars(charge))
  };
}

export async function liveExtraWork(db, orderId) {
  return db.prepare(
    `SELECT * FROM order_extra_work WHERE order_id = ? AND removed_at IS NULL ORDER BY created_at DESC LIMIT 1`
  ).bind(orderId).first().catch(() => null);
}

/* The live line of every order in the list, one query. A database without 0116 yet is no extra work, never an error. */
export async function extraWorkByOrder(db, orderIds) {
  const out = new Map();
  const ids = [...new Set((orderIds || []).filter(Boolean))];
  for (let i = 0; i < ids.length; i += 80) {
    const part = ids.slice(i, i + 80);
    const { results = [] } = await db.prepare(
      `SELECT * FROM order_extra_work WHERE removed_at IS NULL AND order_id IN (${part.map(() => '?').join(',')})`
    ).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of results) out.set(r.order_id, r);
  }
  return out;
}

/* The stops of an order that collect its money: not cancelled, on a live route, with a frozen amount, and not an
   earlier trip of a split order (those are $0 and paid on the last trip). */
async function collectingStops(db, orderId) {
  const { results = [] } = await db.prepare(
    `SELECT s.id, s.status, s.finalized_amount_cents, s.finalized_basis
       FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.order_id = ? AND UPPER(s.status) <> 'CANCELED' AND r.status <> 'CANCELED'
        AND s.finalized_amount_cents IS NOT NULL
        AND NOT (json_valid(s.operational_snapshot_json)
                 AND COALESCE(json_extract(s.operational_snapshot_json, '$.visit.count'), 1) > 1
                 AND COALESCE(json_extract(s.operational_snapshot_json, '$.visit.final'), 0) IN (0, 'false'))`
  ).bind(orderId).all().catch(() => ({ results: [] }));
  return results;
}

/* THE ONE WRITER OF THE TIME AND THE CHARGE. Returns the statements for the caller's own batch (the driver's event, or
 * the Operator's edit), so the minutes, the order's charge, the stop, the ledger and the audit commit together or not
 * at all.
 *
 *   { none: true }                 no live line on the order: nothing to record
 *   { unchanged: true, ... }       the same minutes are already recorded (a replayed event): no statements
 *   { statements, delta_cents, charge_cents, view_after }
 *
 * `skipStopId` / `skipLedger`: the driver's COMPLETE event writes its own stop's amount and ledger line from the
 * figures this returns (delta_cents), so it asks this writer to leave those two alone. */
/* `rateCents` re-charges recorded minutes at a rate the Operator just changed (the line's own UPDATE is in the same
 * batch); `remove` takes the line's charge back out of everything (REMOVE on the order sheet). */
export async function recordExtraWorkStatements(db, { orderId, minutes, source, actorType, actorId, stopId = null,
  ts = null, reason = null, skipStopId = null, skipLedger = false, rateCents = null, remove = false } = {}) {
  const line0 = await liveExtraWork(db, orderId);
  if (!line0) return { none: true, statements: [], delta_cents: 0 };
  const line = rateCents ? { ...line0, rate_cents_per_hour: rateCents } : line0;
  const m = remove ? num(line.minutes) : parseMinutes(minutes);
  if (m === null && !remove) return { invalid: true, statements: [], delta_cents: 0 };
  const src = remove ? (line.minutes_source || 'OPERATOR')
    : (SOURCES.includes(String(source || '').toUpperCase()) ? String(source).toUpperCase() : 'OPERATOR');
  const at = ts || nowIso();
  const charge = m === null ? 0 : extraWorkCents(line.rate_cents_per_hour, m);
  const order = await db.prepare(`SELECT id, extra_work_cents, pricing_treatment, service_recovery_id, amount_override_cents
                                    FROM orders WHERE id = ?`).bind(orderId).first();
  const complimentary = !!order && (String(order.pricing_treatment || '').toUpperCase() === 'COMPLIMENTARY' ||
    (!!order.service_recovery_id && num(order.amount_override_cents) === 0));
  const includedBefore = Math.max(0, Math.round(num(order && order.extra_work_cents) || 0));
  const includedAfter = complimentary || remove ? 0 : charge;
  const delta = includedAfter - includedBefore;
  if (!remove && num(line0.minutes) === m && num(line0.charge_cents) === charge && includedBefore === includedAfter) {
    return { unchanged: true, statements: [], delta_cents: 0, charge_cents: charge, view_after: extraWorkView(line) };
  }
  const statements = [];
  if (!remove) {
    statements.push(db.prepare(
      `UPDATE order_extra_work
          SET minutes = ?, minutes_source = ?, minutes_by = ?, minutes_at = ?, minutes_stop_id = COALESCE(?, minutes_stop_id),
              charge_cents = ?, updated_at = ?, updated_by = ?
        WHERE id = ?`
    ).bind(m, src, actorId || null, at, stopId, charge, at, actorId || null, line.id));
  }
  if (includedBefore !== includedAfter) {
    statements.push(db.prepare(`UPDATE orders SET extra_work_cents = ?, updated_at = ? WHERE id = ?`)
      .bind(includedAfter || null, at, orderId));
  }
  const touchedStops = [];
  if (delta !== 0) {
    for (const s of await collectingStops(db, orderId)) {
      if (skipStopId && s.id === skipStopId) continue;
      const next = Number(s.finalized_amount_cents) + delta;
      if (next < 0) continue;
      const done = String(s.status || '').toUpperCase() === 'COMPLETE';
      const basis = done || String(s.finalized_basis || '').startsWith('CORRECTION:') ? 'CORRECTION:extra-work' : 'EXTRA_WORK:' + src;
      statements.push(db.prepare(
        `UPDATE route_stops
            SET finalized_amount_cents = ?, finalized_basis = ?, finalized_at = ?, updated_at = ?,
                operational_snapshot_json = CASE WHEN json_valid(operational_snapshot_json)
                  THEN json_set(operational_snapshot_json, '$.extra_work_cents', ?) ELSE operational_snapshot_json END
          WHERE id = ? AND finalized_amount_cents = ?`
      ).bind(next, basis, at, at, includedAfter, s.id, Number(s.finalized_amount_cents)));
      touchedStops.push({ stop_id: s.id, was_cents: Number(s.finalized_amount_cents), amount_cents: next, finished: done });
    }
  }
  let ledger = null;
  if (delta !== 0 && !skipLedger) {
    const le = await db.prepare(
      `SELECT id, amount_cents, received_cents, paid_raw_cents, status, charge_kind
         FROM revenue_entries WHERE source_key = ? AND status <> 'VOID' LIMIT 1`
    ).bind('HSF-ORDER-' + orderId).first().catch(() => null);
    if (le && le.charge_kind !== 'COMPLIMENTARY' && !['NO_PAYMENT_DUE', 'ADJUSTED'].includes(String(le.status))) {
      const old = Number(le.amount_cents) || 0;
      const total = Math.max(0, old + delta);
      const got = Number(le.received_cents) || 0;
      const status = got <= 0 ? (le.status === 'AWAITING_CONFIRMATION' ? 'AWAITING_CONFIRMATION' : 'UNPAID')
        : (got >= total ? 'RECEIVED' : 'PARTIAL');
      const handed = num(le.paid_raw_cents) ?? got;
      const difference = handed - total;
      statements.push(db.prepare(
        `UPDATE revenue_entries
            SET amount_cents = ?, status = ?, difference_cents = ?,
                difference_class = CASE WHEN ? > 0 THEN COALESCE(difference_class, 'UNCLASSIFIED') ELSE difference_class END,
                updated_at = ?
          WHERE id = ? AND amount_cents = ?`
      ).bind(total, status, difference, difference, at, le.id, old));
      statements.push(db.prepare(
        `INSERT INTO economic_corrections (id, revenue_entry_id, source_key, field, old_value, new_value, actor, source, reason, created_at)
         VALUES (?, ?, ?, 'amount_cents', ?, ?, ?, 'EXTRA_WORK', ?, ?)`
      ).bind(newId('ecor'), le.id, 'HSF-ORDER-' + orderId, String(old), String(total), actorId || 'extra-work',
        String(reason || (remove ? 'Extra work removed from the order.'
          : 'Extra work timed: ' + minutesWords(m) + ' at ' + dollars(line.rate_cents_per_hour) + ' an hour.')).slice(0, 300), at));
      ledger = { entry_id: le.id, old_amount_cents: old, new_amount_cents: total, received_cents: got, status,
        still_owed_cents: Math.max(total - got, 0) };
    }
  }
  /* The "was not timed" problem is answered once the time is in: closed, with who and why, never deleted. */
  if (!remove) {
    statements.push(db.prepare(
      `UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = ?, resolution_note = ?
        WHERE type = 'EXTRA_WORK_NOT_TIMED' AND resolved = 0
          AND (order_id = ? OR route_stop_id IN (SELECT id FROM route_stops WHERE order_id = ?))`
    ).bind(at, actorId || 'extra-work', 'Extra work timed: ' + minutesWords(m) + ' (' + dollars(charge) + ').', orderId, orderId));
  }
  statements.push(auditStatement(db, { actorType: actorType || 'OPERATOR', actorId: actorId || null,
    action: remove ? 'EXTRA_WORK_CHARGE_REMOVED' : 'EXTRA_WORK_TIME_RECORDED', entityType: 'order', entityId: orderId,
    before: { minutes: num(line.minutes), charge_cents: includedBefore },
    after: { line_id: line.id, minutes: m, source: src, rate_cents_per_hour: Number(line.rate_cents_per_hour),
      charge_cents: includedAfter, stop_id: stopId, stops: touchedStops, ledger, reason: reason || null } }));
  return { statements, delta_cents: delta, charge_cents: includedAfter, minutes: m, stops: touchedStops, ledger,
    view_after: extraWorkView({ ...line, minutes: m, minutes_source: src, charge_cents: charge, minutes_by: actorId, minutes_at: at }) };
}

/* An extra-work line, as the driver's phone needs it on the collecting stop. */
export function extraWorkForDriver(row) {
  const v = extraWorkView(row);
  if (!v) return null;
  return { id: v.id, description: v.description, rate_cents: v.rate_cents, estimate_minutes: v.estimate_minutes,
    minutes: v.minutes, minutes_source: v.minutes_source, charge_cents: v.charge_cents };
}
