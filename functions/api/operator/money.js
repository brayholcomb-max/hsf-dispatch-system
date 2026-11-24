/* /api/operator/money — built around the operator's actual question:
   "is all the money in, and what do I have to chase?"

     GET  ?date=YYYY-MM-DD   → summary + three operational buckets
     POST { route_stop_id, action } → CASH_RECEIVED | ELECTRONIC_VERIFIED |
                                      UNPAID_RESOLVED | AMOUNT_CORRECTED

   Every state change writes an append-only reconciliation_event, so the money
   history can always be reconstructed. Driver tips are never HSF revenue and
   never appear here. */

import { handler, ok, badRequest, notFound, readJson, requireDb, fail } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit, dollarStringFromCents } from '../../_lib/db.mjs';
import { getStandardsByRev, priceStop } from '../../_lib/standards.mjs';
import { statusFor } from '../../_lib/revenue.mjs';
import { discharge } from '../../_lib/obligations.mjs';
import { customerAmountFor } from '../../_lib/price-truth.mjs';
import { receivedCustodyStatements } from '../../_lib/cash-custody.mjs';
import { ADJUSTED_SQL } from '../../_lib/money-by-driver.mjs';
import { verifySplitPart, countInSplitCash, partsForStops, partSettled, physicalOf, partsView, splitWords } from '../../_lib/split-pay.mjs';

