/* 0028 — a stop somebody has worked cannot be deleted (5.0H.20).

   Three endpoints protect worked stops by READING them first and refusing if
   any has been started: the manual route editor, the whole-day commit, and the
   stale-stop cleanup. A read is not a guard. A driver's PARKED or PAYMENT event
   can commit in the gap between that read and the delete — those events do not
   advance the planning authority, so nothing else notices — and the delete then
   cascades away the receipt, the payment state and the exceptions along with
   the stop. The work happened; the record of it does not survive.

   A trigger cannot be raced. Whatever the caller checked, whatever the gap, a
   stop that is not PENDING or that has any recorded event stays.

   The endpoints keep their checks: they produce a good message naming the
   customer. This is the thing that makes the guarantee true. */

DROP TRIGGER IF EXISTS trg_route_stops_no_delete_worked;
CREATE TRIGGER trg_route_stops_no_delete_worked
BEFORE DELETE ON route_stops
FOR EACH ROW
WHEN OLD.status != 'PENDING'
   OR EXISTS (SELECT 1 FROM completion_events e WHERE e.route_stop_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT,
    'that stop has already been worked on and cannot be removed');
END;
