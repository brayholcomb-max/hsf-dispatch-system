/* THE DAY AFTER: CHECK IN, ASK FOR A REVIEW, SAY THANK YOU (P5A 2026-09-20; one system, day-after-1 2026-10-11)
 *
 * THE OWNER'S ASK, in one line: the day after a delivery, put a finished text in front of Bray (or
 * Lyle) so a customer hears from a person; then, if nothing is wrong, an honest review request;
 * and if they already reviewed, a thank-you. HSF prepares the words and the order of work. A
 * person sends from their own phone and taps I SENT IT, and only that records anything.
 *
 * THIS IS THE ONLY DAY-AFTER SYSTEM. It replaced a second, older one (follow-up.mjs: COMPLETE plus
 * 24 hours, "24-HOUR CHECK-IN") that fed a list no screen reached, and the three-message review
 * conversation. One definition of "due", one text, one record, one queue.
 *
 * WHEN IT IS DUE: THE NEXT CALENDAR DAY, IN GEORGIA. A delivery completed any time on Saturday
 * (3 PM, or 9 PM after the evening UTC date has already rolled to Sunday) is due on Sunday. Never
 * completed_at + 24 hours (Saturday 3 PM would be Sunday 3 PM), never a UTC .slice(0, 10)
 * (Saturday 9 PM ET would be due Monday). The day is businessDate(the COMPLETE instant) + 1, from
 * business-date.mjs.
 *
 * THE STEPS FOR ONE DELIVERY, in order, and only one at a time (followup-seq-2, Lyle 2026-10-21):
 *   FOLLOW_UP        step 1, the check-in ("How did everything go ...?"). Done when it is sent, skipped, or
 *                    the customer answered (any answer). Snoozing it holds the whole delivery until
 *                    tomorrow.
 *   REVIEW_REQUEST   step 2. After the check-in the customer stays on Follow-up texts, WAITING FOR THEIR
 *                    ANSWER (`awaiting_answer`, no text): How did they answer? Happy records ALL_GOOD and
 *                    brings the review ask (review-request.mjs); Problem opens a service recovery; Already
 *                    left a review records REVIEW_ALREADY_REVIEWED and sends nothing (Lyle thanks them in
 *                    his Google reply). The review ask goes ONLY to a happy reply: the owner's decision, which
 *                    reverses day-after-1's neutral, un-gated request (see review-request.mjs). Did not respond
 *                    (no-reply-1, Lyle 2026-10-27) records FOLLOW_UP_NO_REPLY: its own honest answer, never Happy, and it
 *                    ENDS the day-after for that delivery for good (hold NO_REPLY): no review ask, no week-later share
 *                    ask, never on TODAY or Follow-up texts again. Lyle had been tapping Happy only to clear the name.
 *   REFERRAL_ASK     step 3, ONE WEEK LATER: seven days after the check-in (eight after the delivery), the
 *                    share ask (referral-followup.mjs), only for a happy customer or one who already
 *                    reviewed; never after a problem, never twice a season, not after a door NO.
 * THANK_YOU is no longer offered: a review is answered in Google, not by text.
 * An OPEN customer issue (service_recovery) hides every step: the service-recovery card on TODAY is
 * the one thing to do about that customer until it is resolved. Resolving it brings the review
 * request back; it is never sent by itself.
 *
 * ONE SHARED TRUTH. Everything is derived on read from communication_events (keyed by ORDER, not
 * by who is looking), service_recovery, review_matches and the completion evidence. A send by
 * Bray or by Lyle writes the same row, so it is gone for both. No new table, no new column.
 *
 * THE WINDOW. A step is offered for WINDOW_DAYS after the delivery. It was 14; production's four
 * Saturdays since 9/19 had 27 deliveries and not one check-in recorded, and 12 of them were past
 * 14 days, i.e. real customers a 14-day window would have dropped without a word. So an old
 * delivery stays due and is shown as N DAYS OVERDUE, the text says when it really was ("on
 * October 3"), and only past WINDOW_DAYS does it stop being offered. Those are counted
 * (`expired_count`) and the sheet says so, never dropped silently. */
import { businessDate, addDays, daysBetween, dayOfWeek, businessDayRange, businessDayOf } from './business-date.mjs';
import { deliveredByMany, deliveredByWords, BASIS } from './delivered-by.mjs';
import { senderPhrase } from './sender-identity.mjs';
import { salutationOrNull } from './customer-name.mjs';
import { readConsent, suppressionFor } from './contact-consent.mjs';
import { reviewRequestText } from './review-request.mjs';
import { splitPartner, isZeroTrip, mentionedOrderIds } from './split-trips.mjs';
import { reviewStageFor, thankYouStateFor, inPersonContext, inPersonRead, deferredUntil, reviewLinkRead, linkSentContext,
         REVIEW_REQUEST_SENT, REVIEW_NOT_NOW, REVIEW_ALREADY_REVIEWED, THANK_YOU_SENT, STAGES }
  from './review-consent.mjs';
import { shareAskText, doorAskRead, doorAskWords, REFERRAL_ASK_SENT, REFERRAL_LEAD } from './referral-followup.mjs';
import { phoneKey } from './review-lineage.mjs';
import { seasonOf } from './repeat-revenue.mjs';
import { moneyHolds } from './money-texts.mjs';
import { likelyReviewFor, reviewsSince } from './review-match.mjs';
import { priorReviewsFor, HIGH as PRIOR_HIGH } from './prior-review.mjs';

export { REVIEW_REQUEST_SENT, REVIEW_NOT_NOW, REVIEW_ALREADY_REVIEWED, THANK_YOU_SENT };

/* Sent by a person, confirmed by a person. */
export const FOLLOW_UP_SENT = 'FOLLOW_UP_SENT';

/* DELIBERATELY PASSED OVER, with a reason, by a person. */
export const FOLLOW_UP_SKIPPED = 'FOLLOW_UP_SKIPPED';

/* HELD UNTIL TOMORROW. `body_text` is the first business day it comes back (YYYY-MM-DD). */
export const FOLLOW_UP_SNOOZED = 'FOLLOW_UP_SNOOZED';

