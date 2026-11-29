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
 * resolved one never does. What a push says is notify-target.mjs (notify-deeplink-1): what happened,
 * to whom (a driver's or a customer's first name), and the one thing to do.
 *
 * NOTHING HERE TEXTS A CUSTOMER OR A DRIVER. A customer update is PREPARED (promise-risk.mjs) for
 * Bray or Lyle to send from their own phone.
 */
import { newId, nowIso } from './db.mjs';
import { ownerOf } from './task-ownership.mjs';
import { unackedNewOrders, acksSentOpenCards } from './new-order-ack.mjs';
import { businessToday, addDays } from './business-date.mjs';
import { liveProgress } from './reprediction.mjs';
import { closeSlack, dayBeforePromiseSlack, worseSlack, nextLevel, rankOf, levelWords, customerUpdateDraft, updateAlreadySent,
  reUpdateReason, PROMISE_POLICY } from './promise-risk.mjs';
import { clockWords } from './delivery-window.mjs';
import { closeDeliveredRecoveries } from './service-recovery-close.mjs';
import { sendPush, VAPID_PUBLIC_KEY, NOTIFICATION_TEXT } from './web-push.mjs';
import { readRules, decide, recipientsFor, cardKeyFor, lyleHears } from './notify-rules.mjs';
import { snoozedTasks, SUPPRESS_PREFIX, suppressKey } from './task-actions.mjs';
import { PUSH_KINDS, isPushKind, notificationFor, loadFacts, targetFor, notifyUrl, shortDay } from './notify-target.mjs';
import { routesNotStarted } from './route-not-started.mjs';
import { locationProblems } from './location-permission.mjs';
import { gearNotConfirmed } from './gear-check.mjs';
import { reorderEvent } from './reorder-notify.mjs';
import { readPolicy } from './delivery-fee-policy.mjs';

export const SEVERITY = { INFO: 'INFO', ATTENTION: 'ATTENTION', ACTION_REQUIRED: 'ACTION_REQUIRED', URGENT: 'URGENT' };
const SEV_RANK = { INFO: 0, ATTENTION: 1, ACTION_REQUIRED: 2, URGENT: 3 };

/* THE PUSH SET. Everything not named here is feed-only. The words of each kind (a title that says
   what happened and to whom, and a body that says the one thing to do) and the place a tap goes
   are in notify-target.mjs (WORDS / targetFor / notifyUrl): one module, so a push and a feed row of
   the same alert can never disagree. DRIVER_TRUCK_CHANGE and DRIVER_NEEDS_TRUCK were removed
   (notify-deeplink-1): nothing in the code raised either of them. */
export const PUSH = Object.fromEntries(PUSH_KINDS.map((k) => [k, true]));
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

/* An EXAMPLE of what a kind says, for the owner's settings screen ("What buzzes"). The names are
   sample names; a real alert names the real driver or customer. */
