/* /api/operator/comms
     GET  ?date=YYYY-MM-DD          → the day-before queue for that delivery date
     GET  ?order_id=...             → one order's communication history
     GET  ?follow_ups=1             → deliveries owed a next-day check-in (P5A)
     POST { order_id, type, body_text, confirm_sent } → record a send
     POST { order_id, outcome }     → record what the customer said back (P5A)

   Day-before updates are required for every scheduled delivery, so the queue
   only lists stops that still need one and drops them the moment one is sent. */

import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { dayBeforeQueue, recordCommunication, DAY_BEFORE_SENT, CUSTOMER_UPDATE_SENT } from '../../_lib/comms.mjs';
import { updateKey } from '../../_lib/promise-risk.mjs';
import { followUpQueue, OUTCOMES, FOLLOW_UP_SKIPPED, FOLLOW_UP_SENT } from '../../_lib/customer-follow-up.mjs';
import { newId } from '../../_lib/db.mjs';
import { deliveredBy } from '../../_lib/delivered-by.mjs';
import { reviewConsentFor, PERMISSION_ASK_SENT, PERMISSION_YES, PERMISSION_NO, LINK_SENT }
  from '../../_lib/review-consent.mjs';
import { businessToday, tomorrowOf } from '../../_lib/business-date.mjs';
import { coalescingDb } from '../../_lib/d1-coalesce.mjs';

function tomorrowIso() {
  return tomorrowOf(businessToday());
}

/* WHO IS SIGNING IT.
 *
 * The operator signs as Lyle and Bray signs as Bray, and a name hard-coded into a template is a message
 * from the wrong person. The identity on the device decides it; anything unrecognised falls back
 * to the business rather than guessing at a human being. */