/* WHAT CAME BACK. "A PROBLEM" is CUSTOMER HAS AN ISSUE on screen and opens a service_recovery. */
export const OUTCOMES = {
  ALL_GOOD: 'FOLLOW_UP_ALL_GOOD',     // they answered and it was fine
  PROBLEM: 'FOLLOW_UP_PROBLEM',       // they answered and something is wrong -> a service recovery
  NO_REPLY: 'FOLLOW_UP_NO_REPLY'      // they never answered: normal, not a failure, and the end of the day-after (no-reply-1)
};
const OUTCOME_TYPES = Object.values(OUTCOMES);

export const STEPS = { FOLLOW_UP: 'FOLLOW_UP', REVIEW_REQUEST: 'REVIEW_REQUEST', THANK_YOU: 'THANK_YOU', REFERRAL_ASK: 'REFERRAL_ASK' };
export { REFERRAL_ASK_SENT };

export const WINDOW_DAYS = 28;
/* STEP 3 COMES ONE WEEK LATER: seven days after the check-in, eight after the delivery (Lyle 2026-10-21). */
export const SHARE_AFTER_CHECK_IN_DAYS = 7;
/* How far past the window we still COUNT what was not offered (so the number is bounded and honest). */
export const EXPIRED_COUNT_DAYS = 56;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const firstWord = (full) => String(full || '').trim().split(/\s+/)[0] || null;

/* ---------------------------------------------------------------------------
   WHEN: pure calendar and clock arithmetic, exported so a test can pin every case
   --------------------------------------------------------------------------- */

/* THE BUSINESS DAY A DELIVERY WAS COMPLETED, from the COMPLETE instant (ms or ISO). */
export const completeDayOf = (instant) => {
  const ms = typeof instant === 'number' ? instant : Date.parse(String(instant || ''));
  return Number.isFinite(ms) ? businessDate(ms) : null;
};

/* THE DAY THE DAY-AFTER IS DUE: the next Georgia calendar day after COMPLETE. */
export const dayAfterDueDate = (completeInstant) => {
  const d = completeDayOf(completeInstant);
  return d ? addDays(d, 1) : null;
};

/* Is it due at this instant? (`now` is an instant; the comparison is between Georgia dates.) */
export const isDayAfterDue = (completeInstant, now = Date.now()) => {
  const due = dayAfterDueDate(completeInstant);
  const today = completeDayOf(now);
  return !!(due && today && today >= due);
};

/* "yesterday", "on Saturday" (2 to 6 days ago), "on October 3" (older). */
export function deliveredWhen(deliveredDate, today) {
  const n = daysBetween(deliveredDate, today);
  if (n === null || n === undefined) return null;
  if (n <= 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n <= 6) return 'on ' + WEEKDAYS[dayOfWeek(deliveredDate)];
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(deliveredDate));
  return m ? 'on ' + MONTHS[Number(m[1]) - 1] + ' ' + Number(m[2]) : null;
}

/* "1 DAY OVERDUE", "2 DAYS OVERDUE". Nothing at all when it is simply due. */
export const overdueWords = (days) => {
  const n = Number(days);
  return Number.isFinite(n) && n >= 1 ? n + (n === 1 ? ' DAY' : ' DAYS') + ' OVERDUE' : '';
};

/* HOW LATE, on the card: "Saturday" for the header, with the overdue label when there is one. */
export function weekdayWords(deliveredDate) {
  const d = dayOfWeek(deliveredDate);
  return d === null ? null : WEEKDAYS[d];
}

/* ---------------------------------------------------------------------------
   THE WORDS
   --------------------------------------------------------------------------- */

/* THE CHECK-IN. Finished and copy-ready, no placeholder, no em dash, nothing invented:
 *
 *   Hi <greeting>, this is <sender> with High School Firewood. I wanted to check in after your
 *   delivery <when>. How did everything go with the firewood<, the stacking,> and your experience
 *   with <driver>? Is there anything we could have done better?
 *
 * <greeting> is the one canonical greeting (customer-name.mjs: a recorded title with the surname,
 * else Mr./Ms. + surname for an obvious first name, else the first name). No usable name, no draft. <sender> is sender-identity.mjs
 * (Bray, Lyle, or the company when nobody is signed in as a person). <driver> is the driver whose
 * phone recorded the delivery, or "your delivery" when HSF does not know: never a guess. The
 * stacking clause is said only when the delivered service was stacked. */
export function followUpText({ order, actor = null, deliveredDate = null, today = null,
                               driverFirstName = null, stacked = false } = {}) {
  const who = salutationOrNull(order && order.customer_name, { title: order && order.title });
  if (!who) return null;
  const when = deliveredWhen(deliveredDate, today);
  if (!when || when === 'today') return null;
  const what = stacked ? 'the firewood, the stacking, and ' : 'the firewood and ';
  const rest = driverFirstName ? 'your experience with ' + driverFirstName : 'your delivery';
  return 'Hi ' + who + ', ' + senderPhrase(actor) + ' I wanted to check in after your delivery ' + when +
    '. How did everything go with ' + what + rest + '? Is there anything we could have done better?';
}

/* THE SERVICE THAT WAS ACTUALLY DELIVERED: what the driver recorded at COMPLETE when there is one
   (a dump at the door is a dump, whatever the order said), else the order's own service. */
export function deliveredService(order, completePayload) {
  const p = completePayload && typeof completePayload === 'object' ? completePayload : {};
  if (p.at_door_dump) return 'DUMPED';
  const s = String(p.service || '').toUpperCase().trim();
  if (s) return s;
  return String((order && order.service) || '').toUpperCase().trim() || null;
}

/* ---------------------------------------------------------------------------
   THE FACTS (a few flat reads, never one per order)
   --------------------------------------------------------------------------- */

const inList = (n) => new Array(n).fill('?').join(',');
async function chunked(ids, fn, size = 40) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(fn(ids.slice(i, i + size)));
  return (await Promise.all(out)).flat();
}

