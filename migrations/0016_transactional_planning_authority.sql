-- 0016 — one transactional planning authority (Pass 5.0H.6)
--
-- 0015 introduced a per-(date, data_mode) plan revision and claimed every
-- plan-invalidating mutation advanced it in the same transaction. The source
-- did not do that: five endpoints bumped in a LATER database call, and eight
-- writer classes (order intake, the bridge, driver events, drivers, roster,
-- trucks, standards, geo caches) never bumped at all. A CAS over a revision
-- that writers do not atomically advance is not a closed race.
--
-- Two things were wrong at once, and this migration fixes both:
--
--   1. THE SCOPE WAS INCOHERENT. computeInputHash() reads orders, drivers,
--      trucks, standards, travel legs and geocodes GLOBALLY, so a mutation for
--      any date stales every open plan — but the revision was date-scoped.
--      The authority is now ONE GLOBAL REVISION PER DATA MODE.
--
--   2. THE ADVANCE WAS DISCIPLINARY, NOT STRUCTURAL. Endpoint code had to
--      remember to bump. Now AFTER-triggers on every planning-input table
--      advance the revision INSIDE THE WRITER'S OWN TRANSACTION, for every
--      writer that exists or will ever exist. Practice/tutorial rows are
--      excluded by trigger WHEN clauses, so an irrelevant mutation cannot
--      cause a false stale-plan refusal.
--
-- The plan_cas BEFORE INSERT assertion (RAISE(ABORT) inside the transactional
-- approval batch) is kept, re-pointed at the global authority. plan_revisions
-- stays for history but nothing reads it any more.

CREATE TABLE IF NOT EXISTS planning_authority (
  data_mode  TEXT PRIMARY KEY,
  revision   INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

-- Seed PRODUCTION at (highest date-scoped revision + 1) so any 5.0H.5 artifact
-- still in flight during the upgrade is refused as stale rather than accepted
-- against a fresh counter.
INSERT INTO planning_authority (data_mode, revision, updated_at)
SELECT 'PRODUCTION',
       COALESCE((SELECT MAX(revision) FROM plan_revisions WHERE data_mode = 'PRODUCTION'), 0) + 1,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM planning_authority WHERE data_mode = 'PRODUCTION');

-- ---------------------------------------------------------------------------
-- The approval assertion, re-pointed at the global authority.
-- A missing authority row makes the subquery NULL, and NULL IS NOT expected_rev
-- is true — so an unknown data mode fails closed instead of defaulting open.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_plan_cas_check;
CREATE TRIGGER trg_plan_cas_check
BEFORE INSERT ON plan_cas
FOR EACH ROW
WHEN NEW.expected_rev IS NOT (
  SELECT revision FROM planning_authority WHERE data_mode = NEW.data_mode)
BEGIN
  SELECT RAISE(ABORT, 'REPLAN_REQUIRED: the planning inputs moved while this approval was in flight');
END;

-- ---------------------------------------------------------------------------
-- Writer triggers. One per verb per planning-input table. Each fires in the
-- same transaction as the mutation it observes; if that transaction rolls
-- back, so does the advance.
--
-- WHEN clauses keep tutorial sandboxes out of the production authority:
--   orders / routes / route_stops carry data_mode,
--   drivers / trucks carry practice_session_id.
-- driver_availability, standards, geo caches and working confirmations have no
-- practice variant, so they always advance.
-- ---------------------------------------------------------------------------

-- orders
DROP TRIGGER IF EXISTS trg_pa_orders_ins;
CREATE TRIGGER trg_pa_orders_ins AFTER INSERT ON orders FOR EACH ROW
WHEN COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION'
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_orders_upd;
CREATE TRIGGER trg_pa_orders_upd AFTER UPDATE ON orders FOR EACH ROW
WHEN COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION'
  OR COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION'
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_orders_del;
CREATE TRIGGER trg_pa_orders_del AFTER DELETE ON orders FOR EACH ROW
WHEN COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION'
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- drivers
DROP TRIGGER IF EXISTS trg_pa_drivers_ins;
CREATE TRIGGER trg_pa_drivers_ins AFTER INSERT ON drivers FOR EACH ROW
WHEN NEW.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_drivers_upd;
CREATE TRIGGER trg_pa_drivers_upd AFTER UPDATE ON drivers FOR EACH ROW
WHEN NEW.practice_session_id IS NULL OR OLD.practice_session_id IS NULL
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

-- trucks
DROP TRIGGER IF EXISTS trg_pa_trucks_ins;
CREATE TRIGGER trg_pa_trucks_ins AFTER INSERT ON trucks FOR EACH ROW
WHEN NEW.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_trucks_upd;
CREATE TRIGGER trg_pa_trucks_upd AFTER UPDATE ON trucks FOR EACH ROW
WHEN NEW.practice_session_id IS NULL OR OLD.practice_session_id IS NULL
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