export function pushSentence(category, ev = {}) {
  if (!isPushKind(category)) return null;
  const n = notificationFor({ push_category: category, event_type: ev.event_type || category, delivery_date: ev.delivery_date || null,
    summary: ev.summary || '', count: ev.count, subject_id: ev.subject_id || 'sample' },
    { who: 'Mr. Smith', driverFirst: 'Silas', minutes: '51', feeText: '$20', today: ev.today || undefined, excType: ev.excType,
      packageWords: 'a Junior', requestedDate: ev.delivery_date || null });
  return n ? n.title + '. ' + n.body : null;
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
        summary: 'New order — ' + tidySummary(String(o.summary || '').replace(/^Acknowledge\s+/i, '')), push_category: 'NEW_ORDER' };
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
      /* THE DRIVE COULD NOT BE MEASURED (address not found): said, not silent. When the address is fixed and
         measured, the level changes and the fee-needed alert follows. */
      if (ctx.ldUnmeasured && ctx.ldUnmeasured.has(o.id) && !sentDay) {
        return { ...base, event_type: 'LONG_DISTANCE_FEE_DECISION', severity: 'ACTION_REQUIRED', action_required: 1,
          open_screen: 'today', level: 'UNMEASURED', push_category: 'LONG_DISTANCE_UNMEASURED' };
      }
      return { ...base, event_type: 'LONG_DISTANCE_FEE_DECISION', severity: 'ACTION_REQUIRED', action_required: 1,
        open_screen: 'today', delivery_date: sentDay || null, level: sentDay ? 'SENT' : u,
        push_category: sentDay ? 'LONG_DISTANCE_UNPRICED'
          : (ctx.ldNeedsText && ctx.ldNeedsText.has(o.id) ? 'LONG_DISTANCE_QUOTE_NEEDED' : null) };
    }
    case 'DAY_REVIEW':
      return { ...base, delivery_date: day, event_type: 'PRIOR_DAY_REVIEW_DUE', severity: 'ACTION_REQUIRED', action_required: 1, open_screen: 'today' };
    case 'ORDER_CORRECTION_PROPOSED':
      return { ...base, event_type: 'DRIVER_CORRECTION_PROPOSED', severity: 'ACTION_REQUIRED', action_required: 1, open_screen: 'today' };
    case 'REVIEW_SERVICE_FOLLOW_UP':
      return { ...base, event_type: 'CUSTOMER_ISSUE', severity: 'ACTION_REQUIRED', action_required: 1, open_screen: 'today',
        push_category: 'REVIEW_LOW' };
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
  const [obls, avail, repairs, dropped, recovery, cash, staffingFails, outreach, problems, ldSentRows, notStarted, locProblems, gearRows, ldTextRows, ldNoAnswer, dayAfterRows, ldUnmeasuredRows, uncheckedRows, newOrderRows, ackSentRows, pairRows] = await Promise.all([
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
    /* A driver on today's or tomorrow's route whose phone is not sharing location properly (release-c location). */
    locationProblems(db, { days: [today, tomorrow], now: Date.parse(now) }).catch(() => []),
    /* A driver on tomorrow's route (from 7 PM) or today's who has not confirmed his wheelbarrow and strap (release-c gear). */
    gearNotConfirmed(db, { now: Date.parse(now) }).catch(() => []),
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
      new Date(Date.parse(now) - (await noAnswerHours(db)) * 3600000).toISOString()),
    /* The morning day-after aggregate, once the notifier has raised it (day-after-notify.mjs): kept
       consistent by any sync, created only by the notifier's scheduled pass. */
    q(`SELECT * FROM operator_events WHERE state_key = ? AND resolved_at IS NULL`, DAY_AFTER_STATE + today),
    /* An order whose address the map could not find: the obligation exists, the drive is unknown. */
    q(`SELECT b.id AS obligation_id FROM operator_obligations b JOIN orders o ON o.id = b.entity_id
        WHERE b.type = 'LONG_DISTANCE_PRICE_REQUIRED' AND b.entity_type = 'order' AND b.completed_at IS NULL
          AND o.distance_state = 'NEEDS_REVIEW' AND o.order_status NOT IN ('CANCELED', 'VOID', 'COMPLETED')
          AND o.archived_at IS NULL AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'`),
    /* An order the map would not measure at all (it is off or not answering): nobody has looked, and the
       order might be far away. No obligation exists for this state, so the alert stands on the order. */
    q(`SELECT o.id AS order_id, o.customer_name, COALESCE(d.created_at, o.created_at) AS at
         FROM orders o LEFT JOIN order_distance_quotes d ON d.id = (SELECT id FROM order_distance_quotes d2
                         WHERE d2.order_id = o.id ORDER BY d2.quote_version DESC LIMIT 1)
        WHERE o.distance_state = 'UNCHECKED' AND o.order_status NOT IN ('CANCELED', 'VOID', 'COMPLETED')
          AND o.archived_at IS NULL AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND COALESCE(o.pre_cutover, 0) = 0
          AND TRIM(COALESCE(o.address, '')) <> '' AND COALESCE(o.planned_date, o.requested_date, '9999') >= ?
          AND COALESCE(d.created_at, o.created_at) >= ?`, today, new Date(Date.parse(now) - 2 * 86400000).toISOString()),
    /* A NEW ORDER STILL OWED ITS CONFIRMATION, and confirmations sent whose card TODAY has not closed
       (new-order-push-1): read in new-order-ack.mjs, so this engine reads message history only for
       CUSTOMER_UPDATE_SENT (promise-risk.test.mjs). */
    unackedNewOrders(db),
    acksSentOpenCards(db),
    /* security-1 (owner 2026-11-29): a phone that chose a driver's name and is waiting for an Operator. */
    q(`SELECT r.id, r.created_at, d.display_name FROM driver_pair_requests r JOIN drivers d ON d.id = r.driver_id
        WHERE r.status = 'PENDING' AND r.created_at >= ?`, new Date(Date.parse(now) - 7 * 86400000).toISOString())
  ]);
  const newOrderAt = new Map(newOrderRows.map((r) => [r.id, r.created_at]));
  const ackSent = new Set(ackSentRows.map((r) => r.order_id));
  const ldNeedsText = new Set(ldTextRows.map((r) => r.obligation_id));
  const ldSent = new Map(ldSentRows.map((r) => [r.obligation_id, r.route_date]));
  const ldUnmeasured = new Set(ldUnmeasuredRows.map((r) => r.obligation_id));

  const active = new Map();
  const put = (ev) => {
    const lvl = ev.level || 'ON';
    active.set(ev.state_key, { ...ev, dedupe_key: ev.state_key + '#' + lvl });
  };
  for (const o of obls) {
    if (o.type === 'ACKNOWLEDGE' && ackSent.has(o.entity_id)) continue;
    const ev = obligationEvent(o, today, { ldSent, ldNeedsText, ldUnmeasured });
    if (!ev) continue;
    /* A staffing card is one state per day, whatever its level; everything else is its own
       obligation. The obligation id is the identity: a new one after a close is a new state. */
    ev.state_key = o.type === 'DAY_STAFFING' ? 'STAFFING:' + o.entity_id : 'OBL:' + o.id;
    ev.occurred_at = o.created_at;
    /* ONE STATE PER NEW ORDER (new-order-push-1), whether TODAY's obligation or the order itself said it first: the same
       key, level and words either way, so the row the notifier wrote is the row TODAY keeps, and news from when the
       order arrived. */
    if (o.type === 'ACKNOWLEDGE') {
      ev.state_key = 'NEWORDER:' + o.entity_id;
      ev.occurred_at = newOrderAt.get(o.entity_id) || o.created_at;
      /* No level: an order that has waited past the grace hours is the same news, never a second buzz. */
      ev.level = 'ON';
    }
    ev.task_suppress = suppressKey(o.type, o.entity_type, o.entity_id);
    put(ev);
  }
  for (const r of newOrderRows) {
    if (active.has('NEWORDER:' + r.id)) continue;
    put({ source: 'ORDER', event_type: 'NEW_ORDER', severity: 'ATTENTION', action_required: 1, level: 'ON',
      subject_type: 'order', subject_id: r.id, owner: ownerFor('OBLIGATION_ACKNOWLEDGE'), open_screen: 'orders',
      summary: 'New order — ' + tidySummary(r.customer_name || 'a new order'), occurred_at: r.created_at,
      state_key: 'NEWORDER:' + r.id, task_suppress: suppressKey('ACKNOWLEDGE', 'order', r.id), push_category: 'NEW_ORDER' });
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
  /* A DRIVER PHONE WAITING FOR APPROVAL (security-1). One state per request, so a second request for the same
     driver (a new phone next month) is its own alert; it resolves by itself when the request is approved,
     denied or lapses. The TODAY card it opens is DRIVER_PHONE_NEEDS_APPROVAL, with APPROVE and Deny. */
  for (const r of pairRows) {
    put({ source: 'PAIR', event_type: 'DRIVER_PHONE_NEEDS_APPROVAL', severity: 'ACTION_REQUIRED', action_required: 1,
      subject_type: 'driver_pair_request', subject_id: r.id, owner: ownerFor('DRIVER_PHONE_NEEDS_APPROVAL'),
      open_screen: 'today', occurred_at: r.created_at,
      summary: 'New phone for ' + String(r.display_name || 'a driver').split(' ')[0] + ': waiting for approval',
      state_key: 'PAIR:' + r.id, push_category: 'DRIVER_PHONE_APPROVAL' });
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
  /* NOT ON ALWAYS, OFF, APPROXIMATE, OR TURNED OFF (release-c location). One state per route, so one per
     driver per day; the problem is the level, so the feed keeps when it changed. The push goes once per route
     (notification_sends), to Lyle and Bray (notify-rules.mjs). When the phone reports Always and precise
     again the state is no longer derived and the row resolves by itself. */
  for (const p of locProblems) {
    /* SEVERE (live-track-1, owner 2026-11-13 "I need to know immediately"): his route is going and HSF cannot see the
       truck at all (location off or blocked, sharing turned off, or GO with no position for 5 min). It is its own push
       kind, so a route already buzzed for "not on Always" buzzes again when it gets this bad; urgent, so quiet hours
       never hold it. The level is the problem, so a change of problem is a new row. */
    put({ source: 'ROUTE_LOCATION', event_type: 'DRIVER_LOCATION_NOT_ALWAYS', severity: p.severe ? 'URGENT' : 'ACTION_REQUIRED',
      action_required: 1, subject_type: 'route', subject_id: p.route_id, delivery_date: p.route_date,
      owner: ownerFor('DRIVER_LOCATION_NOT_ALWAYS'), open_screen: 'now', level: p.problem,
      summary: p.headline + ' (' + shortDay(p.route_date) + ')', state_key: 'LOCPERM:' + p.route_id,
      /* NEWS WHEN HSF FIRST SEES IT MATTER (no occurred_at: the moment of this sync). A phone that has said
         While Using since last month becomes news the day he is put on a route, not never. */
      push_category: p.severe ? 'DRIVER_LOCATION_DENIED' : 'DRIVER_LOCATION_OFF' });
  }
  /* WHEELBARROW AND STRAP NOT CONFIRMED (release-c gear, owner 2026-10-17). One state per route, so one per driver
     per day; the push goes once per route (notification_sends) to Lyle and Bray (notify-rules.mjs). When his
     phone confirms the gear for that date (or he says it at the barn, or leaves) the state is no longer derived
     and the row resolves by itself. */
  for (const g of gearRows) {
    put({ source: 'ROUTE_GEAR', event_type: 'DRIVER_GEAR_NOT_CONFIRMED', severity: 'ACTION_REQUIRED', action_required: 1,
      subject_type: 'route', subject_id: g.route_id, delivery_date: g.route_date,
      owner: ownerFor('DRIVER_GEAR_NOT_CONFIRMED'), open_screen: 'today',
      summary: g.headline, state_key: 'GEAR:' + g.route_id, push_category: 'DRIVER_GEAR_NOT_CONFIRMED' });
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
  for (const r of uncheckedRows) {
    put({ source: 'DISTANCE', event_type: 'DISTANCE_NOT_MEASURED', severity: 'ACTION_REQUIRED', action_required: 1,
      subject_type: 'order', subject_id: r.order_id, delivery_date: null, owner: ownerFor('OBLIGATION_LONG_DISTANCE_PRICE_REQUIRED'),
      open_screen: 'today', level: 'UNMEASURED', occurred_at: r.at, state_key: 'DIST:' + r.order_id,
      summary: 'The drive to ' + (String(r.customer_name || 'a customer').split(' ')[0]) + '\u2019s order could not be measured. Check the address.',
      push_category: 'LONG_DISTANCE_UNMEASURED' });
  }
  for (const r of dayAfterRows) {
    put({ source: 'DAY_AFTER', event_type: 'DAY_AFTER_READY', severity: r.severity, action_required: r.action_required,
      subject_type: r.subject_type, subject_id: r.subject_id, delivery_date: null, owner: r.owner, open_screen: 'today',
      level: 'READY', summary: r.summary, occurred_at: r.occurred_at, state_key: r.state_key, push_category: r.push_category });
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
      occurred_at: e.created_at, state_key: 'EXC:' + e.id, task_suppress: SUPPRESS_PREFIX + 'exception|' + e.id,
      push_category: money ? 'PAYMENT_MISMATCH' : 'CUSTOMER_COMPLAINT' });
  }
  for (const s of recovery) {
    put({ source: 'RECOVERY', event_type: 'CUSTOMER_ISSUE', severity: 'ATTENTION', action_required: 1,
      subject_type: 'service_recovery', subject_id: s.id, owner: ownerFor('SERVICE_RECOVERY_DUE'),
      open_screen: 'today', summary: 'A customer is owed a make-up delivery', occurred_at: s.created_at,
      state_key: 'RECOVERY:' + s.id, push_category: 'CUSTOMER_ISSUE_OPEN' });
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

/* The state key of the morning day-after aggregate (one per Eastern day). */
export const DAY_AFTER_STATE = 'DAYAFTER:';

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

/* Write one new active event (used by the notifier's day-after pass). Returns it with its dedupe key. */
export async function recordEvent(db, ev, ts = nowIso()) {
  const full = { ...ev, dedupe_key: ev.state_key + '#' + (ev.level || 'ON') };
  await insertEvent(db, full, ts).run();
  return full;
}

/* A PERSON'S SNOOZE AND DON'T ASK AGAIN REACH THE FEED AND THE PUSH (task-actions.mjs, release B).
 * Until now they only hid a card on TODAY: a snoozed task still wrote its feed row and still buzzed the
 * phone. The occurrence is the one task (obl:/exc:/stop:/drop:/late: card key) or, for DON'T ASK AGAIN,
 * the one type on the one entity.
 *
 *   SNOOZED      the event is HELD: no new row is written, a defined escalation to a worse level waits too
 *                (the row already there is left exactly as it is), and nothing is pushed. When the snooze
 *                runs out the next sync derives it again and it is written and pushed like any new alert.
 *   DON'T ASK    never derived for that occurrence, so never written and never pushed. (The occurrence is
 *                closed, so a row it had resolves in the usual way.) Another entity of the same type, or
 *                the same entity under another type, is untouched.
 * Only events still DESIRED are held: if the truth behind a snoozed row cleared, the row resolves. */
export async function holdsFor(db, events, nowMs) {
  const list = [...events];
  const snoozed = new Set(), suppressed = new Set(), returned = new Map();
  if (!list.length) return { snoozed, suppressed, returned };
  const sn = await snoozedTasks(db, nowMs).catch(() => new Map());
  /* A snooze that has just run out: the alert returns AT that moment, so it is news again and can buzz once. */
  const { results: snRows = [] } = await db.prepare(`SELECT key, value_json FROM operator_settings WHERE key LIKE 'task_snooze:%'`)
    .all().catch(() => ({ results: [] }));
  const ended = new Map();
  for (const r of snRows) {
    let v = null; try { v = JSON.parse(r.value_json); } catch { v = null; }
    if (v && v.until && Date.parse(v.until) <= nowMs) ended.set(String(r.key).slice('task_snooze:'.length), v.until);
  }
  let sup = new Set();
  if (list.some((e) => e.task_suppress)) {
    const { results = [] } = await db.prepare(`SELECT key FROM operator_settings WHERE key LIKE ?`)
      .bind(SUPPRESS_PREFIX + '%').all().catch(() => ({ results: [] }));
    sup = new Set(results.map((r) => r.key));
  }
  for (const e of list) {
    const ck = cardKeyFor(e);
    if (ck && sn.has(ck)) snoozed.add(e.state_key);
    else if (ck && ended.has(ck)) returned.set(e.state_key, ended.get(ck));
    if (e.task_suppress && sup.has(e.task_suppress)) suppressed.add(e.state_key);
  }
  return { snoozed, suppressed, returned };
}
async function holdDesired(db, desired, activeRows, now) {
  const { snoozed, suppressed, returned } = await holdsFor(db, desired.values(), Date.parse(now));
  /* An alert that was held and is written for the first time now happened when the snooze ended. */
  if (returned.size) {
    const have = new Set(activeRows.map((r) => r.state_key));
    for (const [k, until] of returned) {
      const ev = desired.get(k);
      if (ev && !have.has(k) && Date.parse(until) > Date.parse(ev.occurred_at || 0)) ev.occurred_at = until;
    }
  }
  if (!snoozed.size && !suppressed.size) return activeRows;
  for (const k of snoozed) desired.delete(k);
  for (const k of suppressed) desired.delete(k);
  return activeRows.filter((r) => !snoozed.has(r.state_key));
}

/* The same two questions for events that already exist and are about to be pushed (an alert written before
   the person tapped SNOOZE or DON'T ASK AGAIN must not buzz after it). */
async function heldAtDispatch(db, evs, nowMs) {
  const sn = await snoozedTasks(db, nowMs).catch(() => new Map());
  const { results: supRows = [] } = await db.prepare(`SELECT key FROM operator_settings WHERE key LIKE ?`)
    .bind(SUPPRESS_PREFIX + '%').all().catch(() => ({ results: [] }));
  const sup = new Set(supRows.map((r) => r.key));
  if (!sn.size && !sup.size) return new Set();
  const held = new Set();
  for (const ev of evs) {
    const ck = cardKeyFor(ev);
    if (ck && sn.has(ck)) { held.add(ev.dedupe_key); continue; }
    if (!sup.size) continue;
    if (ev.source === 'EXCEPTION' && sup.has(SUPPRESS_PREFIX + 'exception|' + ev.subject_id)) { held.add(ev.dedupe_key); continue; }
    if (ev.obligation_id) {
      const o = await db.prepare(`SELECT type, entity_type, entity_id FROM operator_obligations WHERE id = ?`).bind(ev.obligation_id).first().catch(() => null);
      if (o && sup.has(suppressKey(o.type, o.entity_type, o.entity_id))) held.add(ev.dedupe_key);
    }
  }
  return held;
}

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
      /* WHOSE IT IS follows the ownership map (task-ownership.mjs), not the map as it stood when the row was
         first written: when the owner's rules move a kind of work between Lyle and Bray, the rows still open
         move with it on the next sync, so no one-time backfill is needed. Resolved rows keep their history. */
      if (want.owner && want.owner !== row.owner) {
        stmts.push(db.prepare(`UPDATE operator_events SET owner = ? WHERE id = ?`).bind(want.owner, row.id));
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
           Whichever is closer to breaking speaks for the stop. They are measured differently
           (promise-arrival-1, production 2026-10-24): the texted window is an ARRIVAL window ("arriving
           between 1:00 and 3:30") and is kept by the forecast arrival; the customer's own window is a
           done-by and is kept by the finish. `cs.measures` says which spoke, and the words follow it. */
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
        const summary = first + ': ' + levelWords(level, cs.measures).toLowerCase() +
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
          promise_basis: cs.promise_basis || 'CUSTOMER_WINDOW', measures: cs.measures || 'FINISH',
          planned_arrival_min: s.planned_arrival_min === undefined ? null : s.planned_arrival_min,
          forecast_arrival_min: cs.forecast_arrival, forecast_finish_min: cs.forecast_finish,
          waits_minutes: cs.waits_minutes, projection_is_stale: !!d.projection_is_stale,
          customer_update: draft, customer_told: toldByStop.get(s.route_stop_id) || null,
          words: levelWords(level, cs.measures) });
      }
    }
  }
  const keptRows = await holdDesired(db, desired, activeRows, now);
  const activated = await applyDesired(db, desired, keptRows, { ts: now });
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
  const [desired, { results: allActive = [] }] = await Promise.all([
    deriveDesired(db, { today, now }),
    db.prepare(`SELECT * FROM operator_events WHERE resolved_at IS NULL AND source <> 'PROMISE_RISK'`).all()
      .catch(() => ({ results: [] }))
  ]);
  /* A snoozed or don't-ask-again occurrence is held back from the feed and the push (see holdsFor). */
  const activeRows = await holdDesired(db, desired.active, allActive, now);
  const activated = await applyDesired(db, desired.active, activeRows, { info: desired.info, ts: now });
  const risk = await evaluatePromiseRisk(db, { date: today, now }).catch(() => ({ activated: [] }));
  const all = activated.concat(risk.activated || []);
  const pushed = push ? await dispatchPending(db, env, { now }) : [];
  return { throttled: false, activated: all.map((e) => e.dedupe_key), pushed,
    recoveries_closed: (recoveriesClosed && recoveriesClosed.closed) || 0 };
}

