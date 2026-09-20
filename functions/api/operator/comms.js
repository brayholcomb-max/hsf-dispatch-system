/* /api/operator/comms
     GET  ?date=YYYY-MM-DD          → the day-before queue for that delivery date
     GET  ?order_id=...             → one order's communication history
     GET  ?follow_ups=1             → deliveries owed a next-day check-in (P5A)
     POST { order_id, type, body_text, confirm_sent } → record a send
     POST { order_id, outcome }     → record what the customer said back (P5A)

   Day-before updates are required for every scheduled delivery, so the queue
   only lists stops that still need one and drops them the moment one is sent. */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { dayBeforeQueue, recordCommunication, DAY_BEFORE_SENT } from '../../_lib/comms.mjs';
import { followUpsDue, OUTCOMES } from '../../_lib/customer-follow-up.mjs';
import { newId } from '../../_lib/db.mjs';
import { businessToday, tomorrowOf } from '../../_lib/business-date.mjs';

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

  /* P5A — the day-after check-ins. Same endpoint because it is the same question the day-before
     queue answers, pointed the other way: which customers is somebody owed a message to. */
  if (url.searchParams.get('follow_ups')) {
    const today = url.searchParams.get('today') || businessToday();
    const due = await followUpsDue(db, { today });
    return ok({ today, follow_ups: due, count: due.length });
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
      /* IT BECOMES A PROBLEM, ON THE PROBLEMS SCREEN.
       *
       * The first version of this raised an ISSUE obligation instead, which read well and was
       * wrong: nothing in HSF can discharge one. It would have sat on TODAY for ever with no
       * button — which is precisely the complaint P1 was about, re-introduced by the code that
       * was supposed to have learned from it. `exceptions` is the mechanism that already has a
       * resolve path (/operator/problems), a severity, and a screen, so a problem a customer
       * reported goes where every other problem goes. */
      const o = await db.prepare(`SELECT customer_name FROM orders WHERE id = ?`)
        .bind(body.order_id).first().catch(() => null);
      const excId = newId('exc');
      await db.prepare(
        `INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message, resolved, created_at)
         VALUES (?, NULL, ?, 'WARN', 'CUSTOMER_REPORTED_PROBLEM', ?, 0, ?)`
      ).bind(excId, body.order_id,
        (o && o.customer_name ? o.customer_name : 'A customer') +
          ' reported a problem when they were checked in with after their delivery.' +
          (body.note ? ' They said: ' + String(body.note) : ''),
        rec.occurred_at).run().catch(() => null);
    }
    return ok({ recorded: rec, outcome: type });
  }

  if (!body.confirm_sent) return badRequest('confirm_sent is required — only record a message that actually went out');

  const rec = await recordCommunication(db, {
    orderId: body.order_id,
    routeStopId: body.route_stop_id || null,
    type: body.type || DAY_BEFORE_SENT,
    channel: body.channel || 'SMS',
    bodyText: body.body_text || null
  });
  return ok({ recorded: rec });
});
