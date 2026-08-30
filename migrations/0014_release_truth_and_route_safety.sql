-- 0014 — Pass 5.0H.4: release truth and route safety.
--
-- Four things, each closing a gap an independent audit of 5.0H.3 found.
--
-- Safe on an empty database and on a 5.0H.3 database carrying real rows.

-- ---------------------------------------------------------------------------
-- 1. REVIEWER IDENTITY: room for a real one, and durable human decisions
-- ---------------------------------------------------------------------------
-- `source_review_id` is the column the sheet does not have yet. It is added now
-- because it is the only field that could ever make reviewer identity certain —
-- Google's own review id, or the canonical permalink — and because the code
-- that would use it should exist before somebody adds the column, not after.
ALTER TABLE review_source_rows ADD COLUMN source_review_id TEXT;
ALTER TABLE review_source_rows ADD COLUMN review_url TEXT;

-- An Operator who decides which reviewer a row belongs to has made a decision
-- the poller must never quietly revisit. Before this, "operator confirmed" lived
-- only on review_matches, so a lineage decision could be undone by the next
-- poll re-resolving the row from scratch.
ALTER TABLE review_source_rows ADD COLUMN lineage_confirmed_by TEXT;
ALTER TABLE review_source_rows ADD COLUMN lineage_confirmed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_rsr_source_id
  ON review_source_rows (spreadsheet_id, sheet_name, source_review_id)
  WHERE source_review_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. POLL HISTORY THAT DOES NOT GROW FOREVER
-- ---------------------------------------------------------------------------
-- `review_polls` gains one row per completed poll. At one poll a minute that is
-- 1,440 rows a day and 525,600 a year, for a table nobody reads beyond the last
-- few days. 5.0H.3 shipped it with no retention policy at all — and, worse,
-- reported "one write per steady-state poll" while writing two.
--
-- The retention rule is enforced in code (see `prunePollHistory`) rather than
-- by a trigger, so that the cost is visible in the write budget rather than
-- hidden inside SQLite.
CREATE INDEX IF NOT EXISTS idx_review_polls_prune
  ON review_polls (spreadsheet_id, sheet_name, completed_at DESC);

-- A single compacted row per sheet per day, so history is kept without keeping
-- 1,440 rows of it. The detail rows are pruned; these survive.
CREATE TABLE IF NOT EXISTS review_poll_days (
  id                TEXT PRIMARY KEY,           -- spreadsheet:sheet:YYYY-MM-DD
  spreadsheet_id    TEXT NOT NULL,
  sheet_name        TEXT NOT NULL,
  business_date     TEXT NOT NULL,
  polls             INTEGER NOT NULL DEFAULT 0,
  rows_seen_max     INTEGER,
  rows_changed      INTEGER NOT NULL DEFAULT 0,
  rows_imported     INTEGER NOT NULL DEFAULT 0,
  rows_updated      INTEGER NOT NULL DEFAULT 0,
  rows_conflicted   INTEGER NOT NULL DEFAULT 0,
  rows_skipped      INTEGER NOT NULL DEFAULT 0,
  overflow_polls    INTEGER NOT NULL DEFAULT 0,
  failed_polls      INTEGER NOT NULL DEFAULT 0,
  first_poll_at     TEXT,
  last_poll_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_review_poll_days
  ON review_poll_days (spreadsheet_id, sheet_name, business_date DESC);

-- ---------------------------------------------------------------------------
-- 3. PRACTICE SESSIONS THAT OWN THEIR ROWS
-- ---------------------------------------------------------------------------
-- 5.0H.3's RESET deleted every row with `data_mode = 'PRACTICE'` — which would
-- have wiped a second Operator's practice session along with the first's. Every
-- practice row now records the session that created it, so a reset removes only
-- what that session owns.
ALTER TABLE orders        ADD COLUMN practice_session_id TEXT;
ALTER TABLE routes        ADD COLUMN practice_session_id TEXT;
ALTER TABLE route_stops   ADD COLUMN practice_session_id TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_practice  ON orders (practice_session_id)  WHERE practice_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_routes_practice  ON routes (practice_session_id)  WHERE practice_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stops_practice   ON route_stops (practice_session_id) WHERE practice_session_id IS NOT NULL;

-- What a session has actually done, so the walkthrough can show real progress
-- rather than a checklist somebody ticked.
ALTER TABLE practice_sessions ADD COLUMN order_id TEXT;
ALTER TABLE practice_sessions ADD COLUMN route_id TEXT;
ALTER TABLE practice_sessions ADD COLUMN driver_id TEXT;
ALTER TABLE practice_sessions ADD COLUMN branch TEXT;

-- ---------------------------------------------------------------------------
-- 4. THE LEGACY SINGLE-ROUTE APPROVAL IS CLOSED
-- ---------------------------------------------------------------------------
-- Recorded as data, not just as a code comment, so the reason survives in the
-- audit log alongside the routes it used to touch.
INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
                       before_json, after_json, created_at)
SELECT 'aud_legacy_approve_closed_0014', 'SYSTEM', 'migration-0014',
       'ENDPOINT_CLOSED', 'endpoint', 'POST /api/operator/routes/:routeId/approve',
       NULL,
       '{"reason":"Bypassed the stale-input check, idempotency key, protected-work check and transaction that whole-day approval uses","use_instead":"POST /api/operator/plan"}',
       datetime('now')
WHERE NOT EXISTS (SELECT 1 FROM audit_log WHERE id = 'aud_legacy_approve_closed_0014');
