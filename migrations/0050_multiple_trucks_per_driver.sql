-- ---------------------------------------------------------------------------
-- A DRIVER CAN HAVE MORE THAN ONE TRUCK (5.0H.56, Parts 7-16)
--
-- DESTRUCTIVE: THIS MIGRATION DROPS AN INDEX.
--
--   DROP INDEX idx_truck_one_active_per_driver
--
-- NO ROW IS DELETED AND NO COLUMN IS REWRITTEN. The index being dropped is the
-- uniqueness constraint that allowed a driver only one active truck; removing
-- it is the entire point of this migration, and it is replaced immediately
-- below by a narrower one that still forbids listing the SAME truck twice.
--
-- Safe to run against the live database: every existing driver has at most one
-- truck today, so nothing that is currently legal becomes illegal, and nothing
-- that exists is touched.
--
-- Migration 0019 wrote this rule, and it was right at the time:
--
--   "A driver has at most one active canonical truck profile. Two would make
--    'their capacity' ambiguous exactly when the planner needs one answer."
--
-- The reasoning still holds. What changed is the business: one driver now has
-- his own truck AND access to his father's, and the two have materially
-- different beds. Forcing HSF to pick one permanently means either planning a
-- small truck when a large one is available — paying for reloads that did not
-- need to happen — or planning a large truck that might not be there.
--
-- SO THE AMBIGUITY IS RESOLVED WHERE IT ACTUALLY EXISTS: on the day.
--
--   trucks              every truck a driver could bring. More than one is now
--                       legal. Capacity evidence belongs to the TRUCK, because
--                       a load that fitted the Frontier says nothing about the
--                       Silverado.
--   driver_day_truck    which one is coming on one particular delivery date.
--                       Exactly one per driver per day, or none.
--
-- The planner asks for a driver's truck ON A DATE. A driver with one truck
-- resolves to it with nothing to choose, so nothing about a normal Saturday
-- changes. A driver with two and no selection resolves to NOTHING, and the day
-- fails closed rather than the software picking a truck on somebody's behalf.
--
-- WHAT THIS DELIBERATELY DOES NOT DO: pick "the biggest", "the last one used",
-- or "the model's favourite". Driving somebody else's truck is a permission a
-- person gives, not an inference software may make.
-- ---------------------------------------------------------------------------

-- 1. Two trucks are no longer a constraint violation.
DROP INDEX IF EXISTS idx_truck_one_active_per_driver;

-- A driver may still not have the SAME truck listed twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_truck_unique_per_driver
  ON trucks (driver_id, id, COALESCE(practice_session_id, ''))
  WHERE active = 1 AND driver_id IS NOT NULL;

-- 2. Which truck a driver is bringing on one day.
CREATE TABLE IF NOT EXISTS driver_day_truck (
  id                  TEXT PRIMARY KEY,
  delivery_date       TEXT NOT NULL,
  driver_id           TEXT NOT NULL,
  truck_id            TEXT NOT NULL,

  -- WHO DECIDED, AND HOW. An Operator choosing on the planning screen and a
  -- driver correcting it at the barn are different events with different
  -- authority, and a plan that was approved against the wrong truck has to be
  -- able to say which happened.
  --   OPERATOR_CHOSE   picked while planning the day
  --   AUTO_ONLY_TRUCK  the driver has exactly one; nobody chose anything
  --   DRIVER_CONFIRMED the driver said yes, this is what I have
  --   DRIVER_CHANGED   the driver turned up in something else
  chosen_by           TEXT NOT NULL,
  chosen_at           TEXT NOT NULL,
  actor_id            TEXT,
  note                TEXT,

  -- Practice days never touch real planning.
  practice_session_id TEXT,

  FOREIGN KEY (driver_id) REFERENCES drivers(id),
  FOREIGN KEY (truck_id)  REFERENCES trucks(id),
  CHECK (chosen_by IN ('OPERATOR_CHOSE','AUTO_ONLY_TRUCK','DRIVER_CONFIRMED','DRIVER_CHANGED'))
);

-- One truck per driver per day. A second choice REPLACES the first rather than
-- accumulating, so "which truck is Lowell bringing" always has one answer.
CREATE UNIQUE INDEX IF NOT EXISTS idx_day_truck_one_per_driver
  ON driver_day_truck (delivery_date, driver_id, COALESCE(practice_session_id, ''));

CREATE INDEX IF NOT EXISTS idx_day_truck_by_truck
  ON driver_day_truck (truck_id, delivery_date);

-- 3. THE APPROVED DAY ALREADY REMEMBERS WHICH TRUCK IT WAS APPROVED AGAINST.
--
-- `routes.approved_truck_id`, `approved_capacity_je`, `approved_capacity_basis`
-- and `approved_capacity_model_rev` were added when capacity first became
-- learnable, and they are exactly the freeze this pass needs: a day approved in
-- September against a truck believed to hold 1.55 Juniors still reads 1.55 in
-- December when that truck has proved 1.20.
--
-- So nothing is added here. A second set of columns holding the same fact would
-- be two records that can disagree, which is worse than none. The only thing
-- missing was a human label, and that is worth one column — an id tells a
-- person reading the history nothing about which truck it was.
ALTER TABLE routes ADD COLUMN approved_truck_described_as TEXT;
