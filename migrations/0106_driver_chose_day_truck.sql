-- 0106 — REWRITES driver_day_truck (DROPS the old table after copying every row): THE DRIVER SAYS WHICH TRUCK HE IS
-- BRINGING (truck-pick-1, Driver 4.25.0; owner 2026-10-21).
--
-- Lowell texted "I'll be taking my dad's truck for the deliveries, which is a 2018 Chevrolet Silverado 1500". The owner:
-- "He should be able to select which truck he's choosing when he goes into the app." The Driver app now asks a driver
-- with two or more trucks "Which truck are you bringing Saturday?" and records his tap in driver_day_truck, the same
-- table the Operator's choice lives in, so the planner, the sent-day checks and the screens read one answer.
--
-- The tap is the driver's own choice, which is a different event from the Operator choosing (OPERATOR_CHOSE), from a
-- driver confirming what was chosen for him (DRIVER_CONFIRMED), and from a driver turning up in something else
-- (DRIVER_CHANGED). So one new value, DRIVER_CHOSE. It carries the same authority as OPERATOR_CHOSE for planning:
-- trucks.mjs resolves a choice by truck_id and never by who made it.
--
-- SQLite cannot change a CHECK in place, so the table is rebuilt: same columns, same rows, same indexes, one more
-- allowed value. Nothing references driver_day_truck and it has no triggers, so nothing else is touched.
ALTER TABLE driver_day_truck RENAME TO driver_day_truck_old;
CREATE TABLE driver_day_truck (
  id                  TEXT PRIMARY KEY,
  delivery_date       TEXT NOT NULL,
  driver_id           TEXT NOT NULL,
  truck_id            TEXT NOT NULL,

  --   OPERATOR_CHOSE   picked while planning the day
  --   AUTO_ONLY_TRUCK  the driver has exactly one; nobody chose anything
  --   DRIVER_CONFIRMED the driver said yes, this is what I have
  --   DRIVER_CHANGED   the driver turned up in something else
  --   DRIVER_CHOSE     the driver tapped which of his trucks is coming (0106)
  chosen_by           TEXT NOT NULL,
  chosen_at           TEXT NOT NULL,
  actor_id            TEXT,
  note                TEXT,

  -- Practice days never touch real planning.
  practice_session_id TEXT,

  FOREIGN KEY (driver_id) REFERENCES drivers(id),
  FOREIGN KEY (truck_id)  REFERENCES trucks(id),
  CHECK (chosen_by IN ('OPERATOR_CHOSE','AUTO_ONLY_TRUCK','DRIVER_CONFIRMED','DRIVER_CHANGED','DRIVER_CHOSE'))
);

INSERT INTO driver_day_truck (id, delivery_date, driver_id, truck_id, chosen_by, chosen_at, actor_id, note, practice_session_id)
  SELECT id, delivery_date, driver_id, truck_id, chosen_by, chosen_at, actor_id, note, practice_session_id FROM driver_day_truck_old;

DROP TABLE driver_day_truck_old;

CREATE UNIQUE INDEX IF NOT EXISTS idx_day_truck_one_per_driver
  ON driver_day_truck (delivery_date, driver_id, COALESCE(practice_session_id, ''));

CREATE INDEX IF NOT EXISTS idx_day_truck_by_truck
  ON driver_day_truck (truck_id, delivery_date);
