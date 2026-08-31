-- 0042 — narrow the guard added in 0041 to the case it was actually for.
--
-- WHAT 0041 GOT WRONG.
--
-- The guard refused any truck that had a model estimate AND said OBSERVED AND
-- had no observed lower bound. The intent was right: a number produced by
-- arithmetic must never describe itself as measured.
--
-- But it also refused a perfectly honest row. A driver who has loaded his truck
-- fifty times and told us it holds two Juniors has given us a real observation.
-- It lives in capacity_juniors with capacity_source saying where it came from,
-- and it predates the model entirely. Computing a model estimate for that same
-- truck — useful, because the two can then be compared — tripped the trigger
-- and the whole cutover aborted.
--
-- THE INVARIANT, STATED PROPERLY.
--
-- The dangerous row is not "OBSERVED with a model number beside it". It is
-- "OBSERVED **because of** the model": capacity_source = 'MODEL' together with
-- capacity_evidence = 'OBSERVED'. That is arithmetic wearing a measurement's
-- clothes, and it is the only shape that has ever been a lie.
--
-- A human's observation stays observed. A model stays a model. Both may sit on
-- the same truck, which is how a first real Saturday gets to disagree with the
-- brochure.

DROP TRIGGER IF EXISTS trucks_model_is_not_observed_ins;
DROP TRIGGER IF EXISTS trucks_model_is_not_observed_upd;

CREATE TRIGGER trucks_model_is_not_observed_ins
AFTER INSERT ON trucks
WHEN NEW.capacity_evidence = 'OBSERVED'
 AND UPPER(COALESCE(NEW.capacity_source, '')) = 'MODEL'
 AND NEW.observed_lower_je IS NULL
BEGIN
  SELECT RAISE(ABORT,
    'A model estimate cannot be recorded as OBSERVED. Real loading makes it observed.');
END;

CREATE TRIGGER trucks_model_is_not_observed_upd
AFTER UPDATE ON trucks
WHEN NEW.capacity_evidence = 'OBSERVED'
 AND UPPER(COALESCE(NEW.capacity_source, '')) = 'MODEL'
 AND NEW.observed_lower_je IS NULL
BEGIN
  SELECT RAISE(ABORT,
    'A model estimate cannot be recorded as OBSERVED. Real loading makes it observed.');
END;
