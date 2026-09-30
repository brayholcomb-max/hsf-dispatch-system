/* WHAT IS PHYSICALLY ON THE TRUCK (5.0H.80, kept; the decision workflow that
 * shipped beside it was removed on the owner's instruction on 2026-09-12).
 *
 * Two ideas, kept apart:
 *
 *   THE ENGINE'S ESTIMATE — junior-equivalents, which the optimizer needs and
 *   which it applies against the truck's canonical capacity without asking
 *   anybody. The canonical capacity is the planning authority; field evidence
 *   refines it through the truck's own evidence model, never through a per-day
 *   confirmation at dispatch.
 *
 *   THE PHYSICAL TRUTH — pieces of wood, which the person loading needs, and
 *   which the Operator screen leads with. "1× Custom" is not something anybody
 *   can carry; "220 pieces" is.
 */

import { isFillMySpace } from './order-items.mjs';

/* How many pieces this delivery is, from the item lines that are the authority
   for everything else HSF says about an order. Unknown stays null: a piece
   count nobody can derive is not printed as a zero. */
export function piecesFor(order, standards) {
  const counts = packageCounts(standards);
  const lines = Array.isArray(order && order.items) && order.items.length
    ? order.items
    : [{ package: order && order.package, quantity: 1,
         custom_pieces: order && order.custom_pieces }];
  let total = 0, known = false;
  for (const it of lines) {
    const key = String((it && it.package) || '').toUpperCase();
    const qty = Number(it && it.quantity) || 1;
    const each = key === 'CUSTOM'
      ? (Number(it && it.custom_pieces) || null)
      : (counts[key] === undefined ? null : counts[key]);
    if (each === null) continue;
    total += each * qty;
    known = true;
  }
  return known ? total : null;
}

function packageCounts(standards) {
  const out = {};
  const p = (standards && standards.packages) || {};
  if (Array.isArray(p)) {
    for (const row of p) if (row && row.key) out[String(row.key).toUpperCase()] = Number(row.count) || null;
  } else {
    for (const k of Object.keys(p)) {
      const row = p[k];
      out[String(k).toUpperCase()] = Number(row && (row.count !== undefined ? row.count : row)) || null;
    }
  }
  return out;
}

/* WHAT GOES ON THE TRUCK, IN WORDS A PERSON LOADING IT USES. The package words
   HSF already says everywhere, with the piece count beside them. A custom
   order IS its piece count: saying "1× Custom (220 pieces)" twice over was the
   duplication the owner called out on the stop rows. */
export function physicalWords(order, standards, packageLabel) {
  const pieces = piecesFor(order, standards);
  const label = String(packageLabel || '').trim();
  /* FILL MY SPACE (0082): the CUSTOM count is a planning estimate, never the quantity. */
  if (isFillMySpace(order, order && order.items)) {
    return label || ('Fill my space' + (pieces !== null ? ' · planning estimate ~' + pieces + ' pieces' : ''));
  }
  const isCustomOnly = /^\d+×?\s*Custom/i.test(label) ||
    String((order && order.package) || '').toUpperCase() === 'CUSTOM';
  if (pieces === null) return label || null;
  if (isCustomOnly) return pieces + ' pieces';
  return label ? label + ' · ' + pieces + ' pieces' : pieces + ' pieces';
}
