/* Mixed-package order items — the canonical service (Pass 5.0H.8, P0 G2).

   One order, N package lines. The owner's settled rules, implemented here and
   nowhere else:

     * PRICING IS ADDITIVE: base = Σ quantity × that package's normal price.
       No bundle discount is invented.
     * The existing order-wide STACKED/DUMPED rule applies ONCE to the additive
       base — the same `dumpedCents(base, discount)` the single-package path
       has always used — and both the additive normal-price subtotal and the
       final due are returned so the screen can show both.
     * LOAD IS ADDITIVE: junior equivalents = Σ quantity × package JE.
     * SERVICE TIME is one delivery stop with item workload added — the
       fixed address/access time is counted once; only the per-piece unload
       work scales with items (the optimizer receives one stop whose JE is the
       item sum, which is exactly that).
     * CUSTOM items carry their piece count; standard items never invent one.

   WRITE PATH: writeItems() is the only legal way to change an order's
   packages once items exist. It replaces the item set atomically, updates the
   legacy orders.package projection (single item → that package; mixed →
   'MIXED') under the sync flag the 0018 guard trigger checks, and audits. A
   direct UPDATE of orders.package is refused by the database. */

import { newId, nowIso, auditStatement, dollarStringFromCents } from './db.mjs';
import { juniorEquivalent } from './optimizer/adapter.mjs';
import { priceStop, forWood } from './standards.mjs';
import Pricing from '../../pricing.js';

/* `unmeasuredCustom`: a CUSTOM line with NO piece count is FILL MY SPACE / QUANTITY TBD.
   A website "Just fill my space" line has no piece count until the wood is on the driveway, and it
   can share a cart with standard packages. Intake keeps that line (custom_pieces null) instead of
   refusing the whole cart.

   THE OPERATOR'S ORDER SHEET ALLOWS IT TOO (sat-casey, 2026-09-29). A real fill-my-space order
   (Casey) could not be moved to Saturday: every SAVE sent the order's one CUSTOM line back with no
   count, and this refused it with "A CUSTOM line needs its piece count", so a date change, a phone
   number or a note could never be saved on it. Saving is not planning: a blank count is kept as
   quantity TBD, and order-readiness.mjs holds the DELIVERY as PLANNING QUANTITY NEEDED (reason
   CUSTOM_NEEDS_PIECES) until somebody enters an estimated count, which is the approval estimate
   the driver's count at CUSTOMER SAID STOP later replaces (LD-1 / LD-3).

   A count that IS given must still be a whole number of 1 or more. The strict callers — the
   driver's own item correction, correction proposals, the money-by-driver snapshot and a
   correction of a FINISHED order — keep "needs its piece count": a delivered custom load was
   counted, and a correction may change that count but never erase it. */
export function normalizeItems(rawItems, { unmeasuredCustom = false } = {}) {
  const items = [];
  const seen = new Set();
  for (const r of rawItems || []) {
    const pkg = String(r.package || '').toUpperCase().trim();
    const qty = Number(r.quantity);
    if (!['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR', 'CUSTOM'].includes(pkg)) {
      return { error: 'Unknown package "' + r.package + '" — Freshman, Sophomore, Junior, Senior or Custom.' };
    }
    if (!Number.isInteger(qty) || qty < 1) {
      return { error: 'Quantity for ' + pkg + ' must be a positive whole number, not ' + r.quantity + '.' };
    }
    const pieces = r.custom_pieces === undefined || r.custom_pieces === null || r.custom_pieces === ''
      ? null : Number(r.custom_pieces);
    if (pkg === 'CUSTOM' && pieces !== null && (!Number.isInteger(pieces) || pieces < 1)) {
      return { error: 'A CUSTOM piece count must be a whole number, 1 or more' +
        (unmeasuredCustom ? ' — or leave it blank for fill my space (quantity to be counted).' : '.') };
    }
    if (pkg === 'CUSTOM' && pieces === null && !unmeasuredCustom) {
      return { error: 'A CUSTOM line needs its piece count.' };
    }
    if (pkg !== 'CUSTOM' && pieces !== null) {
      return { error: pkg + ' is a standard package — it does not take a piece count.' };
    }
    /* Two lines meaning the same thing (JUNIOR×1 + JUNIOR×1) are one line of
       quantity 2 — duplicate-meaning rows are refused, not silently merged,
       except identical CUSTOM piece-counts which genuinely differ per line. */
    const key = pkg + ':' + (pieces ?? '');
    if (seen.has(key)) {
      return { error: 'Two lines of ' + pkg + (pieces ? ' (' + pieces + ' pieces)' : '') +
        ' — put them on one line with the right quantity.' };
    }
    seen.add(key);
    items.push({ package: pkg, quantity: qty, custom_pieces: pieces });
  }
  if (!items.length) return { error: 'An order needs at least one package line.' };
  return { items };
}

