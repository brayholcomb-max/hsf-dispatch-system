/* PAYING A DRIVER IN PARTS (data-repair-1, D).
 *
 * WHAT WAS WRONG (operator-silent-failures-1, A1). `pay` answered "already" for ANY recorded payment, so
 * a part-payment could never be completed: the row said PARTIAL for ever, the screen could only say
 * "HSF cannot add a second payment here yet", and 0059's trigger froze paid_cents the moment it was set.
 *
 * THE TRUTH PER DRIVER AND DAY (payTruth): owed (labor + review bonus + adjustment, as the pay ledger has
 * them), paid so far (the sum of the payments, each its own row), what is still owed. Tips are the
 * driver's own money, shown beside it and never part of either figure.
 *
 * THE RULES
 *   Each payment is its own row in employee_compensation_payments with its own write_key. The same key
 *   again is the same payment, not a second (the original answer comes back).
 *   A partial payment reads PART PAID, never PAID. Only a payment that brings the sum to what is owed
 *   reads PAID.
 *   A later payment may close ONLY what is still owed: more is refused, and so is a "full pay" (no amount,
 *   or the whole amount owed) when a part-payment exists, with the amount that is still owed stated.
 *   The FIRST payment keeps the rule it has always had: the amount actually handed over, with a reason
 *   when it differs from the amount owed (Warrick received $122.67 against $100.00 owed is recorded as it
 *   happened). A payment recorded with no write_key after one exists is the old answer ("already"), since
 *   nothing says whether it is a retry or a second payment; the sheet always sends a key.
 *   employee_compensation.paid_cents stays the running total, written in the same batch as the payment
 *   row, so every reader (people-to-pay, day money, pay readiness) keeps reading one number.
 *   A payment recorded before this existed (paid_cents set, no payment row) needs no backfill: the next payment itemizes it
 *   first, in the same batch (recordPayment). payTruth reads such a record from paid_cents either way.
 *   No pay policy is decided here. */

import { newId, nowIso, dollarStringFromCents } from './db.mjs';
import { sha256Hex } from './auth.mjs';
import { businessToday } from './business-date.mjs';
import { PAY_METHODS } from './back-office.mjs';
import { effectiveTipSql } from './tip-truth.mjs';

const money = (c) => '$' + (Math.abs(Number(c) || 0) / 100).toFixed(2);
const disp = (c) => dollarStringFromCents(Number(c) || 0);
const firstName = (n) => String(n || '').trim().replace(/^ZZ\s+/i, '').split(/\s+/)[0] || 'The driver';
const shortDay = (d) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(d || '')); return m ? Number(m[1]) + '/' + Number(m[2]) : String(d || ''); };
const row = (label, value) => ({ label, value });
const cleanKey = (k) => { const s = String(k === undefined || k === null ? '' : k).trim(); return /^[A-Za-z0-9:_.-]{8,80}$/.test(s) ? s : null; };

function centsFrom(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const t = String(raw).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
}

/* ------------------------------------------------------------------ THE TRUTH FOR ONE PAY RECORD */

