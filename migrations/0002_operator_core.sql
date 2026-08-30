-- HSF Pass 5.0B — Operator Core.
--
-- ADDITIVE ONLY. No table is dropped, no column is removed, no existing row is
-- rewritten. Every statement is CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT
-- EXISTS, or ALTER TABLE ADD COLUMN, so applying it to the 5.0A database cannot
-- lose data.
--
-- Rollback: this migration adds objects only. To undo it, drop the new tables
-- and ignore the three added columns (SQLite cannot drop columns cheaply and
-- they are nullable, so leaving them costs nothing). Back up first with:
--   npx wrangler d1 export hsf-shared-data --remote --output backup.sql

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- 1. STANDARDS — the single source of truth for package counts and prices.
--
-- The operator edits ONE row's worth of numbers. Everything else (Senior count
-- and price, custom-order interpolation boundaries and per-piece rates, Better
-- Value thresholds, dumped totals, recheck tolerances) is DERIVED at read time
-- by pricing.js. Nothing derived is stored here, so nothing can drift.
--
-- Revisions are append-only: exactly one row has active = 1, and any stop
-- approved under an older revision keeps pointing at that older revision.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS standards_revisions (
  id                     TEXT PRIMARY KEY,
  rev                    INTEGER NOT NULL,
  -- {"FRESHMAN":{"count":20,"price":39},"SOPHOMORE":{...},"JUNIOR":{...}}
  packages_json          TEXT NOT NULL,
  -- Basis points so money math never touches a float: 250 = 2.50%.
  dump_discount_bp       INTEGER NOT NULL DEFAULT 250,
  better_value_bp        INTEGER NOT NULL DEFAULT 8500,   -- 85% of the next package
  senior_sections        INTEGER NOT NULL DEFAULT 3,
  recheck_tolerance_bp   INTEGER NOT NULL DEFAULT 1500,   -- ±15% miscount recheck
  note                   TEXT,
  created_at             TEXT NOT NULL,
  created_by             TEXT,
  active                 INTEGER NOT NULL DEFAULT 0
);

-- Query: read the active revision on every price/target calculation.
CREATE UNIQUE INDEX IF NOT EXISTS idx_standards_rev ON standards_revisions (rev);
CREATE INDEX IF NOT EXISTS idx_standards_active ON standards_revisions (active);

-- Stops and orders remember which revision they were priced under.
-- Nullable: 5.0A rows predate standards and fall back to the active revision.
ALTER TABLE orders      ADD COLUMN standards_rev INTEGER;
ALTER TABLE route_stops ADD COLUMN standards_rev INTEGER;

