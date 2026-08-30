-- 0025 — the approved day carries its LOAD bands (5.0H.18, Gate 4).
--
-- The planner has produced LOAD 1 / BARN RELOAD / LOAD 2 bands since 5.0H.12,
-- and none of it survived approval: `route_stops` recorded only a sequence, so
-- the driver received a flat list of customers with the barn trip in the middle
-- invisible. A reload is the most expensive thing on a Saturday and the thing a
-- driver most needs to see coming.
--
-- Banded on the SERVER at commit time from evidenced truck capacity and the
-- approved stop order, not taken from the client — a band supplied by a browser
-- is a capacity claim from an untrusted source.
ALTER TABLE route_stops ADD COLUMN load_index INTEGER NOT NULL DEFAULT 1;

-- Junior-equivalents for this stop at approval, so the manifest can show what
-- the load actually holds without re-deriving it from live standards that may
-- have moved since.
ALTER TABLE route_stops ADD COLUMN load_je REAL;

-- The route's own record of how many loads the approved day needs, so the
-- Driver app can say "LOAD 2 of 3" without recomputing the plan.
ALTER TABLE routes ADD COLUMN load_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE routes ADD COLUMN capacity_je REAL;

-- Actual reload timing, kept for the actual-versus-planned evidence base. Not
-- used to rewrite any standard from one observation.
CREATE TABLE IF NOT EXISTS route_load_events (
  id            TEXT PRIMARY KEY,
  route_id      TEXT NOT NULL,
  driver_id     TEXT NOT NULL,
  delivery_date TEXT NOT NULL,
  load_index    INTEGER NOT NULL,
  event         TEXT NOT NULL,      -- LOAD_CONFIRMED | LEFT_BARN | RELOAD_ARRIVED | ROUTE_RETURNED
  planned_je    REAL,
  note          TEXT,
  write_key     TEXT,
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_load_event_key
  ON route_load_events (write_key) WHERE write_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_load_event_route
  ON route_load_events (route_id, load_index, created_at);

-- Evidence, so append-only.
DROP TRIGGER IF EXISTS trg_load_events_no_update;
CREATE TRIGGER trg_load_events_no_update
BEFORE UPDATE ON route_load_events FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'route_load_events is append-only');
END;