export async function payTruth(db, compId) {
  const c = await db.prepare(
    `SELECT c.*, d.display_name AS driver_name FROM employee_compensation c
       LEFT JOIN drivers d ON d.id = c.driver_id WHERE c.id = ? AND c.status = 'RECORDED'`).bind(compId).first();
  if (!c) return null;
  const { results: payments = [] } = await db.prepare(
    `SELECT id, amount_cents, paid_at, method, note, source, entered_by, created_at,
            CASE WHEN write_key IS NULL THEN 0 ELSE 1 END AS keyed
       FROM employee_compensation_payments WHERE compensation_id = ? ORDER BY created_at ASC, rowid ASC`).bind(compId).all();
  const owed = Number(c.owed_cents || 0);
  const paid = Number(c.paid_cents || 0);
  const itemized = payments.reduce((n, p) => n + Number(p.amount_cents || 0), 0);
  const remaining = Math.max(0, owed - paid);
  const tipRow = await db.prepare(
    `SELECT COALESCE(SUM(COALESCE(${effectiveTipSql('s.id', 'p.tip_cents')}, 0)), 0) AS cents
       FROM route_stops s JOIN routes r ON r.id = s.route_id LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE r.driver_id = ? AND r.route_date = ? AND r.status <> 'CANCELED' AND s.status = 'COMPLETE'`)
    .bind(c.driver_id, c.work_date).first().catch(() => null);
  const state = c.paid_cents === null || c.paid_cents === undefined ? 'NOT_PAID' : (paid >= owed ? 'PAID_IN_FULL' : 'PART_PAID');
  return {
    compensation_id: c.id, driver_id: c.driver_id, driver_name: c.driver_name, work_date: c.work_date,
    components: { labor_cents: Number(c.base_cents || 0), bonus_cents: Number(c.bonus_cents || 0), adjustment_cents: Number(c.adjustment_cents || 0),
      minutes: Number(c.minutes || 0), hourly_cents: Number(c.hourly_cents || 0), bonus_reason: c.bonus_reason || null, adjustment_reason: c.adjustment_reason || null },
    owed_cents: owed, paid_cents: paid, remaining_cents: remaining, state,
    state_words: state === 'PAID_IN_FULL' ? 'PAID IN FULL' : (state === 'PART_PAID' ? 'PART PAID' : 'NOT PAID'),
    payments: payments.map((p) => ({ id: p.id, amount_cents: Number(p.amount_cents), paid_at: p.paid_at, method: p.method, note: p.note,
      source: p.source, entered_by: p.entered_by, recorded_at: p.created_at })),
    unitemized_cents: Math.max(0, paid - itemized),
    tips_the_drivers_own_cents: Number((tipRow && tipRow.cents) || 0),
    updated_at: c.updated_at, payment_status: c.payment_status,
    display: { owed: disp(owed), paid: disp(paid), remaining: disp(remaining) }
  };
}

/* ------------------------------------------------------------------ DECIDING A PAYMENT */

/* Returns { legacy } (the old "already" answer), { refusal }, or { plan } with the numbers a commit writes. */
async function decide(db, input) {
  const compId = String(input.compensation_id || '').trim();
  const truth = compId ? await payTruth(db, compId) : null;
  if (!truth) return { refusal: { status: 404, code: 'NO_SUCH_PAY_RECORD', message: 'No such pay record' } };
  const key = cleanKey(input.write_key);
  const reason = String(input.reason || '').trim().replace(/\s+/g, ' ').slice(0, 500);
  const method = String(input.method || '').trim().toUpperCase();
  if (method && !PAY_METHODS.includes(method)) {
    return { truth, refusal: { status: 400, code: 'BAD_METHOD', message: 'Unknown method. Use one of: ' + PAY_METHODS.join(', ') + '.' } };
  }
  const paidAt = String(input.paid_at || '').trim() || businessToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidAt)) return { truth, refusal: { status: 400, code: 'BAD_DATE', message: 'The payment date must look like 2026-10-03.' } };
  const given = input.amount !== undefined && input.amount !== null && input.amount !== '';
  const parsed = given ? centsFrom(input.amount) : null;
  if (given && (parsed === null || Number.isNaN(parsed))) return { truth, refusal: { status: 400, code: 'BAD_AMOUNT', message: 'How much was actually paid? Type it like 60 or 60.50.' } };

  const hasPaid = truth.state !== 'NOT_PAID';
  const owed = truth.owed_cents, remaining = truth.remaining_cents;
  const who = firstName(truth.driver_name);
  if (hasPaid && !key) {
    /* Nothing says whether this is a retry of the payment already recorded or a second one, so nothing is written. */
    return { truth, legacy: true };
  }
  let amount, missing = [];
  if (hasPaid) {
    if (remaining === 0) {
      return { truth, refusal: { status: 409, code: 'ALREADY_PAID_IN_FULL', message: who + ' is paid in full (' + money(truth.paid_cents) + ' of ' + money(owed) +
        '). Nothing was recorded.', still_owed_cents: 0 } };
    }
    if (!given || parsed === owed) {
      return { truth, refusal: { status: 409, code: 'PART_PAYMENT_EXISTS', still_owed_cents: remaining, paid_cents: truth.paid_cents, owed_cents: owed,
        message: 'Only part of this has been paid (' + money(truth.paid_cents) + ' of ' + money(owed) + '). ' + money(remaining) +
          ' is still owed. Pay that, or less. Nothing was recorded.' } };
    }
    if (parsed <= 0) return { truth, refusal: { status: 400, code: 'BAD_AMOUNT', message: 'A payment is more than $0.00.' } };
    if (parsed > remaining) {
      return { truth, refusal: { status: 409, code: 'OVERPAY', still_owed_cents: remaining,
        message: 'That is more than is still owed. ' + money(remaining) + ' is still owed (' + money(truth.paid_cents) + ' of ' + money(owed) +
          ' has been paid). Nothing was recorded.' } };
    }
    amount = parsed;
    if (amount !== remaining && !reason) missing.push('reason');
  } else {
    amount = given ? parsed : owed;
    if (amount === 0 && owed > 0) return { truth, refusal: { status: 400, code: 'BAD_AMOUNT', message: 'A payment of $0.00 is not a payment.' } };
    if (amount !== owed && !reason) missing.push('reason');
  }
  const total = truth.paid_cents + amount;
  return { truth, plan: { amount, method: method || null, paidAt, reason: reason || null, key, total, remaining_after: Math.max(0, owed - total),
    full: total >= owed, missing, first: !hasPaid, who } };
}