const instantOf = (ev) => {
  let p = {};
  try { p = JSON.parse(ev.payload || '{}'); } catch { p = {}; }
  const c = p && p.completed_at;
  const fromPayload = typeof c === 'number' ? c : (c ? Date.parse(String(c)) : NaN);
  if (Number.isFinite(fromPayload) && fromPayload > 1e11) return fromPayload;
  const a = Date.parse(ev.client_at || '');
  if (Number.isFinite(a)) return a;
  const b = Date.parse(ev.server_at || '');
  return Number.isFinite(b) ? b : null;
};
const payloadOf = (ev) => { try { return JSON.parse(ev.payload || '{}') || {}; } catch { return {}; } };

const COMM_TYPES = [FOLLOW_UP_SENT, FOLLOW_UP_SKIPPED, FOLLOW_UP_SNOOZED, ...OUTCOME_TYPES,
  REVIEW_REQUEST_SENT, REVIEW_NOT_NOW, REVIEW_ALREADY_REVIEWED, THANK_YOU_SENT, REFERRAL_ASK_SENT, REFERRAL_LEAD];

async function readFacts(db, orders, { today = null } = {}) {
  const ids = orders.map((o) => o.id);
  if (!ids.length) return { attribution: new Map(), evs: [], comms: [], recov: [], matches: [], asks: [], reviews: [], prior: new Map() };
  const [attribution, evs, comms, recov, matches, asks, reviews, prior] = await Promise.all([
    deliveredByMany(db, ids).catch(() => new Map()),
    chunked(ids, async (part) => (await db.prepare(
      `SELECT s.order_id, c.event_type, c.event_payload_json AS payload, c.client_created_at AS client_at,
              c.server_received_at AS server_at, r.route_date
         FROM completion_events c
         JOIN route_stops s ON s.id = c.route_stop_id
         JOIN routes r ON r.id = s.route_id
        WHERE s.order_id IN (${inList(part.length)})
          AND (c.event_type IN ('COMPLETE', 'REVIEW_STATUS')
               OR (c.event_type = 'NOTE' AND c.event_payload_json LIKE '%REFERRAL_ASK%'))
          AND UPPER(s.status) <> 'CANCELED' AND r.practice_session_id IS NULL
        ORDER BY c.server_received_at ASC`).bind(...part).all().catch(() => ({ results: [] }))).results || []),
    chunked(ids, async (part) => (await db.prepare(
      `SELECT order_id, type, status, occurred_at, actor_id, body_text FROM communication_events
        WHERE order_id IN (${inList(part.length)}) AND type IN (${inList(COMM_TYPES.length)})
        ORDER BY occurred_at ASC, created_at ASC`).bind(...part, ...COMM_TYPES).all()
      .catch(() => ({ results: [] }))).results || []),
    chunked(ids, async (part) => (await db.prepare(
      `SELECT original_order_id AS order_id, status FROM service_recovery
        WHERE original_order_id IN (${inList(part.length)})`).bind(...part).all()
      .catch(() => ({ results: [] }))).results || []),
    chunked(ids, async (part) => (await db.prepare(
      `SELECT m.order_id, m.review_event_id, re.rating, re.phone AS review_phone, re.review_date,
              (SELECT COUNT(*) FROM review_thankyous t WHERE t.review_event_id = m.review_event_id) AS thanked
         FROM review_matches m JOIN review_events re ON re.id = m.review_event_id
        WHERE m.order_id IN (${inList(part.length)}) AND m.status IN ('MATCHED', 'CONFIRMED')`).bind(...part).all()
      .catch(() => ({ results: [] }))).results || []),
    seasonAsks(db),
    /* today-truth-1: the dated Google reviews since the oldest delivery this queue reads, linked or not, for
       likelyReviewFor (review-match.mjs). */
    reviewsSince(db, today ? addDays(today, -(EXPIRED_COUNT_DAYS + 3)) : null).catch(() => []),
    /* review-ref-1 (owner 11/14): the same "already reviewed" check the driver's door uses (prior-review.mjs, HIGH only):
       a customer who reviewed HSF before, last month or last season, is not sent a review request. */
    priorReviewsFor(db, orders, today ? { asOf: today } : {}).catch(() => new Map())
  ]);
  return { attribution, evs, comms, recov, matches, asks, reviews, prior };
}

/* EVERY SHARE ASK ON RECORD, BY PHONE (referral-followup-1; followup-seq-2: the driver's door ask no longer counts),
   on any order. Few rows (one per customer per season at most), read once for
   the whole queue, so "never asked twice a season" holds across a customer's orders and across both apps. */
async function seasonAsks(db) {
  const card = await db.prepare(
    `SELECT c.order_id, o.phone, c.occurred_at AS at FROM communication_events c JOIN orders o ON o.id = c.order_id
      WHERE c.type = ? AND c.status = 'SENT'`).bind(REFERRAL_ASK_SENT).all().catch(() => ({ results: [] }));
  return [...(card.results || [])]
    .map((r) => ({ order_id: r.order_id, phone_key: phoneKey(r.phone), day: businessDayOf(r.at) }))
    .filter((r) => r.phone_key && r.day);
}

const OPEN_NOT = ['FULFILLED', 'CANCELLED', 'CANCELED', 'RESOLVED'];

/* ---------------------------------------------------------------------------
   ONE DELIVERY, ALL ITS STATES AND ITS NEXT STEP
   --------------------------------------------------------------------------- */

