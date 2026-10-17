/* Mr./Ms. CARRIES OVER TO THE SAME CUSTOMER'S FUTURE ORDERS AND TEXTS (owner 2026-10-16, release C).
 *
 * A title is stored per order, so a returning customer's next order would start as "not known". The owner's
 * rule (10/16, replacing the 10/06 "only through a confirmed identity"): a RECORDED title carries to the same
 * person's new orders, and reorder texts use it.
 *
 * RECORDED means somebody stated it: the order arrived with it, or the Operator set it on the order (or it was
 * carried here from one of those). orders.title only ever holds Mr. / Ms. / NULL (storableTitle), and the
 * obvious-name greeting ("Silas McFarrow" is "Mr. McFarrow") is computed at render and never stored, so an
 * inferred guess can never become a recorded title. A legacy "Mrs."/"Miss" reads as Ms.; an inactive "Dr." is
 * no title.
 *
 * THE SAME PERSON, NOT THE SAME HOUSEHOLD. A title belongs to one of:
 *   - an earlier order on the same phone (normalized, 10 digits) whose first name EQUALS the new order's first
 *     name (case-insensitive equality, never similarity). A spouse ordering on the shared household phone has a
 *     different first name, so nothing of the other person's carries;
 *   - an order the owner CONFIRMED as this phone's customer identity (purchase_evidence_links, state CONFIRMED,
 *     decision YES, owner_confirmed = 1; migration 0083) when the identity's first name equals the new order's.
 * Production data only: orders with data_mode PRODUCTION and no practice session; production identities and
 * links. Nothing is matched by name similarity or by a phone alone.
 *
 * WHICH TITLE, WHEN THERE IS MORE THAN ONE.
 *   - THE OPERATOR'S EDIT IS THE NEWEST WORD. Changing the title on any one of the person's orders (the Operator
 *     order edit writes order_changes field 'title') supersedes every title recorded before that edit. So
 *     correcting one order is what future orders inherit, with no second copy of the title to keep in step
 *     (customer_identities has no title column and gets none: an identity row exists only for confirmed legacy
 *     customers, so a column there would miss most people and would be a second truth to drift). Clearing the
 *     title to NOT KNOWN supersedes too: nothing carries until a title is recorded again.
 *   - Of what remains, ONE title carries. Two different titles stated for the same person with no edit after
 *     them is a CONFLICT and carries nothing (the greeting then follows the ordinary rule).
 *   - `latest` is the most recently recorded of what remains: reorder texts greet with it (owner: "the customer's
 *     latest recorded title"), even when older orders disagree.
 *
 * A title somebody typed on the new order always wins; the carry only fills a blank. */
import { normalizePhone } from './canonical.mjs';
import { customerNameParts, normalizeTitle, TITLE_CHOICES } from './customer-name.mjs';

const firstOf = (name) => String(customerNameParts(name).first_name || '').toLowerCase();
const activeTitle = (t) => { const n = normalizeTitle(t); return TITLE_CHOICES.includes(n) ? n : null; };
const phoneKey = (p) => { const k = normalizePhone(p || ''); return k.length === 10 ? k : null; };

/* EVERY RECORDED TITLE, READ ONCE (two round trips), so a queue of reorder texts costs the same as one order.
   Rows: production orders that carry a title or whose title the Operator ever changed. */
