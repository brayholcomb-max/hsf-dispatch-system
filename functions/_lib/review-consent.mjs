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
 *   LINK ALREADY SENT  the DRIVER already texted the customer the review link from his own phone (he asked at the
 *                      door and they had no phone to scan with, or the absent-customer thank-you carried the
 *                      link). A second ask the next day is a double ask: no text is prepared, the screen says who
 *                      sent it and when, and the only things left are ALREADY REVIEWED and NOT NOW.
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
  LINK_ALREADY_SENT: 'LINK_ALREADY_SENT',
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
  LINK_ALREADY_SENT: 'The driver already sent the review link.',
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

/* DID THE DRIVER ALREADY SEND THE CUSTOMER THE REVIEW LINK? (operator-release-b-3, integration forecast S-12)
   `events` are the stop's REVIEW_STATUS events, oldest first: { payload, at } (payload already parsed, `at` an ISO
   instant). A LINK WAS SENT when
     - the driver app says so (`link_sent: true` or a `link_sent_at` stamp: the link text, or an absent-customer
       thank-you that carried the link, was sent), or
     - the driver recorded ASKED + NEEDS_LINK ("they could not scan, or did not have their phone: text them the
       link") and nothing says it was NOT sent (`link_sent: false`).
   What is NOT a sent link: "ready, QR shown" (ASKED, no detail), SCANNED / opened on the spot, NO_COMMIT, NOT ASKED,
   ALREADY REVIEWED. Showing a QR is an offer; a text with the link is delivery of it. The newest event decides, so a
   driver who corrected himself (link_sent: false) un-sends it. Returns { sent, at }. */
export function reviewLinkRead(events) {
  const list = Array.isArray(events) ? events : [];
  let sent = false, at = null;
  for (const e of list) {
    const p = (e && e.payload) || {};
    const outcome = String(p.outcome || '').toUpperCase().trim();
    const detail = String(p.detail || '').toUpperCase().trim();
    const explicitNo = p.link_sent === false || String(p.link_sent).toLowerCase() === 'false';
    const explicitYes = p.link_sent === true || String(p.link_sent).toLowerCase() === 'true' || !!p.link_sent_at;
    if (explicitNo) { sent = false; at = null; continue; }
    if (explicitYes || (outcome === 'ASKED' && detail === 'NEEDS_LINK')) {
      sent = true;
      const stamp = p.link_sent_at ? Date.parse(String(p.link_sent_at)) : NaN;
      at = Number.isFinite(stamp) ? new Date(stamp).toISOString() : ((e && e.at) || at);
    } else if (outcome === 'ALREADY REVIEWED' || detail === 'SCANNED' || detail === 'NO_COMMIT') {
      /* A later, different answer from the door does not erase a link already texted. Left as it was. */
    }
  }
  return { sent, at };
}

/* "Review link already sent by Warrick on Saturday." The driver's name only when HSF confirmed who delivered; else "the
   driver". `whenWords` is the usual "on Saturday" / "yesterday" / "today". */
export function linkSentContext({ driverFirstName = null, whenWords = null } = {}) {
  return 'Review link already sent by ' + (driverFirstName || 'the driver') + (whenWords ? ' ' + whenWords : '') + '.';
}

/* WHERE THIS DELIVERY STANDS FOR A REVIEW REQUEST. */
export function reviewStageFor({ delivered = true, issueOpen = false, reviewedMark = false,
                                 matchedReview = null, driverReview = null, requestSent = false,
                                 linkSent = false, notNowUntil = null, today = null, likelyReview = null } = {}) {
  const r = inPersonRead(driverReview);
  /* LIKELY (today-truth-1): a dated Google review under their name since the delivery, not linked by anybody
     (review-match.mjs likelyReviewFor). Weakest of the four, so a mark, a match or the driver's word always names it. */
  const reviewedBy = reviewedMark ? 'MARKED' : (matchedReview ? 'MATCHED' : (r.already_reviewed ? 'DRIVER' : (likelyReview ? 'LIKELY' : null)));
  const base = { reviewed_by: reviewedBy, in_person: r, likely_review: reviewedBy === 'LIKELY' ? likelyReview : null };
  if (!delivered) return { ...base, stage: STAGES.NOT_DELIVERED, says: STAGE_WORDS.NOT_DELIVERED, eligible: false };
  if (reviewedBy) return { ...base, stage: STAGES.ALREADY_REVIEWED, says: STAGE_WORDS.ALREADY_REVIEWED, eligible: false };
  if (issueOpen) return { ...base, stage: STAGES.ISSUE_OPEN, says: STAGE_WORDS.ISSUE_OPEN, eligible: false };
  if (r.declined) return { ...base, stage: STAGES.DECLINED_IN_PERSON, says: STAGE_WORDS.DECLINED_IN_PERSON, eligible: false };
  if (requestSent) return { ...base, stage: STAGES.REQUEST_SENT, says: STAGE_WORDS.REQUEST_SENT, eligible: false };
  if (deferredUntil(notNowUntil, today)) {
    return { ...base, stage: STAGES.NOT_NOW, says: STAGE_WORDS.NOT_NOW, eligible: true, held_until: notNowUntil };
  }
  /* The driver already texted the link: still on the list (so a person can record that they reviewed, or hold it), but
     with nothing to send. */
  if (linkSent) return { ...base, stage: STAGES.LINK_ALREADY_SENT, says: STAGE_WORDS.LINK_ALREADY_SENT, eligible: true, link_sent: true };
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
