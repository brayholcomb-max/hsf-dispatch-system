/* A SENIOR IS ONE PRICE AND THREE DELIVERIES (senior-loads-1, owner 2026-11-02).
 *
 * THE OWNER'S TRUTH. A Senior is one price ($1,299 from 2026-11-09, price-change-1; $1,199 before, and a Senior
 * sold at $1,199 keeps it), a little more than three Juniors (3.1, senior-3-1), held for
 * the customer at our place and brought in THREE deliveries whenever he wants them through March.
 * The whole price is collected on the FIRST delivery; deliveries two and three are owed, never
 * charged again. Bray, 2026-11-02: "build in the app that Josh does have two more."
 *
 * TWO TRUTHS, KEPT APART (the design first written on money-authority-3, never shipped).
 *   MONEY        delivery 1 is the Senior order itself: it carries the Senior's price, once.
 *   FULFILMENT   deliveries 2 and 3 are ordinary orders, so the planner, the Driver app and the day
 *                handle them unchanged: one Junior-size item, an explicit $0 override (NO PAYMENT DUE),
 *                pricing_treatment SENIOR_LOAD, ACKNOWLEDGED (no confirmation text is owed, so no
 *                ACKNOWLEDGE card and no NEW_ORDER push), and no date until Lyle picks one.
 *
 * THE LINK. Each later delivery has a raw_order_sources row of type SENIOR_LOAD whose source_key is
 * `senior-load:<senior order>:<n>`; its canonical_key is the same string. Both are unique, so a double
 * tap, a retry or a second conversion can never create a fourth delivery. The Senior order itself gets
 * no extra raw row (that would read as a second submission on ORDERS): it is a Senior because it has a
 * SENIOR item line, or because later deliveries point at it.
 *
 * WHY THESE ROWS ARE NOT WRITTEN THROUGH THE ORDER INTAKE. importRawOrder's twin classifier would fold
 * a second delivery to the same customer into the Senior order (the make-good problem, 5.0H.74), and
 * the owner's rule is that intake code is not touched for anything but intake. These are deliveries HSF
 * owes, created by an Operator action, so they are inserted here, copying the Senior's customer,
 * address, map result and notes.
 *
 * Nothing here rewrites a completed order, a payment or a ledger line, and nothing sends a text. */
import Pricing from '../../pricing.js';
import { nowIso, newId, audit } from './db.mjs';
import { normalizeItems, writeItemStatements } from './order-items.mjs';
import { getActiveStandards, forWood } from './standards.mjs';

export const SENIOR_LOAD_SOURCE = 'SENIOR_LOAD';
export const SENIOR_LOAD_TREATMENT = 'SENIOR_LOAD';
export const SENIOR_LOADS = Pricing.SENIOR_LOADS;          // 3 deliveries
export const SENIOR_PRICE_CENTS = Pricing.SENIOR_PRICE_CENTS; // $1,299 (price-change-1); $1,199 before 2026-11-09

/* THE PRICE A SENIOR ORDER WAS SOLD AT (price-change-1, owner 2026-11-09: customers who already ordered keep the price
   they were quoted). Its own override when that is a Senior price, else its own priced total when that is one, else
   today's. Josh Ginsworth and Travis Wellingham bought at $1,199 and are $1,199 here for good; a Senior ordered after the
   change is priced $1,299 by the standards at intake and stays $1,299. */