function previewOf(truth, plan) {
  const owed = truth.owed_cents;
  const c = truth.components;
  const parts = [money(c.labor_cents) + ' hours' + (c.bonus_cents ? ' + ' + money(c.bonus_cents) + (/referral/i.test(String(c.bonus_reason || '')) ? ' bonus (' + String(c.bonus_reason) + ')' : ' review bonus') : '') +
    (c.adjustment_cents ? ' ' + (c.adjustment_cents < 0 ? '- ' : '+ ') + money(c.adjustment_cents) + ' adjustment' : '')];
  const who = firstName(truth.driver_name);
  const now = [
    row('Owed', money(owed) + ' for ' + shortDay(truth.work_date) + ' (' + parts.join('') + ')'),
    row('Paid so far', truth.payments.length || truth.paid_cents
      ? money(truth.paid_cents) + (truth.payments.length > 1 ? ' in ' + truth.payments.length + ' payments' : '')
      : 'nothing yet'),
    row('Still owed', money(truth.remaining_cents)),
    row('Reads as', truth.state_words)
  ];
  if (truth.tips_the_drivers_own_cents) now.push(row('Tips (' + who + '’s own)', money(truth.tips_the_drivers_own_cents) + ', not part of this'));
  if (!plan) return { now, will_be: [], consequence: [], warnings: [] };
  const after = plan.full ? 'PAID IN FULL' : 'PART PAID';
  const consequence = [];
  if (plan.full && !plan.first) consequence.push('This closes the balance: ' + money(truth.paid_cents) + ' + ' + money(plan.amount) + ' = ' + money(owed) + '.');
  else if (plan.full) consequence.push('This pays ' + (plan.amount === owed ? 'the amount owed' : money(plan.amount) + ', which is not the ' + money(owed) + ' owed') + ' in one payment.');
  else consequence.push('This is a part-payment. ' + money(plan.remaining_after) + ' stays owed and ' + who + ' stays on the pay list as PART PAID, never as paid in full.');
  consequence.push('Each payment is its own record. Nothing recorded before is changed.');
  consequence.push('This records that a payment happened; it does not send any money, and it decides nothing about pay.');
  return { now,
    will_be: [row('This payment', money(plan.amount) + (plan.method ? ' by ' + plan.method.toLowerCase() : '') + ' on ' + shortDay(plan.paidAt)),
      row('Paid after', money(plan.total) + ' of ' + money(owed)), row('Still owed after', money(plan.remaining_after)), row('Reads as', after)],
    consequence, warnings: plan.amount > owed && plan.first ? ['This is more than the ' + money(owed) + ' owed. It is recorded as what was actually handed over.'] : [] };
}

