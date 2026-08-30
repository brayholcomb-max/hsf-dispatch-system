-- HSF 5.0H.2 — a reviewer's identity must survive the sheet being sorted, and
-- an unchanged poll must cost nothing. ADDITIVE ONLY.
--
-- TWO REAL DEFECTS THIS FIXES.
--
-- 1. IDENTITY WAS A ROW NUMBER. `(spreadsheet, sheet, row_number)` was the
--    primary identity of a reviewer record. Sort the sheet, insert a row at the
--    top, or delete one, and every row below shifts — which would have handed
--    one person's match, thank-you status and bonus to a different person. Row
--    position is now LOCATION metadata; identity comes from the row's own
--    content, and when the content is not distinctive enough to be sure, the
--    sync fails closed and asks a human rather than merging two adults.
--
-- 2. UNCHANGED ROWS COST WRITES. Every poll touched `last_seen_at` on every
--    row. At 500 rows once a minute that is 720,000 D1 row writes a day against
--    a 100,000/day Free plan limit — the review sheet would have taken the
--    whole backend down with it. Unchanged rows are now never written.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- 1. STABLE IDENTITY
-- ---------------------------------------------------------------------------
ALTER TABLE review_source_rows ADD COLUMN identity_key TEXT;
-- Why this row could not be identified confidently, when that happens.
ALTER TABLE review_source_rows ADD COLUMN identity_conflict TEXT;
-- Where it was last seen, for a human looking at the sheet. Never identity.
ALTER TABLE review_source_rows ADD COLUMN last_row_number INTEGER;

-- Identity is unique per sheet. The old row-number index is left in place for
-- existing rows but is no longer how a row is found.
CREATE UNIQUE INDEX IF NOT EXISTS idx_rsr_identity
  ON review_source_rows (spreadsheet_id, sheet_name, identity_key)
  WHERE identity_key IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. POLL ACCOUNTING — so health does not require touching every row.
-- ---------------------------------------------------------------------------
ALTER TABLE order_sources ADD COLUMN last_poll_status TEXT;    -- OK | ERROR
ALTER TABLE order_sources ADD COLUMN rows_seen_last_poll INTEGER;
ALTER TABLE order_sources ADD COLUMN rows_changed_last_poll INTEGER;

-- ---------------------------------------------------------------------------
-- 3. THE REAL-ROUTING SEAM.
--
-- Not activated in this pass: no key, no billing, no calls. The cache exists so
-- that when a provider is switched on, a geocode is paid for once and a matrix
-- lookup is keyed by something that can be invalidated on purpose.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS geocode_cache (
  id              TEXT PRIMARY KEY,
  address_key     TEXT NOT NULL,        -- normalized address, the cache key
  raw_address     TEXT NOT NULL,
  status          TEXT NOT NULL,        -- OK | AMBIGUOUS | NOT_FOUND | ERROR
  latitude        REAL,
  longitude       REAL,
  place_id        TEXT,
  formatted       TEXT,
  location_type   TEXT,                 -- ROOFTOP | RANGE_INTERPOLATED | …
  provider        TEXT NOT NULL,        -- GOOGLE | MANUAL | NONE
  provider_version TEXT,
  confidence      TEXT,
  raw_json        TEXT,
  created_at      TEXT NOT NULL,
  refreshed_at    TEXT,
  /* An address the Operator edited must not keep an old pin. */
  invalidated_at  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_geo_key
  ON geocode_cache (address_key, provider) WHERE invalidated_at IS NULL;

CREATE TABLE IF NOT EXISTS travel_matrix_cache (
  id              TEXT PRIMARY KEY,
  origin_key      TEXT NOT NULL,        -- place id or rounded lat,lng
  dest_key        TEXT NOT NULL,
  departure_bucket TEXT NOT NULL,       -- e.g. 2026-08-15T08 — traffic varies by hour
  provider        TEXT NOT NULL,
  provider_version TEXT,
  duration_seconds INTEGER,
  distance_meters INTEGER,
  status          TEXT NOT NULL,        -- OK | UNROUTABLE | ERROR
  raw_json        TEXT,
  created_at      TEXT NOT NULL,
  expires_at      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_matrix_key
  ON travel_matrix_cache (origin_key, dest_key, departure_bucket, provider);

-- Where an address stands. An order whose address cannot be resolved goes to
-- ADDRESS NEEDS REVIEW rather than being silently guessed onto a route.
ALTER TABLE orders ADD COLUMN geocode_status TEXT;      -- OK | AMBIGUOUS | NOT_FOUND | NOT_ATTEMPTED
ALTER TABLE orders ADD COLUMN geocode_place_id TEXT;
ALTER TABLE orders ADD COLUMN geocode_lat REAL;
ALTER TABLE orders ADD COLUMN geocode_lng REAL;
ALTER TABLE orders ADD COLUMN geocode_checked_at TEXT;

-- What a plan was actually built from, recorded on the plan itself so an
-- approved route can never later be mistaken for road-aware when it was not.
ALTER TABLE routes ADD COLUMN travel_basis TEXT;        -- ESTIMATED | REAL_ROAD_DATA
ALTER TABLE routes ADD COLUMN stop_order_reviewed_by TEXT;
ALTER TABLE routes ADD COLUMN stop_order_reviewed_at TEXT;
