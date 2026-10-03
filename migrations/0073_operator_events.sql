-- OCP1 (2026-09-22) — WHAT IMPORTANTLY CHANGED, KEPT.
--
-- TODAY answers "what do I need to do?". Nothing answered "what changed?": an order arriving, a
-- driver saying no, a plan HSF repaired on its own, a delivery drifting toward the end of its
-- window. Those are transitions of truth HSF already holds — obligations, availability, repair
-- attempts, the live forecast — and this table is the durable record of the transitions, never a
-- second copy of the truth itself:
--
--   * a row points at the canonical record it is about (an obligation, a stop, a day, a driver);
--   * it is ACTIVE while that state holds and RESOLVED, never deleted, when it stops;
--   * one ACTIVE row per business state (`state_key`), and one row per state-and-level ever
--     (`dedupe_key`), so a state re-derived on every TODAY load is one event, and a state that
--     comes back reopens its own row instead of stacking a new one.
--
-- No customer record is copied in. `summary` is the one sentence a screen shows; nothing else about
-- a customer is stored here, and nothing here is sent anywhere. Push text is a fixed sentence per
-- category held in code (operator-events.mjs), not this column.
CREATE TABLE IF NOT EXISTS operator_events (
  id               TEXT PRIMARY KEY,
  event_type       TEXT NOT NULL,
  severity         TEXT NOT NULL CHECK (severity IN ('INFO','ATTENTION','ACTION_REQUIRED','URGENT')),
  action_required  INTEGER NOT NULL DEFAULT 0,
  occurred_at      TEXT NOT NULL,
  subject_type     TEXT NOT NULL,        -- order | delivery_date | route | route_stop | driver | truck | source | system
  subject_id       TEXT NOT NULL,
  delivery_date    TEXT,
  owner            TEXT,                 -- OPERATOR | BRAY — decided by task-ownership.mjs, the one map
  summary          TEXT NOT NULL,
  open_screen      TEXT,                 -- where a tap goes: today | orders | money | day:<date> | activity
  state_key        TEXT NOT NULL,        -- the business state; one active row per key
  dedupe_key       TEXT NOT NULL,        -- the state at one level; one row per key, ever
  level            TEXT,                 -- graded states (promise risk, staffing): the level of this row
  obligation_id    TEXT,                 -- the canonical obligation, when there is one
  source           TEXT NOT NULL,        -- OBLIGATION | PROMISE_RISK | AVAILABILITY | REPAIR | ROUTE | CUSTODY | RECOVERY | SYSTEM
  resolved_at      TEXT,
  resolved_reason  TEXT,
  push_category    TEXT,                 -- set only for the few states worth interrupting somebody for
  pushed_at        TEXT,
  push_attempted   INTEGER NOT NULL DEFAULT 0,
  push_delivered   INTEGER NOT NULL DEFAULT 0,
  data_mode        TEXT NOT NULL DEFAULT 'PRODUCTION',
  created_at       TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_opev_dedupe ON operator_events (dedupe_key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_opev_active ON operator_events (state_key) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_opev_recent ON operator_events (occurred_at);
CREATE INDEX IF NOT EXISTS idx_opev_push ON operator_events (pushed_at);
