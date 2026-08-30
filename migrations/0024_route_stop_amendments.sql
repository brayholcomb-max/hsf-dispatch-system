-- 0024 — corrections as amendments, not edits to frozen evidence
-- (5.0H.18, Gate 3 close-out).
--
-- THE DEFECT THIS FIXES. A driver corrected a mixed order through the real UI,
-- the server accepted it, and the next route re-download showed the OLD lines
-- again. The frozen `operational_snapshot_json` is what the phone re-seeds
-- from, so a correction that did not reach it survived until the next sync and
-- then silently reverted — the driver would watch two Juniors turn back into a
-- Sophomore and a Junior.
--
-- THE ARCHITECTURE. The snapshot is deliberately immutable: it is the record of
-- what the Operator approved and sent, and rewriting it would destroy the only
-- answer to "what did we agree to". So a correction is an AMENDMENT laid over
-- the top, and the system can answer both questions honestly:
--
--   What was originally approved?   → operational_snapshot_json (untouched)
--   What must the driver deliver?   → snapshot + latest active amendment
--
-- Append-only, and enforced as such: an amendment is evidence of a change made
-- at a customer's house, and evidence that can be edited is not evidence. A
-- later correction supersedes an earlier one by adding a row, so the whole
-- sequence of what happened in that driveway is preserved in order.
CREATE TABLE IF NOT EXISTS route_stop_amendments (
  id                TEXT PRIMARY KEY,
  route_stop_id     TEXT NOT NULL,
  order_id          TEXT NOT NULL,
  -- Monotonic per stop. The highest sequence is the current authorized order.
  seq               INTEGER NOT NULL,
  -- The corrected canonical lines, as JSON: [{package, quantity, custom_pieces}]
  items_json        TEXT NOT NULL,
  items_summary     TEXT,
  amount_due_cents  INTEGER,
  service           TEXT,
  standards_rev     INTEGER,
  reason            TEXT NOT NULL,
  actor_type        TEXT NOT NULL,
  actor_id          TEXT,
  -- The order revision the amendment was made against, so a later reader can
  -- see which version of the order the driver was looking at.
  order_revision    INTEGER,
  write_key         TEXT,
  superseded_by     TEXT,
  created_at        TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_amendment_stop_seq
  ON route_stop_amendments (route_stop_id, seq);
CREATE INDEX IF NOT EXISTS idx_amendment_stop
  ON route_stop_amendments (route_stop_id, created_at);
-- The offline queue replays; the same write key is the same amendment.
CREATE UNIQUE INDEX IF NOT EXISTS idx_amendment_write_key
  ON route_stop_amendments (write_key) WHERE write_key IS NOT NULL;

DROP TRIGGER IF EXISTS trg_amendment_no_update;
CREATE TRIGGER trg_amendment_no_update
BEFORE UPDATE OF items_json, amount_due_cents, reason, seq, route_stop_id
  ON route_stop_amendments FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'route_stop_amendments is append-only — record a further correction instead');
END;

DROP TRIGGER IF EXISTS trg_amendment_no_delete;
CREATE TRIGGER trg_amendment_no_delete
BEFORE DELETE ON route_stop_amendments FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'route_stop_amendments is append-only — it cannot be deleted');
END;

-- A correction is a material change to what the day is worth, so it moves the
-- planning authority exactly like an item edit does: an approved plan built
-- before the correction is stale, and the Operator is told so rather than
-- discovering it at reconciliation.
DROP TRIGGER IF EXISTS trg_pa_amendments_ins;
CREATE TRIGGER trg_pa_amendments_ins
AFTER INSERT ON route_stop_amendments FOR EACH ROW
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
