/* WHAT IMPORTANTLY CHANGED — THE OPERATOR EVENT FEED AND ITS ALERTS (OCP1, 2026-09-22).
 *
 * TWO QUESTIONS, TWO SURFACES. TODAY answers "what do I need to do?". The feed answers "what
 * changed?". They are not merged: a feed of every card would bury the work, and a TODAY of every
 * change would bury the day.
 *
 * NO SECOND SOURCE OF TRUTH. Every event is a transition of a record HSF already keeps:
 *
 *   an obligation raised, changed level, or closed     (operator_obligations — the canonical work)
 *   a delivery's promise getting tight, and recovering (the live forecast vs the approved promise)
 *   a driver's answer changing                          (driver_availability)
 *   a plan HSF repaired on its own                     (repair_attempts)
 *   a driver who dropped out with work left            (routes + driver_availability)
 *   a make-good owed, cash still out after the day     (service_recovery, cash_custody)
 *   the staffing planner failing                        (the staffing answer's own failure mark)
 *
 * The desired set of ACTIVE events is derived from those records each time; the table is diffed
 * against it. So an event is active exactly while its truth holds, it resolves when the truth
 * resolves (never by a person dismissing it), history is kept, and re-deriving the same truth on
 * every TODAY load writes nothing.
 *
 * DEDUPE. `state_key` names the business state (this obligation; this stop's promise); one active
 * row per key. `dedupe_key` names the state AT A LEVEL; one row per key ever. A state that clears
 * and comes back reopens its own row — which is also why it cannot buzz a phone twice.
 *
 * PUSH IS RARE. Only the categories in PUSH below, only on a transition INTO them, and only once per
 * subject per category for ever (the `notification_sends` ledger, 5.0H.64). Escalating to a worse
 * category may push again; the same state re-derived, a routine follow-up, an INFO event or a
 * resolved one never does. The lock-screen sentence is a constant per category, never a customer.
 *
 * NOTHING HERE TEXTS A CUSTOMER OR A DRIVER. A customer update is PREPARED (promise-risk.mjs) for
 * Bray or Lyle to send from their own phone.
 */
import { newId, nowIso } from './db.mjs';
import { ownerOf } from './task-ownership.mjs';
import { businessToday, addDays } from './business-date.mjs';
import { liveProgress } from './reprediction.mjs';
import { closeSlack, dayBeforePromiseSlack, worseSlack, nextLevel, rankOf, levelWords, customerUpdateDraft, updateAlreadySent,
  reUpdateReason, PROMISE_POLICY } from './promise-risk.mjs';
import { clockWords } from './delivery-window.mjs';
import { closeDeliveredRecoveries } from './service-recovery-close.mjs';
import { sendPush, VAPID_PUBLIC_KEY, NOTIFICATION_TEXT } from './web-push.mjs';
import { readRules, decide, recipientsFor, deepLinkFor } from './notify-rules.mjs';
import { routesNotStarted } from './route-not-started.mjs';
import { reorderEvent } from './reorder-notify.mjs';
import { readPolicy } from './delivery-fee-policy.mjs';

export const SEVERITY = { INFO: 'INFO', ATTENTION: 'ATTENTION', ACTION_REQUIRED: 'ACTION_REQUIRED', URGENT: 'URGENT' };
const SEV_RANK = { INFO: 0, ATTENTION: 1, ACTION_REQUIRED: 2, URGENT: 3 };

/* THE PUSH SET. Everything not named here is feed-only. The sentence is the whole lock-screen
   message: a category and at most a day, never a person. */
export const PUSH = {
  DRIVER_REQUIRED: 'A driver is still needed for {day}.',
  PROMISE_TIGHT: 'A delivery is close to the end of its promised window.',
  PROMISE_URGENT: 'A delivery is about to run past its promised window.',
  PROMISE_MISS: 'A delivery is projected to miss its promised window. Open TODAY.',
  REPAIR_APPROVAL: 'A new plan for {day} is ready and needs your approval.',
  DRIVER_DROPPED: 'A driver dropped out with deliveries still to go.',
  SYSTEM_FAILURE: 'New orders are not arriving on their own. Order sync is off.',
  /* DO1: somebody HSF had confirmed real work with changed plans, this week. Time-sensitive: the
     day may now be short. Routine outreach (who to ask, soft asks, answers) never buzzes. */
  COMMITTED_DRIVER_CHANGED: 'A driver who confirmed work for {day} changed plans. Open TODAY.',
  /* NOTIFY LYLE (notify-lyle-1): the rest of what cannot wait for TODAY. Still a kind and at most a
     day or a time — never a person, an address or an amount. */
  ROUTE_NOT_STARTED: 'A driver has not left the barn and was due to by now. Open TODAY.',
  ROUTE_NO_SHOW: 'A driver is 45 minutes past the planned start and has not left. Call them.',
  DRIVER_TRUCK_CHANGE: 'A driver is bringing a different truck for {day}. Their route waits until you set it up.',
  DRIVER_NEEDS_TRUCK: 'A driver has no truck on file and cannot take a route.',
  CUSTOMER_COMPLAINT: 'A customer reported a problem. Open TODAY.',
  LONG_DISTANCE_UNPRICED: 'A delivery on the {day} route still has no long-distance fee decided.',
  /* delivery-fee-economics-1: constant sentences, no name and no amount. */
  LONG_DISTANCE_QUOTE_NEEDED: 'A long-distance customer needs a fee text.',
  LONG_DISTANCE_NO_ANSWER: 'A long-distance customer has not answered the fee text in a day.',
  PAYMENT_MISMATCH: 'A payment does not match what was due. Open MONEY.',
  /* ops-lane-1 (owner 2026-10-05): to Lyle AND Bray, once an evening at most. A count, never a
     customer. */
  REORDER_DUE: '{count} due for a reorder text. Open customer messages.'
};
/* A shortage three weeks out is a job for this week, not an interruption. */
export const STAFFING_PUSH_WITHIN_DAYS = 7;
/* A push that could not be sent when it was due is not sent hours later. */
export const PUSH_FRESH_MINUTES = 30;
/* How often the full sync may run. A burst of requests is one sync. */
export const SYNC_COALESCE_SECONDS = 15;

/* THE CUSTOMER FOLLOW-UP IS NOT A PUSH (owner direction, OCP1). The day-after check-in is
   important and never urgent; it lives in TODAY's one queue card and in the feed. Until now it was
   the ONLY push HSF had (5.0H.64: the notifier Worker's cron). With zero phones subscribed it never
   reached anybody, so this retires a behaviour nobody has received — recorded here, in the
   notifier (PUSH_FOLLOW_UPS), and in the release notes, rather than quietly removed. */
export const FEED_ONLY_BY_DECISION = ['CUSTOMER_FOLLOW_UP', 'MATCH_REVIEWER', 'THANK_REVIEWER'];

const shortDay = (iso) => {
  const d = new Date(String(iso) + 'T12:00:00Z');
  return isNaN(d) ? String(iso || '')
    : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
};
export function pushSentence(category, ev = {}) {
  const t = PUSH[category];
  if (!t) return null;
  /* {count}: how many past customers are due (REORDER_DUE), from the event or its summary. */
  const n = Number.isFinite(Number(ev.count)) && ev.count !== null && ev.count !== undefined ? Number(ev.count)
    : (/^(\d+) past customers? /.exec(String(ev.summary || '')) || [])[1];
  const count = n === undefined || n === null || n === '' ? 'Past customers are'
    : (Number(n) === 1 ? '1 past customer is' : Number(n) + ' past customers are');
  return 'HSF: ' + t.replace('{day}', ev.delivery_date ? shortDay(ev.delivery_date) : 'the day').replace('{count}', count);
}
const ownerFor = (cardType) => ownerOf({ type: cardType }).owner;
/* One line a person reads: dates as days ("Sat Sep 26", never 2026-09-26) and a card's shouted
   headline in plain sentence case. */
