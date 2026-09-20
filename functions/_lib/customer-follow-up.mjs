/* THE DAY AFTER: DID THE WOOD ARRIVE ALRIGHT? (P5A, 2026-09-20)
 *
 * THE ASK. For every delivery that actually happened, the next day HSF should put a
 * copy-ready follow-up in front of whoever is running the business, so a customer hears from a
 * person rather than from nobody.
 *
 * WHAT THIS IS NOT. It is not the Google review ask. That one lives in `review-request.mjs`,
 * has its own eligibility rules, and is deliberately neutral about how somebody felt. This is
 * the plainer thing that comes first: a short message asking whether the delivery was alright.
 * Keeping them separate matters — a customer who had a problem should hear "is everything
 * okay?" and must not be handed a review link in the same breath.
 *
 * WHAT IT NEVER DOES. It does not send. HSF has never sent a customer message on its own and
 * this does not start. It prepares the words; Bray or Lyle send them from their own phone and
 * say so afterwards, and only that confirmation records FOLLOW_UP_SENT.
 *
 * WHY IT EXPIRES, AND WHY THAT IS NOT LAZINESS. P1's report was stale customer-message tasks
 * sitting in the list for ever. A follow-up about a delivery three weeks ago is not a task
 * anybody is going to do, and pretending otherwise is what makes a list stop being believed.
 * So the window is finite and explicit: past it, the obligation closes itself and says why.
 *
 * NO NEW TABLE, NO NEW COLUMN. The send and the outcome are both `communication_events` rows,
 * which is already the one place HSF records "this customer was told something". A problem
 * raises an ISSUE, which is already how HSF says "somebody needs to fix this" — rather than a
 * second, parallel idea of trouble that no other screen would know about.
 */
import { deliveredBy, BASIS } from './delivered-by.mjs';

/* Sent by a person, confirmed by a person. */
export const FOLLOW_UP_SENT = 'FOLLOW_UP_SENT';

/* WHAT CAME BACK. Three outcomes, because those are the three things that actually happen, and
   the difference between them changes what HSF does next. */
export const OUTCOMES = {
  ALL_GOOD: 'FOLLOW_UP_ALL_GOOD',     // they answered and it was fine
  PROBLEM: 'FOLLOW_UP_PROBLEM',       // they answered and something is wrong -> an ISSUE
  NO_REPLY: 'FOLLOW_UP_NO_REPLY'      // they never answered, which is normal and not a failure
};
const OUTCOME_TYPES = Object.values(OUTCOMES);

/* A follow-up is worth doing for about a fortnight. After that the moment has passed. */
export const WINDOW_DAYS = 14;

const dayNumber = (isoDate) => Math.floor(Date.parse(String(isoDate) + 'T00:00:00.000Z') / 86400000);
const firstName = (full) => String(full || '').trim().split(/\s+/)[0] || null;

/* THE WORDS.
 *
 * Short, because it is read on a phone and answered on a phone. It names the driver only when
 * the app actually saw that person deliver it — an ASSIGNED_ONLY guess put into a customer's
 * message is HSF telling somebody something it does not know. And it asks one question, so
 * there is one thing to answer. */
export function followUpText({ order, deliveredByName = null, senderName = 'Bray' } = {}) {
  const who = firstName(order && order.customer_name);
  const hi = who ? 'Hi ' + who + ', ' : 'Hi, ';
  const dropped = deliveredByName
    ? firstName(deliveredByName) + ' dropped your firewood off yesterday'
    : 'we delivered your firewood yesterday';
  return hi + 'this is High School Firewood. ' + dropped + ' — I just wanted to check ' +
    'everything was alright with it and that it ended up where you wanted it.\n\n' +
    'If anything is not right, tell me and we will come fix it.\n— ' + senderName;
}

/* WHY A PARTICULAR ORDER IS OR IS NOT WORTH FOLLOWING UP ON.
 *
 * Every test is about the delivery, the clock, or what HSF has already said. None of them is
 * about the customer. */
