/* /api/operator/money-truth — the back office's money truth (5.0H.82). Bray's,
   not Lyle's: nothing here reaches the planning workflow.

     GET  ?from=YYYY-MM-DD      converge the ledger (cheap, idempotent), then say
                                what still needs a person: payments to verify,
                                historical deliveries to confirm, tracker rows not
                                synced, data questions.
     POST { action: 'CONVERGE' }
     POST { action: 'VERIFY_PAYMENT', order_id, paid_cents, method, tip_cents,
            payment_date, source, reason }
     POST { action: 'LINK_ENTRY', entry_id, order_ids, reason }
     POST { action: 'TRACKER_PREVIEW', from, rows: [...] | unavailable: true }
                                DRY RUN. Computes the rows Revenue Track v2 should
                                hold and records the intent. Never writes the sheet. */

import { handler, ok, badRequest, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import {
  convergeLedger, moneyNeeds, recordPaymentTruth, linkLedgerEntry,
  trackerIntents, planTracker, recordSyncIntent, TRACKER_SYSTEM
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
    await recordSyncIntent(db, result.plan, { available });
    return ok({ system: TRACKER_SYSTEM, dry_run: true, wrote_external: false, available, from, ...result,
      note: available
        ? 'Dry run. Nothing was written to the tracker. Each row is keyed by its HSF source key.'
        : 'The tracker was unavailable. HSF Money is unaffected; the rows are recorded as pending.' });
  }

  return badRequest('Unknown action', { actions: ['CONVERGE', 'VERIFY_PAYMENT', 'LINK_ENTRY', 'TRACKER_PREVIEW'] });
});
