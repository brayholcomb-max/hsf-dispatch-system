-- HSF 5.0H.1 — the living review sheet, and thanking the people who write them.
-- ADDITIVE ONLY.
--
-- The master "Reviewed Customers" sheet is not a log that only grows. A row
-- often arrives as just a Google reviewer name, and the rest — which customer
-- it was, their phone, the household context, which driver earned the credit —
-- gets filled in later as someone works it out. So this sync cannot be
-- append-only: it has to notice a row gaining information and strengthen the
-- evidence WITHOUT creating a second review, and without ever letting a weaker
-- automated guess overwrite a decision a person already made.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- 1. THE RAW SHEET ROWS, kept verbatim and updatable in place.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS review_source_rows (
  id               TEXT PRIMARY KEY,
  spreadsheet_id   TEXT NOT NULL,
  sheet_name       TEXT NOT NULL,
  row_number       INTEGER NOT NULL,
  row_fingerprint  TEXT NOT NULL,      -- hash of the row's meaningful values
  raw_json         TEXT NOT NULL,

  -- The columns the sheet actually has today, pulled out for matching.
  reviewer_name    TEXT,
  related_customer TEXT,
  last_name        TEXT,
  phone            TEXT,
  address_context  TEXT,
  confirmed_date   TEXT,
  driver_credited  TEXT,
  bonus_paid       TEXT,
  notes            TEXT,

  review_event_id  TEXT REFERENCES review_events(id) ON DELETE SET NULL,
  first_imported_at TEXT NOT NULL,
  last_seen_at     TEXT NOT NULL,
  last_changed_at  TEXT,
  update_count     INTEGER NOT NULL DEFAULT 0
);

-- One sheet row is one record, forever. Re-polling updates it in place.
CREATE UNIQUE INDEX IF NOT EXISTS idx_rsr_row
  ON review_source_rows (spreadsheet_id, sheet_name, row_number);
CREATE INDEX IF NOT EXISTS idx_rsr_event ON review_source_rows (review_event_id);

-- ---------------------------------------------------------------------------
-- 2. RICHER EVIDENCE on the review itself.
-- ---------------------------------------------------------------------------
ALTER TABLE review_events ADD COLUMN related_customer TEXT;
ALTER TABLE review_events ADD COLUMN phone TEXT;
ALTER TABLE review_events ADD COLUMN address_context TEXT;
ALTER TABLE review_events ADD COLUMN source_row_id TEXT;

-- ---------------------------------------------------------------------------
-- 3. THANK-YOUS. A separate, small record: who was thanked, when, by whom.
-- Kept apart from communication_events because a review thank-you is not part
-- of the delivery conversation and should never be mistaken for one.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS review_thankyous (
  id               TEXT PRIMARY KEY,
  review_event_id  TEXT NOT NULL REFERENCES review_events(id) ON DELETE CASCADE,
  order_id         TEXT REFERENCES orders(id) ON DELETE SET NULL,
  customer_name    TEXT,
  phone            TEXT,
  body_text        TEXT,
  channel          TEXT DEFAULT 'SMS',
  status           TEXT NOT NULL DEFAULT 'SENT',   -- SENT | ALREADY_HANDLED
  sent_at          TEXT NOT NULL,
  sent_by          TEXT
);

-- One thank-you per review. Thanking someone twice for the same review is the
-- kind of small wrongness that makes a business look automated.
CREATE UNIQUE INDEX IF NOT EXISTS idx_thanks_review ON review_thankyous (review_event_id);

-- ---------------------------------------------------------------------------
-- 4. The review sheet joins the other intake sources.
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO order_sources (id, label, spreadsheet_id, sheet_name, active, created_at, updated_at)
VALUES ('REVIEW_SOURCE', 'REVIEWED CUSTOMERS',
        '1PLACEHOLDERgoogleId2xxxxxxxxxxxxxxxxxxxxxxx', 'Reviewed Customers',
        1, datetime('now'), datetime('now'));
