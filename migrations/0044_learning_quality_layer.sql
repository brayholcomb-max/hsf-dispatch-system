-- 0044 — the layer between what happened and what the business believes.
--
-- HSF already records a great deal of truth: when a driver parked, when he
-- finished, when a load started and was confirmed, when he left the barn and
-- came back. All of it is append-only and none of it is in question.
--
-- What has been missing is the step in between. A driver who finishes a
-- delivery and forgets to press COMPLETE until he gets home has produced a
-- perfectly real event and a completely useless service time. Averaged into a
-- standard, one of those quietly moves the number the whole business plans on.
--
-- So raw evidence stays exactly as it is, and a DERIVED OBSERVATION sits beside
-- it carrying a judgement about whether it is fit to learn from:
--
--   ELIGIBLE     ordinary, plausible, and allowed to count
--   QUARANTINED  real but suspicious. Kept, visible, and not counted. This is
--                where anything uncertain goes: the rule is quarantine, never
--                delete and never assume.
--   EXCLUDED     structurally not production evidence — practice, tests,
--                pre-cutover work, cancelled days, half a pair of timestamps
--
-- Nothing here changes a business standard. A recommendation is produced, a
-- person accepts or declines it, and only that creates a new revision.

CREATE TABLE IF NOT EXISTS learning_observations (
  id                TEXT PRIMARY KEY,

  metric            TEXT NOT NULL,   -- SERVICE_MINUTES | LOAD_MINUTES | SHIFT_MINUTES
  subject           TEXT,            -- what it is about, e.g. 'JUNIOR/STACKED'

  driver_id         TEXT,
  route_id          TEXT,
  route_stop_id     TEXT,
  order_id          TEXT,
  load_index        INTEGER,
  delivery_date     TEXT,

  observed_value    REAL NOT NULL,
  planned_value     REAL,

  -- Where the evidence came from. A rehearsal is not a delivery.
  environment       TEXT NOT NULL,   -- PRODUCTION | PRACTICE | TEST | PRE_CUTOVER

  quality           TEXT NOT NULL,   -- ELIGIBLE | QUARANTINED | EXCLUDED
  quality_reason    TEXT,

  -- The raw rows this was derived from, so any number can be walked back to
  -- the events that produced it. Never a copy of them.
  source_event_ids  TEXT NOT NULL,

  observed_at       TEXT NOT NULL,
  created_at        TEXT NOT NULL,

  -- Set only if a person (usually the driver who did the work) answered a
  -- question about it. Quarantined and unanswered is a perfectly fine
  -- resting state and needs no chasing.
  reviewed_at       TEXT,
  reviewed_by       TEXT,
  review_outcome    TEXT,            -- CONFIRMED_REAL | FORGOT_TO_FINISH | UNCLEAR

  CHECK (environment IN ('PRODUCTION', 'PRACTICE', 'TEST', 'PRE_CUTOVER')),
  CHECK (quality IN ('ELIGIBLE', 'QUARANTINED', 'EXCLUDED'))
);

CREATE INDEX IF NOT EXISTS learning_obs_metric
  ON learning_observations (metric, subject, quality);
CREATE INDEX IF NOT EXISTS learning_obs_date
  ON learning_observations (delivery_date);
CREATE INDEX IF NOT EXISTS learning_obs_driver
  ON learning_observations (driver_id, quality);

-- One observation per source fact, so re-deriving a day is idempotent and can
-- never double-count a Saturday that somebody opened twice.
CREATE UNIQUE INDEX IF NOT EXISTS learning_obs_unique
  ON learning_observations (metric, COALESCE(route_stop_id, ''), COALESCE(route_id, ''),
                            COALESCE(load_index, -1), COALESCE(driver_id, ''),
                            COALESCE(delivery_date, ''));

