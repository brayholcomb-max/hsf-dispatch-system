-- 0017 — composite planning authority: exact scope, no invalidation storm
--        (Pass 5.0H.7)
--
-- 0016 closed the atomicity hole with one GLOBAL revision advanced by
-- triggers. The independent audit proved the scope was wrong in both
-- directions:
--
--   * FALSE INVALIDATION: availability for an unrelated delivery date bumped
--     the one global counter, so ordinary work anywhere made every open plan
--     REPLAN REQUIRED. A REJECTED plan_commit bumped it too, even though
--     eligibility reads only COMMITTED rows. Any order touch — including an
--     acknowledgment, which changes order_status and updated_at without
--     changing anything a plan depends on — staled the world, because the
--     input hash read updated_at and the triggers fired on every UPDATE.
--
--   * INCOMPLETE COVERAGE: standards had no DELETE trigger, working
--     confirmations no UPDATE, plan_commits no UPDATE/DELETE.
--
-- The contract now matches the planning queries EXACTLY (the full derivation
-- is PLANNING_AUTHORITY_INVENTORY.md):
--
--   GLOBAL inputs — read without a date filter by loadInputs()/
--   computeInputHash(): open ORDERS (deliberately global: an unassigned order
--   has no fixed date and competes for every day), DRIVERS, TRUCKS, the active
--   STANDARDS revision, TRAVEL legs, GEOCODES. These advance
--   planning_authority(data_mode) — and only when a field the planner actually
--   reads changes.
--
--   DATE-SCOPED inputs — read WHERE delivery/route date = ?: AVAILABILITY,
--   ROUTES, ROUTE_STOPS, WORKING CONFIRMATIONS, COMMITTED plan_commits. These
--   advance planning_authority_dates(delivery_date, data_mode) for exactly the
--   date(s) they touch; a date change advances BOTH the old and new date in
--   the same trigger.
--
--   APPEND-ONLY tables are now enforced as such in the database: plan_commits
--   (UPDATE and DELETE refused), driver_working_confirmations (UPDATE
--   refused), standards_revisions (DELETE refused). An immutability rule that
--   is enforced needs no trigger for the transition it forbids.
--
-- Approval asserts BOTH components inside its atomic batch: plan_cas carries
-- expected_rev (global) and expected_date_rev, and the BEFORE INSERT trigger
-- aborts on either mismatch. A missing expected_date_rev from a stale caller
-- fails closed.

CREATE TABLE IF NOT EXISTS planning_authority_dates (
  delivery_date TEXT NOT NULL,
  data_mode     TEXT NOT NULL DEFAULT 'PRODUCTION',
  revision      INTEGER NOT NULL DEFAULT 1,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (delivery_date, data_mode)
);

ALTER TABLE plan_cas ADD COLUMN expected_date_rev INTEGER;
ALTER TABLE plan_artifacts ADD COLUMN date_revision INTEGER;

-- ---------------------------------------------------------------------------
-- The composite approval assertion. Missing global-authority row → NULL →
-- abort (unknown data mode fails closed). Missing DATE row means "no
-- date-scoped input has ever changed for this date" and equals revision 0 —
-- a fresh day must be approvable. A caller that omits expected_date_rev
-- entirely gets -1, which matches nothing.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_plan_cas_check;
CREATE TRIGGER trg_plan_cas_check
BEFORE INSERT ON plan_cas
FOR EACH ROW
WHEN NEW.expected_rev IS NOT (
       SELECT revision FROM planning_authority WHERE data_mode = NEW.data_mode)
  OR COALESCE(NEW.expected_date_rev, -1) IS NOT COALESCE((
       SELECT revision FROM planning_authority_dates
        WHERE delivery_date = NEW.delivery_date AND data_mode = NEW.data_mode), 0)
BEGIN
  SELECT RAISE(ABORT, 'REPLAN_REQUIRED: the planning inputs moved while this approval was in flight');
END;

-- ===========================================================================
-- GLOBAL WRITERS — field-sensitive, so unrelated edits do not stale plans.
-- ===========================================================================

-- orders: the planner reads open-set membership plus address, package,
-- service, amount_override_cents, custom_pieces, requested_date, time_window,
-- time_commitment. An acknowledgment (status NEW→ACKNOWLEDGED) changes none of
-- those and must not bump; a completion changes membership and must.
DROP TRIGGER IF EXISTS trg_pa_orders_ins;
CREATE TRIGGER trg_pa_orders_ins AFTER INSERT ON orders FOR EACH ROW
WHEN COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION'
 AND NEW.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_orders_upd;
