/* ONE DELIVERY PAID TWO WAYS (split-pay-1, 2026-11-24).
 *
 * Ansel Dalvane, Tue 11/24 10:16 AM, Michael Barbridge's Junior ($345 + $55 tip): "A customer split his payment with cash and
 * Venmo. Make it on the app to where I can enter that in." Owner: "correct the app accordingly and make sure to have the
 * right records."
 *
 * THE SHAPE. The phone sends PAYMENT { method: 'SPLIT', parts: [{ method, gross_cents }], tip_cents }. pricing.js
 * splitPayment (the phone runs the same call, offline) takes the tip out of the cash first and says HSF's part of each
 * line. The stop keeps ONE payment_status row (method SPLIT, verified_amount_cents = HSF's total, the tip once) and gets
 * one payment_parts row per method (migration 0130). The order keeps ONE charge line in revenue_entries (its key is
 * unique, and ten writers rely on that): received_cents is the sum of the parts that reached HSF, payment_method SPLIT.
 *
 *   cash / check part    with the driver (cash_custody OPEN, the physical part only) until it is counted in:
 *                        custody RECEIVED, the part RECONCILED, the custody row carried to the house (one trail).
 *   Venmo / Zelle part   a claim until the office sees it in the account: the part RECONCILED at the figure seen.
 *   tip                  the cash part of it is the driver's already; a part inside an electronic payment is money HSF
 *                        holds for him, and becomes the ledger line's tip_cents once that part is seen (tip-truth.mjs).
 *
 * Every write here is idempotent: checking a part twice, or counting the cash twice, changes nothing the second time.
 * Every read is guarded, so code running before migration 0130 is applied treats every stop as "not split".
 */
import Pricing from '../../pricing.js';
import { newId as dbNewId, nowIso, audit } from './db.mjs';
import { statusFor } from './revenue.mjs';
import { receivedCustodyStatements } from './cash-custody.mjs';

export const PHYSICAL_PARTS = new Set(['CASH', 'CHECK']);
export const ELECTRONIC_PARTS = new Set(['VENMO', 'ZELLE']);
export const SPLIT = 'SPLIT';
const WORDS = { CASH: 'cash', CHECK: 'check', VENMO: 'Venmo', ZELLE: 'Zelle' };
const dollars = (c) => '$' + (Number(c || 0) / 100).toFixed(2);

export const isSplit = (method) => String(method || '').toUpperCase() === SPLIT;

/* The phone's lines, as the one rule reads them. `parts` may carry gross_cents (the phone) or cents. */
export function readSplitPayload(p) {
  const lines = (Array.isArray(p && p.parts) ? p.parts : []).map((x) => ({
    method: x && x.method, cents: x && (x.gross_cents !== undefined ? x.gross_cents : x.cents) }));
  return Pricing.splitPayment(lines, p && p.tip_cents, null);
}

/* A part has reached HSF: an electronic part the office saw, a cash or check part counted in. */
export function partSettled(part) {
  if (!part) return false;
  /* A cash part that was all tip carries nothing for HSF: there is nothing to count in. */
  if (PHYSICAL_PARTS.has(part.method)) return Number(part.amount_cents || 0) === 0 || part.custody_state === 'RECEIVED';
  return part.reconciliation_status === 'RECONCILED' && part.verified_amount_cents !== null && part.verified_amount_cents !== undefined;
}
const partFigure = (p) => (p.verified_amount_cents !== null && p.verified_amount_cents !== undefined
  ? Number(p.verified_amount_cents) : Number(p.amount_cents || 0));

