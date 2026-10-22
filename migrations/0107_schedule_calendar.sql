-- 0107 — ADDITIVE ONLY: A SECOND AVAILABILITY WINDOW, AND THE LAST PLAN OFFERED FOR A DAY (schedule-calendar-1, owner
-- 2026-10-22). Two new nullable columns and one new table. Nothing is dropped, rewritten or backfilled.
--
-- 1. TWO WINDOWS A DAY. "Tryouts 12 to 2:30": a driver can work 7 to 12 and again from 2:30. driver_availability holds
--    one window (requested_start .. estimated_end, end_is_hard); second_start .. second_end is the window after the
--    gap. Written only by the Operator's availability sheet ("Add a second window"), only on a YES or a MAYBE whose
--    first window has a stated end. NULL means one window, exactly as before.
--
--    The planner, room and staffing keep reading the FIRST window only. The optimizer has no notion of a break inside
--    a driver's day, so the safe reading of two windows is "the first one": the stated first end is hard, so nothing is
--    ever planned into the gap. The second window is shown to the owner (SCHEDULE draws both) and is not planned yet.
--    The existing driver_availability triggers move the planning revision for these columns like any other.
ALTER TABLE driver_availability ADD COLUMN second_start TEXT;
ALTER TABLE driver_availability ADD COLUMN second_end TEXT;

-- 2. THE LAST PLAN OFFERED, FOR THE CALENDAR. plan_artifacts is the approval boundary and is pruned an hour after it
--    expires, so a plan nobody approved used to vanish from SCHEDULE. This keeps the last offered assignment per day
--    (driver -> stops with planned times, loads, barn time), written beside the artifact by the same GET, read only by
--    the SCHEDULE calendar. It is a picture of an offer, never an input to approval or planning; no triggers.
CREATE TABLE IF NOT EXISTS calendar_plan_snapshots (
  delivery_date     TEXT NOT NULL,
  data_mode         TEXT NOT NULL DEFAULT 'PRODUCTION',
  source            TEXT,
  plan_id           TEXT,
  assignments_json  TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  PRIMARY KEY (delivery_date, data_mode)
);
