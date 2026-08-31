-- 0041 — a capacity model, observed bounds, and the go-live cutover record.
--
-- WHAT CHANGES, AND WHAT DELIBERATELY DOES NOT.
--
-- Until now the rule was "bed dimensions never manufacture capacity", and it
-- existed because the alternative at the time was a guess wearing a number.
-- That rule was right about the danger and wrong about the remedy: verified
-- manufacturer geometry PLUS an explicitly calibrated physical Junior volume is
-- arithmetic, not a guess, provided the answer is labelled as what it is.
--
-- So the new rule is narrower and truer:
--
--   TRUCK IDENTITY AND GEOMETRY ARE STILL NOT OBSERVED CAPACITY.
--   Geometry + a calibrated Junior volume MAY produce a MODEL_ESTIMATE.
--   A MODEL_ESTIMATE NEVER SILENTLY BECOMES OBSERVED.
--
-- There is still exactly one function that answers "how much fits" —
-- capacityOf() — and these columns feed it. Nothing else may read them.

-- ---------------------------------------------------------------------------
-- 1. THE CALIBRATION. One row per model revision, immutable once used.
--
-- A Junior is a fixed PHYSICAL VOLUME, not a piece count. The piece target may
-- move from 210 to 190 because pieces got bigger; that must not change what a
-- truck holds. This table is where the physical constant lives, and it is
-- deliberately not in the package standards.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS capacity_model (
  rev                     INTEGER PRIMARY KEY,
  active                  INTEGER NOT NULL DEFAULT 0,

  -- The reference load, exactly as the owner described it.
  reference_truck         TEXT NOT NULL,
  reference_box_cuft      REAL NOT NULL,
  reference_box_source    TEXT NOT NULL,
  reference_fill_fraction REAL NOT NULL,      -- level with the rails, 0.90
  reference_stacking      TEXT NOT NULL,      -- the reference Junior was THROWN

  -- Loose -> stacked. Research assumption, not an HSF measurement.
  loose_to_stacked_factor REAL NOT NULL,
  factor_source           TEXT NOT NULL,

  -- What falls out of the above, stored so nothing recomputes it differently.
  junior_loose_cuft       REAL NOT NULL,
  junior_stacked_cuft     REAL NOT NULL,

  -- The planning grid. Fractional JE, rounded DOWN to this, never up.
  planning_quantum_je     REAL NOT NULL DEFAULT 0.05,

  basis                   TEXT NOT NULL,
  created_at              TEXT NOT NULL,
  created_by              TEXT NOT NULL,

  CHECK (reference_box_cuft > 0),
  CHECK (reference_fill_fraction > 0 AND reference_fill_fraction <= 1),
  CHECK (loose_to_stacked_factor > 0 AND loose_to_stacked_factor <= 1),
  CHECK (junior_stacked_cuft > 0),
  CHECK (planning_quantum_je > 0 AND planning_quantum_je <= 1)
);

-- Exactly one active revision, enforced by the database rather than by hope.
CREATE UNIQUE INDEX IF NOT EXISTS capacity_model_one_active
  ON capacity_model (active) WHERE active = 1;

-- ---------------------------------------------------------------------------
-- 2. WHAT EACH TRUCK GETS.
--
-- Four numbers that must never be confused with each other:
--
--   model_capacity_je     arithmetic from geometry. An estimate. Never OBSERVED.
--   observed_lower_je     a real load that FIT. Proves "at least this much".
--   observed_upper_je     a real load that DID NOT fit. Proves "less than this".
--   capacity_juniors      the pre-existing owner/observed number, untouched.
-- ---------------------------------------------------------------------------
ALTER TABLE trucks ADD COLUMN model_capacity_je REAL;
ALTER TABLE trucks ADD COLUMN model_planning_je REAL;
ALTER TABLE trucks ADD COLUMN model_box_cuft REAL;
ALTER TABLE trucks ADD COLUMN model_box_source TEXT;
ALTER TABLE trucks ADD COLUMN capacity_model_rev INTEGER;
ALTER TABLE trucks ADD COLUMN model_computed_at TEXT;

ALTER TABLE trucks ADD COLUMN observed_lower_je REAL;
ALTER TABLE trucks ADD COLUMN observed_lower_at TEXT;
ALTER TABLE trucks ADD COLUMN observed_lower_ref TEXT;
ALTER TABLE trucks ADD COLUMN observed_upper_je REAL;
ALTER TABLE trucks ADD COLUMN observed_upper_at TEXT;
ALTER TABLE trucks ADD COLUMN observed_upper_ref TEXT;

