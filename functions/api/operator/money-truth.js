/* /api/operator/money-truth — the back office's money truth (5.0H.82). Bray's,
   not Lyle's: nothing here reaches the planning workflow.

     GET  ?from=YYYY-MM-DD      say what still needs a person: payments to verify,
                                historical deliveries to confirm, data questions.
                                READS ONLY (ops-fixes-1): it used to converge the ledger
                                first, which made a read write. `converged` keeps its
                                shape and is always empty here.
     POST { action: 'CONVERGE' } book the one charge a completed delivery is missing
                                (cheap, idempotent). The Operator sends it before the
                                read; FINISH DAY, past-delivery, manual-day and every
                                TODAY load converge too.
     POST { action: 'VERIFY_PAYMENT', order_id, paid_cents, method, tip_cents,
            payment_date, source, reason }
     POST { action: 'LINK_ENTRY', entry_id, order_ids, reason }
     POST { action: 'CASH_NOT_BANKED', route_stop_id, where: 'HOUSE' | 'BANKED', deposited_on }
     POST { action: 'LABOR_END', route_id, answer: 'RETURNED' | 'NO_RETURN', return_time: 'HH:MM', note }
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
import { cashNotBanked, settleCashNotBanked, laborEndUnknown, recordLaborEnd } from '../../_lib/money-evidence.mjs';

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
  NO_SUCH_ORDER: 'One of those orders does not exist.',
  OWNER_ADJUSTED: 'The owner already corrected this delivery\u2019s balance. Nothing was changed. If the money ' +
    'really is different, correct the revenue line first.',
  SPLIT_WHICH_PART: 'This delivery was paid two ways. Pick the way this money came (Venmo, Zelle, or cash) and type that part.',
  NO_ELECTRONIC_PART: 'This delivery was paid two ways and none of it was Venmo or Zelle. Pick cash.',
  NO_CASH_PART: 'This delivery was paid two ways and none of it was cash or a check. Pick Venmo or Zelle.',
  STOP_REQUIRED: 'Which delivery is this cash from?',
  WHERE_REQUIRED: 'Say where the cash is: in the house, or banked.',
  DEPOSIT_DATE_REQUIRED: 'Say the day it was banked.',
  DEPOSIT_DATE_OUT_OF_RANGE: 'The bank day has to be on or after the delivery and not in the future.',
  NOT_OPEN: 'That is no longer waiting on you. Nothing was changed.',
  ROUTE_REQUIRED: 'Which day and driver is this?',
  ANSWER_REQUIRED: 'Say whether he drove back to the barn or went home.',
  RETURN_TIME_REQUIRED: 'Say what time he got back to the barn, like 15:20.',
  RETURN_TIME_OUT_OF_RANGE: 'That time is not after he finished the day (or is more than four hours after it).'
};

/* THE TWO OPEN-ITEM KINDS (money-books-fixes-1): cash counted and not banked, and a day that ended at
   the customer with no return. Read only here, for Bray's list; TODAY's load is unchanged. */
async function openItems(db) {
  const quiet = (p) => p.catch(() => null);
  const [cash, labor] = await Promise.all([quiet(cashNotBanked(db)), quiet(laborEndUnknown(db))]);
  return {
    cash_not_banked: cash || [],
    labor_evidence: labor || [],
    open_items_unreadable: cash === null || labor === null
  };
}

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const from = DATE.test(url.searchParams.get('from') || '') ? url.searchParams.get('from') : '2026-01-01';
  /* Reading never writes. The shape stays: nothing was converged by this read. */
  const converged = { created: [], keyed: [], questions: [] };
  const [needs, items] = await Promise.all([
    moneyNeeds(db, { today: businessToday(), trackerFrom: from }), openItems(db)]);
  return ok({ owner: 'BRAY', converged, ...needs, ...items,
    counts: { ...needs.counts, cash_not_banked: items.cash_not_banked.length,
      labor_time_needs_evidence: items.labor_evidence.length },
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

  if (action === 'CASH_NOT_BANKED') {
    const r = await settleCashNotBanked(db, { stopId: String(body.route_stop_id || '').trim(),
      where: body.where, depositedOn: body.deposited_on ? String(body.deposited_on).trim() : null, who });
    return r.ok ? ok(r) : badRequest(WORDS[r.code] || r.code, { recorded: false, reason: r.code });
  }

  if (action === 'LABOR_END') {
    const r = await recordLaborEnd(db, { routeId: String(body.route_id || '').trim(), answer: body.answer,
      returnTime: body.return_time ? String(body.return_time).trim() : null,
      note: body.note ? String(body.note) : null, who });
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

  return badRequest('Unknown action', { actions: ['CONVERGE', 'VERIFY_PAYMENT', 'LINK_ENTRY', 'TRACKER_PREVIEW',
    'CASH_NOT_BANKED', 'LABOR_END'] });
});