/* ONE SYNC AT A TIME FOR A BURST OF NEW ORDERS (release-e-1, 2026-10-20).
 *
 * An order whose drive needs a decision or could not be measured asks for a sync right away, so Lyle hears
 * about a fee before the plan is sent, even inside quiet hours and not held back by the 15-second throttle
 * (notify-deeplink-1, owner 2026-10-11; notify-fee-needed). That call was unthrottled, so a burst of creates
 * (22 in the scheduling suite; a sheet intake pass in production) started one FULL sync per order, each
 * deriving the whole feed and fanning out pushes, all overlapping in one isolate. Three official gate rounds
 * lost the same 17th create of such a burst to the dev proxy ("Network connection lost"), consistent with a
 * worker torn down mid-request. Not proven to be this; the overlap is worth stopping either way.
 *
 * SINGLE-FLIGHT, COALESCED, NEVER DROPPED. One sync runs at a time in an isolate. A create that arrives while
 * one is running does not start another: it asks for ONE more run after the current one (however many
 * creates asked), so every order is still derived by a sync that started after it existed, right away, as
 * the owner rule says. A plain time window (no new sync for 30 s) was tried first and failed exactly that
 * rule: the fee alert for an order created 10 s after another never went out at once. */
const burst = { inFlight: null, again: false };
export function resetOrderSyncBurstForTest() { burst.inFlight = null; burst.again = false; }
export function syncAfterOrderCreate(db, env, { run = syncOperatorEvents } = {}) {
  if (burst.inFlight) { burst.again = true; return burst.inFlight.then(() => ({ coalesced: true })); }
  const job = (async () => {
    let last = null;
    do {
      burst.again = false;
      last = await run(db, env, { throttle: false }).catch((e) => ({ failed: String((e && e.message) || e) }));
    } while (burst.again);
    /* Cleared in the same turn as the last check, so a create arriving now starts a run of its own
       rather than asking a run that has already decided to stop. */
    burst.inFlight = null;
    return last;
  })();
  burst.inFlight = job;
  return job;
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

/* THE ALERT'S OWN ID. An event just activated has no row id in hand (the row was written in a batch);
   a push must carry the row's id, so it is read back by the dedupe key before anything is sent. */
async function attachIds(db, evs) {
  const need = evs.filter((e) => !e.id && e.dedupe_key);
  if (!need.length) return;
  for (let i = 0; i < need.length; i += 40) {
    const part = need.slice(i, i + 40);
    const { results = [] } = await db.prepare(
      `SELECT id, dedupe_key FROM operator_events WHERE dedupe_key IN (${part.map(() => '?').join(',')})`)
      .bind(...part.map((e) => e.dedupe_key)).all().catch(() => ({ results: [] }));
    const by = new Map(results.map((r) => [r.dedupe_key, r.id]));
    for (const e of part) if (by.has(e.dedupe_key)) e.id = by.get(e.dedupe_key);
  }
}

export async function dispatchPushes(db, env, events, { now = nowIso(), fetchImpl, rules = null } = {}) {
  let due = (events || []).filter((e) => e && e.push_category && isPushKind(e.push_category));
  if (!due.length) return [];
  await attachIds(db, due);
  /* Nothing buzzes for an occurrence a person snoozed or told HSF not to ask about again. */
  const heldOut = await heldAtDispatch(db, due, Date.parse(now));
  if (heldOut.size) due = due.filter((e) => !heldOut.has(e.dedupe_key));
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
      /* A new order is the alert Lyle asked for by name (new-order-push-1, 2026-11-02): a list a phone froze before it
         existed does not keep it from him. */
      if (ev.push_category === 'NEW_ORDER') return true;
      /* A low review used to buzz as CUSTOMER_COMPLAINT: a phone that named that kind still hears it. */
      try { const l = JSON.parse(x.categories_json); return l.indexOf(ev.push_category) !== -1 || (ev.push_category === 'REVIEW_LOW' && l.indexOf('CUSTOMER_COMPLAINT') !== -1); } catch { return true; }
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
    await markClaimEpoch(db, nowMs);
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

/* WHAT THE SERVICE WORKER SHOWS FOR THE PUSH THAT WOKE IT, and where that notification goes.
 *
 * HSF's pushes carry no body, so on receipt the phone asks. The phone proves which subscription it
 * is with its own endpoint (a capability URL only the push service and HSF hold). THE ANSWER IS
 * THAT PUSH'S OWN ALERT, NOT THE NEWEST ONE (notify-deeplink-1): each alert pushed to a phone is
 * handed out ONCE, oldest first, and claimed for that phone (operator_settings push_claims:<sub>),
 * so two pushes 25 seconds apart become two notifications that each say and open their own alert.
 * The words and the address come from notify-target.mjs, the same function the feed uses.
 *
 * An alert whose push never reached the phone stays unclaimed for at most an hour (the push TTL).
 * A fetch that finds nothing unclaimed gets the generic fallback, never somebody else's alert. */
async function claimOnce(db, subId, id, now) {
  const key = 'push_claims:' + subId;
  for (let i = 0; i < 5; i++) {
    const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind(key).first().catch(() => null);
    let cur = { ids: [] }; try { cur = row ? JSON.parse(row.value_json) : cur; } catch { cur = { ids: [] }; }
    if (!Array.isArray(cur.ids)) cur.ids = [];
    if (cur.ids.indexOf(id) !== -1) return false;
    const next = JSON.stringify({ ids: cur.ids.concat([id]).slice(-60) });
    const at = new Date(now).toISOString();
    const res = row
      ? await db.prepare(`UPDATE operator_settings SET value_json = ?, updated_at = ? WHERE key = ? AND value_json = ?`)
          .bind(next, at, key, row.value_json).run().catch(() => null)
      : await db.prepare(`INSERT OR IGNORE INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'SYSTEM:push')`)
          .bind(key, next, at).run().catch(() => null);
    if (res && res.meta && res.meta.changes) return true;
  }
  return false;
}
/* THE FIRST PUSH THIS CODE SENT, remembered. An alert pushed before then was shown by the older
   service worker and was never claimed; it must not be handed out again to a later push. Until a push
   has been sent by this code there is nothing to hand out but the hour window. */
async function markClaimEpoch(db, now) {
  const at = new Date(now).toISOString();
  await db.prepare(`INSERT OR IGNORE INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('push_claim_epoch', ?, ?, 'SYSTEM:push')`)
    .bind(JSON.stringify(at), at).run().catch(() => null);
}
async function readClaimEpoch(db) {
  const r = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'push_claim_epoch'`).first().catch(() => null);
  try { return r ? (Date.parse(JSON.parse(r.value_json)) || 0) : 0; } catch { return 0; }
}

export async function latestPushFor(db, endpoint, { withinMinutes = 60, now = Date.now() } = {}) {
  if (!endpoint) return null;
  const sub = await db.prepare(`SELECT id, identity FROM push_subscriptions WHERE endpoint = ? AND active = 1`)
    .bind(String(endpoint)).first().catch(() => null);
  if (!sub) return null;
  const rules = await readRules(db);
  const epoch = await readClaimEpoch(db);
  const floor = Math.max(now - withinMinutes * 60000, epoch);
  const { results: pushed = [] } = await db.prepare(
    `SELECT * FROM operator_events WHERE pushed_at IS NOT NULL AND pushed_at >= ? ORDER BY pushed_at ASC LIMIT 60`)
    .bind(new Date(floor).toISOString()).all().catch(() => ({ results: [] }));
  /* The alerts that went to THIS person — by the owner's rules, or (if the rules changed since)
     because the card is theirs. */
  /* Lyle's phone is only ever handed a new order (new-order-push-1, 2026-11-02): a card of his that buzzed Bray is not his push. */
  const mine = pushed.filter((r) => recipientsFor(rules, r.push_category, r.owner).includes(sub.identity) ||
    (r.owner === sub.identity && (sub.identity !== 'OPERATOR' || lyleHears(r.push_category))));
  /* A TEST from MORE -> Notifications joins the same line, in the order it was sent. */
  const t = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'push_test_last'`).first().catch(() => null);
  let test = null; try { test = t ? JSON.parse(t.value_json) : null; } catch { test = null; }
  const line = mine.map((r) => ({ at: String(r.pushed_at), ev: r }));
  if (test && test.at && (!test.identity || test.identity === sub.identity || test.identity === 'ADMIN') &&
      Date.parse(test.at) >= now - 5 * 60000) line.push({ at: String(test.at), test });
  line.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
  for (const item of line) {
    if (item.test) {
      if (await claimOnce(db, sub.id, 'test:' + item.test.at, now)) {
        return { title: 'High School Firewood', body: NOTIFICATION_TEXT, tag: 'hsf-test', url: '/operator/#today',
          notification_id: 'test:' + item.test.at, task_id: null, target: { screen: 'today' } };
      }
      continue;
    }
    if (await claimOnce(db, sub.id, item.ev.id, now)) {
      const facts = (await loadFacts(db, [item.ev], { now })).get(item.ev.id) || {};
      return notificationFor(item.ev, facts);
    }
  }
  return null;
}

/* ------------------------------------------------------------------ the feed */

/* THE FEED, WITH EACH ROW'S OWN TARGET (notify-deeplink-1). A row carries its notification_id (its
   row id), the task it points to, and the one target and address built by notify-target.mjs, so
   OPEN on a row goes where a push of the same alert goes. REORDER_DUE is shared: it is in Lyle's
   feed and in Bray's (owner 2026-10-05). */
export async function eventFeed(db, { identity = null, limit = 60, days = 14 } = {}) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const mineOnly = identity && identity !== 'ADMIN';
  const { results = [] } = await db.prepare(
    `SELECT id, dedupe_key, state_key, event_type, severity, action_required, occurred_at, subject_type, subject_id,
            delivery_date, owner, summary, open_screen, level, resolved_at, resolved_reason, push_category, pushed_at,
            obligation_id, source
       FROM operator_events
      WHERE (occurred_at >= ? OR resolved_at IS NULL)` + (mineOnly ? ` AND (owner = ? OR owner IS NULL OR event_type = 'REORDER_DUE')` : '') + `
      ORDER BY CASE WHEN resolved_at IS NULL AND action_required = 1 THEN 0 ELSE 1 END,
               occurred_at DESC
      LIMIT ?`).bind(since, ...(mineOnly ? [identity] : []), limit).all().catch(() => ({ results: [] }));
  const facts = await loadFacts(db, results).catch(() => new Map());
  return results.map((r) => {
    const target = targetFor(r, facts.get(r.id) || {});
    return { ...r, active: !r.resolved_at, action_required: !!r.action_required,
      notification_id: r.id, task_id: target.task_id || null, target, url: notifyUrl(target),
      words: (r.level && RISK_WORDS[r.level] && /PROMISE/.test(r.event_type)) ? RISK_WORDS[r.level]
        : (EVENT_WORDS[r.event_type] || String(r.event_type).replace(/_/g, ' ').toLowerCase()) };
  });
}