export function seniorPriceOf(order) {
  const o = order || {};
  if (o.amount_override_cents !== null && o.amount_override_cents !== undefined &&
      Pricing.isSeniorPriceCents(o.amount_override_cents)) return Math.round(Number(o.amount_override_cents));
  if (Pricing.isSeniorPriceCents(o.amount_due_cents)) return Math.round(Number(o.amount_due_cents));
  return SENIOR_PRICE_CENTS;
}
const dollarWords = (c) => '$' + String(Math.round(Number(c) / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const KEY_PREFIX = 'senior-load:';
const DEAD = new Set(['CANCELED', 'CANCELLED', 'VOID']);
const up = (v) => String(v || '').toUpperCase();

export function seniorLoadKey(seniorOrderId, n) { return KEY_PREFIX + seniorOrderId + ':' + n; }
export function parseSeniorLoadKey(key) {
  const m = /^senior-load:([^:]+):(\d+)$/.exec(String(key || ''));
  return m ? { senior_order_id: m[1], load: Number(m[2]) } : null;
}

/* HELD THROUGH MARCH. A Senior started April to December is held through the next 31 March; one started
   January to March, through that March. */
export function holdThrough(isoDate) {
  const m = /^(\d{4})-(\d{2})-\d{2}/.exec(String(isoDate || ''));
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]);
  return (month >= 4 ? year + 1 : year) + '-03-31';
}

/* THE FULFILMENT TRUTH, PURE. `senior` = the Senior order ({ id, order_status, archived_at, date,
   created_at }), `laters` = its later deliveries [{ order_id, load, order_status, archived_at, date }].
   Payment never enters this: a paid Senior with two deliveries to go is still owed two. */
export function seniorFulfilment({ senior, laters = [], today = null }) {
  const promised = SENIOR_LOADS;
  const seniorDead = DEAD.has(up(senior.order_status)) || !!senior.archived_at;
  const firstDone = up(senior.order_status) === 'COMPLETED';
  const loads = [{ load: 1, order_id: senior.id, date: senior.date || null,
    state: seniorDead ? 'CANCELED' : (firstDone ? 'DELIVERED' : (senior.date ? 'SCHEDULED' : 'NO_DAY')), first: true }];
  let delivered = firstDone ? 1 : 0;
  let scheduled = (!firstDone && !seniorDead && senior.date) ? 1 : 0;
  let noDay = (!firstDone && !seniorDead && !senior.date) ? 1 : 0;
  for (const f of laters.slice().sort((a, b) => a.load - b.load)) {
    const dead = DEAD.has(up(f.order_status)) || !!f.archived_at;
    const done = up(f.order_status) === 'COMPLETED';
    const state = dead ? 'CANCELED' : (done ? 'DELIVERED' : (f.date ? 'SCHEDULED' : 'NO_DAY'));
    loads.push({ load: f.load, order_id: f.order_id, date: f.date || null, state, first: false });
    if (state === 'DELIVERED') delivered += 1;
    else if (state === 'SCHEDULED') scheduled += 1;
    else if (state === 'NO_DAY') noDay += 1;
  }
  const remaining = seniorDead ? 0 : Math.max(0, promised - delivered);
  const missing = seniorDead ? 0 : Math.max(0, promised - loads.filter((l) => l.state !== 'CANCELED').length);
  const through = holdThrough(senior.created_at || senior.date);
  const next = loads.find((l) => l.state === 'NO_DAY') || null;
  return {
    is_senior: true,
    senior_order_id: senior.id,
    canceled: seniorDead,
    promised_loads: promised,
    delivered_loads: Math.min(delivered, promised),
    scheduled_loads: scheduled,
    remaining_loads: remaining,
    no_day_loads: noDay,
    missing_loads: missing,
    hold_through: through,
    past_hold: !!(today && through && today > through),
    next_unscheduled_order_id: next ? next.order_id : null,
    loads
  };
}