function stateFor(order, f, { today, actor }) {
  const id = order.id;
  const blockers = [];
  if (String(order.order_status || '').toUpperCase() !== 'COMPLETED') blockers.push('NOT_DELIVERED_YET');
  if (order.archived_at) blockers.push('ARCHIVED');

  const attribution = f.attribution.get(id) || null;
  const evs = f.evs.filter((e) => e.order_id === id);
  const comms = f.comms.filter((c) => c.order_id === id);
  const lastOf = (type) => { const r = comms.filter((c) => c.type === type); return r.length ? r[r.length - 1] : null; };
  const sentOf = (type) => comms.find((c) => c.type === type && String(c.status || 'SENT').toUpperCase() === 'SENT') || null;

  /* WHEN IT WAS COMPLETED: the earliest COMPLETE (the phone's own stamp when it has one). */
  const completes = evs.filter((e) => e.event_type === 'COMPLETE')
    .map((e) => ({ e, ms: instantOf(e) })).sort((a, b) => (a.ms === null) - (b.ms === null) || a.ms - b.ms);
  const completeMs = completes.length && completes[0].ms !== null ? completes[0].ms : null;
  const completePayload = completes.length ? payloadOf(completes[0].e) : {};
  const routeDate = (attribution && attribution.route_date) || (completes[0] && completes[0].e.route_date) || null;
  const orderDate = order.planned_date || order.requested_date || null;
  const completeDay = completeMs !== null ? businessDate(completeMs) : (routeDate || orderDate);
  /* The delivery day, said to the customer, is the route's day when COMPLETE was recorded later. */
  const deliveredDate = completeDay && routeDate && routeDate < completeDay ? routeDate : completeDay;
  const dueDate = completeDay ? addDays(completeDay, 1) : null;
  const age = completeDay ? daysBetween(completeDay, today) : null;
  const daysOverdue = dueDate ? Math.max(0, daysBetween(dueDate, today)) : 0;
  if (!dueDate || today < dueDate) blockers.push('TOO_SOON');
  const expired = age !== null && age > WINDOW_DAYS;

  /* WHO DELIVERED IT: only the phone that recorded it. ASSIGNED_ONLY and unknown name nobody. */
  const confirmed = attribution && attribution.basis === BASIS.CONFIRMED && attribution.driver_name;
  const driverFirst = confirmed ? firstWord(attribution.driver_name) : null;
  const service = deliveredService(order, completePayload);
  const stacked = service === 'STACKED';

  /* THE DRIVER'S IN-PERSON ASK: the latest REVIEW_STATUS on any of this order's stops. */
  const rs = evs.filter((e) => e.event_type === 'REVIEW_STATUS').pop() || null;
  const rsPayload = rs ? payloadOf(rs) : null;
  const driverReview = rsPayload ? { outcome: rsPayload.outcome, detail: rsPayload.detail } : null;
  /* THE LINK THE DRIVER ALREADY TEXTED (S-12): every REVIEW_STATUS on the delivery, oldest first. */
  const linkRead = reviewLinkRead(evs.filter((e) => e.event_type === 'REVIEW_STATUS')
    .map((e) => ({ payload: payloadOf(e), at: e.client_at || e.server_at || null })));

  const issueOpen = f.recov.some((r) => r.order_id === id && OPEN_NOT.indexOf(String(r.status || '').toUpperCase()) === -1);
  const hadIssue = f.recov.some((r) => r.order_id === id);
  /* A REVIEW OLDER THAN THE DELIVERY IS NOT ABOUT IT (follow-up-card-1, owner 2026-10-19): this season's matches include
     8/29 imports matched by name. A match counts only when its review is dated on or after the delivery (or undated), the
     review's day read in Georgia (an instant's UTC date is tomorrow from 8 PM Eastern). */
  const match = f.matches.find((m) => m.order_id === id &&
    !(m.review_date && deliveredDate && (businessDayOf(m.review_date) || '') < deliveredDate)) || null;
  const matchedReview = match ? { review_event_id: match.review_event_id, rating: match.rating } : null;
  /* A REVIEW NOBODY LINKED YET (today-truth-1, owner 2026-11-10): a dated Google review under this customer's name, on or
     after the delivery (review-match.mjs likelyReviewFor has the whole rule). It holds back the check-in and the review
     request exactly as a matched review does ("already left a review"); it never makes a thank-you due and never counts
     as "reviewed" for the share ask, because nobody has confirmed it is theirs. */
  const likelyReview = match ? null
    : likelyReviewFor({ customerName: order.customer_name, deliveredDate, orderId: id }, f.reviews || []);
  /* REVIEWED US BEFORE (review-ref-1, owner 11/14: the day-after review request uses the driver's door check). HSF is sure
     (prior-review.mjs, HIGH) this customer already left a Google review, last month or last season. The check-in still
     goes (it is not a review ask); the review request never does. Not "reviewed" for a thank-you or the share ask. */
  const prior = (f.prior && f.prior.get(id)) || null;
  const priorReview = prior && prior.confidence === PRIOR_HIGH
    ? { basis: prior.basis, source: prior.source, review_date: prior.review_date || null } : null;
  const reviewedMark = !!lastOf(REVIEW_ALREADY_REVIEWED);
  const thanked = !!sentOf(THANK_YOU_SENT) || !!(match && Number(match.thanked) > 0);

  /* ---- the check-in ---- */
  const sent = sentOf(FOLLOW_UP_SENT);
  const skipped = lastOf(FOLLOW_UP_SKIPPED);
  const outcomeRow = comms.filter((c) => OUTCOME_TYPES.indexOf(c.type) !== -1).pop() || null;
  const snooze = lastOf(FOLLOW_UP_SNOOZED);
  const snoozed = !!snooze && deferredUntil(snooze.body_text, today);
  const checkInDone = !!(sent || skipped || outcomeRow);
  /* PASSED OVER, THE WHOLE DELIVERY (followups-card-1): SKIP ALL OLDER THAN 7 DAYS records the skip with status
     SKIPPED_ALL. The check-in and the review request are both done with for that delivery; a thank-you for a review
     that arrives later is still owed (it is checked first, below). */
  const skippedAll = comms.some((c) => c.type === FOLLOW_UP_SKIPPED && String(c.status || '').toUpperCase() === 'SKIPPED_ALL');

  /* ---- the review request and the thank-you ---- */
  const review = reviewStageFor({
    delivered: !blockers.includes('NOT_DELIVERED_YET') && !blockers.includes('ARCHIVED'),
    issueOpen, reviewedMark, matchedReview, driverReview, likelyReview,
    requestSent: !!sentOf(REVIEW_REQUEST_SENT), linkSent: linkRead.sent,
    notNowUntil: (lastOf(REVIEW_NOT_NOW) || {}).body_text || null, today
  });
  const thank = thankYouStateFor({ reviewedMark, matchedReview, thanked });

  /* ---- the answer to the check-in (followup-seq-2, Lyle 2026-10-21) ---- */
  /* The LATEST answer decides: Happy after a fixed problem counts. Any problem, ever, rules out step 3. */
  const happy = !!outcomeRow && outcomeRow.type === OUTCOMES.ALL_GOOD;
  /* DID NOT RESPOND (no-reply-1, Lyle 2026-10-27): the latest answer is "they never answered". Not Happy, not a problem:
     the day-after is over for this delivery. Nothing more is asked of them, not the review and not the share ask. */
  const noReply = !!outcomeRow && outcomeRow.type === OUTCOMES.NO_REPLY;
  const problemEver = hadIssue || comms.some((c) => c.type === OUTCOMES.PROBLEM);
  /* "Known to have left a review": marked ("Already left a review"), matched on or after the delivery and not a poor
     one (a 1-3 star review gets a real reply), or told to the driver at the door. */
  const reviewedAny = thank.state === 'DUE' || thank.state === 'SENT' || review.reviewed_by === 'DRIVER';

  /* ---- step 3: one week later, ask them to share (followup-seq-2) ---- */
  const door = doorAskRead(evs.filter((e) => e.event_type === 'NOTE')
    .map((e) => ({ payload: payloadOf(e), at: e.client_at || e.server_at || null })));
  const askedHere = sentOf(REFERRAL_ASK_SENT);
  const key = phoneKey(order.phone);
  const season = seasonOf(today);
  /* ONCE A SEASON: any share ask Lyle or Bray sent to this phone since July. The driver's ask at the door does not use
     it up (a door yes still gets the day-8 text); a door NO does, for this delivery. */
  const askedSeason = !!askedHere ||
    (!!key && (f.asks || []).some((a) => a.phone_key === key && seasonOf(a.day) === season));
  const doorYes = !!(door && door.asked && door.answer === 'YES');
  const doorNo = !!(door && door.asked && door.answer === 'NO');
  /* EIGHT DAYS AFTER THE DELIVERY: seven days after the check-in went out (the delivery day + 8 when none went). */
  const checkInDay = sent ? businessDayOf(sent.occurred_at) : null;
  const shareDue = checkInDay ? addDays(checkInDay, SHARE_AFTER_CHECK_IN_DAYS)
    : (deliveredDate ? addDays(deliveredDate, SHARE_AFTER_CHECK_IN_DAYS + 1) : null);
  const shareEligible = (happy || reviewedAny) && !problemEver && !doorNo && !askedSeason && !skippedAll && !noReply;
  const leads = comms.filter((c) => c.type === REFERRAL_LEAD).map((c) => {
    let b = {}; try { b = JSON.parse(c.body_text || '{}') || {}; } catch { b = {}; }
    return { name: b.name || '', phone: b.phone || '', status: c.status || 'OPEN', at: c.occurred_at };
  });
  /* "WHO DID YOU SHARE IT WITH?": after the share ask went out, or when the driver heard yes at the door. */
  const namesOpen = !!askedHere || doorYes;

  const phone = order.phone || (match && match.review_phone) || null;
  const nameOk = !!salutationOrNull(order.customer_name, { title: order.title });

  /* ---- which single step is next ---- */
  const notDelivered = blockers.includes('NOT_DELIVERED_YET') || blockers.includes('ARCHIVED');
  const tooSoon = blockers.includes('TOO_SOON');
  let step = null, hold = null, pending = null;
  /* After the review step: the share ask on day 8, or why not. */
  const afterReview = (whyNot) => {
    if (shareEligible) { if (shareDue && today >= shareDue) pending = STEPS.REFERRAL_ASK; else hold = 'SHARE_LATER'; }
    else hold = askedHere ? 'ASKED_TO_SHARE' : (problemEver ? 'PROBLEM' : whyNot);
  };
  if (blockers.includes('ARCHIVED')) hold = 'ARCHIVED';
  else if (issueOpen) hold = 'OPEN_SERVICE_ISSUE';
  else if (notDelivered) hold = 'NOT_DELIVERED_YET';
  else if (skippedAll) hold = 'SKIPPED';
  /* DID NOT RESPOND: out of the day-after for good (no-reply-1). Checked before a review found later, so the card never
     comes back by itself. */
  else if (noReply) hold = 'NO_REPLY';
  /* ALREADY LEFT A REVIEW: no text at all (Lyle thanks them in his Google reply), straight on to the week-later ask. */
  else if (review.reviewed_by) afterReview('ALREADY_REVIEWED');
  else if (!checkInDone) pending = STEPS.FOLLOW_UP;
  /* WAITING FOR THEIR ANSWER: the check-in went out; the review ask waits for a happy reply, however late it comes. */
  else if (!happy) {
    if (review.stage === STAGES.REQUEST_SENT) hold = 'REQUEST_SENT';                 // sent before this rule existed
    else if (review.stage === STAGES.NOT_NOW) hold = 'NOT_NOW';
    else pending = STEPS.REVIEW_REQUEST;
  }
  /* review-ref-1: they answered happily and reviewed us before: no review request, on to the week-later share ask. (While
     their answer is awaited the card waits as for anyone; no review text is ever prepared before a happy answer.) */
  else if (priorReview && (review.stage === STAGES.REQUEST_DUE || review.stage === STAGES.NOT_NOW)) afterReview('REVIEWED_BEFORE');
  else if (review.stage === STAGES.REQUEST_DUE) pending = STEPS.REVIEW_REQUEST;
  else if (review.stage === STAGES.NOT_NOW) hold = 'NOT_NOW';
  /* The request went, the driver already texted the link, or they declined at the door: on to step 3. */
  else afterReview(review.stage);
  if (pending) {
    if (tooSoon) hold = 'TOO_SOON';
    else if (expired) hold = 'EXPIRED';
    else if (pending === STEPS.FOLLOW_UP && snoozed) hold = 'SNOOZED';
    else step = pending;
  }
  if (problemEver && hold === null && !step) hold = 'PROBLEM';
  const awaitingAnswer = step === STEPS.REVIEW_REQUEST && !happy;

  const when = deliveredWhen(deliveredDate, today);
  const linkAlreadySent = step === STEPS.REVIEW_REQUEST && review.stage === STAGES.LINK_ALREADY_SENT;
  const text = linkAlreadySent || awaitingAnswer ? null : step === STEPS.FOLLOW_UP
    ? followUpText({ order, actor, deliveredDate, today, driverFirstName: driverFirst, stacked })
    : (step === STEPS.REVIEW_REQUEST ? reviewRequestText()
      : (step === STEPS.REFERRAL_ASK ? shareAskText(order, actor) : null));

  /* WHEN THE LINK WENT: the day the driver texted it (its own stamp, else when HSF heard), said the usual way. */
  const linkDay = linkRead.at ? businessDate(Date.parse(linkRead.at)) : null;
  const linkWhen = linkDay ? deliveredWhen(linkDay, today) : null;
  const inPersonSays = review.stage === STAGES.LINK_ALREADY_SENT
    ? linkSentContext({ driverFirstName: confirmed ? driverFirst : null, whenWords: linkWhen || (when && when !== 'today' ? when : null) })
    : inPersonContext(driverReview, { driverFirstName: confirmed ? driverFirst : null,
        whenWords: when && when !== 'today' ? when : null });
  const w = attribution ? deliveredByWords(attribution) : null;

  return {
    order_id: id, customer_name: order.customer_name, title: order.title || null, phone,
    step, hold, pending, blockers, eligible: !!step,
    /* WHEN */
    complete_at: completeMs !== null ? new Date(completeMs).toISOString() : null,
    complete_day: completeDay, delivered_date: deliveredDate, due_date: dueDate,
    days_ago: deliveredDate ? daysBetween(deliveredDate, today) : null,
    days_overdue: daysOverdue, overdue_words: overdueWords(daysOverdue),
    delivered_words: when, weekday: weekdayWords(deliveredDate),
    backlog: daysOverdue > 1, expired,
    /* WHO AND WHAT */
    delivered_by: attribution, delivered_by_words: w, driver_first_name: driverFirst,
    service, stacked,
    in_person: inPersonRead(driverReview), in_person_says: inPersonSays,
    /* The driver already texted the review link: no ask is prepared, only ALREADY REVIEWED / NOT NOW. */
    link_already_sent: linkAlreadySent, link_sent_at: linkRead.sent ? linkRead.at : null,
    /* THE WORDS */
    text, last_name_needed: step !== STEPS.REVIEW_REQUEST && !nameOk,
    /* STATES */
    check_in: sent ? 'SENT' : (skipped ? 'SKIPPED' : (outcomeRow ? 'ANSWERED' : (snoozed ? 'SNOOZED' : 'DUE'))),
    sent_at: sent ? sent.occurred_at : null, sent_by: sent ? sent.actor_id || null : null,
    skipped_at: skipped ? skipped.occurred_at : null, skipped_reason: skipped ? skipped.body_text || null : null,
    snoozed_until: snoozed ? snooze.body_text : null,
    outcome: outcomeRow ? outcomeRow.type : null, outcome_at: outcomeRow ? outcomeRow.occurred_at : null,
    issue_open: issueOpen, had_issue: hadIssue,
    review: { ...review, prior_review: priorReview }, review_state: review.stage,
    review_sent_at: (sentOf(REVIEW_REQUEST_SENT) || {}).occurred_at || null,
    thank_you: thank, thank_you_review_event_id: thank.review_event_id || null,
    thank_you_sent_at: (sentOf(THANK_YOU_SENT) || {}).occurred_at || null,
    /* WAITING FOR THEIR ANSWER (followup-seq-2): the check-in went out and nobody has said how they answered. */
    awaiting_answer: awaitingAnswer, happy, problem: problemEver,
    /* STEP 3, ONE WEEK LATER (followup-seq-2). `share_due`: the day it is offered. `door_words`: what the driver heard at
       the door, said once. */
    referral: {
      stage: askedHere ? 'ASKED' : (askedSeason ? 'ASKED_THIS_SEASON' : (doorNo ? 'DOOR_NO'
        : (step === STEPS.REFERRAL_ASK ? 'DUE' : (shareEligible ? 'LATER' : null)))),
      share_due: shareEligible || askedHere ? shareDue : null,
      ask_in_text: !!text && step === STEPS.REFERRAL_ASK,
      asked_at: askedHere ? askedHere.occurred_at : null, asked_by: askedHere ? askedHere.actor_id || null : null,
      door: door, door_words: doorAskWords(door),
      names_open: namesOpen, leads
    },
    /* Said on the object, so the next person to read this code does not have to infer it. */
    policy: 'Prepared the same way for every delivery and never sent by HSF. The review request is ' +
      'neutral: it is never held for, or sent because of, what the customer said.'
  };
}

