-- 5.0H.80 — WHAT THE OWNER SAYS ABOUT A PARTICULAR TRUCK LOAD
--
-- The planner packs loads from junior-equivalents against a truck capacity that
-- is usually a MODEL_ESTIMATE. The owner stood next to the truck and doubted a
-- load the model called comfortable. That is real operating evidence and HSF
-- had nowhere to put it.
--
-- A row here is a judgement about ONE COMBINATION of deliveries on one day, not
-- a measurement of the truck. "These two do not go on together" does not tell
-- HSF the truck is smaller, and "these two do go on" does not prove the truck
-- holds its modeled capacity. Storing the combination, its contents and the
-- capacity it was judged against keeps the evidence honest and leaves the
-- capacity model to be corrected by real loading later.
CREATE TABLE IF NOT EXISTS load_fit_decisions (
  id                TEXT PRIMARY KEY,
  delivery_date     TEXT NOT NULL,
  driver_id         TEXT,
  truck_id          TEXT,
  verdict           TEXT NOT NULL,          -- FITS | DOES_NOT_FIT
  source            TEXT NOT NULL,          -- OPERATOR_PRECHECK | FIELD_OBSERVED
  order_ids_json    TEXT NOT NULL,
  combo_key         TEXT NOT NULL,
  je_total          REAL,
  capacity_je       REAL,
  capacity_evidence TEXT,
  contents_json     TEXT,
  decided_by        TEXT,
  created_at        TEXT NOT NULL,
  removed_at        TEXT,
  removed_by        TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS load_fit_live
  ON load_fit_decisions (delivery_date, combo_key) WHERE removed_at IS NULL;

CREATE INDEX IF NOT EXISTS load_fit_by_date
  ON load_fit_decisions (delivery_date);