export async function followUpFor(db, order, { today, senderName = 'Bray' } = {}) {
  if (!order || !order.id) return null;
  const blockers = [];

  if (String(order.order_status || '').toUpperCase() !== 'COMPLETED') blockers.push('NOT_DELIVERED_YET');
  if (order.archived_at) blockers.push('ARCHIVED');

  const attribution = await deliveredBy(db, order.id).catch(() => null);
  const deliveredDate = (attribution && attribution.route_date) || order.planned_date || order.requested_date;

  /* NOT BEFORE THE DAY IS OVER. Texting somebody "how was yesterday" on the same afternoon the
     driver was in their driveway reads as a form letter, because it is one. */
  if (today && deliveredDate) {
    const age = dayNumber(today) - dayNumber(deliveredDate);
    if (age < 1) blockers.push('TOO_SOON');
    else if (age > WINDOW_DAYS) blockers.push('TOO_LATE');
  }

  const sent = await db.prepare(
    `SELECT id, occurred_at FROM communication_events
      WHERE order_id = ? AND type = ? AND status = 'SENT'
      ORDER BY occurred_at DESC LIMIT 1`).bind(order.id, FOLLOW_UP_SENT).first().catch(() => null);
  if (sent) blockers.push('ALREADY_SENT');

  /* Somebody is already fixing something for this customer. They do not also need to be asked
     whether everything was fine. */
  const openRecovery = await db.prepare(
    `SELECT id FROM service_recovery
      WHERE original_order_id = ? AND status NOT IN ('FULFILLED', 'CANCELED', 'RESOLVED')
      LIMIT 1`).bind(order.id).first().catch(() => null);
  if (openRecovery) blockers.push('OPEN_SERVICE_ISSUE');

  const outcome = await db.prepare(
    `SELECT type, occurred_at FROM communication_events
      WHERE order_id = ? AND type IN (${OUTCOME_TYPES.map(() => '?').join(',')})
      ORDER BY occurred_at DESC LIMIT 1`)
    .bind(order.id, ...OUTCOME_TYPES).first().catch(() => null);

  /* The driver's name goes in the message only when the app saw them deliver it. */
  const namedDriver = attribution && attribution.basis === BASIS.CONFIRMED
    ? attribution.driver_name : null;

  return {
    order_id: order.id,
    eligible: blockers.length === 0,
    blockers,
    delivered_date: deliveredDate || null,
    delivered_by: attribution || null,
    text: followUpText({ order, deliveredByName: namedDriver, senderName }),
    sent_at: sent ? sent.occurred_at : null,
    outcome: outcome ? outcome.type : null,
    outcome_at: outcome ? outcome.occurred_at : null,
    /* Said on the object, so the next person to read this code does not have to infer it. */
    policy: 'Prepared for every delivery the same way and never sent by HSF. It is not the ' +
      'review ask: a customer with a problem is asked about the problem, not for a review.'
  };
}

/* EVERY DELIVERY THAT IS OWED ONE, oldest first — because the oldest is the one closest to
   being too late to bother with. */
export async function followUpsDue(db, { today, limit = 50 } = {}) {
  if (!today) return [];
  const { results = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.phone, o.order_status, o.archived_at,
            o.planned_date, o.requested_date
       FROM orders o
      WHERE o.order_status = 'COMPLETED'
        AND o.archived_at IS NULL
        AND COALESCE(o.planned_date, o.requested_date) <= ?
        AND COALESCE(o.planned_date, o.requested_date) >= ?
        AND NOT EXISTS (SELECT 1 FROM communication_events c
                         WHERE c.order_id = o.id AND c.type = ? AND c.status = 'SENT')
      ORDER BY COALESCE(o.planned_date, o.requested_date) ASC
      LIMIT ?`
  /* DELIBERATELY WIDER THAN THE RULE. This query only narrows the rows worth looking at; the
     dates on the ORDER and the date the wood actually went out are not always the same, and
     `followUpFor` decides from the route the delivery was recorded on. A prefilter that was
     exactly the rule would silently drop the cases where the two disagree. */
  ).bind(today, isoDaysBefore(today, WINDOW_DAYS + 3), FOLLOW_UP_SENT, limit).all().catch(() => ({ results: [] }));

  const out = [];
  for (const row of results) {
    const f = await followUpFor(db, row, { today });
    if (f && f.eligible) out.push({ ...f, customer_name: row.customer_name, phone: row.phone });
  }
  return out;
}

/* FOLLOW-UPS THAT NO LONGER NEED DOING.
 *
 * The exact complement of `followUpsDue`, and it has to be exact. An obligation that is raised
 * by one rule and closed by a DIFFERENT, narrower rule is how a task ends up stuck in the list
 * for ever: it stops being raised, and nothing ever closes the one already there.
 *
 * So this asks the obligation table itself which follow-ups are open, and closes every one that
 * is not in today's due list — whether it was sent, went past the window, was archived, or a
 * service issue took it over. Whatever reason a follow-up stops being due, it also stops being
 * asked for. This is the other half of P1's report: raising tasks is easy, and a list nobody
 * trusts is what you get when nothing ever closes.
 */
export async function followUpsSettled(db, { today, dueOrderIds = [] } = {}) {
  const due = new Set(dueOrderIds);
  const { results = [] } = await db.prepare(
    `SELECT entity_id FROM operator_obligations
      WHERE type = 'CUSTOMER_FOLLOW_UP' AND completed_at IS NULL`
  ).all().catch(() => ({ results: [] }));
  return results.map((r) => r.entity_id).filter((id) => id && !due.has(id));
}

export function isoDaysBefore(isoDate, days) {
  const d = new Date(String(isoDate) + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/* The words on the card. The customer's name is the point — "follow up with Jeffrey" is a
   thing a person can do; "CUSTOMER_FOLLOW_UP" is not. */
export function followUpTitle(customerName) {
  const who = firstName(customerName);
  return who ? 'Check in with ' + who + ' about yesterday' : 'Check in about yesterday’s delivery';
}

export function outcomeWords(type) {
  if (type === OUTCOMES.ALL_GOOD) return 'They said it was fine.';
  if (type === OUTCOMES.PROBLEM) return 'They reported a problem.';
  if (type === OUTCOMES.NO_REPLY) return 'No reply — which is normal.';
  return null;
}
