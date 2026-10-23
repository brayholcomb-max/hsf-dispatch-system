-- ADDRESS TRUTH (address-truth-1, Operator 5.0H.144.0 / Driver 4.26.3, owner 2026-10-23).
--
-- Fri 10/23: Conrad tapped Navigate for his first stop and drove to the wrong town. Greg Hallingham typed
-- "795 Maple Hollow Rd, Cumming, 30076" (30076 is Roswell), Nancy Mallingham "311 Willow Bend Trail, Cumming 30115"
-- (Canton), Shawn Bansworth "2972 Fern Creek Rd, Cumming, 30518" (Buford). Apple Maps and Waze trust the town
-- over the ZIP. Every order's geocode_status was NULL: nothing had ever checked an address on a map.
--
-- Every address is now checked at intake and on every edit (functions/_lib/address-truth.mjs):
--   VERIFIED     a house-level map match, and the town agrees with the ZIP
--   NEEDS_LOOK   the town and ZIP disagree, a partial or street-level match, no house number, no ZIP
--   NOT_CHECKED  the map was not available; checked again later, never blocks anything
--   KEPT         a person looked and kept the address as typed
-- The driver's map buttons navigate by the verified coordinates (orders.geocode_lat / geocode_lng).
--
-- Additive only. Old rows read NULL ("never checked") until the backfill or the next edit checks them.

ALTER TABLE orders ADD COLUMN address_status TEXT;          -- VERIFIED | NEEDS_LOOK | NOT_CHECKED | KEPT
ALTER TABLE orders ADD COLUMN address_checked_for TEXT;     -- the exact address text the status is about
ALTER TABLE orders ADD COLUMN address_formatted TEXT;       -- the verified address, the driver's label
ALTER TABLE orders ADD COLUMN address_suggested TEXT;       -- NEEDS_LOOK: the corrected address to offer
ALTER TABLE orders ADD COLUMN address_suggested_lat REAL;
ALTER TABLE orders ADD COLUMN address_suggested_lng REAL;
ALTER TABLE orders ADD COLUMN address_reasons_json TEXT;    -- [{ code, says, ... }]
ALTER TABLE orders ADD COLUMN address_provider TEXT;        -- GOOGLE_ROUTES | GOOGLE_GEOCODING | FIXTURE | NONE
ALTER TABLE orders ADD COLUMN address_checked_at TEXT;
ALTER TABLE orders ADD COLUMN address_decided_by TEXT;      -- who pressed USE THIS / KEEP AS TYPED
ALTER TABLE orders ADD COLUMN address_decided_at TEXT;

-- One lookup per distinct address, ever. Kept apart from geocode_cache on purpose: geocode_cache is part
-- of the planner's input hash (day-commit computeInputHash), so a lookup written there would make every
-- approved plan look out of date. A lookup here changes no plan.
CREATE TABLE IF NOT EXISTS address_lookup_cache (
  id            TEXT PRIMARY KEY,
  address_key   TEXT NOT NULL,          -- geo-provider addressKey()
  provider      TEXT NOT NULL,          -- GOOGLE_ROUTES | GOOGLE_GEOCODING | FIXTURE
  status        TEXT NOT NULL,          -- OK | NOT_FOUND
  latitude      REAL,
  longitude     REAL,
  place_id      TEXT,
  facts_json    TEXT,                   -- { precision, partial, candidates, zip, town, formatted, types }
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_address_lookup_key ON address_lookup_cache (address_key, provider);

CREATE INDEX IF NOT EXISTS idx_orders_address_status ON orders (address_status);