/* The later deliveries of one Senior (or of every Senior, when seniorOrderId is null). */
export async function laterDeliveries(db, seniorOrderId = null) {
  const like = seniorOrderId ? KEY_PREFIX + seniorOrderId + ':%' : KEY_PREFIX + '%';
  const { results = [] } = await db.prepare(
    `SELECT r.source_key, o.id AS order_id, o.order_status, o.archived_at,
            COALESCE(o.planned_date, o.requested_date) AS date
       FROM raw_order_sources r JOIN orders o ON o.id = r.canonical_order_id
      WHERE r.source_type = ? AND r.source_key LIKE ?`
  ).bind(SENIOR_LOAD_SOURCE, like).all();
  const out = [];
  for (const r of results) {
    const k = parseSeniorLoadKey(r.source_key);
    if (!k || (seniorOrderId && k.senior_order_id !== seniorOrderId)) continue;
    out.push({ senior_order_id: k.senior_order_id, order_id: r.order_id, load: k.load,
      order_status: r.order_status, archived_at: r.archived_at, date: r.date });
  }
  return out;
}

/* WHAT WAS COUNTED OFF THE SENIOR PILE (loading-clarity-1, owner 2026-11-24: "we're pulling from a specific senior
   pile"). Every delivery's stacking count is already sent with COMPLETE (completion_events payload `pieces`, counted
   from 0); this reads the latest one per order, so the office can see what is left on the pile for each Senior. */
export async function seniorPiecesDelivered(db, orderIds) {
  const out = new Map();
  const ids = (orderIds || []).filter(Boolean);
  if (!ids.length) return out;
  const { results = [] } = await db.prepare(
    `SELECT s.order_id, e.event_payload_json FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id
      WHERE e.event_type = 'COMPLETE' AND s.status = 'COMPLETE' AND s.order_id IN (${ids.map(() => '?').join(',')})
      ORDER BY COALESCE(e.client_created_at, e.server_received_at), e.rowid`
  ).bind(...ids).all().catch(() => ({ results: [] }));
  for (const r of results) {
    let p = null;
    try { p = JSON.parse(r.event_payload_json || '{}'); } catch { p = null; }
    const n = Math.round(Number(p && p.pieces));
    if (Number.isFinite(n) && n > 0 && n < 5000) out.set(r.order_id, n);
  }
  return out;
}

/* THE SEASON IN PIECES, PURE: 3.1 Juniors of secondary wood (496), 165 each delivery, what was counted at each
   delivery done (a delivery done with no count is taken as its 165), and what is left. */
export function seniorPieces(f, counted, packages) {
  const season = Pricing.seniorTotalCount(packages);
  const each = Pricing.seniorDeliveryPieces(packages);
  const done = (f.loads || []).filter((l) => l.state === 'DELIVERED').map((l) => ({
    load: l.load, pieces: counted.has(l.order_id) ? counted.get(l.order_id) : null }));
  const total = done.reduce((n, d) => n + (d.pieces === null ? each : d.pieces), 0);
  return { season_pieces: season, per_delivery: each, delivered: done, delivered_pieces: total,
    left_pieces: Math.max(0, season - total), uncounted: done.filter((d) => d.pieces === null).length };
}
/* Adds `pieces` to each Senior answer (one standards read and one completion read, only when there is a list). */
export async function attachPieces(db, list) {
  if (!list || !list.length) return list;
  const std = await getActiveStandards(db).catch(() => null);
  const packages = std ? forWood(std, 'MEXICAN').packages : null;
  if (!packages || !packages.JUNIOR) return list;
  const ids = [];
  for (const f of list) for (const l of f.loads || []) if (l.state === 'DELIVERED') ids.push(l.order_id);
  const counted = await seniorPiecesDelivered(db, ids);
  for (const f of list) f.pieces = seniorPieces(f, counted, packages);
  return list;
}

/* Which Senior a later-delivery order belongs to, or null. */
export async function seniorOfLoad(db, orderId) {
  const r = await db.prepare(
    `SELECT source_key FROM raw_order_sources WHERE canonical_order_id = ? AND source_type = ? LIMIT 1`
  ).bind(orderId, SENIOR_LOAD_SOURCE).first().catch(() => null);
  return r ? parseSeniorLoadKey(r.source_key) : null;
}

async function seniorRow(db, orderId) {
  return db.prepare(
    `SELECT o.*, COALESCE(o.planned_date, o.requested_date) AS date,
            (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id AND UPPER(i.package) = 'SENIOR') AS senior_lines
       FROM orders o WHERE o.id = ?`
  ).bind(orderId).first();
}

