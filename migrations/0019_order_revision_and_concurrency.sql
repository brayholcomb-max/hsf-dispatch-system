-- 0019 — optimistic concurrency for orders, and the uniqueness contracts that
-- make "exactly one" true under two simultaneous writers (5.0H.11, findings 10
-- and 11).
--
-- 5.0H.10 made each order write atomic: a create or an edit either lands whole
-- or not at all. That is necessary and not sufficient. Two atomic writers can
-- still both read the same before-state and both commit, and the second one
-- silently destroys the first one's decision while recording a `before` value
-- that was already stale when it was read. Atomicity is about torn writes;
-- this migration is about lost updates.
--
-- Everything here is additive. No existing row is rewritten except to
-- de-duplicate rows that would violate a new uniqueness rule, and each of those
-- steps keeps the OLDEST row — the one other rows already point at.

------------------------------------------------------------------------------
-- 1. orders.revision — the compare-and-swap token
------------------------------------------------------------------------------
ALTER TABLE orders ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

-- The CAS ledger. Inserting a row asserts "the order was at this revision when
-- I read it". The trigger below turns a stale assertion into an ABORT, which in
-- a D1 batch rolls back the whole edit — so a losing writer mutates nothing at
-- all, rather than mutating and then being told it lost.
CREATE TABLE order_cas (
  id                TEXT PRIMARY KEY,
  order_id          TEXT NOT NULL,
  expected_revision INTEGER NOT NULL,
  actor             TEXT,
  intent            TEXT,
  created_at        TEXT NOT NULL
);

CREATE INDEX idx_order_cas_order ON order_cas (order_id, created_at);

-- The message is the one the Operator sees. It says what to do, not what broke.
DROP TRIGGER IF EXISTS trg_order_cas_check;
CREATE TRIGGER trg_order_cas_check
BEFORE INSERT ON order_cas FOR EACH ROW
WHEN NEW.expected_revision IS NOT (
       SELECT revision FROM orders WHERE id = NEW.order_id)
BEGIN
  SELECT RAISE(ABORT, 'RELOAD REQUIRED: someone else changed this order while you had it open');
END;

-- The CAS ledger is evidence, so it is append-only like every other evidence
-- table in this schema.
DROP TRIGGER IF EXISTS trg_order_cas_no_update;
CREATE TRIGGER trg_order_cas_no_update
BEFORE UPDATE ON order_cas FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'order_cas is append-only');
END;

DROP TRIGGER IF EXISTS trg_order_cas_no_delete;
CREATE TRIGGER trg_order_cas_no_delete
BEFORE DELETE ON order_cas FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'order_cas is append-only');
END;

------------------------------------------------------------------------------
-- 2. One import per source row, enforced by the database
------------------------------------------------------------------------------
-- importRawOrder read raw_order_sources for (source_type, source_key) and then
-- inserted. Two simultaneous imports of the same Sheet row both saw "not
-- imported" and both proceeded — the read is not a lock. With this index the
-- second one's whole batch aborts on UNIQUE, and the service re-reads and
-- returns the first one's result idempotently.
--
-- Keep the oldest row per key; a duplicate would only exist because of exactly
-- the race this index closes.
DELETE FROM raw_order_sources
 WHERE source_key IS NOT NULL
   AND id NOT IN (
     SELECT id FROM raw_order_sources r
      WHERE r.source_key IS NOT NULL
        AND r.imported_at = (SELECT MIN(r2.imported_at) FROM raw_order_sources r2
                              WHERE r2.source_type = r.source_type
                                AND r2.source_key  = r.source_key)
      GROUP BY r.source_type, r.source_key);

CREATE UNIQUE INDEX idx_raw_source_key_unique
  ON raw_order_sources (source_type, source_key)
  WHERE source_key IS NOT NULL;

------------------------------------------------------------------------------
-- 3. One open obligation per (type, entity)
------------------------------------------------------------------------------
-- raiseMany() de-duplicates in memory after a SELECT, which is correct for one
-- writer and useless for two. SOURCE_ITEM_CONFLICT is now raised inside the
-- import transaction, so the guarantee has to come from the schema.
UPDATE operator_obligations
   SET completed_at = created_at,
       completed_by = 'MIGRATION_0019_DEDUPE'
 WHERE completed_at IS NULL
   AND id NOT IN (
     SELECT MIN(id) FROM operator_obligations
      WHERE completed_at IS NULL
      GROUP BY type, entity_type, entity_id);

CREATE UNIQUE INDEX idx_obligation_one_open
  ON operator_obligations (type, entity_type, entity_id)
  WHERE completed_at IS NULL;

