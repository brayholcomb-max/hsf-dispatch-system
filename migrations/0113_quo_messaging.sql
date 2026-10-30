-- QUO SENDING AND REPLIES (quo-send-1, owner 2026-10-29: "perfect for sending messages through Quo").
--
-- 1. quo_sends: one row per text handed to the Quo API (a long message split in two is two rows, part_index 0 and 1).
--    It is the write key that keeps a double tap or a retry from texting a customer twice: a row is written BEFORE Quo is
--    called, and the partial unique index below admits only one live attempt per message (guard_key) and part.
--      PENDING          written, Quo being called
--      SENT             Quo accepted it and HSF recorded the message as sent (communication_events, the I SENT IT path)
--      SENT_UNRECORDED  Quo accepted it; recording it as sent has not happened yet (a retry records it, never re-sends)
--      UNKNOWN          the call to Quo broke off; it may or may not have gone. A person looks in Quo before anything else.
--      FAILED           Quo refused it (or a person said it did not go). Nothing went out; the message stays owed.
--    delivery_status is what Quo said later (webhook): delivered / undelivered / failed.
-- 2. communication_events gains what an inbound text needs: the Quo message id, the phone it came from, the driver it
--    matched, and whether somebody has read it (TODAY's "New replies").
-- 3. quo_webhook_events: every webhook delivery id seen, so Quo's retries are answered once.

CREATE TABLE IF NOT EXISTS quo_sends (
  id               TEXT PRIMARY KEY,
  client_send_id   TEXT NOT NULL UNIQUE,
  guard_key        TEXT NOT NULL,
  message_key      TEXT NOT NULL,
  type             TEXT NOT NULL,
  order_id         TEXT,
  route_stop_id    TEXT,
  reorder_id       TEXT,
  part_index       INTEGER NOT NULL DEFAULT 0,
  parts_total      INTEGER NOT NULL DEFAULT 1,
  to_json          TEXT NOT NULL,
  from_number      TEXT NOT NULL,
  body_text        TEXT NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('PENDING','SENT','SENT_UNRECORDED','UNKNOWN','FAILED')),
  quo_message_id   TEXT,
  error_code       TEXT,
  error_text       TEXT,
  comm_event_id    TEXT,
  delivery_status  TEXT,
  delivery_error   TEXT,
  delivery_at      TEXT,
  delivery_seen_at TEXT,
  delivery_seen_by TEXT,
  retry_of         TEXT,
  hours_override   INTEGER NOT NULL DEFAULT 0,
  actor_id         TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  data_mode        TEXT NOT NULL DEFAULT 'PRODUCTION'
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_quo_sends_live ON quo_sends (guard_key, part_index)
  WHERE state IN ('PENDING', 'SENT_UNRECORDED', 'UNKNOWN', 'SENT');
CREATE INDEX IF NOT EXISTS idx_quo_sends_message ON quo_sends (message_key, created_at);
CREATE INDEX IF NOT EXISTS idx_quo_sends_quo_id ON quo_sends (quo_message_id);
CREATE INDEX IF NOT EXISTS idx_quo_sends_delivery ON quo_sends (delivery_status, created_at);

ALTER TABLE communication_events ADD COLUMN external_id TEXT;
ALTER TABLE communication_events ADD COLUMN phone_key TEXT;
ALTER TABLE communication_events ADD COLUMN driver_id TEXT;
ALTER TABLE communication_events ADD COLUMN read_at TEXT;
ALTER TABLE communication_events ADD COLUMN read_by TEXT;
CREATE INDEX IF NOT EXISTS idx_comm_inbound ON communication_events (type, read_at, occurred_at);

CREATE TABLE IF NOT EXISTS quo_webhook_events (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,
  quo_id       TEXT,
  outcome      TEXT,
  received_at  TEXT NOT NULL
);