-- driver_availability
DROP TRIGGER IF EXISTS trg_pa_avail_ins;
CREATE TRIGGER trg_pa_avail_ins AFTER INSERT ON driver_availability FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_avail_upd;
CREATE TRIGGER trg_pa_avail_upd AFTER UPDATE ON driver_availability FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_avail_del;
CREATE TRIGGER trg_pa_avail_del AFTER DELETE ON driver_availability FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- routes
DROP TRIGGER IF EXISTS trg_pa_routes_ins;
CREATE TRIGGER trg_pa_routes_ins AFTER INSERT ON routes FOR EACH ROW
WHEN COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION' AND NEW.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_routes_upd;
CREATE TRIGGER trg_pa_routes_upd AFTER UPDATE ON routes FOR EACH ROW
WHEN (COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION' AND NEW.practice_session_id IS NULL)
  OR (COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION' AND OLD.practice_session_id IS NULL)
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_routes_del;
CREATE TRIGGER trg_pa_routes_del AFTER DELETE ON routes FOR EACH ROW
WHEN COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION' AND OLD.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- route_stops
DROP TRIGGER IF EXISTS trg_pa_stops_ins;
CREATE TRIGGER trg_pa_stops_ins AFTER INSERT ON route_stops FOR EACH ROW
WHEN COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION' AND NEW.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_stops_upd;
CREATE TRIGGER trg_pa_stops_upd AFTER UPDATE ON route_stops FOR EACH ROW
WHEN (COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION' AND NEW.practice_session_id IS NULL)
  OR (COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION' AND OLD.practice_session_id IS NULL)
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_stops_del;
CREATE TRIGGER trg_pa_stops_del AFTER DELETE ON route_stops FOR EACH ROW
WHEN COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION' AND OLD.practice_session_id IS NULL
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- standards_revisions (activation or content change stales every plan)
DROP TRIGGER IF EXISTS trg_pa_std_ins;
CREATE TRIGGER trg_pa_std_ins AFTER INSERT ON standards_revisions FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_std_upd;
CREATE TRIGGER trg_pa_std_upd AFTER UPDATE ON standards_revisions FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- travel_matrix_cache
DROP TRIGGER IF EXISTS trg_pa_travel_ins;
CREATE TRIGGER trg_pa_travel_ins AFTER INSERT ON travel_matrix_cache FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_travel_upd;
CREATE TRIGGER trg_pa_travel_upd AFTER UPDATE ON travel_matrix_cache FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_travel_del;
CREATE TRIGGER trg_pa_travel_del AFTER DELETE ON travel_matrix_cache FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- geocode_cache
DROP TRIGGER IF EXISTS trg_pa_geo_ins;
CREATE TRIGGER trg_pa_geo_ins AFTER INSERT ON geocode_cache FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_geo_upd;
CREATE TRIGGER trg_pa_geo_upd AFTER UPDATE ON geocode_cache FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_geo_del;
CREATE TRIGGER trg_pa_geo_del AFTER DELETE ON geocode_cache FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- driver_working_confirmations (read by preflight(); a confirmation or its
-- removal changes what an approval is allowed to do)
DROP TRIGGER IF EXISTS trg_pa_dwc_ins;
CREATE TRIGGER trg_pa_dwc_ins AFTER INSERT ON driver_working_confirmations FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_dwc_del;
CREATE TRIGGER trg_pa_dwc_del AFTER DELETE ON driver_working_confirmations FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- plan_commits (read by eligibleOrderIds(): a committed day changes which
-- orders the next commit is allowed to touch). Its only writer today is the
-- approval batch, which already advances the authority through its route
-- writes — but coverage here is structural, not an inventory of today's
-- callers, and a future writer of plan_commits must not be able to slip in
-- under an open plan.
DROP TRIGGER IF EXISTS trg_pa_commits_ins;
CREATE TRIGGER trg_pa_commits_ins AFTER INSERT ON plan_commits FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;

-- Retention support for the artifact tables (pruned from the plan GET handler).
CREATE INDEX IF NOT EXISTS idx_plan_artifacts_expiry ON plan_artifacts (expires_at);
CREATE INDEX IF NOT EXISTS idx_plan_cas_created ON plan_cas (created_at);

-- Audit the model change itself.
INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
                       before_json, after_json, created_at)
VALUES ('aud_mig0016_authority', 'SYSTEM', 'migration-0016',
        'PLANNING_AUTHORITY_GLOBALIZED', 'planning_authority', 'PRODUCTION',
        '{"model":"per-date revision, advanced by endpoint code after the mutation"}',
        '{"model":"global revision per data mode, advanced by database triggers in the writer transaction"}',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
