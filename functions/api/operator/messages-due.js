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
     POST { order_id, type, body_text }  → record that it was actually sent
          optional: occurred_at (when it was really sent; never future, never before the approval)
          day-before kinds: the window stored is the one IN body_text, or, when the text states
          none, range_start_min/range_end_min with range_confirmed: true (see sent-window.mjs) */

import { quietOptions } from '../../_lib/quiet-hours.mjs';
import { handler, ok, badRequest, notFound, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { nowIso } from '../../_lib/db.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { recordCommunication, ACK_SENT, DAY_BEFORE_SENT, DAY_BEFORE_UPDATE_SENT } from '../../_lib/comms.mjs';
import { materialChanges } from '../../_lib/day-before.mjs';
import { businessLocalTime } from '../../_lib/acknowledgment.mjs';
import { recordAckAndFee } from '../../_lib/fee-quote-record.mjs';
import { customerMessagesDue, commsSettings } from '../../_lib/messages.mjs';
import { businessToday, businessDayRange } from '../../_lib/business-date.mjs';
import { sentWindowToStore } from '../../_lib/sent-window.mjs';
import { properFirstName } from '../../_lib/customer-name.mjs';
import { splitPartner } from '../../_lib/split-trips.mjs';
import { orderOrigins } from '../../_lib/order-origin.mjs';
import { moneyQueue } from '../../_lib/message-queue.mjs';
import { MONEY_SENT_TYPES, kindOfSentType, isDailyKind } from '../../_lib/money-texts.mjs';
import { withoutEmDash } from '../../_lib/customer-name.mjs';
import { SENIOR_REMAINING_SENT } from '../../_lib/senior-remaining.mjs';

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

  /* THE DAY AFTER IS NOT HERE (day-after-1). The check-in, the review request and the thank-you are one
     queue keyed on the delivery (customer-follow-up.mjs, read by /api/operator/messages), recorded through
     /api/operator/comms. This list is the acknowledgments and day-before texts only. */

  /* WHERE EACH ORDER TO ANSWER CAME FROM, AND WHEN (operator-parity-1): "Came in from the website · Mon 10/19 11:18 AM". */
  const acks = due.filter((d) => d.kind === 'ACKNOWLEDGMENT' && d.order_id);
  if (acks.length) {
    const origins = await orderOrigins(db, acks.map((d) => d.order_id)).catch(() => new Map());
    for (const d of acks) {
      const o = origins.get(d.order_id);
      if (o) d.came_from = { source: o.source, words: o.words, at: o.at, at_words: o.at_words, line: o.line };
    }
  }

  const rank = { OVERDUE: 0, 'DUE NOW': 1, 'DUE TODAY': 2 };
  due.sort((a, b) => (rank[a.due_status] ?? 9) - (rank[b.due_status] ?? 9));

  /* MONEY TEXTS (money-texts-1): unpaid after delivery, the reminder, a balance due, the thank-you once paid, and the
     review link. Their own list, so every screen that runs `due` (the day-before run, orders to answer) is unchanged;
     Customer messages and Still owed show them. I SENT IT for one is a POST here with its *_SENT type. */
  const mq = await moneyQueue(db, actor, { today, ...quietOptions(context.env, context.request) }).catch(() => ({ items: [], money: { totals: null } }));

  return ok({
    generated_at: new Date().toISOString(),
    settings: cfg,
    due,
    due_count: due.length,
    overdue_count: due.filter((d) => d.due_status === 'OVERDUE').length,
    money_due: mq.items.filter((i) => i.status !== 'SUPPRESSED'),
    money_totals: (mq.money && mq.money.totals) || null,
    sent_today: sentToday.map((c) => ({
      order_id: c.order_id, customer_first_name: properFirstName(c.customer_name) || 'there',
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

  /* A SENIOR "WHAT IS LEFT" TEXT WAS SENT (senior-remaining-1). Once per delivery (the delivery's own order): a second
     tap, or the other owner's, reads as already recorded. */
  if (type === SENIOR_REMAINING_SENT) {
    const order = await db.prepare(`SELECT id FROM orders WHERE id = ?`).bind(orderId).first();
    if (!order) return notFound('No such order');
    const key = 'senior-remaining:' + orderId;
    let rec;
    try {
      rec = await recordCommunication(db, {
        orderId, routeStopId: null, type, channel: body.channel || 'SMS',
        bodyText: withoutEmDash(String(body.body_text || '').trim()) || null, actorType: 'OPERATOR', actorId: actor.identity,
        idempotencyKey: key
      });
    } catch (e) {
      const seen = await db.prepare(`SELECT id, occurred_at FROM communication_events WHERE idempotency_key = ?`)
        .bind(key).first().catch(() => null);
      if (!seen) throw e;
      rec = { id: seen.id, occurred_at: seen.occurred_at, already: true };
    }
    if (rec.already) {
      const prior = await db.prepare(`SELECT actor_id FROM communication_events WHERE id = ?`).bind(rec.id).first().catch(() => null);
      return ok({ recorded: false, already: true, communication_id: rec.id, type, occurred_at: rec.occurred_at, by: prior ? prior.actor_id : null });
    }
    return ok({ recorded: true, communication_id: rec.id, type, occurred_at: rec.occurred_at, by: actor.identity });
  }

  /* A MONEY TEXT WAS SENT (money-texts-1). Once per delivery for the first text, the balance, the thank-you and the
     review link; a reminder once per business day. A second tap, or the other owner's, reads as already recorded. */
  if (MONEY_SENT_TYPES.includes(type)) {
    const order = await db.prepare(`SELECT id FROM orders WHERE id = ?`).bind(orderId).first();
    if (!order) return notFound('No such order');
    const text = withoutEmDash(String(body.body_text || '').trim());
    const kind = kindOfSentType(type);
    const revenueId = String(body.revenue_id || '').trim();
    const key = 'money:' + type + ':' + (revenueId || orderId) +
      (isDailyKind(kind) ? ':' + businessToday() : '');
    let rec;
    try {
      rec = await recordCommunication(db, {
        orderId, routeStopId: body.route_stop_id || null, type, channel: body.channel || 'SMS',
        bodyText: text || null, actorType: 'OPERATOR', actorId: actor.identity, idempotencyKey: key
      });
    } catch (e) {
      /* Two taps at once: the unique key let one in; the other is the same send. */
      const seen = await db.prepare(`SELECT id, occurred_at FROM communication_events WHERE idempotency_key = ?`)
        .bind(key).first().catch(() => null);
      if (!seen) throw e;
      rec = { id: seen.id, occurred_at: seen.occurred_at, already: true };
    }
    if (rec.already) {
      const prior = await db.prepare(`SELECT actor_id, occurred_at FROM communication_events WHERE id = ?`)
        .bind(rec.id).first().catch(() => null);
      return ok({ recorded: false, already: true, communication_id: rec.id, type,
        occurred_at: rec.occurred_at, by: prior ? prior.actor_id : null });
    }
    return ok({ recorded: true, communication_id: rec.id, type, occurred_at: rec.occurred_at, by: actor.identity });
  }
  if (type !== ACK_SENT && type !== DAY_BEFORE_SENT && type !== DAY_BEFORE_UPDATE_SENT) {
    return badRequest('type must be ' + ACK_SENT + ', ' + DAY_BEFORE_SENT + ' or ' +
      DAY_BEFORE_UPDATE_SENT);
  }

  const order = await db.prepare(`SELECT id, customer_name, created_at FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');

  const handled = body.action === 'ALREADY_HANDLED';

  /* WHEN IT WAS ACTUALLY SENT (FIELD RELIABILITY SPRINT 1). Optional; defaults to now. A person
     who sent the Friday text at 5:10 and taps I SENT IT at 6:40 can say 5:10. Bounded so it can
     never claim the impossible: not in the future (two minutes of phone-clock skew allowed), and
     not before the order existed. The day-before kinds are further bounded below by the route's
     approval and by the last thing the customer was told. The acknowledgment keeps its own
     service and is always "now". */
  let sentAt = null;
  if (body.occurred_at !== undefined && body.occurred_at !== null && body.occurred_at !== '') {
    const t = Date.parse(String(body.occurred_at));
    if (!Number.isFinite(t)) return badRequest('occurred_at is not a time', { occurred_at_invalid: true });
    if (t > Date.now() + 2 * 60 * 1000) {
      return badRequest('That time is in the future. Say when the text actually went.',
        { occurred_at_invalid: true });
    }
    if (order.created_at && t < Date.parse(order.created_at)) {
      return badRequest('That time is before this order existed.', { occurred_at_invalid: true });
    }
    sentAt = new Date(t).toISOString();
  }

  /* ACKNOWLEDGMENTS GO THROUGH THE ONE DOMAIN SERVICE.

     This endpoint used to implement its own rule — idempotent per order per
     type per UTC DAY — while the orders endpoint implemented a different one.
     Receiving an order happens once, so "again tomorrow" was never a sensible
     boundary; and because it was UTC, tomorrow began at 8pm local. Both screens
     now share one implementation and one idempotency key. */
  if (type === ACK_SENT) {
    const { rec, fee } = await recordAckAndFee(context, db, actor, {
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
    if (rec.no_package) return badRequest(rec.error, { no_package: true });
    return ok({
      recorded: !!rec.recorded, already: !!rec.already, raced: !!rec.raced,
      communication_id: rec.communication_id, type,
      /* The long-distance fee recorded as texted by this confirmation (null for a plain one). */
      fee_quote: fee,
      already_handled: handled,
      occurred_at: rec.sent_at, by: rec.sent_by,
      sent_display: rec.sent_at
        ? 'SENT ' + businessLocalTime(rec.sent_at) + ' BY ' + (rec.sent_by || 'operator')
        : null
    });
  }

  /* ---- THE PROMISE ACTUALLY SENT IS THE PROMISE STORED (FIELD RELIABILITY SPRINT 1) ----

     A day-before text states a window, and everything downstream (a later replan, day-of promise
     risk) is judged against the window STORED here. Three rules make that the window the
     customer actually read:

       1. SENT ONCE FOR THIS DELIVERY IS SENT. A second I SENT IT for the same stop's first
          message (a stale tab, a card opened on Thursday and again on Friday) is reported as
          already recorded and writes no snapshot. Otherwise it would become the "latest
          snapshot per stop" and could replace a wider window the customer really has with a
          narrower one that was only ever generated.
       2. THE WINDOW COMES FROM THE FINAL TEXT. The Operator can edit the words; whatever window
          is in them when they tap I SENT IT is the one stored. The range the card generated is
          never stored silently.
       3. WHEN THE TEXT STATES NO WINDOW, THE OPERATOR SAYS WHICH. The request must carry
          range_confirmed with the window they gave; otherwise nothing is recorded and the sheet
          asks. */
  const promiseStopId = String(body.route_stop_id || '').trim();
  const isPromise = type === DAY_BEFORE_SENT || type === DAY_BEFORE_UPDATE_SENT;

  if (type === DAY_BEFORE_SENT && promiseStopId) {
    const first = await db.prepare(
      `SELECT id, occurred_at, actor_id FROM communication_events
        WHERE route_stop_id = ? AND type = ? AND status = 'SENT'
        ORDER BY occurred_at ASC LIMIT 1`
    ).bind(promiseStopId, DAY_BEFORE_SENT).first();
    if (first) {
      return ok({ recorded: false, already: true, communication_id: first.id, type,
        occurred_at: first.occurred_at, by: first.actor_id,
        says: 'This customer\u2019s day-before text is already recorded. What they were told then ' +
              'still stands; if the plan changed, send the update instead.' });
    }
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
  /* A CANCEL NOTICE (owner C1, 2026-10-09): the delivery is off the route, so the text states no time and
     there is no window to record. It is recorded as a sent update with no snapshot; the card closes
     because an update was recorded after the last thing the customer was told. */
  let cancelNotice = false;
  if (type === DAY_BEFORE_UPDATE_SENT) {
    const stopId = String(body.route_stop_id || '').trim();
    if (!stopId) return badRequest('route_stop_id is required for a customer update');

    /* THE LATEST THING THEY WERE TOLD, per ORDER: a delivery that changed driver has a new stop id and
       the same customer belief. */
    const last = await db.prepare(
      `SELECT * FROM customer_message_snapshots
        WHERE order_id = ? ORDER BY sent_at DESC LIMIT 1`
    ).bind(orderId).first();
    const nowRow = await db.prepare(
      `SELECT s.planned_arrival_min, o.time_commitment, s.status AS stop_status, o.order_status,
              r.route_date, r.driver_id, d.display_name AS driver_name
         FROM route_stops s
         JOIN routes r ON r.id = s.route_id
         JOIN orders o ON o.id = s.order_id
         LEFT JOIN drivers d ON d.id = r.driver_id
        WHERE s.id = ?`
    ).bind(stopId).first();

    const orderRow = await db.prepare(`SELECT order_status FROM orders WHERE id = ?`).bind(orderId).first();
    const orderGone = orderRow && ['CANCELED', 'CANCELLED'].includes(String(orderRow.order_status || '').toUpperCase());
    cancelNotice = !handled && (!nowRow || orderGone ||
      ['CANCELED', 'REMOVED'].includes(String(nowRow.stop_status || '').toUpperCase()));
    if (cancelNotice && last) {
      const lastUpdate = await db.prepare(
        `SELECT MAX(occurred_at) AS at FROM communication_events
          WHERE order_id = ? AND type = ? AND status = 'SENT'`
      ).bind(orderId, DAY_BEFORE_UPDATE_SENT).first();
      if (lastUpdate && lastUpdate.at && Date.parse(lastUpdate.at) > Date.parse(last.sent_at)) {
        return ok({ recorded: false, already: true, type,
          says: 'This customer has already been told the delivery is off. Nothing has ' +
                'changed since, so there is nothing to send.' });
      }
    }

    if (last && nowRow && !cancelNotice) {
      const first = (n) => String(n || '').trim().split(/\s+/)[0] || null;
      const changes = materialChanges(
        { driver_id: last.driver_id, driver_first_name: last.driver_first_name,
          delivery_date: last.delivery_date, range_start_min: last.range_start_min,
          range_end_min: last.range_end_min, commitment: last.commitment },
        { driver_id: nowRow.driver_id, driver_first_name: first(nowRow.driver_name),
          delivery_date: nowRow.route_date,
          planned_arrival_min: nowRow.planned_arrival_min,
          commitment: nowRow.time_commitment, stop_status: nowRow.stop_status,
          order_status: nowRow.order_status }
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
  /* AN UPDATE IS NOT HELD TO ONE PER DAY (owner C1, 2026-10-09). Its own test above (nothing material has
     changed since the last thing they were told) is what makes a double tap harmless. This day-wide guard
     also swallowed a SECOND genuine change on the same Friday: the card stayed, the tap did nothing. It
     still applies to a call recorded as handled, which writes no snapshot to compare against. */
  if (already && (type !== DAY_BEFORE_UPDATE_SENT || handled)) {
    return ok({ recorded: false, already: true, communication_id: already.id, type });
  }

  /* THE WINDOW IS DECIDED LAST, after every "already told / already recorded" answer above, so a
     double tap is still reported as a duplicate rather than asked for a window. */
  let sentWindow = null;
  if (isPromise && promiseStopId && !cancelNotice) {
    sentWindow = sentWindowToStore({
      bodyText: handled ? body.note : body.body_text,
      confirmedStart: body.range_start_min, confirmedEnd: body.range_end_min,
      confirmed: body.range_confirmed === true
    });
    if (!sentWindow.source && !handled) {
      return badRequest(sentWindow.ambiguous
        ? 'The text gives two different times. Say which one you promised.'
        : 'The text has no time window HSF can read. Say which window you gave them.',
        { window_needed: true, windows: sentWindow.windows || null });
    }

    /* NOT BEFORE THE APPROVAL, NOT BEFORE WHAT THEY WERE ALREADY TOLD. A backdated update that
       claimed to precede the message it updates would sort under it, and the older window would
       read as the current promise. */
    if (sentAt) {
      const floor = await db.prepare(
        `SELECT r.approved_at,
                (SELECT MAX(m.sent_at) FROM customer_message_snapshots m
                  WHERE m.order_id = s.order_id) AS last_told_at
           FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`
      ).bind(promiseStopId).first().catch(() => null);
      if (floor && floor.approved_at && Date.parse(sentAt) < Date.parse(floor.approved_at)) {
        return badRequest('That time is before this route was approved. Say when the text actually went.',
          { occurred_at_invalid: true });
      }
      if (type === DAY_BEFORE_UPDATE_SENT && floor && floor.last_told_at &&
          Date.parse(sentAt) <= Date.parse(floor.last_told_at)) {
        return badRequest('That time is before the last message this customer was sent. ' +
          'An update goes after what it updates.', { occurred_at_invalid: true });
      }
    }
  }

  const rec = await recordCommunication(db, {
    orderId,
    routeStopId: cancelNotice ? null : (body.route_stop_id || null),
    type,
    channel: handled ? (body.channel || 'CALL') : (body.channel || 'SMS'),
    bodyText: handled
      ? 'Handled directly: ' + String(body.note || 'spoke with the customer')
      : (body.body_text || null),
    actorType: 'OPERATOR',
    actorId: actor.identity,
    occurredAt: sentAt
  });

  /* WHAT THE CUSTOMER WAS ACTUALLY TOLD, SNAPSHOTTED (5.0H.67).

     Only for the day-before message, because it is the only one that makes a
     statement about the future that a later replan can invalidate. An
     acknowledgment promises nothing; a check-in describes the past.

     Stored as facts rather than read back out of the prose later. Best-effort:
     a snapshot that fails to write must never make the Operator think their
     text did not send. The worst case is that a later change is not detected,
     which is exactly where this feature stood before the row existed. */
  /* No snapshot without a window: a phone call HSF knows nothing about must not become the
     "latest" promise and erase the window the customer was actually texted. */
  const writeSnapshot = async (communicationId, snapOrderId, stopId, occurredAt) => {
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
      ).bind(String(stopId)).first();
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
          communicationId, snapOrderId, String(stopId), snap.route_id, snap.version,
          snap.driver_id || null, first(snap.driver_name), snap.route_date,
          /* THE WINDOW THE CUSTOMER ACTUALLY READ (FIELD RELIABILITY SPRINT 1): read from the
             final text, or confirmed by the Operator when the text states none. Never the
             generated range on its own say-so. */
          sentWindow.start, sentWindow.end,
          snap.planned_arrival_min === null || snap.planned_arrival_min === undefined
            ? null : Number(snap.planned_arrival_min),
          snap.time_commitment || null,
          occurredAt, nowIso()
        ).run();
      }
    } catch (e) { /* the text was sent; the snapshot is a convenience */ }
  };
  if (isPromise && promiseStopId && sentWindow && sentWindow.source) {
    await writeSnapshot(rec.id, orderId, body.route_stop_id, rec.occurred_at);
  }

  /* ONE ORDER IN TWO TRUCKLOADS WAS ONE TEXT (day-before-style-1, split-trips.mjs). The day-before card for a two-trip
     order is on the paying trip and speaks for both, so recording it records the other trip too: the same words, the
     same window, its own stop. Only a partner that names this order back, on the same driver's approved route the same
     day, still pending and not yet told. Best-effort like the snapshot: the text was sent either way. */
  let companion = null;
  if (type === DAY_BEFORE_SENT && promiseStopId) {
    try {
      const me = await db.prepare(
        `SELECT id, amount_override_cents, amount_override_reason FROM orders WHERE id = ?`).bind(orderId).first();
      const partner = me ? await splitPartner(db, me) : null;
      const here = partner ? await db.prepare(
        `SELECT r.route_date, r.driver_id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`)
        .bind(promiseStopId).first() : null;
      const theirs = here && here.driver_id ? await db.prepare(
        `SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id
          WHERE s.order_id = ? AND r.route_date = ? AND r.driver_id = ? AND r.status = 'APPROVED'
            AND s.status = 'PENDING' AND r.practice_session_id IS NULL
          ORDER BY r.version DESC LIMIT 1`).bind(partner.id, here.route_date, here.driver_id).first() : null;
      const told = theirs ? await db.prepare(
        `SELECT id FROM communication_events WHERE route_stop_id = ? AND type = ? AND status = 'SENT' LIMIT 1`)
        .bind(theirs.id, DAY_BEFORE_SENT).first() : null;
      if (theirs && !told) {
        const rec2 = await recordCommunication(db, {
          orderId: partner.id, routeStopId: theirs.id, type,
          channel: handled ? (body.channel || 'CALL') : (body.channel || 'SMS'),
          bodyText: handled
            ? 'Handled directly: ' + String(body.note || 'spoke with the customer')
            : (body.body_text || null),
          actorType: 'OPERATOR', actorId: actor.identity, occurredAt: sentAt
        });
        if (sentWindow && sentWindow.source) await writeSnapshot(rec2.id, partner.id, theirs.id, rec2.occurred_at);
        companion = { order_id: partner.id, route_stop_id: theirs.id, communication_id: rec2.id };
      }
    } catch (e) { /* the paying trip's record stands; the other trip's card asks again */ }
  }

  return ok({
    recorded: true, communication_id: rec.id, type,
    /* The other trip of a two-trip order, recorded with this one (null otherwise). */
    companion,
    already_handled: handled,
    occurred_at: rec.occurred_at, by: actor.identity,
    /* What was stored as the promise, so the sheet can show it back. */
    window: sentWindow && sentWindow.source
      ? { start_min: sentWindow.start, end_min: sentWindow.end, source: sentWindow.source } : null
  });
});
