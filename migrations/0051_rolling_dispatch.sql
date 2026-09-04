-- ---------------------------------------------------------------------------
-- REPLANNING A SATURDAY FROM WHERE THE DRIVERS ACTUALLY ARE (5.0H.57)
--
-- NOT DESTRUCTIVE. This migration only ADDS: two columns and one table. No
-- index is dropped, no row is deleted, no column is rewritten. Every existing
-- row keeps its meaning and reads back exactly as before.
--
-- WHY THESE THREE FACTS, AND NOT MORE.
--
-- A repair at 11:30 is not a repair at 8:00. To plan the rest of a day that is
-- already happening, the software has to know three things it currently does
-- not write down anywhere:
--
--   1. WHAT WOOD IS PHYSICALLY ON EACH TRUCK.
--
--      `route_load_events` already records that a load LEFT_BARN and its
--      planned Junior-equivalent total. What it does not record is WHAT that
--      load was made of — and the composition cannot be recovered later,
--      because a mid-day repair edits the very route rows you would have to
--      read to reconstruct it. So the composition is frozen at the moment the
--      truck pulls away, in the event that says it pulled away.
--
--      This matters because TRUCK CAPACITY IS NOT INVENTORY. A Silverado holds
--      1.75 Junior-equivalents; that says nothing about whether there are 1.75
--      Junior-equivalents in it right now. Planning a late order against
--      capacity rather than against contents is how a driver is sent to a
--      customer with an empty bed.
--
--   2. WHETHER THE DRIVER'S PHONE ACTUALLY TOOK THE NEW ROUTE.
--
--      `route_downloads` proves a fetch. A fetch is not an acceptance: the
--      phone may have pulled a version and never shown it to anybody, or shown
--      it and had the driver still working from the old one. When Harlan sends
--      a time-sensitive change he needs to know whether it reached the person,
--      because the answer decides whether he picks up the telephone.
--
--   3. WHERE A DRIVER IS, WHEN THE ANSWER IS NOT GPS.
--
--      Nothing is added for this. A just-completed stop is already recorded on
--      `route_stops` and `completion_events`, and that is a better operational
--      anchor than a stale coordinate. Adding a table for it would create a
--      second place where "where is Conrad" is answered, and two answers is
--      worse than one.
-- ---------------------------------------------------------------------------

-- 1. WHAT LEFT THE BARN, FROZEN AT THE MOMENT IT LEFT.
--
-- JSON rather than rows: this is a photograph of one event, never queried by
-- its parts, and never edited. A child table would invite exactly the updating
-- that would destroy its value as evidence.
ALTER TABLE route_load_events ADD COLUMN composition_json TEXT;

-- The truck a load left in. `routes.approved_truck_id` says which truck the DAY
-- was approved against; this says which truck the WOOD is in. They are the same
-- until somebody swaps trucks at lunchtime, and on that day the difference is
-- the whole point: wood does not move from a Frontier to a Silverado because
-- the software changed its mind about which one Lowell is driving.
ALTER TABLE route_load_events ADD COLUMN truck_id TEXT;

-- 2. THE PHONE TOOK IT, AND SAYS SO.
--
-- Separate from route_downloads because they are different facts and one must
-- not be allowed to stand in for the other. A download is the server's
-- observation; an acceptance is the driver's app saying "I am now working from
-- this version".
CREATE TABLE IF NOT EXISTS route_version_accepted (
  id             TEXT PRIMARY KEY,
  route_id       TEXT NOT NULL,
  route_version  INTEGER NOT NULL,
  driver_id      TEXT NOT NULL,
  device_id      TEXT,
  delivery_date  TEXT NOT NULL,

  -- APPLIED  the app is now working from this version
  -- WAITING  the app has it, and is holding it until a safe boundary because
  --          the driver is parked at a customer or actively driving
  state          TEXT NOT NULL,

  accepted_at    TEXT NOT NULL,
  -- The phone's own clock, so a queued acceptance that arrives after a tunnel
  -- is never read as having happened when it landed.
  recorded_at    TEXT,

  practice_session_id TEXT,

  FOREIGN KEY (route_id)  REFERENCES routes(id),
  FOREIGN KEY (driver_id) REFERENCES drivers(id),
  CHECK (state IN ('APPLIED', 'WAITING'))
);

-- One row per driver per version: a phone that applies the same version twice
-- (a reload, a replayed queue) is stating the same fact, not a second one.
CREATE UNIQUE INDEX IF NOT EXISTS idx_route_accept_once
  ON route_version_accepted (route_id, route_version, driver_id, state);

CREATE INDEX IF NOT EXISTS idx_route_accept_day
  ON route_version_accepted (delivery_date, driver_id, accepted_at DESC);
