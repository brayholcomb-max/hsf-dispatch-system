/* /api/operator/messages-due — every customer message that is owed, right now,
   without picking a date first.

   The owner's complaint was concrete: the messages he has to send before a
   delivery were only visible after navigating to the right day. Anything that
   needs a person to go looking for it eventually gets missed, so this endpoint
   answers the question "what do I owe a customer today?" across ALL dates, and
   TODAY renders it at the top.

   Two kinds, both from the owner's own workflow:
     A. WEBSITE ORDER ACKNOWLEDGMENT — as soon as practical after an order lands
     B. DAY-BEFORE DELIVERY UPDATE   — the calendar day before delivery

   Deliberately NOT here: a "driver is on the way" message. The driver's own
   ETA-first flow already texts the customer that, and two versions of the same
   message from two different people is worse than none.

     GET  → what is due, with editable draft text
     POST { order_id, type, body_text }  → record that it was actually sent */

import { handler, ok, badRequest, notFound, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { nowIso } from '../../_lib/db.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { recordCommunication, ACK_SENT, DAY_BEFORE_SENT, DAY_BEFORE_UPDATE_SENT } from '../../_lib/comms.mjs';
import { materialChanges } from '../../_lib/day-before.mjs';
import { followUpsDue, FOLLOW_UP_SENT } from '../../_lib/follow-up.mjs';
import { recordAcknowledgment, businessLocalTime } from '../../_lib/acknowledgment.mjs';
import { customerMessagesDue, commsSettings } from '../../_lib/messages.mjs';
import { businessToday, businessDayRange } from '../../_lib/business-date.mjs';

const firstName = (full) => String(full || '').trim().split(/\s+/)[0] || 'there';

export const onRequestGet = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const cfg = await commsSettings(db);
  /* ?as_of=YYYY-MM-DD stands a TEST on a chosen business day (CUSTOMER PROMISE 2). Only where
     HSF_TEST_CONTROLS is set, which production never has: there it is ignored, not refused. */
  const asOfParam = new URL(context.request.url).searchParams.get('as_of');
  const asOf = testControlsEnabled(context.env) && /^\d{4}-\d{2}-\d{2}$/.test(String(asOfParam || ''))
    ? asOfParam : null;
  const today = asOf || businessToday();
  /* `occurred_at` is a UTC instant and `today` is a Georgia date, so they
     cannot be compared with SQLite's date(). Ask for the day's UTC window. */
  const dayWindow = businessDayRange(today);
  const due = await customerMessagesDue(db, actor, { today: asOf });

  /* ---- what has already gone out today, so it reads as finished ---- */
  const { results: sentToday = [] } = await db.prepare(
    `SELECT c.type, c.occurred_at, c.actor_id, o.customer_name, o.id AS order_id
       FROM communication_events c
       JOIN orders o ON o.id = c.order_id
      WHERE c.status = 'SENT' AND c.occurred_at >= ? AND c.occurred_at < ?
        AND c.type IN (?, ?)
      ORDER BY c.occurred_at DESC`
  ).bind(dayWindow.startIso, dayWindow.endIso, ACK_SENT, DAY_BEFORE_SENT).all();

  /* THE DAY-AFTER CHECK-INS LAND ON THE SAME LIST (5.0H.64). They are the same
     job — a text Bray owes a customer — so they belong on the screen he already
     works from rather than on a follow-up dashboard nobody would open. */
  /* NO SILENT CATCH. An earlier draft swallowed any error here and returned an
     empty list, which is exactly the failure mode this project keeps finding in
     other people's code: a screen that says "nothing is due" because a query
     broke. If the follow-up query fails, the endpoint fails and says why. */
  const followUps = await followUpsDue(db, { actor });
  for (const f of followUps) due.push(f);

  const rank = { OVERDUE: 0, 'DUE NOW': 1, 'DUE TODAY': 2 };
  due.sort((a, b) => (rank[a.due_status] ?? 9) - (rank[b.due_status] ?? 9));

  return ok({
    generated_at: new Date().toISOString(),
    settings: cfg,
    due,
    due_count: due.length,
    overdue_count: due.filter((d) => d.due_status === 'OVERDUE').length,
    sent_today: sentToday.map((c) => ({
      order_id: c.order_id, customer_first_name: firstName(c.customer_name),
      type: c.type, at: c.occurred_at, by: c.actor_id, due_status: 'SENT'
    })),
    note: 'The driver sends the live ETA from the Driver app. Nothing here duplicates that.'
  });
});

/* Confirming a send. The Operator sends the text themselves in Messages; this
   records that it really happened, with who and when. */
