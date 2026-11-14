/* THE REFERRAL BONUS (driver pay rules, owner 2026-10-11).
 *
 * "A driver earns money for every order he refers: Junior $30, Sophomore $10, Freshman $4, Senior $100." The referrer is
 * the order's own `orders.preferred_driver_id` (the order sheet's "Referred by / goes with", pinned by referral-pins.mjs).
 * He earns it whoever actually drives the order, because it is a reward for bringing the customer, not for the drive.
 *
 *   BY PACKAGE      JUNIOR $30 · SOPHOMORE $10 · FRESHMAN $4 · SENIOR $100, times the line's quantity.
 *   SEVERAL LINES   an order with more than one package line earns the sum (Junior + Freshman = $34).
 *   CUSTOM          custom / fill-my-space lines earn nothing; a custom-only order earns no bonus unless a package applies.
 *   ONCE            one bonus per referred order, enforced by the UNIQUE index on driver_referral_bonuses.order_id (0097).
 *   WHEN            when the order is delivered (order_status COMPLETED), from REFERRAL_BONUS_FROM on. A delivery before the
 *                   rule existed is not paid by machinery: HSF has no record either way of what was settled by hand then.
 *   WHERE IT SHOWS  as its own line, "Referral bonus", in what HSF owes the driver: it rides in the pay record's existing
 *                   `bonus_cents` (with `bonus_reason` saying so) and the ledger row is stamped with that record, the same
 *                   mechanism review bonuses use (back-office.mjs releasePayForRoute). The day-money pay line reads the
 *                   same rows and shows it separately from the review bonus (day-money.mjs).
 *
 * Integer cents everywhere. A tip is never part of this. Pure arithmetic is exported for the tests and the screens. */
import { newId } from './db.mjs';
import { DOOR_REFERRAL_NOTE, DOOR_REFERRALS_PAID } from './door-referrals.mjs';

export const REFERRAL_BONUS_CENTS = Object.freeze({ JUNIOR: 3000, SOPHOMORE: 1000, FRESHMAN: 400, SENIOR: 10000 });
/* The first delivery day the machinery pays referrals for (the day after the owner set the rule). */
export const REFERRAL_BONUS_FROM = '2026-10-11';
export const REFERRAL_LABEL = 'Referral bonus';

/* The bonus for a list of order lines [{ package, quantity }] -> { cents, lines: [{ package, quantity, each_cents, cents }] }.
   Lines that are not one of the four packages (CUSTOM, unknown) are ignored: they earn nothing. */
export function referralBonusFor(items) {
  const lines = [];
  let cents = 0;
  for (const it of Array.isArray(items) ? items : []) {
    const pkg = String((it && it.package) || '').toUpperCase();
    const each = REFERRAL_BONUS_CENTS[pkg];
    const qty = Math.max(0, Math.floor(Number(it && it.quantity) || 0));
    if (!each || !qty) continue;
    lines.push({ package: pkg, quantity: qty, each_cents: each, cents: each * qty });
    cents += each * qty;
  }
  return { cents, lines };
}

const money = (c) => '$' + (Number(c || 0) % 100 === 0 ? String(Number(c || 0) / 100) : (Number(c || 0) / 100).toFixed(2));
export function referralWords(cents, count) {
  return REFERRAL_LABEL + ' ' + money(cents) + (count > 1 ? ' (' + count + ' orders)' : '');
}

/* DELIVERED REFERRED ORDERS, with their package lines, for one driver or for everyone. Each row says whether the
   ledger already holds it and, if so, which pay record took it. Reads only. */
