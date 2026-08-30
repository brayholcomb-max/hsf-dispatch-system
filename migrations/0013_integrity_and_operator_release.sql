-- 0013 — Pass 5.0H.3: data integrity and the Operator release candidate.
--
-- Four things this migration makes possible, each of which was a real defect:
--
--   1. A reviewer's LINEAGE, stable across every mutable field. 0012 keyed
--      identity on name + confirmed date. Both are typed by hand and both get
--      corrected, and correcting either one forked the reviewer into a second
--      record with a second thank-you opportunity.
--   2. A whole-day route approval that either happens completely or not at all,
--      with a stale-plan check and an idempotency key.
--   3. Evidence that a driver's phone actually downloaded an exact route
--      version. Pairing is not download, and the Operator was being shown a
--      paired device as if the route had arrived.
--   4. One acknowledgment per online order, FOREVER — not one per UTC day.
--
-- Safe on an empty database and on a 5.0H.2 database carrying real rows.

-- ---------------------------------------------------------------------------
-- 1. REVIEWER LINEAGE
-- ---------------------------------------------------------------------------
-- `lineage_id` is minted once by the server and never changes, whatever the
-- owner later corrects in the sheet. `name_key` and `date_key` are the
-- normalised plaintext used to FIND a lineage — deliberately plaintext rather
-- than a hash, because a hash cannot be backfilled by SQL and legacy rows would
-- have been invisible to the very lookup meant to stop them duplicating.
ALTER TABLE review_source_rows ADD COLUMN lineage_id TEXT;
ALTER TABLE review_source_rows ADD COLUMN name_key TEXT;
ALTER TABLE review_source_rows ADD COLUMN date_key TEXT;
ALTER TABLE review_source_rows ADD COLUMN lineage_state TEXT;   -- OK | AMBIGUOUS | CONFLICT
ALTER TABLE review_source_rows ADD COLUMN lineage_note TEXT;
ALTER TABLE review_source_rows ADD COLUMN last_poll_id TEXT;

-- Backfill. Every existing row already has a unique primary key, so it is its
-- own first lineage — no guessing, no merging, and nothing to reconcile later.
UPDATE review_source_rows
   SET lineage_id = COALESCE(lineage_id, id),
       name_key   = COALESCE(name_key, lower(trim(COALESCE(reviewer_name, '')))),
       date_key   = COALESCE(date_key, lower(trim(COALESCE(confirmed_date, '')))),
       lineage_state = COALESCE(lineage_state, 'OK')
 WHERE lineage_id IS NULL OR name_key IS NULL OR date_key IS NULL;

CREATE INDEX IF NOT EXISTS idx_rsr_lineage
  ON review_source_rows (spreadsheet_id, sheet_name, lineage_id);
CREATE INDEX IF NOT EXISTS idx_rsr_name_key
  ON review_source_rows (spreadsheet_id, sheet_name, name_key);
CREATE INDEX IF NOT EXISTS idx_rsr_name_date
  ON review_source_rows (spreadsheet_id, sheet_name, name_key, date_key);

