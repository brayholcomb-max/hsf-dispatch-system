/* /api/operator/revenue — the money screen's data, and the way money that never
   went through a route gets recorded.

   Adding revenue must take seconds and must not require inventing a delivery.

     GET                       → totals + needs-action + recent, no date required
     GET ?list=1&year=&status= → the filtered ledger
     POST                      → add one entry
     POST { id, ... }          → correct one (audited, never a silent rewrite)
     POST { id, classify }     → resolve an unclassified legacy difference */

import { handler, ok, badRequest, notFound, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, dollarStringFromCents } from '../../_lib/db.mjs';
import {
  revenueTotals, completedWithoutRecord, statusFor, normalizeMode, auditRevenue, reclassifyFigures,
  SOURCE_TYPES, STATUSES, DIFF_CLASSES, REAL_MONEY_SQL
} from '../../_lib/revenue.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

/* What Harlan can actually be handed on a driveway. */
export const PAYMENT_METHODS = ['CASH', 'CHECK', 'VENMO', 'ZELLE', 'OTHER'];

/* Why a balance might not be owed. Deliberately short: every one of these is a
   thing that has actually happened to HSF, and "other" carries a note. */
export const BALANCE_CORRECTIONS = [
  'ALREADY_RECORDED_ELSEWHERE', 'DUPLICATE', 'INCORRECT_AMOUNT',
  'CUSTOMER_CREDIT', 'OTHER'
];

const centsFrom = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Math.round(v * 100);
  const s = String(v).replace(/[$,\s]/g, '');
  if (!/^-?\d*\.?\d*$/.test(s) || s === '' || s === '-') return null;
  return Math.round(parseFloat(s) * 100);
};

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  /* Georgia's year, not the server's: after 7 PM on New Year's Eve the UTC year has already turned
     (ops-integrity-1). */
  const year = url.searchParams.get('year') || businessToday().slice(0, 4);
  const totals = await revenueTotals(db, { year });

  if (url.searchParams.get('list') === '1') {
    const status = url.searchParams.get('status');
    const source = url.searchParams.get('source');
    const where = [`data_mode = 'PRODUCTION'`, `substr(occurred_date, 1, 4) = ?`];
    const binds = [String(year)];
    if (status) { where.push(`status = ?`); binds.push(status.toUpperCase()); }
    if (source) { where.push(`source_type = ?`); binds.push(source.toUpperCase()); }

    const { results = [] } = await db.prepare(
      `SELECT * FROM revenue_entries WHERE ${where.join(' AND ')}
        ORDER BY occurred_date DESC, created_at DESC LIMIT 500`
    ).bind(...binds).all();
    return ok({ year, totals, entries: results.map(decorate) });
  }

  /* The default screen: what is wrong, and what happened lately. No date
     picker, because choosing a date is not how you find out how the year is
     going. */
  /* Everything that needs a person, worst first.

     AWAITING_CONFIRMATION leads because it is waiting on Harlan rather than on
     the customer: a driver reported a payment and nobody has checked it yet.
     Then genuinely unpaid deliveries, then unexplained differences. Ordering by
     date alone buried the newest problem under a year of history. */
  const { results: needsAction = [] } = await db.prepare(
    `SELECT * FROM revenue_entries
      WHERE ${REAL_MONEY_SQL}
        AND (status IN ('UNPAID', 'PARTIAL', 'AWAITING_CONFIRMATION', 'PAYMENT_UNKNOWN')
             OR difference_class = 'UNCLASSIFIED')
      ORDER BY CASE
                 WHEN status IN ('AWAITING_CONFIRMATION', 'PAYMENT_UNKNOWN') THEN 0
                 WHEN status IN ('UNPAID', 'PARTIAL') THEN 1
                 ELSE 2
               END,
               occurred_date DESC
      LIMIT 200`
  ).all();

  /* A CAP THAT DOES NOT SAY SO READS AS A COMPLETE LIST.

     This returns the 200 most urgent rows. On a screen whose whole job is "who
     still owes us money", quietly dropping the 201st is the difference between
     a list and a lie. The count is cheap and the screen can say what it is
     showing out of what exists. */
  const outstandingTotal = await db.prepare(
    `SELECT COUNT(*) AS n FROM revenue_entries
      WHERE ${REAL_MONEY_SQL}
        AND (status IN ('UNPAID', 'PARTIAL', 'AWAITING_CONFIRMATION', 'PAYMENT_UNKNOWN')
             OR difference_class = 'UNCLASSIFIED')`
  ).first();
  const needsActionTotal = outstandingTotal ? Number(outstandingTotal.n) : needsAction.length;

  const { results: recent = [] } = await db.prepare(
    `SELECT * FROM revenue_entries WHERE ${REAL_MONEY_SQL}
      ORDER BY occurred_date DESC, created_at DESC LIMIT 20`
  ).all();

  const { results: byYear = [] } = await db.prepare(
    `SELECT substr(occurred_date, 1, 4) AS year,
            COUNT(*) AS entries,
            COALESCE(SUM(amount_cents), 0) AS captured,
            COALESCE(SUM(received_cents), 0) AS received
       FROM revenue_entries WHERE ${REAL_MONEY_SQL}
      GROUP BY substr(occurred_date, 1, 4) ORDER BY year DESC`
  ).all();

  /* Orders marked COMPLETED with nothing recorded are money the year is missing. */
  let completedUnrecorded = [];
  try { completedUnrecorded = await completedWithoutRecord(db, { year }); } catch { completedUnrecorded = []; }

  return ok({
    year, totals,
    completed_unrecorded: completedUnrecorded,
    needs_action: needsAction.map(decorate),
    needs_action_total: needsActionTotal,
    needs_action_truncated: needsActionTotal > needsAction.length,
    needs_action_note: needsActionTotal > needsAction.length
      ? 'Showing the ' + needsAction.length + ' most urgent of ' + needsActionTotal +
        '. Clear some of these to see the rest.'
      : null,
    recent: recent.map(decorate),
    years: byYear.map((y) => ({
      year: y.year, entries: Number(y.entries),
      captured_display: dollarStringFromCents(Number(y.captured)),
      received_display: dollarStringFromCents(Number(y.received))
    }))
  });
});

