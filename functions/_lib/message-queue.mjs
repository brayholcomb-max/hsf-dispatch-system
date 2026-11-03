/* ONE SHARED CUSTOMER-MESSAGE QUEUE (customer-messaging-1, 2026-10-06).
 *
 * THE MEASUREMENT THAT ASKED FOR THIS. On 10/06: 14 follow-ups were due, the oldest 10 days, and no
 * FOLLOW_UP_SENT had ever been recorded. 10/03 had 0 of 9 day-before texts recorded: Friday's list was
 * empty because the routes were only approved on Saturday, and a list that is empty looks finished.
 * 13 of 14 drafts opened with a "Mr." nobody had chosen. The follow-up sheet cost ~110 serial D1 round
 * trips (~5 s on production), and reorder asks sat on the ORDERS screen above the active orders.
 *
 * WHAT THIS IS. One list, for Bray and Lyle alike, of every customer message that is owed, derived on
 * read from the truth that already exists. Nothing here is a second copy of that truth:
 *
 *   ACK / DAY_BEFORE / DAY_BEFORE_UPDATE   messages.mjs customerMessagesDue (route, snapshot)
 *   FOLLOW_UP / REVIEW_REQUEST / THANK_YOU customer-follow-up.mjs followUpQueue (the day-after: one item
 *                                          per delivery, always its single next step)
 *   SENIOR_REMAINING                       senior-remaining.mjs: 24 h after a Senior delivery, what is left of it
 *   REORDER                                repeat-revenue.js reorderView (reorder_opportunities). No
 *                                          REORDER_FOLLOW_UP since OWNER 2026-11-03 (one text, then done)
 *   WAITING ON APPROVED PLAN               orders due tomorrow (and the next days) with no approved stop
 *   SENT / SKIPPED                         communication_events (and reorder_opportunities.state)
 *   SUPPRESSED                             contact_consent_events (STOP, wrong number, not interested)
 *   the owner's edited words               customer_message_edits (0089), the only new record
 *
 * Sending is still a person on their own phone. Opening or copying is never "sent": only I SENT IT,
 * recorded by the existing endpoints with their idempotency, and then the message is gone for both
 * owners because the next read finds the communication_events row.
 *
 * STATUS, one per message:
 *   READY            the words are ready to send (or need a name/phone fixed first: blocked_reason)
 *   WAITING_ON_PLAN  a day-before text for a delivery whose route is not approved yet. No window is
 *                    invented: there is no draft until the plan exists.
 *   STALE            PLAN_CHANGED: the customer was told something the approved plan no longer says
 *                    (REVIEW UPDATE). DRAFT_MAY_BE_STALE: the owner edited the words and the facts
 *                    under them changed since (REBUILD DRAFT / KEEP MY EDIT). Never silently sent.
 *   SUPPRESSED       a recorded STOP / wrong number (every message) or "not interested" (reorder).
 *   SENT, SKIPPED    history, behind an expand.
 */
import { customerMessagesDue } from './messages.mjs';
import { followUpQueue } from './customer-follow-up.mjs';
import { salutationForOrder, customerNameParts, NAME_REQUIRED_WORDS } from './customer-name.mjs';
import { businessToday, businessDayRange, addDays, businessDate } from './business-date.mjs';
import { dayBeforeDeliveryDate } from './day-before.mjs';
import { normalizePhone } from './canonical.mjs';
import { newId, nowIso } from './db.mjs';
import { moneyMessages, KIND_WORDS as MONEY_KIND_WORDS, MONEY_SENT_TYPES, dollars, ZELLE_EMAIL } from './money-texts.mjs';
import { QUIET_TYPES, isQuietHours, sendWindow, SEND_AFTER_WORDS } from './quiet-hours.mjs';
import { seniorRemainingTexts, SENIOR_REMAINING, SENIOR_REMAINING_SENT } from './senior-remaining.mjs';
export { QUIET_TYPES, isQuietHours } from './quiet-hours.mjs';

export const STATUS = Object.freeze({
  READY: 'READY', WAITING_ON_PLAN: 'WAITING_ON_PLAN', SENT: 'SENT', SKIPPED: 'SKIPPED',
  STALE: 'STALE', SUPPRESSED: 'SUPPRESSED'
});
/* 12-HOUR TIMES AND DAYS IN WORDS (walkthrough 2026-10-22, finding 14: "Delivery tomorrow, send before 18:00"). The
   setting is stored as "18:00"; a person reads "6 PM". */
export function twelveHour(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return String(hhmm || '');
  const h = Number(m[1]), mm = Number(m[2]);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return h12 + (mm ? ':' + String(mm).padStart(2, '0') : '') + ' ' + (h < 12 ? 'AM' : 'PM');
}
const QW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const QM = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/* "Sat, Oct 24" from 2026-10-24; anything else as it came. */
export function queueDayWords(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return String(date || '');
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
  return QW[d.getUTCDay()] + ', ' + QM[+m[2] - 1] + ' ' + (+m[3]);
}

export const BUCKETS = Object.freeze({ OVERDUE: 'OVERDUE', TODAY: 'TODAY', UPCOMING: 'UPCOMING' });
/* WAITING_ANSWER (operator-walkthrough-fixes-1): a check-in went out and the customer has not answered. Nothing is owed to
   them, so it is never "due today" or "4 days late": Customer messages lists it apart, as the follow-up path does. */
const BUCKET_RANK = { OVERDUE: 0, TODAY: 1, UPCOMING: 2, WAITING_ANSWER: 3 };

/* Consent as recorded lives in contact-consent.mjs (the follow-up queue reads it too). */
export { PROMOTIONAL, consentByPhone, suppressionFor } from './contact-consent.mjs';
import { consentByPhone, suppressionFor, PROMOTIONAL } from './contact-consent.mjs';