-- ---------------------------------------------------------------------------
-- 2. CUSTOMER COMMUNICATION — append-only.
--
-- A website order is only ACKNOWLEDGED once a real send has been confirmed by
-- the operator. The event is the proof; order_status is a projection of it.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS communication_events (
  id            TEXT PRIMARY KEY,
  order_id      TEXT REFERENCES orders(id) ON DELETE CASCADE,
  route_stop_id TEXT REFERENCES route_stops(id) ON DELETE SET NULL,
  type          TEXT NOT NULL,   -- ACK_SENT | DAY_BEFORE_SENT | ETA_SENT | THANK_YOU_SENT | OTHER
  channel       TEXT,            -- SMS | IMESSAGE | CALL | EMAIL
  body_text     TEXT,            -- exactly what was sent, for audit and later analysis
  actor_type    TEXT NOT NULL,   -- OPERATOR | DRIVER | SYSTEM
  actor_id      TEXT,
  status        TEXT NOT NULL DEFAULT 'SENT',   -- SENT | FAILED | SKIPPED
  occurred_at   TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

-- Query: "has this order been acknowledged / had its day-before text?"
CREATE INDEX IF NOT EXISTS idx_comm_order_type ON communication_events (order_id, type, occurred_at);
-- Query: the day-before queue.
CREATE INDEX IF NOT EXISTS idx_comm_type_time ON communication_events (type, occurred_at);

-- ---------------------------------------------------------------------------
-- 3. MONEY — custody and reconciliation.
--
-- payment_status already holds what the driver reported. These add WHERE THE
-- MONEY PHYSICALLY IS, which is the operator's actual question.
-- ---------------------------------------------------------------------------
ALTER TABLE payment_status ADD COLUMN custody_state TEXT;      -- WITH_DRIVER | RECEIVED | N/A (electronic)
ALTER TABLE payment_status ADD COLUMN custody_updated_at TEXT;

-- Append-only money history. Every state change keeps its predecessor, so a
-- disputed amount can always be reconstructed.
CREATE TABLE IF NOT EXISTS reconciliation_events (
  id            TEXT PRIMARY KEY,
  route_stop_id TEXT NOT NULL REFERENCES route_stops(id) ON DELETE CASCADE,
  action        TEXT NOT NULL,   -- CASH_RECEIVED | ELECTRONIC_VERIFIED | UNPAID_RESOLVED | AMOUNT_CORRECTED | FLAGGED
  from_state    TEXT,
  to_state      TEXT,
  amount_cents  INTEGER,
  actor_type    TEXT NOT NULL,
  actor_id      TEXT,
  note          TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recon_stop ON reconciliation_events (route_stop_id, created_at);

-- ---------------------------------------------------------------------------
-- 4. EXCEPTIONS — resolution detail (the table itself already exists).
-- ---------------------------------------------------------------------------
ALTER TABLE exceptions ADD COLUMN resolved_by TEXT;
ALTER TABLE exceptions ADD COLUMN resolution_note TEXT;
ALTER TABLE exceptions ADD COLUMN order_id TEXT;

-- ---------------------------------------------------------------------------
-- 5. DRIVER AVAILABILITY — the group-chat workflow, recorded.
--
-- One row per driver per delivery date. The requested window and the estimated
-- end are stored because the estimate is what the driver actually agreed to,
-- and a ~20 minute overrun must not read as a broken promise.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS driver_availability (
  id                TEXT PRIMARY KEY,
  driver_id         TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  delivery_date     TEXT NOT NULL,          -- YYYY-MM-DD
  requested_start   TEXT,                   -- HH:MM barn time asked for
  estimated_end     TEXT,                   -- HH:MM estimate given
  response          TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING | YES | NO
  responded_at      TEXT,
  source            TEXT,                   -- GROUP_CHAT | DIRECT | CALL
  note              TEXT,
  -- An optimizer-proposed different window stays PENDING until the driver says
  -- yes. Acceptance is never assumed.
  alt_start         TEXT,
  alt_end           TEXT,
  alt_status        TEXT,                   -- NULL | PROPOSED | ACCEPTED | DECLINED
  alt_proposed_at   TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_avail_driver_day ON driver_availability (delivery_date, driver_id);
CREATE INDEX IF NOT EXISTS idx_avail_day ON driver_availability (delivery_date, response);

-- ---------------------------------------------------------------------------
-- 6. TRUCKS — capacity is a property of the truck, NOT of package standards.
-- Changing a package piece count must never silently change a truck's capacity.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS trucks (
  id                TEXT PRIMARY KEY,
  driver_id         TEXT REFERENCES drivers(id) ON DELETE SET NULL,
  name              TEXT NOT NULL,
  -- Measured in Junior-equivalents, observed from real loads, not derived.
  capacity_juniors  REAL NOT NULL DEFAULT 1,
  capacity_source   TEXT NOT NULL DEFAULT 'ESTIMATE',  -- ESTIMATE | OBSERVED
  notes             TEXT,
  active            INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trucks_driver ON trucks (driver_id, active);

-- ---------------------------------------------------------------------------
-- 7. PLAN VERSIONS — what the optimizer recommended, and why.
-- Kept append-only so a later "why did we do it that way?" is answerable.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS plan_versions (
  id                TEXT PRIMARY KEY,
  delivery_date     TEXT NOT NULL,
  version           INTEGER NOT NULL,
  status            TEXT NOT NULL DEFAULT 'RECOMMENDED',  -- RECOMMENDED | APPROVED | SUPERSEDED
  engine            TEXT,             -- which solver produced it
  objective_json    TEXT,             -- paid minutes, reloads, violations, score
  plan_json         TEXT,             -- the recommended assignment itself
  explanation_json  TEXT,             -- human-readable reasons from the engine
  input_fingerprint TEXT,
  created_at        TEXT NOT NULL,
  created_by        TEXT,
  approved_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_plan_day ON plan_versions (delivery_date, version);

-- ---------------------------------------------------------------------------
-- 8. REVIEWS → DELIVERY → DRIVER CREDIT
--
-- The $5 bonus follows a CONFIRMED review matched to a completed delivery, not
-- whoever asked. An ambiguous match never auto-credits; it becomes a task.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS review_events (
  id              TEXT PRIMARY KEY,
  source          TEXT NOT NULL DEFAULT 'GOOGLE',
  external_id     TEXT,               -- provider id when available
  reviewer_name   TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  rating          INTEGER,
  review_text     TEXT,
  review_date     TEXT,
  raw_json        TEXT,
  imported_at     TEXT NOT NULL
);
-- Re-importing the same review must not create a second credit.
CREATE UNIQUE INDEX IF NOT EXISTS idx_review_external ON review_events (source, external_id)
  WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_review_name ON review_events (normalized_name);

CREATE TABLE IF NOT EXISTS review_matches (
  id              TEXT PRIMARY KEY,
  review_event_id TEXT NOT NULL REFERENCES review_events(id) ON DELETE CASCADE,
  order_id        TEXT REFERENCES orders(id) ON DELETE SET NULL,
  route_stop_id   TEXT REFERENCES route_stops(id) ON DELETE SET NULL,
  driver_id       TEXT REFERENCES drivers(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',  -- MATCHED | NEEDS_REVIEW | REJECTED
  confidence      TEXT,               -- EXACT_UNIQUE | CONTEXT | AMBIGUOUS
  evidence_json   TEXT,               -- what the decision was based on
  created_at      TEXT NOT NULL,
  resolved_at     TEXT,
  resolved_by     TEXT
);
-- One match per review: a replayed review cannot double-credit.
CREATE UNIQUE INDEX IF NOT EXISTS idx_match_review ON review_matches (review_event_id);
CREATE INDEX IF NOT EXISTS idx_match_status ON review_matches (status, created_at);

CREATE TABLE IF NOT EXISTS driver_bonuses (
  id              TEXT PRIMARY KEY,
  driver_id       TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  review_match_id TEXT NOT NULL REFERENCES review_matches(id) ON DELETE CASCADE,
  amount_cents    INTEGER NOT NULL DEFAULT 500,
  status          TEXT NOT NULL DEFAULT 'EARNED',   -- EARNED | PAID | VOID
  created_at      TEXT NOT NULL,
  paid_at         TEXT
);
-- One bonus per match, enforced by the database rather than by care.
CREATE UNIQUE INDEX IF NOT EXISTS idx_bonus_match ON driver_bonuses (review_match_id);
CREATE INDEX IF NOT EXISTS idx_bonus_driver ON driver_bonuses (driver_id, status);

-- ---------------------------------------------------------------------------
-- 9. COMPLETION PHOTOS — bytes in R2, searchable metadata here.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS photo_assets (
  id            TEXT PRIMARY KEY,
  object_key    TEXT NOT NULL,        -- key in the R2 bucket
  route_stop_id TEXT REFERENCES route_stops(id) ON DELETE SET NULL,
  order_id      TEXT REFERENCES orders(id) ON DELETE SET NULL,
  driver_id     TEXT REFERENCES drivers(id) ON DELETE SET NULL,
  delivery_date TEXT,
  package       TEXT,
  service       TEXT,
  content_type  TEXT,
  bytes         INTEGER,
  source        TEXT NOT NULL DEFAULT 'DRIVER_UPLOAD',
  qc_flag       TEXT,
  uploaded_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_photo_key ON photo_assets (object_key);
-- Query: the gallery, filtered by day / driver / package.
CREATE INDEX IF NOT EXISTS idx_photo_date ON photo_assets (delivery_date, uploaded_at);
CREATE INDEX IF NOT EXISTS idx_photo_driver ON photo_assets (driver_id, delivery_date);
CREATE INDEX IF NOT EXISTS idx_photo_stop ON photo_assets (route_stop_id);