/* ---------------------------------------------------------------------------
   THE CANDIDATES AND THE QUEUE
   --------------------------------------------------------------------------- */

/* Orders worth reading at all: completed, not archived, a real (non-practice) order, either in the
   delivery window or owing a thank-you. DELIBERATELY WIDER THAN THE RULE: the dates on the order and
   the day the wood actually went out are not always the same, and stateFor decides from the
   completion evidence. */
async function candidates(db, { today, limit }) {
  const since = addDays(today, -(EXPIRED_COUNT_DAYS + 3));
  const sinceIso = (businessDayRange(since) || {}).startIso || (since + 'T00:00:00.000Z');
  const cols = `o.id, o.customer_name, o.title, o.phone, o.order_status, o.archived_at, o.planned_date,
                o.requested_date, o.service, o.amount_override_cents, o.amount_override_reason`;
  const live = `o.archived_at IS NULL AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL`;
  const base = `o.order_status = 'COMPLETED' AND ${live}`;
  const [recent, owed] = await Promise.all([
    /* By the order's own date OR by a recent COMPLETE: the day after counts from COMPLETE, and an order's planned date is
       not always the day the wood went out (a rescheduled stop, a fixture dated ahead). */
    db.prepare(
      `SELECT ${cols} FROM orders o
        WHERE ${base}
          AND ( (COALESCE(o.planned_date, o.requested_date) <= ? AND COALESCE(o.planned_date, o.requested_date) >= ?)
             OR EXISTS (SELECT 1 FROM route_stops s JOIN completion_events c ON c.route_stop_id = s.id
                         WHERE s.order_id = o.id AND c.event_type = 'COMPLETE'
                           AND COALESCE(c.client_created_at, c.server_received_at) >= ?) )
        ORDER BY COALESCE(o.planned_date, o.requested_date) ASC LIMIT ?`
    ).bind(today, since, sinceIso, limit).all().catch(() => ({ results: [] })),
    /* A thank-you does not age out with the delivery. */
    db.prepare(
      `SELECT ${cols} FROM orders o
        WHERE ${live}
          AND ( EXISTS (SELECT 1 FROM communication_events c WHERE c.order_id = o.id AND c.type = ?)
             OR EXISTS (SELECT 1 FROM review_matches m JOIN review_events re ON re.id = m.review_event_id
                         WHERE m.order_id = o.id AND m.status IN ('MATCHED', 'CONFIRMED')
                           AND NOT EXISTS (SELECT 1 FROM review_thankyous t WHERE t.review_event_id = re.id)) )
          AND NOT EXISTS (SELECT 1 FROM communication_events c2 WHERE c2.order_id = o.id AND c2.type = ? AND c2.status = 'SENT')
        LIMIT ?`
    ).bind(REVIEW_ALREADY_REVIEWED, THANK_YOU_SENT, 50).all().catch(() => ({ results: [] }))
  ]);
  const seen = new Set();
  const out = [];
  for (const o of [...(recent.results || []), ...(owed.results || [])]) {
    if (seen.has(o.id)) continue;
    seen.add(o.id);
    /* THE FIRST TRUCKLOAD OF A HAND-SPLIT ORDER IS NOT ITS OWN DELIVERY (release-c-1, owner 2026-10-16: the review is
       asked on the LAST trip only). Its $0 half (split-trips.mjs: two orders naming each other) gets no check-in and
       no review request; the paying half, the last trip, carries both. */
    if (isZeroTrip(o) && mentionedOrderIds(o).length && await splitPartner(db, o).catch(() => null)) continue;
    out.push(o);
  }
  return out;
}

