/* /api/operator/money-truth — the back office's money truth (5.0H.82). Bray's,
   not Lyle's: nothing here reaches the planning workflow.

     GET  ?from=YYYY-MM-DD      converge the ledger (cheap, idempotent), then say
                                what still needs a person: payments to verify,
                                historical deliveries to confirm, data questions.
     POST { action: 'CONVERGE' }
     POST { action: 'VERIFY_PAYMENT', order_id, paid_cents, method, tip_cents,
            payment_date, source, reason }
     POST { action: 'LINK_ENTRY', entry_id, order_ids, reason }
     POST { action: 'TRACKER_PREVIEW', from, rows: [...] | unavailable: true }
                                A HELPER. Compares HSF truth with the Revenue Track
                                rows it is given and answers with plain ADD /
                                CORRECT / ASK lines. Writes nothing anywhere. */

import { handler, ok, badRequest, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import {
  convergeLedger, moneyNeeds, recordPaymentTruth, linkLedgerEntry,
  trackerIntents, planTracker, trackerLines, TRACKER_SYSTEM
} from '../../_lib/money-truth.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WORDS = {
  ORDER_REQUIRED: 'Which order was this payment for?',
  BAD_AMOUNT: 'Say the amount actually received, in whole cents, not negative.',
  SOURCE_REQUIRED: 'Say how the payment was verified (for example VENMO_ACCOUNT, CASH_COUNTED, CHECK_DEPOSITED).',
  BAD_PAYMENT_DATE: 'The payment date must be YYYY-MM-DD.',
  NO_CHARGE: 'That order has no charge in HSF Money yet. Confirm the delivery first.',
  CHANGED_UNDERNEATH: 'That money line changed while this was being saved. Nothing was written; look again.',
  ENTRY_AND_ORDERS_REQUIRED: 'Say which money line and which orders it covers.',
  REASON_REQUIRED: 'Say why this money line covers those orders.',
  NO_SUCH_ENTRY: 'No such money line.',
  ENTRY_ALREADY_BELONGS_TO_AN_ORDER: 'That money line already belongs to one order.',
  ENTRY_ALREADY_LINKED: 'That money line already covers other orders. Nothing was changed.',
  NO_SUCH_ORDER: 'One of those orders does not exist.'
};

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const from = DATE.test(url.searchParams.get('from') || '') ? url.searchParams.get('from') : '2026-01-01';
  const converged = await convergeLedger(db, { actor: 'SYSTEM:money-truth' });
  const needs = await moneyNeeds(db, { today: businessToday(), trackerFrom: from });
  return ok({ owner: 'BRAY', converged, ...needs,
    note: 'Delivery completion and payment are separate. Expected is not received.' });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const action = String(body.action || '').toUpperCase();
  const who = (actor && actor.identity) || 'OPERATOR';

  if (action === 'CONVERGE') {
    return ok(await convergeLedger(db, { actor: 'SYSTEM:money-truth' }));
  }

  if (action === 'VERIFY_PAYMENT') {
    const r = await recordPaymentTruth(db, {
      orderId: String(body.order_id || '').trim(), paidCents: body.paid_cents,
      method: body.method || null, source: body.source ? String(body.source) : '',
      paymentDate: body.payment_date || null, tipCents: body.tip_cents || 0,
      actor: who, reason: body.reason ? String(body.reason) : null
    });
    return r.ok ? ok(r) : badRequest(WORDS[r.code] || r.code, { recorded: false, reason: r.code });
  }

  if (action === 'LINK_ENTRY') {
    const r = await linkLedgerEntry(db, { entryId: String(body.entry_id || '').trim(),
      orderIds: body.order_ids, actor: who, reason: body.reason ? String(body.reason) : '' });
    return r.ok ? ok(r) : badRequest(WORDS[r.code] || r.code, { recorded: false, reason: r.code });
  }

  if (action === 'TRACKER_PREVIEW') {
    const from = DATE.test(body.from || '') ? body.from : '2026-08-01';
    const available = body.unavailable !== true && Array.isArray(body.rows);
    const intents = await trackerIntents(db, { from, today: businessToday() });
    const result = available
      ? planTracker(intents, body.rows, { fallbackYear: from.slice(0, 4), from })
      : { plan: intents.map((i) => ({ action: 'UNAVAILABLE', source_key: i.source_key, order_id: i.order_id,
            business_date: i.business_date, name: i.name, order_text: i.order_text, due_cents: i.due_cents,
            paid_cents: i.paid_cents, payment_status: i.payment_status, complimentary: i.complimentary,
            existing_tracker_row: null, matched_by: null,
            issues: ['the tracker could not be read, so nothing was compared'], would_write: null })),
          tracker_only: [], counts: { UNAVAILABLE: intents.length } };
    /* A HELPER, NOT A SYNC (5.0H.84). Revenue Track v2 is the owner's informal,
       human-maintained sheet. HSF reads what it is given and answers with plain
       lines in the sheet's own style (ADD / CORRECT / ASK) for a person to copy.
       It records no sync state, proposes no hidden key column, and writes
       nothing anywhere: not the sheet, not the database. */
    return ok({ system: TRACKER_SYSTEM, dry_run: true, wrote_external: false, available, from, ...result,
      lines: available ? trackerLines(result.plan) : { add: [], correct: [], ask: [] },
      note: available
        ? 'Lines to copy into Revenue Track by hand, if you want them. Nothing was written.'
        : 'The tracker rows were not provided, so nothing was compared. HSF Money is unaffected.' });
  }

  return badRequest('Unknown action', { actions: ['CONVERGE', 'VERIFY_PAYMENT', 'LINK_ENTRY', 'TRACKER_PREVIEW'] });
});
