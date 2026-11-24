/* IS THIS ORDER ONE SENIOR DELIVERY, AND WHICH ONE (loading-clarity-1, owner Bray 2026-11-24 noon).
 *
 * "There are severe problems with this senior feature, considering the planning of delivering it and also the
 * amount." Warrick Chalmers was told a Junior (160) at a Senior customer and should have brought a little more. A Senior is
 * 3.1 Juniors for the season, held at the barn on ONE shared SENIOR pile, brought in 3 deliveries; each delivery is
 * 165 pieces of secondary wood (Pricing.seniorDeliveryPieces), even when an earlier one was a little more.
 *
 * HOW A SENIOR DELIVERY LOOKS IN THE DATA TODAY (senior-loads-1, fee-senior-1), read here and nowhere else:
 *   delivery 2 and 3  pricing_treatment SENIOR_LOAD, canonical_key `senior-load:<senior order>:<n>`, one JUNIOR line, $0
 *   delivery 1        the Senior order itself after ensureSeniorLoads: one JUNIOR line, amount_override_cents a Senior
 *                     price ($1,299, or $1,199 before 11/9) and a reason that says SENIOR ("This is delivery 1 of 3")
 *   not set up yet    an order still carrying its SENIOR line: it is still ONE delivery (the first), never 3.1 Juniors
 * Pure: no database. Any order row (or a part of one) may be passed; a row without these fields is not a Senior. */
import Pricing from '../../pricing.js';

const LOAD_KEY = /^senior-load:[^:]+:(\d+)$/;
const NTH = /delivery\s+(\d)\s+of\s+(\d)/i;
const up = (v) => String(v || '').toUpperCase().trim();

function linesOf(order, items) {
  const list = Array.isArray(items) && items.length ? items
    : (Array.isArray(order && order.items) && order.items.length ? order.items : null);
  if (list) return list.map((l) => ({ package: up(l.package), quantity: Number(l.quantity) || 1 }));
  return order && order.package ? [{ package: up(order.package), quantity: 1 }] : [];
}

/* null, or { load: 1..3 | null, of: 3 }. */
export function seniorDeliveryOf(order, items = null) {
  if (!order || typeof order !== 'object') return null;
  const of = Pricing.SENIOR_LOADS;
  const nth = (txt, dflt) => {
    const m = NTH.exec(String(txt || ''));
    const n = m ? Number(m[1]) : dflt;
    return n >= 1 && n <= of ? n : dflt;
  };
  const key = LOAD_KEY.exec(String(order.canonical_key || ''));
  if (up(order.pricing_treatment) === 'SENIOR_LOAD' || key) {
    return { load: key ? Number(key[1]) : nth(order.amount_override_reason, null), of };
  }
  const lines = linesOf(order, items);
  if (lines.some((l) => l.package === 'SENIOR')) return { load: 1, of };
  const oneJunior = lines.length === 1 && lines[0].package === 'JUNIOR' && lines[0].quantity === 1;
  if (oneJunior && Pricing.isSeniorPriceCents(order.amount_override_cents) &&
      /\bSENIOR\b/i.test(String(order.amount_override_reason || ''))) {
    return { load: nth(order.amount_override_reason, 1), of };
  }
  return null;
}

/* The pieces and the truck of one Senior delivery in this wood's packages (165 and 1.033 in secondary wood). */
export function seniorDeliverySize(packages) {
  return { pieces: Pricing.seniorDeliveryPieces(packages), je: Pricing.seniorDeliveryJe(packages) };
}