/* THE STATE OF EVERY DELIVERY GIVEN, bulk. */
export async function dayAfterStates(db, orders, { today, actor = null } = {}) {
  const facts = await readFacts(db, orders, { today });
  return orders.map((o) => stateFor(o, facts, { today, actor }));
}

/* ONE DELIVERY (the order sheet). */
export async function followUpFor(db, order, { today, actor = null } = {}) {
  if (!order || !order.id || !today) return null;
  /* The first truckload of a hand-split order: its follow-up is the paying (last) trip's (release-c-1). */
  if (isZeroTrip(order) && mentionedOrderIds(order).length && await splitPartner(db, order).catch(() => null)) return null;
  const [s] = await dayAfterStates(db, [order], { today, actor });
  return s;
}

/* THE QUEUE: one item per delivery, each with its single next step.
 *
 * ORDERING, the part that matters most:
 *   1. A customer HSF had to fix something for (their issue is resolved) goes first.
 *   2. Then what has waited longest (overdue), so nobody ages out of the window unasked.
 *   3. Then what is due today.
 * `urgent` is not "older than N days"; the only thing here that is genuinely urgent is somebody
 * whose problem was fixed and who is still owed a word. (An OPEN issue is not in this queue at all:
 * it is the service-recovery card.) */
export const BANDS = { ISSUE: 'OPEN_ISSUE', NEW: 'NEW', BACKLOG: 'BACKLOG' };