-- ---------------------------------------------------------------------------
-- 2. POLL ACCOUNTING
-- ---------------------------------------------------------------------------
-- One row per COMPLETED poll, written once on the final chunk. Not one row per
-- source row — the whole point of 5.0H.2's write budget was that an unchanged
-- row costs nothing, and staging 500 rows a minute to solve cross-chunk
-- identity would have thrown that away to fix a different bug.
CREATE TABLE IF NOT EXISTS review_polls (
  poll_id           TEXT PRIMARY KEY,
  spreadsheet_id    TEXT NOT NULL,
  sheet_name        TEXT NOT NULL,
  chunk_count       INTEGER,
  total_rows        INTEGER,
  manifest_hash     TEXT,
  rows_seen         INTEGER NOT NULL DEFAULT 0,
  rows_changed      INTEGER NOT NULL DEFAULT 0,
  rows_imported     INTEGER NOT NULL DEFAULT 0,
  rows_updated      INTEGER NOT NULL DEFAULT 0,
  rows_conflicted   INTEGER NOT NULL DEFAULT 0,
  rows_skipped      INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'COMPLETE',   -- COMPLETE | OVERFLOW | FAILED
  error             TEXT,
  completed_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_review_polls_time ON review_polls (completed_at DESC);

ALTER TABLE order_sources ADD COLUMN last_poll_id TEXT;
ALTER TABLE order_sources ADD COLUMN overflow_rows INTEGER;
ALTER TABLE order_sources ADD COLUMN health TEXT;        -- HEALTHY | OVERFLOW | STALLED | ERROR

-- ---------------------------------------------------------------------------
-- 3. WHOLE-DAY PLAN COMMITS
-- ---------------------------------------------------------------------------
-- The idempotency key is UNIQUE, which is what makes a retry after a lost
-- response return the original commit instead of approving the day twice.
CREATE TABLE IF NOT EXISTS plan_commits (
  id                 TEXT PRIMARY KEY,
  delivery_date      TEXT NOT NULL,
  plan_id            TEXT NOT NULL,
  input_hash         TEXT NOT NULL,
  idempotency_key    TEXT NOT NULL,
  status             TEXT NOT NULL,                     -- COMMITTED | REJECTED
  reject_reason      TEXT,
  committed_state_json TEXT,
  result_json        TEXT,
  statement_count    INTEGER,
  created_at         TEXT NOT NULL,
  created_by         TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plan_commit_idem
  ON plan_commits (idempotency_key);
CREATE INDEX IF NOT EXISTS idx_plan_commit_date ON plan_commits (delivery_date, created_at DESC);

ALTER TABLE plan_versions ADD COLUMN plan_commit_id TEXT;
ALTER TABLE plan_versions ADD COLUMN input_hash TEXT;

-- ---------------------------------------------------------------------------
-- 4. DRIVER DOWNLOAD EVIDENCE
-- ---------------------------------------------------------------------------
-- Recorded when the phone actually FETCHES the route, tagged with the exact
-- version it received. A paired device proves somebody was approved to carry a
-- phone; it proves nothing about whether today's route reached it.
CREATE TABLE IF NOT EXISTS route_downloads (
  id             TEXT PRIMARY KEY,
  route_id       TEXT NOT NULL,
  route_version  INTEGER NOT NULL,
  driver_id      TEXT NOT NULL,
  device_id      TEXT,
  view           TEXT,
  downloaded_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_route_dl_route ON route_downloads (route_id, route_version, downloaded_at DESC);
CREATE INDEX IF NOT EXISTS idx_route_dl_driver ON route_downloads (driver_id, downloaded_at DESC);

-- ---------------------------------------------------------------------------
-- 5. ONE ACKNOWLEDGMENT PER ONLINE ORDER, EVER
-- ---------------------------------------------------------------------------
-- The old rule was idempotent per order per UTC DAY, which meant the same
-- customer could be acknowledged again tomorrow — and, because the boundary was
-- UTC, "tomorrow" arrived at 8pm local. Receipt of an order is a one-time fact.
--
-- Duplicates are collapsed BEFORE the unique index is created, keeping the
-- earliest send (the one that actually told the customer) and marking the rest
-- SUPERSEDED rather than deleting them. Deleting a record of something that
-- really happened would be worse than the duplicate.
UPDATE communication_events
   SET status = 'SUPERSEDED'
 WHERE type = 'ACK_SENT' AND status = 'SENT'
   AND id NOT IN (
     SELECT id FROM communication_events c1
      WHERE c1.type = 'ACK_SENT' AND c1.status = 'SENT'
        AND c1.occurred_at = (
          SELECT MIN(c2.occurred_at) FROM communication_events c2
           WHERE c2.order_id = c1.order_id AND c2.type = 'ACK_SENT' AND c2.status = 'SENT')
        AND c1.id = (
          SELECT MIN(c3.id) FROM communication_events c3
           WHERE c3.order_id = c1.order_id AND c3.type = 'ACK_SENT' AND c3.status = 'SENT'
             AND c3.occurred_at = c1.occurred_at)
   );

CREATE UNIQUE INDEX IF NOT EXISTS idx_ack_once_per_order
  ON communication_events (order_id)
  WHERE type = 'ACK_SENT' AND status = 'SENT';

-- The stable key a client sends so that two taps, two screens, or a retry after
-- a lost response all resolve to the same send record.
ALTER TABLE communication_events ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_comm_idem
  ON communication_events (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 6. PRACTICE / LEARNING ISOLATION
-- ---------------------------------------------------------------------------
-- LEARN OPERATOR writes into its own session so a walkthrough can be reset
-- without touching anything real. `data_mode` already separates PRACTICE rows
-- from PRODUCTION; this records the session so a reset knows exactly what to
-- remove.
CREATE TABLE IF NOT EXISTS practice_sessions (
  id            TEXT PRIMARY KEY,
  operator_id   TEXT,
  step          TEXT,
  state_json    TEXT,
  started_at    TEXT NOT NULL,
  reset_at      TEXT,
  completed_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_practice_operator ON practice_sessions (operator_id, started_at DESC);
