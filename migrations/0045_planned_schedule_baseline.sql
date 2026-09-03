-- 0045 — WHAT THE PLAN SAID IT WOULD DO, KEPT SEPARATE FROM WHAT IS HAPPENING.
--
-- The optimizer has always produced a full projected schedule: this driver
-- leaves the barn at 8:47, reaches the Millers at 9:12, is back for his second
-- load at 11:30. None of it was ever written down. The approval froze WHAT to
-- deliver and in WHAT ORDER, and threw the timing away.
--
-- That made two things impossible.
--
-- First, nobody could tell on a Saturday whether the day was going well. The
-- operator could see that four stops were done, but not whether four-by-eleven
-- was ahead or an hour behind, because there was nothing to be behind OF.
--
-- Second, and worse, there was no way to project the rest of the day from what
-- had actually happened. A driver running forty minutes late still showed the
-- customer at 2pm the same promise he was given on Thursday, and the first
-- anybody knew was the phone call.
--
-- So the approved projection is frozen here, at approval, beside the sequence
-- and the price it already freezes.
--
-- WHY THE BASELINE IS A SEPARATE COLUMN FROM ANYTHING LIVE.
--
-- Re-prediction reads this and never writes it. The approved plan is the
-- promise HSF made and the record of what was agreed; today's projection is a
-- guess about the future that changes every time a driver taps a button. If
-- the projection were allowed to overwrite the baseline, then by five o'clock
-- the day would appear to have gone exactly to plan no matter what happened,
-- because the plan would have been quietly rewritten to match. Every "we were
-- late" would erase its own evidence.
--
-- That is also why re-prediction does NOT bump routes.version. A version means
-- the operator approved something new. Traffic is not an approval.

-- The projected clock time this stop was approved to be served at, in minutes
-- from midnight local — the same unit the scheduler works in. NULL for stops
-- approved before this migration, and for any route the planner could not
-- schedule; every reader must treat NULL as "no baseline", not as midnight.
ALTER TABLE route_stops ADD COLUMN planned_arrival_min INTEGER;
ALTER TABLE route_stops ADD COLUMN planned_departure_min INTEGER;

-- The whole approved projection for the route: barn loading, departures,
-- returns, and the paid-minutes total the plan was approved on. Frozen once,
-- read many times, never updated except by a genuine re-approval.
ALTER TABLE routes ADD COLUMN planned_schedule_json TEXT;

-- When the baseline was frozen, so a route whose baseline predates a later
-- re-approval can be spotted rather than silently trusted.
ALTER TABLE routes ADD COLUMN planned_schedule_at TEXT;

-- Query: the operator's live view — every stop on a date with its baseline,
-- joined to whatever has actually been reported.
CREATE INDEX IF NOT EXISTS idx_route_stops_planned
  ON route_stops (route_id, planned_arrival_min);

-- ---------------------------------------------------------------------------
-- The durable note, in the same place every other structural decision is kept.
-- ---------------------------------------------------------------------------
INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
                       before_json, after_json, created_at)
VALUES ('aud_mig0045_planned_baseline', 'SYSTEM', 'migration-0045',
        'PLANNED_SCHEDULE_BASELINE', 'routes', NULL,
        '{"approved_projection":"discarded at approval — only sequence and price were frozen","live_projection":"impossible; nothing to be late against"}',
        '{"approved_projection":"frozen at approval in route_stops.planned_arrival_min/planned_departure_min and routes.planned_schedule_json","live_projection":"computed on read from reported events; never written back","rule":"re-prediction reads the baseline and never writes it, and never bumps routes.version — traffic is not an approval","null_means":"no baseline, not midnight"}',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
