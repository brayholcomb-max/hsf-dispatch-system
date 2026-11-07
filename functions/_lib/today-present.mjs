/* WHAT TODAY SHOWS (books-rhythm-1, Operator 5.0H.132.0; owner 2026-10-22).
 *
 * The owner opened TODAY and counted 33 items, many of them stale: day reviews from 10/11, "164 reviews are not matched"
 * while the review feed is not connected, group-text cards for days that were already staffed, a "tip looks wrong" from a
 * week ago. Every one of them was a real record and none of them was something to do today. Nothing here deletes or closes
 * an obligation; it decides how TODAY presents the list it was given:
 *
 *   BOOKS      the per-day DAY_REVIEW, EMPLOYEE_OWED, PAY_HOURS_NEEDED, PAYMENT_NEEDS_VERIFICATION, payment checks and tip
 *              questions about the days whose books are still open become ONE card, "Books to close: N days, $X owed to M
 *              drivers", which opens CLOSE THE BOOKS. They are tagged folded_under BOOKS and drawn inside that card.
 *   ELSEWHERE  review matching while the Google feed is not connected and no unmatched review is about a delivery in the
 *              last 14 days; a driver group-text card for a day that is not short. They stay on their own screens
 *              (Reviews, Schedule) and are tagged folded_under ELSEWHERE with where they live.
 *   LATER      past the first TODAY_LIMIT cards in priority order, the rest are behind "N more that can wait".
 *
 * The tags ride on the cards in needs_you, so every reader of the list still sees every card. */
import { booksCardTitle } from './books.mjs';
import { addDays } from './business-date.mjs';
import { storedStaffing } from './staffing-refresh.mjs';

export const TODAY_LIMIT = 10;
/* The same worst-first ranking as TODAY (today.js SEVERITY_RANK). */
const SEVERITY_RANK = { CRITICAL: 0, HARD: 1, WARN: 2, INFO: 3 };
export const RECENT_REVIEW_DAYS = 14;
export const BOOKS_TYPES = new Set(['OBLIGATION_DAY_REVIEW', 'EMPLOYEE_OWED', 'PAY_HOURS_NEEDED', 'PAYMENT_NEEDS_VERIFICATION',
  'PAYMENT_PROBLEMS',
  'OBLIGATION_VERIFY_PAYMENT', 'OBLIGATION_FOLLOW_UP_UNPAID', 'TIP_LOOKS_WRONG', 'TIP_BALANCE_OPEN', 'RETURN_TIME_REQUIRED',
  'PAY_START_NOT_CHOSEN', 'POSSIBLE_DUPLICATE_WORK']);
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/* The day a books card is about, when it says: null for the totals (owed, payments to verify). */
export function booksCardDay(n, { entryDay = new Map() } = {}) {
  if (n.obligation_type === 'DAY_REVIEW' && ISO.test(String(n.entity_id))) return String(n.entity_id);
  if (n.entity_type === 'revenue_entry' && entryDay.has(String(n.entity_id))) return entryDay.get(String(n.entity_id));
  for (const k of ['work_date', 'route_date', 'delivery_date']) if (ISO.test(String(n[k] || ''))) return String(n[k]);
  if (Array.isArray(n.days) && n.days.length) return n.days.slice().sort()[n.days.length - 1];
  return null;
}

/* PURE: tag the cards and build the books card. `summary` is booksSummary(); `reviewsVisible` and `shortDays` are read by
   the caller. Returns { booksCard, folded: { BOOKS, ELSEWHERE, LATER } }. Mutates the cards it tags. */