export function tidySummary(text) {
  let t = String(text || '');
  const letters = t.replace(/\d{4}-\d{2}-\d{2}/g, '').replace(/[^A-Za-z]/g, '');
  if (letters.length > 6 && letters === letters.toUpperCase()) {
    t = t.toLowerCase();
    t = t.charAt(0).toUpperCase() + t.slice(1);
  }
  return t.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (m) => shortDay(m));
}
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);

/* ------------------------------------------------------------------ obligations → events */

/* Which obligations are worth a line in the feed, and how loud. Unlisted types (per-review thank-
   yous, reviewer matching, the day-before rows TODAY renders as messages) are routine volume, not
   change: 168 "match this reviewer" rows would drown the one line that matters. */
function obligationEvent(o, today, ctx = {}) {
  const t = o.type, u = String(o.urgency || 'NORMAL').toUpperCase();
  const base = { source: 'OBLIGATION', obligation_id: o.id, subject_type: o.entity_type, subject_id: o.entity_id,
    summary: tidySummary(o.summary || t.replace(/_/g, ' ')), owner: ownerFor('OBLIGATION_' + t), level: u };
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(o.entity_id || '')) ? o.entity_id : null;
  switch (t) {
    case 'ACKNOWLEDGE':
      return { ...base, event_type: 'NEW_ORDER', severity: 'ATTENTION', action_required: 1, open_screen: 'orders',
        summary: 'New order — ' + tidySummary(String(o.summary || '').replace(/^Acknowledge\s+/i, '')) };
    case 'DAY_STAFFING': {
      const tight = /GETTING TIGHT/i.test(String(o.summary || ''));
      const required = u === 'HIGH' || u === 'CRITICAL';
      const near = day && daysBetween(today, day) <= STAFFING_PUSH_WITHIN_DAYS;
      return { ...base, delivery_date: day, open_screen: day ? 'day:' + day : 'today',
        event_type: required ? 'DRIVER_REQUIRED' : (tight ? 'STAFFING_GETTING_TIGHT' : 'STAFFING_SHORT'),
        severity: required ? 'ACTION_REQUIRED' : 'ATTENTION', action_required: required ? 1 : 0,
        push_category: required && near ? 'DRIVER_REQUIRED' : null,
        level: required ? 'REQUIRED' : (tight ? 'TIGHT' : 'SHORT') };
    }
    case 'ROUTE_REPAIR_NEEDS_APPROVAL':
      return { ...base, delivery_date: day, event_type: 'ROUTE_REPAIR_NEEDS_APPROVAL', severity: 'ACTION_REQUIRED',
        action_required: 1, open_screen: day ? 'day:' + day : 'today', push_category: 'REPAIR_APPROVAL' };
    case 'APPROVE_ROUTE': case 'REAPPROVE':
      return { ...base, event_type: 'ROUTE_NEEDS_APPROVAL', severity: 'ACTION_REQUIRED', action_required: 1, open_screen: 'today' };
    case 'TRUCK_CAPACITY_CONCERN':
      return { ...base, event_type: 'TRUCK_CAPACITY_ISSUE', severity: 'ATTENTION', open_screen: 'today' };
    case 'GET_TRUCK_INFO':
      return { ...base, event_type: 'TRUCK_INFO_NEEDED', severity: 'ATTENTION', open_screen: 'today' };
    case 'LONG_DISTANCE_PRICE_REQUIRED': {
      /* UNDECIDED ON A DAY ALREADY SENT (notify-lyle-1). Before the route goes out it is a decision
         for this week; once the driver has the route, the driver is about to collect a price nobody
         set. The level changes when the day is sent, which is what makes that moment news. */
      const sentDay = ctx.ldSent ? ctx.ldSent.get(o.id) : null;
      return { ...base, event_type: 'LONG_DISTANCE_FEE_DECISION', severity: 'ACTION_REQUIRED', action_required: 1,
        open_screen: 'today', delivery_date: sentDay || null, level: sentDay ? 'SENT' : u,
        push_category: sentDay ? 'LONG_DISTANCE_UNPRICED'
          : (ctx.ldNeedsText && ctx.ldNeedsText.has(o.id) ? 'LONG_DISTANCE_QUOTE_NEEDED' : null) };
    }
    /* A DRIVER'S TRUCK NOTICE (driver-simplify-1): the route cannot start on the phone until Lyle
       sets the truck up, so it is his, now. */
    case 'DRIVER_TRUCK_CHANGE': {
      const d = /:(\d{4}-\d{2}-\d{2})$/.exec(String(o.entity_id || ''));
      return { ...base, delivery_date: d ? d[1] : null, event_type: 'DRIVER_TRUCK_CHANGE', severity: 'ACTION_REQUIRED',
        action_required: 1, open_screen: d ? 'day:' + d[1] : 'today', push_category: 'DRIVER_TRUCK_CHANGE' };
    }
    case 'DRIVER_NEEDS_TRUCK':
      return { ...base, event_type: 'DRIVER_NEEDS_TRUCK', severity: 'ACTION_REQUIRED', action_required: 1,
        open_screen: 'today', push_category: 'DRIVER_NEEDS_TRUCK' };
    case 'DAY_REVIEW':
      return { ...base, delivery_date: day, event_type: 'PRIOR_DAY_REVIEW_DUE', severity: 'ACTION_REQUIRED', action_required: 1, open_screen: 'today' };
    case 'ORDER_CORRECTION_PROPOSED':
      return { ...base, event_type: 'DRIVER_CORRECTION_PROPOSED', severity: 'ACTION_REQUIRED', action_required: 1, open_screen: 'today' };
    case 'REVIEW_SERVICE_FOLLOW_UP':
      return { ...base, event_type: 'CUSTOMER_ISSUE', severity: 'ACTION_REQUIRED', action_required: 1, open_screen: 'today',
        push_category: 'CUSTOMER_COMPLAINT' };
    case 'VERIFY_PAYMENT':
      return { ...base, event_type: 'PAYMENT_TO_VERIFY', severity: 'ATTENTION', open_screen: 'money' };
    case 'FOLLOW_UP_UNPAID':
      return { ...base, event_type: 'UNPAID_DELIVERY', severity: 'ATTENTION', open_screen: 'money' };
    case 'CUSTOMER_FOLLOW_UP':
      return { ...base, event_type: 'FOLLOW_UPS_WAITING', severity: 'ATTENTION', open_screen: 'today' };
    case 'DRIVER_OUTREACH': {
      const d = /^(\d{4}-\d{2}-\d{2})/.exec(String(o.entity_id || ''));
      return { ...base, delivery_date: d ? d[1] : null, event_type: 'DRIVER_OUTREACH_NEEDED', severity: 'ATTENTION',
        action_required: 1, open_screen: 'today', level: u };
    }
    case 'DRIVER_SHIFT_CHANGED': {
      const d = /^(\d{4}-\d{2}-\d{2})/.exec(String(o.entity_id || ''));
      return { ...base, delivery_date: d ? d[1] : null, event_type: 'COMMITTED_SHIFT_AT_RISK',
        severity: 'ACTION_REQUIRED', action_required: 1, open_screen: 'today' };
    }
    case 'DRIVER_COMMITMENT_CHANGED': {
      const d = /^(\d{4}-\d{2}-\d{2})/.exec(String(o.entity_id || ''));
      return { ...base, delivery_date: d ? d[1] : null, event_type: 'COMMITTED_DRIVER_CHANGED',
        severity: u === 'CRITICAL' ? 'URGENT' : 'ACTION_REQUIRED', action_required: 1, open_screen: 'today',
        push_category: u === 'CRITICAL' ? 'COMMITTED_DRIVER_CHANGED' : null };
    }
    case 'SOURCE_STALLED': {
      if (o.entity_id !== 'ORDER_SYNC') return null;     // the review sheet never interrupts anybody
      return { ...base, event_type: 'SYSTEM_FAILURE', severity: 'URGENT', action_required: 1,
        open_screen: 'today', push_category: 'SYSTEM_FAILURE' };
    }
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ the rest of the truth */

async function noAnswerHours(db) {
  try { return (await readPolicy(db)).no_answer_hours; } catch { return 24; }
}

async function deriveDesired(db, { today, now }) {
  const since = new Date(Date.parse(now) - 7 * 86400000).toISOString();
  const tomorrow = addDays(today, 1);
  const q = (sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results || []).catch(() => []);
  const [obls, avail, repairs, dropped, recovery, cash, staffingFails, outreach, problems, ldSentRows, notStarted, ldTextRows, ldNoAnswer] = await Promise.all([
    q(`SELECT id, type, entity_type, entity_id, urgency, summary, created_at FROM operator_obligations
        WHERE completed_at IS NULL`),
    q(`SELECT a.driver_id, a.delivery_date, a.response, a.source, a.updated_at, a.created_at, d.display_name
         FROM driver_availability a LEFT JOIN drivers d ON d.id = a.driver_id
        WHERE COALESCE(a.updated_at, a.created_at) >= ? AND a.delivery_date >= ?`, since, today),
    q(`SELECT id, delivery_date, trigger_kind, finished_at, started_at FROM repair_attempts
        WHERE verdict = 'AUTO_APPLIED' AND COALESCE(finished_at, started_at) >= ?`, since),
    q(`SELECT r.id AS route_id, r.route_date, r.driver_id, d.display_name,
              (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status NOT IN ('COMPLETE','CANCELED')) AS open_stops
         FROM routes r JOIN driver_availability a ON a.driver_id = r.driver_id AND a.delivery_date = r.route_date
         LEFT JOIN drivers d ON d.id = r.driver_id
        WHERE r.route_date IN (?, ?) AND r.status = 'APPROVED' AND UPPER(a.response) = 'NO'
          AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`, today, tomorrow),
    q(`SELECT id, created_at FROM service_recovery
        WHERE status NOT IN ('FULFILLED','CANCELLED','CANCELED','RESOLVED')
          AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`),
    q(`SELECT c.held_by_driver_id AS driver_id, r.route_date, COUNT(*) AS n, d.display_name
         FROM cash_custody c JOIN route_stops s ON s.id = c.route_stop_id JOIN routes r ON r.id = s.route_id
         LEFT JOIN drivers d ON d.id = c.held_by_driver_id
        WHERE c.status = 'OPEN' AND c.held_by_kind = 'DRIVER' AND r.route_date < ?
          AND COALESCE(c.data_mode, 'PRODUCTION') = 'PRODUCTION'
        GROUP BY c.held_by_driver_id, r.route_date`, today),
    q(`SELECT key, value_json FROM operator_settings WHERE key LIKE 'staffing_fp:%'`),
    q(`SELECT o.id, o.driver_id, o.delivery_date, o.kind, o.state, o.answer, o.sent_at, o.answered_at, o.window_start,
              o.window_end, d.display_name
         FROM driver_outreach o LEFT JOIN drivers d ON d.id = o.driver_id
        WHERE (o.answered_at >= ? OR o.sent_at >= ?) AND o.delivery_date >= ?`, since, since, today),
    /* NOTIFY LYLE: what a driver reported at the door that a person must settle now. A complaint or
       damage is Lyle's; a payment that does not match is Bray's (task-ownership). */
    q(`SELECT e.id, e.type, e.created_at, r.route_date FROM exceptions e
         LEFT JOIN route_stops s ON s.id = e.route_stop_id LEFT JOIN routes r ON r.id = s.route_id
        WHERE e.resolved = 0 AND e.type IN ('COMPLAINT', 'DAMAGE', 'PAYMENT_MISMATCH')
          AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`),
    /* Long-distance fees still undecided for an order on a route already sent. */
    q(`SELECT b.id AS obligation_id, MIN(r.route_date) AS route_date FROM operator_obligations b
         JOIN route_stops s ON s.order_id = b.entity_id JOIN routes r ON r.id = s.route_id
        WHERE b.type = 'LONG_DISTANCE_PRICE_REQUIRED' AND b.entity_type = 'order' AND b.completed_at IS NULL
          AND r.status = 'APPROVED' AND r.route_date >= ? AND s.status <> 'CANCELED'
          AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
        GROUP BY b.id`, today),
    /* A driver who has not left the barn by the planned time (route-not-started.mjs). */
    routesNotStarted(db, { date: today, nowMs: Date.parse(now) }).catch(() => []),
    /* delivery-fee-economics-1: an order measured past the free limit whose fee text has not been
       sent yet. The policy sets the fee; Lyle is told to text it. */
    q(`SELECT b.id AS obligation_id FROM operator_obligations b JOIN orders o ON o.id = b.entity_id
        WHERE b.type = 'LONG_DISTANCE_PRICE_REQUIRED' AND b.entity_type = 'order' AND b.completed_at IS NULL
          AND o.distance_state IN ('AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED')
          AND o.order_status NOT IN ('CANCELED', 'VOID', 'COMPLETED') AND o.archived_at IS NULL
          AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
          AND NOT EXISTS (SELECT 1 FROM delivery_fee_quotes f WHERE f.order_id = o.id
                           AND f.distance_quote_id = (SELECT id FROM order_distance_quotes d
                                WHERE d.order_id = o.id ORDER BY d.quote_version DESC LIMIT 1))`),
    /* A fee text with no outcome after the configured wait (24 h by default), for an order still open. */
    q(`SELECT f.id AS quote_id, f.order_id, f.quoted_at, b.id AS obligation_id
         FROM delivery_fee_quotes f JOIN orders o ON o.id = f.order_id
         LEFT JOIN operator_obligations b ON b.type = 'LONG_DISTANCE_PRICE_REQUIRED' AND b.entity_type = 'order'
              AND b.entity_id = o.id AND b.completed_at IS NULL
        WHERE f.outcome IS NULL AND f.quoted_at <= ?
          AND o.distance_state IN ('AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED')
          AND o.order_status NOT IN ('CANCELED', 'VOID', 'COMPLETED') AND o.archived_at IS NULL
          AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'`,
      new Date(Date.parse(now) - (await noAnswerHours(db)) * 3600000).toISOString())
  ]);
  const ldNeedsText = new Set(ldTextRows.map((r) => r.obligation_id));
  const ldSent = new Map(ldSentRows.map((r) => [r.obligation_id, r.route_date]));

  const active = new Map();
  const put = (ev) => {
    const lvl = ev.level || 'ON';
    active.set(ev.state_key, { ...ev, dedupe_key: ev.state_key + '#' + lvl });
  };
  for (const o of obls) {
    const ev = obligationEvent(o, today, { ldSent, ldNeedsText });
    if (!ev) continue;
    /* A staffing card is one state per day, whatever its level; everything else is its own
       obligation. The obligation id is the identity: a new one after a close is a new state. */
    ev.state_key = o.type === 'DAY_STAFFING' ? 'STAFFING:' + o.entity_id : 'OBL:' + o.id;
    ev.occurred_at = o.created_at;
    put(ev);
  }
  for (const r of dropped) {
    if (!Number(r.open_stops)) continue;
    put({ source: 'ROUTE', event_type: 'DRIVER_DROPPED_OUT', severity: 'URGENT', action_required: 1,
      subject_type: 'route', subject_id: r.route_id, delivery_date: r.route_date,
      owner: ownerFor('DRIVER_DROPPED_OUT'), open_screen: 'day:' + r.route_date,
      summary: (String(r.display_name || 'A driver').split(' ')[0]) + ' is no longer driving ' +
        shortDay(r.route_date) + ' — ' + r.open_stops + ' deliveries still on the route',
      state_key: 'DROPPED:' + r.route_id, push_category: 'DRIVER_DROPPED' });
  }
  for (const r of notStarted) {
    /* One state per route; NO_SHOW is the escalation of LATE, so it may buzz once more. */
    put({ source: 'ROUTE_LATE', event_type: 'ROUTE_NOT_STARTED', severity: r.level === 'NO_SHOW' ? 'URGENT' : 'ACTION_REQUIRED',
      action_required: 1, subject_type: 'route', subject_id: r.route_id, delivery_date: r.route_date,
      owner: ownerFor('ROUTE_NOT_STARTED'), open_screen: 'day:' + r.route_date, level: r.level,
      summary: (String(r.driver_name || 'A driver').split(' ')[0]) + ' has not left the barn — was due at ' +
        r.planned_leave_words, state_key: 'LATE:' + r.route_id,
      push_category: r.level === 'NO_SHOW' ? 'ROUTE_NO_SHOW' : 'ROUTE_NOT_STARTED' });
  }
  const noAnswerMs = (await noAnswerHours(db)) * 3600000;
  for (const r of ldNoAnswer) {
    put({ source: 'FEE_QUOTE', event_type: 'LONG_DISTANCE_NO_ANSWER', severity: 'ATTENTION', action_required: 1,
      subject_type: 'order', subject_id: r.order_id, obligation_id: r.obligation_id || null,
      owner: ownerFor('OBLIGATION_LONG_DISTANCE_PRICE_REQUIRED'), open_screen: 'today',
      summary: 'A long-distance customer has not answered the fee text',
      /* News from the moment the wait ran out, not from when the text was sent. */
      occurred_at: new Date(Date.parse(r.quoted_at) + noAnswerMs).toISOString(),
      level: 'WAITING', state_key: 'LDNA:' + r.quote_id, push_category: 'LONG_DISTANCE_NO_ANSWER' });
  }
  /* REORDER OPPORTUNITIES DUE (ops-lane-1): one evening reminder to Lyle and Bray. */
  {
    const rr = await reorderEvent(db, { today, now, rules: await readRules(db) }).catch(() => null);
    if (rr) put(rr);
  }
  for (const e of problems) {
    const money = e.type === 'PAYMENT_MISMATCH';
    put({ source: 'EXCEPTION', event_type: money ? 'PAYMENT_MISMATCH' : 'CUSTOMER_COMPLAINT',
      severity: 'ACTION_REQUIRED', action_required: 1, subject_type: 'exception', subject_id: e.id,
      delivery_date: e.route_date || null, owner: ownerFor('PROBLEM_' + e.type), open_screen: money ? 'money' : 'today',
      summary: money ? 'A payment does not match what was due'
        : (e.type === 'DAMAGE' ? 'Damage or a safety issue was reported at a delivery' : 'A customer complaint was reported at a delivery'),
      occurred_at: e.created_at, state_key: 'EXC:' + e.id,
      push_category: money ? 'PAYMENT_MISMATCH' : 'CUSTOMER_COMPLAINT' });
  }
  for (const s of recovery) {
    put({ source: 'RECOVERY', event_type: 'CUSTOMER_ISSUE', severity: 'ATTENTION', action_required: 1,
      subject_type: 'service_recovery', subject_id: s.id, owner: ownerFor('SERVICE_RECOVERY_DUE'),
      open_screen: 'today', summary: 'A customer is owed a make-up delivery', occurred_at: s.created_at,
      state_key: 'RECOVERY:' + s.id });
  }
  for (const c of cash) {
    put({ source: 'CUSTODY', event_type: 'BUSINESS_CASH_OUTSTANDING', severity: 'ATTENTION',
      subject_type: 'driver', subject_id: c.driver_id || 'unknown', delivery_date: c.route_date,
      owner: ownerFor('CASH_WITH_DRIVER'), open_screen: 'money',
      summary: 'Cash from ' + c.n + (Number(c.n) === 1 ? ' delivery' : ' deliveries') + ' on ' + shortDay(c.route_date) +
        ' is still with ' + (String(c.display_name || 'a driver').split(' ')[0]),
      state_key: 'CASH:' + (c.driver_id || 'unknown') + ':' + c.route_date });
  }
  for (const s of staffingFails) {
    let v = null; try { v = JSON.parse(s.value_json); } catch { v = null; }
    if (!v || !v.failed_at) continue;
    const day = String(s.key).slice('staffing_fp:'.length);
    if (day < today) continue;
    put({ source: 'SYSTEM', event_type: 'PLANNER_FAILURE', severity: 'ATTENTION', subject_type: 'delivery_date',
      subject_id: day, delivery_date: day, owner: ownerFor('OBLIGATION_SOURCE_STALLED'), open_screen: 'day:' + day,
      summary: 'The staffing answer for ' + shortDay(day) + ' could not be worked out. The last good answer is kept.',
      occurred_at: v.failed_at, state_key: 'PLANNER:' + day });
  }

  /* History only: born resolved. */
  const info = [];
  for (const a of avail) {
    const at = a.updated_at || a.created_at;
    const who = String(a.display_name || 'A driver').split(' ')[0];
    const says = String(a.response || '').toUpperCase();
    /* WHO PUT IT THERE (LC1). An answer somebody had to chase and an answer that arrived on its
       own are different news, and the feed said the same sentence for both. Now that a driver can
       update himself, "he told us" is worth the three words it costs — it is the difference
       between a roster Bray is maintaining and one that is maintaining itself. */
    const himself = String(a.source || '') === 'DRIVER_APP' ? ', himself' : '';
    info.push({ source: 'AVAILABILITY', event_type: 'DRIVER_AVAILABILITY_CHANGED',
      severity: says === 'NO' ? 'ATTENTION' : 'INFO', subject_type: 'driver', subject_id: a.driver_id,
      delivery_date: a.delivery_date, owner: ownerFor('OBLIGATION_DAY_STAFFING'), open_screen: 'day:' + a.delivery_date,
      summary: who + (says === 'YES' ? ' can drive ' : says === 'NO' ? ' cannot drive ' : ' said ' + (says || 'something') + ' for ') +
        shortDay(a.delivery_date) + himself,
      occurred_at: at, state_key: 'AVAIL:' + a.driver_id + ':' + a.delivery_date,
      dedupe_key: 'AVAIL:' + a.driver_id + ':' + a.delivery_date + ':' + says + ':' + at });
  }
  /* WHAT DRIVERS SAID (DO1), as history on Bray's feed: an offer he says he sent, and each answer. */
  for (const o of outreach) {
    const who = String(o.display_name || 'A driver').split(' ')[0];
    const day = shortDay(o.delivery_date);
    const own = ownerFor('OBLIGATION_DRIVER_OUTREACH');
    if (o.sent_at && o.kind === 'WORK_OFFER') {
      info.push({ source: 'OUTREACH', event_type: 'WORK_OFFER_SENT', severity: 'INFO', subject_type: 'driver',
        subject_id: o.driver_id, delivery_date: o.delivery_date, owner: own, open_screen: 'today',
        summary: 'Work offered to ' + who + ' for ' + day + ' (you sent it)', occurred_at: o.sent_at,
        state_key: 'OFFERSENT:' + o.id, dedupe_key: 'OFFERSENT:' + o.id });
    }
    if (o.answered_at && o.answer) {
      const t = o.answer === 'NO' ? 'DRIVER_DECLINED'
        : (o.kind === 'WORK_OFFER' && o.answer === 'YES' ? 'DRIVER_CONFIRMED' : 'SOFT_AVAILABILITY_RECEIVED');
      info.push({ source: 'OUTREACH', event_type: t, severity: t === 'DRIVER_DECLINED' ? 'ATTENTION' : 'INFO',
        subject_type: 'driver', subject_id: o.driver_id, delivery_date: o.delivery_date, owner: own, open_screen: 'today',
        summary: who + (t === 'DRIVER_CONFIRMED' ? ' confirmed work for ' : (t === 'DRIVER_DECLINED' ? ' can\u2019t work ' :
          (o.answer === 'MAYBE' ? ' is not sure yet about ' : ' could work, not booked, '))) + day,
        occurred_at: o.answered_at, state_key: 'ANSWER:' + o.id, dedupe_key: 'ANSWER:' + o.id + ':' + o.answer });
    }
  }
  for (const r of repairs) {
    const at = r.finished_at || r.started_at;
    info.push({ source: 'REPAIR', event_type: 'ROUTE_REPAIR_APPLIED', severity: 'INFO', subject_type: 'delivery_date',
      subject_id: r.delivery_date, delivery_date: r.delivery_date, owner: ownerFor('OBLIGATION_ROUTE_REPAIR_NEEDS_APPROVAL'),
      open_screen: 'day:' + r.delivery_date,
      summary: 'HSF reordered a route for ' + shortDay(r.delivery_date) + ' on its own' +
        (r.trigger_kind === 'CAPACITY_MISS' ? ' after a truck came up short' : '') + '. Every promise still holds.',
      occurred_at: at, state_key: 'REPAIR:' + r.id, dedupe_key: 'REPAIR:' + r.id });
  }
  return { active, info };
}

/* ------------------------------------------------------------------ applying a desired set */

const insertEvent = (db, ev, ts, { resolved = false } = {}) => db.prepare(
  `INSERT OR IGNORE INTO operator_events
     (id, event_type, severity, action_required, occurred_at, subject_type, subject_id, delivery_date, owner,
      summary, open_screen, state_key, dedupe_key, level, obligation_id, source, resolved_at, resolved_reason,
      push_category, data_mode, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PRODUCTION', ?)`
).bind(newId('oev'), ev.event_type, ev.severity, ev.action_required ? 1 : 0, ev.occurred_at || ts,
  ev.subject_type, String(ev.subject_id), ev.delivery_date || null, ev.owner || null, String(ev.summary).slice(0, 300),
  ev.open_screen || null, ev.state_key, ev.dedupe_key, ev.level || null, ev.obligation_id || null, ev.source,
  resolved ? (ev.occurred_at || ts) : null, resolved ? 'HISTORY' : null, ev.push_category || null, ts);

/* Diff `desired` (Map state_key → event) against the ACTIVE rows of the given sources and write the
   difference in one batch. Returns the rows that became active (for push). */
async function applyDesired(db, desired, activeRows, { info = [], ts = nowIso() } = {}) {
  const stmts = [];
  const activated = [];
  const byKey = new Map(activeRows.map((r) => [r.state_key, r]));
  for (const row of activeRows) {
    const want = desired.get(row.state_key);
    if (want && want.dedupe_key === row.dedupe_key) {
      /* Same state, same level: nothing to record. The words may have moved (a staffing card's
         names, a stop's minutes), and the one line keeps up with them. */
      if (want.summary && want.summary !== row.summary) {
        stmts.push(db.prepare(`UPDATE operator_events SET summary = ? WHERE id = ?`).bind(String(want.summary).slice(0, 300), row.id));
      }
      continue;
    }
    const reason = !want ? 'RESOLVED'
      : (rankOf(want.level) > rankOf(row.level) || SEV_RANK[want.severity] > SEV_RANK[row.severity] ? 'ESCALATED' : 'CHANGED');
    stmts.push(db.prepare(`UPDATE operator_events SET resolved_at = ?, resolved_reason = ? WHERE id = ? AND resolved_at IS NULL`)
      .bind(ts, reason, row.id));
  }
  for (const [key, ev] of desired) {
    const row = byKey.get(key);
    if (row && row.dedupe_key === ev.dedupe_key) continue;
    /* A state that changed level happened NOW, whenever its obligation was first raised — that is
       what makes an escalation fresh enough to push. A state seen for the first time keeps the
       moment its truth began. */
    const evx = row ? { ...ev, occurred_at: ts } : ev;
    stmts.push(insertEvent(db, evx, ts));
    /* A state that was here before, at this level, comes back as its own row. */
    stmts.push(db.prepare(
      `UPDATE operator_events SET resolved_at = NULL, resolved_reason = NULL, summary = ?, occurred_at = ?
        WHERE dedupe_key = ? AND resolved_at IS NOT NULL`).bind(String(ev.summary).slice(0, 300), ts, ev.dedupe_key));
    activated.push(evx);
  }
  for (const ev of info) stmts.push(insertEvent(db, ev, ts, { resolved: true }));
  if (stmts.length) await db.batch(stmts);
  return activated;
}

/* ------------------------------------------------------------------ promise risk */

/* THE DAY'S PROMISES, AGAINST THE LIVE FORECAST. Only on the delivery day itself (off the day there
   is no clock, and the plan already keeps every promise). One read of the forecast, one of the
   active risk rows, and a batch only when a level changed. Returns what TODAY shows. */
export async function evaluatePromiseRisk(db, { date = businessToday(), live = null, now = nowIso(),
                                               policy = PROMISE_POLICY, actor = null } = {}) {
  /* WHAT EACH CUSTOMER HAS ALREADY BEEN TOLD (CL1). Read with the risk itself, in the same turn,
     so the loop costs no extra round trip: one row per stop, the most recent update a person
     confirmed sending, carrying the level and the time it quoted in its idempotency key. */
  const [lv, { results: activeRows = [] }, { results: toldRows = [] },
         { results: dayBeforeRows = [] }, { results: titleRows = [] }] = await Promise.all([
    live ? Promise.resolve(live) : liveProgress(db, date),
    db.prepare(`SELECT * FROM operator_events WHERE source = 'PROMISE_RISK' AND resolved_at IS NULL`).all()
      .catch(() => ({ results: [] })),
    db.prepare(
      `SELECT c.route_stop_id, c.order_id, c.idempotency_key, c.occurred_at
         FROM communication_events c
         JOIN route_stops s ON s.id = c.route_stop_id
         JOIN routes r ON r.id = s.route_id
        WHERE c.type = 'CUSTOMER_UPDATE_SENT' AND c.status = 'SENT' AND r.route_date = ?
        ORDER BY c.occurred_at ASC`).bind(date).all().catch(() => ({ results: [] })),
    /* THE WINDOW EACH CUSTOMER WAS TEXTED THE DAY BEFORE (CUSTOMER PROMISE 2): the latest
       snapshot per stop, i.e. the promise as it currently stands after any update. */
    db.prepare(
      `SELECT m.route_stop_id, m.range_start_min, m.range_end_min, m.commitment, m.sent_at
         FROM customer_message_snapshots m
        WHERE m.delivery_date = ?
          AND m.sent_at = (SELECT MAX(m2.sent_at) FROM customer_message_snapshots m2
                            WHERE m2.route_stop_id = m.route_stop_id)`).bind(date).all()
      .catch(() => ({ results: [] })),
    /* A TITLE SOMEBODY RECORDED (FIELD RELIABILITY SPRINT 1). The running-late text addresses the
       customer as Mr. + last name unless the order says otherwise; only orders that do say
       otherwise are read, in the same batch. */
    db.prepare(
      `SELECT DISTINCT o.id AS order_id, o.title
         FROM orders o
         JOIN route_stops s ON s.order_id = o.id
         JOIN routes r ON r.id = s.route_id
        WHERE r.route_date = ? AND o.title IS NOT NULL AND TRIM(o.title) <> ''`).bind(date).all()
      .catch(() => ({ results: [] }))
  ]);
  const titleByOrder = new Map(titleRows.map((t) => [t.order_id, t.title]));
  const dayBeforeByStop = new Map(dayBeforeRows.map((t) => [t.route_stop_id, t]));
  /* The key is CUSTOMER_UPDATE|<order or stop>|<level>|<estimate>; the last one written wins. */
  const toldByStop = new Map();
  for (const t of toldRows) {
    const parts = String(t.idempotency_key || '').split('|');
    toldByStop.set(t.route_stop_id, { level: parts[2] || null,
      estimate_min: parts[3] && parts[3] !== 'none' ? Number(parts[3]) : null, at: t.occurred_at });
  }
  const prevByStop = new Map(activeRows.map((r) => [r.subject_id, r]));
  const desired = new Map();
  const risks = [];
  const owner = ownerFor('PROMISE_AT_RISK');
  if (lv && lv.is_delivery_day) {
    for (const d of lv.drivers || []) {
      for (const s of d.stops || []) {
        if (String(s.status || '').toUpperCase() !== 'PENDING') continue;
        /* Two promises can apply: the customer's own window, and the window they were texted.
           Whichever is closer to breaking speaks for the stop. */
        const cs = worseSlack(
          closeSlack({ ...s, time_commitment: s.promise }, s.projected_arrival_min),
          dayBeforePromiseSlack(s, s.projected_arrival_min, dayBeforeByStop.get(s.route_stop_id)));
        if (!cs) continue;
        const prev = prevByStop.get(s.route_stop_id);
        const level = nextLevel(prev ? prev.level : 'NORMAL', cs.slack, policy);
        if (level === 'NORMAL') continue;
        const minutesOver = cs.slack < 0 ? -cs.slack : 0;
        const draft = customerUpdateDraft({ customerName: s.name, customerTitle: titleByOrder.get(s.order_id) || null,
          forecastArrivalMin: cs.forecast_arrival,
          minutesOver, stale: !!d.projection_is_stale, actor, policy });
        /* TOLD, AND STILL TRUE (CL1). A customer who was told "around 3:20" at this level does not
           need another text because the forecast moved four minutes. They do when it gets worse,
           and when the time they were given has moved materially. Until then the draft is marked
           handled and the card says when they were told, instead of offering the same words again
           on every refresh. */
        const told = toldByStop.get(s.route_stop_id) || null;
        const alreadyTold = draft.needed &&
          updateAlreadySent(told, { level, estimateMin: draft.estimate_min });
        if (alreadyTold) {
          draft.needed = false;
          draft.reason = 'ALREADY_TOLD';
          draft.told_at = told.at;
          draft.told_estimate_min = told.estimate_min;
          draft.why = 'You told them at ' + clockWords(told.estimate_min) +
            ', and nothing has changed materially since.';
        } else if (told) {
          draft.again_because = reUpdateReason(told, { level, estimateMin: draft.estimate_min });
          draft.told_at = told.at;
          draft.told_estimate_min = told.estimate_min;
        }
        const first = String(s.name || 'A customer').split(' ')[0];
        const summary = first + ': ' + levelWords(level).toLowerCase() +
          (cs.slack < 0 ? ' by ' + minutesOver + ' min' : ' (' + cs.slack + ' min to spare)');
        const ev = { source: 'PROMISE_RISK', event_type: level === 'MISS' ? 'PROJECTED_PROMISE_MISS' : 'PROMISE_GETTING_TIGHT',
          severity: level === 'ATTENTION' ? 'ATTENTION' : (level === 'PUSH' ? 'ACTION_REQUIRED' : 'URGENT'),
          action_required: level === 'ATTENTION' ? 0 : 1, subject_type: 'route_stop', subject_id: s.route_stop_id,
          delivery_date: date, owner, open_screen: 'today', summary, level,
          state_key: 'RISK:' + s.route_stop_id, dedupe_key: 'RISK:' + s.route_stop_id + '#' + level,
          push_category: level === 'PUSH' ? 'PROMISE_TIGHT' : (level === 'URGENT' ? 'PROMISE_URGENT' : (level === 'MISS' ? 'PROMISE_MISS' : null)) };
        desired.set(ev.state_key, ev);
        risks.push({ route_stop_id: s.route_stop_id, order_id: s.order_id, customer_name: s.name,
          driver_id: d.driver_id, driver_name: d.driver_name, level, slack_minutes: cs.slack,
          minutes_over: minutesOver, promise: cs.promise, window_end: cs.window_end,
          promise_basis: cs.promise_basis || 'CUSTOMER_WINDOW',
          planned_arrival_min: s.planned_arrival_min === undefined ? null : s.planned_arrival_min,
          forecast_arrival_min: cs.forecast_arrival, forecast_finish_min: cs.forecast_finish,
          waits_minutes: cs.waits_minutes, projection_is_stale: !!d.projection_is_stale,
          customer_update: draft, customer_told: toldByStop.get(s.route_stop_id) || null,
          words: levelWords(level) });
      }
    }
  }
  const activated = await applyDesired(db, desired, activeRows, { ts: now });
  risks.sort((a, b) => a.slack_minutes - b.slack_minutes);
  return { risks, activated, evaluated: !!(lv && lv.is_delivery_day), policy };
}

/* ------------------------------------------------------------------ the full sync */

async function claimSync(db, seconds = SYNC_COALESCE_SECONDS) {
  const now = new Date();
  const res = await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by)
     VALUES ('events_sync_last', '{"runs":1}', ?, 'SYSTEM:events')
     ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at,
       value_json = json_set(COALESCE(operator_settings.value_json, '{}'), '$.runs',
                             COALESCE(json_extract(operator_settings.value_json, '$.runs'), 0) + 1)
       WHERE operator_settings.updated_at < ?`
  ).bind(now.toISOString(), new Date(now.getTime() - seconds * 1000).toISOString()).run().catch(() => null);
  return !!(res && res.meta && res.meta.changes);
}

export async function syncOperatorEvents(db, env, { now = nowIso(), today = businessToday(), throttle = true,
                                                     push = true } = {}) {
  if (throttle && !(await claimSync(db))) return { throttled: true, activated: [], pushed: [] };
  /* A MAKE-GOOD THAT WENT OUT CLOSES ITS CASE (CL1), before the feed is derived, so the same run
     that would have re-raised CUSTOMER_ISSUE sees the case finished instead. It is a derivation
     from evidence the database already holds — the make-up order completed — and it never
     invents a human decision: a case with no delivered fulfilment stays open. */
  const recoveriesClosed = await closeDeliveredRecoveries(db, { now }).catch(() => ({ closed: 0 }));
  const [desired, { results: activeRows = [] }] = await Promise.all([
    deriveDesired(db, { today, now }),
    db.prepare(`SELECT * FROM operator_events WHERE resolved_at IS NULL AND source <> 'PROMISE_RISK'`).all()
      .catch(() => ({ results: [] }))
  ]);
  const activated = await applyDesired(db, desired.active, activeRows, { info: desired.info, ts: now });
  const risk = await evaluatePromiseRisk(db, { date: today, now }).catch(() => ({ activated: [] }));
  const all = activated.concat(risk.activated || []);
  const pushed = push ? await dispatchPending(db, env, { now }) : [];
  return { throttled: false, activated: all.map((e) => e.dedupe_key), pushed,
    recoveries_closed: (recoveriesClosed && recoveriesClosed.closed) || 0 };
}

/* Fire-and-forget from any request that changes or reveals the day. Never blocks, never throws. */
export function eventsInBackground(context, db, { after = null } = {}) {
  const job = Promise.resolve(after).catch(() => null)
    .then(() => syncOperatorEvents(db, context && context.env))
    /* Never thrown into a request — but never silent either: a sync that keeps failing is a feed
       that quietly stops, and the message (no data, just what went wrong) is how anyone finds out. */
    .catch((e) => { try { console.log('operator events sync failed: ' + String((e && e.message) || e).slice(0, 300)); } catch { /* nothing */ } return null; });
  if (context && typeof context.waitUntil === 'function') context.waitUntil(job);
  return job;
}

/* ------------------------------------------------------------------ push */

/* SEND THE PUSH FOR EACH FRESH PUSH-WORTHY EVENT, BY THE NOTIFIER'S OWN LEDGER RULES (5.0H.64–66).
 *
 *   · NOTHING TO SEND TO WRITES NOTHING. With no subscribed phone for the owner, no ledger row is
 *     written — otherwise the first alert after somebody subscribes would already count as sent
 *     (production found that exact bug in 5.0H.65).
 *   · DELIVERED IS DONE; TRIED IS NOT. A round a push service refused is tried again on a later
 *     heartbeat, while the event is fresh, up to ROUND_LIMIT rounds.
 *   · ONE SENDER PER ROUND. The round is claimed by an upsert that only succeeds for the first
 *     sender in a minute, so the Pages app and the notifier Worker never double-buzz a phone.
 *   · ONCE PER SUBJECT PER CATEGORY, EVER. The same staffing shortage re-derived, or a promise
 *     wobbling back to a level it already buzzed for, finds `delivered > 0` and sends nothing.
 */
export const ROUND_LIMIT = 8;

/* A NOTE IN THE LEDGER THAT IS NOT A SEND (notify-lyle-1). When a push is due for a phone that is
 * subscribed but cannot go out — quiet hours are holding it, or this deployment has no signing
 * key — the ledger says so, so "why did Lyle's phone not buzz?" has an answer in the table rather
 * than in a guess. It never counts as an attempt: `rounds` and `last_attempt_at` are untouched, so
 * a sender that CAN send (the notifier Worker, or this app once the key is set) still claims it,
 * and a delivered row is never overwritten. */
async function noteUnsent(db, ev, now, why) {
  await db.prepare(
    `INSERT INTO notification_sends (id, category, subject_type, subject_id, sent_at, attempted, delivered,
                                     last_error, rounds, last_attempt_at, created_at)
     VALUES (?, ?, ?, ?, ?, 0, 0, ?, 0, NULL, ?)
     ON CONFLICT(category, subject_type, subject_id) DO UPDATE SET last_error = excluded.last_error
       WHERE notification_sends.delivered = 0`
  ).bind(newId('ntf'), ev.push_category, ev.subject_type, String(ev.subject_id), now, String(why).slice(0, 200), now)
    .run().catch(() => null);
}

export async function dispatchPushes(db, env, events, { now = nowIso(), fetchImpl, rules = null } = {}) {
  const due = (events || []).filter((e) => e && e.push_category && PUSH[e.push_category]);
  if (!due.length) return [];
  const priv = env && env.HSF_VAPID_PRIVATE_KEY;
  /* THE OWNER'S RULES (notify-rules.mjs): which kinds buzz, who gets them, quiet hours. */
  const R = rules || await readRules(db);
  const nowMs = Date.parse(now);
  const out = [];
  for (const ev of due) {
    const d = decide(R, ev, nowMs);
    /* Switched off by the owner, or not news any more (an obligation Lyle has been looking at all
       week must not buzz his phone the first time this runs): nothing, and nothing written. */
    if (!d.send && d.reason !== 'QUIET_HOURS') continue;
    const who = d.recipients;
    const { results: all = [] } = await db.prepare(
      `SELECT id, endpoint, p256dh, auth, identity, categories_json FROM push_subscriptions
        WHERE active = 1 AND identity IN (${who.map(() => '?').join(',')})`)
      .bind(...who).all().catch(() => ({ results: [] }));
    /* A phone that named its categories (before notify-lyle-1) keeps that list; a phone that
       subscribed since gets whatever the owner's rules send to its person. */
    const subs = all.filter((x) => {
      if (!x.categories_json) return true;
      try { return JSON.parse(x.categories_json).indexOf(ev.push_category) !== -1; } catch { return true; }
    });
    if (!subs.length) continue;
    const subjectId = String(ev.subject_id);
    if (!d.send) {
      await noteUnsent(db, ev, now, 'HELD_QUIET_HOURS until ' + d.until);
      out.push({ dedupe_key: ev.dedupe_key, category: ev.push_category, phones: subs.length, delivered: 0,
        held: true, until: d.until });
      continue;
    }
    if (!priv) {
      /* FAIL HONESTLY. The card is still on TODAY; the ledger and the answer name the one secret. */
      await noteUnsent(db, ev, now, 'NOT_CONFIGURED: HSF_VAPID_PRIVATE_KEY is not set where this ran');
      out.push({ dedupe_key: ev.dedupe_key, category: ev.push_category, phones: subs.length, delivered: 0,
        error: 'NOT_CONFIGURED', missing: 'HSF_VAPID_PRIVATE_KEY' });
      continue;
    }
    const claim = await db.prepare(
      `INSERT INTO notification_sends (id, category, subject_type, subject_id, sent_at, attempted, delivered,
                                       rounds, last_attempt_at, created_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, ?)
       ON CONFLICT(category, subject_type, subject_id) DO UPDATE SET
         rounds = notification_sends.rounds + 1, last_attempt_at = excluded.last_attempt_at
       WHERE notification_sends.delivered = 0 AND notification_sends.rounds < ?
         AND COALESCE(notification_sends.last_attempt_at, '') < ?`
    ).bind(newId('ntf'), ev.push_category, ev.subject_type, subjectId, now, now, now,
      ROUND_LIMIT, new Date(nowMs - 60000).toISOString()).run().catch(() => null);
    if (!(claim && claim.meta && claim.meta.changes)) continue;
    let delivered = 0, lastError = null;
    for (const sub of subs) {
      const r = await sendPush({ subscription: { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        privateKeyD: priv, publicKey: (env && env.HSF_VAPID_PUBLIC_KEY) || VAPID_PUBLIC_KEY,
        subject: (env && env.HSF_VAPID_SUBJECT) || 'mailto:highschool.firewood@gmail.com',
        ...(fetchImpl ? { fetchImpl } : {}) }).catch((e) => ({ ok: false, reason: 'THREW', error: String(e) }));
      if (r && r.ok) { delivered++; continue; }
      lastError = String((r && (r.error || (r.reason + (r.status ? ' ' + r.status : '')))) || 'FAILED').slice(0, 200);
      /* Only a real 404/410 unsubscribes a phone; a bad minute at a push service does not. */
      if (r && r.dead) await db.prepare(`UPDATE push_subscriptions SET active = 0, last_error = ? WHERE id = ?`)
        .bind('Push service says this subscription is gone', sub.id).run().catch(() => null);
    }
    const stmts = [db.prepare(
      `UPDATE notification_sends SET attempted = attempted + ?, delivered = delivered + ?, last_error = ?,
              sent_at = CASE WHEN delivered = 0 AND ? > 0 THEN ? ELSE sent_at END
        WHERE category = ? AND subject_type = ? AND subject_id = ?`)
      .bind(subs.length, delivered, delivered ? null : lastError, delivered, now,
        ev.push_category, ev.subject_type, subjectId)];
    if (delivered) {
      stmts.push(db.prepare(`UPDATE operator_events SET pushed_at = ?, push_attempted = push_attempted + ?,
                                    push_delivered = push_delivered + ? WHERE dedupe_key = ?`)
        .bind(now, subs.length, delivered, ev.dedupe_key));
      stmts.push(db.prepare(`UPDATE push_subscriptions SET last_used_at = ?, last_error = NULL
                              WHERE active = 1 AND identity IN (${who.map(() => '?').join(',')})`).bind(now, ...who));
    } else {
      stmts.push(db.prepare(`UPDATE operator_events SET push_attempted = push_attempted + ? WHERE dedupe_key = ?`)
        .bind(subs.length, ev.dedupe_key));
    }
    await db.batch(stmts).catch(() => null);
    out.push({ dedupe_key: ev.dedupe_key, category: ev.push_category, phones: subs.length, delivered, error: lastError,
      to: who });
  }
  return out;
}

/* Every push-worthy event still active and not yet pushed. Either sender may call this; the
   notification_sends claim makes it exactly-once between them. The window is wide enough to reach
   back across a night of quiet hours: `decide()` is what says whether each one is still news. */
export const PENDING_LOOKBACK_HOURS = 14;
export async function dispatchPending(db, env, { now = nowIso(), fetchImpl, rules = null } = {}) {
  const since = new Date(Date.parse(now) - PENDING_LOOKBACK_HOURS * 3600000).toISOString();
  const { results = [] } = await db.prepare(
    `SELECT * FROM operator_events
      WHERE push_category IS NOT NULL AND pushed_at IS NULL AND resolved_at IS NULL AND occurred_at >= ?
      ORDER BY occurred_at`).bind(since).all().catch(() => ({ results: [] }));
  return dispatchPushes(db, env, results, { now, fetchImpl, rules });
}

/* What the service worker shows for the newest push to this phone: a fixed sentence and where to go.
   The phone proves which subscription it is with its own endpoint (a capability URL only the push
   service and HSF hold); nothing about a customer is returned. The link goes to the exact TODAY card
   (notify-rules.mjs deepLinkFor), with the screen the feed would open as the fallback. */
export async function latestPushFor(db, endpoint, { withinMinutes = 120, now = Date.now() } = {}) {
  if (!endpoint) return null;
  const sub = await db.prepare(`SELECT identity FROM push_subscriptions WHERE endpoint = ? AND active = 1`)
    .bind(String(endpoint)).first().catch(() => null);
  if (!sub) return null;
  const rules = await readRules(db);
  const { results: recentPushed = [] } = await db.prepare(
    `SELECT id, push_category, delivery_date, open_screen, pushed_at, owner, obligation_id, subject_type, subject_id, source,
            summary
       FROM operator_events
      WHERE pushed_at IS NOT NULL AND pushed_at >= ?
      ORDER BY pushed_at DESC LIMIT 20`)
    .bind(new Date(now - withinMinutes * 60000).toISOString()).all().catch(() => ({ results: [] }));
  /* The newest alert that went to THIS person — by the owner's rules, or (if the rules changed
     since) because the card is theirs. */
  const ev = recentPushed.find((r) => recipientsFor(rules, r.push_category, r.owner).includes(sub.identity)) ||
    recentPushed.find((r) => r.owner === sub.identity) || null;
  /* A TEST from MORE → Notifications, if it is the newest thing sent to this owner. */
  const t = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'push_test_last'`)
    .first().catch(() => null);
  let test = null; try { test = t ? JSON.parse(t.value_json) : null; } catch { test = null; }
  if (test && test.at && (!test.identity || test.identity === sub.identity || test.identity === 'ADMIN') &&
      Date.parse(test.at) >= now - 5 * 60000 && (!ev || String(test.at) > String(ev.pushed_at))) {
    return { title: 'High School Firewood', body: NOTIFICATION_TEXT, tag: 'hsf-test', url: '/operator/#today' };
  }
  /* THE NOTIFIER THAT IS LIVE TODAY STILL SENDS ONE KIND OF PUSH (the day-after follow-up, 5.0H.64)
     until it is redeployed with this release's code. If its send is the newest, say what it was
     about rather than something newer it was not. */
  const fu = await db.prepare(
    `SELECT sent_at FROM notification_sends WHERE category = 'CUSTOMER_FOLLOW_UP_DUE' AND delivered > 0
      ORDER BY sent_at DESC LIMIT 1`).first().catch(() => null);
  if (fu && fu.sent_at && Date.parse(fu.sent_at) >= now - withinMinutes * 60000 &&
      (!ev || String(fu.sent_at) > String(ev.pushed_at))) {
    return { title: 'High School Firewood', body: 'HSF: a customer follow-up is due', tag: 'hsf-followup',
      url: '/operator/#today' };
  }
  if (!ev) return null;
  return { title: 'High School Firewood', body: pushSentence(ev.push_category, ev),
    tag: 'hsf-' + String(ev.push_category).toLowerCase(), url: deepLinkFor(ev),
    event_id: ev.id };
}

