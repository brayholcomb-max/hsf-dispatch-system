/* THE GOOGLE REVIEW REQUEST: ONE LINK, ONE NEUTRAL TEXT (day-after-1, 2026-10-11).
 *
 * This file holds the two things about a review request that must never exist twice: the link and
 * the words. Whether a customer may be asked is decided in review-consent.mjs; when it is
 * offered, and to whom, is decided in customer-follow-up.mjs. Nothing here reads a database.
 *
 * THE LINK IS ONE CONSTANT. Every Operator and server surface imports REVIEW_LINK from here; no
 * other server or Operator file may spell it (a test walks the source for the string). The Driver
 * app keeps its own copy (with a UTM tail and an editable setting) until a Driver release, and is
 * listed as a follow-up in the day-after-1 report.
 *
 * THE WORDS ARE POLICY, NOT STYLE. Three things this text will not do, and each is Google's rule
 * rather than a preference:
 *
 *   NO SENTIMENT GATING. The request is never held back, or sent, because of how a customer felt
 *   or what they replied. The only things that pause it are about the WORK: an unresolved
 *   customer issue (fix it first) and facts such as "already reviewed".
 *
 *   NO INCENTIVE. Nothing is offered to the customer. (The $5 a driver earns for a matched
 *   five-star review is the driver's pay and is never mentioned to a customer.)
 *
 *   NO STARS, NO CONTENT. Not "five stars", not "a good review", not "mention your driver".
 *   "Honest" is the only adjective.
 *
 * WHAT HSF SENDS: nothing. Bray or Lyle sends it from their own phone and taps I SENT IT. */

/* The owner's own review link. */
export const REVIEW_LINK = 'https://g.page/r/CfjM3MezTkQxEBM/review';

/* THE MESSAGE. Finished and copy-ready: no greeting to fill in, no name, no signature, so it
   cannot be blocked by a missing last name and carries no placeholder. The link appears once. */
export function reviewRequestText() {
  return 'Thanks again for choosing High School Firewood. If you have a minute, we\'d really ' +
    'appreciate an honest Google review about your experience: ' + REVIEW_LINK;
}
