/* THE GOOGLE REVIEW ASK (P5A, 2026-09-20)
 *
 * The owner wanted the review message easy to reach — not buried in settings — for any delivery
 * that has actually happened. This builds it, decides who is eligible, and is deliberately
 * constrained by rules that are not HSF's to bend.
 *
 * THREE THINGS THIS WILL NOT DO, and each is a Google policy rather than a preference:
 *
 *   NO SENTIMENT GATING. Eligibility never reads how the customer felt. Asking happy customers
 *   and skipping unhappy ones is review gating, it is against Google's policy, and it also
 *   produces a rating that describes HSF's filtering rather than HSF's work. The ONLY thing that
 *   pauses an ask is an unresolved service-recovery issue — which is about fixing somebody's
 *   delivery before asking them for anything, and applies whatever they thought of it.
 *
 *   NO ASKING FOR SPECIFIC CONTENT. An earlier draft of this message asked the customer to
 *   mention their driver by name so the driver would get their $5. That is requesting specific
 *   review content about a staff member, and it is not allowed. HSF still pays the bonus when a
 *   real review independently names a driver — it just never asks anybody to write that.
 *
 *   NO ASKING FOR A RATING. Not "five stars", not "a good review", not "if you were happy".
 *   The word is honest, and it means it.
 *
 * WHAT HSF SENDS: nothing. It prepares the words and Bray or Lyle sends them from their own
 * phone, exactly like every other customer message in this system.
 */
import { deliveredBy, BASIS } from './delivered-by.mjs';
import { customerFacingSenderName } from './sender-identity.mjs';

/* The owner's own review link. Kept as one constant so it cannot drift between screens. */
export const REVIEW_LINK = 'https://g.page/r/CfjM3MezTkQxEBM/review';

/* HOW TO ADDRESS SOMEBODY WITHOUT GUESSING.
 *
 * A stored "title" is used when HSF has one, because somebody typed it deliberately. A surname on
 * its own is not enough: "Mr." or "Ms." is a guess about a person's gender from their name, and
 * guessing wrong on the first line of a message is worse than being plain. With no title, the
 * first name is warm and safe; with nothing at all, the sentence simply carries no name. */
export function addressCustomer(order) {
  const title = String((order && order.title) || '').trim();
  const full = String((order && order.customer_name) || '').trim();
  if (!full) return { greeting: null, formal: false };
  const parts = full.split(/\s+/).filter(Boolean);
  const first = parts[0];
  const last = parts.length > 1 ? parts[parts.length - 1] : null;
  if (title && last) return { greeting: title.replace(/\.?$/, '.') + ' ' + last, formal: true };
  return { greeting: first, formal: false };
}

/* THE MESSAGE. Neutral, honest, and short enough to read on a phone. */
export function reviewRequestText({ order, senderName = 'Bray' } = {}) {
  const who = addressCustomer(order || {});
  const name = who.greeting ? ' ' + who.greeting : '';
  return 'Thank you again for trusting High School Firewood' + name + '. ' +
    /* NO EM DASH IN A CUSTOMER DRAFT (owner rule). The sign-off dash is HSF's own convention
       and stays; the sentence itself now reads as a sentence. */
    'If you have a moment, we would really appreciate an honest Google review about your ' +
    'experience. Good or bad, it helps other people find us and it helps us get better.\n\n' +
    REVIEW_LINK + '\n\n' +
    'Thank you again for the chance to earn your business.\n— ' + senderName;
}

/* IS THIS ONE FAIR TO ASK?
 *
 * Every test here is about the DELIVERY or an OPEN ISSUE. None of them is about sentiment. */
export async function reviewRequestFor(db, order, { senderName = null, actor = null } = {}) {
  /* SIGNED BY WHOEVER IS ASKING (CL1). The default was the literal string 'Bray', so every review
     ask the order sheet produced signed "Bray" whoever was signed in. */
  const signer = senderName || customerFacingSenderName(actor) || 'High School Firewood';
  if (!order || !order.id) return null;
  const status = String(order.order_status || '').toUpperCase();

  const blockers = [];
  if (status !== 'COMPLETED') blockers.push('NOT_DELIVERED_YET');
  if (order.archived_at) blockers.push('ARCHIVED');

  /* An unresolved make-good means HSF still owes this customer something. Fix it, then ask. This
     is issue state, not sentiment: it applies to a customer who complained cheerfully and to one
     who never said a word about how they felt. */
  const openRecovery = await db.prepare(
    `SELECT id FROM service_recovery
      /* THE SPELLING IS THE BUG (found P5B, 2026-09-20). The schema's CHECK constraint writes
         CANCELLED with two Ls; this list had one, so a cancelled make-good matched none of
         these values and went on counting as OPEN — permanently blocking that customer's
         review ask and their follow-up, for an issue that had been called off. Both spellings
         are listed now: the schema's, and the one a future migration might use. */
      WHERE original_order_id = ?
        AND status NOT IN ('FULFILLED', 'CANCELLED', 'CANCELED', 'RESOLVED')
      LIMIT 1`).bind(order.id).first().catch(() => null);
  if (openRecovery) blockers.push('OPEN_SERVICE_ISSUE');

  /* Already asked, or they have already left one: either way, asking again is spam. */
  const asked = await db.prepare(
    `SELECT id, occurred_at FROM communication_events
      WHERE order_id = ? AND type = 'REVIEW_REQUEST_SENT' AND status = 'SENT'
      ORDER BY occurred_at DESC LIMIT 1`).bind(order.id).first().catch(() => null);
  if (asked) blockers.push('ALREADY_ASKED');

  const reviewed = await db.prepare(
    `SELECT m.id FROM review_matches m
      WHERE m.order_id = ? AND m.status IN ('MATCHED', 'CONFIRMED') LIMIT 1`)
    .bind(order.id).first().catch(() => null);
  if (reviewed) blockers.push('ALREADY_REVIEWED');

  const attribution = await deliveredBy(db, order.id).catch(() => null);

  return {
    eligible: blockers.length === 0,
    blockers,
    /* The first blocker is the one a screen shows; the list is for the record. */
    blocker: blockers[0] || null,
    link: REVIEW_LINK,
    text: reviewRequestText({ order, senderName: signer }),
    asked_at: asked ? asked.occurred_at : null,
    /* Carried for the later bonus question — who would earn it if a review turns up naming them.
       It is never put into the message. */
    delivered_by: attribution && attribution.basis === BASIS.CONFIRMED
      ? { driver_id: attribution.driver_id, driver_name: attribution.driver_name } : null,
    policy: 'Asked of every delivered customer the same way. HSF never asks for a rating, never ' +
      'asks anybody to mention a driver, and never picks who to ask by how they felt.'
  };
}
