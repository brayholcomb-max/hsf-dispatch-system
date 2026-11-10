/* YESTERDAY'S DELIVERIES: THE FOLLOW-UP TEXTS (followups-card-1, owner 2026-10-17).
 *
 * Lyle, Saturday 10/17: "I still do not have a way to know who got orders yesterday so I can send a follow up text to
 * get our five star reviews... I've been asking for this forever." The texts were owed all along (production: 30, back
 * to 9/19); they lived behind Customer messages and its filters, and TODAY carried one line for Bray only.
 *
 * THIS IS A VIEW OF THE ONE DAY-AFTER QUEUE, NOT A SECOND ONE. The rows are message-queue.mjs's day-after items (built
 * from customer-follow-up.mjs followUpQueue): same keys, same single next step per delivery (check-in, else review
 * request, else thank-you), same words, same TEXT / I SENT IT path. What this decides is only the grouping:
 *
 *   THE CARD     the NEWEST delivery day with a text owed, if it was 1 to 6 days ago. "Yesterday's deliveries: N
 *                follow-up texts" when that day was yesterday; on the Monday after a Saturday, "Saturday's deliveries".
 *   OLDER        everything else owed (an earlier delivery day, or a delivery 7 or more days back), newest first, as ONE
 *                line, "N older follow-ups". Its SEND opens the rows.
 *   SKIP         SKIP ALL OLDER THAN 7 DAYS covers the older rows whose delivery was MORE than 7 days ago, never a
 *                thank-you (that is owed because a review has just arrived, whatever the delivery's age). It records
 *                FOLLOW_UP_SKIPPED through the existing skip (POST /api/operator/comms { skip, whole }) and sends nothing.
 *
 *   BADGE        (today-truth-1, owner 2026-11-10: TODAY said 34 when 33 were 10-23 days old) only the rows that came due
 *                in the last SKIP_OLDER_THAN_DAYS days count on TODAY's Follow-up texts path (`badge`). Older rows stay
 *                on the path, in the run and behind SKIP ALL OLDER exactly as before; they just stop counting. See
 *                inTodayBadge for what "came due" means per step.
 *
 * Shared, not split by owner: Lyle (OPERATOR) and Bray (BRAY) get the same rows; only the sender's name in the words
 * differs. A send or skip by either is gone for both, because both read this from the server. */
import { messageQueue, DAY_AFTER_TYPES } from './message-queue.mjs';
import { daysBetween, dayOfWeek, businessToday } from './business-date.mjs';

export const SKIP_OLDER_THAN_DAYS = 7;
/* The newest delivery day is the card only while it is within this many days (so "Saturday's" never means two weeks
   ago, and never the same weekday as today). */
const LATEST_WITHIN_DAYS = 6;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STEP_WORDS = { FOLLOW_UP: 'Check-in', REVIEW_REQUEST: 'Review request', THANK_YOU: 'Thank-you', REFERRAL_ASK: 'Ask them to share' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* "Yesterday's" / "Saturday's" for the card's day. */
export function dayPossessive(date, today) {
  const n = daysBetween(date, today);
  if (n === 1) return "Yesterday's";
  const d = dayOfWeek(date);
  return d === null ? null : WEEKDAYS[d] + "'s";
}

/* "Sat, Oct 3": the day on an older row. */
function shortDay(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  const d = dayOfWeek(date);
  return m && d !== null ? WEEKDAYS[d].slice(0, 3) + ', ' + MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]) : null;
}

/* WHO DELIVERED IT, for the row: the driver whose phone recorded it; else the driver the route had, said as such; never
   a guess dressed as a fact. */
function driverOf(it) {
  const by = (it.source && it.source.delivered_by) || null;
  const first = (name) => String(name || '').trim().split(/\s+/)[0] || null;
  if (it.driver_first_name) return { first: it.driver_first_name, words: it.driver_first_name };
  if (by && by.driver_name) return { first: null, words: first(by.driver_name) + ' (on the route)' };
  return { first: null, words: 'Driver not recorded' };
}

