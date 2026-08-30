/* 0029 — cancelling is not working, and neither is a deletion (5.0H.21, Part 1).

   THE STATE THIS FIXES. Cancelling an order set `orders.order_status` and
   nothing else. The route stop stayed PENDING on an approved route, so:

     * the driver's phone still listed the customer;
     * the driver could COMPLETE them — recorded successfully, creating a
       revenue line for somebody who had cancelled;
     * the truck still carried their junior-equivalents in every capacity and
       reload calculation;
     * and 0028's delete guard, which infers "worked" from `status != 'PENDING'`,
       would have refused to remove the stop the moment anything moved it out of
       PENDING — the exact ambiguity this migration exists to end.

   THE DISTINCTION. A stop is in exactly one of:

     PENDING    nobody has touched it
     CANCELED   called off before the work happened; history, not work
     COMPLETE   delivered

   "Worked" is now decided by what actually happened — a COMPLETE status, or a
   recorded event that is not itself a cancellation — never by "not PENDING".

   Nothing is deleted. A cancelled stop stays on the route as history, and every
   active-work query excludes it by status rather than by its absence. */

/* ---------------------------------------------------------------------------
   1. A cancelled stop records WHY and WHEN, so it is never mistaken for work.
   --------------------------------------------------------------------------- */
ALTER TABLE route_stops ADD COLUMN canceled_at TEXT;
ALTER TABLE route_stops ADD COLUMN canceled_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_route_stops_active
  ON route_stops (route_id, status);

/* ---------------------------------------------------------------------------
   2. A CANCELLED STOP CANNOT BE COMPLETED.

      The driver's phone works offline and replays what it queued. A stop
      cancelled while the phone was in a dead spot must not be deliverable when
      it reconnects — and the refusal has to be at the database, because the
      endpoint check is a read and the cancellation can land in the gap.
   --------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_route_stops_no_complete_canceled;
CREATE TRIGGER trg_route_stops_no_complete_canceled
BEFORE UPDATE OF status ON route_stops
FOR EACH ROW
WHEN OLD.status = 'CANCELED' AND NEW.status = 'COMPLETE'
BEGIN
  SELECT RAISE(ABORT,
    'that stop was canceled and cannot be completed');
END;

/* A cancelled stop is not reopened by a stale write either. Going back to
   PENDING would put a cancelled customer back on a driver's route. */
DROP TRIGGER IF EXISTS trg_route_stops_canceled_is_final;
CREATE TRIGGER trg_route_stops_canceled_is_final
BEFORE UPDATE OF status ON route_stops
FOR EACH ROW
WHEN OLD.status = 'CANCELED' AND NEW.status = 'PENDING'
BEGIN
  SELECT RAISE(ABORT,
    'that stop was canceled; rebooking creates a new order, not a revived stop');
END;

/* ---------------------------------------------------------------------------
   3. "WORKED" MEANS WORKED.

      0028 refused to delete any stop whose status was not PENDING. That was
      right about completed work and wrong about cancellation: a cancelled stop
      became undeletable, so a later re-plan of the remaining day could not
      proceed. Replaced with a rule that names what work actually is.

      A CANCELLATION event does not make a stop worked — it is the record of it
      being called off.
   --------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_route_stops_no_delete_worked;
CREATE TRIGGER trg_route_stops_no_delete_worked
BEFORE DELETE ON route_stops
FOR EACH ROW
WHEN OLD.status = 'COMPLETE'
   OR EXISTS (SELECT 1 FROM completion_events e
               WHERE e.route_stop_id = OLD.id
                 AND e.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE'))
BEGIN
  SELECT RAISE(ABORT,
    'that stop has already been worked on and cannot be removed');
END;