------------------------------------------------------------------------------
-- 4. One unresolved "order changed after approval" per stop
------------------------------------------------------------------------------
-- The re-approval exception is what tells the Operator a Driver is holding a
-- route that no longer matches the order. Two edits in flight produced two, and
-- resolving one left the stop still flagged by the other — so the Operator
-- could not clear a route they had actually re-checked.
UPDATE exceptions
   SET resolved = 1,
       resolved_at = created_at,
       resolution_note = 'superseded — migration 0019 duplicate cleanup'
 WHERE resolved = 0
   AND type = 'ORDER_CHANGED_AFTER_APPROVAL'
   AND route_stop_id IS NOT NULL
   AND id NOT IN (
     SELECT MIN(id) FROM exceptions
      WHERE resolved = 0 AND type = 'ORDER_CHANGED_AFTER_APPROVAL'
        AND route_stop_id IS NOT NULL
      GROUP BY route_stop_id);

CREATE UNIQUE INDEX idx_exception_one_open_order_changed
  ON exceptions (route_stop_id)
  WHERE resolved = 0 AND type = 'ORDER_CHANGED_AFTER_APPROVAL';

------------------------------------------------------------------------------
-- 5. Truck profiles — the fields a capacity claim needs to be inspectable
------------------------------------------------------------------------------
-- `trucks` already carries capacity_juniors + capacity_source. A number with no
-- provenance is not evidence, so the Driver's own description of the truck is
-- recorded alongside it. Truck SIZE never becomes a capacity by itself: the
-- planner reads capacity_evidence, and HALF_TON with no measured load stays
-- UNKNOWN.
ALTER TABLE trucks ADD COLUMN truck_type        TEXT;    -- PICKUP / TRAILER / DUMP / FLATBED
ALTER TABLE trucks ADD COLUMN truck_size        TEXT;    -- HALF_TON / THREE_QUARTER / ONE_TON / UNKNOWN
ALTER TABLE trucks ADD COLUMN bed_length_in     REAL;
ALTER TABLE trucks ADD COLUMN bed_width_in      REAL;
ALTER TABLE trucks ADD COLUMN side_height_in    REAL;
ALTER TABLE trucks ADD COLUMN stacking_method   TEXT;    -- LOOSE / STACKED / RACKED
ALTER TABLE trucks ADD COLUMN cover_method      TEXT;    -- NONE / TARP / CAGE
ALTER TABLE trucks ADD COLUMN capacity_evidence TEXT NOT NULL DEFAULT 'UNKNOWN';  -- UNKNOWN / ESTIMATED / OBSERVED
ALTER TABLE trucks ADD COLUMN evidence_note     TEXT;
ALTER TABLE trucks ADD COLUMN entered_by        TEXT;    -- DRIVER / OPERATOR
ALTER TABLE trucks ADD COLUMN entered_at        TEXT;

-- Existing rows keep their number but must not pretend it was measured. The
-- old capacity_source vocabulary was ESTIMATE/OBSERVED/UNKNOWN; anything that
-- is not an explicit observation becomes ESTIMATED, and a default row that was
-- never touched by a person becomes UNKNOWN.
UPDATE trucks SET capacity_evidence =
  CASE UPPER(COALESCE(capacity_source, ''))
    WHEN 'OBSERVED' THEN 'OBSERVED'
    WHEN 'MEASURED' THEN 'OBSERVED'
    WHEN 'ESTIMATE' THEN 'ESTIMATED'
    WHEN 'ESTIMATED' THEN 'ESTIMATED'
    ELSE 'UNKNOWN'
  END;

-- A driver has at most one active canonical truck profile. Two would make
-- "their capacity" ambiguous exactly when the planner needs one answer.
UPDATE trucks SET active = 0
 WHERE active = 1 AND driver_id IS NOT NULL
   AND id NOT IN (SELECT MIN(id) FROM trucks WHERE active = 1 AND driver_id IS NOT NULL
                   GROUP BY driver_id, COALESCE(practice_session_id, ''));

CREATE UNIQUE INDEX idx_truck_one_active_per_driver
  ON trucks (driver_id, COALESCE(practice_session_id, ''))
  WHERE active = 1 AND driver_id IS NOT NULL;

------------------------------------------------------------------------------
-- 6. Truck changes move the planning authority
------------------------------------------------------------------------------
-- trg_pa_trucks_upd already watches capacity_juniors. The new evidence fields
-- change what the planner is allowed to conclude, so they belong in the same
-- watch list — otherwise a plan approved while capacity was UNKNOWN would stay
-- valid after someone recorded a real observation.
DROP TRIGGER IF EXISTS trg_pa_trucks_upd;
CREATE TRIGGER trg_pa_trucks_upd AFTER UPDATE ON trucks FOR EACH ROW
WHEN (NEW.practice_session_id IS NULL OR OLD.practice_session_id IS NULL)
 AND (
      OLD.driver_id IS NOT NEW.driver_id
   OR OLD.capacity_juniors IS NOT NEW.capacity_juniors
   OR OLD.capacity_source IS NOT NEW.capacity_source
   OR OLD.capacity_evidence IS NOT NEW.capacity_evidence
   OR OLD.truck_type IS NOT NEW.truck_type
   OR OLD.truck_size IS NOT NEW.truck_size
   OR OLD.stacking_method IS NOT NEW.stacking_method
   OR OLD.active IS NOT NEW.active
   OR OLD.practice_session_id IS NOT NEW.practice_session_id
 )
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
