/* What the Operator owes the business, derived from the business.

   Every reminder in this system used to be computed where it was displayed,
   which meant TODAY, the money screen and any future notification could each
   have a slightly different idea of what was outstanding. This file is the one
   derivation. TODAY reads it. Notifications read it. Nothing else invents a
   reminder.

   Two rules that shape all of it:

   1. AN OBLIGATION IS SOMETHING A PERSON MUST DO. A delivery that went well
      creates none. A route Harlan approved himself creates none — telling
      someone what they just did is noise, not information.

   2. AN OBLIGATION IS DISCHARGED BY EVIDENCE, not by a button that says "done".
      An acknowledgment is complete because a communication row exists; a
      payment is confirmed because a reconciliation happened. That way the list
      cannot drift from the truth. */

import { zelleCheck } from './zelle.mjs';
import { payLaterAtSql, payLinkAtSql, FOLLOW_UP_HOURS as PAY_LATER_FOLLOW_UP_HOURS, dayClockWords } from './pay-later.mjs';
import { newId, nowIso } from './db.mjs';
import { suppressedKeys, suppressKey } from './task-actions.mjs';
import { businessToday, businessDayRange, businessStamp, addDays } from './business-date.mjs';
import { daysNeedingReview, dayReviewTitle } from './day-review.mjs';
import { followUpQueue, followUpsSettled, queueTitle, queueDetail } from './customer-follow-up.mjs';
import { HOLDING_TRIGGERS } from './route-repair-auto.mjs';
import { orderSourceHealth, reviewSourceQuiet } from './order-sync-health.mjs';
import { hasNoPackage, noPackageSummary, noPackageDetail, NO_PACKAGE_SETTLE_MINUTES, NO_PACKAGE_OPEN_STATUSES } from './no-package.mjs';
import { cardWords as addressCardWords } from './address-truth.mjs';
import { canonicalOf } from './availability-state.mjs';
import { effectiveWindow } from './effective-window.mjs';
import { toldClockOfSchedule, toldFromPlanJson, toldClockFromPlan, toldMinutesFromPlan, clockOfMinutes } from './told-barn-time.mjs';
import { NOMINAL_DAY_START_MINUTES } from './commitments.mjs';

export const TYPES = [
  'ACKNOWLEDGE', 'DAY_BEFORE', 'APPROVE_ROUTE', 'REAPPROVE',
  'VERIFY_PAYMENT', 'FOLLOW_UP_UNPAID', 'ISSUE', 'SOURCE_STALLED',
  /* 5.0H.1 — customer relationship, not Saturday work. */
  'THANK_REVIEWER', 'MATCH_REVIEWER', 'REVIEW_SERVICE_FOLLOW_UP',
  /* P1 — the day is over and nobody has settled it. See _lib/day-review.mjs. */
  'DAY_REVIEW',
  /* P3 — how many drivers this day needs, and whose truck nobody has measured.
     See _lib/staffing-decision.mjs. */
  'DAY_STAFFING', 'GET_TRUCK_INFO',
  /* P5A — the day after a delivery, ask the customer whether it was alright.
     See _lib/customer-follow-up.mjs. */
  'CUSTOMER_FOLLOW_UP',
  /* P2R — a driver saw something different at the door; a person decides. */
  'ORDER_CORRECTION_PROPOSED',
  /* P2R — HSF worked out a repair it is not allowed to apply on its own. */
  'ROUTE_REPAIR_NEEDS_APPROVAL',
  /* P2R — two consistent loads say a truck's capacity may be wrong. */
  'TRUCK_CAPACITY_CONCERN',
  /* A customer one of the kids referred, whose referrer is not driving that day. Blocks APPROVE & SEND for
     the day until he is driving or the owner chooses to deliver without him. See referral-pins.mjs. */
  'REFERRER_NOT_DRIVING',
  /* intake-no-package-1 - an order came through with no package. Lyle asks the customer what they want;
     the card clears when the order has a package or a custom line. See _lib/no-package.mjs. */
  'NO_PACKAGE',
  /* intake-hardening-1 - something about an arriving order a person has to look at: a later order folded into
     an open one with a different date, quantity or note; add-on packages the old form asks for in words; a
     package nobody could read. Raised once, at intake, in the import's own batch (intakeCheckStatements);
     closed by RESOLVE on the card, or by the order closing. */
  'ORDER_INTAKE_CHECK',
  /* review-feed-1 - a Google review read automatically (google-reviews-feed.mjs) that might be one of Lyle's customers
     but is not certain: "Is '<reviewer>' <customer> (<day>)? YES / NO / SOMEONE ELSE". One small card per review, closed
     by his answer (the match stops being NEEDS_REVIEW). */
  'CONFIRM_REVIEWER',
  /* address-truth-1 (2026-10-23) - an open order's address needs a look before its day is sent: the town and the ZIP
     disagree, the map matched only part of it, no house number or no ZIP. One card per order, USE THIS (the suggested
     address) / KEEP AS TYPED; it closes when the address is VERIFIED or KEPT, or the order closes. See address-truth.mjs. */
  'ADDRESS_CHECK',
  /* promise-arrival-1 (production 2026-10-24) - a driver on today's or tomorrow's route whose YES has no start time,
     which nobody but the driver himself confirmed as "all day": the plan put him at the barn at a time nobody said.
     One card per driver-day for Bray: "Ask Warrick Chalmers what time he can be at the barn Sunday". See the section. */
  'DRIVER_START_ASSUMED'
];

export const URGENCY_RANK = { CRITICAL: 0, HIGH: 1, NORMAL: 2, LOW: 3 };

/* How long each kind may sit before it is worth interrupting someone about.
   Deliberately generous: the owner asked for next actions, not event spam. */
/* Money in words, for cards. A missing amount is a question mark, never a zero. */
const money = (c) => ((c === null || c === undefined) ? '?' : '$' + (Number(c) / 100).toFixed(2));

const GRACE_HOURS = {
  /* 5.0H.3: was 18. An acknowledgment obligation now exists from the moment the
     order lands — the grace only ever controlled how URGENT it looked, but the
     TODAY card was also hidden behind it, so an order that arrived at breakfast
     was invisible until the next morning. HIGH after a few hours; present
     immediately. */
  ACKNOWLEDGE: 4,
  DAY_BEFORE: 0,
  APPROVE_ROUTE: 0,
  REAPPROVE: 0,
  VERIFY_PAYMENT: 24,
  FOLLOW_UP_UNPAID: 72,
  ISSUE: 0,
  SOURCE_STALLED: 0,
  /* Deliberately slack. Thanking someone is genuinely nice to do and genuinely
     not urgent; nagging about it the same afternoon would make the whole list
     less credible. */
  THANK_REVIEWER: 48,
  MATCH_REVIEWER: 48,
  CONFIRM_REVIEWER: 0,
  REVIEW_SERVICE_FOLLOW_UP: 4,
  /* The morning after. Present the moment the day is over, because the owner is looking for it
     then — and because money nobody has counted gets harder to reconstruct every day it waits. */
  DAY_REVIEW: 0,
  /* A day that cannot be staffed is today's problem, not tomorrow's. */
  DAY_STAFFING: 0,
  /* A truck nobody has measured is Bray's errand, and a slack one. */
  GET_TRUCK_INFO: 24,
  /* Present the morning after, because that is when it is worth doing. It is NORMAL urgency
     and therefore never notified: a message HSF wants somebody to send is not worth waking
     anyone up for, and the fastest way to make notifications ignored is to send one per
     delivery. */
  CUSTOMER_FOLLOW_UP: 0,
  /* A driver standing in a driveway with a different package than HSF expected
     is waiting on this, and so is the money. */
  ORDER_CORRECTION_PROPOSED: 0,
  /* A day that no longer works is today's problem. */
  ROUTE_REPAIR_NEEDS_APPROVAL: 0,
  /* A question for Bray, not an emergency: nothing changes until a third load
     agrees. Shown at once (NORMAL, so never a notification) — a flag that stays
     hidden for a day is not a flag. */
  TRUCK_CAPACITY_CONCERN: 0,
  REFERRER_NOT_DRIVING: 0,
  /* Present at once (after the settle minutes in no-package.mjs): the customer is waiting to be asked. */
  NO_PACKAGE: 0,
  /* The customer said something HSF did not act on by itself; Lyle reads it the same day. */
  ORDER_INTAKE_CHECK: 0,
  /* A driver sent to the wrong town costs the whole day: shown at once. */
  ADDRESS_CHECK: 0,
  /* Asked the day before, while there is still time to move his stops (production 2026-10-24). */
  DRIVER_START_ASSUMED: 0
};

const hoursSince = (iso) => (Date.now() - new Date(iso).getTime()) / 3600000;

/* Create if missing, leave alone if already open, and never duplicate. */
async function raise(db, spec) {
  const [r] = await raiseMany(db, [spec]);
  return r;
}

/* RAISE A WHOLE BATCH IN THREE ROUND TRIPS, NOT TWO PER ROW.

   `raise()` used to do a SELECT and then an INSERT or UPDATE, awaited one at a
   time. `deriveObligations` calls it once per candidate row, so on a database
   with 7,736 review events the TODAY screen was issuing thousands of sequential
   D1 statements. Measured on that database: **5.9 seconds** for
   `/api/operator/today`, against 0.07s for `/api/operator/orders` over 1,219
   orders. The comment on deriveObligations said it was "cheap enough to run on
   every TODAY load" — measurement disagreed.

   The shape is the same and the semantics are identical: one query reads every
   open obligation of the types being raised, the decisions are made in memory,
   and the writes go out in a single `db.batch()`. */
