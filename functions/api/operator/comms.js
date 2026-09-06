/* /api/operator/comms
     GET  ?date=YYYY-MM-DD          → the day-before queue for that delivery date
     GET  ?order_id=...             → one order's communication history
     POST { order_id, type, body_text, confirm_sent } → record a send

   Day-before updates are required for every scheduled delivery, so the queue
   only lists stops that still need one and drops them the moment one is sent. */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { dayBeforeQueue, recordCommunication, DAY_BEFORE_SENT } from '../../_lib/comms.mjs';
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
