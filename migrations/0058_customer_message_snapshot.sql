-- 5.0H.67 — WHAT THE CUSTOMER WAS ACTUALLY TOLD.
--
-- The Friday text now names a driver and gives a clock range, both taken from
-- the approved route. That is worth far more to a customer than "afternoon" —
-- and it creates an obligation the old generic message never did: if the plan
-- changes afterwards, HSF has told somebody something that is no longer true.
--
-- Deciding whether a change matters requires knowing what was said. There are
-- two wrong ways to get that back:
--
--   PARSE THE PROSE. `body_text` is already stored, and "between 8:40 AM and
--   10:15 AM" could be read back out of it with a regular expression. That
--   makes the message wording load-bearing: a copy edit becomes a data
--   migration, and a failed parse silently means "nothing changed".
--
--   RE-DERIVE IT. Recomputing the range from today's route answers the wrong
--   question entirely — it tells you what the message WOULD say now, not what
--   it DID say then, so nothing could ever look changed.
--
-- So the facts are stored as facts, beside the communication that carried them.
--
-- ADDITIVE. No existing table is altered, and a communication with no row here
-- simply predates this — which is exactly true of every message sent so far.

CREATE TABLE IF NOT EXISTS customer_message_snapshots (
  communication_id    TEXT PRIMARY KEY,
  order_id            TEXT,
  route_stop_id       TEXT,

  -- The approved authority the message was built from. A later route at a
  -- higher version is what gets compared against these.
  route_id            TEXT,
  route_version       INTEGER,

  -- WHAT THE CUSTOMER WAS TOLD, as data rather than as sentences.
  driver_id           TEXT,
  driver_first_name   TEXT,
  delivery_date       TEXT,
  range_start_min     INTEGER,          -- minutes from midnight, local
  range_end_min       INTEGER,
  planned_arrival_min INTEGER,          -- the frozen point the range was built around
  commitment          TEXT,             -- the hard promise in force at the time, if any

  sent_at             TEXT NOT NULL,
  created_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_msg_snapshot_stop
  ON customer_message_snapshots (route_stop_id);

-- Evidence, so append-only. What somebody was told on Friday does not change
-- on Saturday; a NEW message gets a NEW row.
DROP TRIGGER IF EXISTS trg_msg_snapshot_no_update;
CREATE TRIGGER trg_msg_snapshot_no_update
BEFORE UPDATE ON customer_message_snapshots FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'customer_message_snapshots is append-only');
END;
