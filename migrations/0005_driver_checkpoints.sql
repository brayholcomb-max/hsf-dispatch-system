-- HSF 5.0D — durable server-side backup of a driver's in-progress work.
-- ADDITIVE ONLY.
--
-- localStorage is the fast, offline-first source of truth during a route. It is
-- not a sufficient LAST line of defence: a phone can be replaced, wiped, or have
-- its web-app storage evicted mid-route. This table is the recovery layer.
--
-- Append-only: every accepted checkpoint is kept, and "current" is simply the
-- highest sequence for that driver+route. That keeps an audit trail of how a
-- delivery actually progressed and makes replays harmless.
--
-- PRIVACY: a checkpoint carries operational progress plus the currently
-- authorized stop only. Details of stops the driver is not yet allowed to see
-- must never be written here — the route-privacy contract does not stop
-- applying because the data took a different door.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS driver_progress_checkpoints (
  id                 TEXT PRIMARY KEY,
  route_id           TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  route_stop_id      TEXT REFERENCES route_stops(id) ON DELETE SET NULL,
  driver_id          TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  route_version      INTEGER,
  checkpoint_type    TEXT NOT NULL,      -- STEP | COUNT | PAYMENT | REVIEW | COMPLETE | CLOSEOUT
  checkpoint_json    TEXT NOT NULL,
  client_updated_at  TEXT NOT NULL,      -- the phone's clock, used for local-vs-server
  server_received_at TEXT NOT NULL,
  sequence           INTEGER NOT NULL,   -- monotonic per phone; also the idempotency key
  completed          INTEGER NOT NULL DEFAULT 0
);

-- One row per (driver, route, sequence): a retried checkpoint is ignored rather
-- than duplicated.
CREATE UNIQUE INDEX IF NOT EXISTS idx_ckpt_idem
  ON driver_progress_checkpoints (driver_id, route_id, sequence);

-- "What is the latest state for this driver?" — the recovery query.
CREATE INDEX IF NOT EXISTS idx_ckpt_latest
  ON driver_progress_checkpoints (driver_id, route_id, sequence DESC);
