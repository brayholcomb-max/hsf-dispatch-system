/* WHO MAY BE ASKED FOR A REVIEW, AND WHO OWES A THANK-YOU (day-after-1, 2026-10-11).
 *
 * This replaces CL1.1's three-message conversation (check-in, then "would you be willing", then
 * the link after a yes). The owner's decision is one neutral request that carries the link
 * (review-request.mjs), offered right after the day-after check-in, never held for a positive
 * reply. The file keeps its name because the rest of the system and its tests know it; what it
 * decides is no longer consent to be asked, it is eligibility to be asked. Pure functions: no
 * database, no clock but the `today` it is handed.
 *
 * ELIGIBLE UNLESS, and only unless:
 *   ALREADY REVIEWED   an Operator marked it, a review is MATCHED to this delivery, or the driver
 *                      recorded "already reviewed" at the door
 *   DECLINED IN PERSON the driver asked at the door and recorded that the customer did not commit
 *                      (REVIEW_STATUS ASKED + NO_COMMIT)
 *   REQUEST SENT       someone already sent it (once per delivery, ever)
 *   ISSUE OPEN         HSF still owes this customer something (service_recovery OPEN); fix it
 *                      first. Resolving the case makes the request eligible again; it is never
 *                      sent by itself.
 *   NOT NOW            someone deferred it; it comes back the next business day
 *
 * What never decides it: what the customer said, whether they replied, how they rated anything.
 * A driver who ASKED in person, or showed the QR, does not block the request. That is context
 * ("Silas asked in person yesterday"), not an answer.
 *
 * THE THANK-YOU is the other half. When a delivery is ALREADY REVIEWED because an Operator marked
 * it, or because a review is MATCHED to it, one private thank-you becomes due, once. A review of
 * three stars or fewer gets the existing REVIEW_SERVICE_FOLLOW_UP instead (a real reply, never
 * the cheerful template). A driver who recorded "already reviewed" at the door already thanked
 * them in person, so no thank-you is queued for that. */

/* Recorded as communication_events rows. No new table, no new column. */
export const REVIEW_REQUEST_SENT = 'REVIEW_REQUEST_SENT';
export const REVIEW_NOT_NOW = 'REVIEW_NOT_NOW';
export const REVIEW_ALREADY_REVIEWED = 'REVIEW_ALREADY_REVIEWED';
export const THANK_YOU_SENT = 'THANK_YOU_SENT';

export const STAGES = {
  NOT_DELIVERED: 'NOT_DELIVERED',
  ISSUE_OPEN: 'ISSUE_OPEN',
  ALREADY_REVIEWED: 'ALREADY_REVIEWED',
  DECLINED_IN_PERSON: 'DECLINED_IN_PERSON',
  REQUEST_SENT: 'REQUEST_SENT',
  NOT_NOW: 'NOT_NOW',
  REQUEST_DUE: 'REQUEST_DUE'
};

/* What a screen says for each stage. Short: the next action, not a policy lecture. */
export const STAGE_WORDS = {
  NOT_DELIVERED: 'Not delivered yet.',
  ISSUE_OPEN: 'Fix what they are owed first.',
  ALREADY_REVIEWED: 'They have already left a review.',
  DECLINED_IN_PERSON: 'They said no when the driver asked.',
  REQUEST_SENT: 'Review request sent.',
  NOT_NOW: 'Held for now.',
  REQUEST_DUE: 'Ready to ask.'
};

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

/* Is a deferral still in force today? `until` is the first business day it comes back. */
export const deferredUntil = (until, today) => isDate(until) && isDate(today) && String(until) > String(today);

/* THE DRIVER'S IN-PERSON ANSWER, read once, so every screen says the same thing.
   `outcome` and `detail` are the driver app's REVIEW_STATUS values: ASKED | ALREADY REVIEWED |
   NOT ASKED, and for ASKED: SCANNED | NEEDS_LINK | NO_COMMIT. */
