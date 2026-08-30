-- HSF 5.0G — a real revenue ledger, and honest provenance on everything.
-- ADDITIVE ONLY.
--
-- WHY A LEDGER: route_stops + payment_status describes money that came through
-- a delivery this app planned. That is not the same set as "money High School
-- Firewood took in". A phone sale, an extra service, a sale found later in a
-- notebook, a correction — none of those have a route, and forcing the owner to
-- invent a fake delivery to record real money is how a book stops being true.
--
-- WHY DATA MODE: drivers learn the app by pressing things. That is correct
-- behaviour and it must not move a single production number. Every row that
-- feeds analytics or money now says which world it came from.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- 1. THE LEDGER
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS revenue_entries (
  id                TEXT PRIMARY KEY,
  occurred_date     TEXT NOT NULL,           -- YYYY-MM-DD, the business date
  amount_cents      INTEGER NOT NULL,        -- what HSF is owed / recognises
  received_cents    INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'UNPAID',  -- RECEIVED|UNPAID|PARTIAL|ADJUSTED|VOID
  payment_method    TEXT,                    -- CASH|CHECK|VENMO|ZELLE|OTHER|NULL

  -- Where this money came from, which decides how much to trust it.
  source_type       TEXT NOT NULL,           -- APP_DELIVERY|MANUAL|LEGACY_REVENUE_TRACK|ADJUSTMENT
  source_ref        TEXT,                    -- workbook+sheet+row, or an event id

  order_id          TEXT REFERENCES orders(id) ON DELETE SET NULL,
  route_stop_id     TEXT REFERENCES route_stops(id) ON DELETE SET NULL,
  driver_id         TEXT REFERENCES drivers(id) ON DELETE SET NULL,
  customer_name     TEXT,
  description       TEXT,

  standards_rev     INTEGER,
  -- PRODUCTION is the only mode that counts as money.
  data_mode         TEXT NOT NULL DEFAULT 'PRODUCTION',

  -- Legacy rows carry their ORIGINAL numbers verbatim, always. The recognised
  -- amount above is a judgement; these three are the evidence it was made from.
  due_raw_cents     INTEGER,
  paid_raw_cents    INTEGER,
  difference_cents  INTEGER,
  -- UNCLASSIFIED | DRIVER_TIP | HSF_REVENUE | OTHER. An unclassified difference
  -- is deliberately NOT counted anywhere until a human decides what it was.
  difference_class  TEXT,
  difference_note   TEXT,

  provenance_json   TEXT,
  note              TEXT,
  created_by        TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

-- A completed delivery upserts exactly one entry, however many times its event
-- is replayed.
CREATE UNIQUE INDEX IF NOT EXISTS idx_rev_source
  ON revenue_entries (source_type, source_ref)
  WHERE source_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_rev_date ON revenue_entries (occurred_date, data_mode);
CREATE INDEX IF NOT EXISTS idx_rev_status ON revenue_entries (status, data_mode);
CREATE INDEX IF NOT EXISTS idx_rev_review ON revenue_entries (difference_class, data_mode);

-- ---------------------------------------------------------------------------
-- 2. RAW LEGACY ROWS — kept verbatim, separately from any interpretation.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS legacy_revenue_rows (
  id             TEXT PRIMARY KEY,
  workbook_id    TEXT NOT NULL,
  sheet_name     TEXT NOT NULL,
  row_key        TEXT NOT NULL,          -- stable identity within the sheet
  raw_json       TEXT NOT NULL,          -- the row exactly as it was pasted
  imported_at    TEXT NOT NULL,
  imported_by    TEXT,
  revenue_entry_id TEXT REFERENCES revenue_entries(id) ON DELETE SET NULL
);

-- Re-importing the same sheet is a no-op rather than a second copy of the year.
CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_row
  ON legacy_revenue_rows (workbook_id, sheet_name, row_key);

-- ---------------------------------------------------------------------------
-- 3. DATA MODE on the things that feed analytics.
-- Existing rows are PRODUCTION: everything recorded so far was real work.
-- ---------------------------------------------------------------------------
ALTER TABLE completion_events ADD COLUMN data_mode TEXT NOT NULL DEFAULT 'PRODUCTION';
ALTER TABLE routes            ADD COLUMN data_mode TEXT NOT NULL DEFAULT 'PRODUCTION';
ALTER TABLE route_stops       ADD COLUMN data_mode TEXT NOT NULL DEFAULT 'PRODUCTION';
ALTER TABLE orders            ADD COLUMN data_mode TEXT NOT NULL DEFAULT 'PRODUCTION';

CREATE INDEX IF NOT EXISTS idx_ce_mode ON completion_events (data_mode);
CREATE INDEX IF NOT EXISTS idx_routes_mode ON routes (data_mode, route_date);

-- ---------------------------------------------------------------------------
-- 4. OWNER PREFERENCE that is a preference, not an assignment.
-- "Bowman should take Wayne" is worth recording; it must not read as approved.
-- ---------------------------------------------------------------------------
ALTER TABLE orders ADD COLUMN preferred_driver_id TEXT REFERENCES drivers(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN preferred_driver_note TEXT;
