/* 0030 — one authoritative finalized amount (5.0H.21, Part 2).

   THE STATE THIS FIXES. Four things independently decided what an order costs:

     * the frozen operational snapshot, written at approval;
     * `route_stop_amendments`, written when a driver corrects the lines at the
       door;
     * `orders.amount_due_cents`, rewritten when a driver reports a final CUSTOM
       piece count;
     * and `money-by-driver`, which re-priced the SNAPSHOT'S items from scratch
       and never looked at the amendment at all.

   So a mixed order corrected in the driveway from "Sophomore + Junior" to
   "2 Juniors" was $590 on the driver's phone, $404 on the Operator's money
   screen, and $404 in the revenue ledger. Three answers to "what does this
   customer owe", none of them marked as the real one.

   THE LIFECYCLE, NAMED.

     BOOKED      what the customer was quoted — `orders.amount_due_cents`.
     FINALIZED   what HSF considers due for what was actually delivered. Written
                 here, once, by whatever last authorised a change: approval
                 freezes it, a door-side correction supersedes it, a driver's
                 final CUSTOM count supersedes it.
     VERIFIED    money actually recognised — `payment_status`.
     OUTSTANDING finalized minus verified. Derived, never stored.

   Completion, MONEY, the ledger and reconciliation all read FINALIZED. Nothing
   downstream re-prices anything, so today's package standards can never restate
   what a finished delivery was worth.

   `finalized_basis` records WHICH authority set it, because "why does this say
   $590" is a question somebody will ask. */

ALTER TABLE route_stops ADD COLUMN finalized_amount_cents INTEGER;
ALTER TABLE route_stops ADD COLUMN finalized_basis TEXT;
ALTER TABLE route_stops ADD COLUMN finalized_at TEXT;

CREATE INDEX IF NOT EXISTS idx_route_stops_finalized
  ON route_stops (finalized_at) WHERE finalized_amount_cents IS NOT NULL;

/* A NEGATIVE FINAL AMOUNT IS NOT A PRICE.

   A refund or credit is a separate, audited adjustment against the ledger, not
   a negative number quietly sitting where a delivery's value should be. */
DROP TRIGGER IF EXISTS trg_route_stops_finalized_not_negative;
CREATE TRIGGER trg_route_stops_finalized_not_negative
BEFORE UPDATE OF finalized_amount_cents ON route_stops
FOR EACH ROW
WHEN NEW.finalized_amount_cents IS NOT NULL AND NEW.finalized_amount_cents < 0
BEGIN
  SELECT RAISE(ABORT,
    'a finalized delivery amount cannot be negative; record a credit instead');
END;

/* ONCE A DELIVERY IS FINISHED, ITS FINAL AMOUNT IS HISTORY.

   Changing what a completed delivery was worth is a real thing that sometimes
   has to happen — and it is an explicit, audited correction, not a side effect
   of re-approving a Saturday or of somebody editing an order later. */
DROP TRIGGER IF EXISTS trg_route_stops_finalized_frozen_when_complete;
CREATE TRIGGER trg_route_stops_finalized_frozen_when_complete
BEFORE UPDATE OF finalized_amount_cents ON route_stops
FOR EACH ROW
WHEN OLD.status = 'COMPLETE'
 AND OLD.finalized_amount_cents IS NOT NULL
 AND NEW.finalized_amount_cents IS NOT OLD.finalized_amount_cents
 AND (NEW.finalized_basis IS NULL OR NEW.finalized_basis NOT LIKE 'CORRECTION:%')
BEGIN
  SELECT RAISE(ABORT,
    'that delivery is finished; changing what it was worth needs an audited correction');
END;