-- A derived observation may be re-judged. What it was DERIVED FROM may not
-- change, because then it would no longer be derived from anything.
CREATE TRIGGER IF NOT EXISTS learning_obs_source_immutable
BEFORE UPDATE OF source_event_ids, observed_value, metric, environment
  ON learning_observations
WHEN OLD.source_event_ids IS NOT NULL
BEGIN
  SELECT RAISE(ABORT,
    'What an observation was derived from cannot be edited. Re-judge its quality instead.');
END;

-- ---------------------------------------------------------------------------
-- RECOMMENDATIONS. Never applied on their own.
--
-- The point of the sample size and the date range being columns rather than
-- prose is that a person deciding whether to move a standard can see how much
-- evidence is behind it without being told a story about it.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS standards_recommendations (
  id                  TEXT PRIMARY KEY,
  metric              TEXT NOT NULL,
  subject             TEXT NOT NULL,

  current_value       REAL,
  recommended_value   REAL NOT NULL,

  sample_size         INTEGER NOT NULL,
  median_actual       REAL NOT NULL,
  mad                 REAL,
  quarantined_count   INTEGER NOT NULL DEFAULT 0,
  excluded_count      INTEGER NOT NULL DEFAULT 0,
  date_from           TEXT,
  date_to             TEXT,
  confidence          TEXT NOT NULL,   -- TOO_FEW | LOW | REASONABLE

  status              TEXT NOT NULL DEFAULT 'OPEN',  -- OPEN | ACCEPTED | KEPT | SUPERSEDED
  decided_at          TEXT,
  decided_by          TEXT,
  standards_rev_after INTEGER,

  basis               TEXT NOT NULL,
  created_at          TEXT NOT NULL,

  CHECK (status IN ('OPEN', 'ACCEPTED', 'KEPT', 'SUPERSEDED')),
  CHECK (confidence IN ('TOO_FEW', 'LOW', 'REASONABLE')),
  CHECK (sample_size >= 0)
);

CREATE INDEX IF NOT EXISTS standards_rec_open
  ON standards_recommendations (status, metric, subject);

-- ---------------------------------------------------------------------------
-- WORK THAT HAPPENED, BUT NOT THROUGH THE APP.
--
-- Deliveries get made off the app: a customer catches a driver at the barn, a
-- phone dies, somebody runs a load on a Tuesday. Today the only honest options
-- were to leave the order open forever or to pretend the app had watched it.
--
-- This records the delivery truthfully and says outright that it was not
-- observed. It deliberately carries NO timestamps for parking, loading or
-- finishing, because inventing those would put fiction into the very evidence
-- table the learning layer above depends on.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS past_deliveries (
  id               TEXT PRIMARY KEY,
  order_id         TEXT NOT NULL,
  delivered_on     TEXT NOT NULL,
  driver_id        TEXT,             -- UNKNOWN is allowed and common
  amount_cents     INTEGER,
  payment_state    TEXT,             -- PAID | UNPAID | UNKNOWN
  payment_method   TEXT,
  reason           TEXT NOT NULL,
  revenue_entry_id TEXT,             -- set when money was recorded here too
  matched_existing INTEGER NOT NULL DEFAULT 0,  -- money was already on file
  recorded_by      TEXT NOT NULL,
  recorded_at      TEXT NOT NULL,
  note             TEXT,
  CHECK (payment_state IS NULL OR payment_state IN ('PAID', 'UNPAID', 'UNKNOWN'))
);

CREATE INDEX IF NOT EXISTS past_deliveries_order ON past_deliveries (order_id);

-- A past delivery is a historical statement. It is corrected by recording a
-- correction, not by editing what somebody already attested to.
CREATE TRIGGER IF NOT EXISTS past_deliveries_immutable
BEFORE UPDATE OF order_id, delivered_on, amount_cents, recorded_at
  ON past_deliveries
BEGIN
  SELECT RAISE(ABORT,
    'A recorded past delivery is a statement of what happened. Record a correction instead.');
END;
