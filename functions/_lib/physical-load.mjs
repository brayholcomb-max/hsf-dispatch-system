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
import { seniorDeliveryOf } from './senior-delivery.mjs';
import Pricing from '../../pricing.js';

/* How many pieces this delivery is, from the item lines that are the authority
   for everything else HSF says about an order. Unknown stays null: a piece
   count nobody can derive is not printed as a zero. */
export function piecesFor(order, standards) {
  /* ONE SENIOR DELIVERY IS ITS OWN AMOUNT (loading-clarity-1, owner 2026-11-24): 165 pieces of secondary wood (3.1
     Juniors / 3), never its Junior line's 160 and never the whole Senior. `senior_delivery` may be handed in already
     decided (null = not a Senior); otherwise the order's own fields say. */
  const senior = order && order.senior_delivery !== undefined ? order.senior_delivery : seniorDeliveryOf(order);
  if (senior) {
    const p = Pricing.seniorDeliveryPieces(seniorPackages(standards));
    if (p) return p;
  }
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

/* The standards' packages as { JUNIOR: { count } } whichever shape they came in (an object or a list of rows). */
function seniorPackages(standards) {
  const c = packageCounts(standards);
  return c.JUNIOR ? { JUNIOR: { count: c.JUNIOR }, SENIOR_JE: standards && standards.packages && standards.packages.SENIOR_JE } : null;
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
