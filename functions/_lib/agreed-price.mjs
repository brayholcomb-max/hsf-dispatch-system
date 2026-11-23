/* THE AGREED PRICE AT THE DOOR, ON THE SERVER (price-photo-1, owner Bray 2026-11-09; Sarah Lallingham 11/7).
 *
 * A counted CUSTOM stop was priced from the count alone: the payment check (driver/events.js PAYMENT) and the
 * repricing on DELIVERED / COMPLETE (CORRECTION:driver-custom-count) both called priceCountedCustom and handed the
 * result to customerAmountFor as the product, which replaces the order's amount_override_cents. Lambeth's $202 agreed
 * total became $253.72 at 140 pieces, exactly the pieces the $202 was agreed for.
 *
 * The rule is pricing.js agreedCountedCents (one implementation, the phone runs the same call):
 *   the agreed price for up to the pieces it was agreed for; past that, the agreed price plus what the extra pieces add
 *   on the standard curve; no agreed price, the count. What the agreed price covers is the order's own custom_pieces,
 *   read live (the order sheet says "140 pieces, $202"); a fill-my-space order's piece count is a planning estimate,
 *   never a quantity, so its agreed price covers the space whatever the count.
 *
 * HSF is told when the count and the agreement differ (one open item per stop, refreshed to the latest count, closed
 * when a later count agrees): AGREED_PRICE_EXTRA (WARN, more pieces than agreed: what was added) and
 * AGREED_PRICE_SHORT (INFO, fewer: the agreed price was kept). Nothing is blocked; the owner decides. */
import Pricing from '../../pricing.js';
import { priceCountedCustom } from './standards.mjs';

export const AGREED_PRICE_EXTRA = 'AGREED_PRICE_EXTRA';
export const AGREED_PRICE_SHORT = 'AGREED_PRICE_SHORT';

/* Columns a reader needs beside PRICE_ORDER_COLUMNS: what the agreement covered. */
export const AGREED_ORDER_COLUMNS = 'o.custom_pieces AS agreed_custom_pieces, o.fill_mode AS agreed_fill_mode';

const hasValue = (v) => v !== null && v !== undefined && v !== '';

/* The pieces an order's agreed price covers, or null (no agreement, or a fill-my-space order). */
export function agreedPiecesOf(order) {
  if (!order || !hasValue(order.amount_override_cents)) return null;
  const fill = order.agreed_fill_mode !== undefined ? order.agreed_fill_mode : order.fill_mode;
  if (String(fill || '').toUpperCase() === 'FILL_SPACE') return null;
  const raw = order.agreed_custom_pieces !== undefined ? order.agreed_custom_pieces : order.custom_pieces;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/* A COUNT PRICED AS CUSTOM (move-stop-1; Pagett, Sunday 11/22). An order that is CUSTOM in HSF, or a package the driver
   switched to Custom at the door: the phone says so on every payload that carries the count (custom_at_door) and
   prices that count by the curve, and HSF must price it the same way, or the books keep the old package price and the
   payment check opens a PAYMENT_MISMATCH the driver did not cause. */
export function countedAsCustom(row, p) {
  if (String((row && row.package) || '').toUpperCase() === 'CUSTOM') return true;
  return !!(p && p.custom_at_door === true);
}
/* A total typed for the PACKAGE is not an agreement for a custom count (the phone ignores it the same way,
   app.js stopAgreedAtCount); events.js prices the payment check and the repricing with this row, so a door switch is priced by the count alone. */
export function countRow(row, p) {
  if (String((row && row.package) || '').toUpperCase() === 'CUSTOM' || !(p && p.custom_at_door === true)) return row;
  return { ...row, amount_override_cents: null };
}

/* The product a final count at the door is worth: the agreed rule over priceCountedCustom (the service and wood said at
   the door, as before). `row` carries amount_override_cents + the AGREED_ORDER_COLUMNS; `payload` is the event's. */
export function countedProductAtDoor(std, row, payload) {
  const priceOf = (n) => priceCountedCustom(std, row.service, { ...payload, custom_pieces: n }, row.wood_type).amount_due_cents;
  const priced = priceCountedCustom(std, row.service, payload, row.wood_type);
  const rule = Pricing.agreedCountedCents(hasValue(row.amount_override_cents) ? Number(row.amount_override_cents) : null,
    agreedPiecesOf(row), Number(payload && payload.custom_pieces), priceOf);
  return { priced, rule, product_cents: rule.cents };
}

const dollars = (c) => '$' + (Math.round(Number(c) || 0) / 100).toFixed(2);

/* The sentence on the open item. Both figures, always. */
export function agreedPriceMessage(rule) {
  if (!rule || rule.basis === 'COUNT' || !rule.agreed_pieces) return null;
  if (rule.basis === 'AGREED_PLUS_EXTRA') {
    return 'Agreed ' + dollars(rule.agreed_cents) + ' for ' + rule.agreed_pieces + ' pieces; ' + rule.counted_pieces +
      ' delivered. The ' + rule.extra_pieces + ' extra pieces added ' + dollars(rule.extra_cents) + ', so the driver collected ' +
      dollars(rule.cents) + ' (the count alone would be ' + dollars(rule.count_cents) + '). Keep it, or correct the balance.';
  }
  if (rule.short_pieces > 0) {
    return 'Agreed ' + dollars(rule.agreed_cents) + ' for ' + rule.agreed_pieces + ' pieces; only ' + rule.counted_pieces +
      ' delivered. The driver collected the agreed ' + dollars(rule.agreed_cents) + ' (the count alone would be ' +
      dollars(rule.count_cents) + '). Keep it, or correct the balance.';
  }
  return null;
}

/* Statements for one final count, in the SAME batch as the repricing: one open item of the right kind per stop, its
   words refreshed; the other kind (and both when the count matches the agreement) closed with the reason. */
export function agreedPriceStatements(db, { stopId, orderId, rule, newId, ts }) {
  if (!rule || rule.basis === 'COUNT') return [];
  const message = agreedPriceMessage(rule);
  const type = rule.basis === 'AGREED_PLUS_EXTRA' ? AGREED_PRICE_EXTRA : (rule.short_pieces > 0 ? AGREED_PRICE_SHORT : null);
  const out = [];
  for (const t of [AGREED_PRICE_EXTRA, AGREED_PRICE_SHORT]) {
    if (t === type) continue;
    out.push(db.prepare(
      `UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = 'SYSTEM', resolution_note = ?
        WHERE route_stop_id = ? AND type = ? AND resolved = 0`
    ).bind(ts, 'The count was corrected to ' + rule.counted_pieces + ' pieces.', stopId, t));
  }
  if (!type) return out;
  out.push(db.prepare(`UPDATE exceptions SET message = ? WHERE route_stop_id = ? AND type = ? AND resolved = 0`)
    .bind(message, stopId, type));
  out.push(db.prepare(
    `INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message, resolved, created_at)
     SELECT ?, ?, ?, ?, ?, ?, 0, ?
      WHERE NOT EXISTS (SELECT 1 FROM exceptions WHERE route_stop_id = ? AND type = ? AND resolved = 0)`
  ).bind(newId('exc'), stopId, orderId || null, type === AGREED_PRICE_EXTRA ? 'WARN' : 'INFO', type, message, ts, stopId, type));
  return out;
}
