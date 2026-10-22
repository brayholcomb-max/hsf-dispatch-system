/* WHAT A SCREEN NEEDS TO PRINT AN ORDER'S CUSTOMER TOTAL (fee-total-display-1, Lyle 2026-10-22).
 *
 * The figure and its line are price-truth.mjs customerTotalView (customer amount = product + accepted fee). This
 * file only gathers what that pure function cannot read for itself:
 *
 *   pending fee   the figure a customer is being (or would be) asked, from the fee sheet's own rule
 *                 (delivery-fee-offer.mjs feeTextFigures: a fee already texted keeps the texted figure, otherwise
 *                 the policy's recommendation). Only for an order whose fee is not answered yet.
 *   label         the wood in words for the breakdown line ("Sophomore", "2× Junior").
 *
 * Read-only. Nothing here writes, and a failed lookup leaves the pending figure unknown, never invented. */
import { PRICE_ORDER_COLUMNS, PENDING_FEE_STATES } from './price-truth.mjs';
import { offerFor, latestFeeQuote, feeTextFigures } from './delivery-fee-offer.mjs';

const LEGACY = ['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR'];
const word = (p) => String(p || '').charAt(0).toUpperCase() + String(p || '').slice(1).toLowerCase();

/* "Sophomore" for one plain package, "2× Junior" / "1× Junior + 2× Freshman" otherwise, "wood" when unknown. */
export function woodLabel(items, pkg) {
  const lines = Array.isArray(items) ? items.filter((i) => i && i.package) : [];
  if (lines.length === 1 && Number(lines[0].quantity || 1) === 1 &&
      LEGACY.includes(String(lines[0].package).toUpperCase())) return word(lines[0].package);
  if (lines.length) {
    return lines.map((i) => Number(i.quantity || 1) + '× ' + word(i.package)).join(' + ');
  }
  return LEGACY.includes(String(pkg || '').toUpperCase()) ? word(pkg) : 'wood';
}

export async function pendingFeeCents(db, order) {
  if (!order || !PENDING_FEE_STATES.includes(String(order.distance_state || '').toUpperCase())) return null;
  try {
    const dq = await db.prepare(
      `SELECT id, road_minutes, road_miles, policy_json, expected_trips, order_je, proposed_fee_cents
         FROM order_distance_quotes WHERE order_id = ? ORDER BY quote_version DESC LIMIT 1`).bind(order.id).first();
    if (!dq || dq.road_minutes === null || dq.road_minutes === undefined) return null;
    const offer = await offerFor(db, order, dq);
    const last = await latestFeeQuote(db, order.id, dq.id);
    const sent = last && !last.outcome ? last : null;
    const fee = feeTextFigures({ rec: offer.rec, sent }).fee_cents;
    return fee === null || fee === undefined ? null : Number(fee);
  } catch { return null; }
}

/* Every order a plan names, read once: Map(order_id -> { order, label, pending_fee_cents }). */
export async function customerTotalInputs(db, orderIds) {
  const ids = [...new Set((orderIds || []).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    const [{ results: orders = [] }, { results: items = [] }] = await Promise.all([
      db.prepare(`SELECT o.id, o.package, o.custom_pieces, ${PRICE_ORDER_COLUMNS} FROM orders o WHERE o.id IN (${q})`)
        .bind(...slice).all(),
      db.prepare(`SELECT order_id, package, quantity, custom_pieces FROM order_items WHERE order_id IN (${q})
                   ORDER BY order_id, seq`).bind(...slice).all()
    ]);
    const byOrder = new Map();
    for (const it of items) {
      if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
      byOrder.get(it.order_id).push(it);
    }
    for (const o of orders) {
      out.set(o.id, { order: o, label: woodLabel(byOrder.get(o.id), o.package),
        pending_fee_cents: await pendingFeeCents(db, o) });
    }
  }
  return out;
}