/* B5, ON LINES CORRECTED BEFORE THE FIX. A line the owner ADJUSTED to what was received carries a
   shortfall that is no longer true, and its note may say "No payment was received" when money was.
   Nothing stored is rewritten (that is the owner's history); what is SHOWN is the truth: no
   difference, and the note's last sentence says what was received. */
const STALE_NOTE = /(Balance corrected \([^)]*\): was \$?[\d,.]+, now \$?([\d,.]+))\. No payment was received\./g;
export function correctedView(r) {
  if (!r || String(r.status) !== 'ADJUSTED') return r;
  const received = Number(r.received_cents || 0);
  const balanced = Number(r.amount_cents || 0) === received;
  const out = { ...r };
  if (balanced && Number(r.difference_cents) < 0) out.difference_cents = 0;
  if (received > 0 && typeof r.note === 'string') {
    out.note = r.note.replace(STALE_NOTE, (m, head, now) =>
      head + '. $' + now.replace(/^\$/, '') + ' had already been received; no new payment was recorded.');
  }
  return out;
}

function decorate(row) {
  const r = correctedView(row);
  return {
    ...r,
    amount_display: dollarStringFromCents(r.amount_cents || 0),
    received_display: dollarStringFromCents(r.received_cents || 0),
    outstanding_display: dollarStringFromCents(Math.max(0, (r.amount_cents || 0) - (r.received_cents || 0))),
    difference_display: r.difference_cents === null || r.difference_cents === undefined
      ? null : dollarStringFromCents(r.difference_cents),
    needs_review: r.difference_class === 'UNCLASSIFIED'
  };
}

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const ts = nowIso();

  /* ---- classify a legacy difference ---- */
  if (body.id && body.classify) {
    const cls = String(body.classify).toUpperCase();
    if (!DIFF_CLASSES.includes(cls)) return badRequest('classify must be one of ' + DIFF_CLASSES.join(', '));
    const row = await db.prepare(`SELECT * FROM revenue_entries WHERE id = ?`).bind(body.id).first();
    if (!row) return notFound('No such revenue entry');

    /* Classifying an excess as HSF revenue is the ONLY way it starts counting,
       and it is recorded as a deliberate decision by a named person.

       TWO SOURCES, TWO MEANINGS OF `difference_cents`, AND THEY MUST NOT BE
       CONFUSED (5.0H.21).

       On a LEGACY imported row, `received_cents` is what the old sheet recorded
       and `difference_cents` is money that arrived ON TOP of it — so counting
       the excess means adding it to both figures.

       On an APP_DELIVERY row, `received_cents` is what the driver and the
       Operator actually confirmed, and the difference is DERIVED from it. This
       pass started writing that difference so an overpayment could be
       explained — and adding it to `received_cents` here would then count the
       same $10 twice, inflating the season's received total on exactly the
       rows somebody had just taken the trouble to explain.

       The invariant is the same either way, so it is stated once: after an
       excess is recognised as HSF revenue, what the delivery was worth equals
       what actually came in. */
    /* ONCE, AND ONLY ONCE, AND BACK AGAIN (port of 0608caf, OS1; OS1 review S4). A repeated
       HSF_REVENUE, a second tap after a lost reply, re-added the excess on a legacy row. Moving an
       HSF_REVENUE excess to DRIVER_TIP or OTHER left it inside amount_cents, so a tip stayed
       counted as HSF money, and moving a legacy row back added it a second time. Every transition
       now goes through reclassifyFigures (revenue.mjs): revenue counted once, a tip never revenue.
       A decision already recorded is an answer, not new money.

       WHERE THE EXCESS SITS decides, not the source's name (Revenue Truth 2). ADD REVENUE, PAST
       DELIVERY and PAST SALE all store the cash actually handed over, so their excess is already
       inside received_cents; a legacy row whose received equals the amount does not. */
    const figures = reclassifyFigures(row, cls);
    if (figures.already) {
      return ok({ id: body.id, difference_class: cls, counted_as_revenue: true, already: true });
    }
    const amount = figures.amount, received = figures.received;
    await db.prepare(
      `UPDATE revenue_entries
          SET difference_class = ?, difference_note = ?, amount_cents = ?, received_cents = ?,
              status = ?, updated_at = ?
        WHERE id = ?`
    ).bind(cls, body.note || row.difference_note, amount, received,
      statusFor(amount, received), ts, body.id).run();

    await auditRevenue(db, actor.identity, 'REVENUE_DIFFERENCE_CLASSIFIED', body.id,
      { from: row.difference_class, to: cls, counted: cls === 'HSF_REVENUE' });
    return ok({ id: body.id, difference_class: cls, counted_as_revenue: cls === 'HSF_REVENUE' });
  }

  /* ---- MARK PAID: the money actually arrived ----------------------------

     Harlan needs to be able to settle a balance in seconds, from the app, on a
     Saturday evening. Until now he could not: `/api/operator/money` resolves a
     balance through its ROUTE STOP, and a customer who never went through a
     driver's phone — a phone order the owner completed by hand — has no stop to
     resolve. One real order sat at $590 outstanding for that reason alone, and
     clearing it needed somebody with database access.

     IDEMPOTENT BY CONSTRUCTION. A double-tap, a retry on a bad connection, or a
     page refresh must not record the money twice. The same payment — same
     entry, same amount, same method, same date — is recognised as the same
     payment and applied once. A genuinely different second payment (a
     different amount or a later date) is a different key and does count. */
  if (body.id && body.mark_paid) {
    const row = await db.prepare(`SELECT * FROM revenue_entries WHERE id = ?`).bind(body.id).first();
    if (!row) return notFound('No such revenue entry');

    const mp = body.mark_paid === true ? {} : (body.mark_paid || {});
    const outstanding = Math.max(0, Number(row.amount_cents || 0) - Number(row.received_cents || 0));
    const explicit = !(mp.amount === undefined || mp.amount === null || mp.amount === '');
    const payment = explicit ? centsFrom(mp.amount) : outstanding;

    /* TAPPING THE SETTLED BUTTON AGAIN IS NOT AN ERROR.

       With nothing left owing and no amount named, the honest answer is "that
       is already paid" — not "a payment has to be positive", which reads like a
       failure and invites somebody to type a number to make it go away. */
    if (!explicit && outstanding === 0) {
      return ok({ id: body.id, marked_paid: true, already: true,
        received_display: dollarStringFromCents(row.received_cents),
        outstanding_display: dollarStringFromCents(0),
        note: 'Nothing is owed on this one. Nothing was counted twice.' });
    }
    if (payment === null || !Number.isFinite(payment) || payment <= 0) {
      return badRequest('Say how much was received — a payment has to be a positive amount.');
    }
    const method = String(mp.method || 'CASH').toUpperCase().trim();
    if (!PAYMENT_METHODS.includes(method)) {
      return badRequest('Payment method must be one of ' + PAYMENT_METHODS.join(', '));
    }
    /* A cash payment taken at the customer's door on a Saturday evening was
       being dated Sunday, because `ts` is a UTC instant. */
    const paidOn = String(mp.date || '').trim() || businessToday();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
      return badRequest('The payment date must look like 2026-08-30');
    }

    /* The key is what makes the retry safe. */
    const key = 'paid:' + body.id + ':' + payment + ':' + method + ':' + paidOn;
    /* Read this entry's own payment history and compare exactly.

       A `LIKE '%key%'` here was rejected outright by SQLite as "pattern too
       complex", which is a good reminder that a substring search was the wrong
       instrument anyway: an exact comparison against a handful of rows is both
       cheaper and cannot half-match. */
    const { results: priorPayments = [] } = await db.prepare(
      `SELECT after_json FROM audit_log
        WHERE entity_id = ? AND action = 'REVENUE_MARKED_PAID'
        ORDER BY created_at DESC LIMIT 50`
    ).bind(body.id).all();
    const seen = priorPayments.some((r) => {
      try { return JSON.parse(r.after_json || '{}').key === key; } catch { return false; }
    });
    if (seen) {
      return ok({ id: body.id, marked_paid: true, already: true,
        received_display: dollarStringFromCents(row.received_cents),
        outstanding_display: dollarStringFromCents(outstanding),
        note: 'That payment was already recorded. Nothing was counted twice.' });
    }

    const received = Number(row.received_cents || 0) + payment;
    const status = statusFor(row.amount_cents, received);
    const line = 'Paid ' + dollarStringFromCents(payment) + ' by ' + method + ' on ' + paidOn +
      (mp.note ? ' — ' + String(mp.note).trim() : '');
    await db.prepare(
      `UPDATE revenue_entries
          SET received_cents = ?, status = ?, payment_method = COALESCE(?, payment_method),
              note = ?, updated_at = ?
        WHERE id = ?`
    ).bind(received, status, method, (row.note ? row.note + '\n' : '') + line, ts, body.id).run();

    await auditRevenue(db, actor.identity, 'REVENUE_MARKED_PAID', body.id,
      { key, payment_cents: payment, method, paid_on: paidOn,
        before_received: row.received_cents, after_received: received, status });

    return ok({ id: body.id, marked_paid: true, status,
      payment_display: dollarStringFromCents(payment),
      received_display: dollarStringFromCents(received),
      outstanding_display: dollarStringFromCents(
        Math.max(0, Number(row.amount_cents || 0) - received)) });
  }

  /* ---- CORRECT BALANCE: the money never was owed -------------------------

     A balance can be wrong for reasons that have nothing to do with anybody
     paying: it was already recorded somewhere else, it was entered twice, the
     amount was wrong, the customer was credited.

     Marking those PAID would be a lie that inflates the year — it invents a
     receipt. So this path clears the balance by reducing what HSF says it was
     owed, and does not touch a penny of what HSF says it received. Collected
     does not move. No revenue is created. The previous figure and the reason
     are kept. */
  if (body.id && body.correct_balance) {
    const row = await db.prepare(`SELECT * FROM revenue_entries WHERE id = ?`).bind(body.id).first();
    if (!row) return notFound('No such revenue entry');
    const cb = body.correct_balance === true ? {} : (body.correct_balance || {});
    const reason = String(cb.reason || '').trim();
    if (!reason) {
      return badRequest('Say why this balance should not be owed. A balance that ' +
        'disappears without a reason is indistinguishable from a mistake later.',
        { reasons: BALANCE_CORRECTIONS });
    }
    const received = Number(row.received_cents || 0);
    const before = Number(row.amount_cents || 0);
    if (before === received) {
      return ok({ id: body.id, corrected: true, already: true,
        outstanding_display: dollarStringFromCents(0) });
    }
    /* THE OLD DIFFERENCE GOES WITH THE OLD BALANCE (money-books-fixes-1, B5). After a correction
       what was owed equals what was received, so a shortfall recorded against the old figure
       (production kept -$40 and -$50 on the two 2026-10-03 corrections) is no longer true of
       anything. It is recomputed from the money actually handed over when that is known, and a
       stale shortfall is cleared when it is not; money over the price is left exactly as it was.
       And the note says what happened to the money, not just what the button did: "No payment was
       received" was written on lines where $355 and $295 had been received. */
    const noteLine = 'Balance corrected (' + reason + '): was ' + dollarStringFromCents(before) +
      ', now ' + dollarStringFromCents(received) + '. ' +
      (received > 0
        ? '$' + dollarStringFromCents(received) + ' had already been received; no new payment was recorded.'
        : 'No payment was received.');
    await db.prepare(
      `UPDATE revenue_entries
          SET amount_cents = ?, status = ?, note = ?, updated_at = ?,
              difference_cents = CASE
                WHEN paid_raw_cents IS NOT NULL THEN paid_raw_cents - COALESCE(tip_cents, 0) - ?
                WHEN difference_cents < 0 THEN 0
                ELSE difference_cents END
        WHERE id = ?`
      /* ADJUSTED, not RECEIVED and not UNPAID.

         Deriving the status here returned UNPAID whenever the correction left
         a zero on both sides — so a balance Harlan had just explained away came
         straight back onto his needs-action list. The status has to say what
         actually happened: the amount was adjusted, and no money changed
         hands. It stays real money (not VOID) so it remains inspectable. */
    ).bind(received, 'ADJUSTED',
      (row.note ? row.note + '\n' : '') + noteLine, ts, received, body.id).run();

    await auditRevenue(db, actor.identity, 'REVENUE_BALANCE_CORRECTED', body.id,
      { reason, before_amount: before, after_amount: received,
        received_unchanged: received, money_received: false });

    return ok({ id: body.id, corrected: true, money_received: false,
      was_display: dollarStringFromCents(before),
      outstanding_display: dollarStringFromCents(0),
      received_display: dollarStringFromCents(received),
      note: received > 0
        ? 'The balance is cleared. $' + dollarStringFromCents(received) + ' had already been received; ' +
          'no new payment was recorded and collected did not change.'
        : 'The balance is cleared. No payment was recorded and collected did not change.' });
  }

  /* ---- correct an existing entry ---- */
  if (body.id) {
    const row = await db.prepare(`SELECT * FROM revenue_entries WHERE id = ?`).bind(body.id).first();
    if (!row) return notFound('No such revenue entry');
    if (!body.reason) return badRequest('A reason is required to correct a revenue record');

    const fields = {};
    if (body.amount !== undefined) fields.amount_cents = centsFrom(body.amount);
    if (body.received !== undefined) fields.received_cents = centsFrom(body.received);
    if (body.occurred_date) fields.occurred_date = body.occurred_date;
    if (body.payment_method !== undefined) fields.payment_method = body.payment_method || null;
    if (body.customer_name !== undefined) fields.customer_name = body.customer_name || null;
    if (body.description !== undefined) fields.description = body.description || null;
    if (body.status && STATUSES.includes(String(body.status).toUpperCase())) {
      fields.status = String(body.status).toUpperCase();
    }
    if (!Object.keys(fields).length) return badRequest('Nothing to correct');

    if (fields.amount_cents !== undefined || fields.received_cents !== undefined) {
      const a = fields.amount_cents !== undefined ? fields.amount_cents : row.amount_cents;
      const g = fields.received_cents !== undefined ? fields.received_cents : row.received_cents;
      if (!fields.status) fields.status = statusFor(a, g);
    }
    fields.note = (row.note ? row.note + '\n' : '') + 'Corrected: ' + body.reason;
    fields.updated_at = ts;

    const sets = Object.keys(fields).map((k) => k + ' = ?').join(', ');
    await db.prepare(`UPDATE revenue_entries SET ${sets} WHERE id = ?`)
      .bind(...Object.values(fields), body.id).run();

    await auditRevenue(db, actor.identity, 'REVENUE_CORRECTED', body.id,
      { reason: body.reason, before: { amount_cents: row.amount_cents, received_cents: row.received_cents }, after: fields });
    return ok({ id: body.id, corrected: true });
  }

  /* ---- add revenue ---- */
  const amount = centsFrom(body.amount);
  if (amount === null) return badRequest('An amount is required');
  /* Today in Georgia when no date is given: `nowIso().slice(0, 10)` is the UTC date, and money added
     after 8 PM EDT was booked on tomorrow (ops-integrity-1). */
  const occurred = String(body.occurred_date || '').trim() || businessToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(occurred)) return badRequest('occurred_date must look like 2026-08-13');

  /* "Received?" is the only money question worth asking up front.

     AN EXPLICIT CASH FIGURE ALWAYS WINS, INCLUDING WHEN THE ANSWER IS "YES".

     "YES" used to mean "received exactly the amount due", and it overwrote any
     figure the caller supplied. So recording a $109 delivery that the customer
     paid $129 for stored $109, and the extra $20 simply stopped existing — not
     as a tip, not as revenue, not as a difference, not anywhere. The books
     balanced perfectly while being wrong by $20.

     That is not a hypothetical shape. The Revenue Track has three of them in
     2026 alone — overpayments of $55.00, $15.00 and $6.98. One was a customer
     paying for a firewood rack on top of his delivery; the others are probably
     a tip and an odd bit of rounding. Telling those apart is the difference
     between a true revenue figure and a flattering one, which is why the app
     refuses to decide for itself. (Customers are not named here: this file is
     source code and goes to GitHub. The names are in the ledger, where they
     belong.)

     So the cash actually handed over is recorded as the cash actually handed
     over. `statusFor` then raises the gap as an UNCLASSIFIED difference, which
     is what puts it in front of a person instead of into a total. */
  const receivedAnswer = String(body.received || '').toUpperCase();
  const statedReceived = body.received_amount === undefined || body.received_amount === null ||
    body.received_amount === '' ? null : centsFrom(body.received_amount);
  let received = 0;
  if (statedReceived !== null) received = statedReceived;
  else if (receivedAnswer === 'YES') received = amount;
  else if (receivedAnswer === 'PARTIAL') received = 0;

  const sourceType = SOURCE_TYPES.includes(String(body.source_type || '').toUpperCase())
    ? String(body.source_type).toUpperCase() : 'MANUAL';

  /* MONEY OVER THE ASKING PRICE IS A QUESTION, NOT AN ANSWER.

     A customer handing over more than the invoice is the single most common
     way a firewood business misstates its income, because the extra is
     sometimes a tip for the driver and sometimes payment for something HSF
     actually sold — a rack, an extra armful, a favour. Those go to different
     places: one is the driver's, one is the company's.

     Nothing here decides which. The gap is recorded, marked UNCLASSIFIED, and
     that is what lifts it onto the money screen for a person to answer. An
     under-payment needs no such marker: the shortfall is already visible as
     what is still owed. */
  const overpaid = received > amount ? received - amount : 0;

  /* THE SAME SALE, ASKED TWICE, IS ONE LINE (port of 0608caf, OS1). The Operator's ADD REVENUE
     sheet sends one key per opening; the key is spent in write_keys in the same batch as the row,
     so a lost reply followed by a second SAVE finds it and answers "already" instead of adding the
     sale twice. A caller that sends no key behaves exactly as before. */
  const writeKey = String(body.write_key || '').trim().slice(0, 80) || null;
  const priorFor = async () => {
    if (!writeKey) return null;
    const k = await db.prepare(`SELECT scope FROM write_keys WHERE write_key = ?`)
      .bind('revenue:' + writeKey).first();
    const priorId = k && String(k.scope).startsWith('revenue_add:')
      ? String(k.scope).slice('revenue_add:'.length) : null;
    return priorId
      ? db.prepare(`SELECT id, amount_cents, received_cents FROM revenue_entries WHERE id = ?`).bind(priorId).first()
      : null;
  };
  const alreadyOk = (prior) => ok({ id: prior.id, added: false, already: true,
    amount_display: dollarStringFromCents(prior.amount_cents),
    status: statusFor(prior.amount_cents, prior.received_cents) });
  { const prior = await priorFor(); if (prior) return alreadyOk(prior); }

  const id = newId('rev');
  const insertRow = db.prepare(
    `INSERT INTO revenue_entries
       (id, occurred_date, amount_cents, received_cents, status, payment_method,
        source_type, source_ref, order_id, customer_name, description,
        data_mode, created_by, created_at, updated_at, note,
        difference_cents, difference_class)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, occurred, amount, received, statusFor(amount, received),
    body.payment_method || null, sourceType, body.source_ref || null,
    body.order_id || null, body.customer_name || null, body.description || null,
    normalizeMode(body.data_mode), actor.identity, ts, ts, body.note || null,
    overpaid > 0 ? overpaid : null,
    overpaid > 0 ? 'UNCLASSIFIED' : null);
  try {
    await db.batch(writeKey
      ? [insertRow, db.prepare(`INSERT INTO write_keys (write_key, scope, created_at) VALUES (?, ?, ?)`)
          .bind('revenue:' + writeKey, 'revenue_add:' + id, ts)]
      : [insertRow]);
  } catch (e) {
    /* Two SAVEs racing: the loser's batch fails on the spent key and nothing of it is kept. */
    const prior = await priorFor();
    if (prior) return alreadyOk(prior);
    throw e;
  }

  await auditRevenue(db, actor.identity, 'REVENUE_ADDED', id,
    { amount_cents: amount, received_cents: received, source_type: sourceType });

  return ok({
    id, added: true, amount_display: dollarStringFromCents(amount),
    status: statusFor(amount, received)
  });
});
