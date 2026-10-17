/* ONE ORDER, TWO TRUCKLOADS (day-before-style-1, owner 2026-10-16).

   HOW A TWO-TRIP ORDER EXISTS TODAY. There is no "trip" table. When one customer's order is too big for one load, the
   owner splits it by hand into TWO orders:

     the first trip   amount_override_cents = 0, amount_override_reason names the paying order's id
                      ("First truckload of order ord_... (3 Juniors, $885). Paid on the last trip, not here.")
     the paying trip  the whole total as its override, and its reason names the first trip's id
                      ("Whole order: 3 Juniors $885 in 2 trips. ... First trip: ord_... ($0).")

   THE PAIR IS RECOGNISED ONLY WHEN EACH NAMES THE OTHER. One order mentioning another's id is a note; two orders
   naming each other, one of them at exactly $0, is the split. Nothing is inferred from the customer's name, phone,
   package or notes, and anything less than that exact shape is not a pair (the day-before card then asks a person to
   write the text by hand rather than guessing).

   Pure helpers plus one read; nothing here writes. */

const ORDER_ID = /\bord_[A-Za-z0-9]+\b/g;

/* The order ids a reason mentions, other than the order's own. */
export function mentionedOrderIds(order) {
  const own = order && order.id;
  const found = String((order && order.amount_override_reason) || '').match(ORDER_ID) || [];
  return [...new Set(found.filter((id) => id !== own))];
}

const cents = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
export const isZeroTrip = (order) => cents(order && order.amount_override_cents) === 0;

/* Is `a` the split partner of `b`? Each names the other, and exactly one of them is the $0 trip. */
export function arePartners(a, b) {
  if (!a || !b || !a.id || !b.id || a.id === b.id) return false;
  if (!mentionedOrderIds(a).includes(b.id) || !mentionedOrderIds(b).includes(a.id)) return false;
  return isZeroTrip(a) !== isZeroTrip(b);
}

/* { first, paying } for two partner orders, whichever order they are given in. */
export function pairRoles(a, b) {
  return isZeroTrip(a) ? { first: a, paying: b } : { first: b, paying: a };
}

/* The split partner of one order, read from the database, or null. */
export async function splitPartner(db, order) {
  for (const id of mentionedOrderIds(order)) {
    const other = await db.prepare(
      `SELECT id, amount_override_cents, amount_override_reason FROM orders WHERE id = ? AND archived_at IS NULL`)
      .bind(id).first().catch(() => null);
    if (other && arePartners(order, other)) return other;
  }
  return null;
}
