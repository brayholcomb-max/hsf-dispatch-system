/* WHAT THE ORDER CONFIRMATION HAS TO SAY ABOUT THE DRIVE (operator-release-b-3, owner 2026-10-12).

   Owner: "for any person that has an extra fee to be discussed, we send that in our confirmation text to them
   straight away... the fee has to be addressed first before any of that goes down", and when the drive cannot be
   measured: "It should confirm the address first and then get to the fee."

   This module only DECIDES which of three confirmations an order gets and reads the numbers; the words are
   built in acknowledgment.mjs. It never calculates a fee: the figure is the one the fee sheet shows, read
   through the same functions (delivery-fee-offer.mjs offerFor / feeTextFigures), so the confirmation and the
   fee text can never disagree about an order.

     null           a plain confirmation (a local order, an accepted or waived fee, a fee decision already
                    made, or an order nobody has measured yet: that is the day's measure-the-unmeasured pass)
     { kind: 'FEE', fee_cents, total_cents, minutes, trips, package_words }
                    the order waits on a long-distance fee nobody has texted: the confirmation carries it
     { kind: 'ADDRESS', state, package_words }
                    the drive could not be measured (the address was not found, or the map is off): the
                    confirmation asks the customer to confirm the address, and the fee follows once measured
     { kind: 'HOLD', reason }
                    not confirmed yet, as before this change: a fee text was already put to the customer (the
                    fee flow owns the order until they answer) or the order is waiting on a hand quote */

import { offerFor, latestFeeQuote, feeTextFigures, quoteSubtotal } from './delivery-fee-offer.mjs';
import { readPolicy } from './delivery-fee-policy.mjs';
import { orderPriceKnown } from './long-distance.mjs';
import { readItems } from './order-items.mjs';
import { customerSalutation } from './customer-name.mjs';
import { addressNeedsTown } from './canonical.mjs';

/* The package names a customer reads, singular and plural. Exported once so the day-before text (day-before.mjs)
   names a package exactly as the confirmation does. */
export const PACKAGE_NAMES = Object.freeze({ FRESHMAN: ['Freshman', 'Freshmen'], SOPHOMORE: ['Sophomore', 'Sophomores'],
  JUNIOR: ['Junior', 'Juniors'], SENIOR: ['Senior', 'Seniors'] });
const PKG = PACKAGE_NAMES;

/* "a Junior and a Sophomore": what they ordered, in words a customer would use. The PACKAGE only: never how it is loaded
   ("stacked", "dumped"; owner 2026-10-12). Null when it cannot be said
   plainly (a custom amount, an unknown package): the confirmation then simply thanks them for their order. */
export function packageWordsOf(lines, service) {
  const parts = [];
  for (const l of lines || []) {
    const names = PKG[String(l && l.package || '').toUpperCase()];
    const q = Math.round(Number(l && l.quantity) || 1);
    if (!names || q < 1) return null;
    parts.push(q === 1 ? 'a ' + names[0] : q + ' ' + names[1]);
  }
  if (!parts.length) return null;
  const list = parts.length === 1 ? parts[0]
    : parts.slice(0, -1).join(', ') + (parts.length > 2 ? ',' : '') + ' and ' + parts[parts.length - 1];
  return list;
}

/* The lines of several orders in ONE read (TODAY pays for every round trip it makes: a confirmation list must not
   cost one query per order). */
