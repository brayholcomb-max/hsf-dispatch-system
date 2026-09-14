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

import { newId, nowIso } from './db.mjs';
import { businessToday, businessDayRange } from './business-date.mjs';

export const TYPES = [
  'ACKNOWLEDGE', 'DAY_BEFORE', 'APPROVE_ROUTE', 'REAPPROVE',
  'VERIFY_PAYMENT', 'FOLLOW_UP_UNPAID', 'ISSUE', 'SOURCE_STALLED',
  /* 5.0H.1 — customer relationship, not Saturday work. */
  'THANK_REVIEWER', 'MATCH_REVIEWER', 'REVIEW_SERVICE_FOLLOW_UP'
];

export const URGENCY_RANK = { CRITICAL: 0, HIGH: 1, NORMAL: 2, LOW: 3 };

/* How long each kind may sit before it is worth interrupting someone about.
   Deliberately generous: the owner asked for next actions, not event spam. */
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
  REVIEW_SERVICE_FOLLOW_UP: 4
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

  const types = [...new Set(specs.map((x) => x.type))];
  const { results: open = [] } = await db.prepare(
    `SELECT id, type, entity_type, entity_id FROM operator_obligations
      WHERE completed_at IS NULL AND type IN (${types.map(() => '?').join(',')})`
  ).bind(...types).all();

  const key = (t, et, ei) => t + '\u0000' + et + '\u0000' + ei;
  const byKey = new Map(open.map((o) => [key(o.type, o.entity_type, o.entity_id), o.id]));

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
  const ts = nowIso();
  const statements = specs.map(({ type, entityType, entityId, by = 'system', evidence = null }) =>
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
         WHERE type = ? AND entity_type = ? AND entity_id = ? AND completed_at IS NULL)`
  ).bind(newId('obl'), type, entityType, entityId, urgency, summary || null, detail || null,
    nowIso(), dueAt, type, entityType, entityId);
}

export { raise, raiseMany, raiseStatement, discharge, dischargeMany };

/* Re-derive the whole picture. Cheap enough to run on every TODAY load, which
   keeps the list honest without a cron job to go wrong. */
export async function deriveObligations(db, { date = null } = {}) {
  const today = date || businessToday();
  const tomorrow = new Date(Date.parse(today + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);

  /* Everything this pass wants to raise, collected and written once.

     Each section used to await a SELECT and a write per row. That is fine at
     three orders and ruinous at several thousand: measured at 5.9 seconds for
     one TODAY load on a database with 7,736 review events, against 0.07s for
     the orders list over 1,219 orders. Nothing about the rules changed — only
     when the writes happen. */
  const pending = [];
  const closing = [];

  /* ---- ACKNOWLEDGE: an order arrived and nobody has replied ---- */
  const { results: unacked = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.created_at FROM orders o
      WHERE o.order_status = 'NEW'
        AND o.archived_at IS NULL AND o.pre_cutover = 0
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND NOT EXISTS (SELECT 1 FROM communication_events c
                         WHERE c.order_id = o.id AND c.type = 'ACK_SENT' AND c.status = 'SENT')`
  ).all();
  for (const o of unacked) {
    const late = hoursSince(o.created_at) >= GRACE_HOURS.ACKNOWLEDGE;
    pending.push({
      type: 'ACKNOWLEDGE', entityType: 'order', entityId: o.id,
      urgency: late ? 'HIGH' : 'NORMAL',
      summary: 'Acknowledge ' + (o.customer_name || 'a new order'),
      detail: late ? 'Waiting since ' + o.created_at.slice(0, 16).replace('T', ' ') : 'Reply the same day where you can.'
    });
  }
  /* Discharged by the acknowledgment itself. */
  const { results: acked = [] } = await db.prepare(
    `SELECT DISTINCT c.order_id, c.id AS comm_id FROM communication_events c
      WHERE c.type = 'ACK_SENT' AND c.status = 'SENT'`
  ).all();
  for (const a of acked) {
    closing.push({ type: 'ACKNOWLEDGE', entityType: 'order', entityId: a.order_id, evidence: a.comm_id });
  }

  /* ---- DAY_BEFORE: delivering tomorrow, customer not told ---- */
  const { results: tomorrowStops = [] } = await db.prepare(
    `SELECT s.id AS stop_id, o.id AS order_id, o.customer_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED' AND s.status = 'PENDING'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND NOT EXISTS (SELECT 1 FROM communication_events c
                         WHERE c.order_id = o.id AND c.type = 'DAY_BEFORE_SENT'
                           AND c.status = 'SENT'
                           AND c.occurred_at >= ? AND c.occurred_at < ?)`
  ).bind(tomorrow, ...(() => { const w = businessDayRange(today);
    return [w.startIso, w.endIso]; })()).all();
  for (const t of tomorrowStops) {
    pending.push({
      type: 'DAY_BEFORE', entityType: 'order', entityId: t.order_id,
      urgency: 'HIGH',
      summary: 'Day-before update for ' + (t.customer_name || 'a customer'),
      detail: 'Delivering tomorrow.', dueAt: today + 'T21:00:00.000Z'
    });
  }

  /* ---- APPROVE_ROUTE: work planned for today or tomorrow, not approved ---- */
  const { results: draftRoutes = [] } = await db.prepare(
    `SELECT r.id, r.route_date, d.display_name,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id) AS stops
       FROM routes r LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE r.status = 'DRAFT' AND r.route_date >= ? AND r.route_date <= ?
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`
  ).bind(today, tomorrow).all();
  /* A ROUTE THAT NO LONGER NEEDS APPROVING STOPS ASKING (5.0H.83).

     This section only ever RAISED. The 2026-09-12 draft was raised on Friday,
     the day ran off-app, and on Monday TODAY still showed Lyle a CRITICAL
     "Approve the 2026-09-12 route": approving a day that already happened.
     Whatever is not in this pass's set (approved, cancelled, emptied, or its
     date has gone by) is discharged here. A past day that never ran on the app
     is a closeout question for Bray, not an approval for Lyle. */
  const stillDraft = new Set(draftRoutes.filter((r0) => Number(r0.stops)).map((r0) => r0.id));
  const { results: openApprovals = [] } = await db.prepare(
    `SELECT o.entity_id, r.route_date, r.status FROM operator_obligations o
       LEFT JOIN routes r ON r.id = o.entity_id
      WHERE o.type IN ('APPROVE_ROUTE', 'REAPPROVE') AND o.entity_type = 'route'
        AND o.completed_at IS NULL`
  ).all();
  for (const ob of openApprovals) {
    const past = !ob.route_date || ob.route_date < today;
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

  /* ---- REAPPROVE: something material changed after approval ---- */
  const { results: changed = [] } = await db.prepare(
    `SELECT DISTINCT s.route_id, r.route_date FROM order_changes oc
       JOIN route_stops s ON s.id = oc.route_stop_id
       JOIN routes r ON r.id = s.route_id
      WHERE oc.needs_reapproval = 1 AND r.status = 'APPROVED'
        AND oc.created_at > COALESCE(r.approved_at, '')`
  ).all();
  for (const c of changed) {
    pending.push({
      type: 'REAPPROVE', entityType: 'route', entityId: c.route_id,
      urgency: 'HIGH',
      summary: 'Re-approve the ' + c.route_date + ' route',
      detail: 'An order on it changed in a way that affects the plan.'
    });
  }

  /* ---- VERIFY_PAYMENT: delivered, money reported, nobody confirmed ---- */
  const { results: awaiting = [] } = await db.prepare(
    `SELECT re.id, re.customer_name, re.payment_method, re.occurred_date, re.route_stop_id
       FROM revenue_entries re
      WHERE re.data_mode = 'PRODUCTION' AND re.status = 'AWAITING_CONFIRMATION'`
  ).all();
  for (const a of awaiting) {
    const late = hoursSince(a.occurred_date + 'T12:00:00.000Z') >= GRACE_HOURS.VERIFY_PAYMENT;
    pending.push({
      type: 'VERIFY_PAYMENT', entityType: 'revenue_entry', entityId: a.id,
      urgency: late ? 'HIGH' : 'NORMAL',
      summary: 'Confirm payment from ' + (a.customer_name || 'a customer'),
      detail: 'The driver reported ' + (a.payment_method || 'a payment') +
        '. It is not counted as received until you have seen it.'
    });
  }

  /* ---- FOLLOW_UP_UNPAID: delivered and still not paid ---- */
  const { results: unpaid = [] } = await db.prepare(
    `SELECT id, customer_name, occurred_date FROM revenue_entries
      WHERE data_mode = 'PRODUCTION' AND status IN ('UNPAID', 'PARTIAL')
        AND route_stop_id IS NOT NULL`
  ).all();
  for (const u of unpaid) {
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
  const { results: reviews = [] } = await db.prepare(
    `SELECT re.id, re.reviewer_name, re.rating, re.phone AS sheet_phone,
            m.status AS match_status, m.confidence, m.order_id,
            o.customer_name, o.phone AS order_phone,
            (SELECT COUNT(*) FROM review_thankyous t WHERE t.review_event_id = re.id) AS thanked
       FROM review_events re
       LEFT JOIN review_matches m ON m.review_event_id = re.id
       LEFT JOIN orders o ON o.id = m.order_id`
  ).all();

  for (const rv of reviews) {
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

    pending.push({
      type: 'THANK_REVIEWER', entityType: 'review_event', entityId: rv.id,
      urgency: 'LOW',
      summary: 'Thank ' + (rv.customer_name || rv.reviewer_name) + ' for their review',
      detail: 'A short private text. Separate from replying on Google.'
    });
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
   * safe, and what to do. So order intake now raises ONE item however many
   * feeds are affected, and names the feeds inside it.
   *
   * The review sheet stays separate and stays quiet — no delivery depends on
   * it, and it must never sit on top of a Saturday morning. */
  const { results: sources = [] } = await db.prepare(
    `SELECT id, label, last_poll_at FROM order_sources WHERE active = 1`
  ).all();

  const orderSources = sources.filter((s) => s.id !== 'REVIEW_SOURCE');
  const neverRan = orderSources.filter((s) => !s.last_poll_at);
  const wentQuiet = orderSources.filter((s) => s.last_poll_at && hoursSince(s.last_poll_at) >= 6);
  const healthy = orderSources.filter((s) => s.last_poll_at && hoursSince(s.last_poll_at) < 6);
  const broken = neverRan.concat(wentQuiet);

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
    const everRan = wentQuiet.length && !neverRan.length;
    pending.push({
      type: 'SOURCE_STALLED', entityType: 'source', entityId: 'ORDER_SYNC',
      urgency: 'CRITICAL',
      /* WHAT IS WRONG — in four words, naming the feeds rather than repeating
         itself once per feed. */
      summary: broken.length === orderSources.length
        ? 'ORDER SYNC IS OFF'
        : 'ORDER SYNC IS OFF — ' + names,
      /* ARE THE ORDERS SAFE, and WHAT DO I DO. Nothing else. The history of how
         the bridge came to be off belongs in diagnostics, not here. */
      /* THE DISTINCTION THAT CHANGES THE FIX, in one clause rather than a
         paragraph: a feed that has never run needs switching on once, and a
         feed that has stopped needs a retry. Both need the same reassurance
         first — the orders are not lost. */
      /* WHAT IS WRONG, ARE THE ORDERS SAFE, WHAT DO I DO. Three sentences,
         because that is the whole of what a person needs at seven on a
         Saturday. The one variable clause is the one that changes the fix: a
         bridge that has never been switched on needs switching on, and a bridge
         that stopped needs a retry. Everything else about how it came to be off
         is diagnostics and lives on the sources screen. */
      detail: 'New orders are not arriving on their own. They are safe in ' +
        'Google Sheets. ' +
        (neverRan.length
          ? 'The bridge has never been switched on — use SYNC SOURCES NOW meanwhile.'
          : 'Use SYNC SOURCES NOW to bring them across.' +
            (everRan ? ' Last arrived ' +
              wentQuiet.map((s) => s.last_poll_at.slice(0, 16).replace('T', ' ')).sort().pop() + '.'
             : ''))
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
    } else if (hoursSince(s.last_poll_at) >= 6) {
      pending.push({
        type: 'SOURCE_STALLED', entityType: 'source', entityId: s.id, urgency: 'LOW',
        summary: s.label + ' has gone quiet',
        detail: 'Last heard from ' + s.last_poll_at.slice(0, 16).replace('T', ' ') + '.'
      });
    } else {
      closing.push({ type: 'SOURCE_STALLED', entityType: 'source', entityId: s.id });
    }
  }

  await dischargeMany(db, closing);
  const raised = await raiseMany(db, pending);
  return {
    created: raised.filter((r) => r.created).length,
    considered: pending.length
  };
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
