-- barn-checkin-1 (owner Bray, Sun 2026-11-22: "these guys need to login when they get to the barn"). ADDITIVE ONLY.
--
-- On 11/22 Milo tapped LOAD STARTED and the wood 2 seconds apart at 9:13 AM while still driving in (he got to the barn
-- after 10:00), and Desmond tapped both 3 seconds apart at 8:07 with his phone offline and no GPS until 9:25. HSF filed
-- both as barn arrivals. Nothing said where the phone was.
--
-- WHERE THE PHONE WAS, KEPT BESIDE THE FACT, NEVER INSTEAD OF IT.
--
--   shift_events (0090)      a BARN_ARRIVAL now also comes from the driver's own "I'm at the barn" tap (evidence
--                            CHECKIN:TAP, source PHONE) and from his phone's fixes entering the barn (evidence
--                            GEOFENCE:ENTER, source SERVER). Every BARN_ARRIVAL row can say where the phone was.
--   route_load_events        a barn tap (LOAD_STARTED, WOOD_LOADED, LOAD_COUNTED, LOAD_CONFIRMED) is ACCEPTED as
--                            always and carries the same judgement plus its flags. A driver is never stopped from
--                            loading by any of this.
--
-- Columns:
--   lat, lng, accuracy_m   the fix the judgement used (the tap's own, else the nearest shared fix within 10 min)
--   fix_at                 when that fix was taken (phone clock)
--   fix_source             TAP (sent with the tap) or SHARED (driver_locations)
--   barn_distance_m        metres from the nearest HSF load point (the barn, or the reload point chosen for that load)
--   location_verdict       ON_SITE | OFF_SITE | NO_LOCATION | BARN_NOT_MAPPED  (functions/_lib/barn-checkin.mjs)
--   honesty_flags          route_load_events only: comma list of OFF_SITE, NO_LOCATION, IMPLAUSIBLE_GAP
--
-- An OFF_SITE row is never a barn arrival (shift-evidence.mjs ARRIVAL_FACTS, day-money.mjs pay rows). NO_LOCATION rows
-- still count, as every row did before (HSF cannot prove them wrong), and are flagged for the office. A load with any
-- flag is never learned from (learning.js LOAD_MINUTES, driver-stats.mjs, plan-actuals.js).
--
-- Rollback: the columns are nullable and nothing outside barn-checkin-1 reads them. Older rows read NULL = not judged.

ALTER TABLE shift_events ADD COLUMN lat REAL;
ALTER TABLE shift_events ADD COLUMN lng REAL;
ALTER TABLE shift_events ADD COLUMN accuracy_m REAL;
ALTER TABLE shift_events ADD COLUMN fix_at TEXT;
ALTER TABLE shift_events ADD COLUMN fix_source TEXT;
ALTER TABLE shift_events ADD COLUMN barn_distance_m INTEGER;
ALTER TABLE shift_events ADD COLUMN location_verdict TEXT;

ALTER TABLE route_load_events ADD COLUMN lat REAL;
ALTER TABLE route_load_events ADD COLUMN lng REAL;
ALTER TABLE route_load_events ADD COLUMN accuracy_m REAL;
ALTER TABLE route_load_events ADD COLUMN fix_at TEXT;
ALTER TABLE route_load_events ADD COLUMN fix_source TEXT;
ALTER TABLE route_load_events ADD COLUMN barn_distance_m INTEGER;
ALTER TABLE route_load_events ADD COLUMN location_verdict TEXT;
ALTER TABLE route_load_events ADD COLUMN honesty_flags TEXT;