/* Additive pricing across the whole order, dump rule applied once. */
export function priceItems(std, items, { service, amountOverrideCents, atDoorDump, woodType } = {}) {
  let base = 0;
  const lines = [];
  for (const it of items) {
    /* Each line priced by the SAME single-package function the app has always
       used — additive means summed, not re-derived. Overrides and the dump
       rule are order-level, so they are stripped here and applied once below. */
    /* A custom line is priced on the curve of the order's wood (wood-type-1); a package is not moved by it. */
    const one = priceStop(std, { pkg: it.package, service: 'STACKED',
      customPieces: it.custom_pieces, amountOverrideCents: null, atDoorDump: false, woodType });
    const lineCents = (one.base_cents || 0) * it.quantity;
    base += lineCents;
    lines.push({ package: it.package, quantity: it.quantity,
      custom_pieces: it.custom_pieces, unit_cents: one.base_cents || 0,
      line_cents: lineCents });
  }
  const whole = priceStop(std, { pkg: 'JUNIOR', service, customPieces: null,
    amountOverrideCents: null, atDoorDump });
  /* Reuse only the dump decision from the order-wide call above. */
  const dumpedApplies = whole.dump_discount_applied;
  const afterDump = dumpedApplies
    ? base - Math.round(base * std.dumpDiscount)
    : base;
  const overridden = amountOverrideCents !== null && amountOverrideCents !== undefined && amountOverrideCents !== '';
  const finalCents = overridden ? Math.round(Number(amountOverrideCents)) : afterDump;
  return {
    standards_rev: std.rev,
    wood_type: Pricing.normalizeWoodType(woodType) || 'NORMAL',
    lines,
    additive_base_cents: base,
    dump_discount_applied: dumpedApplies,
    dump_discount_cents: dumpedApplies ? base - afterDump : 0,
    amount_due_cents: finalCents,
    basis: overridden ? 'ORDER_TOTAL_OVERRIDE' : (items.length > 1 ? 'ADDITIVE_ITEMS' : 'STANDARD')
  };
}

export function itemsJuniorEquivalents(std, items, woodType = null) {
  const wstd = forWood(std, woodType);
  return items.reduce((n, it) =>
    n + it.quantity * juniorEquivalent(it.package, wstd, it.custom_pieces), 0);
}

export async function readItems(db, orderId) {
  const { results = [] } = await db.prepare(
    `SELECT id, package, quantity, custom_pieces, seq, standards_rev
       FROM order_items WHERE order_id = ? ORDER BY seq`
  ).bind(orderId).all();
  return results;
}

/* FILL MY SPACE (0082). A CUSTOM line on an order whose fill_mode is FILL_SPACE is "fill the customer's
   space"; its piece count is the PLANNING ESTIMATE and is never written as the quantity. */
