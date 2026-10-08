/* ONE CUSTOMER, ONE CONCERN (CL1, 2026-09-22).
 *
 * TODAY collapsed cards by TYPE — reviews into a queue, money into one money card — and never by
 * CUSTOMER. So one unhappy customer reliably produced three to five cards, split across two
 * people's screens by ownership, with nothing linking them:
 *
 *   they complained at the door        PROBLEM_COMPLAINT      (Lyle)
 *   they are owed a make-good          SERVICE_RECOVERY_DUE   (Lyle)
 *   they left two stars                REVIEW_SERVICE_FOLLOW_UP (Lyle)
 *   they are due a next-day check-in   CUSTOMER_FOLLOW_UP_DUE (Bray)  + the queue card (Lyle)
 *
 * A person reading that screen cannot tell it is one customer. This file decides, for one order,
 * what the CURRENT actionable concern is — the one thing to do next about that customer — and
 * TODAY shows that, once.
 *
 * THE ORDER IS THE BUSINESS'S, NOT THE CODE'S:
 *
 *   1 SERVICE_RECOVERY   HSF owes them something. Everything else about that customer waits.
 *   2 CUSTOMER_UPDATE    The day is running outside what they were promised and nobody has told
 *                        them. This is time-critical in a way nothing below it is.
 *   3 DELIVERY_ISSUE     Something went wrong at the door that a person still has to settle.
 *   4 FOLLOW_UP          The next-day check-in.
 *   5 REVIEW_REQUEST     Routine, never urgent, and never the reason a screen goes red.
 *
 * WHAT THIS DELIBERATELY DOES NOT TOUCH: money. A customer who owes $295 and also needs a text
 * has two genuinely different problems, and hiding the money behind the customer card would lose
 * a fact rather than a duplicate. Consolidation removes duplication, never information.
 *
 * It also decides nothing about eligibility. Whether a follow-up is owed, whether a review may be
 * asked for, whether a make-good is outstanding — those answers already live in
 * customer-follow-up.mjs, review-request.mjs and service-recovery-close.mjs, and this file ranks
 * what they return. A second opinion about who is owed a check-in is how two screens start
 * disagreeing. */

export const CONCERNS = {
  SERVICE_RECOVERY: 'SERVICE_RECOVERY',
  CUSTOMER_UPDATE: 'CUSTOMER_UPDATE',
  DELIVERY_ISSUE: 'DELIVERY_ISSUE',
  FOLLOW_UP: 'FOLLOW_UP',
  REVIEW_REQUEST: 'REVIEW_REQUEST'
};

/* Lower is more important. */
export const CONCERN_RANK = {
  SERVICE_RECOVERY: 1,
  CUSTOMER_UPDATE: 2,
  DELIVERY_ISSUE: 3,
  FOLLOW_UP: 4,
  REVIEW_REQUEST: 5
};

/* The card types each concern owns. A card type is claimed by exactly one concern: two concerns
   claiming the same card is how a "collapse" starts hiding things. */
export const CARD_CONCERN = {
  SERVICE_RECOVERY_DUE: CONCERNS.SERVICE_RECOVERY,
  CUSTOMER_ISSUE: CONCERNS.SERVICE_RECOVERY,
  PROBLEM_COMPLAINT: CONCERNS.DELIVERY_ISSUE,
  PROBLEM_DAMAGE: CONCERNS.DELIVERY_ISSUE,
  PROBLEM_CANCELLATION: CONCERNS.DELIVERY_ISSUE,
  PROBLEM_ORDER_CHANGED_AFTER_APPROVAL: CONCERNS.DELIVERY_ISSUE,
  STOP_LEFT_UNFINISHED: CONCERNS.DELIVERY_ISSUE,
  PROMISE_AT_RISK: CONCERNS.CUSTOMER_UPDATE,
  CUSTOMER_MESSAGE_UPDATE: CONCERNS.CUSTOMER_UPDATE,
  CUSTOMER_FOLLOW_UP_DUE: CONCERNS.FOLLOW_UP,
  OBLIGATION_REVIEW_SERVICE_FOLLOW_UP: CONCERNS.SERVICE_RECOVERY,
  REVIEW_REQUEST_AVAILABLE: CONCERNS.REVIEW_REQUEST
};

/* Cards that are NEVER folded into a customer concern, whatever customer they mention.
   Money is a separate problem with a separate owner and its own screen; a day-level card is not
   about one customer at all. */
