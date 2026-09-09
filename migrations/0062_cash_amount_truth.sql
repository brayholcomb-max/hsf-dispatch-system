/* 5.0H.75 — WHAT WE EXPECTED IS NOT WHAT HE HAS.
 *
 * FINISH DAY created a cash-custody row using
 *
 *     COALESCE(verified_amount_cents, finalized_amount_cents, amount_due_cents)
 *
 * so a driver tapping CASH on a $295 delivery, with nobody recording what he
 * was actually handed, produced the sentence "$295 IN CASH IS STILL WITH A
 * DRIVER". HSF had no such evidence. The customer may have paid $300 and been
 * owed change, or $280 with the rest to follow, or the driver may have been
 * paid partly in cash and partly another way.
 *
 * That is the exact financial-truth collapse the back office was built to
 * prevent, arriving through the one door nobody was watching, and it is worse
 * than an unknown because it looks like a fact.
 *
 * THREE COLUMNS, THREE DIFFERENT STATEMENTS:
 *   expected_cents   what the customer owed. HSF knows this.
 *   amount_cents     the best figure available, kept because the column is
 *                    NOT NULL and older rows carry it.
 *   amount_source    which of those the amount actually is. Only VERIFIED
 *                    means somebody counted it.
 *
 * NOTHING HISTORICAL IS REWRITTEN. Rows created before this migration have no
 * amount_source, and the readers treat an absent source as unverified — which
 * is the truth about them, because nobody counted that money either.
 */
ALTER TABLE cash_custody ADD COLUMN expected_cents INTEGER;
ALTER TABLE cash_custody ADD COLUMN amount_source TEXT;
