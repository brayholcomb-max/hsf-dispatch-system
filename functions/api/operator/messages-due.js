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

import { handler, ok, badRequest, notFound, readJson } from '../../_lib/http.mjs';
import { nowIso } from '../../_lib/db.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { recordCommunication, ACK_SENT, DAY_BEFORE_SENT } from '../../_lib/comms.mjs';
import { recordAcknowledgment, businessLocalTime } from '../../_lib/acknowledgment.mjs';
import { customerMessagesDue, commsSettings } from '../../_lib/messages.mjs';
import { businessToday, businessDayRange } from '../../_lib/business-date.mjs';

const firstName = (full) => String(full || '').trim().split(/\s+/)[0] || 'there';

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const cfg = await commsSettings(db);
  const today = businessToday();
  /* `occurred_at` is a UTC instant and `today` is a Georgia date, so they
     cannot be compared with SQLite's date(). Ask for the day's UTC window. */
  const dayWindow = businessDayRange(today);
  const due = await customerMessagesDue(db);

  /* ---- what has already gone out today, so it reads as finished ---- */
  const { results: sentToday = [] } = await db.prepare(
    `SELECT c.type, c.occurred_at, c.actor_id, o.customer_name, o.id AS order_id
       FROM communication_events c
       JOIN orders o ON o.id = c.order_id
      WHERE c.status = 'SENT' AND c.occurred_at >= ? AND c.occurred_at < ?
        AND c.type IN (?, ?)
      ORDER BY c.occurred_at DESC`
  ).bind(dayWindow.startIso, dayWindow.endIso, ACK_SENT, DAY_BEFORE_SENT).all();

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
  if (type !== ACK_SENT && type !== DAY_BEFORE_SENT) {
    return badRequest('type must be ' + ACK_SENT + ' or ' + DAY_BEFORE_SENT);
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

  /* Day-before updates keep the per-day rule, which is right for them: a
     delivery moved to next Saturday genuinely needs another one. */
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

  return ok({
    recorded: true, communication_id: rec.id, type,
    already_handled: handled,
    occurred_at: rec.occurred_at, by: actor.identity
  });
});
