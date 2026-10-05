/* Customer communication — the operator's job #1.

   Two required moments:
     ACK_SENT        every WEBSITE order gets a real acknowledgment before HSF
                     treats it as customer-confirmed. A phone/text order whose
                     live conversation already confirmed the delivery does not
                     need a redundant second acknowledgment.
     DAY_BEFORE_SENT every scheduled delivery gets a day-before update. This is
                     one of HSF's strongest review and customer-service drivers.

   Both are append-only events. `order_status` is a projection of the events,
   never the other way round: an order cannot become ACKNOWLEDGED without a
   recorded send. */

import { newId, nowIso, audit } from './db.mjs';
import { businessToday, businessDayRange } from './business-date.mjs';
import { customerSalutation, greetingFor, LAST_NAME_NEEDED_WORDS } from './customer-name.mjs';

export const ACK_SENT = 'ACK_SENT';
export const DAY_BEFORE_SENT = 'DAY_BEFORE_SENT';
/* 5.0H.67 — a CORRECTION to a day-before message already sent. Its own type
   rather than a second DAY_BEFORE_SENT, because the two are different facts: one
   is "the customer has been told", the other is "what they were told changed and
   they have been told again". Reporting, idempotency and the obligation that
   closes on it all need to tell them apart. */
export const DAY_BEFORE_UPDATE_SENT = 'DAY_BEFORE_UPDATE_SENT';
/* P5A — the Google review ask, recorded only when a person says it actually went out (the comms
   endpoint requires `confirm_sent`). It is what makes ALREADY_ASKED true, so a customer is never
   asked twice. See _lib/review-request.mjs for why the ask itself is neutral. */
export const REVIEW_REQUEST_SENT = 'REVIEW_REQUEST_SENT';

/* THE RUNNING-LATE TEXT, ONCE IT HAS ACTUALLY GONE (CL1). The draft has existed since OCP1 and
   the only thing a screen could do with it was copy it, so HSF never knew whether a customer had
   been told. The row carries WHAT THEY WERE TOLD in its idempotency key — the risk level and the
   time quoted — because that, not a timestamp, is what decides whether they need telling again. */
export const CUSTOMER_UPDATE_SENT = 'CUSTOMER_UPDATE_SENT';


/* THE ACKNOWLEDGMENT COPY LIVES IN acknowledgment.mjs AND ONLY THERE.

   The wording that used to be here made four promises the moment an order
   arrived: it named a date, asked "Does Saturday work for you?", promised a
   text the day before, and promised an ETA from the driver. The owner rejected
   it in 5.0H.3 — an acknowledgment confirms RECEIPT, and every scheduling
   sentence in it was a commitment made before anyone had looked at the day.

   It is deleted rather than deprecated. A rejected message left importable is a
   rejected message that comes back. */
export { acknowledgmentText, ACK_SENT as ACKNOWLEDGMENT_TYPE } from './acknowledgment.mjs';

/* THE OLD /api/operator/comms DAY-BEFORE DRAFT. Kept for that endpoint's queue; addressed like
   every other customer text (Mr. + last name, customer-name.mjs), and null when the order has no
   last name, so the queue shows CUSTOMER LAST NAME NEEDED instead of guessing. */
export function dayBeforeText(order, opts = {}) {
  const who = customerSalutation(order.customer_name, { title: order.title });
  if (!who.ok) return null;
  const windowPhrase = opts.windowPhrase ||
    (order.time_window ? String(order.time_window).toLowerCase()
      : (order.time_commitment ? order.time_commitment : 'to be on our route'));
  return greetingFor(who) + ', this is High School Firewood. ' +
    'You’re still on our route for tomorrow. We currently expect ' + windowPhrase + '. ' +
    'Your driver will text you again with an ETA before heading your way. ' +
    'Please let us know tonight if anything has changed on your end.';
}

export async function recordCommunication(db, {
  orderId, routeStopId = null, type, channel = 'SMS', bodyText = null,
  actorType = 'OPERATOR', actorId = 'operator', status = 'SENT', idempotencyKey = null,
  occurredAt = null
}) {
  const id = newId('com');
  /* WHEN IT WAS SENT, NOT WHEN IT WAS RECORDED (FIELD RELIABILITY SPRINT 1). A text sent at 5:10
     and confirmed at 6:40 was sent at 5:10. The caller validates `occurredAt` (never in the future,
     never before the thing it is about); `created_at` stays the moment the row was written. */
  const created = nowIso();
  const ts = occurredAt || created;
  /* SAYING IT TWICE IS NOT SENDING IT TWICE (CL1). A caller that knows what makes this message
     unique passes that identity; the unique index on `idempotency_key` (0013) then makes a second
     tap a no-op rather than a second row, and the caller is told which happened. Rows written
     before that column existed carry NULL, and NULL never collides — old history stays as it is. */
  if (idempotencyKey) {
    const seen = await db.prepare(
      `SELECT id, occurred_at FROM communication_events WHERE idempotency_key = ? LIMIT 1`)
      .bind(idempotencyKey).first().catch(() => null);
    if (seen) return { id: seen.id, occurred_at: seen.occurred_at, already: true };
  }
  await db.prepare(
    `INSERT INTO communication_events
       (id, order_id, route_stop_id, type, channel, body_text, actor_type, actor_id, status,
        occurred_at, created_at, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, orderId, routeStopId, type, channel, bodyText, actorType, actorId, status, ts, created,
    idempotencyKey).run();

  /* ACKNOWLEDGED is a consequence of a real send, never a button on its own. */
  if (type === ACK_SENT && status === 'SENT' && orderId) {
    await db.prepare(
      `UPDATE orders SET order_status = 'ACKNOWLEDGED', updated_at = ?
        WHERE id = ? AND order_status = 'NEW'`
    ).bind(ts, orderId).run();
  }

  await audit(db, {
    actorType, actorId, action: 'COMM_' + type,
    entityType: 'order', entityId: orderId, after: { type, channel, status }
  });

  return { id, occurred_at: ts };
}

export async function hasCommunication(db, orderId, type) {
  const row = await db.prepare(
    `SELECT id FROM communication_events WHERE order_id = ? AND type = ? AND status = 'SENT' LIMIT 1`
  ).bind(orderId, type).first();
  return !!row;
}

/* The day-before queue: only tomorrow's scheduled deliveries that still need
   the update. Sending one removes it from the queue. */
export async function dayBeforeQueue(db, deliveryDate) {
  const { results = [] } = await db.prepare(
    `SELECT o.id AS order_id, o.customer_name, o.title, o.phone, o.address, o.package, o.service,
            o.time_window, o.time_commitment,
            s.id AS route_stop_id, s.stop_sequence,
            r.id AS route_id, r.route_date, r.status AS route_status,
            d.display_name AS driver_name,
            (SELECT COUNT(*) FROM communication_events c
              WHERE c.order_id = o.id AND c.type = ? AND c.status = 'SENT'
                AND c.occurred_at >= ? AND c.occurred_at < ?) AS already_sent
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status = 'APPROVED' AND s.status = 'PENDING'
      ORDER BY r.id, s.stop_sequence`
  ).bind(DAY_BEFORE_SENT, ...(() => { const w = businessDayRange(businessToday());
    return [w.startIso, w.endIso]; })(), deliveryDate).all();

  return results
    .filter((r) => !r.already_sent)
    .map((r) => {
      const text = dayBeforeText(r);
      return { ...r, suggested_text: text,
        blocked_reason: text ? null : LAST_NAME_NEEDED_WORDS, last_name_needed: !text };
    });
}