function senderFor(actor) {
  const who = String((actor && (actor.display_name || actor.identity)) || '').toUpperCase();
  if (who.includes('LYLE')) return 'Lyle';
  if (who.includes('BRAY')) return 'Bray';
  return 'High School Firewood';
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const orderId = url.searchParams.get('order_id');

  if (orderId) {
    const { results = [] } = await db.prepare(
      `SELECT * FROM communication_events WHERE order_id = ? ORDER BY occurred_at DESC`
    ).bind(orderId).all();
    return ok({ order_id: orderId, events: results });
  }

  /* P5A — the day-after check-ins. Same endpoint because it is the same question the day-before
     queue answers, pointed the other way: which customers is somebody owed a message to. */
  if (url.searchParams.get('follow_ups')) {
    const today = url.searchParams.get('today') || businessToday();
    /* THE WHOLE QUEUE IN ONE CALL (P5B). One card on TODAY opens one sheet, and the sheet needs
       every follow-up with its message already prepared — so Lyle taps once and works down the
       list rather than opening an order at a time. */
    /* COALESCED (customer-messaging-1): the per-delivery reads travel together, as on TODAY and the
       shared customer-messages queue (was ~110 serial round trips on production). */
    const q = await followUpQueue(coalescingDb(db), { today, senderName: senderFor(actor) });
    return ok({ today, ...q, follow_ups: q.items });
  }

  const date = url.searchParams.get('date') || tomorrowIso();
  const queue = await dayBeforeQueue(db, date);
  return ok({ delivery_date: date, needs_day_before: queue, count: queue.length });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  if (!body.order_id) return badRequest('order_id is required');

  /* WHAT THE CUSTOMER SAID BACK (P5A).
   *
   * An outcome is not a send, so it is deliberately NOT behind `confirm_sent` — that flag means
   * "this message really went out", and demanding it before someone can record "they never
   * replied" would be asking them to confirm the wrong thing. It is recorded as a
   * communication event because that is already the one place HSF keeps what passed between
   * it and a customer.
   *
   * A PROBLEM raises an ISSUE rather than quietly creating a make-good: what HSF owes this
   * customer is a decision a person makes, and the app's job is to make sure it is not
   * forgotten in the meantime. */
  if (body.outcome) {
    const outcome = String(body.outcome).toUpperCase();
    const type = OUTCOMES[outcome] || (Object.values(OUTCOMES).includes(outcome) ? outcome : null);
    if (!type) return badRequest('outcome must be one of ALL_GOOD, PROBLEM, NO_REPLY');
    const rec = await recordCommunication(db, {
      orderId: body.order_id, type, channel: body.channel || 'SMS',
      bodyText: body.note || null, actorId: actor && actor.id ? actor.id : 'operator'
    });
    if (type === OUTCOMES.PROBLEM) {
      /* A REPORTED PROBLEM IS A SERVICE RECOVERY (P5B).
       *
       * P5A opened an `exceptions` row, which was better than the ISSUE obligation it replaced
       * but still only a note on a screen. A customer who says their delivery was wrong is owed
       * something, and `service_recovery` is the table that means exactly that: it has the
       * reason, the order, a resolution state, and money treatment that starts UNRESOLVED. Its
       * package and load columns stay NULL on purpose — the schema already says NULL means
       * nobody has worked out what this costs yet, which is the honest state the minute a
       * customer tells you something is wrong.
       *
       * It is also what PAUSES the review ask, so the "fix it before you ask them for
       * anything" rule now runs off the same record a person resolves. That is the whole
       * reason to use this table rather than invent a parallel idea of trouble.
       *
       * ONE PER ORDER WHILE ONE IS OPEN. Saying PROBLEM twice is a person pressing a button
       * twice, not two separate things HSF owes somebody. */
      const o = await db.prepare(
        `SELECT customer_name, planned_date, requested_date FROM orders WHERE id = ?`)
        .bind(body.order_id).first().catch(() => null);
      const open = await db.prepare(
        `SELECT id FROM service_recovery
          WHERE original_order_id = ?
            AND status NOT IN ('FULFILLED', 'CANCELLED', 'CANCELED', 'RESOLVED')
          LIMIT 1`).bind(body.order_id).first().catch(() => null);

      if (!open) {
        const attribution = await deliveredBy(db, body.order_id).catch(() => null);
        /* The driver is recorded in the NOTES, with the basis, and never as a blamed party: an
           ASSIGNED_ONLY name attached to a complaint is an accusation HSF cannot support. */
        const who = attribution && attribution.driver_name
          ? (attribution.basis === 'CONFIRMED_IN_APP'
              ? 'Delivered by ' + attribution.driver_name + ' (confirmed in the app).'
              : 'Assigned to ' + attribution.driver_name +
                ' — the app never saw the delivery recorded, so this is not proof they did it.')
          : 'HSF has no record of who delivered this one.';
        const recId = newId('sr');
        const ts2 = rec.occurred_at;
        /* THE CASE IS PROVED, NOT ASSUMED (operator-silent-failures-1, B3).
           This insert used to be `.catch(() => null)` and the answer said `created: true` with an id
           that pointed at nothing, so a customer who reported a problem could still be sent the
           review ask. Now the write must change a row, and it is conditional on there being no open
           case at that moment, so two quick PROBLEM taps make one case, not two. */
        let ins = null, insErr = null;
        try {
          ins = await db.prepare(
            `INSERT INTO service_recovery
               (id, original_order_id, original_date, reason, status, pricing_treatment,
                notes, data_mode, entered_by, created_at, updated_at)
             SELECT ?, ?, ?, ?, 'OPEN', 'UNRESOLVED', ?, 'PRODUCTION', ?, ?, ?
              WHERE NOT EXISTS (
                SELECT 1 FROM service_recovery
                 WHERE original_order_id = ?
                   AND status NOT IN ('FULFILLED', 'CANCELLED', 'CANCELED', 'RESOLVED'))`
          ).bind(recId, body.order_id,
            (o && (o.planned_date || o.requested_date)) || null,
            (body.note ? String(body.note)
                       : 'Reported a problem when they were checked in with after their delivery.'),
            who + ' Nobody has decided yet what HSF is doing about it.',
            (actor && actor.identity) || 'operator', ts2, ts2, body.order_id).run();
        } catch (e) { insErr = e; }
        if (insErr) {
          return fail(500, 'CASE_NOT_OPENED',
            'The answer was recorded, but HSF could not open a case for this problem. Tap PROBLEM again, ' +
            'and do not ask this customer for a review until a case is open.', { recorded: rec, created: false });
        }
        if (!(ins && ins.meta && ins.meta.changes)) {
          /* Another tap opened one between the read and the write: that is the case. */
          const now = await db.prepare(
            `SELECT id FROM service_recovery
              WHERE original_order_id = ?
                AND status NOT IN ('FULFILLED', 'CANCELLED', 'CANCELED', 'RESOLVED')
              LIMIT 1`).bind(body.order_id).first().catch(() => null);
          if (!now) {
            return fail(500, 'CASE_NOT_OPENED',
              'The answer was recorded, but HSF could not confirm a case was opened. Tap PROBLEM again.',
              { recorded: rec, created: false });
          }
          return ok({ recorded: rec, outcome: type, service_recovery_id: now.id, created: false });
        }
        return ok({ recorded: rec, outcome: type, service_recovery_id: recId, created: true });
      }
      return ok({ recorded: rec, outcome: type, service_recovery_id: open.id, created: false });
    }
    /* WHAT AN ANSWER THAT IS NOT A PROBLEM NOW DOES (CL1).
     *
     * ALL_GOOD and NO_REPLY used to return here and do nothing at all, which made recording them
     * feel like filing paperwork into a drawer. They settle the check-in — that is what the
     * queue reads — and ALL_GOOD additionally tells the caller whether a review ask is available,
     * so the sheet can offer it as the obvious next tap.
     *
     * THE EligibILITY IS NOT THE OUTCOME. `reviewRequestFor` is asked the same question it is
     * always asked, and it never reads sentiment: a customer who said nothing, or who had a
     * problem that has since been settled, is exactly as eligible as a delighted one. Offering
     * the ask HERE is a convenience of the screen; it is not a gate, and the test suite proves
     * a NO_REPLY customer is still eligible. */
    let consent = null;
    try {
      const order = await db.prepare(
        `SELECT * FROM orders WHERE id = ?`).bind(body.order_id).first();
      if (order) consent = await reviewConsentFor(db, order, { actor: actor && actor.identity });
    } catch { /* the outcome is recorded either way */ }
    /* WHAT COMES NEXT IS THE QUESTION, NOT THE LINK (CL1.1). The step offered here is asking
       whether they are willing; the link is a separate message that only a yes unlocks. And the
       step is offered on the SERVICE state, never on what they said: a customer who reported
       nothing, and one whose problem has been settled, reach it the same way. */
    return ok({ recorded: rec, outcome: type,
      settles_follow_up: true,
      review_next: consent && consent.text ? consent : null,
      review_stage: consent ? consent.stage : null,
      review_says: consent ? consent.says : null });
  }

  /* WHAT THE CUSTOMER SAID TO THE REVIEW QUESTION (CL1.1).
   *
   * Not a send, so it is not behind `confirm_sent` — the same reasoning as a follow-up outcome.
   * A no is ordinary and final for this delivery: it is recorded, nothing is raised, nobody is
   * asked again, and no case is opened. Silence is recorded as nothing at all, which is what it
   * is: the question stays asked and the link stays unsent. */
  if (body.review_answer) {
    const answer = String(body.review_answer).toUpperCase();
    const type = answer === 'YES' ? PERMISSION_YES : (answer === 'NO' ? PERMISSION_NO : null);
    if (!type) return badRequest('review_answer must be YES or NO');
    const rec = await recordCommunication(db, {
      orderId: body.order_id, type, channel: body.channel || 'SMS',
      bodyText: body.note || null, actorId: (actor && actor.identity) || 'operator'
    });
    const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(body.order_id).first();
    const next = order ? await reviewConsentFor(db, order, { actor: actor && actor.identity })
      .catch(() => null) : null;
    return ok({ recorded: rec, review_answer: answer,
      review_next: next && next.text ? next : null,
      review_stage: next ? next.stage : null, review_says: next ? next.says : null });
  }

  /* PASSED OVER ON PURPOSE (P5B).
   *
   * The historical backlog had to be workable without lying about it. A skip is not "sent" and
   * it is not "this never happened": it records that a person looked at this one and decided
   * against it, with their reason, and the queue stops offering it. Nothing is destroyed — the
   * delivery, the attribution and the order are untouched, and the reason stays readable. */
  if (body.skip) {
    const reason = String(body.reason || '').trim();
    if (!reason) return badRequest('reason is required to skip a follow-up — a skip with no reason is indistinguishable from a bug');
    const rec = await recordCommunication(db, {
      orderId: body.order_id, type: FOLLOW_UP_SKIPPED, channel: 'NONE',
      bodyText: reason, status: 'SKIPPED',
      actorId: (actor && actor.identity) || 'operator'
    });
    return ok({ recorded: rec, skipped: true });
  }

  if (!body.confirm_sent) return badRequest('confirm_sent is required — only record a message that actually went out');

  /* WHICH MESSAGES A PERSON MAY SAY THEY SENT (CL1).
   *
   * Two of these could not be recorded at all before this pass, and both cost the app the ability
   * to tell a finished job from an unfinished one:
   *
   *   REVIEW_REQUEST_SENT   the constant existed and was the ALREADY_ASKED test, and nothing ever
   *                         wrote it — so the block could never come true and a customer could be
   *                         asked for a review again and again with no record.
   *   CUSTOMER_UPDATE_SENT  the running-late text was drafted and could only be copied, so a
   *                         person who sent it had no way to say so and the same draft came back
   *                         on the next refresh.
   *
   * A FOLLOW-UP SEND IS KEYED BOTH WAYS. The queue keys a send on the order and the older
   * per-stop card keys it on the route stop, so a send recorded by one was invisible to the
   * other and the same customer appeared on two screens. When the caller knows the stop, it is
   * recorded; when it does not, it is looked up, so one send silences both. */
  const type = body.type || DAY_BEFORE_SENT;
  /* THE LINK IS NEVER SENT WITHOUT A YES (CL1.1). This is the one place a review link can be
     recorded as having gone out, so it is the one place that has to refuse. */
  if (type === LINK_SENT) {
    const said = await db.prepare(
      `SELECT id FROM communication_events
        WHERE order_id = ? AND type = ? AND status = 'SENT' LIMIT 1`)
      .bind(body.order_id, PERMISSION_YES).first().catch(() => null);
    if (!said) {
      return badRequest('That customer has not said yes to a review yet. Ask first, then send the link.');
    }
  }
  let routeStopId = body.route_stop_id || null;
  if (!routeStopId && (type === FOLLOW_UP_SENT || type === CUSTOMER_UPDATE_SENT)) {
    const s = await db.prepare(
      `SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE s.order_id = ? AND UPPER(s.status) <> 'CANCELED'
        ORDER BY s.updated_at DESC LIMIT 1`).bind(body.order_id).first().catch(() => null);
    routeStopId = (s && s.id) || null;
  }

  /* ONE SHARED QUEUE FOR BRAY AND LYLE (customer-messaging-1). A follow-up somebody already marked
     sent is not recorded twice, and the second person is told who sent it and when, so it is gone
     for both of them on server truth rather than on whichever phone refreshed last. */
  if (type === FOLLOW_UP_SENT) {
    const done = await db.prepare(
      `SELECT id, occurred_at, actor_id FROM communication_events
        WHERE order_id = ? AND type = ? AND status = 'SENT' ORDER BY occurred_at LIMIT 1`)
      .bind(body.order_id, FOLLOW_UP_SENT).first().catch(() => null);
    if (done) {
      return ok({ recorded: { id: done.id, occurred_at: done.occurred_at, already: true }, type,
        already: true, by: done.actor_id || null, occurred_at: done.occurred_at, message_sent_by_hsf: false });
    }
  }

  const rec = await recordCommunication(db, {
    orderId: body.order_id,
    routeStopId,
    type,
    channel: body.channel || 'SMS',
    bodyText: body.body_text || null,
    /* WHO SENT IT is the signed-in identity (BRAY / OPERATOR), the same value every other send
       records, so the shared queue can say "sent by Bray". */
    actorId: (actor && actor.identity) || 'operator',
    /* WHAT THE CUSTOMER WAS ACTUALLY TOLD, so a repeat can be judged against it rather than
       against a clock (promise-risk.mjs `updateAlreadySent`). */
    idempotencyKey: type === CUSTOMER_UPDATE_SENT
      ? updateKey({ orderId: body.order_id, routeStopId,
          level: body.level, estimateMin: Number(body.estimate_min) })
      : (body.idempotency_key || null)
  });
  return ok({ recorded: rec, type, message_sent_by_hsf: false });
});
