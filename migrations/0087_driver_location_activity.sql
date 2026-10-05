-- driver-location-1 — WHERE ARE THE TRUCKS: speed, activity and a day summary. ADDITIVE ONLY.
--
-- Owner, 2026-10-05: Lyle has to be able to see where the drivers are, how fast they are moving
-- and what they are doing, at all times during a route. 0049 already records positions during an
-- active route. This adds what the Operator needs to read them:
--
--   driver_locations           speed_basis   DEVICE when the phone reported a speed, COMPUTED when
--                                            HSF worked it out from the previous good position,
--                                            NONE when neither was possible
--                              activity      what the driver was doing when the fix was taken,
--                              activity_ref  derived from the driver's own app events at ingest
--                                            (the events stay the authority, this is a snapshot)
--   driver_tracking_sessions   app_state     VISIBLE or HIDDEN, the last thing the phone said about
--                              app_state_at  the app being on screen, so "app closed since 10:42"
--                                            is an observation and not a guess
--                              last_speed_mps / last_speed_basis / last_heading
--   driver_location_day_summary   one row per driver per day: moving, stopped and dark time, idle
--                                 gaps over 20 minutes with where they happened, distance, speeds.
--                                 Derived from the samples, so it can be recomputed at any time,
--                                 and kept when raw samples are one day retired by the owner.
--
-- Nothing here deletes anything. Retention of raw samples is an owner setting
-- (operator_settings key "location") and no job acts on it.
--
-- Rollback: ignore the added nullable columns and drop driver_location_day_summary.

ALTER TABLE driver_locations ADD COLUMN speed_basis TEXT;
ALTER TABLE driver_locations ADD COLUMN activity TEXT;
ALTER TABLE driver_locations ADD COLUMN activity_ref TEXT;

ALTER TABLE driver_tracking_sessions ADD COLUMN app_state TEXT;
ALTER TABLE driver_tracking_sessions ADD COLUMN app_state_at TEXT;
ALTER TABLE driver_tracking_sessions ADD COLUMN last_speed_mps REAL;
ALTER TABLE driver_tracking_sessions ADD COLUMN last_speed_basis TEXT;
ALTER TABLE driver_tracking_sessions ADD COLUMN last_heading REAL;

CREATE TABLE IF NOT EXISTS driver_location_day_summary (
  driver_id              TEXT NOT NULL,
  delivery_date          TEXT NOT NULL,
  computed_at            TEXT NOT NULL,
  -- OPEN while a session for the day is still running, FINAL once every session is closed.
  status                 TEXT NOT NULL,
  is_practice            INTEGER NOT NULL DEFAULT 0,
  sessions               INTEGER NOT NULL DEFAULT 0,
  samples                INTEGER NOT NULL DEFAULT 0,
  first_sample_at        TEXT,
  last_sample_at         TEXT,
  -- Seconds between consecutive good positions, split by what the truck was doing. A gap
  -- longer than the dark threshold is DARK: the phone was not reporting, so nothing is claimed.
  moving_seconds         INTEGER NOT NULL DEFAULT 0,
  stopped_seconds        INTEGER NOT NULL DEFAULT 0,
  dark_seconds           INTEGER NOT NULL DEFAULT 0,
  distance_m             INTEGER NOT NULL DEFAULT 0,
  max_speed_mps          REAL,
  avg_moving_speed_mps   REAL,
  -- Stops of 20 minutes or more with a position, as JSON [{from, to, minutes, lat, lng, activity}]
  idle_gap_count         INTEGER NOT NULL DEFAULT 0,
  idle_gaps_json         TEXT,
  dark_gaps_json         TEXT,
  PRIMARY KEY (driver_id, delivery_date)
);

CREATE INDEX IF NOT EXISTS idx_location_day_summary_date
  ON driver_location_day_summary (delivery_date);
