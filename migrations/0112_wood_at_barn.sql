-- THE DRIVER SAYS WHICH WOOD IS ON THE TRUCK (wood-at-barn-1, Operator 5.0H.146.1 / Driver 4.26.6, owner 2026-10-24 9:40 PM).
--
-- Additive only: three new columns, no UPDATE, no DROP, nothing rewritten.
--
-- Owner: "When these guys get wood, they're going to need a feature (if they're delivering a Junior) to say if
-- it's Mexican wood or normal wood that they have. This needs to be perfect. I'm not going to be able to tell
-- you that." So the wood is the DRIVER's answer at the barn, once per load, and it applies to every stop on
-- that load. The office's wood (orders.wood_type, the day's wood) stays what the plan was built with.
--
--   route_load_events.wood_type    NORMAL | MEXICAN on a WOOD_LOADED event (the answer at the barn) or a
--                                  LOAD_CONFIRMED that carried it. NULL on every other event and on every
--                                  event an older phone sends. The latest one for a load is the load's wood.
--   route_stops.wood_source        NULL = the wood approval stamped. BARN = the driver said it at the barn for
--                                  this stop's load. DOOR = the driver said it at the door (a custom stop).
--                                  A re-approval keeps a wood the driver said.
--   route_stops.wood_said_at       when he said it (the phone's time when plausible).
--
-- The stacking count every package stop already sends (COMPLETE "pieces") now travels with the wood that stop was
-- in, so the Operator's readout can say what a Mexican Junior really is (no column needed: the payload has it).
--
-- (planner-fit-1 may also take a migration number, this one is 0112.)

ALTER TABLE route_load_events ADD COLUMN wood_type TEXT;
ALTER TABLE route_stops ADD COLUMN wood_source TEXT;
ALTER TABLE route_stops ADD COLUMN wood_said_at TEXT;