export function inPersonRead(driverReview) {
  const outcome = String((driverReview && driverReview.outcome) || '').toUpperCase().trim();
  const detail = String((driverReview && driverReview.detail) || '').toUpperCase().trim();
  return {
    asked: outcome === 'ASKED',
    declined: outcome === 'ASKED' && detail === 'NO_COMMIT',
    already_reviewed: outcome === 'ALREADY REVIEWED',
    scanned: outcome === 'ASKED' && detail === 'SCANNED',
    wants_link: outcome === 'ASKED' && detail === 'NEEDS_LINK'
  };
}

/* "Silas asked in person yesterday." Said only when the driver is known and actually asked. The
   driver's name is never guessed: the caller passes it only for a CONFIRMED delivery. */
export function inPersonContext(driverReview, { driverFirstName = null, whenWords = null } = {}) {
  const r = inPersonRead(driverReview);
  if (!r.asked || r.declined) return null;
  const who = driverFirstName || 'The driver';
  const when = whenWords ? ' ' + whenWords : '';
  const tail = r.scanned ? ', and they opened the review page'
    : (r.wants_link ? ', and they asked for the link' : '');
  return who + ' asked in person' + when + tail + '.';
}

/* WHERE THIS DELIVERY STANDS FOR A REVIEW REQUEST. */
export function reviewStageFor({ delivered = true, issueOpen = false, reviewedMark = false,
                                 matchedReview = null, driverReview = null, requestSent = false,
                                 notNowUntil = null, today = null } = {}) {
  const r = inPersonRead(driverReview);
  const reviewedBy = reviewedMark ? 'MARKED' : (matchedReview ? 'MATCHED' : (r.already_reviewed ? 'DRIVER' : null));
  const base = { reviewed_by: reviewedBy, in_person: r };
  if (!delivered) return { ...base, stage: STAGES.NOT_DELIVERED, says: STAGE_WORDS.NOT_DELIVERED, eligible: false };
  if (reviewedBy) return { ...base, stage: STAGES.ALREADY_REVIEWED, says: STAGE_WORDS.ALREADY_REVIEWED, eligible: false };
  if (issueOpen) return { ...base, stage: STAGES.ISSUE_OPEN, says: STAGE_WORDS.ISSUE_OPEN, eligible: false };
  if (r.declined) return { ...base, stage: STAGES.DECLINED_IN_PERSON, says: STAGE_WORDS.DECLINED_IN_PERSON, eligible: false };
  if (requestSent) return { ...base, stage: STAGES.REQUEST_SENT, says: STAGE_WORDS.REQUEST_SENT, eligible: false };
  if (deferredUntil(notNowUntil, today)) {
    return { ...base, stage: STAGES.NOT_NOW, says: STAGE_WORDS.NOT_NOW, eligible: true, held_until: notNowUntil };
  }
  return { ...base, stage: STAGES.REQUEST_DUE, says: STAGE_WORDS.REQUEST_DUE, eligible: true };
}

/* WHETHER A THANK-YOU IS OWED. `matchedReview` is { review_event_id, rating } for a review MATCHED
   to this delivery; `thanked` is true once a thank-you went out by any path (a THANK_YOU_SENT row,
   or the review's own review_thankyous row). */
export function thankYouStateFor({ reviewedMark = false, matchedReview = null, thanked = false } = {}) {
  if (thanked) return { state: 'SENT', source: reviewedMark ? 'MARKED' : (matchedReview ? 'MATCHED' : null) };
  /* A poor review gets a real reply (REVIEW_SERVICE_FOLLOW_UP), never the cheerful thank-you, whatever else
     is recorded about the delivery. */
  if (matchedReview) {
    const stars = Number(matchedReview.rating);
    if (Number.isFinite(stars) && stars > 0 && stars <= 3) return { state: 'NONE', source: 'MATCHED', critical: true };
  }
  if (reviewedMark) return { state: 'DUE', source: 'MARKED', review_event_id: matchedReview ? matchedReview.review_event_id : null };
  if (matchedReview) return { state: 'DUE', source: 'MATCHED', review_event_id: matchedReview.review_event_id };
  return { state: 'NONE', source: null };
}