export const TYPE_WORDS = {
  ACK: 'Order received', DAY_BEFORE: 'Day-before text', DAY_BEFORE_UPDATE: 'Plan changed',
  FOLLOW_UP: 'Day-after check-in', REVIEW_REQUEST: 'Review request', THANK_YOU: 'Thank-you', REFERRAL_ASK: 'Referral ask',
  REORDER: 'Reorder ask', REORDER_FOLLOW_UP: 'Reorder follow-up', SENIOR_REMAINING: 'Senior: what is left',
  /* money-texts-1: what HSF texts about money (money-texts.mjs). */
  ...MONEY_KIND_WORDS
};
/* The money texts (money-texts-1). I SENT IT for these goes to messages-due. */
export const MONEY_TYPES = new Set(Object.keys(MONEY_KIND_WORDS));
/* The three steps of the day after. One item per delivery, never two for the same one. */
export const DAY_AFTER_TYPES = new Set(['FOLLOW_UP', 'REVIEW_REQUEST', 'THANK_YOU', 'REFERRAL_ASK']);

/* THE DRAFT VERSION: a short fingerprint of the facts a draft says (greeting, driver, window, day,
   package...), never of the sender's name, so the same draft read by Lyle and by Bray is the same
   version. When it moves, an owner's edit made against the old one may be stale. */
export function draftVersion(parts) {
  const s = JSON.stringify(parts);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return 'v' + h.toString(16).padStart(8, '0');
}

/* A timestamp's Georgia business day (customer-messaging-2 on live main's Georgia-day fix): an ISO
   instant's .slice(0, 10) is its UTC date, which from 8 PM Eastern is already tomorrow. A plain
   YYYY-MM-DD passes through unchanged. */
const geoDay = (ts, fallback) => {
  const s = String(ts || '');
  if (!s) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return businessDate(Date.parse(s)) || s.slice(0, 10);
};
const dayNum = (d) => Math.floor(Date.parse(String(d).slice(0, 10) + 'T12:00:00Z') / 86400000);
const daysBetween = (a, b) => dayNum(b) - dayNum(a);

/* The latest edit row per message key. */
export async function latestEdits(db, keys) {
  const out = new Map();
  if (!keys.length) return out;
  const { results = [] } = await db.prepare(
    `SELECT * FROM customer_message_edits WHERE data_mode = 'PRODUCTION'
      AND message_key IN (${keys.map(() => '?').join(',')}) ORDER BY edited_at, rowid`)
    .bind(...keys).all().catch(() => ({ results: [] }));
  for (const r of results) out.set(r.message_key, r);
  return out;
}

/* Orders due tomorrow or in the next six days whose delivery has no approved, pending stop: the
   day-before text cannot be written yet (no window is invented), but the customer is not forgotten. */
