/* Pass 5.0H.33 — the barn finally has an address.

   Until now production held the barn as `{ id: 'barn', name: 'The barn' }` — a
   name and nothing else. It never mattered, because the flat estimator says
   every customer is fifteen minutes from the barn whatever the barn is. It
   matters completely with real roads: every route starts there, ends there, and
   returns there to reload, and a road matrix cannot begin at a name.

   Supplied by the owner on 2026-08-30: 4081 Timber Ridge Road, Ball Ground,
   Georgia.

   THE ZIP IS DELIBERATELY NULL. The owner gave a street, a town and a state,
   and that is what is recorded. Ball Ground has a well-known ZIP and it would
   have been easy to fill in — and it would have been HSF asserting a fact
   nobody told it, in the one record every route in the business is measured
   from. Geocoding resolves the ZIP itself; a wrong one would send a truck to
   the wrong county. */

CREATE TABLE IF NOT EXISTS load_points (
  id              TEXT PRIMARY KEY,
  label           TEXT NOT NULL,
  street          TEXT,
  city            TEXT,
  state           TEXT,
  zip             TEXT,
  /* Filled by geocoding when road data is switched on; never guessed. */
  latitude        REAL,
  longitude       REAL,
  place_id        TEXT,
  geocode_status  TEXT NOT NULL DEFAULT 'NOT_GEOCODED',
  is_home_base    INTEGER NOT NULL DEFAULT 0,
  active          INTEGER NOT NULL DEFAULT 1,
  /* Where the address came from, so nobody has to wonder later whether a
     person said it or software inferred it. */
  source          TEXT NOT NULL DEFAULT 'OWNER',
  verified_by     TEXT,
  verified_at     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

INSERT OR IGNORE INTO load_points
  (id, label, street, city, state, zip, is_home_base, active,
   source, verified_by, verified_at, created_at, updated_at)
VALUES
  ('barn', 'The barn', '4081 Timber Ridge Road', 'Ball Ground', 'GA', NULL, 1, 1,
   'OWNER', 'Bray Holcomb', strftime('%Y-%m-%dT%H:%M:%fZ','now'),
   strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));

/* MOVING THE BARN INVALIDATES EVERY ROAD PLAN.

   Distances are measured from here. If the load point moves — a new barn, a
   corrected street, a re-geocode — every cached leg that starts or ends at it
   is wrong, and a plan built on it would be confidently wrong. The travel cache
   is dropped for that point rather than left to expire on its own schedule. */
DROP TRIGGER IF EXISTS trg_load_point_move_invalidates_travel;
CREATE TRIGGER trg_load_point_move_invalidates_travel
AFTER UPDATE OF street, city, state, zip, latitude, longitude, place_id ON load_points
FOR EACH ROW
WHEN OLD.street IS NOT NEW.street OR OLD.city IS NOT NEW.city
  OR OLD.state IS NOT NEW.state OR OLD.zip IS NOT NEW.zip
  OR OLD.latitude IS NOT NEW.latitude OR OLD.longitude IS NOT NEW.longitude
  OR OLD.place_id IS NOT NEW.place_id
BEGIN
  DELETE FROM travel_matrix_cache
   WHERE origin_key = 'place:' || COALESCE(OLD.place_id, '~none~')
      OR dest_key   = 'place:' || COALESCE(OLD.place_id, '~none~');
END;