export async function previewPayment(db, input) {
  const d = await decide(db, { ...input, write_key: input.write_key || 'preview-only-key' });
  if (d.refusal && !d.truth) return { status: 200, body: { ok: true, kind: 'PARTIAL_PAY', step: 'PREVIEW', can_commit: false, refusal: { code: d.refusal.code, message: d.refusal.message }, missing: [], needs_ack: [], now: [], will_be: [], consequence: [], warnings: [] } };
  const truth = d.truth;
  const base = previewOf(truth, d.plan || null);
  const fingerprint = (await sha256Hex(JSON.stringify({ id: truth.compensation_id, paid: truth.paid_cents, owed: truth.owed_cents, up: truth.updated_at, amount: d.plan ? d.plan.amount : null }))).slice(0, 32);
  const missing = d.plan ? [...d.plan.missing] : [];
  if (!d.refusal && !d.plan) missing.push('amount');
  return { status: 200, body: { ok: true, kind: 'PARTIAL_PAY', step: 'PREVIEW', can_commit: !d.refusal && !!d.plan && !missing.length,
    refusal: d.refusal ? { code: d.refusal.code, message: d.refusal.message, still_owed_cents: d.refusal.still_owed_cents ?? null } : null,
    missing, needs_ack: [], ...base, context: { truth }, fingerprint } };
}

/* ------------------------------------------------------------------ RECORDING IT */

const replayAnswer = async (db, compId, key) => {
  const k = await db.prepare(`SELECT scope FROM write_keys WHERE write_key = ?`).bind('pay:' + key).first();
  if (!k) return null;
  const id = String(k.scope).startsWith('pay_add:') ? String(k.scope).slice('pay_add:'.length) : null;
  const p = id ? await db.prepare(`SELECT * FROM employee_compensation_payments WHERE id = ?`).bind(id).first() : null;
  if (!p) return { elsewhere: true };
  if (compId && p.compensation_id !== compId) return { elsewhere: true };
  return { payment: p };
};

function answerFor(truth, payment, extra = {}) {
  return { compensation_id: truth.compensation_id, paid: true, payment_id: payment ? payment.id : null,
    paid_display: payment ? disp(payment.amount_cents) : disp(truth.paid_cents),
    payment_display: payment ? disp(payment.amount_cents) : null,
    paid_total_cents: truth.paid_cents, paid_total_display: disp(truth.paid_cents),
    owed_display: disp(truth.owed_cents), owed_cents: truth.owed_cents,
    still_owed_cents: truth.remaining_cents, still_owed_display: disp(truth.remaining_cents),
    paid_at: payment ? payment.paid_at : null, method: payment ? payment.method : null,
    status: truth.state === 'PAID_IN_FULL' ? 'PAID' : 'PARTIAL', reads_as: truth.state_words,
    payments_count: truth.payments.length, ...extra };
}

/* The one writer. Returns { status, body } in the shapes the back-office `pay` action has always answered
   in (plus the new fields), so the old callers and tests read the same words. */