async function waitingOnPlan(db, today) {
  const tomorrow = dayBeforeDeliveryDate(today);
  const last = addDays(today, 7);
  const { results = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.title, o.phone, o.revision,
            COALESCE(o.planned_date, o.requested_date) AS delivery_date,
            (SELECT r.status FROM route_stops s JOIN routes r ON r.id = s.route_id
              WHERE s.order_id = o.id AND r.route_date = COALESCE(o.planned_date, o.requested_date)
                AND r.status != 'CANCELED' AND UPPER(s.status) != 'CANCELED'
              ORDER BY r.updated_at DESC LIMIT 1) AS route_status
       FROM orders o
      WHERE o.archived_at IS NULL
        AND COALESCE(o.pre_cutover, 0) = 0
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.practice_session_id IS NULL
        AND UPPER(COALESCE(o.order_status, '')) NOT IN ('COMPLETED', 'CANCELED', 'CANCELLED')
        AND COALESCE(o.planned_date, o.requested_date) BETWEEN ? AND ?
        AND NOT EXISTS (
          SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
           WHERE s.order_id = o.id AND r.status = 'APPROVED' AND s.status = 'PENDING'
             AND r.route_date = COALESCE(o.planned_date, o.requested_date))
        AND NOT EXISTS (
          SELECT 1 FROM communication_events c
           WHERE c.order_id = o.id AND c.type IN ('DAY_BEFORE_SENT', 'DAY_BEFORE_UPDATE_SENT') AND c.status = 'SENT'
             AND c.occurred_at >= ?)
      ORDER BY delivery_date, o.created_at`
  ).bind(tomorrow, last, addDays(today, -7) + 'T00:00:00.000Z').all();
  return { tomorrow, rows: results };
}

/* THE QUEUE. `actor` decides only the sender's name inside the words (Lyle signs as Lyle, Bray as
   Bray); what is owed, and to whom, is the same for both. */
export async function messageQueue(db, actor, { today: asOf = null, reorders = null, dayAfterOnly = false, now = Date.now(), quietHours = true } = {}) {
  const today = asOf || businessToday();
  /* `dayAfterOnly` is the one-at-a-time sheet (day-after-1): only the day after, so it does not pay for the
     acknowledgments, the day-before texts and the reorders it will not show. */
  const [due, follow, rr, waiting, consentRows, money, seniorLeft] = await Promise.all([
    dayAfterOnly ? Promise.resolve([]) : customerMessagesDue(db, actor, { today: asOf }),
    followUpQueue(db, { today, actor }),
    !dayAfterOnly && reorders ? reorders(today).catch((e) => ({ error: String(e && e.message || e) })) : Promise.resolve(null),
    dayAfterOnly ? Promise.resolve({ tomorrow: null, rows: [] }) : waitingOnPlan(db, today),
    db.prepare(`SELECT phone_key, scope, action, occurred_at FROM contact_consent_events
                 WHERE data_mode = 'PRODUCTION'`).all().then((r) => r.results || [], () => []),
    /* MONEY (money-texts-1): unpaid, short, paid-at-last and review-link texts. Not on the day-after sheet. */
    dayAfterOnly ? Promise.resolve({ texts: [] }) : moneyMessages(db, actor, { today }).catch(() => ({ texts: [] })),
    /* SENIOR (senior-remaining-1): 24 hours after a Senior delivery, what is left of it. Not on the day-after sheet. */
    dayAfterOnly ? Promise.resolve([]) : seniorRemainingTexts(db, { now }).catch(() => [])
  ]);
  const consent = consentByPhone(consentRows);
  const items = [];
  for (const m of money.texts || []) items.push(moneyItem(m, today));
  for (const t of seniorLeft || []) items.push(seniorRemainingItem(t, today));

  /* ---- what messages-due already owes: acknowledgments, day-before texts, plan changes ---- */
  for (const m of due) {
    const kind = m.kind === 'ACKNOWLEDGMENT' ? 'ACK' : m.kind;
    const key = kind === 'ACK' ? 'ACK:' + m.order_id : kind + ':' + (m.route_stop_id || m.order_id);
    const g = salutationForOrder({ customer_name: m.customer_name, title: m.customer_title });
    const isUpdate = kind === 'DAY_BEFORE_UPDATE';
    const version = draftVersion(kind === 'ACK'
      ? [kind, g.salutation, m.package, m.service, m.delivery_date]
          /* A confirmation that carries the fee (or asks for the address) is a different text: a saved edit of the plain
             one, or of an older figure, is stale for it. Appended only when present, so every other draft keeps its version. */
          .concat(m.ack_fee ? [m.ack_fee.kind, m.ack_fee.fee_cents, m.ack_fee.total_cents] : [])
      : [kind, g.salutation, m.driver_first_name || null, m.range_start_min, m.range_end_min, m.delivery_date]
          /* The kind of update changes the words (time, day, off): a saved edit of one is stale for another. Appended only
             to updates, so every other draft keeps the version it already has. */
          .concat(isUpdate && m.update_kind && m.update_kind !== 'TIME' ? [m.update_kind] : [])
          /* The day-before text names what they get and what they owe, and a two-trip text speaks for both trips
             (day-before-style-1): an edit saved against another package, total or pairing is stale. */
          .concat(kind === 'DAY_BEFORE' ? [m.package_words || null, m.total_cents ?? null, m.companion_order_id || null] : []));
    items.push({
      key, type: kind, order_id: m.order_id, route_stop_id: m.route_stop_id || null, reorder_id: null,
      customer: g.ok ? g.salutation : null, customer_name: m.customer_name || null, phone: m.phone || null,
      delivery_date: m.delivery_date || null,
      status: isUpdate ? STATUS.STALE : STATUS.READY,
      stale_kind: isUpdate ? 'PLAN_CHANGED' : null,
      stale_reason: isUpdate ? (m.change_summary || 'The approved plan changed after they were told.') : null,
      bucket: m.due_status === 'OVERDUE' ? BUCKETS.OVERDUE : BUCKETS.TODAY,
      urgent: isUpdate,
      /* The order's GEORGIA day, never its UTC date (an 8:30 PM order is tomorrow in UTC). */
      due_date: kind === 'ACK' ? geoDay(m.created_at, today) : today,
      why_due: kind === 'ACK' ? 'New order, not acknowledged yet'
        : (isUpdate ? 'Plan changed after the day-before text: ' + (m.change_summary || '')
          : 'Delivery ' + (m.delivery_date === dayBeforeDeliveryDate(today) ? 'tomorrow' : queueDayWords(m.delivery_date)) +
            (m.send_by ? ', send before ' + twelveHour(m.send_by) : '')),
      auto_draft: m.suggested_text || null, draft_version: version,
      plan_version: m.route_version !== undefined && m.route_version !== null ? Number(m.route_version) : null,
      blocked_reason: m.blocked_reason || null,
      source: m
    });
  }

  /* ---- waiting on an approved plan (spec 4): no window, no draft, one honest line ---- */
  for (const w of waiting.rows) {
    const g = salutationForOrder(w);
    const tomorrow = w.delivery_date === waiting.tomorrow;
    const dueDate = addDays(w.delivery_date, -1);
    items.push({
      key: 'DAY_BEFORE:order:' + w.id + ':' + w.delivery_date, type: 'DAY_BEFORE',
      order_id: w.id, route_stop_id: null, reorder_id: null,
      customer: g.ok ? g.salutation : null, customer_name: w.customer_name || null, phone: w.phone || null,
      delivery_date: w.delivery_date, status: STATUS.WAITING_ON_PLAN, stale_kind: null, stale_reason: null,
      bucket: tomorrow || dueDate <= today ? BUCKETS.TODAY : BUCKETS.UPCOMING, urgent: false,
      due_date: dueDate,
      /* The status pill already says WAITING ON APPROVED PLAN; the line says which day and why. */
      why_due: 'Delivery ' + (tomorrow ? 'tomorrow' : queueDayWords(w.delivery_date)) +
        (w.route_status ? ' (route is ' + String(w.route_status).toLowerCase() + ')' : ' (not on a route yet)'),
      auto_draft: null, draft_version: null, plan_version: null,
      blocked_reason: null, source: { order_id: w.id, delivery_date: w.delivery_date }
    });
  }

  /* ---- the day after: check-in, review request, thank-you (one item per delivery) ---- */
  for (const f of (follow.items || []).concat(follow.suppressed || [])) {
    const g = salutationForOrder({ customer_name: f.customer_name, title: f.title });
    const step = f.step;
    /* Step 3 (followup-seq-2) is due on its own day, a week after the check-in. A customer waiting to answer is not late:
       the review ask waits for them, so no OVERDUE words. */
    const reviewed = step === 'THANK_YOU' || step === 'REFERRAL_ASK';
    const waiting = !!f.awaiting_answer;
    const dueDate = step === 'REFERRAL_ASK' ? ((f.referral && f.referral.share_due) || today) : (reviewed ? today : (f.due_date || today));
    const late = daysBetween(dueDate, today);
    const by = f.delivered_by && f.delivered_by.basis === 'CONFIRMED_IN_APP' && f.delivered_by.driver_name
      ? 'Delivered by ' + f.delivered_by.driver_name : null;
    items.push({
      key: step + ':' + f.order_id, type: step, order_id: f.order_id, route_stop_id: null, reorder_id: null,
      customer: g.ok ? g.salutation : null, customer_name: f.customer_name || null, phone: f.phone || null,
      delivery_date: f.delivered_date || null, status: STATUS.READY, stale_kind: null, stale_reason: null,
      /* A customer HSF had to fix something for still leads (owner 2026-10-06), even while their answer is awaited. */
      bucket: waiting && f.band !== 'OPEN_ISSUE' ? 'WAITING_ANSWER' : (late > 0 ? BUCKETS.OVERDUE : BUCKETS.TODAY), urgent: f.band === 'OPEN_ISSUE',
      due_date: dueDate, age_days: late > 0 && !(waiting && f.band !== 'OPEN_ISSUE') ? late : 0,
      overdue_words: reviewed || waiting ? '' : (f.overdue_words || ''),
      why_due: (f.band === 'OPEN_ISSUE' ? 'HSF had to fix something for them. ' : '') +
        (waiting ? 'Waiting for their answer \u00b7 Delivered ' + (f.weekday || f.delivered_words || '')
          : (step === 'REFERRAL_ASK' ? 'One week later: ask them to share'
            : (reviewed ? 'They have reviewed us' : 'Delivered ' + (f.weekday || f.delivered_words || '')))) +
        (by && !reviewed ? ' \u00b7 ' + by : '') + (f.in_person_says ? ' \u00b7 ' + f.in_person_says : ''),
      driver_first_name: f.driver_first_name || null, delivered_weekday: f.weekday || null,
      in_person_says: f.in_person_says || null, review_event_id: f.thank_you_review_event_id || null,
      link_already_sent: !!f.link_already_sent,
      /* WAITING FOR THEIR ANSWER (followup-seq-2): no words yet; How did they answer? comes first. */
      awaiting_answer: waiting,
      auto_draft: f.text || null,
      draft_version: draftVersion([step, g.salutation, f.driver_first_name || null, f.stacked ? 1 : 0, f.delivered_words || null]),
      plan_version: null, prepared_at: f.delivered_date || null,
      /* A review request the driver already sent has no words and nothing to fix: it is not blocked, it is done but for
         ALREADY REVIEWED / NOT NOW. */
      blocked_reason: f.link_already_sent || waiting ? null
        : f.text ? (f.phone ? null : 'PHONE NEEDED') : (f.phone ? NAME_REQUIRED_WORDS : 'PHONE NEEDED'),
      source: f
    });
  }

  /* ---- reorders (owner bug 2026-10-06: they live here now, never on ORDERS) ---- */
  const rrItems = [];
  if (rr && !rr.error) {
    /* TODAY'S BATCH (owner change 9): the server ranks and marks in_batch; a row outside today's
       batch is kept apart (reorders_rest, behind SHOW THE REST) so it never counts as owed today. */
    /* NO REORDER FOLLOW-UPS (OWNER 2026-11-03, Lyle: one text, then done). reorderView's follow_ups is always empty now,
       so this loop adds nothing; it stays only so an old row shape reads the same. It was the weekly follow-up (10/31). */
    for (const o of rr.follow_ups || []) {
      const dueDate = String(o.opens_on || today).slice(0, 10);
      const n = Number(o.number || 1);
      rrItems.push({
        key: 'REORDER_FOLLOW_UP:' + o.id + (n > 1 ? ':' + n : ''), type: 'REORDER_FOLLOW_UP',
        reorder_touch: 'FOLLOW_UP', follow_up_number: n, type_label: 'REORDER FOLLOW-UP',
        order_id: o.anchor_order_id || null,
        route_stop_id: null, reorder_id: o.id, reorder_batch: o.in_batch === false ? 'REST' : 'TODAY',
        customer: o.customer || null, customer_name: o.customer_name || null, phone: o.phone || null, phone_key: o.phone_key,
        ...reorderFacts(o),
        delivery_date: null, status: STATUS.READY, stale_kind: null, stale_reason: null,
        bucket: dueDate < today ? BUCKETS.OVERDUE : BUCKETS.TODAY, urgent: false,
        due_date: dueDate, age_days: Math.max(0, daysBetween(dueDate, today)),
        why_due: 'Texted ' + geoDay(o.last_text_at || o.sent_at, '') + ', no answer. Follow-up ' + n,
        detail: 'One follow-up a week until they answer; any answer ends them.' + (o.best && o.best.words ? ' Best time: ' + o.best.words + '.' : ''),
        best_words: o.best && o.best.words ? o.best.words : null,
        auto_draft: o.draft || null,
        draft_version: draftVersion(['REORDER_FOLLOW_UP', n, o.customer, o.trigger_model || null]),
        plan_version: null, prepared_at: o.last_text_at || o.sent_at || null,
        blocked_reason: o.draft ? null : (o.blocker || NAME_REQUIRED_WORDS),
        reorder_state: 'SENT_MANUALLY', source: o
      });
    }
    for (const o of rr.opportunities || []) {
      /* A new ask is due the day it is in the batch: never "late" (the batch is the cadence now). */
      const dueDate = today;
      const month = o.last_purchase_month ? 'Last bought in ' + o.last_purchase_month
        : o.last_order_month ? 'Last ordered in ' + o.last_order_month : 'A past contact';
      rrItems.push({
        key: 'REORDER:' + o.id, type: 'REORDER', order_id: o.anchor_order_id || null, route_stop_id: null, reorder_id: o.id,
        reorder_batch: o.in_batch === false ? 'REST' : 'TODAY',
        customer: o.customer || null, customer_name: o.customer_name || null, phone: o.phone || null, phone_key: o.phone_key,
        ...reorderFacts(o),
        delivery_date: null, status: STATUS.READY, stale_kind: null, stale_reason: null,
        bucket: BUCKETS.TODAY,
        urgent: false, due_date: dueDate, age_days: 0,
        /* One short line on the row; the full reason sits behind MORE (`detail`). */
        why_due: /* OWNER 10/13: no past package on a reorder row (last season's package read wrong); the month only. */
        month +
          (o.trigger_model === 'ANNIVERSARY' ? ', around this time' : '') +
          (o.state === 'APPROVED' ? ' (approved' + (o.approved_by ? ' by ' + (o.approved_by === 'BRAY' ? 'Bray' : o.approved_by === 'OPERATOR' ? 'Lyle' : o.approved_by) : '') + ')' : ''),
        detail: o.reason || null,
        auto_draft: o.draft || null,
        draft_version: draftVersion(['REORDER', o.customer, o.trigger_model || null]),
        plan_version: null, prepared_at: o.approved_at || o.eligible_on || null,
        blocked_reason: o.draft ? null : (o.blocker || NAME_REQUIRED_WORDS),
        reorder_state: o.state, source: o
      });
    }
  }
  for (const r of rrItems) items.push(r);

  await decorateItems(db, items, consent, { now, quietHours });

  const notSuppressed = items.filter((i) => i.status !== STATUS.SUPPRESSED);
  const live = notSuppressed.filter((i) => i.reorder_batch !== 'REST');
  /* The rest travel without their source row (the screen never reads it for a reorder): there can be hundreds. */
  const rest = notSuppressed.filter((i) => i.reorder_batch === 'REST').map((i) => ({ ...i, source: null }));
  /* ORDER (owner 2026-10-06). FIRST, what blocks today's operation: a message about a delivery today
     or tomorrow that still has to happen (a changed promise, tomorrow's day-before text, a day still
     waiting on its plan, an unacknowledged order delivering by tomorrow). THEN overdue, due today,
     upcoming. Inside a bucket: a customer HSF had to fix something for, then what can be acted on,
     then the longest-waiting. So a ten-day-old routine follow-up never outranks a message that is
     blocking today. */
  const tomorrowDate = dayBeforeDeliveryDate(today);
  for (const it of live) {
    const soon = !!it.delivery_date && it.delivery_date >= today && it.delivery_date <= tomorrowDate;
    it.blocks_today = it.stale_kind === 'PLAN_CHANGED' ||
      (soon && (it.type === 'DAY_BEFORE' || it.type === 'ACK'));
    it.priority = it.blocks_today ? 'BLOCKING_TODAY' : it.bucket;
  }
  const blockRank = (i) => (i.stale_kind === 'PLAN_CHANGED' ? 0 : (i.status === STATUS.WAITING_ON_PLAN ? 2 : 1));
  const actionable = (i) => (i.primary && i.primary.act !== 'msgq-day' ? 0 : 1);
  live.sort((a, b) => (b.blocks_today ? 1 : 0) - (a.blocks_today ? 1 : 0) ||
    (a.blocks_today && b.blocks_today ? blockRank(a) - blockRank(b) : 0) ||
    (BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket]) ||
    (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0) ||
    actionable(a) - actionable(b) ||
    (b.age_days || 0) - (a.age_days || 0) ||
    String(a.due_date || '').localeCompare(String(b.due_date || '')));

  const count = (bucket) => live.filter((i) => i.bucket === bucket).length;
  return {
    today,
    items: live,
    counts: {
      blocking_today: live.filter((i) => i.blocks_today).length,
      overdue: count(BUCKETS.OVERDUE), today: count(BUCKETS.TODAY), upcoming: count(BUCKETS.UPCOMING),
      ready: live.filter((i) => i.status === STATUS.READY && !i.blocked_reason).length,
      waiting_on_plan: live.filter((i) => i.status === STATUS.WAITING_ON_PLAN).length,
      stale: live.filter((i) => i.status === STATUS.STALE).length,
      reorders: live.filter((i) => PROMOTIONAL.has(i.type)).length,
      follow_ups: live.filter((i) => DAY_AFTER_TYPES.has(i.type) && i.bucket !== 'WAITING_ANSWER').length,
      waiting_answer: live.filter((i) => i.bucket === 'WAITING_ANSWER').length,
      money: live.filter((i) => MONEY_TYPES.has(i.type)).length,
      suppressed: items.length - notSuppressed.length
    },
    /* Behind an expand on the screen. */
    suppressed: items.filter((i) => i.status === STATUS.SUPPRESSED)
      .map((i) => ({ key: i.key, type: i.type, customer: i.customer, customer_name: i.customer_name, why: i.suppressed_reason })),
    awaiting_reply: follow.awaiting_reply || [],
    expired_count: follow.expired_count || 0, window_days: follow.window_days || null,
    reorders_on_hold: rr && !rr.error ? (rr.on_hold || []) : [],
    /* Reorder texts beyond today's batch, in priority order (owner change 9), and the batch itself. */
    reorders_rest: rest,
    reorder_batch: rr && !rr.error ? (rr.batch || null) : null,
    /* Past customers the reorder rules hold back (OPTED_OUT, HAS_OPEN_ORDER, ...), as counts. */
    reorders_not_asked: rr && !rr.error ? (rr.not_asked || {}) : {},
    reorder_error: rr && rr.error ? rr.error : null
  };
}

/* WHAT LYLE'S REORDER TEXTS SHOW ABOUT A CUSTOMER (reorder-easy-1): when they last ordered and what, and whether they
   already ordered this season (they never appear there). On the row itself, because the rest of the batch travels
   without its source. The package is null when none is recorded. */
function reorderFacts(o) {
  return { last_order_date: o.last_order_date || null,
    last_package_words: o.package && o.package !== 'package not recorded' ? o.package : null,
    ordered_this_season: !!o.ordered_this_season, canceled_this_season: !!o.canceled_this_season, trigger_model: o.trigger_model || null };
}

/* LYLE'S REORDER TEXTS, ONE CUSTOMER AT A TIME (reorder-easy-1, Lyle 2026-10-31: "it is really hard to send reorder
   texts in the app"). The reorder rows of the queue above, nothing else: today's batch first (due follow-ups and
   reminders, then the best new asks, the server's own order), then the rest of the season's list for KEEP GOING. Only
   a row Lyle can send now is in it: words, a number, nothing blocking. A customer who ordered this season is NEVER in
   it, whatever the reorder rules would allow later (owner rule 10/27, Lyle's list is last season's customers). */
/* WHEN TO SEND THEM (coordinator 10/31, the hint on Lyle's Reorder texts): the best hours, said once. The app's own
   quiet hours (quiet-hours.mjs, before 8:00 AM or after 8:30 PM) still decide whether Text is offered at all. */
export const REORDER_TIMING = { best: 'Best times: Saturday 9 to 11 AM, or Tuesday and Thursday 5 to 7 PM.',
  /* OWNER 2026-11-03 (Lyle): one text per customer, then done. Said once on the card, so nobody waits for a follow-up. */
  follow_ups: 'One text each. There is no follow-up text.',
  slots: [{ day: 6, from: '09:00', to: '11:00' }, { day: 2, from: '17:00', to: '19:00' }, { day: 4, from: '17:00', to: '19:00' }] };

export function reorderRun(q) {
  const isRr = (i) => i.type === 'REORDER' || i.type === 'REORDER_FOLLOW_UP';
  const sendable = (i) => !!i.draft && !!i.phone && !i.blocked_reason && i.status === STATUS.READY;
  const all = (q.items || []).filter(isRr).concat((q.reorders_rest || []).filter(isRr));
  const thisSeason = all.filter((i) => i.ordered_this_season);
  const fresh = all.filter((i) => !i.ordered_this_season);
  const pick = (i) => ({ key: i.key, type: i.type, reorder_id: i.reorder_id, reorder_state: i.reorder_state,
    reorder_touch: i.reorder_touch || null, order_id: i.order_id || null, customer: i.customer || null,
    customer_name: i.customer_name || null, display_name: i.display_name || i.customer_name || null, phone: i.phone || null,
    last_order_date: i.last_order_date || null, last_package_words: i.last_package_words || null,
    canceled_this_season: !!i.canceled_this_season,
    trigger_model: i.trigger_model || null, why_due: i.why_due || null, best_words: i.best_words || null,
    follow_up_number: i.follow_up_number || null, draft: i.draft, owner_edit: i.owner_edit || null,
    send_window: i.send_window || null, quiet_hours: !!i.quiet_hours, primary: i.primary || null });
  const today = fresh.filter((i) => i.reorder_batch !== 'REST' && sendable(i)).map(pick);
  const rest = fresh.filter((i) => i.reorder_batch === 'REST' && sendable(i)).map(pick);
  return { today: q.today, items: today, rest, batch: q.reorder_batch || null,
    left_out: { ordered_this_season: thisSeason.length, cannot_send: fresh.filter((i) => !sendable(i)).length },
    reorder_error: q.reorder_error || null };
}

/* ONE MONEY TEXT AS A QUEUE ROW (money-texts-1). Shaped like every other row, so Customer messages, Still owed
   and the edit / suppression / one-primary-action rules treat it the same way. */
/* ONE SENIOR "WHAT IS LEFT" TEXT AS A QUEUE ROW (senior-remaining-1). I SENT IT records SENIOR_REMAINING_SENT through
   messages-due, once per delivery. */
export function seniorRemainingItem(t, today) {
  const late = t.due_date && t.due_date < today ? Math.max(0, daysBetween(t.due_date, today)) : 0;
  return {
    key: SENIOR_REMAINING + ':' + t.order_id, type: SENIOR_REMAINING, order_id: t.order_id, route_stop_id: null, reorder_id: null,
    senior_order_id: t.senior_order_id,
    customer: t.greeting || null, customer_name: t.customer_name || null, phone: t.phone || null,
    delivery_date: t.delivered_date || null, status: STATUS.READY, stale_kind: null, stale_reason: null,
    bucket: late ? BUCKETS.OVERDUE : BUCKETS.TODAY, urgent: false,
    due_date: t.due_date || today, age_days: late,
    why_due: 'Senior delivery done ' + (t.delivered_date === today ? 'today' : queueDayWords(t.delivered_date)) + ': tell them what is left',
    detail: 'About ' + t.remaining_je + ' Juniors of their Senior are left (' + t.remaining_words + '), held through the season.',
    auto_draft: t.draft || null,
    draft_version: draftVersion([SENIOR_REMAINING, t.greeting || null, t.first ? 1 : 0, t.remaining_words || null]),
    plan_version: null, prepared_at: t.due_at || null,
    blocked_reason: t.blocked_reason || null, sent_type: SENIOR_REMAINING_SENT, source: t
  };
}

export function moneyItem(m, today) {
  const late = Math.max(0, Number(m.age_days) || 0);
  return {
    key: m.key, type: m.kind, order_id: m.order_id || null, route_stop_id: m.route_stop_id || null, reorder_id: null,
    revenue_id: m.revenue_id || null,
    customer: m.greeting || null, customer_name: m.customer_name || null, phone: m.phone || null,
    delivery_date: m.delivery_date || null, status: STATUS.READY, stale_kind: null, stale_reason: null,
    bucket: m.due_date && m.due_date < today ? BUCKETS.OVERDUE : BUCKETS.TODAY, urgent: false,
    due_date: m.due_date || today, age_days: m.due_date && m.due_date < today ? late : 0,
    why_due: m.why || null,
    detail: m.owed_cents ? dollars(m.owed_cents) + ' still owed. Zelle goes to ' + ZELLE_EMAIL + ', never the phone number.' : null,
    auto_draft: m.draft || null,
    /* The facts the words say, never the sender: Lyle and Bray read the same version. */
    draft_version: draftVersion([m.kind, m.greeting || null, m.owed_cents || 0, m.delivery_date || null]),
    plan_version: null, prepared_at: m.due_date || null,
    blocked_reason: m.blocked_reason || null, owed_cents: m.owed_cents || 0, money: true, source: m
  };
}

/* THE OWNER'S EDIT, RECORDED CONSENT AND THE ONE PRIMARY ACTION, for any list of queue rows (messageQueue, and
   Still owed's next texts). */
export async function decorateItems(db, items, consent, { now = Date.now(), quietHours = true } = {}) {
  /* ---- the owner's own words, and whether the facts moved under them (spec 7) ---- */
  const edits = await latestEdits(db, items.filter((i) => i.auto_draft || i.status === STATUS.STALE).map((i) => i.key));
  for (const it of items) {
    const e = edits.get(it.key);
    it.owner_edit = null;
    it.draft = it.auto_draft;
    if (e && e.action !== 'REBUILD' && e.edited_text) {
      const moved = !!it.draft_version && e.basis_version !== it.draft_version;
      it.owner_edit = { text: e.edited_text, by: e.edited_by, at: e.edited_at, basis_version: e.basis_version, stale: moved };
      it.draft = e.edited_text;
      if (moved && it.status === STATUS.READY) {
        it.status = STATUS.STALE;
        it.stale_kind = 'DRAFT_MAY_BE_STALE';
        it.stale_reason = 'DRAFT MAY BE STALE: the facts changed after this was edited by ' + (e.edited_by || 'an owner') + '.';
      }
    }
  }

  /* ---- suppression (spec 8): recorded consent only ---- */
  for (const it of items) {
    const why = suppressionFor(consent, it.phone || it.phone_key, it.type);
    if (why) { it.status = STATUS.SUPPRESSED; it.suppressed_reason = why; }
  }

  /* ---- quiet hours (ops-fixes-1): a follow-up, reorder or money text is never "send now" before 8:00 AM or after 8:30 PM ---- */
  const quiet = quietHours && isQuietHours(now);
  for (const it of items) {
    if (!quietHours || !QUIET_TYPES.has(it.type)) continue;
    it.send_window = sendWindow();
    it.quiet_hours = quiet;
  }

  /* ---- one primary action per row, and the name as the Operator reads it ---- */
  for (const it of items) {
    it.primary = primaryFor(it);
    it.display_name = displayName(it.customer_name);
  }

}

/* STILL OWED'S NEXT TEXTS AS QUEUE ROWS (money-texts-1), decorated exactly as Customer messages decorates them. */
export async function moneyQueue(db, actor, { today: asOf = null, now = Date.now(), quietHours = true } = {}) {
  const today = asOf || businessToday();
  const [money, consentRows] = await Promise.all([
    moneyMessages(db, actor, { today }),
    db.prepare(`SELECT phone_key, scope, action, occurred_at FROM contact_consent_events
                 WHERE data_mode = 'PRODUCTION'`).all().then((r) => r.results || [], () => [])
  ]);
  const items = (money.texts || []).map((m) => moneyItem(m, today));
  await decorateItems(db, items, consentByPhone(consentRows), { now, quietHours });
  return { today, money, items };
}

/* THE NAME ON THE ROW, through the same helper as the greeting so it is capitalized the same way
   ("nancy smith" reads "Nancy Smith"); the raw name when the helper finds nothing usable. */
export function displayName(name) {
  const p = customerNameParts(name);
  const both = [p.first_name, p.last_name].filter(Boolean).join(' ');
  return both || (name ? String(name).trim() : null) || null;
}

/* ONE PRIMARY ACTION, named for what it does. */
export function primaryFor(it) {
  if (it.status === STATUS.SUPPRESSED) return null;
  if (it.status === STATUS.WAITING_ON_PLAN) return { act: 'msgq-day', label: 'OPEN THE DAY' };
  if (it.stale_kind === 'DRAFT_MAY_BE_STALE') return { act: 'msgq-expand', label: 'REVIEW THE DRAFT' };
  if (it.blocked_reason === NAME_REQUIRED_WORDS && it.order_id) return { act: 'msgq-fix-name', label: 'ADD THE NAME' };
  if (it.blocked_reason === 'PHONE NEEDED' && it.order_id) return { act: 'msgq-fix-name', label: 'ADD THE PHONE' };
  if (it.blocked_reason === 'TIMING NEEDS REVIEW' || it.blocked_reason === 'CALL THEM') {
    return it.blocked_reason === 'CALL THEM' ? { act: 'msgq-call', label: 'CALL THEM' } : { act: 'msgq-day', label: 'OPEN THE DAY' };
  }
  if (it.blocked_reason) return null;
  /* ONE TEXT BUTTON (owner burden fix 2026-10-06): every row with words and a number opens Messages
     with both filled in. Opening Messages is never "sent": the row asks I SENT IT afterwards (for a
     day-before text, the sheet that records the window). Sending a reorder ask is the owner's approval. */
  if (!it.draft || !it.phone) return it.draft ? { act: 'msgq-fix-name', label: 'ADD THE PHONE' } : null;
  if (it.stale_kind === 'PLAN_CHANGED') return { act: 'msgq-text', label: 'TEXT THE UPDATE' };
  /* QUIET HOURS (ops-fixes-1): not offered as a send; the row copies the words and says when. */
  if (it.quiet_hours) return { act: 'msgq-later', label: SEND_AFTER_WORDS.toUpperCase(), quiet: true };
  return { act: 'msgq-text', label: 'TEXT' };
}

/* WHAT WENT OUT AND WHAT WAS PASSED OVER, deferred until somebody opens history (spec 5, 9). */
export async function messageHistory(db, { today: asOf = null } = {}) {
  const today = asOf || businessToday();
  const w = businessDayRange(today);
  const since = addDays(today, -14) + 'T00:00:00.000Z';
  const [sent, skipped] = await Promise.all([
    db.prepare(
      `SELECT c.id, c.type, c.occurred_at, c.actor_id, c.order_id, c.body_text, o.customer_name, o.title
         FROM communication_events c LEFT JOIN orders o ON o.id = c.order_id
        WHERE c.status = 'SENT' AND c.occurred_at >= ? AND c.occurred_at < ?
          AND c.type IN ('ACK_SENT','DAY_BEFORE_SENT','DAY_BEFORE_UPDATE_SENT','FOLLOW_UP_SENT',
                         'REVIEW_REQUEST_SENT','THANK_YOU_SENT','REFERRAL_ASK_SENT',
                         'REORDER_ASK_SENT','REORDER_FOLLOW_UP_SENT','REORDER_REMINDER_SENT','CUSTOMER_UPDATE_SENT','SENIOR_REMAINING_SENT',
                         ${MONEY_SENT_TYPES.map((t) => "'" + t + "'").join(',')})
          AND NOT (c.type = 'REFERRAL_ASK_SENT' AND c.channel = 'NONE')
        ORDER BY c.occurred_at DESC LIMIT 100`).bind(addDays(today, -6) + 'T00:00:00.000Z', w.endIso).all().then((r) => r.results || []),
    db.prepare(
      `SELECT c.id, c.type, c.occurred_at, c.actor_id, c.order_id, c.body_text, o.customer_name, o.title
         FROM communication_events c LEFT JOIN orders o ON o.id = c.order_id
        WHERE c.type = 'FOLLOW_UP_SKIPPED' AND c.occurred_at >= ?
        ORDER BY c.occurred_at DESC LIMIT 50`).bind(since).all().then((r) => r.results || [], () => [])
  ]);
  const who = (r) => { const g = salutationForOrder(r); return g.ok ? g.salutation : (r.customer_name || null); };
  /* TEXTS ALREADY SENT (operator-redesign-1, Claude Design O7): the full name a person reads ("Gordon Pike", never a
     salutation or an id), the Georgia day it went out (rows are grouped one per person per day), and the words that were
     sent, for the tap on a row. */
  const sentRows = sent.map((r) => ({ type: r.type, at: r.occurred_at, by: r.actor_id || null, order_id: r.order_id,
    customer: who(r), name: displayName(r.customer_name), day: geoDay(r.occurred_at, null), body_text: r.body_text || null,
    status: STATUS.SENT }));
  /* The last seven days of sends (a Friday text still shows on Saturday), today's among them. */
  return {
    today,
    sent: sentRows,
    sent_today: sentRows.filter((r) => r.at >= w.startIso),
    skipped: skipped.map((r) => ({ type: r.type, at: r.occurred_at, by: r.actor_id || null, order_id: r.order_id,
      customer: who(r), name: displayName(r.customer_name), day: geoDay(r.occurred_at, null),
      why: r.body_text || null, status: STATUS.SKIPPED })),
    dont_text: await dontTextList(db)
  };
}

/* DON'T TEXT (operator-redesign-1, O7): the customers whose number HSF must not text, as recorded (contact_consent_events:
   a STOP or a wrong number stops every text; "not interested" stops the reorder texts). One row per number, named from
   the newest order with that number when there is one, never inferred. Read-only. */
const DONT_TEXT_WHY = { STOP: 'Asked us to stop', WRONG_NUMBER: 'Wrong number', NOT_INTERESTED: 'No reorder texts' };
export async function dontTextList(db) {
  const rows = await db.prepare(`SELECT phone_key, scope, action, occurred_at FROM contact_consent_events
                                  WHERE data_mode = 'PRODUCTION'`).all().then((r) => r.results || [], () => []);
  const consent = consentByPhone(rows);
  const keys = [...consent.entries()].filter(([, c]) => c.all || c.marketing).map(([k]) => k);
  if (!keys.length) return [];
  const names = new Map();
  for (let i = 0; i < keys.length; i += 80) {
    const slice = keys.slice(i, i + 80);
    const found = await db.prepare(
      `SELECT r.phone_key, o.customer_name FROM reorder_opportunities r JOIN orders o ON o.id = r.anchor_order_id
        WHERE r.phone_key IN (${slice.map(() => '?').join(',')}) ORDER BY o.created_at`).bind(...slice).all()
      .then((r) => r.results || [], () => []);
    for (const f of found) if (f.customer_name) names.set(f.phone_key, displayName(f.customer_name));
  }
  /* A number with no reorder record is named from its newest order with that number (few rows: opt-outs are rare). */
  for (const k of keys.filter((x) => !names.has(x))) {
    const tail = String(k).slice(-4);
    if (!/^\d{4}$/.test(tail)) continue;
    const rows2 = await db.prepare(`SELECT customer_name, phone FROM orders WHERE phone LIKE ? ORDER BY created_at DESC LIMIT 25`)
      .bind('%' + tail).all().then((r) => r.results || [], () => []);
    const hit = rows2.find((o) => o.customer_name && normalizePhone(o.phone || '') === k);
    if (hit) names.set(k, displayName(hit.customer_name));
  }
  return keys.map((k) => {
    const c = consent.get(k);
    const why = c.all || c.marketing;
    return { name: names.get(k) || 'Number ending ' + String(k).slice(-4), why: DONT_TEXT_WHY[why] || 'Asked us to stop' };
  }).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/* THE OWNER'S EDIT, KEEP, OR REBUILD (spec 7). Append-only; the latest row per key is the answer. */
export async function recordEdit(db, { key, type, orderId = null, routeStopId = null, reorderId = null,
                                       action, text = null, basisVersion, basisText = null, by }) {
  const id = newId('mse');
  const at = nowIso();
  await db.prepare(
    `INSERT INTO customer_message_edits (id, message_key, type, order_id, route_stop_id, reorder_id, action,
       edited_text, basis_version, basis_text, edited_by, edited_at, data_mode)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'PRODUCTION')`
  ).bind(id, key, type, orderId, routeStopId, reorderId, action, text, basisVersion, basisText, by, at).run();
  return { id, at };
}
