/* A KNOWN TITLE CARRIES INTO A NEW ORDER ONLY THROUGH A CONFIRMED IDENTITY (owner 2026-10-06).
 *
 * A title is stored per order, so a returning customer's next order would start as "not known". The
 * owner's answer: carry it, but ONLY when the new order is confidently the same canonical customer.
 *
 * CONFIDENT MEANS ALL OF THIS (legacy linkage, migration 0083):
 *   - the new order's phone resolves to exactly ONE customer_identities row (production);
 *   - that identity has at least one purchase_evidence_links row the owner CONFIRMED
 *     (state CONFIRMED, decision YES, owner_confirmed = 1); a SUGGESTED, LATER or REJECTED link proves
 *     nothing and carries nothing;
 *   - the app orders those confirmed links point at (submission_key = the order id) recorded exactly
 *     ONE active title between them (Mr. or Ms.); two different titles, or only an inactive one such as
 *     "Dr.", carry nothing;
 *   - THE SAME PERSON, NOT THE SAME HOUSEHOLD: the new order's first name equals the identity's first
 *     name. A shared household phone (a spouse ordering on the same number) is a different person, so
 *     nothing carries. This is an equality check on top of the confirmed link, never a similarity match.
 *
 * NEVER: by name similarity, by a phone alone, by an unconfirmed or ambiguous link, or by guessing.
 * Anything short of the rule above leaves the title NOT KNOWN, which greets by first name.
 *
 * A title somebody typed on the new order always wins; this only fills a blank. */
import { normalizePhone } from './canonical.mjs';
import { customerNameParts, normalizeTitle, TITLE_CHOICES } from './customer-name.mjs';

export async function carriedTitle(db, { phone, customer_name: name } = {}) {
  const none = (why) => ({ title: null, why, identity_id: null });
  const pk = normalizePhone(phone || '');
  if (!pk || pk.length !== 10) return none('NO_PHONE');
  const { results: ids = [] } = await db.prepare(
    `SELECT id, canonical_name FROM customer_identities
      WHERE phone_key = ? AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`).bind(pk).all()
    .catch(() => ({ results: [] }));
  if (!ids.length) return none('NO_IDENTITY');
  if (ids.length > 1) return none('AMBIGUOUS_IDENTITY');
  const identity = ids[0];
  const { results: links = [] } = await db.prepare(
    `SELECT submission_key FROM purchase_evidence_links
      WHERE identity_id = ? AND phone_key = ? AND state = 'CONFIRMED' AND decision = 'YES' AND owner_confirmed = 1
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`).bind(identity.id, pk).all()
    .catch(() => ({ results: [] }));
  if (!links.length) return none('UNCONFIRMED_IDENTITY');
  const keys = [...new Set(links.map((l) => l.submission_key).filter(Boolean))];
  const { results: prior = [] } = await db.prepare(
    `SELECT title FROM orders WHERE id IN (${keys.map(() => '?').join(',')}) AND title IS NOT NULL`)
    .bind(...keys).all().catch(() => ({ results: [] }));
  const titles = [...new Set(prior.map((o) => normalizeTitle(o.title)).filter((t) => TITLE_CHOICES.includes(t)))];
  if (!titles.length) return none('NO_KNOWN_TITLE');
  if (titles.length > 1) return none('CONFLICTING_TITLES');
  const first = (n) => String(customerNameParts(n).first_name || '').toLowerCase();
  if (!first(name) || first(name) !== first(identity.canonical_name)) return none('DIFFERENT_PERSON_ON_PHONE');
  return { title: titles[0], why: 'CONFIRMED_IDENTITY', identity_id: identity.id };
}
