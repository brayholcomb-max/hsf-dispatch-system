-- rev365-1 (2026-11-17): the owner's Revenue Track rows, kept as HISTORY for "revenue, past 365 days".
-- ADDITIVE ONLY. One new table, its indexes, and two triggers that make it append-only.
--
-- WHY A NEW TABLE, NOT revenue_entries. The ledger is the operational authority for money the app saw
-- (2026 season on). The 2023-2025 seasons exist only in the owner's sheet "Reveune Track v2". Writing
-- those rows into revenue_entries would move every year total, books screen and tracker helper that reads
-- the ledger; this table moves nothing but the 365-day figure (functions/_lib/revenue-365.mjs), and
-- only for business dates BEFORE the cutover written in that module. Rows on or after the cutover are
-- kept for the app-vs-sheet reconciliation and are never added to revenue.
--
-- WHY NOT legacy_revenue_rows / legacy_ledger_rows. The first is the paste importer's staging, tied to
-- ledger entries it creates. The second is the linkage import's evidence (one row per phone link,
-- decided by the owner); it says in its own module that a link is NOT revenue, and it holds 203 of the
-- sheet's ~560 money rows.
--
-- APPEND-ONLY. A sheet row is identified by source_key = 'RT2:<tab>:r<row>'. A re-import adds rows it has
-- never seen; a row whose content changed is added as version + 1 and the earlier version stays, so the
-- figure always reads the newest version and the old one remains as evidence. Nothing here is ever
-- updated or deleted (triggers below).
CREATE TABLE IF NOT EXISTS revenue_history_rows (
  id              TEXT PRIMARY KEY,
  source_key      TEXT NOT NULL,                 -- 'RT2:2025:r57' : workbook tab + sheet row number
  version         INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  workbook_id     TEXT NOT NULL,
  tab             TEXT NOT NULL,
  sheet_row       INTEGER NOT NULL CHECK (sheet_row >= 1),
  customer_name   TEXT,
  business_date   TEXT NOT NULL CHECK (business_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  date_text       TEXT,                          -- the Date cell exactly as typed
  date_method     TEXT NOT NULL,                 -- PARSED | ORDER_DATE | NEAREST_ABOVE | WEEKDAY | SECTION
  due_cents       INTEGER,
  paid_cents      INTEGER,                       -- NULL = Paid was blank: never read as $0 paid or as paid
  canceled        INTEGER NOT NULL DEFAULT 0 CHECK (canceled IN (0, 1)),
  revenue_cents   INTEGER NOT NULL CHECK (revenue_cents >= 0),  -- what the row adds: Paid, else 0
  raw_json        TEXT NOT NULL,                 -- the cells as read
  content_hash    TEXT NOT NULL,
  import_batch    TEXT NOT NULL,
  imported_at     TEXT NOT NULL,
  imported_by     TEXT,
  UNIQUE (source_key, version)
);

CREATE INDEX IF NOT EXISTS idx_rhr_date ON revenue_history_rows (business_date);
CREATE INDEX IF NOT EXISTS idx_rhr_key ON revenue_history_rows (source_key, version);

CREATE TRIGGER IF NOT EXISTS trg_rhr_no_update BEFORE UPDATE ON revenue_history_rows
BEGIN
  SELECT RAISE(ABORT, 'revenue_history_rows is append-only: import the changed row as a new version');
END;

CREATE TRIGGER IF NOT EXISTS trg_rhr_no_delete BEFORE DELETE ON revenue_history_rows
BEGIN
  SELECT RAISE(ABORT, 'revenue_history_rows is append-only: it cannot be deleted');
END;
