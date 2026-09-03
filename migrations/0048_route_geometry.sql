-- 0048 — the actual shape of the roads (5.0H.49B).
--
-- HSF has had Google road data since 5.0H.12, but only ever as a MATRIX: how
-- long each leg takes and how far it is. That is what the optimizer needs and it
-- is all the optimizer was ever given.
--
-- It is not enough to draw. A matrix says Marla to Peter is nine minutes; it
-- says nothing about which streets those nine minutes are spent on. The first
-- map drew straight lines between pins and labelled them "the order of the
-- visits" — honest, and useless for the thing a map is actually for, which is
-- seeing at a glance that a route crosses the county twice.
--
-- So after the optimizer has decided the order, and only then, HSF asks Google
-- for the shape of exactly that route: origin, the stops in HSF's sequence
-- including every reload, destination, and waypoint optimisation explicitly OFF.
-- Google draws HSF's plan. It never chooses it.
--
-- CACHED BY FINGERPRINT, because geometry costs money and a route that has not
-- changed has not changed. The fingerprint covers the plan, the route version,
-- the driver and the exact ordered waypoint list — so scrolling, refreshing and
-- re-opening the day are free, and moving one reload invalidates one driver.

CREATE TABLE IF NOT EXISTS route_geometry_cache (
  id              TEXT PRIMARY KEY,
  /* Everything that can change the SHAPE of a driver's day, and nothing that
     cannot. Ordinary lateness does not appear here on purpose: a driver running
     ten minutes behind drives the same roads. */
  fingerprint     TEXT NOT NULL,
  delivery_date   TEXT NOT NULL,
  driver_id       TEXT NOT NULL,
  /* The ordered waypoints this geometry is FOR, so a cache hit can be proven to
     be a hit on the same route rather than assumed. */
  waypoints_json  TEXT NOT NULL,
  /* Encoded polylines, one per section. A day with more intermediate stops than
     the provider accepts in one request is fetched in ordered sections and
     stitched — never by dropping a stop or changing the order to fit a limit. */
  polylines_json  TEXT NOT NULL,
  section_count   INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL,          -- OK | ORDER_MISMATCH | UNROUTABLE | ERROR
  provider        TEXT NOT NULL DEFAULT 'GOOGLE',
  /* What it cost to learn this, for the cost guard. */
  requests_made   INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  expires_at      TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_geom_fingerprint
  ON route_geometry_cache (fingerprint);
CREATE INDEX IF NOT EXISTS idx_geom_day
  ON route_geometry_cache (delivery_date, driver_id);

-- What the geometry layer actually did, so the cost guard is measured rather
-- than estimated. One row per attempt, pruned by date.
CREATE TABLE IF NOT EXISTS route_geometry_usage (
  id              TEXT PRIMARY KEY,
  delivery_date   TEXT NOT NULL,
  driver_id       TEXT,
  outcome         TEXT NOT NULL,          -- CACHE_HIT | FETCHED | FAILED | SKIPPED
  sections        INTEGER NOT NULL DEFAULT 0,
  requests_made   INTEGER NOT NULL DEFAULT 0,
  http_status     INTEGER,
  /* NO ADDRESSES. A usage log is not a place to accumulate a list of where
     customers live. */
  note            TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_geom_usage_day
  ON route_geometry_usage (delivery_date);