export async function loadTitleBook(db) {
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.title, o.phone, o.created_at,
            (SELECT MAX(c.created_at) FROM order_changes c WHERE c.order_id = o.id AND c.field = 'title') AS title_edited_at
       FROM orders o
      WHERE COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
        AND ((o.title IS NOT NULL AND TRIM(o.title) != '')
             OR EXISTS (SELECT 1 FROM order_changes c WHERE c.order_id = o.id AND c.field = 'title'))`).all()
    .catch(() => ({ results: [] }));
  const { results: links = [] } = await db.prepare(
    `SELECT l.phone_key, l.submission_key, ci.id AS identity_id, ci.canonical_name
       FROM purchase_evidence_links l
       JOIN customer_identities ci ON ci.id = l.identity_id AND ci.phone_key = l.phone_key
      WHERE l.state = 'CONFIRMED' AND l.decision = 'YES' AND l.owner_confirmed = 1
        AND COALESCE(l.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND COALESCE(ci.data_mode, 'PRODUCTION') = 'PRODUCTION'`).all()
    .catch(() => ({ results: [] }));
  const byId = new Map(), byPhone = new Map(), identities = new Map();
  for (const o of orders) {
    const rec = { id: o.id, first: firstOf(o.customer_name), title: activeTitle(o.title),
      edited_at: o.title_edited_at || null,
      recorded_at: [o.created_at, o.title_edited_at].filter(Boolean).sort().pop() || '' };
    byId.set(o.id, rec);
    const k = phoneKey(o.phone);
    if (k) byPhone.set(k, (byPhone.get(k) || []).concat(rec));
  }
  for (const l of links) {
    const cur = identities.get(l.phone_key) || { id: l.identity_id, first: firstOf(l.canonical_name), orders: new Set() };
    if (l.submission_key) cur.orders.add(l.submission_key);
    identities.set(l.phone_key, cur);
  }
  return { byId, byPhone, identities };
}

/* The recorded title for the person with this phone and name, from a loaded book.
   { title, latest, why, from_orders, latest_order_id, identity_id } */
export function titleForPerson(book, { phone, customer_name: name } = {}) {
  const none = (why, extra = {}) => ({ title: null, latest: null, why, from_orders: [], latest_order_id: null,
    identity_id: null, ...extra });
  const pk = phoneKey(phone);
  if (!pk) return none('NO_PHONE');
  const onPhone = book.byPhone.get(pk) || [];
  const ident = book.identities.get(pk) || null;
  const linked = ident ? [...ident.orders].map((id) => book.byId.get(id)).filter(Boolean) : [];
  const anyRecorded = onPhone.length > 0 || linked.length > 0;
  const first = firstOf(name);
  if (!first) return none(anyRecorded ? 'NO_FIRST_NAME' : 'NO_KNOWN_TITLE');
  const mine = new Map();
  for (const o of onPhone) if (o.first === first) mine.set(o.id, o);
  const viaIdentity = !!(ident && ident.first === first && linked.length);
  if (viaIdentity) for (const o of linked) mine.set(o.id, o);
  if (!mine.size) return none(anyRecorded ? 'DIFFERENT_PERSON_ON_PHONE' : 'NO_KNOWN_TITLE');

  const list = [...mine.values()];
  const lastEdit = list.map((o) => o.edited_at).filter(Boolean).sort().pop() || null;
  const live = list.filter((o) => o.title && (!lastEdit || o.recorded_at >= lastEdit))
    .sort((a, b) => (a.recorded_at < b.recorded_at ? 1 : a.recorded_at > b.recorded_at ? -1 : (a.id < b.id ? 1 : -1)));
  const identity_id = viaIdentity ? ident.id : null;
  if (!live.length) return none(lastEdit ? 'CLEARED_BY_OPERATOR' : 'NO_KNOWN_TITLE', { identity_id });
  const titles = [...new Set(live.map((o) => o.title))];
  const latest = { latest: live[0].title, latest_order_id: live[0].id };
  if (titles.length > 1) return none('CONFLICTING_TITLES', { ...latest, identity_id });
  return { title: titles[0], why: lastEdit ? 'OPERATOR_EDIT' : (viaIdentity ? 'SAME_PERSON_OR_CONFIRMED_IDENTITY' : 'SAME_PERSON'),
    from_orders: live.map((o) => o.id), identity_id, ...latest };
}

/* What a NEW order with no title of its own inherits (orders.mjs importRawOrder). */
export async function carriedTitle(db, person = {}) {
  return titleForPerson(await loadTitleBook(db), person);
}
