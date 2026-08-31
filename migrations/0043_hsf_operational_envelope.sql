-- 0043 — keep BOTH volumes: what the brochure measures, and what HSF fills.
--
-- Revision 1 planned from the manufacturer's rail-level cargo-box volume, and
-- it made a Tacoma hold 0.75 Juniors. That is a trap, not just an error: a
-- planner that never gives a Tacoma a Junior means the truck never carries one,
-- no evidence is ever gathered, and the wrong number becomes permanent.
--
-- HSF loads stacked to about cab height with the tailgate closed, so the rail
-- line is roughly halfway up a normal load. The operational envelope is the
-- same bed footprint taken up to that height, and it is what the planner uses.
-- The rail-level figure is kept beside it — it is the manufacturer's own
-- measurement, a useful hard floor, and the thing an auditor will ask for.

ALTER TABLE trucks ADD COLUMN rail_level_box_cuft REAL;
ALTER TABLE trucks ADD COLUMN rail_level_je REAL;
ALTER TABLE trucks ADD COLUMN box_depth_in REAL;
ALTER TABLE trucks ADD COLUMN effective_area_sqft REAL;
ALTER TABLE trucks ADD COLUMN cab_rise_above_rails_in REAL;
ALTER TABLE trucks ADD COLUMN stack_height_in REAL;
ALTER TABLE trucks ADD COLUMN hsf_envelope_cuft REAL;
ALTER TABLE trucks ADD COLUMN capacity_method TEXT;

-- The model revision each truck was computed under. Already present from 0041;
-- this records which envelope concept produced the number, so a v1 rail-level
-- figure and a v2 operational one can never be mistaken for each other.
ALTER TABLE trucks ADD COLUMN capacity_envelope TEXT;

-- WHAT A ROUTE BELIEVED WHEN IT WAS APPROVED.
--
-- Capacity now improves on its own as real loads come in. That is the point,
-- and it creates a hazard: a plan approved in September must not appear, read
-- back in December, to have been made against December's better numbers. A
-- route keeps the capacity it was actually approved under.
ALTER TABLE routes ADD COLUMN approved_capacity_je REAL;
ALTER TABLE routes ADD COLUMN approved_capacity_basis TEXT;
ALTER TABLE routes ADD COLUMN approved_capacity_model_rev INTEGER;
ALTER TABLE routes ADD COLUMN approved_truck_id TEXT;
