/* /api/operator/comms
     GET  ?date=YYYY-MM-DD          → the day-before queue for that delivery date
     GET  ?order_id=...             → one order's communication history
     POST { order_id, type, body_text, confirm_sent } → record a send (day-after: FOLLOW_UP_SENT,
                                      REVIEW_REQUEST_SENT, THANK_YOU_SENT; each once per delivery)
     POST { order_id, outcome }     → record what the customer said back; PROBLEM opens a case
     POST { order_id, skip, reason }→ pass over a check-in, with a reason
                                      (+ whole: true → the whole delivery's day-after, followups-card-1)
     POST { order_id, snooze }      → hold the check-in until tomorrow
     POST { order_id, review: 'ALREADY_REVIEWED' | 'NOT_NOW' } → the review request's two non-sends
     POST { order_id, type: 'REFERRAL_ASK_SENT' | 'THANK_YOU_SENT', referral_ask, ... } → step 3, the referral ask
                                      (a thank-you whose words are the ask records REFERRAL_ASK_SENT as well)
     POST { order_id, referral_leads: [{ name, phone }] } → "They gave us names": each a lead on this order

   THE DAY-AFTER QUEUE ITSELF IS READ FROM /api/operator/messages (day-after-1): one shared queue for
   Bray and Lyle, keyed on the delivery. The old ?follow_ups=1 read is gone with the sheet that used it.

   Day-before updates are required for every scheduled delivery, so the queue
   only lists stops that still need one and drops them the moment one is sent. */

