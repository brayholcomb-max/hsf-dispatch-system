/* /api/operator/back-office — the ledger Bray owns.
 *
 *   GET                          → everything the back office is on the hook for
 *   GET ?view=people-to-pay      → just the pay queue
 *   POST { work: {...} }         → somebody worked (manual, or confirming an app day)
 *   POST { derive_work: routeId }→ turn a closed day into a work record
 *   POST { calculate: workId }   → work × rate = owed, as a candidate
 *   POST { pay: {...} }          → a payment actually happened
 *   POST { custody: {...} }      → cash moved, or reached the business
 *   POST { recovery: {...} }     → HSF owes a customer a make-up delivery
 *
 * THE DIVIDING LINE THIS FILE DEFENDS: HSF may calculate what is owed for
 * ever, and may never conclude that anybody was paid. Every `paid` column
 * below is written only by an explicit statement that a payment happened.
 */

import { handler, ok, badRequest, notFound, readJson, requireDb, fail } from '../../_lib/http.mjs';
import { recordPaymentTruth } from '../../_lib/money-truth.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { resolveRecovery, RESOLUTION_WORDS } from '../../_lib/service-recovery-close.mjs';
import { newId, nowIso, audit, dollarStringFromCents } from '../../_lib/db.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import {
  driverHourlyCents, owedFrom, minutesFrom, duplicateWork, peopleToPay,
  workWithoutCompensation, cashOutstanding, customerMoneyOpen,
  openServiceRecovery, backOfficeTotals, deriveWorkFromDayClose, recordDerivedWork, PAY_METHODS,
  routePayReadiness, releasePayForRoute, sweepUnpaidClosedDays, recoveryPlanning,
  ADDITIONAL_WORK_PREFIX
} from '../../_lib/back-office.mjs';

const ACTOR = 'OPERATOR';
const money = (c) => dollarStringFromCents(Number(c) || 0);

function centsFrom(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const t = String(raw).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
}

/* THE PAYMENT BEHIND CASH IN HAND, COUNTED IN ONCE (DP1). Through recordPaymentTruth, the one writer
   the typed confirmation uses, so the ledger line, the payment row, its obligation and any open
   problem all move together, and saying it again changes nothing. Only a payment that is cash or a
   check, and not already received, is touched; only a counted figure is used. */
