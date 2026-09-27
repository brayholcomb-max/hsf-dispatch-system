/* A PAST SALE: WHAT WAS ORDERED AND WHAT MONEY CAME IN. THAT IS ALL (Revenue Truth 2, 2026-09-27).
 *
 * The owner's rule for a delivery that already happened and never reached the app: the minimum
 * business truth is (1) what was ordered and (2) how much money came in. Nothing else is required.
 * No address, no phone, no window, no route, no geocode, no driver phone.
 *
 * Found on 2026-09-27: a driver's own mother took a Sophomore on Saturday and paid $109 by Venmo.
 * It is in the owner's Revenue Track and nowhere in HSF, and the only way to record a sale was to
 * create an ORDER, which wants an address and a phone nobody has. Inventing them would put a fake
 * customer into routing, staffing, day-before texts and follow-ups.
 *
 * So a past sale is STRUCTURALLY not an order. It is one revenue_entries row with no order_id:
 *   no order row      -> never on TODAY, a route, a staffing count, a message queue, a distance check
 *   source_type       'PAST_SALE'
 *   description       the items, in words ("1x Sophomore")
 *   provenance_json   { kind: 'HISTORICAL_SALE', items, due/paid/tip/reference cents, source_ref }
 *
 * MONEY RULES are the ledger's own, not new ones:
 *   - Paid over the price is recorded as paid, and the excess is an UNCLASSIFIED difference until a
 *     person says what it was (a tip is the driver's; a rack is HSF's). It never silently counts.
 *   - A stated tip is kept in tip_cents and is never HSF revenue.
 *   - $0 with nothing owed is a complimentary make-good: counted as a delivery, never as revenue.
 *
 * DUPLICATES. A historical entry must not double the year. Two defences:
 *   - source_ref (e.g. "revenue-track-v2:2026:row36") or an idempotency_key becomes a UNIQUE
 *     source_key, so the same ledger row or the same form submission can only land once.
 *   - Before writing, likely duplicates are looked for (same money within 3 days, and a similar
 *     name or a missing one). If any exist the caller gets POSSIBLE_DUPLICATE and must confirm.
 *     A missing phone or address never blocks anything. */

import { newId, nowIso, dollarStringFromCents, audit } from './db.mjs';
import { normalizeItems, priceItems, itemsSummary } from './order-items.mjs';
import { getActiveStandards } from './standards.mjs';
import { businessToday, addDays } from './business-date.mjs';

export const PAYMENT_METHODS = ['CASH', 'CHECK', 'VENMO', 'ZELLE', 'OTHER'];

export function centsFrom(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  const s = String(v).replace(/[$,\s]/g, '');
  if (!/^\d*\.?\d{0,2}$/.test(s) || s === '' || s === '.') return null;
  const [w, f = ''] = s.split('.');
  return Number(w || 0) * 100 + Number((f + '00').slice(0, 2));
}

/* Names are compared loosely on purpose: "Smyth" and "Smith" are one person until proven
   otherwise, and a ledger written by hand spells people differently from week to week. */
const tokens = (name) => String(name || '').toLowerCase().replace(/[^a-z\s]/g, ' ')
  .split(/\s+/).filter((t) => t.length >= 2);
function lev(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[m][n];
}
/* The LAST name decides: "Ann Smyth" and "Ann Smith" are one person, "Ann Jones" is not.
   A one-word name ("Kevin") is compared with every word of the other. */
const close = (x, y) => x === y ||
  (x.length >= 4 && y.length >= 4 && lev(x, y) <= (Math.min(x.length, y.length) >= 6 ? 2 : 1));
export function namesSimilar(a, b) {
  const A = tokens(a).filter((t) => t.length >= 3), B = tokens(b).filter((t) => t.length >= 3);
  if (!A.length || !B.length) return false;
  if (A.length === 1 || B.length === 1) {
    const [one, many] = A.length === 1 ? [A[0], B] : [B[0], A];
    return many.some((y) => close(one, y));
  }
  return close(A[A.length - 1], B[B.length - 1]);
}

