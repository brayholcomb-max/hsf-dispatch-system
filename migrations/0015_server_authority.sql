-- 0015 — Pass 5.0H.5: server authority over plans, and a real race boundary.
--
-- Two P0 holes an independent audit found in 5.0H.4, both of which I had
-- reported as closed:
--
--   1. "The submitted plan is checked against the offered one." It was not.
--      The check compared `body.plan_fingerprint` to a fingerprint computed
--      from `body.assignments` — two fields the client controls. Alter both
--      together and it passes. Omit the fingerprint and the check was skipped
--      entirely, because it was written `if (claimedFingerprint && ...)`.
--      The server never held the plan it had offered.
--
--   2. "The read/write race is closed." It was narrowed, not closed. Two phones
--      can both re-read the same hash, both pass, and both commit — a
--      time-of-check-to-time-of-use gap that a re-read cannot fix.
--
-- Safe on an empty database and on a 5.0H.4 database carrying real rows.

-- ---------------------------------------------------------------------------
-- 1. THE PLAN THE SERVER OFFERED, HELD BY THE SERVER
-- ---------------------------------------------------------------------------
-- GET writes one of these. POST looks it up by token and compares the SUBMITTED
-- assignments to the fingerprint stored HERE. The client can alter its request
-- all it likes; it cannot alter this row.
CREATE TABLE IF NOT EXISTS plan_artifacts (
  plan_token        TEXT PRIMARY KEY,      -- high-entropy, issued by GET
  plan_id           TEXT NOT NULL,
  delivery_date     TEXT NOT NULL,
  source            TEXT NOT NULL,         -- OPTIMIZER | MANUAL
  data_mode         TEXT NOT NULL DEFAULT 'PRODUCTION',
  operator_id       TEXT,                  -- who it was offered to
  assignments_json  TEXT NOT NULL,         -- the exact ordered plan
  fingerprint       TEXT NOT NULL,         -- of those assignments, in order
  eligible_json     TEXT NOT NULL,         -- the order set the day must cover
  input_hash        TEXT NOT NULL,
  plan_revision     INTEGER NOT NULL,      -- the CAS value at offer time
  standards_rev     INTEGER,
  travel_basis      TEXT,
  created_at        TEXT NOT NULL,
  expires_at        TEXT NOT NULL,
  consumed_at       TEXT,
  consumed_by       TEXT
);
CREATE INDEX IF NOT EXISTS idx_plan_artifacts_date
  ON plan_artifacts (delivery_date, data_mode, created_at DESC);

-- ---------------------------------------------------------------------------
-- 2. THE PLANNING REVISION — a real compare-and-swap boundary
-- ---------------------------------------------------------------------------
-- One row per (delivery_date, data_mode). Every mutation that can invalidate a
-- plan bumps `revision` in the SAME transaction as its change. The approval
-- batch then contains a conditional bump that MUST affect exactly one row, and
-- a trigger turns "affected zero rows" into an abort of the whole batch.
--
-- Why a trigger rather than a zero-row UPDATE: a conditional UPDATE that
-- matches nothing succeeds silently in SQLite, so the batch would commit
-- everything else. RAISE(ABORT) is what actually makes the transaction fail.
-- https://developers.cloudflare.com/d1/worker-api/d1-database/
CREATE TABLE IF NOT EXISTS plan_revisions (
  delivery_date  TEXT NOT NULL,
  data_mode      TEXT NOT NULL DEFAULT 'PRODUCTION',
  revision       INTEGER NOT NULL DEFAULT 1,
  updated_at     TEXT NOT NULL,
  updated_by     TEXT,
  reason         TEXT,
  PRIMARY KEY (delivery_date, data_mode)
);

-- The compare-and-swap. A commit inserts one row here naming the revision it
-- expects; the trigger refuses if that is not the current revision, and an
-- ABORT in a D1 batch rolls the whole batch back.
CREATE TABLE IF NOT EXISTS plan_cas (
  id             TEXT PRIMARY KEY,
  delivery_date  TEXT NOT NULL,
  data_mode      TEXT NOT NULL,
  expected_rev   INTEGER NOT NULL,
  plan_token     TEXT,
  created_at     TEXT NOT NULL
);

