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
 * WHO IS ASKED (followup-seq-2, Lyle 2026-10-21): ONLY A CUSTOMER WHO ANSWERED THE CHECK-IN HAPPILY. This is the
 * owner's decision and it reverses day-after-1, whose request went to every eligible delivery whatever they replied,
 * because Google's review policy forbids selectively soliciting positive reviews ("review gating"). The risk is the
 * owner's to take; it is written here so nobody mistakes the gate for an accident.
 *
 *   NO INCENTIVE. Nothing is offered to the customer. (The $5 a driver earns for a matched
 *   five-star review is the driver's pay and is never mentioned to a customer.)
 *
 *   NO STARS, NO CONTENT. Not "five stars", not "a good review", not "mention your driver".
 *
 * WHAT HSF SENDS: nothing. Bray or Lyle sends it from their own phone and taps I SENT IT. */

/* The owner's own review link. */
export const REVIEW_LINK = 'https://g.page/r/CfjM3MezTkQxEBM/review';

/* THE MESSAGE, Lyle's words (2026-10-21), in ONE string so an edit is one line. {link} is the link, once. A reply to
   the customer's happy answer, so no greeting and no name: it cannot be blocked by a missing last name.
   LINKS LAST (links-last-1, owner 2026-10-31): the link goes alone on the last line after a blank line, so it arrives as
   its own tap target, never mid-sentence. */
export const REVIEW_ASK_TEXT = 'Thank you so much! Our goal this year is to be the top-rated firewood company in Georgia, ' +
  'and reviews make a huge difference for our high school crew.\n\nIf you have a minute, would you leave us a quick review? ' +
  'Thank you!\n\n{link}';
export function reviewRequestText() {
  return REVIEW_ASK_TEXT.replace('{link}', REVIEW_LINK);
}