/* Validate and shape the request. Returns { error } or { sale }. Pure: no database. */
export function shapeSale(body, today = businessToday()) {
  const rawItems = Array.isArray(body.items) && body.items.length ? body.items
    : (body.package ? [{ package: body.package, quantity: body.quantity || 1,
        custom_pieces: body.custom_pieces ?? null }] : null);
  if (!rawItems) return { error: 'What was ordered? Choose a package.' };
  const norm = normalizeItems(rawItems.map((i) => ({ ...i, quantity: Number(i.quantity || 1) })),
    { unmeasuredCustom: true });
  if (norm.error) return { error: norm.error };

  const received = centsFrom(body.received ?? body.money_received);
  if (received === null) return { error: 'How much money came in? Enter $0 if it was free.' };
  if (received < 0) return { error: 'Money received cannot be negative.' };
  const due = centsFrom(body.due);
  if (due !== null && due < 0) return { error: 'The price cannot be negative.' };
  const tip = centsFrom(body.tip);
  if (tip !== null && tip < 0) return { error: 'A tip cannot be negative.' };

  const date = String(body.occurred_date || body.date || '').trim() || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'The date must look like 2026-09-26.' };
  if (date > today) return { error: 'A past sale cannot be dated in the future.' };

  const method = String(body.payment_method || '').toUpperCase().trim() || null;
  if (method && !PAYMENT_METHODS.includes(method)) {
    return { error: 'Payment method must be one of ' + PAYMENT_METHODS.join(', ') + '.' };
  }
  const name = String(body.customer_name || '').trim().replace(/\s+/g, ' ') || null;
  const ref = String(body.source_ref || '').trim() || null;
  const idem = String(body.idempotency_key || '').trim() || null;
  return { sale: {
    items: norm.items, received, due, tip, date, method, name,
    driver_id: String(body.driver_id || '').trim() || null,
    note: String(body.note || '').trim() || null,
    source_ref: ref,
    source_key: ref ? 'past-sale:ref:' + ref : (idem ? 'past-sale:key:' + idem : null)
  } };
}

/* The ledger figures for a sale, by the same rules every other entry follows. */
export function moneyFor(sale) {
  const amount = sale.due !== null ? sale.due : sale.received;
  const received = sale.received;
  const free = amount === 0 && received === 0;
  const over = received > amount ? received - amount : 0;
  const status = free ? 'NO_PAYMENT_DUE'
    : (received >= amount ? 'RECEIVED' : (received > 0 ? 'PARTIAL' : 'UNPAID'));
  return { amount, received, status, free, over,
    charge_kind: free ? 'COMPLIMENTARY' : 'CHARGED' };
}

export async function possibleDuplicates(db, sale) {
  const m = moneyFor(sale);
  const { results = [] } = await db.prepare(
    `SELECT id, occurred_date, amount_cents, received_cents, customer_name, description,
            source_type, order_id
       FROM revenue_entries
      WHERE data_mode = 'PRODUCTION' AND status != 'VOID'
        AND occurred_date BETWEEN ? AND ?
        AND (amount_cents = ? OR received_cents = ? OR COALESCE(paid_raw_cents, -1) = ?)
      ORDER BY occurred_date DESC LIMIT 25`
  ).bind(addDays(sale.date, -3), addDays(sale.date, 3), m.amount, m.received, m.received).all();
  return results.filter((r) => !sale.name || !r.customer_name || namesSimilar(sale.name, r.customer_name))
    .map((r) => ({
      id: r.id, date: r.occurred_date, customer_name: r.customer_name,
      what: r.description || (r.order_id ? 'delivery ' + r.order_id : r.source_type),
      amount_display: dollarStringFromCents(r.amount_cents),
      received_display: dollarStringFromCents(r.received_cents),
      why: !sale.name || !r.customer_name
        ? 'Same money within 3 days, and a name is missing on one side.'
        : 'Same money within 3 days and a similar name.'
    }));
}

