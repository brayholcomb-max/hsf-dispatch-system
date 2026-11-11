/* RECORDING THAT A FEE WAS TEXTED TO THE CUSTOMER, ONE WRITER (operator-release-b-3).

   There are two ways the customer is told a long-distance fee, and they must leave the same trace:

     the fee sheet        POST /api/operator/delivery-fee {action:'SENT'}   (the separate fee text)
     the confirmation     I SENT THIS TEXT on an order confirmation that carries the fee (owner 2026-10-12)

   Both call recordFeeQuoteSent(): one delivery_fee_quotes row (QUOTED, no outcome yet), the audit row, the
   obligation moved to "waiting on <name> about the fee", the feed re-synced. The "no answer" follow-up (24 h by
   default) and the planner gate read only that row and the order's distance_state, so after a confirmation that
   carried the fee they behave exactly as if the fee text had gone out. Nothing here accepts the fee: the customer's
   YES is recorded the way it always was (delivery-fee OUTCOME / ACCEPTED -> applyDistanceAnswer), and the planner
   still refuses the order until then (day-commit.mjs reads distance_state). */

import { newId, nowIso, audit } from './db.mjs';
import { readPolicy, recommendDeliveryFee } from './delivery-fee-policy.mjs';
import { offerFor, latestFeeQuote } from './delivery-fee-offer.mjs';
import { feeSaid, FEE_SENTENCE_RE } from './long-distance.mjs';
import { raiseDistanceObligations } from '../api/operator/distance.js';
import { eventsInBackground } from './operator-events.mjs';
import { recordAcknowledgment } from './acknowledgment.mjs';
import { ackContext } from './ack-context.mjs';

const subtotalOf = (o) => {
  if (o.amount_override_cents !== null && o.amount_override_cents !== undefined) return Number(o.amount_override_cents);
  return o.amount_due_cents === null || o.amount_due_cents === undefined ? null : Number(o.amount_due_cents);
};

/* The fee for a text: the policy's, or (the "Different fee" link) the one Bray typed with the reason. */
export function resolveFee(offer, dq, body, actor) {
  const rec = offer.rec;
  let trips = offer.trips, fee = rec.fee_cents, overridden = 0, reason = null, approvedBy = 'POLICY';
  const wantsTrips = body.trips !== undefined && body.trips !== null && body.trips !== '';
  const wantsFee = body.fee_cents !== undefined && body.fee_cents !== null && body.fee_cents !== '';
  if (wantsTrips) {
    const t = Math.round(Number(body.trips));
    if (!Number.isFinite(t) || t < 1 || t > 20) return { error: 'Trips must be a whole number from 1 to 20.' };
    if (t !== trips) {
      trips = t;
      fee = recommendDeliveryFee({ minutes: dq.road_minutes, miles: dq.road_miles, trips: t, policy: offer.policy }).fee_cents;
      overridden = 1;
    }
  }
  if (wantsFee) {
    const f = Math.round(Number(body.fee_cents));
    if (!Number.isFinite(f) || f < 0) return { error: 'The fee must be a whole number of cents.' };
    if (f !== fee) { fee = f; overridden = 1; }
  }
  if (overridden) {
    reason = String(body.reason || '').trim();
    if (!reason) return { error: 'Say why the fee is different from the policy.' };
    approvedBy = actor.identity;
  }
  return { trips, fee, overridden, reason, approvedBy };
}

/* Writes the QUOTED row. Returns { error } for a refusal (the caller says 400), { already:true, ... } when an
   open quote exists for this measurement (pressing I SENT IT twice is one quote), else { recorded:true, ... }. */
