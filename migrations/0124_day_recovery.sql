-- 0124 — DAY RECOVERY: a driver out mid-day, a stop held for a driver, where a driver's end is measured, and a quick
-- truck-size correction (day-recovery-1, 2026-11-08).
--
-- Additive only: one nullable column on driver_availability and four new tables. No UPDATE, no DROP.
-- (0122-0123 are reserved for wood-from-order-1, another branch.)
--
-- Owner (Bray, Sunday 11/8, during Warrick F's truck breakdown at 8:15 AM): "the app needs to be better for the stuff we
-- typically do, I cant emphasis this anymore!!!" Moving one driver's three stops took ~10 API calls: route-insert
-- refused ALREADY_ON_A_ROUTE, APPROVE_ALL refused a stop with no driver yet ("not a whole-day approval"), a spare
-- driver who had said YES was refused (left out of the crew), PAST_DRIVER_END counted the drive back to the barn for
-- a driver who goes home after his last stop, two trucks were planned at the wrong size, and every moved customer's
-- text was written by hand.
--
-- driver_availability.end_measure   NULL or LAST_DELIVERY: the end he stated ("till 4") is when his LAST DELIVERY is
--                                   done and he goes home (owner 11/8, and the pay rule of 11/2). BACK_AT_BARN: he has
--                                   to be back at the barn by it. NULL reads as LAST_DELIVERY (effective-window.mjs).
--                                   Not to be confused with end_basis (0095: who stated the end, STATED).
--
-- held_stops       a delivery waiting for a driver on a live day ("Hold (no driver yet)" in DRIVER IS OUT). While it is
--                  active (released_at NULL and no live stop for the order that day) a whole-day approval may leave it
--                  out, TODAY shows it first as "Needs a driver", and the day cannot be closed out.
-- driver_outs      one row per DRIVER IS OUT that was sent: whose stops went where, which were held, which spare
--                  drivers were put back in the crew, the reason. Evidence only.
-- recovery_texts   the customer update texts DRIVER IS OUT drafted (a new driver, or a new time outside what the customer
--                  was told). Drafts only: HSF never sends them. A person marks one SENT or SKIPPED.
-- truck_capacity_statements   "Truck holds about N Juniors (driver said)" from TODAY: who said it, the number, what the
--                  truck was planned at before. The number itself is written to trucks.working_capacity_je.
--
-- Rollback: drop the four tables; the column is ignored by older code (which measured every end at the barn).

ALTER TABLE driver_availability ADD COLUMN end_measure TEXT;

CREATE TABLE IF NOT EXISTS held_stops (
  id                 TEXT PRIMARY KEY,
  delivery_date      TEXT NOT NULL,
  order_id           TEXT NOT NULL,
  from_driver_id     TEXT,
  from_stop_id       TEXT,
  reason             TEXT,
  driver_out_id      TEXT,
  held_at            TEXT NOT NULL,
  held_by            TEXT,
  released_at        TEXT,
  released_by        TEXT,
  release_reason     TEXT
);
CREATE INDEX IF NOT EXISTS idx_held_stops_day ON held_stops (delivery_date, released_at);
CREATE INDEX IF NOT EXISTS idx_held_stops_order ON held_stops (order_id);

CREATE TABLE IF NOT EXISTS driver_outs (
  id                 TEXT PRIMARY KEY,
  delivery_date      TEXT NOT NULL,
  driver_id          TEXT NOT NULL,
  reason             TEXT,
  moves_json         TEXT,
  held_json          TEXT,
  crew_added_json    TEXT,
  override_reason    TEXT,
  created_by         TEXT,
  created_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_driver_outs_day ON driver_outs (delivery_date, created_at);

CREATE TABLE IF NOT EXISTS recovery_texts (
  id                 TEXT PRIMARY KEY,
  delivery_date      TEXT NOT NULL,
  driver_out_id      TEXT,
  order_id           TEXT NOT NULL,
  customer_name      TEXT,
  phone              TEXT,
  kind               TEXT NOT NULL,
  body               TEXT,
  blocked_reason     TEXT,
  status             TEXT NOT NULL DEFAULT 'DRAFT',
  created_at         TEXT NOT NULL,
  done_at            TEXT,
  done_by            TEXT
);
CREATE INDEX IF NOT EXISTS idx_recovery_texts_day ON recovery_texts (delivery_date, status);

CREATE TABLE IF NOT EXISTS truck_capacity_statements (
  id                 TEXT PRIMARY KEY,
  truck_id           TEXT NOT NULL,
  driver_id          TEXT,
  juniors            REAL NOT NULL,
  said_by            TEXT,
  note               TEXT,
  previous_planning_je REAL,
  delivery_date      TEXT,
  created_by         TEXT,
  created_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_truck_capacity_statements_truck ON truck_capacity_statements (truck_id, created_at);