-- A model estimate that claims to be measured is the failure this whole design
-- exists to prevent, so the database refuses it outright.
CREATE TRIGGER IF NOT EXISTS trucks_model_is_not_observed_ins
AFTER INSERT ON trucks
WHEN NEW.model_capacity_je IS NOT NULL
 AND NEW.capacity_evidence = 'OBSERVED'
 AND NEW.observed_lower_je IS NULL
BEGIN
  SELECT RAISE(ABORT,
    'A model estimate cannot be recorded as OBSERVED. Real loading makes it observed.');
END;

CREATE TRIGGER IF NOT EXISTS trucks_model_is_not_observed_upd
AFTER UPDATE ON trucks
WHEN NEW.model_capacity_je IS NOT NULL
 AND NEW.capacity_evidence = 'OBSERVED'
 AND NEW.observed_lower_je IS NULL
BEGIN
  SELECT RAISE(ABORT,
    'A model estimate cannot be recorded as OBSERVED. Real loading makes it observed.');
END;

-- ---------------------------------------------------------------------------
-- 3. RAW CAPACITY EVIDENCE. Immutable, append-only, and the thing the bounds
--    above are derived FROM — so a wrong bound can always be traced and never
--    has to be trusted on its own.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS capacity_observations (
  id             TEXT PRIMARY KEY,
  truck_id       TEXT NOT NULL,
  driver_id      TEXT NOT NULL,
  kind           TEXT NOT NULL,          -- LOAD_FIT | LOAD_DID_NOT_FIT
  je             REAL NOT NULL,
  route_id       TEXT,
  load_index     INTEGER,
  delivery_date  TEXT,
  data_mode      TEXT NOT NULL DEFAULT 'PRODUCTION',
  eligible       INTEGER NOT NULL DEFAULT 0,   -- did this train the bounds?
  ineligible_why TEXT,
  observed_at    TEXT NOT NULL,
  recorded_at    TEXT NOT NULL,
  recorded_by    TEXT NOT NULL,
  note           TEXT,
  CHECK (kind IN ('LOAD_FIT', 'LOAD_DID_NOT_FIT')),
  CHECK (je > 0)
);

CREATE INDEX IF NOT EXISTS capacity_obs_truck ON capacity_observations (truck_id, kind);
CREATE INDEX IF NOT EXISTS capacity_obs_date  ON capacity_observations (observed_at);

-- Raw evidence is evidence. It is never edited and never deleted; a mistake is
-- corrected by marking it ineligible, which leaves both facts on the record.
CREATE TRIGGER IF NOT EXISTS capacity_obs_immutable
BEFORE UPDATE OF truck_id, kind, je, observed_at, data_mode ON capacity_observations
BEGIN
  SELECT RAISE(ABORT,
    'Capacity observations are raw evidence. Mark one ineligible rather than editing it.');
END;

CREATE TRIGGER IF NOT EXISTS capacity_obs_no_delete
BEFORE DELETE ON capacity_observations
BEGIN
  SELECT RAISE(ABORT, 'Capacity observations are never deleted.');
END;

-- ---------------------------------------------------------------------------
-- 4. THE CUTOVER. One row, forever. The line before which the app was being
--    set up and after which it is being used.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS go_live_cutover (
  id                       TEXT PRIMARY KEY,
  cutover_at               TEXT NOT NULL,
  actor                    TEXT NOT NULL,
  driver_build             TEXT,
  operator_build           TEXT,
  git_commit               TEXT,
  schema_migrations        INTEGER,
  standards_rev            INTEGER,
  road_aware               TEXT,

  pre_cutover_order_ids    TEXT NOT NULL,   -- the exact snapshot, as JSON
  pre_cutover_order_count  INTEGER NOT NULL,
  active_orders_after      INTEGER NOT NULL,
  open_obligations_after   INTEGER NOT NULL,

  captured_cents           INTEGER NOT NULL,
  received_cents           INTEGER NOT NULL,
  outstanding_cents        INTEGER NOT NULL,
  recorded_expense_cents   INTEGER NOT NULL,
  expense_capture_starts   TEXT NOT NULL,

  capacity_model_rev       INTEGER,
  fleet_json               TEXT,
  learning_era_starts      TEXT NOT NULL,
  note                     TEXT
);

-- ---------------------------------------------------------------------------
-- 5. THE LEARNING BOUNDARY ON ORDERS. Work the app did not actually measure
--    must never become an operational observation.
-- ---------------------------------------------------------------------------
ALTER TABLE orders ADD COLUMN pre_cutover INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS orders_pre_cutover ON orders (pre_cutover);