/* The whole answer for one order: a Senior, a later delivery of one, or neither. Read-only. */
export async function seniorLoadsFor(db, orderId, { today = null } = {}) {
  const parent = await seniorOfLoad(db, orderId);
  const seniorId = parent ? parent.senior_order_id : orderId;
  const senior = await seniorRow(db, seniorId);
  if (!senior) return { is_senior: false };
  const laters = await laterDeliveries(db, seniorId);
  if (!Number(senior.senior_lines) && !laters.length) return { is_senior: false };
  const f = { ...seniorFulfilment({ senior, laters, today }), this_order_load: parent ? parent.load : 1 };
  await attachPieces(db, [f]).catch(() => null);
  return f;
}

/* EVERY LIVE SENIOR, for TODAY's balance cards: orders with a SENIOR line, and orders later
   deliveries point at. Production only, never archived or practice. */
export async function liveSeniors(db, { today = null } = {}) {
  const laters = await laterDeliveries(db, null);
  const byParent = new Map();
  for (const l of laters) {
    if (!byParent.has(l.senior_order_id)) byParent.set(l.senior_order_id, []);
    byParent.get(l.senior_order_id).push(l);
  }
  const { results: withLine = [] } = await db.prepare(
    `SELECT DISTINCT i.order_id FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE UPPER(i.package) = 'SENIOR' AND o.archived_at IS NULL
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL`
  ).all();
  const ids = new Set([...withLine.map((r) => r.order_id), ...byParent.keys()]);
  const out = [];
  for (const id of ids) {
    const senior = await seniorRow(db, id);
    if (!senior || senior.archived_at || senior.practice_session_id) continue;
    if (String(senior.data_mode || 'PRODUCTION') !== 'PRODUCTION') continue;
    const f = seniorFulfilment({ senior, laters: byParent.get(id) || [], today });
    if (f.canceled) continue;
    out.push({ ...f, customer_name: senior.customer_name, title: senior.title || null });
  }
  return out;
}

/* Mr. Ginsworth / Ms. Hall / Terry: the canonical salutation the texts use (title + last name, else first). */
export function salutationOf(row) {
  const name = String((row && row.customer_name) || '').trim();
  const parts = name.split(/\s+/).filter(Boolean);
  const title = String((row && row.title) || '').trim();
  if (title && parts.length > 1) return title.replace(/\.?$/, '.') + ' ' + cap(parts[parts.length - 1]);
  return cap(parts[0] || 'This customer');
}
function cap(w) { w = String(w || ''); return w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w; }

/* THE BALANCE CARD'S WORDS, PURE. */
export function balanceWords(f, who) {
  const left = f.remaining_loads;
  const head = who + ': ' + left + ' Senior deliver' + (left === 1 ? 'y' : 'ies') + ' left';
  const sched = f.loads.filter((l) => l.state === 'SCHEDULED').map((l) => l.load + ' on ' + l.date);
  const parts = [f.delivered_loads + ' of ' + f.promised_loads + ' delivered'];
  if (sched.length) parts.push('scheduled: delivery ' + sched.join(', delivery '));
  if (f.missing_loads) parts.push('deliveries ' + (f.promised_loads - f.missing_loads + 1) + ' to ' + f.promised_loads + ' are not set up yet');
  parts.push(f.past_hold ? 'held through ' + f.hold_through + ', which has passed' : 'held through ' + f.hold_through);
  /* loading-clarity-1: the SENIOR pile in pieces, 165 each delivery. */
  const p = f.pieces;
  if (p && p.season_pieces) {
    parts.push(p.per_delivery + ' pieces each delivery from the SENIOR pile' +
      (p.delivered.length ? '; ' + p.delivered_pieces + ' delivered (' + p.delivered.map((d) =>
        d.pieces === null ? 'not counted' : String(d.pieces)).join(' + ') + ')' : '') +
      ', about ' + p.left_pieces + ' of ' + p.season_pieces + ' left');
  }
  const tail = f.missing_loads ? 'Set up the rest of the Senior so nobody forgets them.'
    : (f.no_day_loads ? 'Paid on the first delivery. Pick a day for the next one when he asks.' : 'Every delivery left has a day.');
  return { title: head, detail: parts.join(' · ') + '. ' + tail };
}