/* HSF money that has arrived from these parts. */
export function receivedFromParts(parts) {
  return (parts || []).filter(partSettled).reduce((n, p) => n + partFigure(p), 0);
}
/* The tip money HSF holds: the tip inside electronic (and check) parts that have arrived. */
export function tipHeldFromParts(parts) {
  return (parts || []).filter((p) => p.method !== 'CASH' && partSettled(p)).reduce((n, p) => n + Number(p.tip_cents || 0), 0);
}
export function physicalOf(parts) {
  const phys = (parts || []).filter((p) => PHYSICAL_PARTS.has(p.method) && Number(p.amount_cents || 0) > 0);
  return {
    cents: phys.reduce((n, p) => n + partFigure(p), 0),
    received: phys.length > 0 && phys.every((p) => p.custody_state === 'RECEIVED'),
    instrument: phys.some((p) => p.method === 'CASH') ? 'CASH' : (phys.length ? 'CHECK' : null),
    parts: phys
  };
}
/* "$145 cash + $200 Venmo" (the tip is said apart). */
export function splitWords(parts) {
  return (parts || []).map((p) => dollars(p.amount_cents) + ' ' + (WORDS[p.method] || String(p.method).toLowerCase())).join(' + ');
}

/* LIVE parts of these stops: Map(stopId -> parts in line order). A missing table reads as no parts. */
export async function partsForStops(db, stopIds) {
  const ids = [...new Set((stopIds || []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const { results = [] } = await db.prepare(
      `SELECT * FROM payment_parts WHERE status = 'LIVE' AND route_stop_id IN (${chunk.map(() => '?').join(',')})
        ORDER BY route_stop_id, seq, created_at`).bind(...chunk).all().catch(() => ({ results: [] }));
    for (const r of results) {
      if (!out.has(r.route_stop_id)) out.set(r.route_stop_id, []);
      out.get(r.route_stop_id).push(r);
    }
  }
  return out;
}

/* THE PHONE'S SPLIT, AS STATEMENTS FOR ITS OWN EVENT BATCH. Pending parts the phone said before are superseded; a part
   the office already checked is kept (a phone's later word never undoes a verified payment, 5.0H.82), and no new part
   of that method is added. */
export function splitPartStatements(db, { stopId, orderId, split, eventId, ts, newId = dbNewId }) {
  const stmts = [db.prepare(
    `UPDATE payment_parts SET status = 'SUPERSEDED', updated_at = ?
      WHERE route_stop_id = ? AND status = 'LIVE' AND reconciliation_status <> 'RECONCILED'
        AND COALESCE(custody_state, '') <> 'RECEIVED'`).bind(ts, stopId)];
  split.parts.forEach((p, i) => {
    stmts.push(db.prepare(
      `INSERT INTO payment_parts (id, route_stop_id, order_id, seq, method, gross_cents, tip_cents, amount_cents,
                                  reconciliation_status, custody_state, event_id, status, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, 'LIVE', ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM payment_parts x WHERE x.route_stop_id = ? AND x.method = ? AND x.status = 'LIVE')`
    ).bind(newId('ppt'), stopId, orderId || null, i, p.method, p.gross_cents, p.tip_cents, p.amount_cents,
      PHYSICAL_PARTS.has(p.method) ? null : 'N/A', eventId || null, ts, ts, stopId, p.method));
  });
  return stmts;
}

/* THE STOP'S ONE PAYMENT ROW FOLLOWS ITS PARTS: reconciled when every part has reached HSF, and its custody says where
   the physical part is (RECEIVED once it is counted in; with the driver until then; N/A when there is none). */
export function rollupStatement(db, { stopId, ts }) {
  return db.prepare(
    `UPDATE payment_status
        SET reconciliation_status = CASE
              WHEN NOT EXISTS (SELECT 1 FROM payment_parts x WHERE x.route_stop_id = ? AND x.status = 'LIVE'
                                 AND ((x.method IN ('CASH','CHECK') AND x.amount_cents > 0 AND COALESCE(x.custody_state, '') <> 'RECEIVED')
                                   OR (x.method IN ('VENMO','ZELLE') AND x.reconciliation_status <> 'RECONCILED')))
               AND EXISTS (SELECT 1 FROM payment_parts x WHERE x.route_stop_id = ? AND x.status = 'LIVE')
              THEN 'RECONCILED' ELSE 'PENDING' END,
            custody_state = CASE
              WHEN NOT EXISTS (SELECT 1 FROM payment_parts x WHERE x.route_stop_id = ? AND x.status = 'LIVE'
                                 AND x.method IN ('CASH','CHECK') AND x.amount_cents > 0) THEN 'N/A'
              WHEN NOT EXISTS (SELECT 1 FROM payment_parts x WHERE x.route_stop_id = ? AND x.status = 'LIVE'
                                 AND x.method IN ('CASH','CHECK') AND x.amount_cents > 0 AND COALESCE(x.custody_state, '') <> 'RECEIVED') THEN 'RECEIVED'
              ELSE NULL END,
            custody_updated_at = ?, updated_at = ?
      WHERE route_stop_id = ? AND method = 'SPLIT'`
  ).bind(stopId, stopId, stopId, stopId, ts, ts, stopId);
}

async function partsOf(db, stopId) {
  return (await partsForStops(db, [stopId])).get(stopId) || [];
}

/* THE ORDER'S ONE CHARGE LINE FOLLOWS THE PARTS. received = the parts that reached HSF; the tip HSF holds is the tip in
   electronic parts it has seen. History of every changed figure goes to economic_corrections (money-truth's rule), and a
   line the owner ADJUSTED is never moved from here. */
export async function syncSplitLedger(db, { stopId, who = 'operator', reason = null }) {
  const parts = await partsOf(db, stopId);
  if (!parts.length) return { ok: false, code: 'NOT_SPLIT' };
  const stop = await db.prepare(`SELECT order_id FROM route_stops WHERE id = ?`).bind(stopId).first();
  const key = stop && stop.order_id ? 'HSF-ORDER-' + stop.order_id : null;
  const entry = await db.prepare(
    `SELECT * FROM revenue_entries WHERE status <> 'VOID'
        AND ((source_type = 'APP_DELIVERY' AND source_ref = ?) OR (? IS NOT NULL AND source_key = ?))
      ORDER BY CASE WHEN source_key = ? THEN 0 ELSE 1 END LIMIT 1`
  ).bind('stop:' + stopId, key, key, key).first();
  if (!entry) return { ok: true, ledger: null, why: 'NO_LEDGER_LINE_YET' };
  if (String(entry.status) === 'ADJUSTED') return { ok: true, ledger: { id: entry.id, status: 'ADJUSTED' }, unchanged: true };
  const amount = Number(entry.amount_cents || 0);
  const received = Math.min(receivedFromParts(parts), Math.max(amount, 0));
  const complimentary = String(entry.charge_kind || '').toUpperCase() === 'COMPLIMENTARY';
  const next = {
    received_cents: complimentary ? Number(entry.received_cents || 0) : received,
    status: complimentary ? 'NO_PAYMENT_DUE' : statusFor(amount, received, { reportedMethod: SPLIT }),
    payment_method: SPLIT,
    tip_cents: tipHeldFromParts(parts) || null,
    difference_cents: received - amount,
    payment_verification_source: parts.some(partSettled) ? 'SPLIT_PARTS' : entry.payment_verification_source
  };
  const same = (a, b) => (a === null || a === undefined ? null : String(a)) === (b === null || b === undefined ? null : String(b));
  const changed = Object.keys(next).filter((k) => !same(entry[k], next[k]));
  if (!changed.length) return { ok: true, ledger: { id: entry.id, status: entry.status, received_cents: Number(entry.received_cents || 0) }, unchanged: true };
  const ts = nowIso();
  const stmts = [db.prepare(
    `UPDATE revenue_entries SET ${changed.map((k) => k + ' = ?').join(', ')}, source_key = COALESCE(source_key, ?), updated_at = ?
      WHERE id = ? AND updated_at = ?`).bind(...changed.map((k) => next[k]), key, ts, entry.id, entry.updated_at)];
  for (const k of changed) {
    stmts.push(db.prepare(
      `INSERT INTO economic_corrections (id, revenue_entry_id, source_key, field, old_value, new_value, actor, source, reason, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, 'SPLIT_PARTS', ?, ?
        WHERE EXISTS (SELECT 1 FROM revenue_entries WHERE id = ? AND updated_at = ?)`
    ).bind(dbNewId('ecor'), entry.id, entry.source_key || key, k,
      entry[k] === null || entry[k] === undefined ? null : String(entry[k]),
      next[k] === null || next[k] === undefined ? null : String(next[k]),
      who, reason || ('Split payment: ' + splitWords(parts) + '.'), ts, entry.id, ts));
  }
  const res = await db.batch(stmts);
  if (!(res && res[0] && res[0].meta && res[0].meta.changes)) return { ok: false, code: 'CHANGED_UNDERNEATH' };
  if (next.status === 'RECEIVED') {
    /* The obligation to check this payment is discharged by the checks themselves (obligations.mjs discharge, inline). */
    await db.prepare(
      `UPDATE operator_obligations SET completed_at = ?, completed_by = ?, evidence_ref = ?
        WHERE type = 'VERIFY_PAYMENT' AND entity_type = 'revenue_entry' AND entity_id = ? AND completed_at IS NULL`
    ).bind(ts, who, 'split-pay:parts', entry.id).run().catch(() => null);
  }
  return { ok: true, ledger: { id: entry.id, status: next.status, received_cents: next.received_cents, tip_cents: next.tip_cents } };
}

/* Problems about this stop's payment close when the parts answer them: "not verified" once every electronic part is
   seen, unpaid / mismatch once the money is all in. */
async function settleProblems(db, { stopId, parts, ts, how }) {
  const elecOpen = parts.some((p) => ELECTRONIC_PARTS.has(p.method) && !partSettled(p));
  const allIn = parts.every(partSettled);
  const types = allIn ? ['PAYMENT_UNVERIFIED', 'UNPAID', 'PAYMENT_MISMATCH'] : (elecOpen ? [] : ['PAYMENT_UNVERIFIED']);
  if (!types.length) return 0;
  const r = await db.prepare(
    `UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = 'split-pay', resolution_note = ?
      WHERE route_stop_id = ? AND resolved = 0 AND type IN (${types.map(() => '?').join(',')})`
  ).bind(ts, 'Split payment checked (' + how + ').', stopId, ...types).run().catch(() => null);
  return (r && r.meta && r.meta.changes) || 0;
}

/* AN ELECTRONIC PART SEEN IN THE ACCOUNT. Which part: the id when given, else the method, else the only one still
   waiting, else the one whose amount is the figure seen. `amountCents` is HSF's part as seen (the tip inside it, if any,
   is said on the part and stays the driver's). */
export async function verifySplitPart(db, { stopId, partId = null, method = null, amountCents, who = 'operator' }) {
  const amt = Math.round(Number(amountCents));
  if (!Number.isFinite(amt) || amt < 0) return { ok: false, code: 'BAD_AMOUNT' };
  const parts = await partsOf(db, stopId);
  if (!parts.length) return { ok: false, code: 'NOT_SPLIT' };
  const elec = parts.filter((p) => ELECTRONIC_PARTS.has(p.method));
  const m = method ? String(method).toUpperCase() : null;
  let part = partId ? elec.find((p) => p.id === partId) : null;
  if (!part && m) part = elec.find((p) => p.method === m);
  const waiting = elec.filter((p) => p.reconciliation_status !== 'RECONCILED');
  if (!part && elec.length === 1) part = elec[0];
  if (!part && waiting.length === 1) part = waiting[0];
  if (!part) part = waiting.find((p) => Number(p.amount_cents) === amt) ||
    elec.find((p) => Number(p.verified_amount_cents) === amt) || null;
  if (!part) return { ok: false, code: elec.length ? 'WHICH_PART' : 'NO_ELECTRONIC_PART',
    parts: elec.map((p) => ({ id: p.id, method: p.method, amount_cents: Number(p.amount_cents) })) };
  const ts = nowIso();
  const already = part.reconciliation_status === 'RECONCILED' && Number(part.verified_amount_cents) === amt;
  if (!already) {
    await db.batch([
      db.prepare(`UPDATE payment_parts SET reconciliation_status = 'RECONCILED', verified_amount_cents = ?, verified_by = ?,
                         verified_at = ?, custody_state = 'N/A', updated_at = ? WHERE id = ? AND status = 'LIVE'`)
        .bind(amt, who, ts, ts, part.id),
      rollupStatement(db, { stopId, ts })
    ]);
    await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'SPLIT_PART_VERIFIED', entityType: 'route_stop', entityId: stopId,
      before: { part_id: part.id, method: part.method, status: part.reconciliation_status, verified: part.verified_amount_cents },
      after: { part_id: part.id, method: part.method, verified_amount_cents: amt } }).catch(() => null);
  }
  const ledger = await syncSplitLedger(db, { stopId, who, reason: part.method + ' part seen: ' + dollars(amt) + '.' });
  const now = await partsOf(db, stopId);
  await settleProblems(db, { stopId, parts: now, ts, how: part.method });
  return { ok: true, already, part_id: part.id, method: part.method, verified_amount_cents: amt,
    expected_cents: Number(part.amount_cents), all_in: now.every(partSettled), ledger: ledger.ledger || null };
}

