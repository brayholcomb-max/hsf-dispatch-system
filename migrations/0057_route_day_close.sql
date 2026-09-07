-- 5.0H.66 — THE FACT THAT CLOSES A DRIVER'S DAY.
--
-- WHAT USED TO CLOSE IT, AND WHY NONE OF IT WAS TRUE:
--
--   1. Tapping "End route" wrote RETURNED_TO_BARN. That is a NAVIGATION. A
--      driver standing in the last customer's driveway, thumbing through to see
--      what was left, recorded a physical return to a barn eleven miles away.
--      The learning layer then paid a shift against it.
--
--   2. Tapping "Copy" or "Share" on the route-complete message emitted
--      ROUTE_COMPLETE and ended location sharing. A COMMUNICATION action was
--      the authority for a business fact. A driver who never copied the message
--      never closed the route; one who copied it twice from the driveway closed
--      it twice, early.
--
--   3. The server called the day CLOSED the moment the last stop went COMPLETE,
--      with closed_at = NULL. Deliveries being finished and a driver's day being
--      finished are different facts, and there was no time on the second one.
--
-- So there was no durable answer anywhere to "is this driver done", and three
-- different accidents could claim to be one.
--
-- THIS TABLE IS THAT ANSWER. One row per route, written by an explicit FINISH
-- DAY, holding only facts somebody actually confirmed.
--
-- ADDITIVE. No existing table is altered and no existing row is touched. Every
-- route that predates this migration simply has no row here, which reads as
-- "nobody recorded a close", and that is exactly what happened.

CREATE TABLE IF NOT EXISTS route_day_close (
  route_id            TEXT PRIMARY KEY,
  driver_id           TEXT NOT NULL,
  delivery_date       TEXT NOT NULL,

  -- WHERE THE TRUCK ACTUALLY WENT. Recorded from an explicit driver
  -- confirmation at the return, never inferred from navigation and never from
  -- GPS alone. BARN and HANDOFF are different facts and are never conflated:
  -- a handoff to a teammate's driveway is not a return to the barn, and must
  -- never train one.
  return_kind         TEXT,             -- BARN | HANDOFF | NOT_RECORDED
  return_at           TEXT,             -- when the driver confirmed being there
  return_label        TEXT,             -- the handoff place, in the driver's words
  return_basis        TEXT,             -- DRIVER_CONFIRMED

  -- THE CLOSE ITSELF.
  closed_at           TEXT NOT NULL,    -- the phone's clock, when FINISH DAY was tapped
  received_at         TEXT NOT NULL,    -- when the server heard about it
  closed_by           TEXT NOT NULL,    -- DRIVER
  -- 1 when the close was recorded on a later day than the route. Conrad closed
  -- 5 September on 6 September; that is a real confirmation and it is kept, but
  -- it is not a Saturday return time and may never be learned as one.
  recorded_late       INTEGER NOT NULL DEFAULT 0,

  -- WHAT THE DRIVER SAID ABOUT HSF'S PROPERTY AND HSF'S MONEY. DONE or a
  -- truthful EXCEPTION with a note. Never inferred, never defaulted to DONE.
  money_handoff       TEXT,             -- DONE | EXCEPTION
  money_note          TEXT,
  property_handoff    TEXT,             -- DONE | EXCEPTION
  property_note       TEXT,

  -- Stop settlement as the phone saw it at close, so a later disagreement with
  -- the server is visible rather than silently resolved in the server's favour.
  stops_total         INTEGER,
  stops_settled       INTEGER,

  write_key           TEXT,
  created_at          TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_day_close_key
  ON route_day_close (write_key) WHERE write_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_day_close_driver_date
  ON route_day_close (driver_id, delivery_date);

-- EVIDENCE, SO APPEND-ONLY. A day closes once. A replayed offline queue, a
-- double tap and a retry after a tunnel are all the same close, and the insert
-- is written ON CONFLICT DO NOTHING rather than as an update.
DROP TRIGGER IF EXISTS trg_day_close_no_update;
CREATE TRIGGER trg_day_close_no_update
BEFORE UPDATE ON route_day_close FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'route_day_close is append-only');
END;


-- 5.0H.66 — PUSH RETRY, BOUNDED.
--
-- The ledger's dedupe read `attempted > 0`: a notification that was TRIED
-- counted as a notification that had HAPPENED. One cron minute in which every
-- push service returned a 503 would therefore silence that follow-up for ever.
-- Push exists so Harlan can put the phone down; a permanently silent alert is
-- the whole feature failing quietly.
--
-- Dedupe now reads `delivered > 0`. These columns bound what that costs: an
-- undelivered row is retried on later crons, `rounds` counts those attempts,
-- and after ROUND_LIMIT the notifier stops rather than buzzing at a dead push
-- service every quarter hour until Saturday.
ALTER TABLE notification_sends ADD COLUMN rounds INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_sends ADD COLUMN last_attempt_at TEXT;
