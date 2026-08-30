-- HSF 5.0H — a resilient intake bridge, and one place that knows what is owed.
-- ADDITIVE ONLY.
--
-- TWO IDEAS IN THIS MIGRATION.
--
-- 1. PROVENANCE THAT SURVIVES EVERYTHING. Orders arrive from two Google Sheets
--    the business already depends on. Those sheets are not scaffolding to be
--    replaced — they are the fallback that keeps HSF running when every layer
--    above them is broken. So every raw row records exactly which spreadsheet,
--    which tab and which row it came from, and nothing here ever writes back to
--    or deletes from those sheets.
--
-- 2. OBLIGATIONS INSTEAD OF ALERTS. What Harlan owes the business is derivable
--    from its state: an order arrived, so acknowledge it; a delivery is
--    tomorrow, so send the update; money was reported but not confirmed, so
--    confirm it. Deriving that ONCE and having TODAY and any future
--    notification read the same rows is the difference between a task list and
--    five screens that disagree.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- 1. WHERE A RAW ROW ACTUALLY CAME FROM
-- ---------------------------------------------------------------------------
ALTER TABLE raw_order_sources ADD COLUMN spreadsheet_id TEXT;
ALTER TABLE raw_order_sources ADD COLUMN sheet_name     TEXT;
ALTER TABLE raw_order_sources ADD COLUMN row_number     INTEGER;
ALTER TABLE raw_order_sources ADD COLUMN source_label   TEXT;  -- CURRENT WEBSITE | BACKUP FORM | PHONE/TEXT | MANUAL

-- The bridge posts the same row more than once by design (retry, catch-up).
-- One row in a sheet is one raw record, forever.
CREATE UNIQUE INDEX IF NOT EXISTS idx_raw_sheet_row
  ON raw_order_sources (spreadsheet_id, sheet_name, row_number)
  WHERE spreadsheet_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. THE HEALTH OF EACH INTAKE SOURCE
-- A source that quietly stops is worse than one that fails loudly, so the
-- Operator can always see when each was last heard from.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_sources (
  id                  TEXT PRIMARY KEY,          -- SOURCE_A | SOURCE_B
  label               TEXT NOT NULL,
  spreadsheet_id      TEXT,
  sheet_name          TEXT,
  active              INTEGER NOT NULL DEFAULT 1,
  last_poll_at        TEXT,                      -- last time the bridge said anything
  last_success_at     TEXT,
  last_row_seen       INTEGER,
  last_error          TEXT,
  last_error_at       TEXT,
  rows_imported       INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- 3. OBLIGATIONS — what is owed, derived from business state.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS operator_obligations (
  id                 TEXT PRIMARY KEY,
  type               TEXT NOT NULL,   -- ACKNOWLEDGE|DAY_BEFORE|REAPPROVE|APPROVE_ROUTE|VERIFY_PAYMENT|FOLLOW_UP_UNPAID|ISSUE|SOURCE_STALLED
  entity_type        TEXT NOT NULL,   -- order | route | route_stop | source
  entity_id          TEXT NOT NULL,
  urgency            TEXT NOT NULL DEFAULT 'NORMAL',  -- CRITICAL|HIGH|NORMAL|LOW
  summary            TEXT,
  detail             TEXT,
  created_at         TEXT NOT NULL,
  due_at             TEXT,
  completed_at       TEXT,
  completed_by       TEXT,
  evidence_ref       TEXT,            -- the communication/reconciliation row that discharged it
  notification_sent_at TEXT,
  data_mode          TEXT NOT NULL DEFAULT 'PRODUCTION'
);

-- One open obligation of a kind per thing. Re-deriving must not stack duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS idx_oblig_open
  ON operator_obligations (type, entity_type, entity_id)
  WHERE completed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_oblig_due ON operator_obligations (completed_at, due_at);
CREATE INDEX IF NOT EXISTS idx_oblig_notify ON operator_obligations (completed_at, notification_sent_at, urgency);

-- ---------------------------------------------------------------------------
-- 4. The two sources the business actually uses today.
-- IDs are public spreadsheet identifiers, not secrets.
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO order_sources (id, label, spreadsheet_id, sheet_name, active, created_at, updated_at)
VALUES
  ('SOURCE_A', 'CURRENT WEBSITE', '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx', 'Orders',
   1, datetime('now'), datetime('now')),
  ('SOURCE_B', 'BACKUP FORM', '1PLACEHOLDERgoogleId0xxxxxxxxxxxxxxxxxxxxxxx', 'Form Responses 1',
   1, datetime('now'), datetime('now'));