CREATE TRIGGER trg_pa_orders_upd AFTER UPDATE ON orders FOR EACH ROW
WHEN (COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION'
   OR COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION')
 AND (
      (OLD.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED'))
        IS NOT (NEW.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED'))
   OR OLD.address IS NOT NEW.address
   OR OLD.package IS NOT NEW.package
   OR OLD.service IS NOT NEW.service
   OR OLD.amount_override_cents IS NOT NEW.amount_override_cents
   OR OLD.custom_pieces IS NOT NEW.custom_pieces
   OR OLD.requested_date IS NOT NEW.requested_date
   OR OLD.time_window IS NOT NEW.time_window
   OR OLD.time_commitment IS NOT NEW.time_commitment
   OR COALESCE(OLD.data_mode,'PRODUCTION') IS NOT COALESCE(NEW.data_mode,'PRODUCTION')
 )
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_orders_del;
CREATE TRIGGER trg_pa_orders_del AFTER DELETE ON orders FOR EACH ROW
WHEN COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION'
 AND OLD.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- drivers: the planner reads active, training_status, driver_tier, role.
DROP TRIGGER IF EXISTS trg_pa_drivers_ins;
CREATE TRIGGER trg_pa_drivers_ins AFTER INSERT ON drivers FOR EACH ROW
WHEN NEW.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_drivers_upd;
CREATE TRIGGER trg_pa_drivers_upd AFTER UPDATE ON drivers FOR EACH ROW
WHEN (NEW.practice_session_id IS NULL OR OLD.practice_session_id IS NULL)
 AND (
      OLD.active IS NOT NEW.active
   OR OLD.training_status IS NOT NEW.training_status
   OR OLD.driver_tier IS NOT NEW.driver_tier
   OR OLD.role IS NOT NEW.role
   OR OLD.practice_session_id IS NOT NEW.practice_session_id
 )
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_drivers_del;
CREATE TRIGGER trg_pa_drivers_del AFTER DELETE ON drivers FOR EACH ROW
WHEN OLD.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- trucks: the planner reads driver_id, capacity_juniors, capacity_source, active.
DROP TRIGGER IF EXISTS trg_pa_trucks_ins;
CREATE TRIGGER trg_pa_trucks_ins AFTER INSERT ON trucks FOR EACH ROW
WHEN NEW.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_trucks_upd;
CREATE TRIGGER trg_pa_trucks_upd AFTER UPDATE ON trucks FOR EACH ROW
WHEN (NEW.practice_session_id IS NULL OR OLD.practice_session_id IS NULL)
 AND (
      OLD.driver_id IS NOT NEW.driver_id
   OR OLD.capacity_juniors IS NOT NEW.capacity_juniors
   OR OLD.capacity_source IS NOT NEW.capacity_source
   OR OLD.active IS NOT NEW.active
   OR OLD.practice_session_id IS NOT NEW.practice_session_id
 )
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_trucks_del;
CREATE TRIGGER trg_pa_trucks_del AFTER DELETE ON trucks FOR EACH ROW
WHEN OLD.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- standards_revisions: activation inserts/updates are global; DELETE is
-- forbidden — standards history is evidence.
DROP TRIGGER IF EXISTS trg_pa_std_del_forbid;
CREATE TRIGGER trg_pa_std_del_forbid BEFORE DELETE ON standards_revisions FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: standards revisions are history and cannot be deleted');
END;

-- travel_matrix_cache / geocode_cache: unchanged from 0016 (all verbs, global)
-- — kept as-is; listed here for the reader.

-- ===========================================================================
-- DATE-SCOPED WRITERS — advance exactly the date(s) they touch. The 0016
-- global triggers for these tables are dropped.
-- ===========================================================================

-- driver_availability
DROP TRIGGER IF EXISTS trg_pa_avail_ins;
CREATE TRIGGER trg_pa_avail_ins AFTER INSERT ON driver_availability FOR EACH ROW
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (NEW.delivery_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_avail_upd;
CREATE TRIGGER trg_pa_avail_upd AFTER UPDATE ON driver_availability FOR EACH ROW
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (OLD.delivery_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT NEW.delivery_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE NEW.delivery_date IS NOT OLD.delivery_date
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_avail_del;
CREATE TRIGGER trg_pa_avail_del AFTER DELETE ON driver_availability FOR EACH ROW
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (OLD.delivery_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;

-- routes
DROP TRIGGER IF EXISTS trg_pa_routes_ins;
CREATE TRIGGER trg_pa_routes_ins AFTER INSERT ON routes FOR EACH ROW
WHEN COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION' AND NEW.practice_session_id IS NULL
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (NEW.route_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_routes_upd;
CREATE TRIGGER trg_pa_routes_upd AFTER UPDATE ON routes FOR EACH ROW
WHEN (COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION' AND NEW.practice_session_id IS NULL)
  OR (COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION' AND OLD.practice_session_id IS NULL)
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (OLD.route_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT NEW.route_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE NEW.route_date IS NOT OLD.route_date
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_routes_del;
CREATE TRIGGER trg_pa_routes_del AFTER DELETE ON routes FOR EACH ROW
WHEN COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION' AND OLD.practice_session_id IS NULL
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (OLD.route_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;

-- route_stops: the date comes from the owning route. Practice stops are
-- excluded by their own columns; a stop whose route is already gone (removal
-- order in the tutorial batch) resolves to NULL and is skipped by the WHERE.
DROP TRIGGER IF EXISTS trg_pa_stops_ins;
CREATE TRIGGER trg_pa_stops_ins AFTER INSERT ON route_stops FOR EACH ROW
WHEN COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION' AND NEW.practice_session_id IS NULL
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT r.route_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM routes r WHERE r.id = NEW.route_id AND r.route_date IS NOT NULL
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_stops_upd;
CREATE TRIGGER trg_pa_stops_upd AFTER UPDATE ON route_stops FOR EACH ROW
WHEN (COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION' AND NEW.practice_session_id IS NULL)
  OR (COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION' AND OLD.practice_session_id IS NULL)
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT r.route_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM routes r WHERE r.id = NEW.route_id AND r.route_date IS NOT NULL
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_stops_del;
CREATE TRIGGER trg_pa_stops_del AFTER DELETE ON route_stops FOR EACH ROW
WHEN COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION' AND OLD.practice_session_id IS NULL
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT r.route_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM routes r WHERE r.id = OLD.route_id AND r.route_date IS NOT NULL
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;

-- driver_working_confirmations: INSERT and DELETE advance their date; UPDATE
-- is forbidden — a confirmation is withdrawn and re-recorded, never edited.
DROP TRIGGER IF EXISTS trg_pa_dwc_ins;
CREATE TRIGGER trg_pa_dwc_ins AFTER INSERT ON driver_working_confirmations FOR EACH ROW
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (NEW.delivery_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_dwc_del;
CREATE TRIGGER trg_pa_dwc_del AFTER DELETE ON driver_working_confirmations FOR EACH ROW
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (OLD.delivery_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_dwc_upd_forbid;
CREATE TRIGGER trg_pa_dwc_upd_forbid BEFORE UPDATE ON driver_working_confirmations FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: a working confirmation is withdrawn and re-recorded, not edited');
END;

-- plan_commits: a COMMITTED commit stales exactly its date (eligibility reads
-- COMMITTED rows only, WHERE delivery_date = ?). A REJECTED row is a receipt
-- and stales nothing. UPDATE and DELETE are forbidden — commits are evidence.
DROP TRIGGER IF EXISTS trg_pa_commits_ins;
CREATE TRIGGER trg_pa_commits_ins AFTER INSERT ON plan_commits FOR EACH ROW
WHEN NEW.status = 'COMMITTED'
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (NEW.delivery_date, 'PRODUCTION', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_commits_upd_forbid;
CREATE TRIGGER trg_pa_commits_upd_forbid BEFORE UPDATE ON plan_commits FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: a plan commit is evidence and cannot be edited');
END;
DROP TRIGGER IF EXISTS trg_pa_commits_del_forbid;
CREATE TRIGGER trg_pa_commits_del_forbid BEFORE DELETE ON plan_commits FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE: a plan commit is evidence and cannot be deleted');
END;

-- Audit the scope change.
INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
                       before_json, after_json, created_at)
VALUES ('aud_mig0017_scope', 'SYSTEM', 'migration-0017',
        'PLANNING_AUTHORITY_SCOPED', 'planning_authority', 'PRODUCTION',
        '{"model":"one global revision; every writer bumps it; any order touch stales all plans"}',
        '{"model":"composite: global revision for global inputs (field-sensitive), per-date revision for date-scoped inputs, append-only tables enforced immutable"}',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
