-- ---------------------------------------------------------------------------
-- A DRIVER CHANGES TRUCKS IN THE MIDDLE OF A DAY (5.0H.59, Phase 2A)
--
-- NOT DESTRUCTIVE. One new table. No row is deleted, no column is rewritten,
-- and a day where nobody swaps trucks reads exactly as it does today.

--
-- WHY THIS NEEDS A RECORD OF ITS OWN.
--
-- The parts were already right and were not joined up. `route_load_events`
-- knows which physical truck the WOOD went into. `routes.approved_truck_id`
-- knows which truck the DAY was sized against. `driver_day_truck` knows which
-- truck the driver says he is bringing. Migration 0051 wrote the distinction
-- down in as many words: "They are the same until somebody swaps trucks at
-- lunchtime."
--
-- At lunchtime they stop being the same, and until now nothing recorded what
-- happened to the wood. The engine could tell that the truck under the driver
-- was not the truck the wood was loaded into — `canServeFromOnboard` returns
-- `wrong_truck` — but nobody could tell it that the wood had been MOVED, so a
-- driver who transferred eight Juniors into the Silverado in the barn yard was
-- planned as though he had none.
--
-- THE WOOD DOES NOT MOVE BY ITSELF, AND THAT IS THE WHOLE POINT. Three things
-- can have happened, and the software cannot work out which:
--
--   TRANSFERRED   the remaining wood was physically moved across. The onboard
--                 inventory follows the driver into the new truck.
--   RELOADED      the new truck was loaded at the barn from scratch. Whatever
--                 was on the old truck is not on this one.
--   UNKNOWN       nobody said. The day fails closed: the new truck is treated
--                 as carrying nothing that can be promised to anybody, and the
--                 currently approved route is left exactly as it is.
--
-- WHAT A SWITCH IS NOT: retrospective. Completed loads keep the truck they were
-- completed in, capacity evidence stays attached to the physical truck that
-- earned it, and nothing about a delivery already made is rewritten. A truck
-- switch is a statement about the rest of the day.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS truck_switches (
  id                  TEXT PRIMARY KEY,
  delivery_date       TEXT NOT NULL,
  driver_id           TEXT NOT NULL,

  -- Both trucks are named explicitly. "He changed trucks" without saying from
  -- what is not a record anybody can act on later.
  from_truck_id       TEXT,
  to_truck_id         TEXT NOT NULL,

  -- What happened to the wood that was on the old truck.
  --   TRANSFERRED  moved across; the onboard inventory follows the driver
  --   RELOADED     the new truck was loaded at the barn instead
  --   UNKNOWN      nobody said, and nothing may be promised from it
  wood               TEXT NOT NULL,

  -- How much was moved, when it is known. Null for RELOADED and UNKNOWN, and
  -- null for a TRANSFERRED switch where nobody counted — in which case the
  -- inventory that was on the old truck is carried across whole.
  transferred_je      REAL,

  -- WHEN, in the day, so a switch cannot be read as applying to work that was
  -- already finished before it happened.
  switched_at         TEXT NOT NULL,

  actor_type          TEXT NOT NULL,   -- OPERATOR | DRIVER
  actor_id            TEXT,
  note                TEXT,

  practice_session_id TEXT,
  created_at          TEXT NOT NULL,

  FOREIGN KEY (driver_id)     REFERENCES drivers(id),
  FOREIGN KEY (to_truck_id)   REFERENCES trucks(id),
  CHECK (wood IN ('TRANSFERRED', 'RELOADED', 'UNKNOWN'))
);

-- A driver's switches on a day, newest last. Deliberately NOT unique: a driver
-- can swap back, and a day that pretends he cannot would refuse to record what
-- actually happened.
CREATE INDEX IF NOT EXISTS idx_truck_switch_day
  ON truck_switches (delivery_date, driver_id, switched_at);

-- NOTHING ELSE IS ALTERED, AND THAT IS DELIBERATE.
--
-- A first draft of this migration added `moved_to_truck_id` and `moved_at` to
-- `route_load_events` so a transfer could be stamped onto the load it moved.
-- The database refused the write: migration 0029's trigger makes that table
-- append-only. The refusal was right, and the columns are gone.
--
-- A load event is the record of something that happened at a moment. The truck
-- it names is the truck that physically carried that load, and it is what
-- capacity learning is attributed by — a load that fitted the Frontier proves
-- nothing about the Silverado and must go on saying Frontier for ever. The
-- transfer is a different fact about a different moment, and it lives in the
-- table above. `onboardInventory` reads the two together.
