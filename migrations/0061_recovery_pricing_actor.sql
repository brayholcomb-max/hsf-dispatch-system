/* 5.0H.73 — WHO DECIDED THE PRICE OF A MAKE-GOOD, AND WHEN.
 *
 * `orders` has carried pricing_set_by and pricing_set_at since 0059.
 * `service_recovery` did not, so a make-up delivery could be marked
 * complimentary with nobody's name against the decision.
 *
 * A free delivery is a real business decision. Six months later "why did we
 * give away a load" has to have an answer, and the answer is a person and a
 * date. Nullable, because rows created before this column existed genuinely do
 * not know, and inventing a name would be worse than an empty one.
 */
ALTER TABLE service_recovery ADD COLUMN pricing_set_by TEXT;
ALTER TABLE service_recovery ADD COLUMN pricing_set_at TEXT;
