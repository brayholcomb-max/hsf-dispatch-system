-- ON TIME AT THE BARN, AND WHY THE DRIVE TOOK LONGER (on-time-1, Operator 5.0H.166.0 / Driver 4.34.0 / hsf-driver-v111).
--
-- Additive only: one new table and two indexes. No UPDATE, no DROP, nothing rewritten.
--
-- Owner (Bray, 2026-11-06): "we need to make it so the drivers have to be more on time so we force them to do better.
-- this needs to be saved in and the software updated." Milo McBurney was told 2:00 PM at the barn and got there about
-- 3:00, and three customers were pushed late in their windows. Nothing on his phone let him say he was late, and the
-- 11/5 scorecard analysis found ~26 paid minutes per driver-day of mid-route gaps with no reason recorded.
--
-- TWO THINGS A DRIVER SAYS, AND NOTHING ELSE. The barn arrival itself is NOT stored here: it is the first barn tap the app
-- already records (shift_events BARN_ARRIVAL, 0090; the load-1 LOAD_STARTED), read by shift-evidence.mjs. Lateness is
-- computed from that tap and the told barn time (told-barn-time.mjs) on every read; a day with no barn tap is never late.
--
--   kind RUNNING_LATE   "I'm running late": eta_minutes is how many minutes from the tap he said he needs; expected_at is
--                       the tap time plus that (the phone's time when believable, else the receipt). The newest one for a
--                       route is what TODAY reads.
--   kind GAP_REASON     the one-tap "why?" asked at the next stop when finishing one stop and parking at the next took
--                       20+ minutes more than the planned drive. reason is one of TRAFFIC, GAS, FOOD, WRONG_TURN,
--                       CUSTOMER_ISSUE, OTHER; gap_minutes and planned_drive_minutes are what the phone measured (the
--                       planned drive is the approved route's frozen planned_arrival_min / planned_departure_min).
--
-- One row per (route, kind, client key): a double tap or an offline replay carries the same key and lands once.
-- No row is ever updated. No pay reads this table (pay rules are the owner's).
--
-- Rollback: drop table driver_time_reports. Only functions/_lib/barn-on-time.mjs and /api/driver/on-time read or write it.

CREATE TABLE IF NOT EXISTS driver_time_reports (
  id                     TEXT PRIMARY KEY,
  route_id               TEXT NOT NULL,
  driver_id              TEXT NOT NULL,
  route_date             TEXT NOT NULL,
  kind                   TEXT NOT NULL CHECK (kind IN ('RUNNING_LATE', 'GAP_REASON')),
  eta_minutes            INTEGER,
  expected_at            TEXT,
  route_stop_id          TEXT,
  reason                 TEXT CHECK (reason IS NULL OR reason IN ('TRAFFIC', 'GAS', 'FOOD', 'WRONG_TURN', 'CUSTOMER_ISSUE', 'OTHER')),
  gap_minutes            INTEGER,
  planned_drive_minutes  INTEGER,
  client_key             TEXT NOT NULL,
  client_at              TEXT,
  time_basis             TEXT NOT NULL CHECK (time_basis IN ('PHONE', 'RECEIPT')),
  recorded_at            TEXT NOT NULL,
  device_id              TEXT,
  data_mode              TEXT NOT NULL DEFAULT 'PRODUCTION',
  created_at             TEXT NOT NULL,
  CHECK (kind <> 'RUNNING_LATE' OR (eta_minutes IS NOT NULL AND expected_at IS NOT NULL)),
  CHECK (kind <> 'GAP_REASON' OR (route_stop_id IS NOT NULL AND reason IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_driver_time_report_key ON driver_time_reports (route_id, kind, client_key);
CREATE INDEX IF NOT EXISTS idx_driver_time_report_day ON driver_time_reports (route_date, driver_id, kind);
