-- 0119 — what the road matrix costs, and a truck's position is not a planning input (maps-cost-1, 2026-11-07).
--
-- Google's $25 budget alert hit 100% on 11/6; almost all of it was Compute Route Matrix Essentials
-- ($5 per 1,000 elements past 10,000 free a month). Additive: two new tables and three triggers
-- recreated with a WHEN clause. Nothing existing is altered or removed.

-- One row per travel-matrix call: which screen asked, how many legs it needed, how many came from
-- the cache and how many elements Google billed. NO ADDRESSES (same rule as route_geometry_usage).
CREATE TABLE IF NOT EXISTS travel_matrix_usage (
  id              TEXT PRIMARY KEY,
  screen          TEXT NOT NULL,          -- plan | rolling | rolling-auto | suggest | reload-point | distance | day | unknown
  delivery_date   TEXT,
  outcome         TEXT NOT NULL,          -- CACHE_HIT | CACHE_UNROUTABLE | FETCHED | PARTIAL | FAILED | CEILING
  points          INTEGER NOT NULL DEFAULT 0,
  elements_needed INTEGER NOT NULL DEFAULT 0,
  elements_cached INTEGER NOT NULL DEFAULT 0,
  elements_billed INTEGER NOT NULL DEFAULT 0,
  requests_made   INTEGER NOT NULL DEFAULT 0,
  http_status     INTEGER,
  note            TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_matrix_usage_created ON travel_matrix_usage (created_at);

-- The automatic rolling repair's last answer per day, so opening the plan does not re-run it (and
-- re-buy every truck's road) more than once in ten minutes. One row per date, overwritten; no driver
-- positions are stored in it (they are read fresh on every open).
CREATE TABLE IF NOT EXISTS rolling_auto_answers (
  delivery_date   TEXT PRIMARY KEY,
  commit_id       TEXT,
  computed_at     TEXT NOT NULL,
  answer_json     TEXT NOT NULL
);

-- A leg out of a truck's position (origin_key 'gps:...', geo-provider.mjs gpsPoint) is not a planning
-- input: only the rolling repair reads it. It no longer advances the planning authority, so buying
-- one never makes an open plan stale. day-commit.mjs leaves the same rows out of the input hash.
DROP TRIGGER IF EXISTS trg_pa_travel_ins;
CREATE TRIGGER trg_pa_travel_ins AFTER INSERT ON travel_matrix_cache FOR EACH ROW
WHEN NEW.origin_key NOT LIKE 'gps:%'
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_travel_upd;
CREATE TRIGGER trg_pa_travel_upd AFTER UPDATE ON travel_matrix_cache FOR EACH ROW
WHEN NEW.origin_key NOT LIKE 'gps:%'
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
DROP TRIGGER IF EXISTS trg_pa_travel_del;
CREATE TRIGGER trg_pa_travel_del AFTER DELETE ON travel_matrix_cache FOR EACH ROW
WHEN OLD.origin_key NOT LIKE 'gps:%'
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