export function presentToday(needs, { today, summary = null, entryDay = new Map(), reviewsVisible = true, shortDays = null, limit = TODAY_LIMIT, isOtherThing = () => true } = {}) {
  const folded = { BOOKS: 0, ELSEWHERE: 0, LATER: 0 };
  const open = new Set((summary && summary.dates) || []);
  let booksCard = null;
  if (summary && summary.days > 0) {
    const inBooks = [];
    for (const n of needs) {
      /* A Zelle to check against Chase is its own card (pay-wood-1): it may need a text to the customer today. */
      /* pay-later-1: "Awaiting payment" 24 h after the pay link is a text for Lyle today, never folded into the books. */
      if (n.urgent || n.folded_under || n.zelle || n.pay_later || !BOOKS_TYPES.has(String(n.type))) continue;
      const day = booksCardDay(n, { entryDay });
      if (day === null ? true : (open.has(day) || day < today)) inBooks.push(n);
    }
    for (const n of inBooks) { n.folded_under = 'BOOKS'; folded.BOOKS += 1; }
    /* THE CARD IS AS HARD AS THE WORST CARD IT STANDS FOR (release-k-1 gate, 0f3eb08 round 1). TODAY puts it where its
       first folded card was, and the list is ranked worst-first: a WARN card standing in front of the HARD day-review
       it folded broke "nothing urgent hides below something routine" (durable-state) in the gate's crowded database. */
    const worst = inBooks.reduce((s, n) => ((SEVERITY_RANK[n.severity] ?? 9) < SEVERITY_RANK[s] ? n.severity : s), 'WARN');
    booksCard = {
      severity: worst, type: 'BOOKS_TO_CLOSE', title: booksCardTitle(summary),
      detail: (summary.days === 1 ? 'One delivery day' : summary.days + ' delivery days') + ' to close: money in, hours, reviews, then the pay texts and your sheet rows.' +
        (summary.hours_missing ? ' ' + summary.hours_missing + (summary.hours_missing === 1 ? ' driver-day needs' : ' driver-days need') + ' hours from you first.' : ''),
      recommended_action: 'Open CLOSE THE BOOKS.',
      books: { from: summary.from, to: summary.to, dates: summary.dates, days: summary.days, owed_cents: summary.owed_cents, drivers: summary.drivers, hours_missing: summary.hours_missing },
      folded_count: inBooks.length, card_action: 'books-open', card_keys: ['books:' + summary.from + ':' + summary.to],
      /* The cards it stands for travel inside it, so they stay one tap away even when TODAY's forty-card cap leaves some
         of them out of needs_you on a crowded morning. */
      inside: inBooks.map((n) => ({ ...n, folded_under: 'BOOKS', inside: undefined }))
    };
  }
  for (const n of needs) {
    if (n.urgent || n.folded_under) continue;
    if (n.obligation_type === 'MATCH_REVIEWER' && !reviewsVisible) { n.folded_under = 'ELSEWHERE'; n.lives_on = 'reviews'; folded.ELSEWHERE += 1; continue; }
    if (n.obligation_type === 'DRIVER_OUTREACH' && shortDays) {
      const day = String(n.entity_id || '').split('|')[0];
      if (ISO.test(day) && !shortDays.has(day)) { n.folded_under = 'ELSEWHERE'; n.lives_on = 'schedule'; folded.ELSEWHERE += 1; }
    }
  }
  /* LATER: what is left for the "Other things" pages, in the order TODAY already ranked it, past the limit. The books card
     counts as one of the limit. */
  let shown = booksCard ? 1 : 0;
  for (const n of needs) {
    if (n.urgent || n.folded_under || !isOtherThing(n)) continue;
    shown += 1;
    if (shown > limit) { n.folded_under = 'LATER'; folded.LATER += 1; }
  }
  return { booksCard, folded };
}

/* The reads presentToday needs, started together. */
export async function presentReads(db, needs, { today, feedConnected = false } = {}) {
  const entryIds = [...new Set(needs.filter((n) => n.entity_type === 'revenue_entry' && BOOKS_TYPES.has(String(n.type))).map((n) => String(n.entity_id)))];
  const entryP = entryIds.length
    ? db.prepare(`SELECT id, occurred_date FROM revenue_entries WHERE id IN (${entryIds.map(() => '?').join(',')})`).bind(...entryIds).all().catch(() => ({ results: [] }))
    : Promise.resolve({ results: [] });
  const wantReviews = needs.some((n) => n.obligation_type === 'MATCH_REVIEWER');
  const since = addDays(today, -RECENT_REVIEW_DAYS);
  const reviewP = wantReviews && !feedConnected
    ? db.prepare(`SELECT COUNT(*) AS n FROM review_matches m JOIN review_events e ON e.id = m.review_event_id
         LEFT JOIN route_stops s ON s.id = m.route_stop_id LEFT JOIN routes r ON r.id = s.route_id
        WHERE m.status = 'NEEDS_REVIEW' AND (r.route_date >= ? OR e.review_date >= ?)`).bind(since, since).first().catch(() => null)
    : Promise.resolve(null);
  const outreachDays = [...new Set(needs.filter((n) => n.obligation_type === 'DRIVER_OUTREACH').map((n) => String(n.entity_id || '').split('|')[0]).filter((d) => ISO.test(d)))];
  const shortP = Promise.all(outreachDays.map((d) => dayIsShort(db, d, needs).then((short) => [d, short]).catch(() => [d, true])));
  const [entries, review, shorts] = await Promise.all([entryP, reviewP, shortP]);
  const entryDay = new Map((entries.results || []).map((r) => [r.id, r.occurred_date]));
  const reviewsVisible = feedConnected || !wantReviews || (review ? Number(review.n) > 0 : true);
  const shortDays = new Set(shorts.filter(([, s]) => s).map(([d]) => d));
  return { entryDay, reviewsVisible, shortDays };
}

/* A day is short when the stored staffing answer says another driver is REQUIRED. With no stored answer, the outreach card's
   own urgency says it: HIGH is "the day needs these drivers", NORMAL is only asking who could drive if needed. A day whose
   every booked order is on an approved route is staffed. */
async function dayIsShort(db, date, needs) {
  const stored = await storedStaffing(db, date).catch(() => null);
  const decision = stored && stored.decision;
  if (decision && decision.state) return decision.state === 'REQUIRED';
  const unrouted = await db.prepare(
    `SELECT COUNT(*) AS n FROM orders o WHERE COALESCE(o.planned_date, o.requested_date) = ? AND o.archived_at IS NULL
        AND UPPER(COALESCE(o.order_status, '')) NOT IN ('CANCELED', 'CANCELLED', 'VOID', 'COMPLETED')
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND NOT EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = o.id AND r.route_date = ? AND r.status = 'APPROVED')`)
    .bind(date, date).first().catch(() => null);
  if (unrouted && Number(unrouted.n) === 0) return false;
  const card = needs.find((n) => n.obligation_type === 'DRIVER_OUTREACH' && String(n.entity_id || '').split('|')[0] === date);
  return !card || card.severity === 'HARD' || card.severity === 'CRITICAL';
}