export async function deliveredReferrals(db, { driverId = null } = {}) {
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id AS order_id, o.preferred_driver_id AS driver_id, o.customer_name, o.package AS order_package,
            COALESCE((SELECT MAX(r.route_date) FROM route_stops s JOIN routes r ON r.id = s.route_id
              WHERE s.order_id = o.id AND s.status = 'COMPLETE'), o.planned_date, o.requested_date) AS delivered_date,
            b.id AS bonus_id, b.amount_cents AS ledger_cents, b.status AS ledger_status, b.compensation_id
       FROM orders o
       LEFT JOIN driver_referral_bonuses b ON b.order_id = o.id
      WHERE o.preferred_driver_id IS NOT NULL AND o.order_status = 'COMPLETED' AND o.archived_at IS NULL
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
        /* A FRIEND NAMED AT THE DOOR (review-ref-1, owner 11/14): counted and shown to the driver, not paid until Bray
           says so (door-referrals.mjs DOOR_REFERRALS_PAID). */
        ${DOOR_REFERRALS_PAID ? '' : `AND COALESCE(o.preferred_driver_note, '') NOT LIKE '${DOOR_REFERRAL_NOTE}%'`}
        ${driverId ? 'AND o.preferred_driver_id = ?' : ''}`
  ).bind(...(driverId ? [driverId] : [])).all().catch(() => ({ results: [] }));
  if (!orders.length) return [];
  const ids = orders.map((o) => o.order_id);
  const items = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const { results: rows = [] } = await db.prepare(
      `SELECT order_id, package, quantity FROM order_items WHERE order_id IN (${slice.map(() => '?').join(',')})`
    ).bind(...slice).all().catch(() => ({ results: [] }));
    for (const r of rows) {
      if (!items.has(r.order_id)) items.set(r.order_id, []);
      items.get(r.order_id).push(r);
    }
  }
  return orders.map((o) => {
    /* An order with no item rows is a legacy one-package order. */
    const lines = items.get(o.order_id) || (o.order_package ? [{ package: o.order_package, quantity: 1 }] : []);
    const computed = referralBonusFor(lines);
    const cents = o.bonus_id ? Number(o.ledger_cents) : computed.cents;
    return { order_id: o.order_id, driver_id: o.driver_id, customer_name: o.customer_name,
      delivered_date: o.delivered_date || null, cents, lines: computed.lines,
      in_ledger: !!o.bonus_id, void: o.ledger_status === 'VOID', bonus_id: o.bonus_id || null,
      compensation_id: o.compensation_id || null };
  });
}

/* Write the ledger rows for delivered referred orders that do not have one (one per order, by the UNIQUE index, so a
   replay or a race inserts nothing twice). Returns how many were added. A failure is "added none": pay still releases. */
export async function recordReferralBonuses(db, { driverId = null, now = new Date().toISOString() } = {}) {
  let added = 0;
  const rows = await deliveredReferrals(db, { driverId }).catch(() => []);
  for (const r of rows) {
    if (r.in_ledger || !r.cents || !r.delivered_date || r.delivered_date < REFERRAL_BONUS_FROM) continue;
    try {
      const res = await db.prepare(
        `INSERT INTO driver_referral_bonuses (id, order_id, driver_id, amount_cents, breakdown_json, delivered_date, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'EARNED', ?)
         ON CONFLICT(order_id) DO NOTHING`
      ).bind(newId('rfb'), r.order_id, r.driver_id, r.cents, JSON.stringify(r.lines), r.delivered_date, now).run();
      if (res && res.meta && res.meta.changes) added += 1;
    } catch { /* the index, or the table not there yet: nothing counted */ }
  }
  return added;
}

/* What is earned and not yet in a pay packet, for pay release: ledger rows (after recordReferralBonuses). */
export async function unpaidReferralBonuses(db, driverId) {
  const { results = [] } = await db.prepare(
    `SELECT id, order_id, amount_cents FROM driver_referral_bonuses
      WHERE driver_id = ? AND status = 'EARNED' AND compensation_id IS NULL ORDER BY created_at, id`
  ).bind(driverId).all().catch(() => ({ results: [] }));
  return results;
}

/* The same, for a READ (the day's pay line before any pay record exists): delivered since the rule, not yet stamped.
   Nothing is written. Ledger rows that are void are left out. */
export async function earnedReferralRows(db) {
  const rows = await deliveredReferrals(db).catch(() => []);
  /* A referral Bray GRANTED by hand (a ledger row on an order delivered before the rule) is earned like any other. */
  return rows.filter((r) => !r.void && r.cents > 0 && r.delivered_date && (r.in_ledger || r.delivered_date >= REFERRAL_BONUS_FROM));
}

/* "PAY THIS REFERRAL" (day close-out, owner 2026-10-12): the rule starts on REFERRAL_BONUS_FROM, and a referral delivered
   before it is not paid by machinery because HSF cannot know what was settled by hand then. Bray may say "pay this one":
   that is a ledger row on the order, exactly like an automatic one (one per order, by the UNIQUE index in 0097), earned and
   not yet in a pay packet. Granting twice changes nothing. A void row is revived only while no pay record has taken it. */
export async function grantReferral(db, orderId, { by = 'operator', now = new Date().toISOString() } = {}) {
  const rows = (await deliveredReferrals(db).catch(() => [])).filter((r) => r.order_id === orderId);
  const r = rows[0];
  if (!r) return { ok: false, code: 'NOT_A_DELIVERED_REFERRAL', message: 'That order is not a delivered order a driver referred.' };
  if (!r.cents) return { ok: false, code: 'NO_BONUS_FOR_THIS_ORDER', message: 'A custom order earns no referral bonus.' };
  if (r.in_ledger && !r.void) return { ok: true, already: true, cents: r.cents, bonus_id: r.bonus_id };
  if (r.in_ledger && r.void) {
    if (r.compensation_id) return { ok: false, code: 'ALREADY_IN_A_PAY_RECORD', message: 'That bonus was already taken into a pay record.' };
    await db.prepare(`UPDATE driver_referral_bonuses SET status = 'EARNED' WHERE id = ? AND compensation_id IS NULL`).bind(r.bonus_id).run();
    return { ok: true, revived: true, cents: r.cents, bonus_id: r.bonus_id };
  }
  const id = newId('rfb');
  await db.prepare(
    `INSERT INTO driver_referral_bonuses (id, order_id, driver_id, amount_cents, breakdown_json, delivered_date, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'EARNED', ?) ON CONFLICT(order_id) DO NOTHING`
  ).bind(id, r.order_id, r.driver_id, r.cents, JSON.stringify(r.lines), r.delivered_date, now).run();
  return { ok: true, granted: true, cents: r.cents, bonus_id: id, by };
}

/* Take a granted referral back before it is in a pay record. Nothing is deleted: the row is void, and can be granted again. */
export async function revokeReferral(db, orderId) {
  const rows = (await deliveredReferrals(db).catch(() => [])).filter((r) => r.order_id === orderId);
  const r = rows[0];
  if (!r || !r.in_ledger) return { ok: true, already: true };
  if (r.compensation_id) return { ok: false, code: 'ALREADY_IN_A_PAY_RECORD', message: 'That bonus is already in a pay record, so it cannot be taken back here.' };
  await db.prepare(`UPDATE driver_referral_bonuses SET status = 'VOID' WHERE id = ? AND compensation_id IS NULL`).bind(r.bonus_id).run();
  return { ok: true, revoked: true };
}