/* DOES THIS ROW COUNT ON TODAY'S BADGE (today-truth-1)? A row counts while it came due within SKIP_OLDER_THAN_DAYS:
     THANK_YOU     always (it is owed because a review just arrived, whatever the delivery's age; never bulk-skipped).
     REFERRAL_ASK  from its own due day (the share ask is due a week after the check-in by design, so the delivery's age
                   would never let it count).
     the rest      from the delivery day, the same clock as SKIP ALL OLDER THAN 7 DAYS: what that button would skip
                   never counts.
   An undated row counts (nothing says it is old). */
export function inTodayBadge(r, today) {
  if (!r) return false;
  if (r.type === 'THANK_YOU') return true;
  const from = r.type === 'REFERRAL_ASK' ? (r.due_date || r.delivery_date) : r.delivery_date;
  const age = from && today ? daysBetween(from, today) : null;
  return age === null || age <= SKIP_OLDER_THAN_DAYS;
}

/* One row: the queue's own item, without its heavy source object, plus what the card prints. */
function rowOf(it, today) {
  const { source, ...rest } = it;
  const drv = driverOf(it);
  const daysAgo = it.delivery_date ? daysBetween(it.delivery_date, today) : null;
  return {
    ...rest,
    driver_first_name: drv.first, driver_words: drv.words,
    step_words: STEP_WORDS[it.type] || it.type,
    days_ago: daysAgo,
    day_words: shortDay(it.delivery_date),
    in_badge: inTodayBadge(it, today)
  };
}

/* THE CARD, from the queue's day-after items (pure, so a test can pin every case). */
export function dayAfterCard(items, { today } = {}) {
  const owed = (items || []).filter((i) => DAY_AFTER_TYPES.has(i.type)).map((i) => rowOf(i, today));
  const dated = owed.filter((r) => r.days_ago !== null && r.days_ago >= 1 && r.days_ago <= LATEST_WITHIN_DAYS);
  const latest = dated.reduce((m, r) => (!m || r.delivery_date > m ? r.delivery_date : m), null);
  const rows = latest ? owed.filter((r) => r.delivery_date === latest) : [];
  const olderRows = owed.filter((r) => rows.indexOf(r) === -1)
    .sort((a, b) => String(b.delivery_date || '').localeCompare(String(a.delivery_date || '')));
  /* Never in bulk: a thank-you (a review just arrived) or step 3, which is ALWAYS a week old by design (followup-seq-2). */
  const skippable = olderRows.filter((r) => r.type !== 'THANK_YOU' && r.type !== 'REFERRAL_ASK' && r.days_ago !== null && r.days_ago > SKIP_OLDER_THAN_DAYS)
    .map((r) => ({ key: r.key, order_id: r.order_id, type: r.type, delivery_date: r.delivery_date }));
  const olderWords = olderRows.length === 1 ? '1 older follow-up' : olderRows.length + ' older follow-ups';
  const latestWords = latest ? dayPossessive(latest, today) : null;
  const title = rows.length
    ? latestWords + ' deliveries: ' + rows.length + (rows.length === 1 ? ' follow-up text' : ' follow-up texts')
    : (olderRows.length ? olderWords : null);
  const badge = owed.filter((r) => r.in_badge).length;
  return {
    today,
    owed: owed.length,
    /* What TODAY's path counts (today-truth-1); `owed` is still every row the path opens. */
    badge,
    badge_days: SKIP_OLDER_THAN_DAYS,
    title,
    latest_date: latest,
    latest_words: latestWords,
    rows,
    older: {
      count: olderRows.length,
      words: olderRows.length ? olderWords : null,
      rows: olderRows,
      skip_days: SKIP_OLDER_THAN_DAYS,
      skippable,
      /* Older rows past the badge's 7 days: on the path, not on its count. */
      not_counted: olderRows.filter((r) => !r.in_badge).length
    },
    sending: 'HSF sends nothing. TEXT, send it from your phone, then tap I SENT IT.'
  };
}

/* THE CARD FOR WHOEVER IS LOOKING. `actor` only signs the words (Lyle as Lyle, Bray as Bray). */
export async function followUpsCard(db, actor, { today = null, now = Date.now(), quietHours = true } = {}) {
  const day = today || businessToday();
  const q = await messageQueue(db, actor, { today: day, dayAfterOnly: true, now, quietHours });
  return dayAfterCard(q.items, { today: day });
}
