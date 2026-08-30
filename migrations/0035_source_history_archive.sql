/* Pass 5.0H.26 — a place to put preserved history that is not work.

   Switching Google intake on read both order sheets from the top and filed 239
   finished orders — most of them from last winter — as NEW. Every one of them
   asked Harlan to acknowledge a delivery that happened months ago. The queue
   whose entire job is to say what needs doing today would have opened onto
   December.

   The obvious repairs are all lies:
     - COMPLETED says HSF delivered firewood and was paid. It did not and was
       not, and it would invent revenue that never existed.
     - CANCELED says a customer changed their mind. Nobody did.
     - DELETE destroys a real record of a real order from a real person.

   So this adds the missing idea instead: a record can be PRESERVED HISTORY
   rather than ACTIVE WORK. It is orthogonal to order_status on purpose —
   order_status keeps saying what the order actually was, and archived_at says
   only that it is not on anyone's list today. Nothing about the order's own
   history is rewritten.

   REVERSIBLE. Clearing archived_at puts an order back exactly as it was. That
   matters because the classification is a judgement about somebody else's
   sheet, and judgements about other people's data should be undoable. */

ALTER TABLE orders ADD COLUMN archived_at TEXT;
ALTER TABLE orders ADD COLUMN archive_reason TEXT;
ALTER TABLE orders ADD COLUMN archived_by TEXT;

/* Every active-work read filters on this, so it has to be cheap. */
CREATE INDEX IF NOT EXISTS idx_orders_archived_at ON orders(archived_at);

/* ARCHIVING CANNOT BE USED TO HIDE REAL WORK.

   The failure this guards against is not today's 239 rows; it is the next
   person who reaches for "archive" as a tidy-up for something inconvenient. An
   order that has been routed, or that has money against it, is a thing that
   happened in the world. Hiding it would break reconciliation quietly and
   months later, which is the worst way for money to be wrong.

   A reason is mandatory for the same reason: an archived row with no
   explanation is indistinguishable from a mistake, and in six months nobody
   will remember which it was. */
DROP TRIGGER IF EXISTS trg_orders_archive_guard;
CREATE TRIGGER trg_orders_archive_guard
BEFORE UPDATE OF archived_at ON orders FOR EACH ROW
WHEN NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL
BEGIN
  SELECT CASE
    WHEN NEW.archive_reason IS NULL OR TRIM(NEW.archive_reason) = ''
      THEN RAISE(ABORT, 'archiving an order requires archive_reason')
    WHEN EXISTS (SELECT 1 FROM route_stops WHERE order_id = NEW.id)
      THEN RAISE(ABORT, 'refusing to archive an order that has been put on a route')
    WHEN EXISTS (SELECT 1 FROM revenue_entries WHERE order_id = NEW.id)
      THEN RAISE(ABORT, 'refusing to archive an order that has money recorded against it')
  END;
END;

/* Archiving changes what a day contains, so the planning authority for that
   day has to move — otherwise a cached Saturday keeps showing an order that is
   no longer in it. 0018's trigger lists every field that affects planning;
   archived_at now affects planning, so it belongs in the list. Recreated whole
   rather than patched, because SQLite has no ALTER TRIGGER. */
DROP TRIGGER IF EXISTS trg_pa_orders_upd;
CREATE TRIGGER trg_pa_orders_upd AFTER UPDATE ON orders FOR EACH ROW
WHEN (COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION'
   OR COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION')
 AND (
      (OLD.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED'))
        IS NOT (NEW.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED'))
   OR (OLD.archived_at IS NULL) IS NOT (NEW.archived_at IS NULL)
   OR COALESCE(OLD.planned_date, OLD.requested_date)
        IS NOT COALESCE(NEW.planned_date, NEW.requested_date)
   OR OLD.address IS NOT NEW.address
   OR OLD.package IS NOT NEW.package
   OR OLD.service IS NOT NEW.service
   OR OLD.amount_override_cents IS NOT NEW.amount_override_cents
   OR OLD.custom_pieces IS NOT NEW.custom_pieces
   OR OLD.time_window IS NOT NEW.time_window
   OR OLD.time_commitment IS NOT NEW.time_commitment
   OR OLD.expected_home IS NOT NEW.expected_home
   OR COALESCE(OLD.data_mode,'PRODUCTION') IS NOT COALESCE(NEW.data_mode,'PRODUCTION')
 )
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT COALESCE(OLD.planned_date, OLD.requested_date), 'PRODUCTION', 1,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE COALESCE(OLD.planned_date, OLD.requested_date) IS NOT NULL
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT COALESCE(NEW.planned_date, NEW.requested_date), 'PRODUCTION', 1,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE COALESCE(NEW.planned_date, NEW.requested_date) IS NOT NULL
     AND COALESCE(NEW.planned_date, NEW.requested_date)
           IS NOT COALESCE(OLD.planned_date, OLD.requested_date)
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