export async function recordPastSale(db, body, actorId) {
  const shaped = shapeSale(body);
  if (shaped.error) return { status: 400, error: shaped.error };
  const sale = shaped.sale;

  if (sale.source_key) {
    const same = await db.prepare(
      `SELECT id, amount_cents, received_cents FROM revenue_entries WHERE source_key = ?`
    ).bind(sale.source_key).first();
    if (same) {
      return { status: 200, body: { recorded: false, already: true, id: same.id,
        note: 'This sale is already recorded. Nothing was counted twice.' } };
    }
  }

  if (!body.confirm_not_duplicate) {
    const dups = await possibleDuplicates(db, sale);
    if (dups.length) {
      return { status: 409, code: 'POSSIBLE_DUPLICATE',
        error: 'This might already be recorded. Check the list, then save again only if it is a different sale.',
        extra: { possible_duplicates: dups } };
    }
  }

  const std = await getActiveStandards(db);
  let reference = null;
  try { reference = priceItems(std, sale.items, { service: 'STACKED' }).amount_due_cents; } catch { /* custom */ }
  const m = moneyFor(sale);
  const words = itemsSummary(sale.items);
  const ts = nowIso();
  const id = newId('rev');
  const provenance = {
    kind: 'HISTORICAL_SALE', rule: 'Past sale: what was ordered and the money that came in.',
    items: sale.items, due_cents: sale.due, paid_cents: sale.received, tip_cents: sale.tip,
    reference_value_cents: reference, source_ref: sale.source_ref,
    confirmed_not_duplicate: !!body.confirm_not_duplicate
  };
  await db.prepare(
    `INSERT INTO revenue_entries
       (id, occurred_date, amount_cents, received_cents, status, payment_method,
        source_type, source_ref, order_id, customer_name, description,
        data_mode, created_by, created_at, updated_at, note,
        difference_cents, difference_class, difference_note,
        source_key, charge_kind, tip_cents, driver_id, due_raw_cents, paid_raw_cents,
        reference_value_cents, payment_date, payment_verification_source, provenance_json)
     VALUES (?,?,?,?,?,?, 'PAST_SALE', ?, NULL, ?, ?, 'PRODUCTION', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL_STATEMENT', ?)`
  ).bind(id, sale.date, m.amount, m.received, m.status, sale.method,
    sale.source_ref, sale.name, words, actorId || 'OPERATOR', ts, ts, sale.note,
    m.over || null, m.over ? 'UNCLASSIFIED' : null,
    m.over ? 'Paid ' + dollarStringFromCents(m.received) + ' against ' + dollarStringFromCents(m.amount) +
      '. The extra is not counted until someone says what it was.' : null,
    sale.source_key, m.charge_kind, sale.tip, sale.driver_id, sale.due, sale.received,
    reference, sale.date, JSON.stringify(provenance)).run();

  await audit(db, { actorType: 'OPERATOR', actorId: actorId || 'OPERATOR', action: 'PAST_SALE_RECORDED',
    entityType: 'revenue_entry', entityId: id, before: null,
    after: { date: sale.date, items: words, amount_cents: m.amount, received_cents: m.received,
             tip_cents: sale.tip, source_ref: sale.source_ref } });

  return { status: 200, body: {
    recorded: true, id, date: sale.date, what: words,
    counted_display: dollarStringFromCents(m.free ? 0 : Math.min(m.amount, m.received)),
    received_display: dollarStringFromCents(m.received),
    status: m.status,
    needs_decision_display: m.over ? dollarStringFromCents(m.over) : null,
    note: m.free ? 'Recorded as a free delivery. It counts as a delivery, not as revenue.'
      : (m.over ? 'Recorded. The extra ' + dollarStringFromCents(m.over) +
          ' waits on the money screen until someone says what it was.' : 'Recorded.'),
    not_created: 'No order, route stop, staffing need or customer message was created.'
  } };
}