export async function prefetchItems(db, orderIds) {
  const ids = [...new Set((orderIds || []).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const part = ids.slice(i, i + 80);
    try {
      const { results = [] } = await db.prepare(
        `SELECT order_id, package, quantity, custom_pieces FROM order_items
          WHERE order_id IN (${part.map(() => '?').join(',')}) ORDER BY order_id, seq`).bind(...part).all();
      for (const r of results) {
        if (!out.has(r.order_id)) out.set(r.order_id, []);
        out.get(r.order_id).push(r);
      }
    } catch { /* an unreadable line list reads as "no lines": the order's own package is used */ }
  }
  return out;
}

export async function packageWordsFor(db, order, itemsByOrder = null) {
  try {
    const items = itemsByOrder ? (itemsByOrder.get(order.id) || []) : await readItems(db, order.id);
    const lines = items.length ? items : [{ package: order.package, quantity: 1 }];
    return packageWordsOf(lines, order.service);
  } catch { return null; }
}

/* AN ADDRESS WITH NO TOWN OR ZIP ASKS FIRST (intake-hardening-1, 2026-10-17).

   The map may well have measured "412 Oak Hill Rd" (to some Oak Hill Rd), so the drive looks LOCAL, or looks far,
   and the confirmation would say nothing or quote a fee from a guess. The owner's order of things for an address
   HSF is not sure of: "confirm the address first and then get to the fee". So a plain confirmation, or one that
   would carry a fee, becomes the address question (state INCOMPLETE). A HOLD stays a HOLD: the fee flow, or a hand
   quote, already owns that order. */
export async function ackContext(db, order, opts = {}) {
  const base = await ackContextFromDrive(db, order, opts);
  if (order && addressNeedsTown(order.address) && (!base || base.kind === 'FEE')) {
    return { kind: 'ADDRESS', state: 'INCOMPLETE', package_words: base && base.package_words !== undefined
      ? base.package_words : await packageWordsFor(db, order, opts.itemsByOrder || null) };
  }
  return base;
}

async function ackContextFromDrive(db, order, { livePolicy = null, itemsByOrder = null } = {}) {
  if (!order) return null;
  const st = String(order.distance_state || '').toUpperCase();
  if (st === 'NEEDS_REVIEW' || st === 'UNCHECKED') {
    return { kind: 'ADDRESS', state: st, package_words: await packageWordsFor(db, order, itemsByOrder) };
  }
  if (st === 'MANUAL_QUOTE_REQUIRED') return { kind: 'HOLD', reason: 'HAND_QUOTE' };
  if (st !== 'AWAITING_DISTANCE_FEE_APPROVAL') return null;

  const dq = await db.prepare(
    `SELECT * FROM order_distance_quotes WHERE order_id = ? ORDER BY quote_version DESC LIMIT 1`)
    .bind(order.id).first().catch(() => null);
  if (!dq || dq.road_minutes === null || dq.road_minutes === undefined) return { kind: 'HOLD', reason: 'NOT_MEASURED' };
  /* A fee text already went to the customer for this measurement: the fee flow owns the order now. */
  const last = await latestFeeQuote(db, order.id, dq.id);
  if (last) return { kind: 'HOLD', reason: 'FEE_ALREADY_TEXTED' };

  const offer = await offerFor(db, order, dq, { livePolicy: livePolicy || await readPolicy(db) });
  if (offer.rec.free || offer.rec.fee_cents === null || offer.rec.fee_cents === undefined) {
    return { kind: 'HOLD', reason: 'NO_FIGURE' };
  }
  const subtotal = quoteSubtotal(order, dq);
  const priceKnown = orderPriceKnown({ subtotalCents: subtotal, overrideCents: order.amount_override_cents });
  const figures = feeTextFigures({ rec: offer.rec, sent: null, subtotal, priceKnown, order });
  return { kind: 'FEE', fee_cents: figures.fee_cents, total_cents: figures.total_cents,
    minutes: Math.round(Number(dq.road_minutes)), trips: offer.trips, price_known: priceKnown,
    package_words: await packageWordsFor(db, order, itemsByOrder) };
}

/* The same order with its context attached, which is what acknowledgmentVariants / acknowledgmentText read. EVERY confirmation
   names the package ("your order of a Junior", owner 2026-10-12), so the words travel with the order even when there is no fee or
   address context (a plain confirmation): `ack_package_words`, or null when it cannot be said plainly. */
export async function withAckContext(db, order, opts) {
  const ctx = await ackContext(db, order, opts);
  const words = ctx && ctx.package_words !== undefined ? ctx.package_words
    : await packageWordsFor(db, order, opts && opts.itemsByOrder).catch(() => null);
  return { ...order, ...(ctx ? { ack_ctx: ctx } : {}), ack_package_words: words };
}

/* A small, JSON-safe description for the screens (the sheet says what this text also does). */
export function ackFeeSummary(ctx) {
  if (!ctx) return null;
  if (ctx.kind === 'FEE') return { kind: 'FEE', fee_cents: ctx.fee_cents, total_cents: ctx.total_cents, minutes: ctx.minutes, trips: ctx.trips };
  if (ctx.kind === 'ADDRESS') return { kind: 'ADDRESS', state: ctx.state };
  return null;
}

/* WHICH OF THESE ORDERS HAS ITS FEE TEXT FOLDED INTO AN UNSENT CONFIRMATION? The same test the confirmation list
   (messages.mjs customerMessagesDue) applies, asked for a few orders by id: still NEW, a real production order, no
   confirmation sent, a number to text and a name to address, and a confirmation that carries the fee. Used by the fee
   list (GET /api/operator/distance) so the order is not offered a second time as a fee text. */
export async function foldedFeeOrders(db, orderIds) {
  const out = new Set();
  for (const id of [...new Set((orderIds || []).filter(Boolean))]) {
    try {
      const o = await db.prepare(
        `SELECT o.* FROM orders o
          WHERE o.id = ? AND o.order_status = 'NEW' AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
            AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
            AND NOT EXISTS (SELECT 1 FROM communication_events c WHERE c.order_id = o.id AND c.type = 'ACK_SENT' AND c.status = 'SENT')`)
        .bind(id).first();
      if (!o) continue;
      if (String(o.phone || '').replace(/\D/g, '').length < 10) continue;
      if (!customerSalutation(o.customer_name, { title: o.title }).ok) continue;
      const ctx = await ackContext(db, o);
      /* An address with no town waits for the confirmation's address question before any fee text goes out
         (intake-hardening-1): the fee may be measured to the wrong street. */
      if (ctx && (ctx.kind === 'FEE' || (ctx.kind === 'ADDRESS' && ctx.state === 'INCOMPLETE'))) out.add(id);
    } catch { /* an order that cannot be read is not folded: its fee text stays on offer */ }
  }
  return out;
}