/* A promise's label says how close it is, not only that it is close. */
const RISK_WORDS = { ATTENTION: 'Promise getting close', PUSH: 'Promise getting tight',
  URGENT: 'Promise about to be missed', MISS: 'Projected to miss the promise' };

/* The feed never shows a database name. */
export const EVENT_WORDS = {
  NEW_ORDER: 'New order',
  DRIVER_PHONE_NEEDS_APPROVAL: 'New driver phone',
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
  DRIVER_LOCATION_NOT_ALWAYS: 'Driver location setting',
  DRIVER_GEAR_NOT_CONFIRMED: 'Wheelbarrow, strap and blower or broom not confirmed',
  CUSTOMER_COMPLAINT: 'Customer complaint',
  PAYMENT_MISMATCH: 'Payment does not match',
  REORDER_DUE: 'Reorder texts due',
  LONG_DISTANCE_NO_ANSWER: 'No answer to the fee text',
  DISTANCE_NOT_MEASURED: 'Drive not measured',
  DRIVER_OUTREACH_NEEDED: 'Drivers to contact',
  COMMITTED_SHIFT_AT_RISK: 'Confirmed shift changed',
  COMMITTED_DRIVER_CHANGED: 'Confirmed driver changed plans',
  WORK_OFFER_SENT: 'Work offer sent',
  DRIVER_CONFIRMED: 'Driver confirmed',
  DRIVER_DECLINED: 'Driver declined',
  SOFT_AVAILABILITY_RECEIVED: 'Driver could work'
};