export function itemsSummary(items, { fillMySpace = false } = {}) {
  return items.map((i) => i.quantity + '× ' + i.package[0] + i.package.slice(1).toLowerCase() +
    (i.package === 'CUSTOM' && fillMySpace
      ? (i.custom_pieces ? ' (fill my space · planning estimate ~' + i.custom_pieces + ')'
                         : ' (fill my space, not measured yet)')
      : (i.custom_pieces ? ' (' + i.custom_pieces + ' pieces)'
        : (i.package === 'CUSTOM' ? ' (fill my space, not measured yet)' : '')))).join(' + ');
}

/* Is this order FILL MY SPACE? The explicit marker (orders.fill_mode = 'FILL_SPACE', 0082) AND a
   CUSTOM line to apply it to. Never inferred from a missing count. */
export const FILL_SPACE = 'FILL_SPACE';
export function isFillMySpace(order, items) {
  if (!order || String(order.fill_mode || '').toUpperCase() !== FILL_SPACE) return false;
  const lines = Array.isArray(items) && items.length ? items
    : (order.package ? [{ package: order.package }] : []);
  return lines.some((i) => String(i.package || '').toUpperCase() === 'CUSTOM');
}

/* THE STATEMENTS, so a caller can put item writes in the SAME batch as its own
   business writes (5.0H.9 P0 G1, findings D and F). Nothing here executes.

   Callers must append `amountStatement()` if they want the additive price to
   land in the same transaction — which every canonical path does. */