export async function followUpQueue(db, { today, limit = 150, actor = null } = {}) {
  if (!today) return emptyQueue();
  const orders = await candidates(db, { today, limit });
  const [states, consent] = await Promise.all([dayAfterStates(db, orders, { today, actor }), readConsent(db)]);
  const byId = new Map(orders.map((o) => [o.id, o]));

  const owed0 = states.filter((s) => s.step);
  /* A CUSTOMER WHO OWES GETS ONE TEXT A DAY (money-texts-1, coordinator 2026-10-25): while a money text is due or was sent
     today, the check-in waits; once the money is in it comes back on a later day. Counted (`money_held`), never dropped. */
  const holds = await moneyHolds(db, owed0.filter((s) => s.step === STEPS.FOLLOW_UP).map((s) => s.order_id), today)
    .catch(() => new Set());
  const moneyHeld = owed0.filter((s) => s.step === STEPS.FOLLOW_UP && holds.has(s.order_id));
  const owed = owed0.filter((s) => !(s.step === STEPS.FOLLOW_UP && holds.has(s.order_id)));
  const suppressedOf = (s) => suppressionFor(consent, s.phone, 'FOLLOW_UP');
  const due = owed.filter((s) => !suppressedOf(s));
  const suppressed = owed.filter((s) => suppressedOf(s)).map((s) => ({ ...s, suppressed_reason: suppressedOf(s) }));

  const band = (s) => s.had_issue ? BANDS.ISSUE : (s.backlog ? BANDS.BACKLOG : BANDS.NEW);
  const rank = { [BANDS.ISSUE]: 0, [BANDS.BACKLOG]: 1, [BANDS.NEW]: 2 };
  const items = due.map((s) => ({ ...s, band: band(s), phone: s.phone || (byId.get(s.order_id) || {}).phone || null }))
    .sort((a, b) => (rank[a.band] - rank[b.band]) || (b.days_overdue - a.days_overdue) ||
      String(a.due_date || '').localeCompare(String(b.due_date || '')));

  const oldest = items.length ? items.reduce((o, f) => (f.days_overdue > o.days_overdue ? f : o), items[0]) : null;
  const expiredCount = states.filter((s) => s.hold === 'EXPIRED').length;

  const awaiting = await followUpsAwaitingReply(db, { today });
  return {
    count: items.length,
    items,
    suppressed,
    /* Sent, and waiting on an answer. Not part of `count`. */
    awaiting_reply: awaiting,
    awaiting_count: awaiting.length,
    /* Past the window and never asked: counted, never dropped silently. */
    expired_count: expiredCount,
    /* Check-ins waiting on money (money-texts-1): the order ids, back once paid. */
    money_held: moneyHeld.map((s) => s.order_id),
    window_days: WINDOW_DAYS,
    oldest_date: oldest ? oldest.delivered_date : null,
    oldest_days_ago: oldest ? oldest.days_ago : null,
    overdue_count: items.filter((f) => f.days_overdue >= 1).length,
    backlog_count: items.filter((f) => f.band === BANDS.BACKLOG).length,
    new_count: items.filter((f) => f.band === BANDS.NEW).length,
    issue_count: items.filter((f) => f.band === BANDS.ISSUE).length,
    by_step: {
      FOLLOW_UP: items.filter((f) => f.step === STEPS.FOLLOW_UP).length,
      REVIEW_REQUEST: items.filter((f) => f.step === STEPS.REVIEW_REQUEST).length,
      THANK_YOU: items.filter((f) => f.step === STEPS.THANK_YOU).length,
      REFERRAL_ASK: items.filter((f) => f.step === STEPS.REFERRAL_ASK).length
    }
  };
}

