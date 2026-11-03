/* THE OFFER ON A MEASURED ORDER, AS ONE MODULE (operator-release-b-3).

   Moved out of /api/operator/distance.js unchanged so the fee sheet, the confirmation text
   (acknowledgment.mjs) and the quote record all read the SAME figure through the SAME code. The
   confirmation text must never carry a second calculation of the fee; this is the one. distance.js
   re-exports every name here, so nothing that imported them from there changes. */
import { getActiveStandards } from './standards.mjs';
import { readItems } from './order-items.mjs';
import { readPolicy, normalizePolicy, orderJe, tripsForLines, recommendDeliveryFee } from './delivery-fee-policy.mjs';

/* HOW MANY TRUCK LOADS THIS ORDER IS, from its lines and the policy's trip capacity. Fails soft to
   one trip: a fee must never be withheld because a lookup failed. */
export async function tripsForOrder(db, order, policy) {
  try {
    const std = await getActiveStandards(db);
    const items = await readItems(db, order.id);
    const lines = items.length ? items
      : [{ package: order.package, quantity: 1, custom_pieces: order.custom_pieces }];
    const je = orderJe(lines, std);
    return { je, trips: tripsForLines(lines, std, policy.trip_capacity_je) };
  } catch { return { je: null, trips: 1 }; }
}

/* THE OFFER ON A MEASURED ORDER: what the policy recommends for the quote's own measured drive.
   A quote made under a policy keeps that policy (policy_json); a quote older than the policy
   object has no snapshot, was never told to a customer, and is read under the policy in force. */
export async function offerFor(db, order, dq, { livePolicy = null } = {}) {
  const policy = livePolicy || await readPolicy(db);
  let snap = null; try { snap = dq && dq.policy_json ? JSON.parse(dq.policy_json) : null; } catch { snap = null; }
  const used = snap ? normalizePolicy(snap) : policy;
  /* TRIPS FOLLOW THE ORDER AS IT IS NOW. The policy is the snapshot's, but an order edited after it was
     measured (a second Junior added) is a different number of loads, and the fee text must say so.
     The stored count is only the fallback when the lines cannot be read. */
  const t = await tripsForOrder(db, order, used);
  let trips = t.je !== null ? t.trips : (dq && dq.expected_trips ? Number(dq.expected_trips) : 1);
  let je = t.je !== null ? t.je : (dq && dq.order_je !== null && dq.order_je !== undefined ? Number(dq.order_je) : null);
  const rec = recommendDeliveryFee({ minutes: dq && dq.road_minutes, miles: dq && dq.road_miles, trips, policy: used });
  return { rec, policy: used, trips, je, legacy: !snap };
}

/* The newest fee quote put to the customer for THIS measurement of the address. A re-measure is a
   new measurement, so a text sent for the old one does not count as sent for the new one. */
export async function latestFeeQuote(db, orderId, distanceQuoteId) {
  return db.prepare(
    `SELECT * FROM delivery_fee_quotes WHERE order_id = ? AND distance_quote_id = ?
      ORDER BY quoted_at DESC, rowid DESC LIMIT 1`).bind(orderId, distanceQuoteId || '').first();
}
export async function openFeeQuote(db, orderId, distanceQuoteId) {
  const q = await latestFeeQuote(db, orderId, distanceQuoteId);
  return q && !q.outcome ? q : null;
}

/* A PRICE SET BY HAND CAN BE THE WHOLE BILL (operator-release-b-3, integration forecast S-10). Money authority records
   the kind of a hand-set price in `orders.pricing_treatment`: 'FINAL_TOTAL' means the override is what the customer pays,
   the long-distance fee already inside it; anything else (BASE_PRICE, an unclassified legacy override, no override) is the
   wood, and the fee goes on top. The fee text and the confirmation must never add the fee to a price that already has it. */
export function overrideIncludesFee(order) {
  const o = order || {};
  return String(o.pricing_treatment || '').toUpperCase().trim() === 'FINAL_TOTAL' &&
    o.amount_override_cents !== null && o.amount_override_cents !== undefined;
}

/* THE ONE TOTAL: the wood plus the fee, or, for a price set by hand as the final total, that price. Null when the wood
   has no price or there is no fee. */
export function totalWithFee(order, subtotal, fee) {
  if (fee === null || fee === undefined || subtotal === null || subtotal === undefined) return null;
  return overrideIncludesFee(order) ? Number(order.amount_override_cents) : Number(subtotal) + Number(fee);
}

/* THE FIGURES THE TEXT TO THE CUSTOMER CARRIES: the fee and the total. One rule, used by the fee sheet's
   draft (GET /api/operator/distance) and by the confirmation text: a fee text already put to the customer
   for this measurement keeps the quoted figure; otherwise it is the policy's recommendation. The total is
   the wood plus the fee (or the hand-set final total, which already has the fee), and exists only when the wood
   has a price. `order` is passed so a final total is recognised. */
export function feeTextFigures({ rec, sent = null, subtotal = null, priceKnown = false, order = null }) {
  const recFee = rec && rec.fee_cents !== null && rec.fee_cents !== undefined ? rec.fee_cents : null;
  const fee = sent ? Number(sent.quoted_fee_cents) : recFee;
  const total = priceKnown ? totalWithFee(order, subtotal, fee) : null;
  return { fee_cents: fee, total_cents: total, recommended_fee_cents: recFee, includes_fee: overrideIncludesFee(order) };
}

/* The wood's price the fee text is stated against. A price a person has set by hand NOW is the price the customer is
   told (the drive may have been measured before it was set). Otherwise the measurement's own snapshot (the price when
   the drive was measured), else the order as it is now. The fee sheet and the confirmation both read it here. */
export function quoteSubtotal(order, dq) {
  const o = order || {};
  if (o.amount_override_cents !== null && o.amount_override_cents !== undefined) return Number(o.amount_override_cents);
  if (dq && dq.subtotal_cents !== null && dq.subtotal_cents !== undefined) return Number(dq.subtotal_cents);
  return o.amount_due_cents === null || o.amount_due_cents === undefined ? null : Number(o.amount_due_cents);
}