const ELECTRONIC = new Set(['VENMO', 'ZELLE']);
const PHYSICAL = new Set(['CASH', 'CHECK']);

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');

  let sql =
    `SELECT s.id AS route_stop_id, s.status AS stop_status, s.standards_rev,
            s.operational_snapshot_json,
            o.id AS order_id, o.customer_name, o.package, o.service,
            o.amount_due_cents AS order_amount_cents,
            o.amount_override_cents, o.distance_state, o.distance_fee_cents, o.extra_work_cents, o.pricing_treatment, o.service_recovery_id,
            s.finalized_amount_cents,
            r.route_date, r.driver_id, d.display_name AS driver_name,
            p.method, p.verified_amount_cents, p.reconciliation_status,
            p.custody_state, p.updated_at AS payment_updated_at,
            ${ADJUSTED_SQL} AS adjusted_cents
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE r.status != 'CANCELED'`;
  const binds = [];
  if (date) { sql += ` AND r.route_date = ?`; binds.push(date); }
  sql += ` ORDER BY r.route_date DESC, s.stop_sequence`;

  const { results = [] } = await db.prepare(sql).bind(...binds).all();

  let expectedCents = 0, reconciledCents = 0, attentionCents = 0;
  /* 5.0H.73 — the four states counted apart. See `money_states` below. */
  let customerOwesCents = 0, customerOwesCount = 0;
  let awaitingVerificationCents = 0, awaitingVerificationCount = 0;
  let withDriverCents = 0;
  const needsAction = [], returningWithDriver = [], reconciled = [];
  /* split-pay-1: the parts of every delivery paid two ways on this screen. */
  const splitParts = await partsForStops(db, results.filter((r) => String(r.method || '').toUpperCase() === 'SPLIT')
    .map((r) => r.route_stop_id));

  for (const row of results) {
    /* Expected revenue comes from the stop's OWN stamped standards revision, so
       a later standards change never rewrites what an old day was worth. */
    let snap = {};
    try { snap = row.operational_snapshot_json ? JSON.parse(row.operational_snapshot_json) : {}; } catch { snap = {}; }
    const std = await getStandardsByRev(db, row.standards_rev);
    const priced = priceStop(std, {
      pkg: row.package, service: row.service,
      customPieces: snap.custom_pieces || null,
      amountOverrideCents: row.order_amount_cents,
      atDoorDump: false
    });
      /* THE ONE AUTHORITY, READ (5.0H.21, Part 2).

         Before this, each screen priced the stop from whatever it happened to
         have — the snapshot, the order row, or a fresh calculation against
         today's standards. `finalized_amount_cents` is what approval froze, or
         what a door-side correction or a driver's final CUSTOM count
         superseded it with. When it is present it IS the answer; everything
         below is the legacy path for stops written before it existed. */
      /* B3: an owner correction (an ADJUSTED ledger line) outranks the frozen figure. */
      const dueCents = row.adjusted_cents !== null && row.adjusted_cents !== undefined
        ? Number(row.adjusted_cents)
        : (row.finalized_amount_cents !== null &&
                        row.finalized_amount_cents !== undefined)
        ? Number(row.finalized_amount_cents)
        : (customerAmountFor(row, { product: priced.amount_due_cents || 0 }).customer_amount_cents || 0);

    const entry = {
      route_stop_id: row.route_stop_id,
      order_id: row.order_id,
      customer_name: row.customer_name,
      driver_id: row.driver_id,
      driver_name: row.driver_name,
      route_date: row.route_date,
      package: row.package,
      service: row.service,
      stop_status: row.stop_status,
      method: row.method,
      due_cents: dueCents,
      due_display: dollarStringFromCents(dueCents),
      verified_amount_cents: row.verified_amount_cents,
      verified_display: row.verified_amount_cents === null || row.verified_amount_cents === undefined
        ? '' : dollarStringFromCents(row.verified_amount_cents),
      reconciliation_status: row.reconciliation_status,
      custody_state: row.custody_state,
      standards_rev: std.rev
    };

    /* Only completed stops count toward expected revenue. */
    if (row.stop_status === 'COMPLETE') expectedCents += dueCents;

    if (row.stop_status !== 'COMPLETE') continue;   // nothing to reconcile yet

    const method = String(row.method || '').toUpperCase();
    const verified = row.verified_amount_cents;
    /* A verified amount is checked against what is due even when the due amount
       comes out as zero. Requiring a non-zero due here meant a stop whose price
       could not be derived accepted ANY verified figure as reconciled. */
    const verifiedGiven = verified !== null && verified !== undefined;
    const mismatch = verifiedGiven && verified !== dueCents;

    if (method === 'SPLIT') {
      /* ONE DELIVERY PAID TWO WAYS (split-pay-1): each part lands where it belongs. A Venmo or Zelle part nobody has
         seen is a check to do; the cash part with the driver is carried; all in, it is reconciled at what arrived. */
      const parts = splitParts.get(row.route_stop_id) || [];
      const phys = physicalOf(parts);
      entry.parts = partsView(parts);
      entry.split_words = splitWords(parts);
      const elecWaiting = parts.filter((x) => (x.method === 'VENMO' || x.method === 'ZELLE') && !partSettled(x));
      const allIn = parts.length > 0 && parts.every(partSettled);
      if (elecWaiting.length) {
        const waitCents = elecWaiting.reduce((n, x) => n + Number(x.amount_cents || 0), 0);
        entry.reason = 'PAID TWO WAYS (' + entry.split_words + ') — ' + elecWaiting.map((x) => x.method).join(' and ') +
          ' NOT YET SEEN IN THE ACCOUNT';
        entry.part_id = elecWaiting[0].id; entry.part_method = elecWaiting[0].method; entry.part_cents = Number(elecWaiting[0].amount_cents || 0);
        attentionCents += waitCents; awaitingVerificationCents += waitCents; awaitingVerificationCount += 1;
        needsAction.push(entry);
      } else if (!allIn && phys.cents > 0) {
        withDriverCents += phys.cents;
        entry.reason = 'PAID TWO WAYS (' + entry.split_words + ') — THE CASH PART IS STILL WITH THE DRIVER';
        returningWithDriver.push(entry);
      } else if (mismatch) {
        entry.reason = 'AMOUNT MISMATCH';
        entry.difference_display = dollarStringFromCents((verified || 0) - dueCents);
        attentionCents += Math.abs((verified || 0) - dueCents);
        needsAction.push(entry);
      } else {
        reconciledCents += parts.reduce((n, x) => n + (partSettled(x) ? Number(x.verified_amount_cents ?? x.amount_cents ?? 0) : 0), 0);
        reconciled.push(entry);
      }
      if (!elecWaiting.length || allIn) continue;
      if (!phys.received && phys.cents > 0) withDriverCents += phys.cents;
      continue;
    }
    if (method === 'WRITTEN_OFF') {
      /* A DECISION IS NOT AN OUTSTANDING QUESTION.

         A write-off records a zero against a non-zero delivery, which read as an
         AMOUNT MISMATCH and put the customer straight back into NEEDS ACTION —
         so the Operator's explicit decision to stop chasing them was answered
         by the app asking again. Nothing is added to reconciled money, because
         nothing arrived; it simply stops being a question.
         (Codex audit round 4, 5.0H.21.) */
      entry.reason = 'WRITTEN OFF — not chasing this one';
      reconciled.push(entry);
    } else if (!method || method === 'UNPAID') {
      entry.reason = 'UNPAID';
      attentionCents += dueCents;
      /* THE ONLY ONE OF THE FOUR THAT IS A CUSTOMER OWING MONEY. */
      customerOwesCents += dueCents; customerOwesCount += 1;
      needsAction.push(entry);
    } else if (ELECTRONIC.has(method) &&
               (verified === null || verified === undefined ||
                ['VERIFIED', 'RECONCILED'].indexOf(
                  String(row.reconciliation_status || '').toUpperCase()) === -1)) {
      /* A REPORTED TRANSFER IS NOT A CONFIRMED ONE.

         This asked only whether the driver had typed a figure, so a Venmo the
         driver reported and nobody had looked at fell through to RECONCILED —
         the screen said the money was in, on the strength of somebody at a
         driveway saying it had been sent. The ledger was taught this; the
         screen was not. (Codex audit round 5, 5.0H.21.) */
      entry.reason = verified === null || verified === undefined
        ? 'ELECTRONIC AMOUNT NOT VERIFIED'
        : 'REPORTED BY THE DRIVER — NOT YET SEEN IN THE ACCOUNT';
      attentionCents += dueCents;
      /* THE CUSTOMER PAID. Nobody has opened the account and looked. That is a
         job, and it is not the same thing as being owed money. */
      awaitingVerificationCents += dueCents; awaitingVerificationCount += 1;
      needsAction.push(entry);
    } else if (mismatch) {
      entry.reason = dueCents ? 'AMOUNT MISMATCH' : 'AMOUNT DUE UNKNOWN — MONEY TAKEN IN';
      entry.difference_display = dollarStringFromCents((verified || 0) - dueCents);
      attentionCents += Math.abs((verified || 0) - dueCents);
      needsAction.push(entry);
    } else if (PHYSICAL.has(method) && row.custody_state !== 'RECEIVED') {
      /* The customer paid. The money is in a seventeen-year-old's pocket.

         WHAT HE IS CARRYING, NOT WHAT IT WAS WORTH (MB1). This added the amount DUE, while the
         per-driver card added what was COLLECTED — so a $300 payment on a $590 delivery read as
         $590 with the driver here and $300 there, on the same screen, in the same load. The
         counted figure is the money; a delivery nobody counted adds nothing, because HSF has no
         evidence of the amount and saying otherwise accuses him of carrying it. */
      withDriverCents += (verified === null || verified === undefined) ? 0 : Number(verified);
      entry.reason = 'CASH/CHECK STILL WITH THE DRIVER';
      returningWithDriver.push(entry);
    } else {
      reconciledCents += (verified === null || verified === undefined) ? dueCents : verified;
      reconciled.push(entry);
    }
  }

  return ok({
    delivery_date: date || 'ALL',
    /* ---- FOUR DIFFERENT THINGS, NOT ONE NUMBER (5.0H.73) -----------------
     *
     * The owner sent a screenshot of his own MONEY screen. It said:
     *
     *     STILL OUT
     *     $885.00
     *     Everything below needs a decision from you.
     *
     * Both lines were wrong, and the second one irritated him, which is the
     * more useful half of the feedback.
     *
     * The $885 was $590 a customer had paid by Venmo that nobody had checked
     * the account for, plus $295 in cash sitting in a driver's pocket. Not one
     * dollar of it was a customer who owed HSF money. "Still out" says the
     * business is owed money it is not owed.
     *
     * And "needs a decision from you" was said to Lyle, about work that is
     * Bray's under the operating split — verification and custody are back
     * office. Lyle reading that every morning is exactly the routine
     * bookkeeping the split exists to keep off his screen.
     *
     * So the states are counted apart. A screen may then say what is true for
     * whoever is looking at it. */
    money_states: {
      customer_owes_cents: customerOwesCents,
      customer_owes_display: dollarStringFromCents(customerOwesCents),
      customer_owes_count: customerOwesCount,
      awaiting_verification_cents: awaitingVerificationCents,
      awaiting_verification_display: dollarStringFromCents(awaitingVerificationCents),
      awaiting_verification_count: awaitingVerificationCount,
      with_driver_cents: withDriverCents,
      with_driver_display: dollarStringFromCents(withDriverCents),
      with_driver_count: returningWithDriver.length,
      reconciled_count: reconciled.length,
      /* Everything that is not yet settled, however it got there. Kept because
         a total is still useful — it just must not be called money a customer
         owes. */
      back_office_cents: customerOwesCents + awaitingVerificationCents + withDriverCents,
      back_office_display: dollarStringFromCents(
        customerOwesCents + awaitingVerificationCents + withDriverCents),
      owner: 'BRAY',
      basis: 'Verification and custody are back-office work. Only ' +
             'customer_owes is money a customer has not paid.'
    },
    summary: {
      expected_cents: expectedCents, expected_display: dollarStringFromCents(expectedCents),
      reconciled_cents: reconciledCents, reconciled_display: dollarStringFromCents(reconciledCents),
      needs_attention_cents: attentionCents, needs_attention_display: dollarStringFromCents(attentionCents),
      needs_action_count: needsAction.length,
      returning_count: returningWithDriver.length,
      reconciled_count: reconciled.length
    },
    needs_action_now: needsAction,
    returning_with_driver: returningWithDriver,
    reconciled
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const stopId = String(body.route_stop_id || '').trim();
  const action = String(body.action || '').toUpperCase().trim();
  if (!stopId) return badRequest('route_stop_id is required');

  const allowed = ['CASH_RECEIVED', 'ELECTRONIC_VERIFIED', 'UNPAID_RESOLVED', 'AMOUNT_CORRECTED'];
  if (allowed.indexOf(action) === -1) return badRequest('action must be one of ' + allowed.join(', '));

  const current = await db.prepare(`SELECT * FROM payment_status WHERE route_stop_id = ?`).bind(stopId).first();
  const stop = await db.prepare(`SELECT id FROM route_stops WHERE id = ?`).bind(stopId).first();
  if (!stop) return notFound('No such stop');

  /* ONE DELIVERY PAID TWO WAYS (split-pay-1). Each part is checked on its own: I SEE THE PAYMENT checks the Venmo or
     Zelle part (part_id, or the method, or the one still waiting), CASH RECEIVED counts in the cash part. The stop's one
     payment row and the order's one charge line follow the parts (split-pay.mjs). A correction or a write-off of the
     whole delivery goes through the usual path below. */
  if (current && String(current.method || '').toUpperCase() === 'SPLIT' &&
      (action === 'ELECTRONIC_VERIFIED' || action === 'CASH_RECEIVED')) {
    const who = (actor && actor.identity) || 'operator';
    const amt = body.amount_cents === undefined || body.amount_cents === null || body.amount_cents === '' ? null : body.amount_cents;
    if (action === 'ELECTRONIC_VERIFIED' && amt === null) return badRequest('amount_cents is required when verifying an electronic payment');
    const r = action === 'ELECTRONIC_VERIFIED'
      ? await verifySplitPart(db, { stopId, partId: body.part_id || null, method: body.method || null, amountCents: amt, who })
      : await countInSplitCash(db, { stopId, countedCents: amt, who });
    if (!r.ok) {
      const words = { BAD_AMOUNT: 'amount_cents must be a whole number of cents, not negative',
        WHICH_PART: 'This delivery was paid two ways and more than one part is waiting. Say which: part_id or method.',
        NO_ELECTRONIC_PART: 'This delivery was paid two ways and none of it was Venmo or Zelle.',
        NO_CASH_PART: 'This delivery was paid two ways and none of it was cash or a check.' };
      return badRequest(words[r.code] || r.code, { recorded: false, reason: r.code, parts: r.parts || undefined });
    }
    await db.prepare(
      `INSERT INTO reconciliation_events
         (id, route_stop_id, action, from_state, to_state, amount_cents, actor_type, actor_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'OPERATOR', 'operator', ?, ?)`
    ).bind(newId('rec'), stopId, action + ':SPLIT', (current.reconciliation_status || '') + '/' + (current.custody_state || ''),
      (r.all_in ? 'RECONCILED' : 'PENDING') + '/SPLIT', amt === null ? null : Math.round(Number(amt)), body.note || null, nowIso()).run();
    return ok({ route_stop_id: stopId, split: true, part_id: r.part_id || null, method: r.method || null, already: !!r.already,
      all_in: !!r.all_in, reconciliation_status: r.all_in ? 'RECONCILED' : 'PENDING',
      ledger_entry: r.ledger || null, ledger_updated: !!r.ledger, ledger_warning: null });
  }

  const ts = nowIso();
  const fromState = current ? (current.reconciliation_status || '') + '/' + (current.custody_state || '') : 'NONE';
  let toStatus = current ? current.reconciliation_status : 'PENDING';
  /* A write-off is a DECISION, not a payment of zero. Carried down to the
     ledger so the entry stops appearing in the chase queues — otherwise the UI
     says "Written off" and the customer keeps showing up as needing action,
     which is worse than not having the button. (Codex audit round 3.) */
  let writeOff = false;
  let toCustody = current ? current.custody_state : null;
  let amount = current ? current.verified_amount_cents : null;

  /* CASH RECEIVED, FOR HOW MUCH.

     This recorded custody and status and never the figure, so a part payment
     could not be completed through the app: taking the remaining $245 of a $295
     order left `verified_amount_cents` at the original $50 and the customer
     permanently $245 short. An optional amount is accepted and, when given,
     becomes the amount recognised. Without one the behaviour is unchanged.
     (Codex audit round 2, 5.0H.21.) */
  if (action === 'CASH_RECEIVED') {
    toCustody = 'RECEIVED'; toStatus = 'RECONCILED';
    if (body.amount_cents !== undefined && body.amount_cents !== null && body.amount_cents !== '') {
      const given = Math.round(Number(body.amount_cents));
      if (!Number.isFinite(given) || given < 0) {
        return badRequest('amount_cents must be a whole number of cents, not negative');
      }
      amount = given;
    }
  }
  if (action === 'ELECTRONIC_VERIFIED') {
    if (body.amount_cents === undefined || body.amount_cents === null || body.amount_cents === '') {
      return badRequest('amount_cents is required when verifying an electronic payment');
    }
    const given = Math.round(Number(body.amount_cents));
    /* AN AMOUNT NOBODY CHECKED IS NOT EVIDENCE.

       This took whatever arrived. A typo, an empty string coerced by Number, or
       a pasted negative went straight into the ledger as received money — and a
       negative receipt makes every total downstream wrong in a direction nobody
       looks for. (Codex audit round 3, 5.0H.21.) */
    if (!Number.isFinite(given) || given < 0) {
      return badRequest('amount_cents must be a whole number of cents, not negative');
    }
    amount = given;
    toStatus = 'RECONCILED'; toCustody = 'N/A';
  }
  if (action === 'AMOUNT_CORRECTED') {
    if (body.amount_cents === undefined || body.amount_cents === null || body.amount_cents === '') {
      return badRequest('amount_cents is required to correct an amount');
    }
    const given = Math.round(Number(body.amount_cents));
    if (!Number.isFinite(given) || given < 0) {
      return badRequest('amount_cents must be a whole number of cents, not negative');
    }
    amount = given;
    toStatus = 'RECONCILED';
  }
  /* "RESOLVE UNPAID" HAD ONE MEANING AND IT WAS THE WRONG ONE.

     It set the status to RECONCILED with no amount, and the ledger fallback
     below then booked the FULL order value as received. So pressing RESOLVE
     UNPAID on a customer the driver had just reported as not paying recorded
     that they paid in full: the debt erased, the revenue overstated, and
     nothing anywhere saying it happened.

     There are two real outcomes and the app cannot guess which:

       COLLECTED    they paid after being chased — say how much
       WRITTEN_OFF  we are not going to get it — recognise nothing

     Both are recorded explicitly. A bare UNPAID_RESOLVED is refused with a
     sentence naming the choice, rather than silently picking the one that
     flatters the numbers. (Codex audit round 2, 5.0H.21.) */
  if (action === 'UNPAID_RESOLVED') {
    const how = String(body.resolution || '').trim().toUpperCase();
    if (how !== 'COLLECTED' && how !== 'WRITTEN_OFF') {
      return badRequest(
        'Say what actually happened: resolution must be COLLECTED (with ' +
        'amount_cents) if they paid, or WRITTEN_OFF if we are not going to ' +
        'get it. Marking it resolved without saying which recorded it as ' +
        'paid in full.',
        { recorded: false, resolutions: ['COLLECTED', 'WRITTEN_OFF'] });
    }
    if (how === 'COLLECTED') {
      if (body.amount_cents === undefined || body.amount_cents === null || body.amount_cents === '') {
        return badRequest('amount_cents is required when the money was collected',
          { recorded: false });
      }
      const given = Math.round(Number(body.amount_cents));
      if (!Number.isFinite(given) || given < 0) {
        return badRequest('amount_cents must be a whole number of cents, not negative');
      }
      amount = given;
    } else {
      /* Written off recognises nothing. A zero here is a REPORTED zero, which
         the money card now distinguishes from "no figure given" — so the
         customer's balance is not quietly cleared by the absence of a number. */
      amount = 0;
    }
    toStatus = 'RECONCILED';
    writeOff = how === 'WRITTEN_OFF';
  }

  /* A RESOLVED UNPAID MUST STOP SAYING UNPAID.

     The method stayed 'UNPAID' after the Operator recorded a later payment or
     wrote the debt off, so the global MONEY screen kept the customer in NEEDS
     ACTION and the driver card kept showing it as a zero-payment mismatch. The
     Operator settles it; the app keeps asking. What the method becomes is
     stated rather than guessed: a collection is cash unless the caller says
     otherwise, and a write-off is recorded as written off.
     (Codex audit round 4, 5.0H.21.) */
  const resolvedMethod = action === 'UNPAID_RESOLVED'
    ? (writeOff ? 'WRITTEN_OFF' : (body.method || 'CASH'))
    : (body.method || (current ? current.method : null));

  /* AND WHERE THE MONEY IS.

     Recording a later collection set the method to CASH and the status to
     RECONCILED and left custody null — so the same $295 read as reconciled AND
     as still in the driver's pocket, and the global screen filed it under
     RETURNING WITH DRIVER. Nobody could tell whether it had reached the barn,
     and a driver can be asked for it twice.

     The Operator is the one recording this, so the money is with the Operator.
     A write-off has no cash to be anywhere, which is what N/A means here.
     (Codex audit round 5, 5.0H.21.) */
  if (action === 'UNPAID_RESOLVED') {
    toCustody = writeOff ? 'N/A' : 'RECEIVED';
  }

  /* AN OWNER CORRECTION IS NOT UNDONE FROM HERE (money-books-fixes-1, B3).
     MONEY → day → Per driver offered CONFIRM on two 2026-10-03 deliveries the owner had already
     corrected (CORRECT BALANCE: $395 → $355 and $345 → $295), prefilled with the old frozen
     amount. Confirming it posted that amount, the ledger update below ignored ADJUSTED, and the
     line went back to RECEIVED with an UNCLASSIFIED +$40 / +$50: the correction reversed. When the
     ledger line is ADJUSTED, any figure that differs from what it already says was received is
     refused before anything is written, and the answer carries the authoritative amounts. A figure
     that agrees is recorded and the line stays ADJUSTED (below). */
  const ledgerNow = await db.prepare(
    `SELECT id, status, amount_cents, received_cents FROM revenue_entries
      WHERE source_type = 'APP_DELIVERY' AND source_ref = ? AND status <> 'VOID'`
  ).bind('stop:' + stopId).first().catch(() => null);
  if (ledgerNow && ledgerNow.status === 'ADJUSTED') {
    const would = writeOff ? 0
      : (amount !== null && amount !== undefined ? Math.round(Number(amount)) : Number(ledgerNow.amount_cents || 0));
    if (would !== Number(ledgerNow.received_cents || 0)) {
      return fail(409, 'OWNER_ADJUSTED',
        'The owner already corrected this delivery to ' + dollarStringFromCents(ledgerNow.amount_cents || 0) +
        ' (' + dollarStringFromCents(ledgerNow.received_cents || 0) + ' received). Nothing was changed. ' +
        'If the money really is different, correct the revenue line first.',
        { recorded: false, authoritative_amount_cents: Number(ledgerNow.amount_cents || 0),
          authoritative_received_cents: Number(ledgerNow.received_cents || 0) });
    }
  }

  await db.prepare(
    /* 5.0H.13: a tip is recorded here so it can be SHOWN and deliberately kept
       out of every HSF figure. It is the driver's money; the app's job is to
       stop it being counted as HSF revenue by accident. */
    /* 5.0H.72: verified_by / verified_at. A verified amount with nobody's name
       on it cannot be questioned later, and reconciliation is now a named
       person's job. They are written only when an amount is actually
       verified — a row that stays unverified stays unattributed. */
    `INSERT INTO payment_status (route_stop_id, method, verified_amount_cents, reconciliation_status, custody_state, custody_updated_at, tip_cents, updated_at, verified_by, verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(route_stop_id) DO UPDATE SET
       method = COALESCE(excluded.method, payment_status.method),
       verified_amount_cents = excluded.verified_amount_cents,
       reconciliation_status = excluded.reconciliation_status,
       custody_state = excluded.custody_state,
       custody_updated_at = excluded.custody_updated_at,
       tip_cents = excluded.tip_cents,
       updated_at = excluded.updated_at,
       verified_by = excluded.verified_by,
       verified_at = excluded.verified_at`
  /* A RESOLVED UNPAID MUST STOP SAYING UNPAID.

     The method stayed 'UNPAID' after the Operator recorded a later payment or
     wrote the debt off, so the global MONEY screen kept the customer in NEEDS
     ACTION and the driver card kept showing a zero-payment mismatch. The
     Operator settles it, the app keeps asking. What the method becomes is
     stated rather than guessed: a collection is cash unless the caller says
     otherwise, and a write-off is recorded as written off.
     (Codex audit round 4, 5.0H.21.) */
  ).bind(stopId, resolvedMethod, amount, toStatus, toCustody, ts,
    body.tip_cents === undefined || body.tip_cents === null
      ? (current ? Number(current.tip_cents || 0) : 0)
      : Math.max(0, Number(body.tip_cents) || 0),
    ts,
    /* Only an actual verification is attributed. An amount that is still NULL
       has not been checked by anybody, and saying otherwise would be the whole
       failure this column exists to prevent. */
    amount === null || amount === undefined ? (current ? current.verified_by : null)
      : ((actor && actor.identity) || 'operator'),
    amount === null || amount === undefined ? (current ? current.verified_at : null) : ts
  ).run();

  /* THE DRIVER NO LONGER HOLDS IT (CR1). Received by the business means the open
     custody row that said "with the driver" is settled, or the day-after review
     would keep saying he is carrying money this screen says arrived. */
  if (toCustody === 'RECEIVED') {
    /* MB1: and the money is carried forward as cash in the house, so the deposit queue can
       answer "how much is sitting here". Settling used to be the end of the trail. */
    /* B1: a figure the person recording the receipt gave (or the one already verified on the
       payment) is the money in the house, so it carries forward even when the driver typed none. */
    const counted = amount === null || amount === undefined ? null : Math.round(Number(amount));
    await db.batch(receivedCustodyStatements(db,
      { stopId, ts, who: (actor && actor.identity) || 'operator', newId,
        countedCents: counted, instrument: resolvedMethod }));
  }

  /* Append-only: the previous state is preserved as history, not overwritten. */
  await db.prepare(
    `INSERT INTO reconciliation_events
       (id, route_stop_id, action, from_state, to_state, amount_cents, actor_type, actor_id, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'OPERATOR', 'operator', ?, ?)`
  ).bind(newId('rec'), stopId, action, fromState, toStatus + '/' + (toCustody || ''), amount, body.note || null, ts).run();

  /* 5.0H — the Operator's confirmation is what moves money into the ledger.

     A driver reporting "Venmo" at the door is a claim, not a receipt, so the
     ledger entry created at COMPLETE sits in AWAITING_CONFIRMATION. This is the
     moment Harlan says he has actually seen it, and only now does the amount
     count as received. Keyed on the stop and written with an upsert, so
     confirming twice reconciles once. */
  let ledger = null;
  let ledgerError = null;
  try {
    const entry = await db.prepare(
      `SELECT * FROM revenue_entries WHERE source_type = 'APP_DELIVERY' AND source_ref = ?`
    ).bind('stop:' + stopId).first();

    if (entry) {
      /* What actually arrived: the verified figure when there is one, otherwise
         the amount that was due. Never more than was recognised. */
      const receivedCents = (amount !== null && amount !== undefined)
        ? Math.round(Number(amount))
        : entry.amount_cents;

      /* A WRITE-OFF IS SETTLED, NOT UNPAID.

         Passing a zero through `statusFor` produced UNPAID or
         AWAITING_CONFIRMATION, so the customer stayed in every chase queue
         after the Operator had explicitly decided to stop chasing them. The
         delivery still happened and the revenue was still earned — this is a
         bad debt, so the amount stays and the receipt is zero — but the
         DECISION has been made, and ADJUSTED with a classified difference is
         how this ledger says that. */
      /* A $0 / COMPLIMENTARY delivery stays NO_PAYMENT_DUE whatever is confirmed about it (production 2026-10-22). */
      const nothingDue = String(entry.charge_kind || '').toUpperCase() === 'COMPLIMENTARY' ||
        (entry.status === 'NO_PAYMENT_DUE' && !(Number(receivedCents) > 0));
      const nextStatus = nothingDue && !writeOff ? 'NO_PAYMENT_DUE'
        : writeOff || entry.status === 'ADJUSTED'
        ? 'ADJUSTED'
        : (toStatus === 'RECONCILED'
            ? statusFor(entry.amount_cents, receivedCents, { reportedMethod: entry.payment_method })
            : entry.status);

      if (entry.status !== nextStatus || entry.received_cents !== receivedCents) {
        /* The difference is recorded HERE too, not only in the delivery helper.
           An overpayment is normally confirmed on this screen, so leaving it to
           the other writer meant the one path that actually sees extra money
           was the one that did not record it. */
        const diffCents = receivedCents - Number(entry.amount_cents || 0);
        await db.prepare(
          `UPDATE revenue_entries
              SET received_cents = ?, status = ?,
                  difference_cents = ?,
                  difference_class = CASE
                    WHEN ? = 1 THEN 'OTHER'
                    WHEN ? > 0 THEN COALESCE(difference_class, 'UNCLASSIFIED')
                    ELSE difference_class END,
                  updated_at = ?,
                  note = COALESCE(note, '') || ?
            WHERE id = ?`
        ).bind(receivedCents, nextStatus, diffCents,
          writeOff ? 1 : 0, diffCents, ts,
          writeOff
            ? '\nWritten off by ' + ((actor && actor.identity) || 'operator') +
              ' — the delivery happened, the money did not arrive, and we are ' +
              'not chasing it.'
            : '\nConfirmed by ' + ((actor && actor.identity) || 'operator') + ' via ' + action + '.',
          entry.id).run();
      }
      ledger = { id: entry.id, status: nextStatus, received_cents: receivedCents };

      /* The obligation to check this payment is discharged by the confirmation
         itself, not by anyone ticking it off a list. */
      await discharge(db, {
        type: 'VERIFY_PAYMENT', entityType: 'revenue_entry', entityId: entry.id,
        by: (actor && actor.identity) || 'operator', evidence: 'money:' + action
      });
    } else {
      /* NO LEDGER ROW IS ALSO A MIRROR FAILURE.

         Only a thrown error was treated as one. A completed stop with no
         APP_DELIVERY line — a legacy delivery, or one whose write failed
         earlier — reconciled quietly and the season's totals simply never
         learned about it. `ledger_updated: false` with no explanation reads
         exactly like success to the screen. */
      ledgerError = 'this delivery has no line in the revenue ledger, so there ' +
        'was nothing to update';
    }
  } catch (e) {
    /* Reconciliation of the stop is the record of truth; the ledger mirrors it.
       A failure here must not undo the reconciliation the operator just did.

       BUT IT MUST NOT BE SILENT EITHER (5.0H.21).

       This swallowed the error and returned 200 with `ledger_entry: null`, and
       the screen said "Recorded". So the stop could read reconciled while the
       revenue ledger — the thing the season's numbers are added up from — never
       moved, and nobody would find out until the two were compared by hand
       months later. The reconciliation stands, and the response says plainly
       that the ledger did not follow it. */
    ledgerError = String((e && e.message) || e);
  }

  /* SETTLING THE MONEY CLOSES THE PROBLEM ABOUT THE MONEY.

     A driver reporting UNPAID opens a CRITICAL exception. Recording the later
     payment, or writing the debt off, left that exception open — so the
     Operator's problems screen kept showing a delivery they had just dealt
     with, and the only way to clear it was to remember to go and tick it off
     somewhere else. A problem is discharged by the thing that solves it, not by
     somebody tidying a list. (Codex audit round 4, 5.0H.21.) */
  if (action === 'UNPAID_RESOLVED' || action === 'CASH_RECEIVED' ||
      action === 'ELECTRONIC_VERIFIED') {
    try {
      await db.prepare(
        `UPDATE exceptions
            SET resolved = 1, resolved_at = ?, resolved_by = 'operator',
                resolution_note = ?
          WHERE route_stop_id = ? AND resolved = 0
            AND type IN ('UNPAID', 'PAYMENT_UNVERIFIED', 'PAYMENT_MISMATCH')`
      ).bind(ts, 'Settled on the money screen via ' + action + '.', stopId).run();
    } catch { /* the money is recorded either way; a stale problem is not worth failing on */ }
  }

  await audit(db, {
    actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator', action: 'MONEY_' + action,
    entityType: 'route_stop', entityId: stopId, before: { from: fromState },
    after: { status: toStatus, custody: toCustody, amount, ledger }
  });

  return ok({
    route_stop_id: stopId, reconciliation_status: toStatus, custody_state: toCustody,
    ledger_entry: ledger,
    ledger_updated: !!ledger,
    ledger_warning: ledgerError
      ? 'This stop is reconciled, but the revenue ledger did not update. The ' +
        'money screens and the season totals will disagree until somebody ' +
        'looks. Tell whoever keeps the books. (' + ledgerError + ')'
      : null
  });
});