/* THE CASH (OR CHECK) PART COUNTED IN. `countedCents` is what the person has in hand for this delivery's physical part;
   without it, the driver's figure. The driver's custody row settles and the money is carried to the house (one trail,
   cash-custody.mjs), the part is RECEIVED, and the charge line follows. */
export async function countInSplitCash(db, { stopId, countedCents = null, who = 'operator' }) {
  const parts = await partsOf(db, stopId);
  if (!parts.length) return { ok: false, code: 'NOT_SPLIT' };
  const phys = physicalOf(parts);
  if (!phys.parts.length) return { ok: false, code: 'NO_CASH_PART' };
  if (phys.received) return { ok: true, already: true, counted_cents: phys.cents };
  const given = countedCents === null || countedCents === undefined || countedCents === '' ? null : Math.round(Number(countedCents));
  if (given !== null && (!Number.isFinite(given) || given < 0)) return { ok: false, code: 'BAD_AMOUNT' };
  const counted = given === null ? phys.cents : given;
  const ts = nowIso();
  const stmts = [];
  /* One physical part (the usual case): it is what was counted. Cash and a check on one stop: the check is its own
     figure and the cash is the rest. */
  const sorted = [...phys.parts].sort((a, b) => (a.method === 'CHECK' ? 0 : 1) - (b.method === 'CHECK' ? 0 : 1));
  let left = counted;
  sorted.forEach((p, i) => {
    const fig = i === sorted.length - 1 ? Math.max(0, left) : Math.min(left, Number(p.amount_cents || 0));
    left -= fig;
    stmts.push(db.prepare(
      `UPDATE payment_parts SET custody_state = 'RECEIVED', reconciliation_status = 'RECONCILED', verified_amount_cents = ?,
              verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ? AND status = 'LIVE'`).bind(fig, who, ts, ts, p.id));
  });
  stmts.push(rollupStatement(db, { stopId, ts }));
  stmts.push(...receivedCustodyStatements(db, { stopId, ts, who, newId: dbNewId, countedCents: counted > 0 ? counted : null,
    instrument: phys.instrument }));
  await db.batch(stmts);
  await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'SPLIT_CASH_COUNTED', entityType: 'route_stop', entityId: stopId,
    after: { counted_cents: counted, expected_cents: phys.cents } }).catch(() => null);
  const ledger = await syncSplitLedger(db, { stopId, who, reason: 'Cash part counted in: ' + dollars(counted) + '.' });
  const now = await partsOf(db, stopId);
  await settleProblems(db, { stopId, parts: now, ts, how: 'cash counted' });
  return { ok: true, counted_cents: counted, expected_cents: phys.cents, all_in: now.every(partSettled), ledger: ledger.ledger || null };
}

/* For the screens: a split stop's parts in plain words and figures. */
export function partsView(parts) {
  return (parts || []).map((p) => ({
    part_id: p.id, method: p.method, words: WORDS[p.method] || String(p.method).toLowerCase(),
    gross_cents: Number(p.gross_cents || 0), tip_cents: Number(p.tip_cents || 0), amount_cents: Number(p.amount_cents || 0),
    verified_amount_cents: p.verified_amount_cents === null || p.verified_amount_cents === undefined ? null : Number(p.verified_amount_cents),
    settled: partSettled(p), custody_state: p.custody_state || null, reconciliation_status: p.reconciliation_status
  }));
}