async function countInThePayment(db, { stopId, orderId, paidCents, counted, who, method = null }) {
  if (!stopId || !orderId) return { verified: false, reason: 'NOT_A_DELIVERY' };
  const pay = await db.prepare(
    `SELECT method, custody_state FROM payment_status WHERE route_stop_id = ?`).bind(stopId).first().catch(() => null);
  const m = String(method || (pay && pay.method) || '').toUpperCase();
  if (!pay || !['CASH', 'CHECK'].includes(m)) return { verified: false, reason: 'NOT_CASH' };
  if (pay.custody_state === 'RECEIVED') return { verified: true, already: true };
  if (!counted || !(Number(paidCents) > 0)) return { verified: false, reason: 'AMOUNT_NEEDED' };
  const r = await recordPaymentTruth(db, { orderId, paidCents: Math.round(Number(paidCents)), method: m,
    source: m === 'CHECK' ? 'CHECK_IN_HAND' : 'CASH_COUNTED', actor: who,
    reason: 'I HAVE IT: the cash was handed over at the amount the driver reported.' });
  if (!r.ok) return { verified: false, reason: r.code };
  if (r.changed === false) {
    /* The ledger line already said so; the payment row is brought into line with it, once. */
    await db.prepare(
      `UPDATE payment_status SET custody_state = 'RECEIVED', custody_updated_at = ?, reconciliation_status = 'RECONCILED',
              updated_at = ?, verified_by = COALESCE(verified_by, ?), verified_at = COALESCE(verified_at, ?)
        WHERE route_stop_id = ? AND COALESCE(custody_state, '') <> 'RECEIVED'`
    ).bind(nowIso(), nowIso(), who, nowIso(), stopId).run();
  }
  return { verified: true, status: r.status || null, received_cents: r.received_cents ?? null,
    outstanding_cents: r.outstanding_cents ?? null, changed: r.changed !== false };
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const view = (url.searchParams.get('view') || '').trim();
  const routeId = (url.searchParams.get('route_id') || '').trim();
  const from = url.searchParams.get('from') || null;
  const to = url.searchParams.get('to') || null;

  /* WHERE ONE ROUTE'S PAY HAS GOT TO. Used by the Driver's own close response
     and by the tests that hold the gate to its word. */
  if (view === 'pay-readiness' && routeId) {
    return ok({ readiness: await routePayReadiness(db, routeId) });
  }

  const owed = await peopleToPay(db);
  if (view === 'people-to-pay') {
    return ok({
      people: owed.map((r) => ({
        compensation_id: r.id, driver_id: r.driver_id, driver_name: r.driver_name,
        work_date: r.work_date, minutes: r.minutes,
        hours_display: (r.minutes / 60).toFixed(2).replace(/\.00$/, ''),
        rate_display: money(r.hourly_cents),
        base_display: money(r.base_cents),
        bonus_display: r.bonus_cents ? money(r.bonus_cents) : null,
        bonus_reason: r.bonus_reason,
        owed_display: money(r.still_owed_cents),
        owed_cents: r.still_owed_cents,
        /* Said plainly, because a number derived from a hand-typed shift and
           one derived from a watched day deserve different confidence. */
        evidence: r.work_evidence || 'STATED',
        from_the_app: r.work_source === 'APP_DERIVED'
      })),
      total_owed_cents: owed.reduce((s, r) => s + r.still_owed_cents, 0),
      total_owed_display: money(owed.reduce((s, r) => s + r.still_owed_cents, 0)),
      note: 'Calculated from recorded work. Nobody is paid until a payment is recorded.'
    });
  }

  const [dupes, uncalculated, cash, custMoney, recovery, totals] = await Promise.all([
    duplicateWork(db), workWithoutCompensation(db), cashOutstanding(db),
    customerMoneyOpen(db), openServiceRecovery(db), backOfficeTotals(db, { from, to })
  ]);

  return ok({
    viewer_identity: (actor && actor.identity) || null,
    totals,
    people_to_pay: owed.length,
    people_to_pay_display: money(owed.reduce((s, r) => s + r.still_owed_cents, 0)),
    work_not_yet_calculated: uncalculated.length,
    possible_duplicates: dupes.filter((d) => d.likely_duplicate),
    cash_with_driver: cash.filter((c) => c.held_by_kind === 'DRIVER').map((c) => ({
      id: c.id, amount_display: money(c.amount_cents), instrument: c.instrument,
      driver_name: c.driver_name, since: c.created_at, source: c.source
    })),
    customer_money_open: custMoney.length,
    service_recovery_open: recovery.length,
    service_recovery: recovery.map((r) => ({
      id: r.id, what: r.custom_description || ((r.quantity || '') + ' × ' + (r.package || '')),
      reason: r.reason, status: r.status, plannable: r.plannable,
      blocked_reason: r.blocked_reason, pricing_treatment: r.pricing_treatment,
      charge_display: r.charge_cents === null || r.charge_cents === undefined
        ? null : money(r.charge_cents)
    }))
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = (await readJson(context.request)) || {};
  const ts = nowIso();
  const who = (actor && actor.identity) || 'operator';

  /* ================================================== somebody worked ===== */
  if (body.work) {
    const w = body.work;
    const driverId = String(w.driver_id || '').trim();
    if (!driverId) return badRequest('Which person worked?');
    const driver = await db.prepare(`SELECT id, display_name FROM drivers WHERE id = ?`)
      .bind(driverId).first();
    if (!driver) return notFound('No such person');

    const date = String(w.work_date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('Which day did they work?');

    const minutes = minutesFrom({
      startAt: w.start_at, endAt: w.end_at, hours: w.hours, minutes: w.minutes });
    /* UNKNOWN IS NOT ZERO. A work record with no duration would silently
       become a $0 wage, which is the most expensive kind of blank. */
    if (minutes === null) {
      return badRequest('How long did they work? Either the times, or just the hours.');
    }

    /* A MANUAL RECORD NEVER CLAIMS TO HAVE BEEN WATCHED. Bray typing "6.5
       hours" is a true and useful fact, and it is a STATED one. */
    const source = w.source === 'APP_DERIVED' ? 'APP_DERIVED' : 'MANUAL_CONFIRMED';
    const evidence = source === 'APP_DERIVED' ? 'OBSERVED' : 'STATED';

    /* THE SAME HOURS, SENT TWICE, ARE ONE RECORD (ops-integrity-1, BUG-1). ENTER HOURS sent no key,
       so a lost reply and a second tap, or two taps in flight together, both inserted a typed row,
       and each became its own pay row. The sheet now sends one key per opening; it is spent in
       write_keys in the same batch as the row (the ADD REVENUE pattern), and a replay of that key
       gets the original record back. */
    const writeKey = String(w.write_key || body.write_key || '').trim().slice(0, 80) || null;
    const priorWork = async () => {
      if (!writeKey) return null;
      const k = await db.prepare(`SELECT scope FROM write_keys WHERE write_key = ?`).bind('work:' + writeKey).first();
      const priorId = k && String(k.scope).startsWith('work_add:') ? String(k.scope).slice('work_add:'.length) : null;
      return priorId ? db.prepare(`SELECT id, minutes, source, evidence, notes FROM employee_work WHERE id = ?`).bind(priorId).first() : null;
    };
    const alreadyWork = (p) => ok({ work_id: p.id, saved: false, already: true, minutes: Number(p.minutes),
      hours_display: (Number(p.minutes) / 60).toFixed(2).replace(/\.00$/, ''), source: p.source, evidence: p.evidence,
      additional: String(p.notes || '').startsWith(ADDITIONAL_WORK_PREFIX), possible_duplicate: false,
      note: 'Those hours were already recorded. Nothing was saved twice.' });
    { const p = await priorWork(); if (p) return alreadyWork(p); }

    /* ONE DAY, ONE RECORD, UNLESS SOMEBODY SAYS OTHERWISE (money-books-fixes-1, B2). A second
       record for the same person and day used to be saved, and only an app record beside a typed
       one was ever flagged — so typing a day in twice paid it twice without a word. Now the second
       one is refused, with what is already there, unless the person entering it says it is
       ADDITIONAL work and why. That is kept on the record, so the reason travels with the money. */
    const { results: already = [] } = await db.prepare(
      `SELECT w.id, w.minutes, w.source, w.notes, c.payment_status, c.paid_cents
         FROM employee_work w
         LEFT JOIN employee_compensation c ON c.work_id = w.id AND c.status = 'RECORDED'
        WHERE w.driver_id = ? AND w.work_date = ? AND w.status = 'RECORDED' AND w.data_mode = 'PRODUCTION'`
    ).bind(driverId, date).all();
    const additional = w.additional === true || String(w.additional || '').toLowerCase() === 'true';
    const additionalReason = String(w.additional_reason || w.reason || '').trim();
    if (already.length && !(additional && additionalReason)) {
      const first = (String(driver.display_name || '').split(/\s+/)[0] || 'This person');
      return fail(409, 'WORK_ALREADY_RECORDED',
        first + ' already has ' + (already.length === 1 ? 'a work record' : already.length + ' work records') +
        ' for ' + date + ' (' + already.map((a) => (Number(a.minutes) / 60).toFixed(2).replace(/\.00$/, '') + ' h' +
          (a.payment_status === 'PAID' ? ', paid' : '')).join('; ') + '). Nothing was saved. ' +
        (additional
          ? 'Say why this is extra work before it is recorded.'
          : 'If this is extra work on top of that, mark it as additional and say why.'),
        { recorded: false, additional_needs_reason: true,
          existing: already.map((a) => ({ work_id: a.id, minutes: Number(a.minutes), source: a.source,
            paid: a.payment_status === 'PAID' })) });
    }
    const userNotes = String(w.notes || '').trim();
    const notes = already.length
      ? ADDITIONAL_WORK_PREFIX + additionalReason + (userNotes ? ' — ' + userNotes : '')
      : (userNotes || null);

    const id = newId('wrk');
    /* THE ONE-RECORD RULE HOLDS UNDER OVERLAP TOO. The check above is a read; two requests in flight
       (different keys, or none) both passed it. The insert itself now refuses when the day already
       has a record, unless this one is ADDITIONAL with its reason — one statement, so the second of
       two overlapping saves inserts nothing and is answered like the first refusal. */
    const isAdditional = already.length > 0;
    const insertWork = db.prepare(
      `INSERT INTO employee_work (id, driver_id, work_date, work_type, start_at, end_at,
         minutes, source, evidence, status, notes, data_mode, entered_by, created_at, updated_at)
       SELECT ?,?,?,?,?,?,?,?,?, 'RECORDED', ?, 'PRODUCTION', ?, ?, ?
        WHERE ? = 1 OR NOT EXISTS (SELECT 1 FROM employee_work x
                                    WHERE x.driver_id = ? AND x.work_date = ? AND x.status = 'RECORDED'
                                      AND x.data_mode = 'PRODUCTION')`
    ).bind(id, driverId, date, String(w.work_type || 'DELIVERY_DRIVER'),
      w.start_at || null, w.end_at || null, minutes, source, evidence,
      notes, who, ts, ts, isAdditional ? 1 : 0, driverId, date);
    let inserted = false;
    try {
      const res = await db.batch(writeKey
        ? [insertWork, db.prepare(
            `INSERT INTO write_keys (write_key, scope, created_at)
             SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM employee_work WHERE id = ?)`)
            .bind('work:' + writeKey, 'work_add:' + id, ts, id)]
        : [insertWork]);
      inserted = !!(res && res[0] && res[0].meta && res[0].meta.changes);
    } catch (e) {
      /* Two saves with the same key racing: the loser's batch fails on the spent key, nothing of it
         is kept, and it is answered with the record the winner wrote. */
      const p = await priorWork();
      if (p) return alreadyWork(p);
      throw e;
    }
    if (!inserted) {
      const p = await priorWork();
      if (p) return alreadyWork(p);
      const first = (String(driver.display_name || '').split(/\s+/)[0] || 'This person');
      return fail(409, 'WORK_ALREADY_RECORDED',
        first + ' already has hours recorded for ' + date + '. Nothing was saved. ' +
        'If this is extra work on top of that, mark it as additional and say why.',
        { recorded: false, additional_needs_reason: true });
    }

    await audit(db, { actorType: ACTOR, actorId: who, action: 'WORK_RECORDED',
      entityType: 'employee_work', entityId: id,
      after: { driver_id: driverId, work_date: date, minutes, source } });

    /* Say immediately if this collides with a day the app already recorded,
       rather than letting it surface as a surprise at payment time. */
    const dupes = (await duplicateWork(db)).filter(
      (d) => d.driver_id === driverId && d.work_date === date && d.likely_duplicate);

    return ok({ work_id: id, saved: true, minutes,
      hours_display: (minutes / 60).toFixed(2).replace(/\.00$/, ''),
      source, evidence, additional: already.length > 0,
      possible_duplicate: dupes.length > 0,
      duplicate_note: dupes.length
        ? 'The app already recorded a day for this person on this date. Nothing ' +
          'has been paid on either; choose which one is true before paying.'
        : null });
  }

  /* ======================================= a closed day becomes a record === */
  if (body.derive_work) {
    const routeId = String(body.derive_work).trim();
    const d = await deriveWorkFromDayClose(db, { routeId, now: ts, entered_by: who });
    if (!d.created) {
      return ok({ created: false, reason: d.reason, why: d.why || null,
        work_id: d.work_id || null,
        note: d.reason === 'HOURS_UNKNOWN'
          ? 'The day closed but HSF cannot say how long it took, so it recorded ' +
            'nothing rather than a zero.'
          : null });
    }
    const r = d.record;
    /* Only if the day still has no work record, in one statement (ops-integrity-1, RISK-2). */
    const wr = await recordDerivedWork(db, r, { id: newId('wrk'), enteredBy: who, ts });
    if (!wr.inserted) {
      return ok({ created: false, reason: 'WORK_ALREADY_RECORDED', work_id: wr.work_id,
        why: wr.held ? wr.held.why : 'This day already has a work record.', note: null });
    }
    const id = wr.work_id;
    await audit(db, { actorType: ACTOR, actorId: who, action: 'WORK_DERIVED',
      entityType: 'employee_work', entityId: id, after: r });
    return ok({ created: true, work_id: id, minutes: r.minutes,
      hours_display: (r.minutes / 60).toFixed(2).replace(/\.00$/, '') });
  }

  /* ============================================ work becomes an amount ==== */
  if (body.calculate) {
    const workId = String(body.calculate).trim();
    const w = await db.prepare(
      `SELECT w.*, d.display_name AS driver_name FROM employee_work w
         JOIN drivers d ON d.id = w.driver_id
        WHERE w.id = ? AND w.status = 'RECORDED'`).bind(workId).first();
    if (!w) return notFound('No such work record');

    const existing = await db.prepare(
      `SELECT id FROM employee_compensation
        WHERE work_id = ? AND status = 'RECORDED' AND data_mode = 'PRODUCTION'`)
      .bind(workId).first();
    if (existing) {
      return ok({ compensation_id: existing.id, already: true,
        note: 'This work already has a pay record. It has not been counted twice.' });
    }

    const rate = await driverHourlyCents(db);
    const bonus = centsFrom(body.bonus) || 0;
    const adjust = body.adjustment === undefined ? 0 : (centsFrom(body.adjustment) || 0);
    const { base_cents, owed_cents } = owedFrom({
      minutes: w.minutes, hourlyCents: rate, bonusCents: bonus, adjustmentCents: adjust });

    const id = newId('cmp');
    await db.prepare(
      `INSERT INTO employee_compensation (id, driver_id, work_id, work_date, minutes,
         hourly_cents, base_cents, bonus_cents, bonus_reason, adjustment_cents,
         adjustment_reason, owed_cents, payment_status, source, status, data_mode,
         entered_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'OWED', 'SYSTEM_DERIVED', 'RECORDED', 'PRODUCTION',
               ?, ?, ?)`
    ).bind(id, w.driver_id, workId, w.work_date, w.minutes, rate, base_cents,
      bonus, String(body.bonus_reason || '').trim() || null, adjust,
      String(body.adjustment_reason || '').trim() || null, owed_cents, who, ts, ts).run();

    await audit(db, { actorType: ACTOR, actorId: who, action: 'COMPENSATION_CALCULATED',
      entityType: 'employee_compensation', entityId: id,
      after: { work_id: workId, minutes: w.minutes, hourly_cents: rate, owed_cents } });

    return ok({ compensation_id: id, driver_name: w.driver_name, work_date: w.work_date,
      hours_display: (w.minutes / 60).toFixed(2).replace(/\.00$/, ''),
      rate_display: money(rate), base_display: money(base_cents),
      bonus_display: bonus ? money(bonus) : null,
      owed_display: money(owed_cents), owed_cents,
      note: 'This is what is owed. Nobody is paid until a payment is recorded.' });
  }

  /* ================================== the repair sweep, run on demand ===== */
  if (body.sweep_unpaid) {
    const r = await sweepUnpaidClosedDays(db, { now: ts });
    await audit(db, { actorType: ACTOR, actorId: who, action: 'PAY_SWEEP_RUN',
      entityType: 'employee_compensation', entityId: null, after: r });
    return ok({ ...r,
      note: r.released.length
        ? r.released.length + ' closed ' + (r.released.length === 1 ? 'day' : 'days') +
          ' had pay released that a failed write had left unmade.'
        : 'Every closed day that is eligible for pay already has it.' });
  }

  /* ================================================ a payment happened ==== */
  if (body.pay) {
    const p = body.pay;
    const compId = String(p.compensation_id || '').trim();
    const c = await db.prepare(
      `SELECT * FROM employee_compensation WHERE id = ? AND status = 'RECORDED'`)
      .bind(compId).first();
    if (!c) return notFound('No such pay record');
    if (c.paid_cents !== null && c.paid_cents !== undefined) {
      /* A PART-PAYMENT IS NOT "PAID" (operator-silent-failures-1, A1). The row answers `already` for
         any recorded payment so a replay can never pay twice; for a PARTIAL row it now also says so
         and says what is still owed, so the screen cannot call it settled. Adding a second payment
         is NOT done: nothing in the sheet or the API says whether a repeated amount is a second
         payment or a retry of the first, and guessing would risk paying twice. */
      const partial = c.payment_status === 'PARTIAL' && Number(c.paid_cents) < Number(c.owed_cents);
      return ok({ compensation_id: compId, already: true,
        paid_display: money(c.paid_cents), paid_at: c.paid_at,
        ...(partial ? { status: 'PARTIAL', owed_display: money(c.owed_cents),
          still_owed_cents: Number(c.owed_cents) - Number(c.paid_cents),
          still_owed_display: money(Number(c.owed_cents) - Number(c.paid_cents)) } : {}),
        note: partial
          ? 'Only part of this has been paid. Nothing was recorded now.'
          : 'That was already recorded as paid. It has not been paid twice.' });
    }

    /* The amount actually handed over, which may differ from what was owed and
       is never assumed to equal it. */
    const paid = p.amount === undefined || p.amount === null || p.amount === ''
      ? c.owed_cents : centsFrom(p.amount);
    if (paid === null || paid < 0) return badRequest('How much was actually paid?');
    const method = String(p.method || '').trim().toUpperCase();
    if (method && !PAY_METHODS.includes(method)) {
      return badRequest('Unknown method. Use one of: ' + PAY_METHODS.join(', ') + '.');
    }
    const differs = paid !== c.owed_cents;
    const reason = String(p.reason || '').trim();
    if (differs && !reason) {
      return badRequest('That is not the amount owed. Say why, so the difference ' +
        'is a decision rather than a discrepancy.');
    }
    const paidAt = String(p.paid_at || '').trim() || businessToday();

    await db.prepare(
      `UPDATE employee_compensation
          SET paid_cents = ?, paid_at = ?, paid_method = ?, paid_note = ?,
              payment_status = ?, verified_by = ?, updated_at = ?
        WHERE id = ?`
    ).bind(paid, paidAt, method || null, reason || null,
      paid >= c.owed_cents ? 'PAID' : 'PARTIAL', who, ts, compId).run();

    await audit(db, { actorType: ACTOR, actorId: who, action: 'COMPENSATION_PAID',
      entityType: 'employee_compensation', entityId: compId,
      before: { owed_cents: c.owed_cents, payment_status: c.payment_status },
      after: { paid_cents: paid, paid_at: paidAt, method, reason } });

    return ok({ compensation_id: compId, paid: true, paid_display: money(paid),
      owed_display: money(c.owed_cents), paid_at: paidAt, method: method || null,
      status: paid >= c.owed_cents ? 'PAID' : 'PARTIAL' });
  }

  /* ==================================================== cash moved ======== */
  if (body.custody) {
    const k = body.custody;

    /* A handoff is a NEW row that settles the old one, never an edit. "Who had
       it on the 5th" has to stay answerable in March. */
    if (k.settle) {
      const settleId = String(k.settle);
      const row = await db.prepare(
        `SELECT * FROM cash_custody WHERE id = ? AND status = 'OPEN'`)
        .bind(settleId).first();
      /* A REPLAY IS NOT AN ERROR (DP1). I HAVE IT tapped twice, or its reply lost on weak signal
         and tapped again, finds the row already handed over: it says so, moves nothing, and makes
         sure the payment it stands for is counted in (idempotent), never twice. Also where the loser
         of two overlapping taps lands (ops-integrity-1, below). */
      const replay = async () => {
        const moved = await db.prepare(
          `SELECT n.*, o.route_stop_id AS o_stop, o.order_id AS o_order, o.held_by_kind AS o_kind
             FROM cash_custody n JOIN cash_custody o ON o.id = n.supersedes_id
            WHERE n.supersedes_id = ? ORDER BY n.created_at ASC LIMIT 1`).bind(settleId).first();
        if (!moved) return notFound('No open custody record with that id');
        const again = moved.o_kind === 'DRIVER' && moved.held_by_kind === 'OWNER'
          ? await countInThePayment(db, { stopId: moved.o_stop, orderId: moved.o_order, paidCents: moved.amount_cents,
              counted: moved.amount_source === 'VERIFIED', who })
          : null;
        return ok({ custody_id: moved.id, moved: false, already: true, to: moved.held_by_kind,
          amount_display: money(moved.amount_cents), payment_verified: !!(again && again.verified),
          payment: again });
      };
      if (!row) return replay();
      const toKind = String(k.to || 'OWNER').toUpperCase();
      if (!['OWNER', 'DEPOSITED'].includes(toKind)) {
        return badRequest('Cash moves to OWNER or DEPOSITED.');
      }
      /* I HAVE IT IS THE RECEIPT (DP1). Bray used to say it twice: I HAVE IT moved the ledger row,
         and only a second, typed confirmation of the same payment counted it in, so the day stayed
         "cash still with a driver" after every I HAVE IT. When the money in hand is a delivery's
         cash or check that HSF has not counted in yet, this one action does both: the custody row
         moves once (below, as before), and the payment is verified through the one writer
         (recordPaymentTruth) at the amount the driver reported — or, when he reported none, at the
         amount Bray says he has. What was sold, the method and the tip are never changed here. */
      let pay = null;
      if (toKind === 'OWNER' && row.held_by_kind === 'DRIVER' && row.route_stop_id && row.order_id) {
        pay = await db.prepare(
          `SELECT method, custody_state, verified_amount_cents FROM payment_status WHERE route_stop_id = ?`)
          .bind(row.route_stop_id).first().catch(() => null);
      }
      const payMethod = String((pay && pay.method) || '').toUpperCase();
      const toCount = !!(pay && ['CASH', 'CHECK'].includes(payMethod) && pay.custody_state !== 'RECEIVED');
      const given = centsFrom(k.amount);
      if (k.amount !== undefined && k.amount !== null && k.amount !== '' && (given === null || given <= 0)) {
        return badRequest('How much cash? Type it like 295 or 200.50.');
      }
      const counted = row.amount_source === 'VERIFIED' && Number(row.amount_cents) > 0;
      if (toCount && given === null && !counted) {
        /* Nobody said how much: the one figure HSF cannot make up. Asked, with what was owed. */
        return fail(409, 'AMOUNT_NEEDED', 'How much did you get? The driver did not say how much he collected.',
          { amount_needed: true, expected_cents: row.expected_cents === null || row.expected_cents === undefined
            ? row.amount_cents : row.expected_cents, custody_id: row.id });
      }
      /* The figure in the house is the one counted: Bray's, when he typed one. */
      const inHand = given !== null ? given : row.amount_cents;
      const inHandSource = given !== null ? 'VERIFIED' : row.amount_source;
      const id = newId('csh');
      /* ONE HANDOVER, EVEN WHEN TWO TAPS OVERLAP (ops-integrity-1, RISK-1). The OPEN check above is
         a read; two I HAVE IT requests in flight both passed it and both inserted an owner row, so
         the cash in the house counted twice. Now the new row is written only while the old one is
         still OPEN and nothing supersedes it yet, and the old one is settled only once the new row
         exists, in one batch (one transaction). The loser inserts nothing and is answered as a
         replay. */
      const res = await db.batch([
        db.prepare(
          /* THE MONEY KEEPS ITS PROVENANCE WHEN IT MOVES (MB1). `expected_cents` and
             `amount_source` were left off, so a row a driver had COUNTED became a row with no
             source the moment it was handed over — and an absent source is read as unverified
             (cashOutstanding), which is exactly the laundering 0062 exists to prevent. */
          `INSERT INTO cash_custody (id, amount_cents, expected_cents, amount_source, instrument,
             revenue_entry_id, route_stop_id, order_id, held_by_kind, held_by_identity,
             handed_over_at, received_by, source, status, supersedes_id, notes, data_mode,
             entered_by, created_at, updated_at, deposited_at)
           SELECT ?,?,?,?,?,?,?,?,?,?,?,?, 'MANUAL_CONFIRMED', ?, ?, ?, 'PRODUCTION', ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM cash_custody o WHERE o.id = ? AND o.status = 'OPEN')
              AND NOT EXISTS (SELECT 1 FROM cash_custody n WHERE n.supersedes_id = ? AND n.status <> 'VOID')`
        ).bind(id, inHand, row.expected_cents, inHandSource, row.instrument,
          row.revenue_entry_id, row.route_stop_id, row.order_id, toKind,
          toKind === 'OWNER' ? who : null,
          String(k.at || '').trim() || ts, who,
          toKind === 'DEPOSITED' ? 'SETTLED' : 'OPEN',
          row.id, String(k.notes || '').trim() || null, who, ts, ts,
          toKind === 'DEPOSITED' ? (String(k.at || '').trim() || ts) : null,
          row.id, row.id),
        db.prepare(`UPDATE cash_custody SET status = 'SETTLED', updated_at = ?
                     WHERE id = ? AND status = 'OPEN' AND EXISTS (SELECT 1 FROM cash_custody WHERE id = ?)`)
          .bind(ts, row.id, id)
      ]);
      if (!(res && res[0] && res[0].meta && res[0].meta.changes)) return replay();
      await audit(db, { actorType: ACTOR, actorId: who, action: 'CASH_HANDED_OVER',
        entityType: 'cash_custody', entityId: id,
        before: { from: row.held_by_kind, amount_cents: row.amount_cents },
        after: { to: toKind, amount_cents: inHand } });
      const counting = toCount
        ? await countInThePayment(db, { stopId: row.route_stop_id, orderId: row.order_id, paidCents: inHand,
            counted: true, who, method: payMethod })
        : null;
      return ok({ custody_id: id, moved: true, to: toKind,
        amount_display: money(inHand),
        /* The payment this cash stands for is counted in, or says why not (the typed confirmation on
           MONEY → Needs attention is still there for that, and for any correction). */
        payment_verified: !!(counting && counting.verified), payment: counting });
    }

    const amount = centsFrom(k.amount);
    if (amount === null || amount <= 0) return badRequest('How much cash?');
    const kind = String(k.held_by_kind || 'DRIVER').toUpperCase();
    if (!['DRIVER', 'OWNER', 'DEPOSITED', 'UNKNOWN'].includes(kind)) {
      return badRequest('Who has it? DRIVER, OWNER, DEPOSITED or UNKNOWN.');
    }
    const id = newId('csh');
    await db.prepare(
      `INSERT INTO cash_custody (id, amount_cents, instrument, revenue_entry_id,
         route_stop_id, order_id, held_by_kind, held_by_driver_id, held_by_identity,
         source, status, notes, data_mode, entered_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'OPEN', ?, 'PRODUCTION', ?, ?, ?)`
    ).bind(id, amount, String(k.instrument || 'CASH').toUpperCase(),
      k.revenue_entry_id || null, k.route_stop_id || null, k.order_id || null,
      kind, kind === 'DRIVER' ? (k.driver_id || null) : null,
      kind === 'OWNER' ? who : null,
      k.source === 'APP_DERIVED' ? 'APP_DERIVED' : 'MANUAL_CONFIRMED',
      String(k.notes || '').trim() || null, who, ts, ts).run();
    await audit(db, { actorType: ACTOR, actorId: who, action: 'CASH_RECORDED',
      entityType: 'cash_custody', entityId: id,
      after: { amount_cents: amount, held_by_kind: kind } });
    return ok({ custody_id: id, saved: true, amount_display: money(amount), held_by: kind });
  }

  /* ================================ linking a make-good to its customer ==== */
  if (body.link_recovery) {
    const k = body.link_recovery;
    const id = String(k.id || '').trim();
    const rec = await db.prepare(`SELECT * FROM service_recovery WHERE id = ?`).bind(id).first();
    if (!rec) return notFound('No such service recovery');

    const fields = {}, sets = [];
    if (k.original_order_id !== undefined) {
      const o = await db.prepare(
        `SELECT id, customer_name, requested_date FROM orders WHERE id = ?`)
        .bind(String(k.original_order_id)).first();
      if (!o) return notFound('No such order to link it to');
      fields.original_order_id = o.id;
      /* The original delivery's date is a fact HSF already holds. Taking it
         from the order rather than asking somebody to retype it is the whole
         point of linking. */
      if (!rec.original_date && o.requested_date) fields.original_date = o.requested_date;
      fields.customer_id = o.id;
    }
    if (k.load_equivalent_juniors !== undefined && k.load_equivalent_juniors !== null) {
      const load = Number(k.load_equivalent_juniors);
      if (!(load > 0)) return badRequest('A load equivalent has to be positive.');
      fields.load_equivalent_juniors = load;
      /* WHERE THE NUMBER CAME FROM MATTERS MORE THAN THE NUMBER. A measured
         load and somebody's guess must never look the same to the planner. */
      const ev = String(k.load_evidence || '').toUpperCase();
      if (['MEASURED', 'OBSERVED', 'ESTIMATED'].indexOf(ev) === -1) {
        return badRequest('Say where the load size came from: MEASURED, OBSERVED or ESTIMATED.');
      }
      fields.load_evidence = ev;
    }
    if (k.pricing_treatment !== undefined) {
      const t = String(k.pricing_treatment).toUpperCase();
      const allowed = ['UNRESOLVED', 'STANDARD', 'PERCENT_DISCOUNT', 'DOLLAR_DISCOUNT',
        'CUSTOM_PRICE', 'COMPLIMENTARY'];
      if (allowed.indexOf(t) === -1) return badRequest('Unknown pricing treatment.');
      fields.pricing_treatment = t;
      if (t === 'COMPLIMENTARY') fields.charge_cents = 0;
      else if (k.charge !== undefined && k.charge !== null && String(k.charge).trim() !== '') {
        const c = centsFrom(k.charge);
        if (c === null || c < 0) {
          return badRequest('That charge cannot be read as an amount, and a ' +
            'discount can take a price to zero and no further.');
        }
        fields.charge_cents = c;
      }
      fields.pricing_set_by = who;
      fields.pricing_set_at = ts;
    }
    if (k.requested_date !== undefined) {
      const d = String(k.requested_date || '').trim();
      if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return badRequest('The date should look like 2026-09-12.');
      fields.requested_date = d || null;
    }
    if (k.notes !== undefined) fields.notes = String(k.notes || '').trim() || null;

    const keys = Object.keys(fields);
    if (!keys.length) return badRequest('Nothing to link.');
    for (const key of keys) sets.push(key + ' = ?');
    await db.prepare(
      `UPDATE service_recovery SET ` + sets.join(', ') + `, updated_at = ? WHERE id = ?`
    ).bind(...keys.map((key) => fields[key]), ts, id).run();

    await audit(db, { actorType: ACTOR, actorId: who, action: 'SERVICE_RECOVERY_LINKED',
      entityType: 'service_recovery', entityId: id, before: {
        original_order_id: rec.original_order_id, load: rec.load_equivalent_juniors,
        treatment: rec.pricing_treatment }, after: fields });

    const now = await db.prepare(`SELECT * FROM service_recovery WHERE id = ?`).bind(id).first();
    return ok({ service_recovery_id: id, linked: true,
      original_order_id: now.original_order_id, original_date: now.original_date,
      pricing_treatment: now.pricing_treatment,
      charge_display: now.charge_cents === null || now.charge_cents === undefined
        ? null : money(now.charge_cents),
      requested_date: now.requested_date,
      ...recoveryPlanning(now) });
  }

  /* ============ MOVE IT, TAKE IT OFF THE DAY, OR CALL IT OFF (5.0H.76) ====
   *
   * The owner asked for a clear way to take a delivery out. Three different
   * things were being asked for at once and collapsing them would be the bug:
   *
   *   MOVE          HSF still owes it, just not on that day. The delivery
   *                 keeps its identity, its customer and its history.
   *   UNSCHEDULE    take it off the Saturday and keep owing it. The promise
   *                 goes back to being an open promise, which is the state
   *                 that must never silently vanish.
   *   CANCEL        HSF no longer owes it at all. Needs a reason, and the
   *                 record is kept for ever.
   *
   * None of them deletes anything, and none of them re-implements the order
   * lifecycle: the move goes through the idempotent move endpoint's own logic
   * and the cancellation through the canonical order status, so route
   * invalidation, change history and every existing safeguard still apply. */
  if (body.recovery_action) {
    const a = body.recovery_action;
    const id = String(a.id || '').trim();
    const what = String(a.action || '').toUpperCase();
    const rec = await db.prepare(`SELECT * FROM service_recovery WHERE id = ?`).bind(id).first();
    if (!rec) return notFound('No such make-up delivery');
    if (rec.status === 'FULFILLED') {
      /* A DELIVERY THAT HAPPENED CANNOT BE UN-HAPPENED. The wood went out, a
         driver was paid for it and a customer received it. Fixing a mistake
         about it is a correction with its own history, not a cancellation. */
      return badRequest('That make-up has already been delivered. It cannot be ' +
        'cancelled as though the wood never went out.');
    }

    const ful = rec.fulfilled_order_id ? await db.prepare(
      `SELECT id, order_status, planned_date, requested_date, revision
         FROM orders WHERE id = ?`).bind(rec.fulfilled_order_id).first() : null;
    const liveFul = ful && ['CANCELED', 'VOID']
      .indexOf(String(ful.order_status || '').toUpperCase()) === -1;

    /* SETTLED ANOTHER WAY (CL1). A case does not only end by the wood going out: a person talks
       to the customer, credits them, or looks at it and decides nothing is owed. Until this pass
       the only exit the app offered was CANCEL — which asserts HSF no longer owes the delivery,
       and is a false statement about a case that was settled. The resolution is recorded with the
       name of whoever said so. */
    if (what === 'RESOLVE') {
      const res = await resolveRecovery(db, { id, resolution: String(a.resolution || '').toUpperCase(),
        note: a.note, actor: who, now: ts });
      if (!res.ok) return badRequest(res.message || res.code);
      return ok({ service_recovery_id: id, resolved: !res.already, already: !!res.already,
        resolution: res.resolution,
        says: res.already ? 'That was already settled.'
          : (RESOLUTION_WORDS[res.resolution] || 'Settled.') + ' This customer can be followed up ' +
            'and asked for a review again.' });
    }

    if (what === 'MOVE') {
      const to = String(a.date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) return badRequest('Which day should it move to?');
      if (liveFul) {
        await db.prepare(
          `UPDATE orders SET planned_date = ?, requested_date = ?, updated_at = ?
            WHERE id = ?`).bind(to, to, ts, ful.id).run();
      }
      await db.prepare(
        `UPDATE service_recovery SET requested_date = ?, updated_at = ? WHERE id = ?`)
        .bind(to, ts, id).run();
      await audit(db, { actorType: ACTOR, actorId: who, action: 'SERVICE_RECOVERY_MOVED',
        entityType: 'service_recovery', entityId: id,
        before: { date: rec.requested_date }, after: { date: to, order: ful && ful.id } });
      return ok({ service_recovery_id: id, moved: true, date: to,
        order_id: ful && ful.id,
        says: 'Moved to ' + to + '. HSF still owes this delivery.' });
    }

    if (what === 'UNSCHEDULE') {
      if (liveFul) {
        await db.prepare(
          `UPDATE orders SET order_status = 'CANCELED', updated_at = ? WHERE id = ?`)
          .bind(ts, ful.id).run();
      }
      /* OPEN, NOT CANCELLED. Taking it off a Saturday is not deciding HSF does
         not owe it — and a promise that quietly disappeared at this point is
         the exact failure the whole recovery record exists to prevent. */
      await db.prepare(
        `UPDATE service_recovery
            SET status = 'OPEN', fulfilled_order_id = NULL, requested_date = NULL,
                updated_at = ?
          WHERE id = ?`).bind(ts, id).run();
      await audit(db, { actorType: ACTOR, actorId: who, action: 'SERVICE_RECOVERY_UNSCHEDULED',
        entityType: 'service_recovery', entityId: id,
        before: { date: rec.requested_date, order: rec.fulfilled_order_id },
        after: { status: 'OPEN' } });
      return ok({ service_recovery_id: id, unscheduled: true,
        says: 'Taken off the day. HSF still owes this delivery, and it is back ' +
              'on the list until it is scheduled again.' });
    }

    if (what === 'CANCEL') {
      const reason = String(a.reason || '').trim();
      if (!reason) {
        return badRequest('Say why HSF no longer owes this delivery. It is kept ' +
          'either way, and in March the reason is the only thing that explains it.');
      }
      if (liveFul) {
        await db.prepare(
          `UPDATE orders SET order_status = 'CANCELED', updated_at = ? WHERE id = ?`)
          .bind(ts, ful.id).run();
      }
      await db.prepare(
        `UPDATE service_recovery
            SET status = 'CANCELLED', cancel_reason = ?, updated_at = ?
          WHERE id = ?`).bind(reason, ts, id).run();
      await audit(db, { actorType: ACTOR, actorId: who, action: 'SERVICE_RECOVERY_CANCELLED',
        entityType: 'service_recovery', entityId: id,
        before: { status: rec.status, order: rec.fulfilled_order_id },
        after: { status: 'CANCELLED', reason } });
      return ok({ service_recovery_id: id, cancelled: true, reason,
        says: 'Recorded. HSF no longer owes this delivery, and the record is kept.' });
    }

    return badRequest('Unknown action. MOVE, UNSCHEDULE or CANCEL.');
  }

  /* ============================================== HSF owes wood =========== */
  if (body.recovery) {
    const r = body.recovery;
    const reason = String(r.reason || '').trim();
    if (!reason) return badRequest('Why does HSF owe this customer a delivery?');

    const hasPackage = r.package && Number(r.quantity) > 0;
    const hasCustom = String(r.custom_description || '').trim();
    if (!hasPackage && !hasCustom) {
      return badRequest('What is owed? A package and a quantity, or a description ' +
        'such as "220 large sticks".');
    }

    /* PRICING IS EXPLICIT OR IT IS UNRESOLVED. A make-good with no stated
       treatment is not quietly free and not quietly full price. */
    const treatment = String(r.pricing_treatment || 'UNRESOLVED').toUpperCase();
    const allowed = ['UNRESOLVED', 'STANDARD', 'PERCENT_DISCOUNT', 'DOLLAR_DISCOUNT',
      'CUSTOM_PRICE', 'COMPLIMENTARY'];
    if (!allowed.includes(treatment)) return badRequest('Unknown pricing treatment.');
    /* AN UNREADABLE AMOUNT IS NOT AN ABSENT ONE.

       `centsFrom` returns null both for "nothing was said" and for "-5.00",
       because the pattern only accepts digits. Folding those together meant a
       negative charge was quietly accepted as an unresolved one — the discount
       floor this pass promised, defeated by a parser. They are separated here:
       a value that was supplied and cannot be read is refused by name. */
    let charge = null;
    if (r.charge !== undefined && r.charge !== null && String(r.charge).trim() !== '') {
      charge = centsFrom(r.charge);
      if (charge === null) {
        return badRequest('That charge cannot be read as an amount. A discount ' +
          'can take a price to zero and no further, so a negative or malformed ' +
          'number is refused rather than treated as "not decided yet".');
      }
    }
    /* Complimentary means $0 charged. It does not mean $0 of work. */
    if (treatment === 'COMPLIMENTARY') charge = 0;
    if (charge !== null && charge < 0) return badRequest('A charge cannot be negative.');

    /* LOAD SIZE IS NOT GUESSED. Without it the obligation is still recorded —
       forgetting it is the real risk — and the planner is told, in words, that
       it cannot size the load. */
    const load = r.load_equivalent_juniors === undefined || r.load_equivalent_juniors === null
      ? null : Number(r.load_equivalent_juniors);
    if (load !== null && !(load > 0)) return badRequest('A load equivalent has to be positive.');

    const id = newId('rec');
    await db.prepare(
      `INSERT INTO service_recovery (id, customer_id, original_order_id, original_date,
         reason, package, quantity, custom_description, custom_quantity, custom_unit,
         load_equivalent_juniors, load_evidence, charge_cents, pricing_treatment,
         requested_date, due_by, status, notes, data_mode, entered_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'OPEN', ?, 'PRODUCTION', ?, ?, ?)`
    ).bind(id, r.customer_id || null, r.original_order_id || null,
      String(r.original_date || '').trim() || null, reason,
      hasPackage ? String(r.package).toUpperCase() : null,
      hasPackage ? Number(r.quantity) : null,
      hasCustom || null,
      Number(r.custom_quantity) > 0 ? Number(r.custom_quantity) : null,
      String(r.custom_unit || '').trim() || null,
      load, load === null ? null : String(r.load_evidence || 'ESTIMATED').toUpperCase(),
      charge, treatment,
      String(r.requested_date || '').trim() || null,
      String(r.due_by || '').trim() || null,
      String(r.notes || '').trim() || null, who, ts, ts).run();

    await audit(db, { actorType: ACTOR, actorId: who, action: 'SERVICE_RECOVERY_OPENED',
      entityType: 'service_recovery', entityId: id,
      after: { reason, treatment, charge_cents: charge, load } });

    return ok({ service_recovery_id: id, saved: true,
      what: hasCustom || (r.quantity + ' × ' + r.package),
      pricing_treatment: treatment,
      charge_display: charge === null ? null : money(charge),
      ...recoveryPlanning({ custom_quantity: hasCustom ? (Number(r.custom_quantity) || null) : null,
        package: hasPackage ? String(r.package).toUpperCase() : null,
        quantity: hasPackage ? Number(r.quantity) : null,
        load_equivalent_juniors: load }),
      note: 'Recorded so it cannot be forgotten. HSF works out what it takes up ' +
        'in a truck from the piece count and the active Junior standard.' });
  }

  return badRequest('Nothing to do. Send work, derive_work, calculate, pay, custody ' +
    'or recovery.');
});