export async function recordFeeQuoteSent(context, db, { order, dq, actor, body = {}, via = 'FEE_SHEET' }) {
  if (!['AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED'].includes(order.distance_state)) {
    return { error: 'That order is not waiting on a long-distance fee.' };
  }
  const orderId = order.id;
  const last = await latestFeeQuote(db, orderId, dq.id);
  if (last && !last.outcome) {
    return { already: true, order_id: orderId, quote_id: last.id, quoted_fee_cents: last.quoted_fee_cents,
      expected_trips: last.expected_trips };
  }

  const policy = await readPolicy(db);
  const offer = await offerFor(db, order, dq, { livePolicy: policy });
  const rec = offer.rec;
  if (rec.free || rec.fee_cents === null) return { error: 'That drive is inside the included delivery area.' };

  const resolved = resolveFee(offer, dq, body, actor);
  if (resolved.error) return { error: resolved.error };
  const { trips, fee, overridden, reason, approvedBy } = resolved;

  const id = newId('dfq');
  const ts = nowIso();
  const subtotal = subtotalOf(order);
  const woodCost = Math.round((offer.je || 0) * offer.policy.wood_cost_cents_per_je);
  const stack = String(order.service || '').toUpperCase();
  const mode = stack === 'DUMPED' || stack === 'DUMP' ? 'DUMP' : (stack === 'STACKED' || stack === 'STACK' ? 'STACK' : null);
  const pkg = order.package || null;
  const items = await db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS q FROM order_items WHERE order_id = ?`)
    .bind(orderId).first().catch(() => null);
  const cost = recommendDeliveryFee({ minutes: dq.road_minutes, miles: dq.road_miles, trips, policy: offer.policy }).estimated_cost_cents;
  await db.prepare(
    `INSERT INTO delivery_fee_quotes
       (id, order_id, customer_id, distance_quote_id, quoted_at, quoted_by, one_way_minutes, road_miles,
        package, quantity, order_je, computed_trips, expected_trips, subtotal_cents, wood_cost_cents,
        estimated_cost_cents, policy_version, recommended_fee_cents, quoted_fee_cents, approved_by,
        overridden, override_reason, service_mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, orderId, order.customer_id || order.identity_id || null, dq.id, ts, actor.identity,
    Math.round(Number(dq.road_minutes)), dq.road_miles === null ? null : dq.road_miles, pkg,
    items && items.q ? Number(items.q) : null, offer.je, offer.trips, trips, subtotal, woodCost, cost,
    offer.policy.policy_version, rec.fee_cents, fee, approvedBy, overridden, reason, mode).run();
  await audit(db, { actorType: 'OPERATOR', actorId: actor.identity, action: 'DELIVERY_FEE_TEXT_SENT',
    entityType: 'order', entityId: orderId,
    after: { quote_id: id, quoted_fee_cents: fee, recommended_fee_cents: rec.fee_cents, trips,
      overridden: !!overridden, reason, via } });
  await raiseDistanceObligations(db);
  eventsInBackground(context, db);
  return { recorded: true, order_id: orderId, quote_id: id, quoted_fee_cents: fee,
    recommended_fee_cents: rec.fee_cents, expected_trips: trips, approved_by: approvedBy,
    overridden: !!overridden, state: 'QUOTED' };
}

/* Does the text that was actually sent state this fee? A fee quote is recorded as TEXTED only when it did: the
   text is the Operator's to edit, and a confirmation whose fee sentence was rewritten away told the customer
   nothing about money. (The fee is matched as a whole figure: "$35" does not match inside "$350".) */
export function textStatesFee(bodyText, feeCents) {
  const said = feeSaid(feeCents);
  const esc = said.replace(/[.$]/g, '\\$&');
  return new RegExp('(^|[^\\d.,$])' + esc + '(?![\\d,]|\\.\\d)').test(String(bodyText || ''));
}

/* THE ONE DOOR FOR "I SENT THIS TEXT" ON AN ORDER CONFIRMATION. Both /orders/:id/acknowledge and
   /messages-due call this instead of recordAcknowledgment, so the two screens cannot differ. After a confirmation
   that carried the fee is recorded, the fee is recorded as texted through recordFeeQuoteSent. If that second write
   fails the confirmation stays recorded (it was sent) and the separate fee card comes back by itself: the fee text
   is still owed, and the answer says so. */
