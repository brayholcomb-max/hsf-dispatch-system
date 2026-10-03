/* /api/operator/day-review — how did we do yesterday? (P1, 2026-09-20)
 *
 *   GET                      → every finished delivery day still owed a review, oldest first,
 *                              plus the full review for the one to do next
 *   GET ?date=YYYY-MM-DD     → the review for that day, settled or not
 *   POST { date, note? }     → confirm the settlement for that day
 *
 * WHAT THIS ENDPOINT WILL NOT DO. It does not pay anybody, does not mark a payment verified, does
 * not text a customer and does not change what a delivery was worth. Confirming a settlement says
 * one thing only: a person has looked at this day and is satisfied it is reconciled. Every actual
 * money write still happens through the screens that own it — MONEY for payments, the back office
 * for wages — which is why confirming twice cannot double-pay anybody: there is nothing here to
 * double.
 *
 * See `_lib/day-review.mjs` for how the day is derived and why it is derived rather than
 * scheduled.
 */
import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { dayReview, daysNeedingReview, confirmSettlement } from '../../_lib/day-review.mjs';
import { dayMoney } from '../../_lib/day-money.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');

  if (date) {
    if (!DATE.test(date)) return badRequest('date=YYYY-MM-DD');
    return ok({ review: await dayReview(db, date) });
  }

  /* OLDEST FIRST, DELIBERATELY. Two missed Saturdays are not a pile to dismiss; they are a queue,
     and the older one is the one whose money is hardest to reconstruct. */
  const owed = await daysNeedingReview(db);
  return ok({
    days_needing_review: owed,
    count: owed.length,
    review: owed.length ? await dayReview(db, owed[0].date) : null
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || '');
  if (!DATE.test(date)) return badRequest('date=YYYY-MM-DD is required');

  /* A day nobody has delivered is not a day to settle. Guarding here keeps a typo from creating a
     completed obligation for a date that never existed. */
  const review = await dayReview(db, date);
  if (!review.settled && !review.deliveries.completed) {
    return badRequest('There are no completed deliveries on ' + date + ' to settle.');
  }

  /* THE CONFIRM NAMES WHAT THE DAY CLOSES WITH (OS1, owner decision): a day may close with a
     customer balance still owed, and when it does the balance is named on the record. The server
     stays permissive; the day card offers CLOSE only once the money is back and drivers are paid. */
  const closeout = (await dayMoney(db, date).catch(() => null) || {}).closeout || null;
  const closingWith = closeout && closeout.customer_unpaid.customers.length
    ? closeout.customer_unpaid.customers.map((c) => ({ order_id: c.order_id, name: c.name, cents: c.cents }))
    : null;
  /* AND ANY CUSTOM COUNT FAR FROM ITS ESTIMATE THAT NOBODY HAS REVIEWED (LD-3): permissive like
     the balance above — the flag decides nothing — but the close records it by name, and its
     TODAY card stays open until Lyle resolves it. */
  const unreviewed = review.settled ? [] : (review.unreviewed_custom_counts || []);
  const result = await confirmSettlement(db, date, {
    by: (actor && actor.identity) || 'operator',
    note: body.note ? String(body.note).slice(0, 500) : null,
    closingWith,
    unreviewedCounts: unreviewed.length ? unreviewed : null
  });
  return ok({ ...result, closing_with: closingWith, unreviewed_custom_counts: unreviewed, closeout,
    review: await dayReview(db, date) });
});
