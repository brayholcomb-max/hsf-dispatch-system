/* Pass 5.0H.27 — the price the customer was actually shown.

   HSF has always had two money figures on an order: what the standards say it
   costs (`amount_due_cents`) and what it finally came to after the driver was
   at the door (`route_stops.finalized_amount_cents`). It never had the first
   one: WHAT THE CUSTOMER AGREED TO.

   That gap has already cost real work. Sarah Rollingham submitted $106.27 from
   the website; the formula computed $106.28; the difference was resolved by a
   hand-written override on that one order, reading "owner approved keeping it
   over the formula's $106.28". The rounding rule behind that is fixed in this
   same pass, so those two now agree — but the general problem does not go away
   with it. Prices change. A customer who accepted $109 in September must not be
   re-quoted $114 in October because the standards moved underneath them, and
   nobody should have to notice that by hand.

   So the quote is recorded as its own fact, with where it came from. It is
   evidence, not authority: `amount_due_cents` remains what HSF's own standards
   say, and a disagreement between the two is surfaced for a person rather than
   silently resolved in either direction. */

ALTER TABLE orders ADD COLUMN quoted_amount_cents INTEGER;

/* WEBSITE_TOTAL, OPERATOR_QUOTE, PHONE — where the number came from, because
   "the customer was told $295" means something different depending on who told
   them and what they were looking at. */
ALTER TABLE orders ADD COLUMN quoted_amount_source TEXT;

/* A quote is a fact about the past. Once recorded it does not change: the
   customer either was or was not shown that number. Corrections belong in
   amount_override_cents, which is a decision, and which stays fully editable. */
DROP TRIGGER IF EXISTS trg_orders_quote_is_immutable;
CREATE TRIGGER trg_orders_quote_is_immutable
BEFORE UPDATE OF quoted_amount_cents ON orders FOR EACH ROW
WHEN OLD.quoted_amount_cents IS NOT NULL
 AND NEW.quoted_amount_cents IS NOT OLD.quoted_amount_cents
BEGIN
  SELECT RAISE(ABORT,
    'the quoted amount is what the customer was shown and cannot be rewritten; '
    || 'use amount_override_cents to change what they will be charged');
END;