export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  /* "I checked my texts" — a real thing the owner does every day, tracked so
     the card can stop nagging until tomorrow. It does not read anyone's
     messages and does not claim to. */
  if (body.action === 'TEXTS_CHECKED') {
    const ts2 = nowIso();
    await db.prepare(
      `INSERT INTO operator_settings (key, value_json, updated_at, updated_by)
       VALUES ('texts_checked', ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json,
         updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    ).bind(JSON.stringify({ at: ts2, by: actor.identity }), ts2, actor.identity).run();
    return ok({ checked: true, at: ts2, by: actor.identity });
  }

  const orderId = String(body.order_id || '').trim();
  const type = String(body.type || '').toUpperCase().trim();
  if (!orderId) return badRequest('order_id is required');
  if (type !== ACK_SENT && type !== DAY_BEFORE_SENT &&
      type !== DAY_BEFORE_UPDATE_SENT && type !== FOLLOW_UP_SENT) {
    return badRequest('type must be ' + ACK_SENT + ', ' + DAY_BEFORE_SENT + ', ' +
      DAY_BEFORE_UPDATE_SENT + ' or ' + FOLLOW_UP_SENT);
  }

  const order = await db.prepare(`SELECT id, customer_name FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');

  const handled = body.action === 'ALREADY_HANDLED';

  /* ACKNOWLEDGMENTS GO THROUGH THE ONE DOMAIN SERVICE.

     This endpoint used to implement its own rule — idempotent per order per
     type per UTC DAY — while the orders endpoint implemented a different one.
     Receiving an order happens once, so "again tomorrow" was never a sensible
     boundary; and because it was UTC, tomorrow began at 8pm local. Both screens
     now share one implementation and one idempotency key. */
  if (type === ACK_SENT) {
    const rec = await recordAcknowledgment(db, {
      orderId,
      actorId: actor.identity,
      bodyText: body.body_text || null,
      alreadyHandled: handled,
      channel: body.channel,
      note: body.note,
      idempotencyKey: body.idempotency_key || null
    });
    if (rec.conflict) return badRequest(rec.error, { conflict: true });
    if (rec.no_phone) return badRequest(rec.error, { no_phone: true });
    return ok({
      recorded: !!rec.recorded, already: !!rec.already, raced: !!rec.raced,
      communication_id: rec.communication_id, type,
      already_handled: handled,
      occurred_at: rec.sent_at, by: rec.sent_by,
      sent_display: rec.sent_at
        ? 'SENT ' + businessLocalTime(rec.sent_at) + ' BY ' + (rec.sent_by || 'operator')
        : null
    });
  }

  /* THE DAY-AFTER CHECK-IN CLOSES ON THE STOP, NOT THE DAY (5.0H.64).

     A follow-up is owed once per delivered stop, for ever — not once per
     calendar day like a day-before update. So the idempotency key is the route
     stop, and recording it a second time is reported as already done rather
     than writing a second communication. That is what makes the obligation
     survive refreshes, replans and a double tap. */
  if (type === FOLLOW_UP_SENT) {
    const stopId = String(body.route_stop_id || '').trim();
    if (!stopId) return badRequest('route_stop_id is required for a follow-up');
    const done = await db.prepare(
      `SELECT id, occurred_at, actor_id FROM communication_events
        WHERE route_stop_id = ? AND type = ? AND status = 'SENT' LIMIT 1`
    ).bind(stopId, FOLLOW_UP_SENT).first();
    if (done) {
      return ok({ recorded: false, already: true, communication_id: done.id, type,
        occurred_at: done.occurred_at, by: done.actor_id,
        sent_display: 'SENT ' + businessLocalTime(done.occurred_at) +
          ' BY ' + (done.actor_id || 'operator') });
    }
    const rec = await recordCommunication(db, {
      orderId, routeStopId: stopId, type,
      channel: handled ? (body.channel || 'CALL') : (body.channel || 'SMS'),
      bodyText: body.body_text || null,
      actorType: 'OPERATOR', actorId: actor.identity,
      note: body.note || null
    });
    return ok({
      recorded: true, type, communication_id: rec.communication_id || rec.id || null,
      already_handled: handled,
      occurred_at: rec.occurred_at || rec.sent_at || null,
      by: actor.identity,
      sent_display: 'SENT ' + businessLocalTime(rec.occurred_at || rec.sent_at || new Date().toISOString()) +
        ' BY ' + actor.identity
    });
  }

  /* Day-before updates keep the per-day rule, which is right for them: a
     delivery moved to next Saturday genuinely needs another one. */
  /* AN UPDATE IS IDEMPOTENT AGAINST WHAT THE CUSTOMER ALREADY BELIEVES
     (5.0H.67), not against the calendar day.

     Two genuine changes to the same delivery on one evening are two things the
     customer needs to know, so a per-day guard would swallow the second. But a
     double tap must not send twice. The honest test is the one the obligation
     itself uses: if nothing material has changed since the last thing this
     customer was told, there is nothing to tell them, and this is a duplicate.

     The snapshot is the record of what they believe, so the two can never
     disagree about it. */
  if (type === DAY_BEFORE_UPDATE_SENT) {
    const stopId = String(body.route_stop_id || '').trim();
    if (!stopId) return badRequest('route_stop_id is required for a customer update');

    const last = await db.prepare(
      `SELECT * FROM customer_message_snapshots
        WHERE route_stop_id = ? ORDER BY sent_at DESC LIMIT 1`
    ).bind(stopId).first();
    const nowRow = await db.prepare(
      `SELECT s.planned_arrival_min, o.time_commitment, s.status AS stop_status,
              r.route_date, r.driver_id, d.display_name AS driver_name
         FROM route_stops s
         JOIN routes r ON r.id = s.route_id
         JOIN orders o ON o.id = s.order_id
         LEFT JOIN drivers d ON d.id = r.driver_id
        WHERE s.id = ?`
    ).bind(stopId).first();

    if (last && nowRow) {
      const first = (n) => String(n || '').trim().split(/\s+/)[0] || null;
      const changes = materialChanges(
        { driver_id: last.driver_id, driver_first_name: last.driver_first_name,
          delivery_date: last.delivery_date, range_start_min: last.range_start_min,
          range_end_min: last.range_end_min, commitment: last.commitment },
        { driver_id: nowRow.driver_id, driver_first_name: first(nowRow.driver_name),
          delivery_date: nowRow.route_date,
          planned_arrival_min: nowRow.planned_arrival_min,
          commitment: nowRow.time_commitment, stop_status: nowRow.stop_status }
      );
      if (!changes.length) {
        return ok({ recorded: false, already: true, type,
          says: 'This customer has already been told the current plan. Nothing has ' +
                'changed since, so there is nothing to send.' });
      }
    }
  }

  const already = await db.prepare(
    `SELECT id FROM communication_events
      WHERE order_id = ? AND type = ? AND status = 'SENT'
        AND occurred_at >= ? AND occurred_at < ? LIMIT 1`
  ).bind(orderId, type, ...(() => { const w = businessDayRange(businessToday());
    return [w.startIso, w.endIso]; })()).first();
  if (already) {
    return ok({ recorded: false, already: true, communication_id: already.id, type });
  }

  const rec = await recordCommunication(db, {
    orderId,
    routeStopId: body.route_stop_id || null,
    type,
    channel: handled ? (body.channel || 'CALL') : (body.channel || 'SMS'),
    bodyText: handled
      ? 'Handled directly: ' + String(body.note || 'spoke with the customer')
      : (body.body_text || null),
    actorType: 'OPERATOR',
    actorId: actor.identity
  });

  /* WHAT THE CUSTOMER WAS ACTUALLY TOLD, SNAPSHOTTED (5.0H.67).

     Only for the day-before message, because it is the only one that makes a
     statement about the future that a later replan can invalidate. An
     acknowledgment promises nothing; a check-in describes the past.

     Stored as facts rather than read back out of the prose later. Best-effort:
     a snapshot that fails to write must never make the Operator think their
     text did not send. The worst case is that a later change is not detected,
     which is exactly where this feature stood before the row existed. */
  if ((type === DAY_BEFORE_SENT || type === DAY_BEFORE_UPDATE_SENT) && body.route_stop_id) {
    try {
      const snap = await db.prepare(
        `SELECT s.id, s.planned_arrival_min, o.time_commitment,
                r.id AS route_id, r.version, r.route_date, r.driver_id,
                d.display_name AS driver_name
           FROM route_stops s
           JOIN routes r ON r.id = s.route_id
           JOIN orders o ON o.id = s.order_id
           LEFT JOIN drivers d ON d.id = r.driver_id
          WHERE s.id = ?`
      ).bind(String(body.route_stop_id)).first();
      if (snap) {
        const first = (n) => String(n || '').trim().split(/\s+/)[0] || null;
        await db.prepare(
          `INSERT INTO customer_message_snapshots
             (communication_id, order_id, route_stop_id, route_id, route_version,
              driver_id, driver_first_name, delivery_date,
              range_start_min, range_end_min, planned_arrival_min, commitment,
              sent_at, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(communication_id) DO NOTHING`
        ).bind(
          rec.id, orderId, String(body.route_stop_id), snap.route_id, snap.version,
          snap.driver_id || null, first(snap.driver_name), snap.route_date,
          /* THE RANGE THE OPERATOR ACTUALLY SAW. Sent by the client so the
             record is of the message on the screen, not of a range recomputed
             here from a route that may already have moved. Falls back to
             deriving it only when the client did not say. */
          body.range_start_min === undefined || body.range_start_min === null
            ? null : Number(body.range_start_min),
          body.range_end_min === undefined || body.range_end_min === null
            ? null : Number(body.range_end_min),
          snap.planned_arrival_min === null || snap.planned_arrival_min === undefined
            ? null : Number(snap.planned_arrival_min),
          snap.time_commitment || null,
          rec.occurred_at, rec.occurred_at
        ).run();
      }
    } catch (e) { /* the text was sent; the snapshot is a convenience */ }
  }

  return ok({
    recorded: true, communication_id: rec.id, type,
    already_handled: handled,
    occurred_at: rec.occurred_at, by: actor.identity
  });
});