/* ------------------------------------------------------------------ the feed */

export async function eventFeed(db, { identity = null, limit = 60, days = 14 } = {}) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const mineOnly = identity && identity !== 'ADMIN';
  const { results = [] } = await db.prepare(
    `SELECT id, event_type, severity, action_required, occurred_at, subject_type, subject_id, delivery_date,
            owner, summary, open_screen, level, resolved_at, resolved_reason, push_category, pushed_at
       FROM operator_events
      WHERE (occurred_at >= ? OR resolved_at IS NULL)` + (mineOnly ? ` AND (owner = ? OR owner IS NULL)` : '') + `
      ORDER BY CASE WHEN resolved_at IS NULL AND action_required = 1 THEN 0 ELSE 1 END,
               occurred_at DESC
      LIMIT ?`).bind(since, ...(mineOnly ? [identity] : []), limit).all().catch(() => ({ results: [] }));
  return results.map((r) => ({ ...r, active: !r.resolved_at, action_required: !!r.action_required,
    words: (r.level && RISK_WORDS[r.level] && /PROMISE/.test(r.event_type)) ? RISK_WORDS[r.level]
      : (EVENT_WORDS[r.event_type] || String(r.event_type).replace(/_/g, ' ').toLowerCase()) }));
}

/* A promise's label says how close it is, not only that it is close. */
const RISK_WORDS = { ATTENTION: 'Promise getting close', PUSH: 'Promise getting tight',
  URGENT: 'Promise about to be missed', MISS: 'Projected to miss the promise' };

