/* ONE ORDER, SPLIT BY THE OPERATOR ACROSS TWO OR MORE DRIVERS (split-order-1, 2026-11-05).
 *
 * Owner, 11/5: "make sure the app is ready to split one order across two drivers or multiple drivers." Ryan
 * Hyllingham ordered three Juniors for 8-11 AM; one driver brings them in two trips (order-split-trips-1) and the
 * second trip lands at 12:34. With two drivers, 2 Juniors with Conrad and 1 Junior with Sawyer, both are
 * there inside his window.
 *
 * THE RULES, all here so every reader means the same thing:
 *
 *   1. ONLY THE OPERATOR SPLITS. One worker per order is still the rule (owner 10/14); a split is an explicit
 *      choice on the order (migration 0117, written by /api/operator/orders/:id/split and nothing else). The
 *      planner honours it as a constraint and never invents one.
 *   2. A PART IS WHOLE PACKAGES ON ONE DRIVER. Every part names a different driver, carries at least one
 *      whole package, and together the parts are exactly the order. A CUSTOM line is never split: its price
 *      comes from the count the driver takes at the door, and that count is for the whole order.
 *   3. EVERY PART KEEPS THE CUSTOMER'S PROMISE. Unlike trips of one driver, each part is its own truck, so each
 *      arrives inside the customer's window.
 *   4. THE MONEY STAYS ON THE ORDER. One total, collected once, by the part the Operator chose, or by default
 *      the part that arrives last. Every other part is $0 with NO_PAYMENT_DUE and says who collects. The order
 *      is COMPLETED only when its last open part is (driver/events.js), and books one revenue line.
 *   5. A PART IS A route_stops ROW like a trip: visit_key = part key, visit_count = parts, visit.split = true,
 *      visit.final = this part collects. "Part 1 of 2" is decided by arrival time across the drivers.
 *   6. MERGE takes it back: the parts are marked merged (never deleted) and the next plan has one stop. */

import { itemsSummary } from './order-items.mjs';

export const MAX_PARTS = 4;

/* "Part 1 of 2" — the words every screen uses for a part, in one place. */
export function partWords(visit) {
  if (!visit || !(Number(visit.count) > 1)) return '';
  return 'Part ' + Number(visit.index || visit.key) + ' of ' + Number(visit.count);
}

const PKG_ORDER = ['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR', 'CUSTOM'];
const normItems = (items) => {
  const m = new Map();
  for (const it of items || []) {
    const pkg = String((it && it.package) || '').trim().toUpperCase();
    const q = Math.round(Number(it && it.quantity));
    if (!pkg || !(q > 0)) continue;
    m.set(pkg, (m.get(pkg) || 0) + q);
  }
  return [...m.entries()].sort((a, b) => PKG_ORDER.indexOf(a[0]) - PKG_ORDER.indexOf(b[0]))
    .map(([pkg, quantity]) => ({ package: pkg, quantity, custom_pieces: null }));
};

/* Check a proposed split against the order's own lines. Pure.
 *
 *   orderItems  [{ package, quantity, custom_pieces }]  the order's canonical lines
 *   parts       [{ driver_id, items: [{ package, quantity }] }]  in the Operator's order
 *   collects    the 1-based part that collects, or null (the part that arrives last)
 *
 * Returns { ok: true, parts: [{ key, driver_id, items }], collects } or { ok: false, code, says }. */
export function validateSplit(orderItems, parts, collects = null) {
  const lines = (orderItems || []).filter(Boolean);
  if (!lines.length) return { ok: false, code: 'NO_ITEMS', says: 'This order has no packages on it yet, so there is nothing to split.' };
  if (lines.some((l) => String(l.package || '').toUpperCase() === 'CUSTOM')) {
    return { ok: false, code: 'CUSTOM_COUNTED_AT_DOOR',
      says: 'A custom order is priced from the count at the door, so it stays with one driver.' };
  }
  if (!Array.isArray(parts) || parts.length < 2) return { ok: false, code: 'NEED_TWO_PARTS', says: 'A split needs at least two drivers.' };
  if (parts.length > MAX_PARTS) return { ok: false, code: 'TOO_MANY_PARTS', says: 'An order can be split across at most ' + MAX_PARTS + ' drivers.' };
  const drivers = parts.map((p) => String((p && p.driver_id) || '').trim());
  if (drivers.some((d) => !d)) return { ok: false, code: 'DRIVER_NEEDED', says: 'Pick a driver for every part.' };
  if (new Set(drivers).size !== drivers.length) {
    return { ok: false, code: 'SAME_DRIVER_TWICE',
      says: 'Each part goes with a different driver. One driver bringing it in two loads is trips, which HSF already plans on its own.' };
  }
  const out = parts.map((p, i) => ({ key: i + 1, driver_id: drivers[i], items: normItems(p.items) }));
  if (out.some((p) => !p.items.length)) return { ok: false, code: 'EMPTY_PART', says: 'Every driver needs at least one package.' };
  const want = new Map(normItems(lines).map((l) => [l.package, l.quantity]));
  const got = new Map();
  for (const p of out) for (const it of p.items) got.set(it.package, (got.get(it.package) || 0) + it.quantity);
  const same = want.size === got.size && [...want].every(([k, q]) => got.get(k) === q);
  if (!same) {
    return { ok: false, code: 'PARTS_DO_NOT_ADD_UP',
      says: 'The parts must add up to the order: ' + itemsSummary([...want].map(([p, q]) => ({ package: p, quantity: q }))) +
        '. These add up to ' + (got.size ? itemsSummary([...got].map(([p, q]) => ({ package: p, quantity: q }))) : 'nothing') + '.' };
  }
  const c = collects === null || collects === undefined || collects === '' ? null : Math.round(Number(collects));
  if (c !== null && !(c >= 1 && c <= out.length)) return { ok: false, code: 'COLLECTS_NOT_A_PART', says: 'The part that collects must be one of the parts.' };
  return { ok: true, parts: out, collects: c };
}

