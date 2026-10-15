-- 0102 - location-retention-summarize-1: THE DAY'S FACTS, KEPT BEFORE ANY RAW POSITION IS DELETED. ADDITIVE ONLY.
--
-- Owner, 2026-10-15: raw location points go after 90 days, but "it should take the stats needed and then
-- delete once we get everything we need". The app has to keep learning from what really happened, and a raw
-- point is the only place a few of those facts exist. driver_location_day_summary (0087) already holds one row
-- per driver per day with moving, stopped and dark time, distance, top speed and the long stops. It does not hold
-- the facts a planner learns from: when the truck left and came back to the barn, how long it sat at each stop,
-- how long each leg took and how far it was, a speed that is not just the single worst reading, and how many raw
-- rows the day was made from. This adds those to the SAME row. No new table, no existing column changes.
--
--   facts_version        which version of the rules built facts_json. NULL means no facts were ever built
--   facts_json           barn visits, per-stop arrive/leave/dwell, per-leg minutes and metres, speed, source counts.
--                        It holds NO latitude or longitude and no customer name or address
--   facts_complete_at    set in the same statement that writes facts_json and only when every raw row the day
--                        had was read. A raw position is never deleted for a day where this is NULL
--   raw_rows             every driver_locations row of the day when the facts were built, good or quarantined
--   quarantined_rows     how many of those the phone-jump check had set aside
--   p95_speed_mps        the speed 95 percent of moving readings were at or under
--   barn_left_at         the first time the truck left the barn (NULL when the day did not start at the barn)
--   barn_returned_at     the last time it arrived back at the barn after its last stop (NULL when it did not)
--   raw_deleted_rows     how many raw rows the retention job has deleted for this day, and when
--   raw_deleted_at       the last time it deleted any
--   retention_flag       why a day is being kept past the retention period: SUMMARY_FAILED or LATE_ROWS
--   retention_flag_at    when that was last noted
--
-- Nothing here deletes anything. Rollback: ignore the added nullable columns.

ALTER TABLE driver_location_day_summary ADD COLUMN facts_version INTEGER;
ALTER TABLE driver_location_day_summary ADD COLUMN facts_json TEXT;
ALTER TABLE driver_location_day_summary ADD COLUMN facts_complete_at TEXT;
ALTER TABLE driver_location_day_summary ADD COLUMN raw_rows INTEGER;
ALTER TABLE driver_location_day_summary ADD COLUMN quarantined_rows INTEGER;
ALTER TABLE driver_location_day_summary ADD COLUMN p95_speed_mps REAL;
ALTER TABLE driver_location_day_summary ADD COLUMN barn_left_at TEXT;
ALTER TABLE driver_location_day_summary ADD COLUMN barn_returned_at TEXT;
ALTER TABLE driver_location_day_summary ADD COLUMN raw_deleted_rows INTEGER NOT NULL DEFAULT 0;
ALTER TABLE driver_location_day_summary ADD COLUMN raw_deleted_at TEXT;
ALTER TABLE driver_location_day_summary ADD COLUMN retention_flag TEXT;
ALTER TABLE driver_location_day_summary ADD COLUMN retention_flag_at TEXT;
