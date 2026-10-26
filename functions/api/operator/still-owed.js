/* /api/operator/still-owed — WHO STILL OWES HSF (money-texts-1, owner 2026-10-25: "never forget who owes us").
 *
 *   GET   every completed delivery where what was received is less than what was due (not paid, short, an amount
 *         nobody recorded), oldest first: the customer, the amount, days since delivery, the last money text sent and
 *         the next one, ready to send (the same queue rows as Customer messages, so TEXT / COPY / I SENT IT work the
 *         same way). Also the money texts due now that are not about a debt (the thank-you once paid, the review link).
 *
 * Read-only. I SENT IT is recorded by POST /api/operator/messages-due with the text's *_SENT type. A payment is
 * recorded on MONEY (VERIFY_PAYMENT / MARK PAID), never here. */
import { quietOptions } from '../../_lib/quiet-hours.mjs';
import { handler, ok, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { coalescingDb } from '../../_lib/d1-coalesce.mjs';
import { moneyQueue } from '../../_lib/message-queue.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, actor, db: rawDb } = await requireOperator(context);
  if (denied) return denied;
  const db = coalescingDb(rawDb);
  const url = new URL(context.request.url);
  const a = url.searchParams.get('as_of');
  const asOf = a && testControlsEnabled(context.env) && /^\d{4}-\d{2}-\d{2}$/.test(a) ? a : null;
  const q = await moneyQueue(db, actor, { today: asOf, ...quietOptions(context.env, context.request) });
  const byRevenue = new Map(q.items.filter((i) => i.revenue_id).map((i) => [i.revenue_id, i]));
  const owed = q.money.owed.map((o) => ({ ...o, next_item: byRevenue.get(o.revenue_id) || null }));
  const owedIds = new Set(owed.map((o) => o.revenue_id));
  return ok({
    today: q.today,
    owed,
    totals: q.money.totals,
    /* Texts due that are not a debt: "Got it, thank you" and the review link. */
    other_texts: q.items.filter((i) => !(i.revenue_id && owedIds.has(i.revenue_id))),
    sending: 'HSF sends nothing. TEXT or COPY, send it from your phone, then I SENT IT.'
  });
});