/* The live split of each order, for the orders given, on one day. Map order_id -> { count, collects, parts }.
   A database without the table yet (0117 pending) has no splits. */
export async function liveSplits(db, date, orderIds) {
  const out = new Map();
  const ids = [...new Set((orderIds || []).filter(Boolean).map(String))];
  if (!ids.length) return out;
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    let rows = [];
    try {
      ({ results: rows = [] } = await db.prepare(
        `SELECT p.order_id, p.part_key, p.part_count, p.driver_id, p.items_json, p.collects, d.display_name AS driver_name
           FROM order_split_parts p LEFT JOIN drivers d ON d.id = p.driver_id
          WHERE p.delivery_date = ? AND p.merged_at IS NULL AND p.order_id IN (${q})
          ORDER BY p.order_id, p.part_key`).bind(date, ...slice).all());
    } catch { rows = []; }
    for (const r of rows) {
      if (!out.has(r.order_id)) out.set(r.order_id, { count: Number(r.part_count), collects: null, parts: [] });
      let items = [];
      try { items = normItems(JSON.parse(r.items_json || '[]')); } catch { items = []; }
      const s = out.get(r.order_id);
      s.parts.push({ key: Number(r.part_key), driver_id: r.driver_id, driver_name: r.driver_name || null, items });
      if (Number(r.collects) === 1) s.collects = Number(r.part_key);
    }
  }
  /* A split whose rows do not form 1..count is not a decision anybody can read; it is ignored, never guessed. */
  for (const [id, s] of out) {
    if (s.parts.length !== s.count || s.parts.some((p, i) => p.key !== i + 1 || !p.items.length)) out.delete(id);
  }
  return out;
}

/* Does a stored split still add up to the order's lines? An order edited after it was split (a Junior added) is not
   planned from the old parts: it plans as one order again, and approval says why (SPLIT_NO_LONGER_ADDS_UP). */
export function splitMatchesOrder(sp, orderItems) {
  if (!sp || !Array.isArray(sp.parts)) return false;
  return validateSplit(orderItems || [], sp.parts.map((p) => ({ driver_id: p.driver_id, items: p.items })), sp.collects).ok;
}

/* The order ids with a live split on a day (for the pins and the hash). */
export async function splitOrderIdsOn(db, date) {
  try {
    const { results = [] } = await db.prepare(
      `SELECT DISTINCT order_id FROM order_split_parts WHERE delivery_date = ? AND merged_at IS NULL`).bind(date).all();
    return new Set(results.map((r) => String(r.order_id)));
  } catch { return new Set(); }
}

/* After the plan is made: number one split order's parts by arrival across ALL its drivers, and decide which part
   collects. `parts` are the plan's stops of that order (each with visit.key and planned_arrival_min). Mutates and
   returns them. The chosen part collects; with no choice, the part that arrives last. */
export function numberParts(parts, collects = null) {
  const list = (parts || []).filter((p) => p && p.visit);
  const at = (p) => (Number.isFinite(Number(p.planned_arrival_min)) && p.planned_arrival_min !== null
    ? Number(p.planned_arrival_min) : 1e9 + Number(p.visit.key));
  const ordered = list.slice().sort((a, b) => at(a) - at(b) || Number(a.visit.key) - Number(b.visit.key));
  ordered.forEach((p, i) => { p.visit.index = i + 1; });
  const payer = collects !== null && collects !== undefined && list.some((p) => Number(p.visit.key) === Number(collects))
    ? Number(collects) : (ordered.length ? Number(ordered[ordered.length - 1].visit.key) : null);
  for (const p of list) p.visit.final = Number(p.visit.key) === payer;
  return parts;
}

/* What a part that collects nothing says: "No payment at this stop, collected by Sawyer." */
export function collectedByWords(firstName) {
  const who = String(firstName || '').trim();
  return 'No payment at this stop' + (who ? ', collected by ' + who : '') + '.';
}

export const firstNameOf = (name) => String(name || '').trim().split(/\s+/)[0] || '';