import { handler, ok, badRequest, fail, readJson, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { dayBeforeQueue, recordCommunication, DAY_BEFORE_SENT, CUSTOMER_UPDATE_SENT } from '../../_lib/comms.mjs';
import { updateKey } from '../../_lib/promise-risk.mjs';
import { OUTCOMES, FOLLOW_UP_SKIPPED, FOLLOW_UP_SENT, FOLLOW_UP_SNOOZED } from '../../_lib/customer-follow-up.mjs';
import { REVIEW_REQUEST_SENT, REVIEW_NOT_NOW, REVIEW_ALREADY_REVIEWED, THANK_YOU_SENT }
  from '../../_lib/review-consent.mjs';
import { newId, nowIso } from '../../_lib/db.mjs';
import { deliveredBy } from '../../_lib/delivered-by.mjs';
import { discharge } from '../../_lib/obligations.mjs';
import { businessToday, tomorrowOf } from '../../_lib/business-date.mjs';
import { REFERRAL_ASK_SENT, addLeads } from '../../_lib/referral-followup.mjs';

/* The day-after sends: one of each per delivery, ever. A second tap, or the other owner's phone,
   finds the first and says who sent it and when. */
const ONCE_PER_DELIVERY = new Set([FOLLOW_UP_SENT, REVIEW_REQUEST_SENT, THANK_YOU_SENT, REFERRAL_ASK_SENT]);

/* THE THANK-YOU THAT IS ALSO THE ASK (referral-followup-1): the card says so (`referral_ask`), and the words say so
   too, whichever screen sent them. */
const isReferralAsk = (body) => body.referral_ask === true || /share our information/i.test(String(body.body_text || ''));

function tomorrowIso() {
  return tomorrowOf(businessToday());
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
    /* ALL_GOOD and NO_REPLY settle the check-in (that is what the queue reads). They open nothing and gate
       nothing: the review request is offered on the delivery's state, never on which answer this was. */
    return ok({ recorded: rec, outcome: type, settles_follow_up: true });
  }

  /* THE REVIEW REQUEST'S TWO NON-SENDS (day-after-1). Neither is a send, so neither is behind `confirm_sent`.
       ALREADY_REVIEWED  they have reviewed us (a person says so). It stops the request for good and makes
                         one thank-you due. Once per delivery.
       NOT_NOW           hold the request until tomorrow. It comes back; it is never a no.
     A review request is never held back, or sent, because of how a customer felt. */
  if (body.review) {
    const what = String(body.review).toUpperCase();
    const actorId = (actor && actor.identity) || 'operator';
    if (what === 'ALREADY_REVIEWED') {
      const had = await db.prepare(
        `SELECT id, occurred_at, actor_id FROM communication_events
          WHERE order_id = ? AND type = ? ORDER BY occurred_at LIMIT 1`)
        .bind(body.order_id, REVIEW_ALREADY_REVIEWED).first().catch(() => null);
      if (had) return ok({ recorded: { id: had.id, occurred_at: had.occurred_at, already: true }, already: true, by: had.actor_id || null });
      const rec = await recordCommunication(db, { orderId: body.order_id, type: REVIEW_ALREADY_REVIEWED,
        channel: 'NONE', bodyText: body.note || null, status: 'RECORDED', actorId });
      return ok({ recorded: rec, review: 'ALREADY_REVIEWED' });
    }
    if (what === 'NOT_NOW') {
      const until = tomorrowOf(asOfFor(context, body));
      const rec = await recordCommunication(db, { orderId: body.order_id, type: REVIEW_NOT_NOW, channel: 'NONE',
        bodyText: until, status: 'SNOOZED', actorId });
      return ok({ recorded: rec, review: 'NOT_NOW', until });
    }
    return badRequest('review must be ALREADY_REVIEWED or NOT_NOW');
  }

  /* "WHO DID YOU SHARE IT WITH?" (referral-followup-1): Lyle types the names and numbers the customer gave. Each is a
     REFERRAL_LEAD on this order, tied to the customer who sent them; nothing is texted. */
  if (Array.isArray(body.referral_leads)) {
    const r = await addLeads(db, { orderId: body.order_id, leads: body.referral_leads,
      actorId: (actor && actor.identity) || 'operator' });
    if (!r.added.length && !r.already.length) {
      return badRequest(r.refused.length ? r.refused[0].why : 'Add at least one name and phone number');
    }
    return ok({ referral_leads: r, message_sent_by_hsf: false });
  }

  /* HELD UNTIL TOMORROW (day-after-1). Not a decision about the customer, only about today: the whole delivery
     leaves today's list and comes back on the next business day. */
  if (body.snooze) {
    const until = tomorrowOf(asOfFor(context, body));
    const rec = await recordCommunication(db, { orderId: body.order_id, type: FOLLOW_UP_SNOOZED, channel: 'NONE',
      bodyText: until, status: 'SNOOZED', actorId: (actor && actor.identity) || 'operator' });
    return ok({ recorded: rec, snoozed: true, until });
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
    /* `whole` (followups-card-1, SKIP ALL OLDER THAN 7 DAYS): the whole delivery's day-after is passed over, so the
       review request does not come back in the check-in's place. Status SKIPPED_ALL; the same type, so history and
       every reader of FOLLOW_UP_SKIPPED see it. */
    const rec = await recordCommunication(db, {
      orderId: body.order_id, type: FOLLOW_UP_SKIPPED, channel: 'NONE',
      bodyText: reason, status: body.whole ? 'SKIPPED_ALL' : 'SKIPPED',
      actorId: (actor && actor.identity) || 'operator'
    });
    return ok({ recorded: rec, skipped: true, whole: !!body.whole });
  }

  if (!body.confirm_sent) return badRequest('confirm_sent is required — only record a message that actually went out');

  /* WHICH MESSAGES A PERSON MAY SAY THEY SENT. Only a real send is recorded, and only when a person says so
   * (`confirm_sent`): opening Google Voice or copying the words never gets here.
   *
   *   FOLLOW_UP_SENT / REVIEW_REQUEST_SENT / THANK_YOU_SENT   the day after, each once per delivery
   *   CUSTOMER_UPDATE_SENT   the running-late text, keyed by what the customer was told
   *
   * A FOLLOW-UP SEND IS KEYED BY THE ORDER (the queue's key). The stop is recorded too when it can be
   * found, so the per-stop reads that exist elsewhere agree. */
  const type = body.type || DAY_BEFORE_SENT;
  let routeStopId = body.route_stop_id || null;
  if (!routeStopId && (type === FOLLOW_UP_SENT || type === CUSTOMER_UPDATE_SENT)) {
    const s = await db.prepare(
      `SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE s.order_id = ? AND UPPER(s.status) <> 'CANCELED'
        ORDER BY s.updated_at DESC LIMIT 1`).bind(body.order_id).first().catch(() => null);
    routeStopId = (s && s.id) || null;
  }

  /* ONE SHARED QUEUE FOR BRAY AND LYLE (customer-messaging-1, day-after-1). A day-after message somebody
     already marked sent is not recorded twice, and the second person is told who sent it and when, so it is
     gone for both of them on server truth rather than on whichever phone refreshed last. */
  if (ONCE_PER_DELIVERY.has(type)) {
    const done = await db.prepare(
      `SELECT id, occurred_at, actor_id FROM communication_events
        WHERE order_id = ? AND type = ? AND status = 'SENT' ORDER BY occurred_at LIMIT 1`)
      .bind(body.order_id, type).first().catch(() => null);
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

  /* A THANK-YOU FOR A MATCHED REVIEW IS THE REVIEW'S THANK-YOU TOO (day-after-1). review_thankyous is the
     one-per-review guard the reviews screen reads; recording it here keeps the two from ever disagreeing, and
     closes the review's own obligation so nothing else asks for the same text. */
  if (type === THANK_YOU_SENT) {
    const m = await db.prepare(
      `SELECT m.review_event_id, o.customer_name, o.phone FROM review_matches m
         JOIN orders o ON o.id = m.order_id
        WHERE m.order_id = ? AND m.status IN ('MATCHED', 'CONFIRMED')
          AND NOT EXISTS (SELECT 1 FROM review_thankyous t WHERE t.review_event_id = m.review_event_id)
        LIMIT 1`).bind(body.order_id).first().catch(() => null);
    if (m) {
      const tid = newId('rtk');
      await db.prepare(
        `INSERT INTO review_thankyous (id, review_event_id, order_id, customer_name, phone, body_text, channel, status, sent_at, sent_by)
         VALUES (?, ?, ?, ?, ?, ?, 'SMS', 'SENT', ?, ?)`
      ).bind(tid, m.review_event_id, body.order_id, m.customer_name, m.phone, body.body_text || null, nowIso(),
        (actor && actor.identity) || 'operator').run().catch(() => null);
      await discharge(db, { type: 'THANK_REVIEWER', entityType: 'review_event', entityId: m.review_event_id,
        by: (actor && actor.identity) || 'operator', evidence: tid }).catch(() => null);
    }
  }
  /* STEP 3 RODE ON THE THANK-YOU (referral-followup-1): once per delivery, like every day-after send. */
  let referral = null;
  if (type === THANK_YOU_SENT && isReferralAsk(body)) {
    const had = await db.prepare(
      `SELECT id FROM communication_events WHERE order_id = ? AND type = ? AND status = 'SENT' LIMIT 1`)
      .bind(body.order_id, REFERRAL_ASK_SENT).first().catch(() => null);
    if (!had) {
      /* Channel NONE: the text itself is the THANK_YOU_SENT row above, so Texts already sent shows it once. */
      referral = await recordCommunication(db, { orderId: body.order_id, routeStopId, type: REFERRAL_ASK_SENT,
        channel: 'NONE', bodyText: null, actorId: (actor && actor.identity) || 'operator' });
    }
  }
  return ok({ recorded: rec, type, referral_ask: referral, message_sent_by_hsf: false });
});

/* The business day an action counts from: today in Georgia, or the test clock where test controls are on
   (production never has them, so there the date in the body is ignored). */
function asOfFor(context, body) {
  const a = body && body.as_of;
  return a && testControlsEnabled(context.env) && /^\d{4}-\d{2}-\d{2}$/.test(String(a)) ? a : businessToday();
}