async function raiseMany(db, specs) {
  if (!specs || !specs.length) return [];
  /* DON'T ASK AGAIN (task-actions.mjs): an occurrence a person closed for good is not raised again. It
     is ONE type on ONE entity; nothing else is touched. */
  /* The suppressed keys and the open set are asked together (today-speed-2): one round trip, not two. */
  const typesAll = [...new Set(specs.map((x) => x.type))];
  const openP = db.prepare(
    `SELECT id, type, entity_type, entity_id, urgency, summary, detail, due_at FROM operator_obligations
      WHERE completed_at IS NULL AND type IN (${typesAll.map(() => '?').join(',')})`
  ).bind(...typesAll).all();
  openP.catch(() => {});
  const quiet = await suppressedKeys(db, specs);
  if (quiet.size) {
    const kept = specs.filter((x) => !quiet.has(suppressKey(x.type, x.entityType, x.entityId)));
    const dropped = specs.length - kept.length;
    if (dropped) {
      const rest = await raiseMany(db, kept);
      return specs.map((x) => (quiet.has(suppressKey(x.type, x.entityType, x.entityId))
        ? { id: null, created: false, suppressed: true } : rest.shift()));
    }
  }

  const { results: open = [] } = await openP;

  const key = (t, et, ei) => t + '\u0000' + et + '\u0000' + ei;
  const byKey = new Map(open.map((o) => [key(o.type, o.entity_type, o.entity_id), o.id]));
  /* AN UNCHANGED CARD IS NOT REWRITTEN (operator-parity-1, owner 2026-10-20 "the Operator is slow to load"). Production
     TODAY rewrote every open obligation on every load (164 reviewer cards and more: 911 D1 statements, ~4.5-6 s). The
     row as it stands is read with the open set, and an UPDATE goes out only when urgency, summary, detail or due date
     actually changed. The end state is the same row. */
  const rowOf = new Map(open.map((o) => [o.id, o]));
  const same = (a, b) => (a === undefined || a === null ? null : a) === (b === undefined || b === null ? null : b);

  const ts = nowIso();
  const statements = [];
  const out = [];

  /* Two specs for the same entity in one batch would otherwise both insert,
     leaving a duplicate obligation that nothing would ever discharge. */
  const seen = new Map();

  for (const spec of specs) {
    const { type, entityType, entityId, urgency = 'NORMAL', summary, detail, dueAt = null } = spec;
    const k = key(type, entityType, entityId);
    const existingId = seen.get(k) || byKey.get(k);

    if (existingId) {
      const was = rowOf.get(existingId);
      if (was && same(was.urgency, urgency) && same(was.summary, summary || null) && same(was.detail, detail || null) && same(was.due_at, dueAt)) {
        out.push({ id: existingId, created: false });
        continue;
      }
      statements.push(db.prepare(
        `UPDATE operator_obligations SET urgency = ?, summary = ?, detail = ?, due_at = ? WHERE id = ?`
      ).bind(urgency, summary || null, detail || null, dueAt, existingId));
      out.push({ id: existingId, created: false });
      continue;
    }

    const id = newId('obl');
    seen.set(k, id);
    statements.push(db.prepare(
      `INSERT INTO operator_obligations
         (id, type, entity_type, entity_id, urgency, summary, detail, created_at, due_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, type, entityType, entityId, urgency, summary || null, detail || null, ts, dueAt));
    out.push({ id, created: true });
  }

  if (statements.length) await db.batch(statements);
  return out;
}

/* Close anything of this type for this entity, recording what discharged it. */
async function discharge(db, { type, entityType, entityId, by = 'system', evidence = null }) {
  const res = await db.prepare(
    `UPDATE operator_obligations
        SET completed_at = ?, completed_by = ?, evidence_ref = ?
      WHERE type = ? AND entity_type = ? AND entity_id = ? AND completed_at IS NULL`
  ).bind(nowIso(), by, evidence, type, entityType, entityId).run();
  return (res.meta && res.meta.changes) || 0;
}

/* The same statement for many entities, sent once. Used by deriveObligations,
   which discharges one obligation per acknowledged order and per handled
   review — thousands of round trips on a busy database, for writes that do not
   depend on each other. */
async function dischargeMany(db, specs) {
  if (!specs || !specs.length) return 0;
  /* ONLY WHAT IS OPEN IS CLOSED (operator-parity-1): TODAY discharged one obligation per acknowledged order and handled
     review on every load, almost all of them already closed. The open ones of these types are read first and only
     those get the UPDATE; one that is already closed was a no-op before and is simply not sent now. */
  const types = [...new Set(specs.map((x) => x.type))];
  let openKeys = null;
  try {
    const { results: open = [] } = await db.prepare(
      `SELECT type, entity_type, entity_id FROM operator_obligations
        WHERE completed_at IS NULL AND type IN (${types.map(() => '?').join(',')})`).bind(...types).all();
    openKeys = new Set(open.map((o) => o.type + '\u0000' + String(o.entity_type) + '\u0000' + String(o.entity_id)));
  } catch { openKeys = null; }
  const live = openKeys ? specs.filter((x) => openKeys.has(x.type + '\u0000' + String(x.entityType) + '\u0000' + String(x.entityId))) : specs;
  if (!live.length) return 0;
  const ts = nowIso();
  const statements = live.map(({ type, entityType, entityId, by = 'system', evidence = null }) =>
    db.prepare(
      `UPDATE operator_obligations
          SET completed_at = ?, completed_by = ?, evidence_ref = ?
        WHERE type = ? AND entity_type = ? AND entity_id = ? AND completed_at IS NULL`
    ).bind(ts, by, evidence, type, entityType, entityId));
  const res = await db.batch(statements);
  return res.reduce((n, r) => n + ((r.meta && r.meta.changes) || 0), 0);
}

/* THE SAME OBLIGATION, AS ONE STATEMENT THAT JOINS SOMEONE ELSE'S TRANSACTION.

   `raiseMany` reads the open obligations, decides in memory, then writes. That
   is two round trips, so it cannot be part of a caller's batch — which is
   exactly the 5.0H.10 defect ChatGPT found at finding 10: the import committed
   the raw source and the audit, and THEN raised SOURCE_ITEM_CONFLICT. A
   failure in between attached a source row to an order with no review
   obligation attached to it, and nothing would ever notice.

   This builds ONE statement that both inserts and de-duplicates:
   `INSERT ... SELECT ... WHERE NOT EXISTS (an open one)`. It needs no prior
   read, so it can be handed to a caller's db.batch() and inherit that
   transaction. The `WHERE NOT EXISTS` handles the ordinary repeat; the unique
   partial index added in migration 0019 handles two writers racing it, by
   aborting the loser's whole batch rather than leaving two open obligations
   that each have to be discharged separately. */
function raiseStatement(db, spec) {
  const { type, entityType, entityId, urgency = 'NORMAL', summary, detail, dueAt = null } = spec;
  return db.prepare(
    `INSERT INTO operator_obligations
       (id, type, entity_type, entity_id, urgency, summary, detail, created_at, due_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM operator_obligations
         WHERE type = ? AND entity_type = ? AND entity_id = ? AND completed_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM operator_settings WHERE key = ?)`
  ).bind(newId('obl'), type, entityType, entityId, urgency, summary || null, detail || null,
    nowIso(), dueAt, type, entityType, entityId, suppressKey(type, entityType, entityId));
}

/* ONE CARD PER ORDER FOR WHAT INTAKE COULD NOT SETTLE (intake-hardening-1, 2026-10-17).

   Several rows can land on one order (a twin, then the customer coming back two days later), and each may add a
   thing for Lyle to check. A second card per row would be noise, and raiseStatement alone would keep only the
   first row's words. So: append this row's words to the open card if there is one, and open one if there is
   not. Two statements for the caller's batch, in that order, so the append never touches a card this same
   batch just opened. DON'T ASK AGAIN on the card is honoured by raiseStatement. */
export const INTAKE_CHECK = 'ORDER_INTAKE_CHECK';
export function intakeCheckStatements(db, { orderId, customerName = null, lines = [], kind = null }) {
  const words = (lines || []).map((l) => String(l || '').trim()).filter(Boolean);
  if (!orderId || !words.length) return [];
  const detail = words.join(' \u00b7 ');
  const whose = customerName ? customerName + '\u2019s' : 'this';
  return [
    /* The same words are never appended twice: the website writes every order as two rows, and both rows can
       carry the same problem (a phone the sheet turned into #ERROR!, phone-plain-text-1). */
    db.prepare(
      `UPDATE operator_obligations SET detail = CASE WHEN TRIM(COALESCE(detail, '')) = '' THEN ?
                                                     WHEN instr(detail, ?) > 0 THEN detail
                                                     ELSE detail || ' \u00b7 ' || ? END
        WHERE type = ? AND entity_type = 'order' AND entity_id = ? AND completed_at IS NULL`
    ).bind(detail, detail, detail, INTAKE_CHECK, orderId),
    raiseStatement(db, {
      type: INTAKE_CHECK, entityType: 'order', entityId: orderId, urgency: 'HIGH',
      summary: kind === 'phone'
        ? 'Check ' + whose + ' phone: it did not come through from the order sheet'
        : 'Check ' + whose + ' order: the customer asked for something HSF did not add',
      detail
    })
  ];
}

export { raise, raiseMany, raiseStatement, discharge, dischargeMany };

/* Re-derive the whole picture. Cheap enough to run on every TODAY load, which
   keeps the list honest without a cron job to go wrong. */
export async function deriveObligations(db, { date = null, noPackageSettleMinutes = NO_PACKAGE_SETTLE_MINUTES } = {}) {
  const today = date || businessToday();
  /* A repair is for a day still ahead or under way. TODAY may be read for an earlier VIEW date; a day before the real
     business day is never repaired whatever day is on screen (production 2026-10-22). */
  const realToday = businessToday();
  const repairFloor = today > realToday ? today : realToday;
  const tomorrow = new Date(Date.parse(today + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);

  /* Everything this pass wants to raise, collected and written once.

     Each section used to await a SELECT and a write per row. That is fine at
     three orders and ruinous at several thousand: measured at 5.9 seconds for
     one TODAY load on a database with 7,736 review events, against 0.07s for
     the orders list over 1,219 orders. Nothing about the rules changed — only
     when the writes happen. */
  const pending = [];
  const closing = [];

  /* EVERY READ THIS PASS MAKES, STARTED TOGETHER (OCP1, 2026-09-22).

     None of these depends on another: each section below reads the database as it stood when
     TODAY opened, decides in memory, and the writes go out together at the end. Awaiting them
     one at a time cost a D1 round trip each (~45 ms in production) — on 2026-09-22, about 100
     trips and 4.5 s of a 7.8 s TODAY. Started together, a coalescing binding sends them as one
     batch (d1-coalesce.mjs) and a plain one runs them in parallel. `quiet` only stops a read
     that fails before its section is reached from being reported as unhandled; the section
     still sees the failure exactly where it used to. */
  const quiet = (p) => { p.catch(() => {}); return p; };
  const pre = {
    unacked: quiet(db.prepare(
        `SELECT o.id, o.customer_name, o.created_at, o.package FROM orders o
          WHERE o.order_status = 'NEW'
            AND o.archived_at IS NULL AND o.pre_cutover = 0
            AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
            AND NOT EXISTS (SELECT 1 FROM communication_events c
                             WHERE c.order_id = o.id AND c.type = 'ACK_SENT' AND c.status = 'SENT')`
      ).all()),
    acked: quiet(db.prepare(
        `SELECT DISTINCT c.order_id, c.id AS comm_id FROM communication_events c
          WHERE c.type = 'ACK_SENT' AND c.status = 'SENT'`
      ).all()),
    tomorrowStops: quiet(db.prepare(
        `SELECT s.id AS stop_id, o.id AS order_id, o.customer_name
           FROM route_stops s
           JOIN routes r ON r.id = s.route_id
           JOIN orders o ON o.id = s.order_id
          WHERE r.route_date = ? AND r.status = 'APPROVED' AND s.status = 'PENDING'
            AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
            AND NOT EXISTS (SELECT 1 FROM communication_events c
                             WHERE c.order_id = o.id AND c.type = 'DAY_BEFORE_SENT'
                               AND c.status = 'SENT'
                               /* Sent for this delivery on any day counts (CUSTOMER PROMISE 2),
                                  as in messages.mjs; today's window covers old stop-less rows. */
                               AND (c.route_stop_id = s.id
                                    OR (c.occurred_at >= ? AND c.occurred_at < ?)))`
      ).bind(tomorrow, ...(() => { const w = businessDayRange(today);
        return [w.startIso, w.endIso]; })()).all()),
    openDayBefore: quiet(db.prepare(
        `SELECT b.entity_id, o.order_status,
                (SELECT COUNT(*) FROM route_stops s2 JOIN routes r2 ON r2.id = s2.route_id
                  WHERE s2.order_id = b.entity_id AND r2.route_date >= ?
                    AND s2.status = 'PENDING' AND r2.status = 'APPROVED') AS still_pending
           FROM operator_obligations b
           LEFT JOIN orders o ON o.id = b.entity_id
          WHERE b.type = 'DAY_BEFORE' AND b.entity_type = 'order' AND b.completed_at IS NULL`
      ).bind(today).all()),
    draftRoutes: quiet(db.prepare(
        `SELECT r.id, r.route_date, d.display_name,
                (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id) AS stops
           FROM routes r LEFT JOIN drivers d ON d.id = r.driver_id
          WHERE r.status = 'DRAFT' AND r.route_date >= ? AND r.route_date <= ?
            AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`
      ).bind(today, tomorrow).all()),
    openApprovals: quiet(db.prepare(
        `SELECT o.type, o.entity_id, r.route_date, r.status FROM operator_obligations o
           LEFT JOIN routes r ON r.id = o.entity_id
          WHERE o.type IN ('APPROVE_ROUTE', 'REAPPROVE') AND o.entity_type = 'route'
            AND o.completed_at IS NULL`
      ).all()),
    changed: quiet(db.prepare(
        `SELECT DISTINCT s.route_id, r.route_date FROM order_changes oc
           JOIN route_stops s ON s.id = oc.route_stop_id
           JOIN routes r ON r.id = s.route_id
          WHERE oc.needs_reapproval = 1 AND r.status = 'APPROVED'
            AND oc.created_at > COALESCE(r.approved_at, '')
            AND r.route_date >= ?`
      ).bind(today).all()),
    awaiting: quiet(db.prepare(
        `SELECT re.id, re.customer_name, re.payment_method, re.occurred_date, re.route_stop_id,
                p.verified_amount_cents, re.amount_cents, re.created_at
           FROM revenue_entries re
           LEFT JOIN payment_status p ON p.route_stop_id = re.route_stop_id
          WHERE re.data_mode = 'PRODUCTION' AND re.status = 'AWAITING_CONFIRMATION'
            /* pay-later-1: a driver's UNPAID booked as awaiting (before the statusFor fix) is a debt, not a payment to confirm. */
            AND NOT (UPPER(COALESCE(re.payment_method, '')) = 'UNPAID' AND COALESCE(re.received_cents, 0) <= 0)`
      ).all()),
    openUnpaid: quiet(db.prepare(
        `SELECT b.entity_id, re.status, re.amount_cents, re.received_cents FROM operator_obligations b
           LEFT JOIN revenue_entries re ON re.id = b.entity_id
          WHERE b.type = 'FOLLOW_UP_UNPAID' AND b.entity_type = 'revenue_entry' AND b.completed_at IS NULL`
      ).all()),
    unpaid: quiet(db.prepare(
        `SELECT id, customer_name, occurred_date, status, created_at,
                ${payLaterAtSql('revenue_entries.route_stop_id')} AS pay_later_at,
                ${payLinkAtSql('revenue_entries.route_stop_id')} AS pay_link_at
           FROM revenue_entries
          WHERE data_mode = 'PRODUCTION' AND (status IN ('UNPAID', 'PARTIAL')
                 OR (status = 'AWAITING_CONFIRMATION' AND UPPER(COALESCE(payment_method, '')) = 'UNPAID' AND COALESCE(received_cents, 0) <= 0))
            AND route_stop_id IS NOT NULL
            /* nothing charged is nothing to chase (production 2026-10-22) */
            AND COALESCE(amount_cents, 0) > 0 AND COALESCE(charge_kind, '') <> 'COMPLIMENTARY'`
      ).all()),
    reviews: quiet(db.prepare(
        `SELECT re.id, re.reviewer_name, re.rating, re.phone AS sheet_phone, re.source,
                m.status AS match_status, m.confidence, m.order_id, m.route_stop_id,
                o.customer_name, o.phone AS order_phone,
                (SELECT r.route_date FROM route_stops s JOIN routes r ON r.id = s.route_id
                  WHERE s.id = m.route_stop_id AND re.source = 'GOOGLE_API' AND m.status = 'NEEDS_REVIEW') AS candidate_date,
                (SELECT COUNT(*) FROM review_thankyous t WHERE t.review_event_id = re.id) AS thanked
           FROM review_events re
           LEFT JOIN review_matches m ON m.review_event_id = re.id
           LEFT JOIN orders o ON o.id = m.order_id`
      ).all()),
    sources: quiet(db.prepare(
        `SELECT id, label, last_poll_at, last_success_at, last_error, last_error_at
           FROM order_sources WHERE active = 1`
      ).all()),
    props: quiet(db.prepare(
          `SELECT p.id, p.order_id, p.from_summary, p.to_summary, p.from_amount_cents,
                  p.to_amount_cents, p.reason, p.status, o.customer_name, d.display_name AS driver_name
             FROM order_correction_proposals p
             JOIN orders o ON o.id = p.order_id
             LEFT JOIN drivers d ON d.id = p.driver_id`).all().catch(() => ({ results: [] }))),
    waiting: quiet(db.prepare(
          `SELECT a.* FROM repair_attempts a
            WHERE a.verdict = 'NEEDS_APPROVAL'
              AND a.started_at = (SELECT MAX(b.started_at) FROM repair_attempts b
                                   WHERE b.delivery_date = a.delivery_date
                                     AND b.verdict NOT IN ('COALESCED', 'RUNNING'))
              /* A person sent the day after HSF worked the repair out: decided. */
              AND NOT EXISTS (SELECT 1 FROM plan_commits c
                               WHERE c.delivery_date = a.delivery_date AND c.status = 'COMMITTED'
                                 AND c.created_at > COALESCE(a.finished_at, a.started_at))
              /* A DAY LYLE HAS CLOSED IS OVER (owner cycle defect 3): its routes will never be
                 re-sent, so a repair held for it is not work, and the card an open one raised is
                 closed below with the rest. */
              AND NOT EXISTS (SELECT 1 FROM operator_obligations z
                               WHERE z.type = 'DAY_REVIEW' AND z.entity_type = 'delivery_date'
                                 AND z.entity_id = a.delivery_date AND z.completed_at IS NOT NULL)

              /* A DAY THAT IS DONE NEEDS NO NEW PLAN (production 2026-10-22: "A new plan for 2026-10-22 is ready" stayed
                 after every stop was delivered): a day whose approved routes have stops, every one of them finished, is
                 never repaired. */
              AND NOT (EXISTS (SELECT 1 FROM route_stops s8 JOIN routes r8 ON r8.id = s8.route_id
                                WHERE r8.route_date = a.delivery_date AND r8.status = 'APPROVED')
                       AND NOT EXISTS (SELECT 1 FROM route_stops s9 JOIN routes r9 ON r9.id = s9.route_id
                                WHERE r9.route_date = a.delivery_date AND r9.status = 'APPROVED'
                                  AND UPPER(COALESCE(s9.status, '')) NOT IN ('COMPLETE', 'CANCELED', 'SKIPPED', 'FAILED')))
              /* A DAY EVERY DRIVER HAS CLOSED IS OVER (money-texts-1, owner 2026-10-25): FINISH DAY on every approved route,
                 even with a stop left unfinished. A new order for it is "pick a new day" (finishedNew below), never a plan. */
              AND NOT (EXISTS (SELECT 1 FROM routes r6 WHERE r6.route_date = a.delivery_date AND r6.status = 'APPROVED'
                                 AND r6.practice_session_id IS NULL)
                       AND NOT EXISTS (SELECT 1 FROM routes r7 WHERE r7.route_date = a.delivery_date AND r7.status = 'APPROVED'
                                 AND r7.practice_session_id IS NULL
                                 AND NOT EXISTS (SELECT 1 FROM route_day_close k WHERE k.route_id = r7.id)))
              AND a.delivery_date >= ?`).bind(repairFloor).all().catch(() => ({ results: [] }))),
    /* THE HELD REVIEW, by the same rule reviewHeldOpen blocks automatic applies with (route-repair-
       auto.mjs): the newest NEEDS_APPROVAL run for a trigger that always waits (hours, pin, truck, a new
       order) started since the day was last sent. While one is open it IS the card: a later automatic
       run that settled NO_CHANGE is not a decision and does not close it. */
    held: quiet(db.prepare(
          `SELECT a.* FROM repair_attempts a
            WHERE a.verdict = 'NEEDS_APPROVAL'
              AND a.trigger_kind IN (${[...HOLDING_TRIGGERS].map(() => '?').join(', ')})
              AND a.started_at >= COALESCE((SELECT MAX(c.created_at) FROM plan_commits c
                                             WHERE c.delivery_date = a.delivery_date AND c.status = 'COMMITTED'), '')
              AND NOT EXISTS (SELECT 1 FROM operator_obligations z
                               WHERE z.type = 'DAY_REVIEW' AND z.entity_type = 'delivery_date'
                                 AND z.entity_id = a.delivery_date AND z.completed_at IS NOT NULL)

              /* A DAY THAT IS DONE NEEDS NO NEW PLAN (production 2026-10-22: "A new plan for 2026-10-22 is ready" stayed
                 after every stop was delivered): a day whose approved routes have stops, every one of them finished, is
                 never repaired. */
              AND NOT (EXISTS (SELECT 1 FROM route_stops s8 JOIN routes r8 ON r8.id = s8.route_id
                                WHERE r8.route_date = a.delivery_date AND r8.status = 'APPROVED')
                       AND NOT EXISTS (SELECT 1 FROM route_stops s9 JOIN routes r9 ON r9.id = s9.route_id
                                WHERE r9.route_date = a.delivery_date AND r9.status = 'APPROVED'
                                  AND UPPER(COALESCE(s9.status, '')) NOT IN ('COMPLETE', 'CANCELED', 'SKIPPED', 'FAILED')))
              /* A DAY EVERY DRIVER HAS CLOSED IS OVER (money-texts-1, owner 2026-10-25): FINISH DAY on every approved route,
                 even with a stop left unfinished. A new order for it is "pick a new day" (finishedNew below), never a plan. */
              AND NOT (EXISTS (SELECT 1 FROM routes r6 WHERE r6.route_date = a.delivery_date AND r6.status = 'APPROVED'
                                 AND r6.practice_session_id IS NULL)
                       AND NOT EXISTS (SELECT 1 FROM routes r7 WHERE r7.route_date = a.delivery_date AND r7.status = 'APPROVED'
                                 AND r7.practice_session_id IS NULL
                                 AND NOT EXISTS (SELECT 1 FROM route_day_close k WHERE k.route_id = r7.id)))
              AND a.delivery_date >= ?
            ORDER BY a.delivery_date, a.started_at DESC`).bind(...HOLDING_TRIGGERS, repairFloor).all().catch(() => ({ results: [] }))),
    openRepairs: quiet(db.prepare(
          `SELECT entity_id FROM operator_obligations
            WHERE type = 'ROUTE_REPAIR_NEEDS_APPROVAL' AND completed_at IS NULL`).all().catch(() => ({ results: [] }))),
    /* A NEW ORDER FOR A FINISHED DAY (money-texts-1, owner 2026-10-25). HSF worked out a plan that added a new order into a
       day that was already over: every stop finished, every driver closed out, Lyle closed the day, or the date is past.
       That is never a plan to approve; the order needs a new day. Still open, still dated that day, on no approved route. */
    finishedNew: quiet(db.prepare(
          `SELECT a.delivery_date, a.trigger_ref AS order_id, a.started_at, o.customer_name,
                  CASE WHEN a.delivery_date < ? THEN 'PAST'
                       WHEN EXISTS (SELECT 1 FROM operator_obligations z WHERE z.type = 'DAY_REVIEW' AND z.entity_type = 'delivery_date'
                                     AND z.entity_id = a.delivery_date AND z.completed_at IS NOT NULL) THEN 'CLOSED_OUT'
                       WHEN NOT EXISTS (SELECT 1 FROM routes r7 WHERE r7.route_date = a.delivery_date AND r7.status = 'APPROVED'
                                         AND r7.practice_session_id IS NULL
                                         AND NOT EXISTS (SELECT 1 FROM route_day_close k WHERE k.route_id = r7.id)) THEN 'DRIVERS_CLOSED'
                       ELSE 'ALL_DELIVERED' END AS why
             FROM repair_attempts a
             JOIN orders o ON o.id = a.trigger_ref
            WHERE a.trigger_kind = 'ORDER_ADDED' AND a.verdict = 'NEEDS_APPROVAL'
              AND a.delivery_date >= ?
              AND o.archived_at IS NULL AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
              AND UPPER(COALESCE(o.order_status, '')) NOT IN ('COMPLETED', 'CANCELED', 'CANCELLED')
              AND COALESCE(o.planned_date, o.requested_date) = a.delivery_date
              AND NOT EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                               WHERE s.order_id = o.id AND r.status = 'APPROVED' AND r.practice_session_id IS NULL
                                 AND UPPER(COALESCE(s.status, '')) <> 'CANCELED')
              AND EXISTS (SELECT 1 FROM routes r5 WHERE r5.route_date = a.delivery_date AND r5.status = 'APPROVED'
                           AND r5.practice_session_id IS NULL)
              AND (a.delivery_date < ?
                   OR EXISTS (SELECT 1 FROM operator_obligations z WHERE z.type = 'DAY_REVIEW' AND z.entity_type = 'delivery_date'
                               AND z.entity_id = a.delivery_date AND z.completed_at IS NOT NULL)
                   OR NOT EXISTS (SELECT 1 FROM routes r7 WHERE r7.route_date = a.delivery_date AND r7.status = 'APPROVED'
                                   AND r7.practice_session_id IS NULL
                                   AND NOT EXISTS (SELECT 1 FROM route_day_close k WHERE k.route_id = r7.id))
                   OR NOT EXISTS (SELECT 1 FROM route_stops s9 JOIN routes r9 ON r9.id = s9.route_id
                                   WHERE r9.route_date = a.delivery_date AND r9.status = 'APPROVED' AND r9.practice_session_id IS NULL
                                     AND UPPER(COALESCE(s9.status, '')) NOT IN ('COMPLETE', 'CANCELED', 'SKIPPED', 'FAILED')))
            ORDER BY a.delivery_date, a.started_at`).bind(realToday, addDays(realToday, -21), realToday)
          .all().catch(() => ({ results: [] }))),
    trucks: quiet(db.prepare(
          `SELECT t.id, t.capacity_concern, d.display_name AS driver_name
             FROM trucks t LEFT JOIN drivers d ON d.id = t.driver_id`).all().catch(() => ({ results: [] })))
  };
  const owedP = quiet(daysNeedingReview(db, { today: businessToday() }));
  const queueP = quiet(followUpQueue(db, { today }));
  const settledP = quiet(followUpsSettled(db, { today, dueOrderIds: [] }));

  /* ---- ACKNOWLEDGE: an order arrived and nobody has replied ---- */
  const { results: unacked = [] } = await pre.unacked;
  for (const o of unacked) {
    /* NO THANK-YOU FOR AN ORDER WITH NO PACKAGE (intake-no-package-1). The NO_PACKAGE card below is the
       one job; the plain acknowledgment waits until the order has something to acknowledge. */
    if (hasNoPackage(o)) continue;
    const late = hoursSince(o.created_at) >= GRACE_HOURS.ACKNOWLEDGE;
    pending.push({
      type: 'ACKNOWLEDGE', entityType: 'order', entityId: o.id,
      urgency: late ? 'HIGH' : 'NORMAL',
      summary: 'Acknowledge ' + (o.customer_name || 'a new order'),
      /* Georgia's date and clock, not the UTC ones (ops-integrity-1). */
      detail: late ? 'Waiting since ' + businessStamp(o.created_at) : 'Reply the same day where you can.'
    });
  }
  /* Discharged by the acknowledgment itself. */
  const { results: acked = [] } = await pre.acked;
  for (const a of acked) {
    closing.push({ type: 'ACKNOWLEDGE', entityType: 'order', entityId: a.order_id, evidence: a.comm_id });
  }

  /* ---- DAY_BEFORE: delivering tomorrow, customer not told ---- */
  const { results: tomorrowStops = [] } = await pre.tomorrowStops;
  for (const t of tomorrowStops) {
    pending.push({
      type: 'DAY_BEFORE', entityType: 'order', entityId: t.order_id,
      urgency: 'HIGH',
      summary: 'Day-before update for ' + (t.customer_name || 'a customer'),
      detail: 'Delivering tomorrow.', dueAt: today + 'T21:00:00.000Z'
    });
  }

  /* A DAY-BEFORE MESSAGE ABOUT A DELIVERY THAT HAS HAPPENED IS NOT WORK (P1, 2026-09-20).
   *
   * This section only ever RAISED — there was no discharge anywhere in the file for DAY_BEFORE.
   * So the obligation raised on the Friday survived the Saturday, the delivery, and the closeout:
   * on the morning of 2026-09-20 the owner's TODAY still carried "Day-before update for Mike
   * Dollingham" for a delivery Bowman had completed the previous afternoon. Telling somebody to warn a
   * customer about a delivery they have already received is the app inventing work, and it is
   * exactly the kind of thing that teaches an owner to stop trusting the list.
   *
   * The rule is the delivery's own truth rather than a clock: the stop is finished or called off,
   * the order is finished or called off, or the delivery is simply no longer tomorrow's. A
   * message that is genuinely still owed after the fact is a POST-delivery obligation with its
   * own type — it is not this one kept alive. */
  const stillDueTomorrow = new Set(tomorrowStops.map((t) => t.order_id));
  const { results: openDayBefore = [] } = await pre.openDayBefore;
  for (const ob of openDayBefore) {
    if (stillDueTomorrow.has(ob.entity_id)) continue;
    const status = String((ob.order_status || '')).toUpperCase();
    const finished = ['COMPLETED', 'CANCELED', 'VOID'].includes(status);
    /* No pending future stop and not on tomorrow's list: whatever this message was for is behind
       us. `finished` is named separately only so the evidence says which it was. */
    if (finished || !Number(ob.still_pending)) {
      closing.push({ type: 'DAY_BEFORE', entityType: 'order', entityId: ob.entity_id,
        evidence: finished ? 'DELIVERY_' + status : 'NOT_DELIVERING_TOMORROW' });
    }
  }

  /* ---- APPROVE_ROUTE: work planned for today or tomorrow, not approved ---- */
  const { results: draftRoutes = [] } = await pre.draftRoutes;
  /* A ROUTE THAT NO LONGER NEEDS APPROVING STOPS ASKING (5.0H.83).

     This section only ever RAISED. The 2026-09-12 draft was raised on Friday,
     the day ran off-app, and on Monday TODAY still showed Lyle a CRITICAL
     "Approve the 2026-09-12 route": approving a day that already happened.
     Whatever is not in this pass's set (approved, cancelled, emptied, or its
     date has gone by) is discharged here. A past day that never ran on the app
     is a closeout question for Bray, not an approval for Lyle. */
  const stillDraft = new Set(draftRoutes.filter((r0) => Number(r0.stops)).map((r0) => r0.id));
  const { results: openApprovals = [] } = await pre.openApprovals;
  /* A REAPPROVE THE DAY ANSWERED CLOSES (production 2026-10-22). After a MANUAL re-approval (route version moved on,
     approved_at after the order change) the raise query below no longer matched, but the stored obligation was never
     closed: "Re-approve the Fri, Oct 23 route" stayed for hours. Whatever is not still changed-after-approval is done. */
  const { results: changedNow = [] } = await pre.changed;
  const stillChanged = new Set(changedNow.map((c) => c.route_id));
  for (const ob of openApprovals) {
    const past = !ob.route_date || ob.route_date < today;
    if (ob.type === 'REAPPROVE' && !past && !stillChanged.has(ob.entity_id)) {
      closing.push({ type: 'REAPPROVE', entityType: 'route', entityId: ob.entity_id,
        evidence: ob.status === 'APPROVED' ? 'ROUTE_APPROVED_AGAIN' : 'ROUTE_NOT_APPROVED:' + (ob.status || 'MISSING') });
    }
    if (!stillDraft.has(ob.entity_id)) {
      closing.push({ type: 'APPROVE_ROUTE', entityType: 'route', entityId: ob.entity_id,
        evidence: past ? 'ROUTE_DATE_PASSED' : 'ROUTE_NOT_AWAITING_APPROVAL:' + (ob.status || 'MISSING') });
    }
    if (past) {
      closing.push({ type: 'REAPPROVE', entityType: 'route', entityId: ob.entity_id,
        evidence: 'ROUTE_DATE_PASSED' });
    }
  }

  for (const r0 of draftRoutes) {
    if (!Number(r0.stops)) continue;              // an empty draft is not work
    pending.push({
      type: 'APPROVE_ROUTE', entityType: 'route', entityId: r0.id,
      urgency: r0.route_date === today ? 'CRITICAL' : 'HIGH',
      summary: 'Approve the ' + r0.route_date + ' route',
      detail: (r0.display_name || 'Unassigned') + ' · ' + r0.stops + ' stop(s)'
    });
  }

  /* ---- REAPPROVE: something material changed after approval ----
   *
   * DISCHARGED FOR BEING IN THE PAST, THEN IMMEDIATELY RAISED AGAIN (P1, 2026-09-20).
   *
   * The block above closes a REAPPROVE whose route date has gone by — correct, and added in
   * 5.0H.83 for exactly that reason. This one then re-raised it in the same pass, because the
   * `order_changes` row that caused it is still there and always will be: it is history. The
   * result was an obligation that came back every single time TODAY loaded, on a Saturday that
   * had already been delivered. The owner reported it as tasks that "keep appearing after they
   * were confirmed", and it is the same shape as the closeout complaint: something completed
   * being resurrected by a derivation that never asked whether it still applied.
   *
   * Re-approving is an act with a future in it — it changes what a driver's phone will show. A
   * date that has passed has no future to change, so it is not raised. The day's own review
   * (DAY_REVIEW) is what a finished day gets instead. */
  const { results: changed = [] } = await pre.changed;
  for (const c of changed) {
    pending.push({
      type: 'REAPPROVE', entityType: 'route', entityId: c.route_id,
      urgency: 'HIGH',
      summary: 'Re-approve the ' + c.route_date + ' route',
      detail: 'An order on it changed in a way that affects the plan.'
    });
  }

  /* ---- VERIFY_PAYMENT: delivered, money reported, nobody confirmed ---- */
  const { results: awaiting = [] } = await pre.awaiting;
  for (const a of awaiting) {
    /* A ZELLE IS CHECKED AGAINST CHASE, BY NAME (pay-wood-1, owner 2026-10-25). Customers sent Zelle to the texting
       number, which Chase refuses (VoIP): it sits pending and is cancelled after 14 days. The card says where to look,
       and after a day unconfirmed it says the money may have gone to the phone, with a resend text (today.js). */
    if (String(a.payment_method || '').toUpperCase() === 'ZELLE') {
      const z = zelleCheck({ name: a.customer_name, cents: a.verified_amount_cents, amountCents: a.amount_cents,
        hours: hoursSince(a.created_at || (a.occurred_date + 'T12:00:00.000Z')) });
      pending.push({ type: 'VERIFY_PAYMENT', entityType: 'revenue_entry', entityId: a.id,
        urgency: z.late ? 'HIGH' : 'NORMAL', summary: z.summary, detail: z.detail });
      continue;
    }
    const late = hoursSince(a.occurred_date + 'T12:00:00.000Z') >= GRACE_HOURS.VERIFY_PAYMENT;
    pending.push({
      type: 'VERIFY_PAYMENT', entityType: 'revenue_entry', entityId: a.id,
      urgency: late ? 'HIGH' : 'NORMAL',
      summary: 'Confirm payment from ' + (a.customer_name || 'a customer'),
      /* SAY WHAT IS ACTUALLY KNOWN (MB1). Every one of these cards read "The driver reported
         CASH", including the deliveries where a method was recorded and no amount ever was —
         so a card about an unknown amount looked exactly like a card about a counted one. */
      detail: 'The driver reported ' + (a.payment_method || 'a payment') + '. ' +
        (a.verified_amount_cents === null || a.verified_amount_cents === undefined
          ? 'Nobody recorded how much, so HSF does not know what was collected' +
            (a.amount_cents ? ' — the delivery was worth ' + money(a.amount_cents) : '') + '.'
          : money(a.verified_amount_cents) + ' was reported. ') +
        ' It is not counted as received until you have seen it.'
    });
  }

  /* ---- FOLLOW_UP_UNPAID: delivered and still not paid ---- */
  const { results: unpaid = [] } = await pre.unpaid;
  /* A CHASE THAT IS OVER CLOSES (production 2026-10-22: "Still unpaid: Raymond S Willingham" and "Shawn Bansworth" stayed on
     TODAY with both entries ADJUSTED, received = amount, nothing outstanding). This section only ever raised; whatever is no
     longer UNPAID / PARTIAL with something owed (settled, adjusted, written off, voided, $0) is discharged. */
  {
    const stillOwed = new Set(unpaid.map((u) => u.id));
    const { results: openUnpaid = [] } = await pre.openUnpaid;
    for (const o of openUnpaid) {
      if (stillOwed.has(o.entity_id)) continue;
      closing.push({ type: 'FOLLOW_UP_UNPAID', entityType: 'revenue_entry', entityId: o.entity_id,
        evidence: o.status ? 'ENTRY_' + String(o.status).toUpperCase() : 'ENTRY_GONE' });
    }
  }
  for (const u of unpaid) {
    /* PAYING LATER (pay-later-1, owner 2026-11-07): the driver texted the pay link (or said they will pay later). If no
       payment is recorded within 24 hours of it, Lyle is asked to follow up, with the reminder text (today.js). */
    const laterAt = String(u.status || '').toUpperCase() !== 'PARTIAL' ? (u.pay_link_at || u.pay_later_at) : null;
    if (laterAt) {
      if (hoursSince(laterAt) < PAY_LATER_FOLLOW_UP_HOURS) continue;
      pending.push({
        type: 'FOLLOW_UP_UNPAID', entityType: 'revenue_entry', entityId: u.id,
        urgency: 'HIGH',
        summary: 'Awaiting payment: ' + (u.customer_name || 'a delivery'),
        detail: (u.pay_link_at ? 'The driver texted the pay link ' + dayClockWords(u.pay_link_at) + '.'
          : 'Not home on ' + u.occurred_date + ', paying later.') + ' No payment recorded in 24 hours. Text a reminder.'
      });
      continue;
    }
    if (hoursSince(u.occurred_date + 'T12:00:00.000Z') < GRACE_HOURS.FOLLOW_UP_UNPAID) continue;
    pending.push({
      type: 'FOLLOW_UP_UNPAID', entityType: 'revenue_entry', entityId: u.id,
      urgency: 'HIGH',
      summary: 'Still unpaid: ' + (u.customer_name || 'a delivery'),
      detail: 'Delivered on ' + u.occurred_date + '.'
    });
  }

  /* ---- REVIEWS ----

     Someone took the time to write about the business. Thanking them is worth a
     small, quiet task — for every confirmed review, not only five-star ones.

     Two things this must never do: text a number we guessed, and send cheerful
     thanks to someone who just complained. */
  const { results: reviews = [] } = await pre.reviews;

  for (const rv of reviews) {
    /* A REVIEW READ FROM GOOGLE'S API (review-feed-1) has its own path. The first fetch brings the whole history, and
       most reviews are from people HSF has no delivery for in the 30 days before them: they are not work for anybody, so
       they never join the "not matched yet" count. A SURE match is already marked and paid (google-reviews-feed.mjs); an
       UNSURE one is ONE small card for Lyle; anything else asks nobody. A matched poor review still gets its real reply
       below, like every other source. */
    if (rv.source === 'GOOGLE_API' && rv.match_status !== 'MATCHED') {
      closing.push({ type: 'MATCH_REVIEWER', entityType: 'review_event', entityId: rv.id });
      closing.push({ type: 'THANK_REVIEWER', entityType: 'review_event', entityId: rv.id });
      if (rv.match_status === 'NEEDS_REVIEW' && rv.order_id) {
        pending.push({
          type: 'CONFIRM_REVIEWER', entityType: 'review_event', entityId: rv.id, urgency: 'NORMAL',
          summary: 'Is \u201c' + (rv.reviewer_name || 'A reviewer') + '\u201d ' + (rv.customer_name || 'this customer') +
            (rv.candidate_date ? ' (' + rv.candidate_date + ')' : '') + '?',
          detail: 'A new ' + (rv.rating ? rv.rating + '-star ' : '') + 'Google review. YES marks it as their review' +
            (Number(rv.rating) === 5 ? ' and credits the driver $5' : '') + '; the follow-up then skips the review ask.'
        });
      } else {
        closing.push({ type: 'CONFIRM_REVIEWER', entityType: 'review_event', entityId: rv.id });
      }
      continue;
    }
    if (rv.source === 'GOOGLE_API') closing.push({ type: 'CONFIRM_REVIEWER', entityType: 'review_event', entityId: rv.id });
    if (Number(rv.thanked) > 0) {
      closing.push({ type: 'THANK_REVIEWER', entityType: 'review_event', entityId: rv.id });
      closing.push({ type: 'REVIEW_SERVICE_FOLLOW_UP', entityType: 'review_event', entityId: rv.id });
      continue;
    }

    const matched = rv.match_status === 'MATCHED';
    const phone = String(rv.sheet_phone || rv.order_phone || '').trim();
    const critical = Number.isFinite(Number(rv.rating)) && Number(rv.rating) > 0 && Number(rv.rating) <= 3;

    if (!matched || !phone) {
      /* We do not know who this is, or we have no way to reach them. Ask a
         person; do NOT offer a send button pointed at a guess. */
      closing.push({ type: 'THANK_REVIEWER', entityType: 'review_event', entityId: rv.id });
      pending.push({
        type: 'MATCH_REVIEWER', entityType: 'review_event', entityId: rv.id,
        urgency: 'LOW',
        summary: 'Match reviewer ' + (rv.reviewer_name || 'unknown') + ' to a customer',
        detail: !matched
          ? 'We cannot tell which delivery this review belongs to yet.'
          : 'Matched, but there is no phone number on file — so there is nobody to text.'
      });
      continue;
    }

    closing.push({ type: 'MATCH_REVIEWER', entityType: 'review_event', entityId: rv.id });

    if (critical) {
      pending.push({
        type: 'REVIEW_SERVICE_FOLLOW_UP', entityType: 'review_event', entityId: rv.id,
        urgency: 'HIGH',
        summary: 'Follow up with ' + (rv.customer_name || rv.reviewer_name),
        detail: 'They left a ' + rv.rating + '-star review. This needs a real reply, not the standard thank-you.'
      });
      continue;
    }

    /* A MATCHED, GOOD REVIEW'S THANK-YOU IS A DAY-AFTER TEXT NOW (day-after-1). It is one item in the same
       queue as the check-in and the review request, once, for that delivery (customer-follow-up.mjs
       THANK_YOU), so it is closed here and no second card asks for the same text. */
    closing.push({ type: 'THANK_REVIEWER', entityType: 'review_event', entityId: rv.id });
  }

  /* ---- ORDER SYNC: one exception for the whole of intake ----
   *
   * The rule lives in orderSyncObligations() below, so the notifier's fifteen-minute heartbeat and the bridge
   * itself can run exactly this check without a whole TODAY pass (order-sync-30min). */
  {
    const { results: sources = [] } = await pre.sources;
    const sync = orderSyncObligations(sources);
    pending.push(...sync.pending);
    closing.push(...sync.closing);
  }

  /* ---- DAY_REVIEW: a delivery day finished and nobody has settled it (P1, 2026-09-20) ----
   *
   * THIS IS THE CATCH-UP, AND IT IS THE WHOLE POINT OF DERIVING IT HERE.
   *
   * The owner ran a Saturday, opened the app on Sunday morning for the day-after review, and
   * found nothing — because there was no such thing. Whatever else this becomes, the rule it has
   * to keep is that a missed cron, a failed push, a phone that was off, or an owner who did not
   * open the app for three days can never turn into a missed review. So it is not scheduled and
   * not notified into existence: every TODAY load asks the database which finished delivery days
   * have not been settled, and raises one obligation per day. Older days first, because the
   * oldest unreconciled money is the money that is hardest to reconstruct.
   *
   * It cannot resurrect a settled day: `daysNeedingReview` filters out any date whose DAY_REVIEW
   * obligation is already completed, so confirming a settlement is final unless somebody
   * deliberately reopens it. There is no second "settled" flag to disagree with. */
  try {
    /* AGAINST THE REAL DAY, NEVER THE DAY BEING VIEWED (P2R-FINAL). TODAY accepts a
       `date` to show another Saturday; using it here made "finished" mean "before
       whatever date somebody looked at", so viewing a future day raised reviews for
       days relative to it — and those cards stayed open for everyone. */
    const realToday = businessToday();
    const owed = await owedP;
    for (const d of owed) {
      pending.push({
        type: 'DAY_REVIEW', entityType: 'delivery_date', entityId: d.date,
        urgency: 'HIGH',
        summary: dayReviewTitle(d.date, realToday),
        detail: d.completed + ' ' + (d.completed === 1 ? 'delivery' : 'deliveries') + ' · ' +
          d.drivers + ' ' + (d.drivers === 1 ? 'driver' : 'drivers') +
          '. Check the money came back and confirm what the drivers are owed.'
      });
    }
  } catch { /* A review that cannot be derived must never take TODAY down with it. */ }

  /* ---- CUSTOMER_FOLLOW_UP: DAY-AFTER TEXTS, one card for the whole category ----
   *
   * One obligation keyed on a constant, never one per delivery: P5A raised a card per delivery and its
   * first production load took TODAY from about 31 items to 43. The deliveries themselves are derived
   * on read by `followUpQueue` (check-in, review request, thank-you: one next step per delivery) and
   * the card opens them one at a time. Still derived on every TODAY load, so a cron that did not fire
   * or three days nobody opened the app cannot turn into customers who never heard from anybody.
   *
   * NORMAL, so it never competes with a promise at risk or missing money, and is never notified; it is
   * Bray's (task-ownership.mjs), and never cut off TODAY (NEVER_CUT in today.js). */
  try {
    const q = await queueP;
    if (q.count) {
      pending.push({
        type: 'CUSTOMER_FOLLOW_UP', entityType: 'follow_up_queue', entityId: 'QUEUE',
        urgency: 'NORMAL',
        summary: queueTitle(q.count),
        detail: queueDetail(q)
      });
    } else {
      closing.push({ type: 'CUSTOMER_FOLLOW_UP', entityType: 'follow_up_queue', entityId: 'QUEUE' });
    }
    /* P5A raised one per ORDER. Those rows still exist on production and nothing else would
       ever close them, so every open per-order follow-up is discharged here. */
    for (const orderId of await settledP) {
      if (orderId === 'QUEUE') continue;
      closing.push({ type: 'CUSTOMER_FOLLOW_UP', entityType: 'order', entityId: orderId });
    }
  } catch { /* Same rule: a follow-up that cannot be derived must not take TODAY down. */ }

  /* ---- P2R: the three things a delivery day can now ask a person ---- */
  try {
    /* A DRIVER'S PROPOSED CORRECTION (P2R). One card per proposal, in P1's card
       contract — what, the evidence, why it matters, whether it blocks, what to
       do — because "something needs correcting" is not a thing anybody can act on.
       It closes itself the moment somebody approves or rejects it. */
    const { results: props = [] } = await pre.props;
    for (const p of props) {
      if (p.status !== 'PROPOSED') {
        closing.push({ type: 'ORDER_CORRECTION_PROPOSED', entityType: 'correction_proposal', entityId: p.id });
        continue;
      }
      const moneyMoves = p.from_amount_cents !== p.to_amount_cents;
      pending.push({
        type: 'ORDER_CORRECTION_PROPOSED', entityType: 'correction_proposal', entityId: p.id,
        urgency: 'HIGH',
        summary: (p.driver_name || 'A driver') + ' says ' + (p.customer_name || 'a customer') +
          ' should be ' + (p.to_summary || 'different') + ', not ' + (p.from_summary || 'what was ordered'),
        detail: 'Evidence: the driver\u2019s own report at the door — "' + (p.reason || 'no reason given') + '". ' +
          'Why it matters: ' + (moneyMoves
            ? 'the price would go from ' + money(p.from_amount_cents) + ' to ' + money(p.to_amount_cents) + ', '
            : '') + 'and what was delivered becomes this customer\u2019s history. ' +
          'Blocking: ' + (moneyMoves ? 'yes — the money for this delivery waits on it.' : 'no.') +
          ' Action: approve it or reject it. Nothing about the order has changed yet.'
      });
    }

    /* A REPAIR HSF MAY NOT APPLY ON ITS OWN (P2R). The newest decision per day
       that is still NEEDS_APPROVAL and has not been overtaken by a later run. */
    const { results: latest = [] } = await pre.waiting;
    const { results: heldRows = [] } = await pre.held;
    /* ONE AUTHORITATIVE STATE PER DAY (owner rule): the held review when one is open, else the newest
       run still waiting. It closes only when Lyle sends the day or the day is closed. */
    const heldBy = new Map();
    for (const h of heldRows) if (!heldBy.has(h.delivery_date)) heldBy.set(h.delivery_date, h);
    const waiting = [...heldBy.values()].concat(latest.filter((w) => !heldBy.has(w.delivery_date)));
    const waitingDates = new Set(waiting.map((w) => w.delivery_date));
    /* Names, not "a customer": the card is the plan's summary, and Lyle decides
       faster knowing it is the Smiths moving from Bowman to Warrick. */
    const nameCache = new Map();
    const nameOf = async (table, col, id) => {
      if (!id) return null;
      const k = table + ':' + id;
      if (!nameCache.has(k)) {
        const r = await db.prepare(`SELECT ${col} AS n FROM ${table} WHERE id = ?`).bind(id).first().catch(() => null);
        nameCache.set(k, (r && r.n) || null);
      }
      return nameCache.get(k);
    };
    const say = async (r) => {
      const [c0, from, to, d0] = await Promise.all([
        nameOf('orders', 'customer_name', r.order_id),
        nameOf('drivers', 'display_name', r.from_driver_id),
        nameOf('drivers', 'display_name', r.to_driver_id),
        nameOf('drivers', 'display_name', r.driver_id)]);
      const cust = c0 || 'A customer';
      const drv = d0 || 'A driver';
      switch (r.kind) {
        case 'CHANGES_DRIVER': return cust + ' moves' + (from ? ' from ' + from : '') + (to ? ' to ' + to : ' to another driver');
        case 'CUSTOMER_DROPPED': return cust + ' is not on the new routes';
        case 'NEW_COMMITMENT': return cust + ' joins ' + (to ? to + '\u2019s route' : 'a route that did not have them');
        case 'DRIVER_ADDED': return drv + ' is added to the day';
        case 'DRIVER_REMOVED': return drv + ' leaves the day';
        default: return r.what || 'it changes more than the order of one driver\u2019s stops';
      }
    };
    for (const w of waiting) {
      let reasons = [];
      try { reasons = JSON.parse(w.reasons_json || '[]') || []; } catch { reasons = []; }
      const impact = reasons.find((r) => r && r.kind === 'IMPACT') || null;
      reasons = reasons.filter((r) => !(r && r.kind === 'IMPACT'));
      const SHOWN = 4;
      const said = await Promise.all(reasons.slice(0, SHOWN).map(say));
      pending.push({
        type: 'ROUTE_REPAIR_NEEDS_APPROVAL', entityType: 'delivery_date', entityId: w.delivery_date,
        urgency: 'HIGH',
        summary: 'A new plan for ' + w.delivery_date + ' is ready and needs you',
        detail: 'What happened: ' + (w.trigger_kind === 'CAPACITY_MISS'
            ? 'a truck would not take its planned load.'
            : w.trigger_kind === 'ORDER_ADDED'
              ? 'a new order arrived after the day was sent.'
              : w.trigger_kind === 'DRIVER_HOURS_CHANGED'
                ? 'a driver\u2019s hours changed after the day was sent.'
                : w.trigger_kind === 'PIN_CHANGED'
                  ? 'an owner\u2019s pin changed after the day was sent.'
                  : w.trigger_kind === 'TRUCK_CHANGED'
                    ? 'a truck changed after the day was sent.'
                    : w.trigger_kind === 'CREW_CHANGED'
                      ? 'the owner changed the crew or OWNER OUT BY after the day was sent.'
                      : 'the day changed after it was sent.') +
          ' Why it needs you: ' + (said.length ? said.map((x) => String(x).replace(/\.+$/, '')).join('; ')
            : 'it changes more than the order of one driver\u2019s stops') +
          (reasons.length > SHOWN ? ' (and ' + (reasons.length - SHOWN) + ' more).' : '.') +
          (impact && impact.drivers && impact.drivers.length
            ? ' Driver impact: ' + (await Promise.all(impact.drivers.map(async (d) => {
                const who = (await nameOf('drivers', 'display_name', d.driver_id)) || 'A driver';
                const diff = d.loads_after - d.loads_before;
                return who + ' ' + (diff > 0 ? diff + ' more reload' + (diff === 1 ? '' : 's')
                  : (-diff) + ' fewer reload' + (diff === -1 ? '' : 's')) +
                  ' (' + d.loads_before + ' load' + (d.loads_before === 1 ? '' : 's') + ' → ' + d.loads_after + ')';
              }))).join('; ') + '.'
            : '') +
          ' Blocking: yes — drivers are still on the old plan. Action: open the day and approve the repair.'
      });
    }
    /* A NEW ORDER FOR A FINISHED DAY (money-texts-1): one card per day, naming the customers, and the button opens the
       order (today.js), never the plan. */
    {
      const { results: fin = [] } = await pre.finishedNew;
      const byDay = new Map();
      for (const f of fin) {
        if (waitingDates.has(f.delivery_date)) continue;
        if (!byDay.has(f.delivery_date)) byDay.set(f.delivery_date, { why: f.why, names: [], ids: [] });
        const d = byDay.get(f.delivery_date);
        if (!d.ids.includes(f.order_id)) { d.ids.push(f.order_id); d.names.push(f.customer_name || 'A customer'); }
      }
      const WHY = { PAST: 'the date has passed', CLOSED_OUT: 'the day is closed out',
        DRIVERS_CLOSED: 'every driver has finished for the day', ALL_DELIVERED: 'every delivery on it is done' };
      for (const [date, d] of byDay) {
        waitingDates.add(date);
        const who = d.names.length <= 2 ? d.names.join(' and ') : d.names.slice(0, -1).join(', ') + ' and ' + d.names[d.names.length - 1];
        pending.push({
          type: 'ROUTE_REPAIR_NEEDS_APPROVAL', entityType: 'delivery_date', entityId: date, urgency: 'HIGH',
          summary: 'New order for a finished day: pick a new day',
          detail: who + (d.names.length === 1 ? ' ordered' : ' ordered') + ' for ' + date + ', but that day is finished (' +
            (WHY[d.why] || 'it is over') + '). Nothing was added to the finished routes. Open the order and pick a new day.'
        });
      }
    }
    const { results: openRepairs = [] } = await pre.openRepairs;
    for (const r of openRepairs) {
      if (!waitingDates.has(r.entity_id)) {
        closing.push({ type: 'ROUTE_REPAIR_NEEDS_APPROVAL', entityType: 'delivery_date', entityId: r.entity_id });
      }
    }

    /* A TRUCK WHOSE CAPACITY MAY BE WRONG (P2R). Raised by the second consistent
       strong observation; closed when the third settles it or a person does. */
    const { results: trucks = [] } = await pre.trucks;
    for (const t of trucks) {
      if (t.capacity_concern === 'TRUCK_CAPACITY_MAY_BE_OFF') {
        pending.push({
          type: 'TRUCK_CAPACITY_CONCERN', entityType: 'truck', entityId: t.id, urgency: 'NORMAL',
          summary: 'Truck capacity may be off' + (t.driver_name ? ' — ' + t.driver_name + '\u2019s truck' : ''),
          detail: 'Two real loads agree this truck holds a different amount than HSF plans. ' +
            'Nothing has changed yet; one more consistent load would move the plan. ' +
            'If you know the right number, set it on the truck.'
        });
      } else {
        closing.push({ type: 'TRUCK_CAPACITY_CONCERN', entityType: 'truck', entityId: t.id });
      }
    }

    /* A REFERRED CUSTOMER WHOSE REFERRER IS NOT DRIVING (owner, 10/8).

       "Referrals will ALWAYS go to the kids that get them." When the referrer has not said yes for the
       day the order is delivered, the order cannot go to somebody else silently: this card says so, and
       APPROVE & SEND for that day waits (day-commit preflight) until he is driving — the pin then
       applies by itself — or the owner records "deliver without him this time". Only the coming week is
       raised: a month out nobody has been asked yet. */
    /* THE LAST SECTIONS' READS, STARTED TOGETHER (today-speed-2): the referral, no-package and intake-check sections
       below read seven things that do not depend on each other; asked one after another they were seven round trips.
       Each section still awaits its own, so a failure lands where it always did. */
    const late = {};
    {
      const qp = (p) => { p.catch(() => {}); return p; };
      const horizon = new Date(Date.parse(today + 'T12:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
      const cutoff = new Date(Date.now() - Number(noPackageSettleMinutes) * 60000).toISOString();
      const open = NO_PACKAGE_OPEN_STATUSES.map((x) => "'" + x + "'").join(',');
      late.horizon = horizon;
      late.refOrders = qp(db.prepare(
        `SELECT o.id, o.customer_name, COALESCE(o.planned_date, o.requested_date) AS day,
                o.preferred_driver_id AS driver_id, d.display_name AS driver_name
           FROM orders o JOIN drivers d ON d.id = o.preferred_driver_id
          WHERE o.archived_at IS NULL AND o.pre_cutover = 0
            AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
            AND o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
            AND COALESCE(o.planned_date, o.requested_date) BETWEEN ? AND ?`).bind(today, horizon).all());
      late.yesRows = qp(db.prepare(
        `SELECT driver_id, delivery_date FROM driver_availability
          WHERE response = 'YES' AND delivery_date BETWEEN ? AND ?`).bind(today, horizon).all());
      late.ovRows = qp(db.prepare(
        `SELECT key, value_json FROM operator_settings WHERE key LIKE 'referral_override:%'`).all());
      late.openRef = qp(db.prepare(
        `SELECT entity_id FROM operator_obligations WHERE type = 'REFERRER_NOT_DRIVING' AND completed_at IS NULL`).all());
      late.bare = qp(db.prepare(
        `SELECT o.* FROM orders o
          WHERE o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
            AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
            AND o.order_status IN (${open})
            AND TRIM(COALESCE(o.package, '')) = ''
            AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id)
            AND o.created_at <= ?`).bind(cutoff).all());
      late.openNp = qp(db.prepare(
        `SELECT entity_id FROM operator_obligations WHERE type = 'NO_PACKAGE' AND completed_at IS NULL`).all());
      late.addrLook = qp(db.prepare(
        `SELECT o.id, o.customer_name, o.address, o.address_status, o.address_checked_for, o.address_suggested,
                o.address_reasons_json, COALESCE(o.planned_date, o.requested_date) AS day
           FROM orders o
          WHERE o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
            AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
            AND UPPER(COALESCE(o.order_status, '')) IN ('NEW','ACKNOWLEDGED','SCHEDULED','ASSIGNED')
            AND o.address_status = 'NEEDS_LOOK' AND o.address_checked_for = TRIM(COALESCE(o.address, ''))
            AND (COALESCE(o.planned_date, o.requested_date) IS NULL OR COALESCE(o.planned_date, o.requested_date) >= ?)`)
        .bind(today).all());
      late.openAddr = qp(db.prepare(
        `SELECT entity_id FROM operator_obligations WHERE type = 'ADDRESS_CHECK' AND completed_at IS NULL`).all());
      /* A YES WITH NO START, ON A ROUTE (promise-arrival-1). Every driver-day on today's or tomorrow's approved or draft
         route, with stops, not yet left the barn, whose answer is a YES with no start of his own. Who said it and the
         accepted offer's start are read with it; the rule is applied below, through availability-state. */
      /* The REAL business today and tomorrow, never the day on screen: TODAY read for a later VIEW date used to raise
         the card for that day and its next, and the next plain TODAY load closed them again (release-m-2, 2026-10-24:
         the phone-down suite's far-future Saturday, read with ?date=, carried "Ask ... what time he can be at the
         barn" into a normal Saturday that asks Harlan for nothing). */
      const realTomorrow = new Date(Date.parse(realToday + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
      late.startDays = [realToday, realTomorrow];
      late.startAssumed = late.startDays.length ? qp(db.prepare(
        `SELECT r.id AS route_id, r.route_date, r.driver_id, r.status AS route_status, r.planned_schedule_json,
                d.display_name, a.response, a.requested_start, a.estimated_end, a.end_is_hard, a.end_basis,
                a.response_source, a.source, a.commit_offer_id, o.window_start AS accepted_start,
                (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id
                  AND UPPER(COALESCE(s.status, '')) NOT IN ('CANCELED', 'CANCELLED')) AS stops
           FROM routes r
           JOIN drivers d ON d.id = r.driver_id
           JOIN driver_availability a ON a.driver_id = r.driver_id AND a.delivery_date = r.route_date
           LEFT JOIN driver_outreach o ON o.id = a.commit_offer_id
          WHERE r.route_date IN (${late.startDays.map(() => '?').join(',')})
            AND r.status IN ('APPROVED', 'DRAFT')
            AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
            AND a.response = 'YES' AND TRIM(COALESCE(a.requested_start, '')) = ''
            AND NOT EXISTS (SELECT 1 FROM route_departures dep WHERE dep.route_id = r.id AND dep.departed_at IS NOT NULL)
          ORDER BY r.route_date, CASE r.status WHEN 'APPROVED' THEN 0 ELSE 1 END`)
        .bind(...late.startDays).all()) : Promise.resolve({ results: [] });
      late.startPlans = late.startDays.length ? qp(db.prepare(
        `SELECT delivery_date, status, plan_json FROM plan_versions
          WHERE delivery_date IN (${late.startDays.map(() => '?').join(',')}) AND status IN ('APPROVED', 'RECOMMENDED')
          ORDER BY version ASC`).bind(...late.startDays).all()) : Promise.resolve({ results: [] });
      late.openStart = qp(db.prepare(
        `SELECT entity_id FROM operator_obligations WHERE type = 'DRIVER_START_ASSUMED' AND completed_at IS NULL`).all());
      late.overChecks = qp(db.prepare(
        `SELECT b.entity_id FROM operator_obligations b JOIN orders o ON o.id = b.entity_id
          WHERE b.type = 'ORDER_INTAKE_CHECK' AND b.entity_type = 'order' AND b.completed_at IS NULL
            AND (o.archived_at IS NOT NULL OR UPPER(COALESCE(o.order_status, '')) IN ('COMPLETED', 'CANCELED', 'CANCELLED', 'VOID'))`).all());
    }
    {
      const { results: refOrders = [] } = await late.refOrders;
      const { results: yesRows = [] } = refOrders.length ? await late.yesRows : { results: [] };
      const yes = new Set(yesRows.map((r) => r.driver_id + '|' + r.delivery_date));
      const { results: ovRows = [] } = refOrders.length ? await late.ovRows : { results: [] };
      const overridden = new Set();
      for (const r of ovRows) {
        try {
          const day = String(r.key).slice('referral_override:'.length);
          for (const id of Object.keys((JSON.parse(r.value_json) || {}).orders || {})) overridden.add(id + '|' + day);
        } catch { /* a malformed row overrides nothing */ }
      }
      const want = new Set();
      for (const o of refOrders) {
        const id = o.id + '|' + o.day;
        if (yes.has(o.driver_id + '|' + o.day) || overridden.has(id)) continue;
        want.add(id);
        const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(o.day));
        const dw = m ? Number(m[1]) + '/' + Number(m[2]) : o.day;
        const who = o.driver_name || 'the referrer';
        pending.push({
          type: 'REFERRER_NOT_DRIVING', entityType: 'order', entityId: id, urgency: 'HIGH',
          summary: (o.customer_name || 'A customer') + ' was referred by ' + who + ', who isn\u2019t driving ' + dw,
          detail: 'Ask ' + who + ' to drive ' + dw + ', or move this order. ' + dw + ' cannot be sent until ' + who +
            ' is driving (the order then goes with him by itself) or you choose to deliver without ' + who + ' this time.'
        });
      }
      const { results: openRef = [] } = await late.openRef;
      for (const r of openRef) {
        if (!want.has(r.entity_id)) closing.push({ type: 'REFERRER_NOT_DRIVING', entityType: 'order', entityId: r.entity_id });
      }
    }

    /* AN ORDER THAT CAME THROUGH WITH NO PACKAGE (intake-no-package-1, 2026-10-12).

       One card for Lyle per order. Raised only once the order is a few minutes old (the website's
       complete twin row normally lands in the same pass and fills the lines in), only while the order is
       still open and in production, and only while it has no package line. Discharged by evidence: the
       order has a package (or the custom line), or it is canceled, archived or done. Nothing here sets a
       package. */
    {
      const { results: bare = [] } = await late.bare;
      const want = new Set();
      for (const o of bare) {
        if (!hasNoPackage(o)) continue;
        want.add(o.id);
        pending.push({
          type: 'NO_PACKAGE', entityType: 'order', entityId: o.id, urgency: 'HIGH',
          summary: noPackageSummary(o), detail: noPackageDetail(o)
        });
      }
      const { results: openNp = [] } = await late.openNp;
      for (const r of openNp) {
        if (!want.has(r.entity_id)) closing.push({ type: 'NO_PACKAGE', entityType: 'order', entityId: r.entity_id });
      }
    }
    /* AN ADDRESS THAT NEEDS A LOOK (address-truth-1, 2026-10-23: Conrad's map went to the wrong town). One card per
       open order whose current address is NEEDS_LOOK, in the card's own words ("Check this address: typed Cumming,
       but 30076 is Roswell. Use 795 Maple Hollow Rd, Roswell, GA 30076?"). Discharged by evidence: the address is
       VERIFIED or KEPT, it was edited, or the order closed. Nothing here changes an address. */
    {
      const { results: looks = [] } = await late.addrLook;
      const want = new Set();
      for (const o of looks) {
        let reasons = [];
        try { reasons = JSON.parse(o.address_reasons_json || '[]') || []; } catch { reasons = []; }
        const words = addressCardWords({ reasons, suggested: o.address_suggested || null }) || 'Check this address.';
        const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(o.day || ''));
        want.add(o.id);
        pending.push({
          type: 'ADDRESS_CHECK', entityType: 'order', entityId: o.id, urgency: 'HIGH',
          summary: (o.customer_name || 'A customer') + (m ? ' (' + Number(m[1]) + '/' + Number(m[2]) + ')' : '') + ': ' + words,
          detail: 'Typed: ' + String(o.address || '').trim() + '. The driver\u2019s map could go to the wrong place. ' +
            (o.address_suggested ? 'USE THIS changes the order to the suggested address; ' : '') +
            'KEEP AS TYPED keeps it as the customer wrote it.'
        });
      }
      const { results: openAddr = [] } = await late.openAddr;
      for (const r of openAddr) {
        if (!want.has(r.entity_id)) closing.push({ type: 'ADDRESS_CHECK', entityType: 'order', entityId: r.entity_id });
      }
    }
    /* A YES WITH NO START TIME BECAME AN 8 AM START (promise-arrival-1, production Sun 2026-10-25).

       Bray relayed "Warrick Chalmers can work Sunday as long as needed". It was recorded YES with no start
       (requested_start NULL), the planner read that as the nominal 8:00 barn start (NOMINAL_DAY_START_MINUTES), and
       Warrick got five morning stops; the morning before, Warrick said he can't reach the barn until 11. Nothing was wrong
       with the record: a YES with no hours IS "the whole day" (availability-state.mjs). What was missing is that
       nobody had heard the driver say when the whole day starts.

       THE RULE, read through availability-state (CLAUDE.md: never read the answer strings yourself):
         raised   for a driver on an APPROVED or DRAFT route for today or tomorrow, with stops, not yet left the barn,
                  whose answer is CAN_DRIVE with no start of his own (window.start null) and no accepted work offer
                  that carries one (effectiveWindow start null), and whose answer was NOT given by the driver himself
                  (canonicalOf(...).response_source is not DRIVER_APP; the 0095 audit column, with the legacy `source`
                  mapping for older rows). OWNER and IMPORTED_MESSAGE are Bray's tap or his relay of a message: an
                  "all day" that only Bray wrote down is an assumption about the start.
         cleared  when a start time is recorded (requested_start, by anybody), when the driver answers for that day
                  on his own phone (the Driver app's availability answer IS his whole-day confirmation; there is no
                  separate "I'll be at the barn at 7:45" tap on the phone, and accepting a route version is not one:
                  it says the route arrived, not that he can make the time), when he leaves the barn, or when he is no
                  longer on a route that day. `end_basis` is not used: it is about the END, never the start.
       The time HSF assumed is the one his phone would show: the approved route's frozen told barn time, else the
       newest plan's barn start for him through the same told rule, else the nominal start (7:45 AM). One card per
       driver-day (entity "<date>|<driver id>", like the other driver-day cards), for Bray: asking drivers is his. */
    {
      const { results: rows = [] } = await late.startAssumed;
      const want = new Set();
      if (rows.length) {
        const { results: plans = [] } = await late.startPlans;
        const planBy = new Map();
        for (const p of plans) planBy.set(p.delivery_date, p.plan_json);   // newest version wins (ordered ASC)
        const weekday = (d) => { const t = new Date(d + 'T12:00:00Z'); return isNaN(t.getTime()) ? d
          : t.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }); };
        const mdOf = (d) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(d)); return m ? Number(m[1]) + '/' + Number(m[2]) : d; };
        for (const r of rows) {
          const key = r.route_date + '|' + r.driver_id;
          if (want.has(key) || !(Number(r.stops) > 0)) continue;
          const said = canonicalOf(r);
          if (said.state !== 'CAN_DRIVE' || (said.window && said.window.start)) continue;
          if (said.response_source === 'DRIVER_APP') continue;
          if (effectiveWindow(r).start) continue;
          want.add(key);
          const assumed = (r.route_status === 'APPROVED' ? toldClockOfSchedule(r.planned_schedule_json) : null) ||
            toldClockFromPlan(toldFromPlanJson(planBy.get(r.route_date), r.driver_id)) ||
            clockOfMinutes(toldMinutesFromPlan(NOMINAL_DAY_START_MINUTES));
          const name = String(r.display_name || 'this driver').trim();
          const day = weekday(r.route_date);
          const n = Number(r.stops);
          pending.push({
            type: 'DRIVER_START_ASSUMED', entityType: 'driver_day', entityId: key, urgency: 'HIGH',
            summary: 'Ask ' + name + ' what time he can be at the barn ' + day + ' \u2014 HSF assumed ' + assumed + '.',
            detail: name + '\u2019s yes for ' + day + ' ' + mdOf(r.route_date) + ' has no start time, and he did not give ' +
              'that answer on his own phone, so the ' + (r.route_status === 'APPROVED' ? 'sent route' : 'draft plan') +
              ' has him at the barn at ' + assumed + ' for ' + n + (n === 1 ? ' delivery' : ' deliveries') + '. ' +
              'Record the time he gives (OPEN DRIVERS FOR THAT DAY) and the plan follows it; if ' + assumed +
              ' is right, record that and this card goes.'
          });
        }
      }
      const { results: openStart = [] } = await late.openStart;
      for (const o of openStart) {
        const d = String(o.entity_id || '').split('|')[0];
        /* Only a day this pass looked at is closed by not being wanted; a past day always is. */
        if ((late.startDays.includes(d) && !want.has(o.entity_id)) || d < realToday) {
          closing.push({ type: 'DRIVER_START_ASSUMED', entityType: 'driver_day', entityId: o.entity_id });
        }
      }
    }
    /* AN INTAKE CHECK ON AN ORDER THAT IS OVER (intake-hardening-1). Raised only at intake; it closes itself
       when the order is canceled, completed, voided or archived, because there is nothing left to check. */
    {
      const { results: overChecks = [] } = await late.overChecks;
      for (const r of overChecks) closing.push({ type: 'ORDER_INTAKE_CHECK', entityType: 'order', entityId: r.entity_id });
    }
  } catch { /* Same rule as everything above: this must never take TODAY down. */ }

  /* CLOSE AND RAISE TOGETHER (today-speed-2): their reads (the open set, the don't-ask-again keys) go in one round trip.
     Every type is decided in one section, so a key is never both closed and raised in one pass: the two write
     batches touch different rows and need no order between them. */
  const [, raised] = await Promise.all([dischargeMany(db, closing), raiseMany(db, pending)]);
  return {
    created: raised.filter((r) => r.created).length,
    considered: pending.length
  };
}

/* ---- ORDER SYNC: one exception for the whole of intake ----
 *
 * This raised one obligation PER SOURCE, each with its own paragraph, so a
 * genuine outage filled the Operator's morning with two nearly identical
 * essays about a Google bridge:
 *
 *     CURRENT WEBSITE orders are NOT reaching this app
 *     The automatic bridge has never run, so nothing customers submit …
 *     BACKUP FORM orders are NOT reaching this app
 *     The automatic bridge has never run, so nothing customers submit …
 *
 * Harlan needs three things and no more: what is wrong, whether the orders are
 * safe, and what to do. So order intake raises ONE item however many feeds are
 * affected, and names the feeds inside it.
 *
 * WHEN A FEED IS OFF is order-sync-health.mjs, and nowhere else (order-sync-30min, 2026-10-17). It used to be
 * six hours of silence, written out here and again on the sources screen. The bridge reports in every minute, so
 * six hours was a morning of orders on a busy Saturday before anybody knew. It is now half an hour while HSF is
 * open (7 AM to 10 PM, Georgia time), three hours at night, and a few minutes for a bridge that is reaching HSF
 * but whose orders are failing to save.
 *
 * The review sheet stays separate and stays quiet — no delivery depends on
 * it, and it must never sit on top of a Saturday morning.
 *
 * Pure: the sources in, what to raise and what to close out. deriveObligations (every TODAY load) and
 * syncOrderSyncHealth (the notifier's heartbeat, and every bridge poll) both use it, so they cannot disagree. */
export function orderSyncObligations(sources = [], { now = Date.now() } = {}) {
  const pending = [];
  const closing = [];
  const orderSources = sources.filter((s) => s.id !== 'REVIEW_SOURCE');
  const health = new Map(orderSources.map((s) => [s.id, orderSourceHealth(s, now)]));
  const stateOf = (s) => health.get(s.id).state;
  const neverRan = orderSources.filter((s) => stateOf(s) === 'NEVER_RAN');
  const wentQuiet = orderSources.filter((s) => stateOf(s) === 'QUIET');
  const failing = orderSources.filter((s) => stateOf(s) === 'ERRORING');
  const healthy = orderSources.filter((s) => stateOf(s) === 'HEALTHY');
  const broken = neverRan.concat(wentQuiet, failing);

  /* A HEALTHY FEED CLOSES THE EXCEPTION. Intake recovering on its own must not
     leave a task behind for somebody to dismiss by hand. */
  if (!broken.length) {
    closing.push({ type: 'SOURCE_STALLED', entityType: 'source', entityId: 'ORDER_SYNC' });
    for (const s of orderSources) {
      closing.push({ type: 'SOURCE_STALLED', entityType: 'source', entityId: s.id });
    }
  } else {
    for (const s of healthy) {
      closing.push({ type: 'SOURCE_STALLED', entityType: 'source', entityId: s.id });
    }
    const names = broken.map((s) => s.label).join(' and ');
    /* When orders last came across, from whichever broken feed was working most recently. */
    const lastArrived = broken.map((s) => health.get(s.id).last).filter(Boolean).sort().pop() || null;
    pending.push({
      type: 'SOURCE_STALLED', entityType: 'source', entityId: 'ORDER_SYNC',
      urgency: 'CRITICAL',
      /* WHAT IS WRONG — in four words, naming the feeds rather than repeating
         itself once per feed. */
      summary: broken.length === orderSources.length
        ? 'ORDER SYNC IS OFF'
        : 'ORDER SYNC IS OFF — ' + names,
      /* WHAT IS WRONG, ARE THE ORDERS SAFE, WHAT DO I DO. Three sentences,
         because that is the whole of what a person needs at seven on a
         Saturday. The one variable clause is the one that changes the fix: a
         bridge that has never been switched on needs switching on, and a bridge
         that stopped needs a retry. A bridge that is running but failing gets
         one plain clause saying so, never the error text itself (that is on
         the sources screen). Everything else about how it came to be off is
         diagnostics and lives on the sources screen. */
      detail: 'New orders are not arriving on their own. They are safe in ' +
        'Google Sheets. ' +
        (neverRan.length
          ? 'The bridge has never been switched on — use SYNC SOURCES NOW meanwhile.'
          : (failing.length ? 'The bridge is running, but the orders it sends are failing to save. ' : '') +
            'Use SYNC SOURCES NOW to bring them across.' +
            (lastArrived ? ' Last arrived ' + businessStamp(lastArrived) + '.' : ''))
    });
  }

  /* The review sheet, on its own terms and at its own volume. */
  for (const s of sources.filter((x) => x.id === 'REVIEW_SOURCE')) {
    if (!s.last_poll_at) {
      pending.push({
        type: 'SOURCE_STALLED', entityType: 'source', entityId: s.id, urgency: 'LOW',
        summary: s.label + ' has never synced',
        detail: 'The review sheet has never been connected. Nothing about ' +
          'deliveries depends on it.'
      });
    } else if (reviewSourceQuiet(s, now)) {
      pending.push({
        type: 'SOURCE_STALLED', entityType: 'source', entityId: s.id, urgency: 'LOW',
        summary: s.label + ' has gone quiet',
        detail: 'Last heard from ' + businessStamp(s.last_poll_at) + '.'
      });
    } else {
      closing.push({ type: 'SOURCE_STALLED', entityType: 'source', entityId: s.id });
    }
  }
  return { pending, closing };
}

/* THE ORDER-SYNC CHECK ON ITS OWN, FOR THE HEARTBEAT (order-sync-30min, 2026-10-17).
 *
 * The ORDER SYNC IS OFF card used to be raised only by deriveObligations, which only runs when somebody opens
 * TODAY. The notifier pushes from the open obligations, so on a day nobody opened the app a dead bridge raised
 * nothing and Bray was never told — the exact day the alert exists for. This runs the same rule from the
 * notifier's fifteen-minute cron (workers/notifier) and after every bridge poll, before the alert feed is
 * brought up to date.
 *
 * It writes only when something changed: the bridge calls it once a minute, and an unchanged open card must
 * not be rewritten every minute. Never throws. */
export async function syncOrderSyncHealth(db, { now = Date.now() } = {}) {
  try {
    const { results: sources = [] } = await db.prepare(
      `SELECT id, label, last_poll_at, last_success_at, last_error, last_error_at
         FROM order_sources WHERE active = 1`).all();
    const { pending, closing } = orderSyncObligations(sources, { now });
    const { results: open = [] } = await db.prepare(
      `SELECT entity_id, urgency, summary, detail FROM operator_obligations
        WHERE type = 'SOURCE_STALLED' AND entity_type = 'source' AND completed_at IS NULL`).all();
    const openBy = new Map(open.map((o) => [o.entity_id, o]));
    const toClose = closing.filter((c) => openBy.has(c.entityId));
    const toRaise = pending.filter((p) => {
      const o = openBy.get(p.entityId);
      return !o || o.urgency !== p.urgency || (o.summary || null) !== (p.summary || null) ||
        (o.detail || null) !== (p.detail || null);
    });
    const closed = await dischargeMany(db, toClose);
    const raised = toRaise.length ? await raiseMany(db, toRaise) : [];
    return { off: pending.some((p) => p.entityId === 'ORDER_SYNC'), closed,
             created: raised.filter((r) => r.created).length };
  } catch (e) {
    return { error: String((e && e.message) || e).slice(0, 200) };
  }
}

/* Everything still owed, worst first.

   5.0H.2 briefly put a `LIMIT 200` here, reasoning that reading 7,940 rows to
   render a screen showing seventy-odd was waste. It was — and it was also
   wrong. The screen applies its own caps AFTER re-sorting by severity and
   splitting the list into bands, so truncating the read first silently changed
   WHICH obligations could ever appear: three suites caught their own item
   vanishing behind an older backlog. The latency this was meant to fix came
   from the write path, not this read, and batching fixed it properly
   (5.9s → 0.27s on the same database). A cap that changes what the owner sees
   is not a performance optimisation.

   `openObligationCount()` stays, so a caller can state the true total. */
export async function openObligations(db) {
  const { results = [] } = await db.prepare(
    `SELECT * FROM operator_obligations WHERE completed_at IS NULL
      ORDER BY CASE urgency WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1
                            WHEN 'NORMAL' THEN 2 ELSE 3 END, created_at`
  ).all();
  return results;
}

export async function openObligationCount(db) {
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM operator_obligations WHERE completed_at IS NULL`
  ).first();
  return Number((row && row.n) || 0);
}

/* What a notification layer would send, if one were live. Kept here so the
   policy is written down once and testable now, rather than invented later
   inside whatever ends up doing the sending. */
export function notifiable(obligations, { now = Date.now() } = {}) {
  return obligations.filter((o) => {
    if (o.notification_sent_at) return false;         // already told them once
    if (o.urgency === 'LOW' || o.urgency === 'NORMAL') return false;
    const age = (now - new Date(o.created_at).getTime()) / 3600000;
    const grace = GRACE_HOURS[o.type];
    return grace === 0 ? true : age >= grace;
  });
}