/* CREATE THE LATER DELIVERIES A SENIOR IS MISSING, IDEMPOTENTLY. Returns { created: [orderIds], fulfilment }.
   `convert` (default true): a Senior still carrying its SENIOR item line is re-lined to one Junior-size
   delivery with its own Senior price kept as its override ($1,199 or $1,299, seniorPriceOf), so the planner plans
   delivery 1 as one delivery, not the
   whole Senior at once (the stopgap Josh Ginsworth's order was hand-set to on 2026-11-02). */
export async function ensureSeniorLoads(db, seniorOrderId, { actorId = 'operator', today = null, convert = true } = {}) {
  const senior = await seniorRow(db, seniorOrderId);
  if (!senior) return { ok: false, code: 'NOT_FOUND', says: 'No such order.' };
  const parent = await seniorOfLoad(db, seniorOrderId);
  if (parent) return { ok: false, code: 'IS_LATER_LOAD', says: 'That order is a later Senior delivery. Use the Senior order itself.',
    senior_order_id: parent.senior_order_id };
  if (DEAD.has(up(senior.order_status)) || senior.archived_at) {
    return { ok: false, code: 'SENIOR_CANCELED', says: 'That order is cancelled or archived.' };
  }
  const laters = await laterDeliveries(db, seniorOrderId);
  /* A Senior is recognised by its line, or by a Senior price it was sold at: today's $1,299 or the $1,199 before. */
  const seniorPriced = Number(senior.senior_lines) > 0 ||
    Pricing.isSeniorPriceCents(senior.amount_override_cents) || Pricing.isSeniorPriceCents(senior.amount_due_cents);
  if (!seniorPriced && !laters.length) {
    return { ok: false, code: 'NOT_A_SENIOR', says: 'That order is not a Senior ($1,299, $1,199 before 11/9, or a Senior line).' };
  }
  const price = seniorPriceOf(senior);
  const std = await getActiveStandards(db);
  const ts = nowIso();
  const statements = [];
  /* Delivery 1 re-lined: one Junior-size delivery, the price it was sold at kept. */
  if (convert && Number(senior.senior_lines) > 0) {
    const items = normalizeItems([{ package: 'JUNIOR', quantity: 1 }]).items;
    statements.push(...writeItemStatements(db, { orderId: senior.id, items, actorId, standardsRev: std.rev }).statements);
    statements.push(db.prepare(
      `UPDATE orders SET amount_due_cents = ?, amount_override_cents = ?, amount_override_reason = ?, updated_at = ? WHERE id = ?`
    ).bind(price, price,
      'SENIOR ' + dollarWords(price) + ' (a little more than three Juniors). Delivery 1 of 3: one Junior-size load; the whole ' +
      dollarWords(price) + ' is paid on this delivery. Deliveries 2 and 3 are $0.',
      ts, senior.id));
  }
  const have = new Set(laters.map((l) => l.load));
  const created = [];
  for (let n = 2; n <= SENIOR_LOADS; n++) {
    if (have.has(n)) continue;
    const id = newId('ord');
    const key = seniorLoadKey(senior.id, n);
    const reason = 'Senior delivery ' + n + ' of ' + SENIOR_LOADS + ', paid on delivery 1 (order ' + senior.id + '). No charge.';
    const each = Pricing.seniorDeliveryPieces(forWood(std, 'MEXICAN').packages) || 165;
    const note = 'SENIOR delivery: load ' + each + ' pieces from the shared SENIOR pile at the barn. Count them.\n' +
      'SENIOR delivery ' + n + ' of ' + SENIOR_LOADS + ' for ' + (senior.customer_name || 'this customer') +
      '. Paid on delivery 1. Pick a day when he asks for it.' + (senior.notes ? '\n' + senior.notes : '');
    statements.push(db.prepare(
      `INSERT INTO orders
         (id, canonical_key, customer_name, title, phone, email, address, package, service, service_defaulted,
          custom_pieces, amount_due_cents, amount_override_cents, amount_override_reason,
          expected_home, review_status, placement_access, time_window, time_commitment,
          notes, requested_date, planned_date, payment_preference, wood_type,
          pricing_treatment, pricing_reference_cents, pricing_set_by, pricing_set_at,
          distance_state, distance_fee_cents,
          geocode_status, geocode_place_id, geocode_lat, geocode_lng, geocode_checked_at,
          address_status, address_checked_for, address_formatted, address_provider, address_checked_at,
          preferred_driver_id, data_mode, order_status, created_at, updated_at)
       SELECT ?, ?, customer_name, title, phone, email, address, 'JUNIOR', COALESCE(service, 'STACKED'), 0,
              NULL, 0, 0, ?,
              expected_home, review_status, placement_access, time_window, time_commitment,
              ?, NULL, NULL, payment_preference, wood_type,
              ?, 0, ?, ?,
              CASE WHEN distance_state = 'LOCAL' THEN 'LOCAL' ELSE 'FEE_WAIVED' END, 0,
              geocode_status, geocode_place_id, geocode_lat, geocode_lng, geocode_checked_at,
              address_status, address_checked_for, address_formatted, address_provider, address_checked_at,
              preferred_driver_id, COALESCE(data_mode, 'PRODUCTION'), 'ACKNOWLEDGED', ?, ?
         FROM orders WHERE id = ?`
    ).bind(id, key, reason, note, SENIOR_LOAD_TREATMENT, actorId, ts, ts, ts, senior.id));
    statements.push(db.prepare(
      `INSERT INTO raw_order_sources
         (id, source_type, source_key, source_timestamp, raw_fingerprint, imported_at, raw_payload_json,
          canonical_order_id, review_flag, review_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
    ).bind(newId('raw'), SENIOR_LOAD_SOURCE, key, ts, key, ts,
      JSON.stringify({ senior_order_id: senior.id, load: n, of: SENIOR_LOADS, created_by: actorId }), id));
    const items = normalizeItems([{ package: 'JUNIOR', quantity: 1 }]).items;
    statements.push(...writeItemStatements(db, { orderId: id, items, actorId, standardsRev: std.rev }).statements);
    /* writeItemStatements re-prices from the line; a later delivery is paid on the Senior. */
    statements.push(db.prepare(`UPDATE orders SET amount_due_cents = 0, amount_override_cents = 0 WHERE id = ?`).bind(id));
    created.push({ order_id: id, load: n });
  }
  if (statements.length) {
    try {
      await db.batch(statements);
    } catch (e) {
      /* Two taps racing: the unique canonical_key / raw key refused the second. Nothing was half-written
         (a batch is one transaction); the first tap's deliveries stand. */
      if (!/UNIQUE/i.test(String(e && e.message))) throw e;
      return { ok: true, already: true, created: [], fulfilment: await seniorLoadsFor(db, seniorOrderId, { today }) };
    }
    await audit(db, { actorType: 'OPERATOR', actorId, action: 'SENIOR_LOADS_SET_UP', entityType: 'order',
      entityId: senior.id, before: { laters: laters.length },
      after: { created: created.map((c) => c.order_id), loads: SENIOR_LOADS } }).catch(() => null);
  }
  return { ok: true, already: !created.length, created, fulfilment: await seniorLoadsFor(db, seniorOrderId, { today }) };
}