export const NEVER_A_CUSTOMER_CONCERN = new Set([
  'MONEY_UNPAID', 'MONEY_MISMATCH', 'VERIFY_PAYMENT', 'OBLIGATION_VERIFY_PAYMENT',
  'FOLLOW_UP_UNPAID', 'OBLIGATION_FOLLOW_UP_UNPAID', 'PAYMENT_NEEDS_VERIFICATION',
  'PROBLEM_UNPAID', 'PROBLEM_PAYMENT_MISMATCH', 'PROBLEM_PAYMENT_UNVERIFIED',
  'MONEY_DATA_QUESTION', 'CASH_WITH_DRIVER', 'EMPLOYEE_OWED', 'PAY_HOURS_NEEDED',
  'TIP_LOOKS_WRONG', 'TIP_BALANCE_OPEN', 'DAY_REVIEW', 'OBLIGATION_DAY_REVIEW', 'HISTORICAL_CLOSEOUT_NEEDED'
]);

const keyOf = (card) => String(card.concern_order_id || card.order_id || card.entity_id ||
  card.route_stop_id || '') || null;
const typeOf = (card) => String(card.obligation_type || card.type || '');

/* Which concern a card belongs to, or null when it is not about one customer's lifecycle. */
export function concernOf(card) {
  const t = typeOf(card);
  if (NEVER_A_CUSTOMER_CONCERN.has(t)) return null;
  return CARD_CONCERN[t] || null;
}

/* The customer a card is about, as the grouping below decides it (read by today.js so a card
   hidden behind another can still be found by a notification). */
export const concernKeyOf = (card) => keyOf(card);

/* THE ONE CARD PER CUSTOMER.
 *
 * Takes the assembled notice list and returns { kept, hidden }: `kept` is every card that should
 * still be shown, `hidden` is the lower-ranked customer cards that describe a customer already
 * represented by a more important one. Nothing is deleted — a hidden card is still in the record
 * and still in Activity; it simply is not the thing to do next.
 *
 * Cards with no customer key, cards of no concern, and everything in NEVER_A_CUSTOMER_CONCERN
 * pass through untouched. So does an urgent card: when a screen is red, it is red for a reason
 * and the grouping does not get to argue. */
/* ON THE DELIVERY DAY THE LIVE FORECAST OWNS THE CUSTOMER (OS1, plan E R4 gap 1).
 *
 * A replan that moved the planned arrival outside the sent window raises CUSTOMER_MESSAGE_UPDATE;
 * the live forecast raises PROMISE_AT_RISK. Both are about one customer being told a new time,
 * and on day D they appeared as two cards whenever the risk was URGENT or MISS, because urgent
 * cards skip the grouping below. The promise card carries its own update draft, so the replan's
 * update card is the duplicate: it is hidden behind the promise (still in the record), whatever
 * the urgency. The update card still owns D-1 and earlier, when there is no forecast. */
const SUPERSEDED_BY_PROMISE = new Set(['CUSTOMER_MESSAGE_UPDATE']);

export function oneCardPerCustomer(cards) {
  const promiseKeys = new Set((cards || []).filter((c) => typeOf(c) === 'PROMISE_AT_RISK')
    .map(keyOf).filter(Boolean));
  const superseded = (c) => SUPERSEDED_BY_PROMISE.has(typeOf(c)) && promiseKeys.has(keyOf(c));
  cards = (cards || []);
  const pre = cards.filter((c) => superseded(c))
    .map((c) => ({ ...c, hidden_behind: CONCERNS.CUSTOMER_UPDATE }));
  cards = cards.filter((c) => !superseded(c));
  const out = groupCards(cards);
  return { kept: out.kept, hidden: pre.concat(out.hidden) };
}

function groupCards(cards) {
  const best = new Map();
  for (const c of cards || []) {
    if (c.urgent) continue;
    const concern = concernOf(c);
    const key = keyOf(c);
    if (!concern || !key) continue;
    const rank = CONCERN_RANK[concern];
    const held = best.get(key);
    if (!held || rank < held.rank) best.set(key, { rank, concern, card: c });
  }
  const winners = new Set([...best.values()].map((b) => b.card));
  const kept = [], hidden = [];
  for (const c of cards || []) {
    if (c.urgent) { kept.push(c); continue; }
    const concern = concernOf(c);
    const key = keyOf(c);
    if (!concern || !key) { kept.push(c); continue; }
    if (winners.has(c)) {
      const b = best.get(key);
      const others = (cards || []).filter((o) => o !== c && !o.urgent && keyOf(o) === key && concernOf(o));
      kept.push(others.length
        ? { ...c, customer_concern: b.concern, also_about_this_customer: others.length }
        : { ...c, customer_concern: b.concern });
    } else {
      hidden.push({ ...c, hidden_behind: best.get(key).concern });
    }
  }
  return { kept, hidden };
}

/* What a screen says when one card stands for several things about one customer. */
export function alsoWords(n) {
  if (!n) return null;
  return n === 1 ? 'One more thing about this customer is waiting behind this.'
    : n + ' more things about this customer are waiting behind this.';
}