DROP TRIGGER IF EXISTS trg_plan_cas_check;
CREATE TRIGGER trg_plan_cas_check
BEFORE INSERT ON plan_cas
FOR EACH ROW
WHEN NEW.expected_rev IS NOT (
  SELECT revision FROM plan_revisions
   WHERE delivery_date = NEW.delivery_date AND data_mode = NEW.data_mode
)
BEGIN
  SELECT RAISE(ABORT, 'REPLAN_REQUIRED: the plan revision moved while this approval was in flight');
END;

-- ---------------------------------------------------------------------------
-- 3. A DELIBERATE OVERRIDE, WHEN A DRIVER HAS NOT ANSWERED
-- ---------------------------------------------------------------------------
-- 5.0H.4 turned DRIVER_HAS_NOT_ACCEPTED into a mere warning whenever the plan
-- came from manual arrangement — inferring that placing a stop on a driver
-- meant they had agreed to work. It does not. A teenager who has not answered
-- is not a teenager who said yes, and the difference is somebody's Saturday.
--
-- The override is now an explicit, attributed record.
CREATE TABLE IF NOT EXISTS driver_working_confirmations (
  id             TEXT PRIMARY KEY,
  driver_id      TEXT NOT NULL,
  delivery_date  TEXT NOT NULL,
  data_mode      TEXT NOT NULL DEFAULT 'PRODUCTION',
  confirmed_by   TEXT NOT NULL,
  reason         TEXT NOT NULL,
  confirmed_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dwc_once
  ON driver_working_confirmations (driver_id, delivery_date, data_mode);

-- ---------------------------------------------------------------------------
-- 4. PRACTICE OWNERSHIP, BY ROW, NOT BY NAME
-- ---------------------------------------------------------------------------
-- 5.0H.4 identified practice drivers and trucks by a display-name prefix, so
-- RESET deleted every Operator's practice drivers, not just the session's. One
-- ownership table now covers every kind of row a session can create.
CREATE TABLE IF NOT EXISTS practice_owned_rows (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL,
  table_name   TEXT NOT NULL,
  row_id       TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_practice_owned
  ON practice_owned_rows (session_id, table_name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_practice_owned_row
  ON practice_owned_rows (table_name, row_id);

ALTER TABLE drivers ADD COLUMN practice_session_id TEXT;
ALTER TABLE trucks  ADD COLUMN practice_session_id TEXT;
CREATE INDEX IF NOT EXISTS idx_drivers_practice ON drivers (practice_session_id) WHERE practice_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_trucks_practice  ON trucks (practice_session_id)  WHERE practice_session_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. ACKNOWLEDGMENT EVIDENCE THAT ORDERS CAN ACTUALLY SHOW
-- ---------------------------------------------------------------------------
-- The exact text Harlan says he sent, kept so both screens show the same thing.
-- `communication_events.body_text` already holds it; this index is what makes
-- fetching evidence for a page of orders one query instead of N.
CREATE INDEX IF NOT EXISTS idx_comm_ack_evidence
  ON communication_events (type, status, order_id, occurred_at);

-- ---------------------------------------------------------------------------
-- 6. SEED THE REVISION FOR EVERY DATE THAT ALREADY HAS WORK
-- ---------------------------------------------------------------------------
INSERT INTO plan_revisions (delivery_date, data_mode, revision, updated_at, updated_by, reason)
SELECT r.route_date, COALESCE(r.data_mode, 'PRODUCTION'), 1, datetime('now'), 'migration-0015',
       'seeded from existing routes'
  FROM routes r
 WHERE r.status != 'CANCELED'
 GROUP BY r.route_date, COALESCE(r.data_mode, 'PRODUCTION')
    ON CONFLICT(delivery_date, data_mode) DO NOTHING;