function emptyQueue() {
  return { count: 0, items: [], suppressed: [], awaiting_reply: [], awaiting_count: 0, expired_count: 0,
    window_days: WINDOW_DAYS, oldest_date: null, oldest_days_ago: null, overdue_count: 0, backlog_count: 0,
    new_count: 0, issue_count: 0, by_step: { FOLLOW_UP: 0, REVIEW_REQUEST: 0, THANK_YOU: 0, REFERRAL_ASK: 0 } };
}

/* SENT, AND NOBODY HAS SAID WHAT CAME BACK (P5B). A check-in that has gone out leaves the due list
   at once, but "what did they say?" arrives hours later and had nowhere to live. These are the ones
   waiting on that answer. It expires on its own: silence is a legitimate outcome. */
export async function followUpsAwaitingReply(db, { today, days = 7 } = {}) {
  if (!today) return [];
  const since = (businessDayRange(addDays(today, -days)) || {}).startIso || (addDays(today, -days) + 'T00:00:00.000Z');
  const { results = [] } = await db.prepare(
    `SELECT c.order_id, c.occurred_at, o.customer_name, o.phone
       FROM communication_events c
       JOIN orders o ON o.id = c.order_id
      WHERE c.type = ? AND c.status = 'SENT' AND c.occurred_at >= ?
        AND o.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM communication_events x
                         WHERE x.order_id = c.order_id
                           AND x.type IN (${OUTCOME_TYPES.map(() => '?').join(',')}))
      GROUP BY c.order_id
      ORDER BY c.occurred_at DESC`
  ).bind(FOLLOW_UP_SENT, since, ...OUTCOME_TYPES).all().catch(() => ({ results: [] }));
  return results.map((r) => ({ order_id: r.order_id, customer_name: r.customer_name, phone: r.phone, sent_at: r.occurred_at }));
}

/* THE ONE CARD'S WORDS ON TODAY: a count first, because that is the whole decision. */
export function queueTitle(count) {
  return 'DAY-AFTER TEXTS: ' + (count || 0);
}

export function queueDetail(q) {
  if (!q || !q.count) return 'Nobody is owed a text.';
  const s = q.by_step || {};
  const bits = [];
  if (q.issue_count) {
    bits.push(q.issue_count === 1 ? '1 had a problem HSF fixed, they come first'
      : q.issue_count + ' had problems HSF fixed, they come first');
  }
  if (s.FOLLOW_UP) bits.push(s.FOLLOW_UP + (s.FOLLOW_UP === 1 ? ' check-in' : ' check-ins'));
  if (s.REVIEW_REQUEST) bits.push(s.REVIEW_REQUEST + (s.REVIEW_REQUEST === 1 ? ' review request' : ' review requests'));
  if (s.THANK_YOU) bits.push(s.THANK_YOU + (s.THANK_YOU === 1 ? ' thank-you' : ' thank-yous'));
  if (s.REFERRAL_ASK) bits.push(s.REFERRAL_ASK + (s.REFERRAL_ASK === 1 ? ' referral ask' : ' referral asks'));
  if (q.overdue_count) bits.push(q.overdue_count + ' overdue');
  return bits.join(' · ') + '. HSF does not send these, you do.';
}

/* FOLLOW-UPS THAT NO LONGER NEED DOING (P1). The exact complement of the due list matters: an
   obligation raised by one rule and closed by a narrower one is how a task sticks for ever. The
   per-order obligations P5A raised are discharged here; the queue card carries them all now. */
export async function followUpsSettled(db, { dueOrderIds = [] } = {}) {
  const due = new Set(dueOrderIds);
  const { results = [] } = await db.prepare(
    `SELECT entity_id FROM operator_obligations
      WHERE type = 'CUSTOMER_FOLLOW_UP' AND completed_at IS NULL`
  ).all().catch(() => ({ results: [] }));
  return results.map((r) => r.entity_id).filter((id) => id && !due.has(id));
}

export function outcomeWords(type) {
  if (type === OUTCOMES.ALL_GOOD) return 'They said it was fine.';
  if (type === OUTCOMES.PROBLEM) return 'They reported a problem.';
  if (type === OUTCOMES.NO_REPLY) return 'They did not respond. Nothing more is asked of them.';
  return null;
}
