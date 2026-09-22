-- DO1 (2026-09-22) — ASKING A DRIVER, AND WHAT HE SAID.
--
-- `driver_availability` stays the ONE record of a driver's answer for a day (the planner reads only
-- response = 'YES'; MAYBE is soft and never planned). This migration adds the two distinctions the
-- answer alone could not carry, and a record of what was actually put in front of a driver:
--
--   * soft_level on a MAYBE row: AVAILABLE ("I could work if you need me, these hours") versus
--     UNSURE ("not sure yet"). Both are soft — neither is ever planned or assigned.
--   * commit_offer_id on a YES row: the real work offer he accepted. A YES carrying it is WORK
--     CONFIRMED against specific terms; HSF may not quietly take that work away later.
--
-- `driver_outreach` is the lifecycle of each ask Bray sends: a SOFT_ASK ("could you, if needed?")
-- or a WORK_OFFER (real work, a barn time and an expected finish from the current plan). It keeps
-- the exact words and terms, and how far the message honestly got: PREPARED is never stored (a
-- draft is derived), COPIED when the text went to the clipboard/Messages, SENT only when Bray says
-- he sent it, ANSWERED when he records the reply, WITHDRAWN if HSF no longer needs it. HSF sends
-- nothing and never infers a send.
ALTER TABLE driver_availability ADD COLUMN soft_level TEXT;          -- AVAILABLE | UNSURE (MAYBE rows only)
ALTER TABLE driver_availability ADD COLUMN commit_offer_id TEXT;     -- the accepted WORK_OFFER (YES rows only)

CREATE TABLE IF NOT EXISTS driver_outreach (
  id               TEXT PRIMARY KEY,
  driver_id        TEXT NOT NULL,
  delivery_date    TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('SOFT_ASK','WORK_OFFER')),
  state            TEXT NOT NULL CHECK (state IN ('COPIED','SENT','ANSWERED','WITHDRAWN')),
  message_text     TEXT,
  window_start     TEXT,               -- HH:MM, WORK_OFFER only: the barn time the plan needs
  window_end       TEXT,               -- HH:MM, WORK_OFFER only: the expected finish
  paid_minutes     INTEGER,
  pay_cents        INTEGER,
  deliveries       INTEGER,
  reloads          INTEGER,
  truck_basis      TEXT,               -- RECORDED | SAME_MODEL_IN_FLEET | THIS_TRUCK_MODEL_FIGURE | FLEET_MEDIAN
  reason           TEXT,               -- REQUIRED | SUGGESTED | RESILIENCE | GETTING_TIGHT | BRAY_CHOICE
  answer           TEXT,               -- YES | NO | MAYBE
  answer_said      TEXT,               -- the reply in the words Bray typed
  created_by       TEXT,
  created_at       TEXT NOT NULL,
  copied_at        TEXT,
  sent_at          TEXT,
  answered_at      TEXT,
  withdrawn_at     TEXT,
  data_mode        TEXT NOT NULL DEFAULT 'PRODUCTION'
);
CREATE INDEX IF NOT EXISTS idx_outreach_day ON driver_outreach (delivery_date, driver_id, kind);
-- One live (not answered, not withdrawn) ask of a kind per driver per day: a second COPY of the same
-- ask updates it rather than stacking a second one.
CREATE UNIQUE INDEX IF NOT EXISTS idx_outreach_live ON driver_outreach (delivery_date, driver_id, kind)
  WHERE state IN ('COPIED','SENT');
