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
import { totalWithFee, quoteSubtotal } from '../../_lib/delivery-fee-offer.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { applyDistanceAnswer, raiseDistanceObligations, offerFor, latestFeeQuote }
  from './distance.js';
import { recordFeeQuoteSent, resolveFee } from '../../_lib/fee-quote-record.mjs';

/* DELIVERED_BEFORE_ANSWER (0101) is what closes a fee text on an order that was delivered before the customer answered; the system writes it
   (delivered-fee-settle.mjs) and the economics view keeps it out of every win/loss count. */
export const OUTCOMES = ['ACCEPTED', 'DECLINED_FEE', 'DECLINED_TOTAL', 'DECLINED_OTHER', 'NO_RESPONSE', 'CANCELLED_OTHER', 'DELIVERED_BEFORE_ANSWER'];
/* The button on the card says NO ANSWER; the record says NO_RESPONSE. */
const ALIAS = { NO_ANSWER: 'NO_RESPONSE', SAID_YES: 'ACCEPTED', SAID_NO_FEE: 'DECLINED_FEE',
  SAID_NO_TOTAL: 'DECLINED_TOTAL', SAID_NO_OTHER: 'DECLINED_OTHER' };

const subtotalOf = (o) => {
  if (o.amount_override_cents !== null && o.amount_override_cents !== undefined) return Number(o.amount_override_cents);
  return o.amount_due_cents === null || o.amount_due_cents === undefined ? null : Number(o.amount_due_cents);
};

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
      fee_text: feeQuoteText({ feeCents: resolved.fee, totalCents: known ? totalWithFee(order, quoteSubtotal(order, dq), resolved.fee) : null,
        minutes: dq.road_minutes, customerName: order.customer_name, title: order.title, actor: actor && actor.identity }) });
  }

  /* ---------------------------------------------------------------- the text was sent */
  if (action === 'SENT') {
    const r = await recordFeeQuoteSent(context, db, { order, dq, actor, body, via: 'FEE_SHEET' });
    if (r.error) return badRequest(r.error);
    if (r.already) return ok({ order_id: orderId, quote_id: r.quote_id, already: true,
      quoted_fee_cents: r.quoted_fee_cents, expected_trips: r.expected_trips });
    return ok({ order_id: orderId, quote_id: r.quote_id, quoted_fee_cents: r.quoted_fee_cents,
      recommended_fee_cents: r.recommended_fee_cents, expected_trips: r.expected_trips,
      approved_by: r.approved_by, overridden: r.overridden, state: 'QUOTED' });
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