export function writeItemStatements(db, { orderId, items, actorId, standardsRev }) {
  const ts = nowIso();
  const projection = items.length === 1 ? items[0].package : 'MIXED';
  const projectedPieces = items.length === 1 && items[0].package === 'CUSTOM'
    ? items[0].custom_pieces : null;

  const statements = [
    db.prepare(`INSERT INTO order_item_sync_flags (order_id, syncing) VALUES (?, 1)
                ON CONFLICT(order_id) DO UPDATE SET syncing = 1`).bind(orderId),
    db.prepare(`DELETE FROM order_items WHERE order_id = ?`).bind(orderId)
  ];
  items.forEach((it, i) => {
    statements.push(db.prepare(
      `INSERT INTO order_items (id, order_id, package, quantity, custom_pieces, seq,
                                standards_rev, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(newId('itm'), orderId, it.package, it.quantity, it.custom_pieces,
      i + 1, standardsRev ?? null, ts, ts));
  });
  statements.push(db.prepare(
    `UPDATE orders SET package = ?, custom_pieces = ?, updated_at = ? WHERE id = ?`
  ).bind(projection, projectedPieces, ts, orderId));
  statements.push(db.prepare(
    `UPDATE order_item_sync_flags SET syncing = 0 WHERE order_id = ?`).bind(orderId));
  statements.push(auditStatement(db, {
    actorType: 'OPERATOR', actorId: actorId || 'operator', action: 'ORDER_ITEMS_SET',
    entityType: 'order', entityId: orderId,
    after: { items: items.map((i) => i.package + 'x' + i.quantity +
      (i.custom_pieces ? '@' + i.custom_pieces : '')) }
  }));
  return { statements, projection };
}

export function amountStatement(db, orderId, amountCents) {
  return db.prepare(`UPDATE orders SET amount_due_cents = ?, updated_at = ? WHERE id = ?`)
    .bind(amountCents, nowIso(), orderId);
}

/* A canonical price for an order that may or may not have item lines. ONE
   function every read path uses, so a mixed order can never be priced from
   the 'MIXED' projection (finding B) and a stored total can never be mistaken
   for an owner override (finding C). */
export async function canonicalPricing(db, order, std, woodType = null) {
  /* The order's wood (wood-type-1): the caller's resolved answer, else the order's own column. */
  const wood = woodType || order.wood_effective || order.wood_type || null;
  const items = await readItems(db, order.id);
  const hasOverride = order.amount_override_cents !== null &&
    order.amount_override_cents !== undefined && order.amount_override_cents !== '';
  if (items.length) {
    const priced = priceItems(std, items, {
      service: order.service,
      amountOverrideCents: hasOverride ? order.amount_override_cents : null,
      atDoorDump: false,
      woodType: wood
    });
    return {
      ...priced,
      /* The single-package price view carries this; a lined order's view does too, so a caller reading the old
         shape gets the same field whichever path priced the order (intake-hardening-1). */
      amount_due_display: priced.amount_due_cents === null || priced.amount_due_cents === undefined
        ? '' : dollarStringFromCents(priced.amount_due_cents),
      items,
      items_summary: itemsSummary(items, { fillMySpace: isFillMySpace(order, items) }),
      junior_equivalent: Math.round(itemsJuniorEquivalents(std, items, wood) * 1000) / 1000,
      amount_basis: priced.basis,
      standards_rev_used: std.rev
    };
  }
  /* No item rows: the legacy single-package path, and ONLY the real override
     column may act as an override. */
  const priced = priceStop(std, {
    pkg: order.package, service: order.service,
    customPieces: order.custom_pieces,
    amountOverrideCents: hasOverride ? order.amount_override_cents : null,
    atDoorDump: false,
    woodType: wood
  });
  return {
    ...priced, items: [], items_summary: null,
    junior_equivalent: Math.round(juniorEquivalent(order.package, forWood(std, wood), order.custom_pieces) * 1000) / 1000,
    amount_basis: priced.basis,
    standards_rev_used: std.rev,
    /* An order with no lines and no usable package is a repair state, not a
       priced order (finding H, told truthfully). */
    needs_source_review: !order.package ||
      (String(order.package).toUpperCase() === 'CUSTOM' && !order.custom_pieces)
  };
}

/* Comparable shape for change detection, so item edits reach changedKeys and
   trigger route re-approval evidence (finding E). */
export function itemsFingerprint(items) {
  return (items || []).map((i) => i.package + 'x' + i.quantity +
    (i.custom_pieces ? '@' + i.custom_pieces : '')).join('+');
}

/* The one legal write. Replaces the set, projects the legacy column, audits —
   all in one batch, with the sync flag opened and closed inside it so the
   0018 guard admits exactly this path. */
export async function writeItems(db, { orderId, items, actorId, standardsRev }) {
  const ts = nowIso();
  const projection = items.length === 1 ? items[0].package : 'MIXED';
  const projectedPieces = items.length === 1 && items[0].package === 'CUSTOM'
    ? items[0].custom_pieces : null;

  const statements = [
    db.prepare(`INSERT INTO order_item_sync_flags (order_id, syncing) VALUES (?, 1)
                ON CONFLICT(order_id) DO UPDATE SET syncing = 1`).bind(orderId),
    db.prepare(`DELETE FROM order_items WHERE order_id = ?`).bind(orderId)
  ];
  items.forEach((it, i) => {
    statements.push(db.prepare(
      `INSERT INTO order_items (id, order_id, package, quantity, custom_pieces, seq,
                                standards_rev, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(newId('itm'), orderId, it.package, it.quantity, it.custom_pieces,
      i + 1, standardsRev ?? null, ts, ts));
  });
  statements.push(db.prepare(
    `UPDATE orders SET package = ?, custom_pieces = ?, updated_at = ? WHERE id = ?`
  ).bind(projection, projectedPieces, ts, orderId));
  statements.push(db.prepare(
    `UPDATE order_item_sync_flags SET syncing = 0 WHERE order_id = ?`).bind(orderId));
  statements.push(auditStatement(db, {
    actorType: 'OPERATOR', actorId: actorId || 'operator', action: 'ORDER_ITEMS_SET',
    entityType: 'order', entityId: orderId,
    after: { items: items.map((i) => i.package + 'x' + i.quantity +
      (i.custom_pieces ? '@' + i.custom_pieces : '')) }
  }));
  await db.batch(statements);
  return { projection, count: items.length };
}