export async function recordAckAndFee(context, db, actor, args) {
  /* THE FIRST TEXT TO A FAR ORDER IS THE FEE ONLY (OWNER 11/10, acknowledgment.mjs feeConfirmation): it carries no
     confirmation, so I SENT IT on it records the FEE as texted and NOT the confirmation. The order is then the fee
     flow's (ack-context HOLD) until the customer answers; once the fee is accepted or waived the plain confirmation is
     offered on Customer messages. A text rewritten so it no longer states the fee, or ALREADY HANDLED, is recorded as a
     confirmation, as before. */
  if (!args.alreadyHandled) {
    let order = null, ctx = null;
    try {
      order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(args.orderId).first();
      ctx = order ? await ackContext(db, order) : null;
    } catch { ctx = null; }
    /* The fee text tapped again after it was recorded (the order is now the fee flow's): the same fact twice, never a
       confirmation. */
    if (ctx && ctx.kind === 'HOLD' && ctx.reason === 'FEE_ALREADY_TEXTED' && FEE_SENTENCE_RE.test(String(args.bodyText || ''))) {
      return { rec: { recorded: false, already: true, fee_only: true, communication_id: null, sent_at: null, sent_by: null },
        fee: { recorded: false, already: true, state: 'QUOTED', confirmation_follows: true } };
    }
    if (ctx && ctx.kind === 'FEE' && textStatesFee(args.bodyText, ctx.fee_cents)) {
      const dq = await db.prepare(
        `SELECT * FROM order_distance_quotes WHERE order_id = ? ORDER BY quote_version DESC LIMIT 1`)
        .bind(args.orderId).first();
      const r = await recordFeeQuoteSent(context, db, { order, dq, actor, via: 'CONFIRMATION' });
      if (r.error) return { rec: { recorded: false, conflict: true, error: r.error }, fee: { recorded: false, reason: r.error } };
      /* The words that went, for the order sheet's "Texts already sent": a FEE_TEXT_SENT row, never an ACK_SENT. */
      if (r.recorded) {
        const at = nowIso();
        await db.prepare(
          `INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
           VALUES (?, ?, 'FEE_TEXT_SENT', 'SMS', ?, 'OPERATOR', ?, 'SENT', ?, ?)`
        ).bind(newId('com'), args.orderId, args.bodyText || null, args.actorId || (actor && actor.identity) || 'OPERATOR', at, at)
          .run().catch(() => null);
      }
      return {
        rec: { recorded: !!r.recorded, already: !!r.already, fee_only: true, communication_id: null,
          sent_at: nowIso(), sent_by: args.actorId || (actor && actor.identity) || null },
        fee: { recorded: !!r.recorded, already: !!r.already, quote_id: r.quote_id, quoted_fee_cents: r.quoted_fee_cents,
          state: 'QUOTED', confirmation_follows: true }
      };
    }
  }
  const rec = await recordAcknowledgment(db, args);
  const out = { rec, fee: null };
  if (!rec.recorded || args.alreadyHandled) return out;
  try {
    const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(args.orderId).first();
    const ctx = order ? await ackContext(db, order) : null;
    if (!ctx || ctx.kind !== 'FEE') return out;
    if (!textStatesFee(args.bodyText, ctx.fee_cents)) {
      out.fee = { recorded: false, reason: 'The text that was sent does not state the fee, so the fee is still to be texted.' };
      return out;
    }
    const dq = await db.prepare(
      `SELECT * FROM order_distance_quotes WHERE order_id = ? ORDER BY quote_version DESC LIMIT 1`)
      .bind(args.orderId).first();
    const r = await recordFeeQuoteSent(context, db, { order, dq, actor, via: 'CONFIRMATION' });
    out.fee = r.error ? { recorded: false, reason: r.error }
      : { recorded: !!r.recorded, already: !!r.already, quote_id: r.quote_id, quoted_fee_cents: r.quoted_fee_cents, state: 'QUOTED' };
  } catch (err) {
    out.fee = { recorded: false, reason: 'The confirmation was recorded, but the fee could not be recorded as texted (' +
      String((err && err.message) || err).slice(0, 120) + '). The fee text is still owed.' };
  }
  return out;
}
