/* /api/operator/delivery-fee
 *
 *   GET ?view=economics[&days=90|&season=2026]   the LONG-DISTANCE ECONOMICS view (read only)
 *   POST {action:'SENT',    order_id [, fee_cents, trips, reason]}
 *        records that the fee text was sent: one delivery_fee_quotes row, QUOTED.
 *        With no fee_cents or trips it is the POLICY recommendation (approved_by POLICY).
 *        A different fee or trip count is an override and needs a reason (the "Different fee" link).
 *   POST {action:'OUTCOME', order_id, outcome}  what the customer did, written once.
 *        ACCEPTED applies the quoted fee through the existing accept path (distance.js
 *        applyDistanceAnswer) exactly once. Nothing else here moves money.
 *
 * NOTHING IS SENT FROM HERE. The text is copied or opened in Messages by a person; this records that
 * they did. No fee lives in this table's money columns: the accepted fee is order_distance_quotes
 * and orders.distance_fee_cents, as it always was, and flows to the total, the plan, the Driver and
 * Money once through convergeChargeExpectation.
 */

import { handler, ok, badRequest, notFound, requireDb, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { feeQuoteText } from '../../_lib/long-distance.mjs';
import { orderPriceKnown } from '../../_lib/long-distance.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { readPolicy, recommendDeliveryFee } from '../../_lib/delivery-fee-policy.mjs';
import { economics } from '../../_lib/delivery-fee-economics.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { applyDistanceAnswer, raiseDistanceObligations, offerFor, latestFeeQuote }
  from './distance.js';

export const OUTCOMES = ['ACCEPTED', 'DECLINED_FEE', 'DECLINED_TOTAL', 'DECLINED_OTHER', 'NO_RESPONSE', 'CANCELLED_OTHER'];
/* The button on the card says NO ANSWER; the record says NO_RESPONSE. */
const ALIAS = { NO_ANSWER: 'NO_RESPONSE', SAID_YES: 'ACCEPTED', SAID_NO_FEE: 'DECLINED_FEE',
  SAID_NO_TOTAL: 'DECLINED_TOTAL', SAID_NO_OTHER: 'DECLINED_OTHER' };

const subtotalOf = (o) => {
  if (o.amount_override_cents !== null && o.amount_override_cents !== undefined) return Number(o.amount_override_cents);
  return o.amount_due_cents === null || o.amount_due_cents === undefined ? null : Number(o.amount_due_cents);
};

/* The fee for a text: the policy's, or (the "Different fee" link) the one Bray typed with the reason. */
function resolveFee(offer, dq, body, actor) {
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

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  if ((url.searchParams.get('view') || 'economics') !== 'economics') return badRequest('view must be economics');
  const policy = await readPolicy(db);
  const season = url.searchParams.get('season');
  const days = Math.min(3650, Math.max(1, Number(url.searchParams.get('days')) || 90));
  let from, to = null, label;
  if (season && /^\d{4}$/.test(season)) {
    from = season + '-01-01T00:00:00.000Z'; to = (Number(season) + 1) + '-01-01T00:00:00.000Z';
    label = 'Season ' + season;
  } else {
    from = new Date(Date.now() - days * 86400000).toISOString();
    label = 'Last ' + days + ' days';
  }
  const { results: rows = [] } = await db.prepare(
    `SELECT f.* FROM delivery_fee_quotes f JOIN orders o ON o.id = f.order_id
      WHERE f.quoted_at >= ? AND (? IS NULL OR f.quoted_at < ?) AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
      ORDER BY f.quoted_at`).bind(from, to, to).all();
  return ok({ window: label, from, ...economics(rows, policy),
    policy: { free_minutes: policy.free_minutes, policy_version: policy.policy_version } });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const action = String(body.action || '').toUpperCase();
  const orderId = String(body.order_id || '').trim();
  if (!orderId) return badRequest('order_id is required');
  const order = await db.prepare(
    `SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  if (!order) return notFound('No such order');
  const dq = await db.prepare(
    `SELECT * FROM order_distance_quotes WHERE order_id = ? ORDER BY quote_version DESC LIMIT 1`).bind(orderId).first();
  if (!dq || dq.road_minutes === null || dq.road_minutes === undefined) {
    return badRequest('That order has not been measured yet.');
  }
  const last = await latestFeeQuote(db, orderId, dq.id);

  /* ---------------------------------------------------------------- the text, for a different fee
     Nothing is written: this only drafts the words for the figure Bray typed, so the sheet can show
     them before anybody presses I SENT IT. */
  if (action === 'DRAFT') {
    const offer = await offerFor(db, order, dq);
    if (offer.rec.free || offer.rec.fee_cents === null) return badRequest('That drive is inside the included delivery area.');
    const resolved = resolveFee(offer, dq, body, actor);
    if (resolved.error) return badRequest(resolved.error);
    const sub = subtotalOf(order);
    const known = orderPriceKnown({ subtotalCents: sub, overrideCents: order.amount_override_cents });
    return ok({ order_id: orderId, fee_cents: resolved.fee, expected_trips: resolved.trips,
      overridden: !!resolved.overridden,
      fee_text: feeQuoteText({ feeCents: resolved.fee, totalCents: known && sub !== null ? sub + resolved.fee : null,
        customerName: order.customer_name, title: order.title, actor: actor && actor.identity }) });
  }

  /* ---------------------------------------------------------------- the text was sent */
  if (action === 'SENT') {
    if (!['AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED'].includes(order.distance_state)) {
      return badRequest('That order is not waiting on a long-distance fee.');
    }
    /* Pressing I SENT IT twice is one quote, not two. */
    if (last && !last.outcome) return ok({ order_id: orderId, quote_id: last.id, already: true,
      quoted_fee_cents: last.quoted_fee_cents, expected_trips: last.expected_trips });

    const policy = await readPolicy(db);
    const offer = await offerFor(db, order, dq, { livePolicy: policy });
    const rec = offer.rec;
    if (rec.free || rec.fee_cents === null) return badRequest('That drive is inside the included delivery area.');

    const resolved = resolveFee(offer, dq, body, actor);
    if (resolved.error) return badRequest(resolved.error);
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
      after: { quote_id: id, quoted_fee_cents: fee, recommended_fee_cents: rec.fee_cents, trips, overridden: !!overridden, reason } });
    await raiseDistanceObligations(db);
    eventsInBackground(context, db);
    return ok({ order_id: orderId, quote_id: id, quoted_fee_cents: fee, recommended_fee_cents: rec.fee_cents,
      expected_trips: trips, approved_by: approvedBy, overridden: !!overridden, state: 'QUOTED' });
  }

  /* ---------------------------------------------------------------- what the customer did */
  if (action === 'OUTCOME') {
    const raw = String(body.outcome || '').toUpperCase();
    const outcome = ALIAS[raw] || raw;
    if (!OUTCOMES.includes(outcome)) return badRequest('outcome must be one of ' + OUTCOMES.join(', '));
    if (!last) return badRequest('No fee text has been recorded for this order.');

    /* WRITTEN ONCE. A second answer does not edit the first; it leaves an audit row and changes nothing. */
    if (last.outcome) {
      if (last.outcome !== outcome) {
        await audit(db, { actorType: 'OPERATOR', actorId: actor.identity, action: 'DELIVERY_FEE_OUTCOME_CHANGE_REFUSED',
          entityType: 'order', entityId: orderId, before: { quote_id: last.id, outcome: last.outcome },
          after: { requested: outcome } });
      }
      return ok({ order_id: orderId, quote_id: last.id, outcome: last.outcome, unchanged: true });
    }

    const ts = nowIso();
    const claim = await db.prepare(
      `UPDATE delivery_fee_quotes SET outcome = ?, outcome_at = ?, outcome_by = ? WHERE id = ? AND outcome IS NULL`
    ).bind(outcome, ts, actor.identity, last.id).run();
    if (!(claim && claim.meta && claim.meta.changes)) {
      return ok({ order_id: orderId, quote_id: last.id, unchanged: true });
    }
    await audit(db, { actorType: 'OPERATOR', actorId: actor.identity, action: 'DELIVERY_FEE_OUTCOME',
      entityType: 'order', entityId: orderId,
      after: { quote_id: last.id, outcome, quoted_fee_cents: last.quoted_fee_cents } });

    let applied = null;
    if (outcome === 'ACCEPTED') {
      /* The existing accept path, with the fee that was QUOTED. The same figure as the recommendation
         is ACCEPTED; a changed one is recorded EDITED with the reason it was changed. */
      const current = dq;
      if (current.answered_at) {
        return ok({ order_id: orderId, quote_id: last.id, outcome, fee_cents: order.distance_fee_cents, already_applied: true });
      }
      const same = Number(current.proposed_fee_cents) === Number(last.quoted_fee_cents);
      try {
        applied = await applyDistanceAnswer(db, {
          order, current, answer: same ? 'ACCEPTED' : 'EDITED', fee: Number(last.quoted_fee_cents),
          note: same ? null : (last.override_reason || 'Fee quoted to the customer by the delivery fee policy'),
          actor });
      } catch (e) {
        await db.prepare(`UPDATE delivery_fee_quotes SET outcome = NULL, outcome_at = NULL, outcome_by = NULL WHERE id = ?`)
          .bind(last.id).run().catch(() => null);
        throw e;
      }
    } else {
      await raiseDistanceObligations(db);
    }
    eventsInBackground(context, db);
    return ok({ order_id: orderId, quote_id: last.id, outcome, ...(applied || {}) });
  }

  return badRequest('action must be SENT or OUTCOME');
});