export async function recordPayment(db, input, actor) {
  const who = (actor && actor.identity) || 'operator';
  const key = cleanKey(input.write_key);
  if (input.write_key && !key) return { status: 400, body: { ok: false, error: { code: 'BAD_WRITE_KEY', message: 'The write_key is not usable.' } } };
  if (key) {
    const rep = await replayAnswer(db, String(input.compensation_id || '').trim(), key);
    if (rep && rep.elsewhere) return { status: 409, body: { ok: false, error: { code: 'KEY_USED_ELSEWHERE', message: 'That write_key belongs to a different payment. Nothing was recorded.' } } };
    if (rep) {
      const t = await payTruth(db, rep.payment.compensation_id);
      return { status: 200, body: { ok: true, ...answerFor(t, rep.payment, { already: true, replayed: true, committed: false,
        note: 'That payment was already recorded with this key. It was not recorded twice.' }) } };
    }
  }
  const d = await decide(db, input);
  if (d.refusal) return { status: d.refusal.status, body: { ok: false, error: { code: d.refusal.code, message: d.refusal.message,
    ...(d.refusal.still_owed_cents !== undefined ? { still_owed_cents: d.refusal.still_owed_cents, still_owed_display: disp(d.refusal.still_owed_cents) } : {}) } } };
  const t = d.truth;
  if (d.legacy) {
    /* A PART-PAYMENT IS NOT "PAID" (operator-silent-failures-1, A1), and a repeat with no key is not guessed at. */
    const partial = t.state === 'PART_PAID';
    return { status: 200, body: { ok: true, compensation_id: t.compensation_id, already: true,
      paid_display: disp(t.paid_cents), paid_at: (t.payments[t.payments.length - 1] || {}).paid_at || null,
      ...(partial ? { status: 'PARTIAL', owed_display: disp(t.owed_cents), still_owed_cents: t.remaining_cents, still_owed_display: disp(t.remaining_cents) } : {}),
      note: partial
        ? 'Only part of this has been paid. Nothing was recorded now. To record a further payment, send the amount with a payment key.'
        : 'That was already recorded as paid. It has not been paid twice.' } };
  }
  const p = d.plan;
  if (p.missing.length) {
    return { status: 400, body: { ok: false, error: { code: 'REASON_REQUIRED', message: 'That is not the amount ' + (p.first ? 'owed' : 'still owed') + '. Say why, so the difference is a decision rather than a discrepancy.' } } };
  }

  const ts = nowIso();
  const payId = p.amount > 0 ? newId('cpay') : null;
  const oldPaid = t.state === 'NOT_PAID' ? -1 : t.paid_cents;
  const status = p.full ? 'PAID' : 'PARTIAL';
  const stmts = [];
  /* A PAYMENT MADE BEFORE PAYMENTS WERE ITEMIZED IS ITEMIZED HERE, IN THE SAME BATCH (operator-release-b-2). Migration 0092 no
     longer backfills history (the optional scripts/backfill-0092-pay-payments.sql does), so a record whose earlier payment is
     only in paid_cents has no payment row yet, and 0092's guard on paid_cents wants paid_cents to equal the sum of the rows.
     The earlier amount becomes one PRE_ITEMIZED row (the very row, id and values, the script writes), then the new payment
     follows it. Same batch, so both land or neither; a second writer finds paid_cents moved and writes nothing. */
  const preCents = payId ? Math.max(0, Number(t.paid_cents || 0) - t.payments.reduce((n, x) => n + Number(x.amount_cents || 0), 0)) : 0;
  if (payId && preCents > 0) {
    stmts.push(db.prepare(
      `INSERT INTO employee_compensation_payments
         (id, compensation_id, driver_id, amount_cents, paid_at, method, note, write_key, source, entered_by, created_at)
       SELECT 'cpay_pre_' || c.id, c.id, c.driver_id, ?, c.paid_at, c.paid_method, c.paid_note, NULL,
              'PRE_ITEMIZED', COALESCE(c.verified_by, c.entered_by, 'SYSTEM'), COALESCE(c.updated_at, c.created_at)
         FROM employee_compensation c
        WHERE c.id = ? AND c.status = 'RECORDED' AND COALESCE(c.paid_cents, -1) = ?
          AND NOT EXISTS (SELECT 1 FROM employee_compensation_payments x WHERE x.id = 'cpay_pre_' || c.id)`
    ).bind(preCents, t.compensation_id, oldPaid));
  }
  if (payId) {
    stmts.push(db.prepare(
      `INSERT INTO employee_compensation_payments (id, compensation_id, driver_id, amount_cents, paid_at, method, note, write_key, source, entered_by, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'PAYMENT', ?, ?
        WHERE EXISTS (SELECT 1 FROM employee_compensation WHERE id = ? AND status = 'RECORDED' AND COALESCE(paid_cents, -1) = ?)`
    ).bind(payId, t.compensation_id, t.driver_id, p.amount, p.paidAt, p.method, p.reason, key ? key : null, who, ts, t.compensation_id, oldPaid));
  }
  stmts.push(db.prepare(
    `UPDATE employee_compensation
        SET paid_cents = ?, paid_at = ?, paid_method = ?, paid_note = COALESCE(paid_note, ?), payment_status = ?, verified_by = ?, updated_at = ?
      WHERE id = ? AND status = 'RECORDED' AND COALESCE(paid_cents, -1) = ?
        ${payId ? 'AND EXISTS (SELECT 1 FROM employee_compensation_payments WHERE id = ?)' : ''}`
  ).bind(p.total, p.paidAt, p.method, p.reason, status, who, ts, t.compensation_id, oldPaid, ...(payId ? [payId] : [])));
  const auditId = newId('aud');
  stmts.push(db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     SELECT ?, 'OPERATOR', ?, 'COMPENSATION_PAID', 'employee_compensation', ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM employee_compensation WHERE id = ? AND updated_at = ? AND paid_cents = ?)`
  ).bind(auditId, who, t.compensation_id,
    JSON.stringify({ owed_cents: t.owed_cents, paid_cents: t.paid_cents, payment_status: t.payment_status }),
    JSON.stringify({ payment_id: payId, payment_cents: p.amount, paid_cents: p.total, paid_at: p.paidAt, method: p.method, reason: p.reason,
      remaining_cents: p.remaining_after, status, write_key: key || null }), ts, t.compensation_id, ts, p.total));
  /* A zero payment (nothing owed) has no payment row, and asking again is refused as already paid in full, so it needs no key. */
  if (key && payId) {
    stmts.push(db.prepare(`INSERT INTO write_keys (write_key, scope, created_at)
                           SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM audit_log WHERE id = ?)`)
      .bind('pay:' + key, 'pay_add:' + payId, ts, auditId));
  }
  let res;
  try { res = await db.batch(stmts); }
  catch (err) {
    if (key) {
      const rep = await replayAnswer(db, t.compensation_id, key);
      if (rep && !rep.elsewhere) {
        const t2 = await payTruth(db, rep.payment.compensation_id);
        return { status: 200, body: { ok: true, ...answerFor(t2, rep.payment, { already: true, replayed: true, committed: false,
          note: 'That payment was already recorded with this key. It was not recorded twice.' }) } };
      }
    }
    const over = /OVERPAY/.test(String((err && err.message) || ''));
    const fresh = await payTruth(db, t.compensation_id);
    return { status: 409, body: { ok: false, error: { code: over ? 'OVERPAY' : 'NOT_APPLIED',
      message: over ? 'That is more than is still owed (' + money(fresh ? fresh.remaining_cents : 0) + '). Nothing was recorded.' : 'Nothing was recorded: ' + String((err && err.message) || err).slice(0, 160),
      ...(fresh ? { still_owed_cents: fresh.remaining_cents } : {}) } } };
  }
  const applied = res[(preCents > 0 ? 1 : 0) + (payId ? 1 : 0)].meta.changes;   // the UPDATE follows the (optional) PRE_ITEMIZED row and the payment row
  if (!applied) {
    const fresh = await payTruth(db, t.compensation_id);
    return { status: 409, body: { ok: false, error: { code: 'CHANGED_UNDERNEATH', message: 'This pay record changed while you were confirming. Nothing was recorded. It now reads ' +
      (fresh ? fresh.state_words + ', ' + money(fresh.remaining_cents) + ' still owed' : 'differently') + '.',
      ...(fresh ? { still_owed_cents: fresh.remaining_cents } : {}) } } };
  }
  const after = await payTruth(db, t.compensation_id);
  const payment = payId ? after.payments.find((x) => x.id === payId) : null;
  return { status: 200, body: { ok: true, ...answerFor(after, payment ? { id: payment.id, amount_cents: payment.amount_cents, paid_at: payment.paid_at, method: payment.method } : { id: null, amount_cents: 0, paid_at: p.paidAt, method: p.method }, {
    committed: true, replayed: false, audit_id: auditId,
    // the shape the first payment has always answered in
    method: p.method, paid_at: p.paidAt }) } };
}