/* The feed never shows a database name. */
export const EVENT_WORDS = {
  NEW_ORDER: 'New order',
  DRIVER_REQUIRED: 'Driver needed',
  STAFFING_GETTING_TIGHT: 'Staffing getting tight',
  STAFFING_SHORT: 'Staffing short',
  DRIVER_AVAILABILITY_CHANGED: 'Driver answer',
  ROUTE_REPAIR_APPLIED: 'Route repaired',
  ROUTE_REPAIR_NEEDS_APPROVAL: 'New plan needs you',
  ROUTE_NEEDS_APPROVAL: 'Route to approve',
  TRUCK_CAPACITY_ISSUE: 'Truck capacity',
  TRUCK_INFO_NEEDED: 'Truck info needed',
  PROMISE_GETTING_TIGHT: 'Promise getting tight',
  PROJECTED_PROMISE_MISS: 'Projected to miss the promise',
  LONG_DISTANCE_FEE_DECISION: 'Long-distance fee to decide',
  BUSINESS_CASH_OUTSTANDING: 'Cash still out',
  CUSTOMER_ISSUE: 'Customer issue',
  PRIOR_DAY_REVIEW_DUE: 'Day to review',
  DRIVER_CORRECTION_PROPOSED: 'Driver correction',
  PAYMENT_TO_VERIFY: 'Payment to verify',
  UNPAID_DELIVERY: 'Unpaid delivery',
  FOLLOW_UPS_WAITING: 'Follow-ups waiting',
  DRIVER_DROPPED_OUT: 'Driver dropped out',
  SYSTEM_FAILURE: 'Order sync off',
  PLANNER_FAILURE: 'Staffing answer failed',
  ROUTE_NOT_STARTED: 'Driver has not left',
  DRIVER_TRUCK_CHANGE: 'Different truck',
  DRIVER_NEEDS_TRUCK: 'No truck on file',
  CUSTOMER_COMPLAINT: 'Customer complaint',
  PAYMENT_MISMATCH: 'Payment does not match',
  REORDER_DUE: 'Reorder texts due',
  LONG_DISTANCE_NO_ANSWER: 'No answer to the fee text',
  DRIVER_OUTREACH_NEEDED: 'Drivers to contact',
  COMMITTED_SHIFT_AT_RISK: 'Confirmed shift changed',
  COMMITTED_DRIVER_CHANGED: 'Confirmed driver changed plans',
  WORK_OFFER_SENT: 'Work offer sent',
  DRIVER_CONFIRMED: 'Driver confirmed',
  DRIVER_DECLINED: 'Driver declined',
  SOFT_AVAILABILITY_RECEIVED: 'Driver could work'
};
