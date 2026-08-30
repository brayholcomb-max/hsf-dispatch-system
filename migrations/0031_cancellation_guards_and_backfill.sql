/* 0031 — the cancellation guarantee at the database, and a backfilled amount
   authority (5.0H.21).

   TWO GAPS 0029 AND 0030 LEFT OPEN.

   FIRST: 0029's triggers only blocked STATUS transitions. Everything else an
   endpoint does to a cancelled stop was still possible, and every endpoint
   check is a read with a gap after it — a PAYMENT or PARKED event, or a
   door-side correction, can commit after a cancellation lands. Recording a
   payment against a customer who called off is bad on its own; worse, an event
   is what makes a stop count as "worked", so the race also made the cancelled
   stop undeletable and blocked re-planning the rest of the day.

   SECOND: 0030 added the finalized-amount columns and backfilled nothing. Every
   delivery that existed before it stayed on the fallback path — priced from a
   snapshot, or recomputed — which is the whole disagreement the column exists
   to end, still live for exactly the historical rows that matter most.

   Backfilled in a deliberate order of authority: the latest door-side
   amendment, then the frozen approval snapshot. Nothing is invented: a row with
   neither is left NULL and keeps its existing fallback, which is honest. */

/* ---------------------------------------------------------------------------
   1. NOTHING IS RECORDED AGAINST A CANCELLED CUSTOMER.
   --------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_events_none_for_canceled;
CREATE TRIGGER trg_events_none_for_canceled
BEFORE INSERT ON completion_events
FOR EACH ROW
WHEN NEW.event_type NOT IN ('CANCELLATION', 'ORDER_CHANGE')
 AND EXISTS (SELECT 1 FROM route_stops s
              WHERE s.id = NEW.route_stop_id AND s.status = 'CANCELED')
BEGIN
  SELECT RAISE(ABORT, 'that stop was canceled; nothing can be recorded against it');
END;

DROP TRIGGER IF EXISTS trg_amendments_none_for_canceled;
CREATE TRIGGER trg_amendments_none_for_canceled
BEFORE INSERT ON route_stop_amendments
FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM route_stops s
              WHERE s.id = NEW.route_stop_id AND s.status = 'CANCELED')
BEGIN
  SELECT RAISE(ABORT, 'that stop was canceled; there is nothing to correct');
END;

DROP TRIGGER IF EXISTS trg_payment_none_for_canceled;
CREATE TRIGGER trg_payment_none_for_canceled
BEFORE INSERT ON payment_status
FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM route_stops s
              WHERE s.id = NEW.route_stop_id AND s.status = 'CANCELED')
BEGIN
  SELECT RAISE(ABORT, 'that stop was canceled; no payment is owed on it');
END;

/* And money is never recognised for one. */
DROP TRIGGER IF EXISTS trg_revenue_none_for_canceled;
CREATE TRIGGER trg_revenue_none_for_canceled
BEFORE INSERT ON revenue_entries
FOR EACH ROW
WHEN NEW.route_stop_id IS NOT NULL
 AND EXISTS (SELECT 1 FROM route_stops s
              WHERE s.id = NEW.route_stop_id AND s.status = 'CANCELED')
BEGIN
  SELECT RAISE(ABORT, 'that stop was canceled; it is not revenue');
END;

/* ---------------------------------------------------------------------------
   2. A CANCELLED ORDER IS NOT REVIVED.

      The order API allowed CANCELED back to an active status. Re-approval then
      reused the existing cancelled stop and never restored it, so the order
      read as ASSIGNED, the approval succeeded, and the driver's route went on
      excluding the customer — silently missed. Rebooking creates a new order,
      which is what 0029 already promised in words.
   --------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_orders_canceled_is_final;
CREATE TRIGGER trg_orders_canceled_is_final
BEFORE UPDATE OF order_status ON orders
FOR EACH ROW
WHEN OLD.order_status = 'CANCELED' AND NEW.order_status != 'CANCELED'
BEGIN
  SELECT RAISE(ABORT,
    'that order was canceled; rebooking creates a new order, not a revived one');
END;

/* ---------------------------------------------------------------------------
   3. BACKFILL THE ONE AMOUNT AUTHORITY.
   --------------------------------------------------------------------------- */

/* The latest door-side correction wins, because it is the most recent thing
   anybody authorised about what was actually delivered. */
UPDATE route_stops
   SET finalized_amount_cents = (
         SELECT a.amount_due_cents FROM route_stop_amendments a
          WHERE a.route_stop_id = route_stops.id
            AND a.amount_due_cents IS NOT NULL
          ORDER BY a.seq DESC LIMIT 1),
       finalized_basis = 'BACKFILL:amendment',
       finalized_at = COALESCE(finalized_at, updated_at)
 WHERE finalized_amount_cents IS NULL
   AND EXISTS (SELECT 1 FROM route_stop_amendments a
                WHERE a.route_stop_id = route_stops.id
                  AND a.amount_due_cents IS NOT NULL);

/* Otherwise the amount the day was approved at, which is what the snapshot
   froze. `json_extract` reads it without this migration having to parse. */
UPDATE route_stops
   SET finalized_amount_cents =
         CAST(json_extract(operational_snapshot_json, '$.amount_due_cents') AS INTEGER),
       finalized_basis = 'BACKFILL:snapshot',
       finalized_at = COALESCE(finalized_at, updated_at)
 WHERE finalized_amount_cents IS NULL
   AND operational_snapshot_json IS NOT NULL
   AND json_valid(operational_snapshot_json)
   AND json_extract(operational_snapshot_json, '$.amount_due_cents') IS NOT NULL;

/* Anything left has neither an amendment nor a frozen amount. It keeps its
   existing fallback rather than being given a number nobody authorised. */
