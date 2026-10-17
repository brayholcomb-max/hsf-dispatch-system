-- 0103 — one order, several trips by the SAME driver (order-split-trips-1, 2026-10-16).
--
-- DESTRUCTIVE: THIS MIGRATION DROPS TWO INDEXES (idx_route_stops_route_order, 0001, and
-- idx_route_stops_one_live_per_order, 0023) and replaces each, below, with the same rule per order
-- PORTION. NO ROW IS DELETED AND NO COLUMN IS REWRITTEN: every existing stop has visit_key NULL, which
-- the new indexes read as portion 1, so existing data satisfies them exactly as it satisfied the old ones.
--
-- Saturday 10/17 had two 3-Junior orders and one driver whose truck carries 2.24 Junior-equivalents.
-- No arrangement of the day put either order on that truck in ONE trip, so the planner left both
-- unassigned and approval refused them (ORDER_LARGER_THAN_TRUCK). The owner's answer is the obvious
-- one: the same driver brings it in two trips. One worker per order is an owner rule (10/14), so the
-- trips are always on ONE route, never split across drivers.
--
-- A visit is one route_stops row. The order is unchanged and is still the unit of money: the last
-- visit carries the payment, earlier visits are frozen at $0 with NO_PAYMENT_DUE (day-commit.mjs).
--
--   visit_key    which portion of the order this row carries (1..visit_count); NULL = the whole
--                order on one stop, exactly as before this migration.
--   visit_index  this visit's place among the order's visits in route order (1 = first trip).
--   visit_count  how many visits the order has. NULL / 1 = not split.
ALTER TABLE route_stops ADD COLUMN visit_key INTEGER;
ALTER TABLE route_stops ADD COLUMN visit_index INTEGER;
ALTER TABLE route_stops ADD COLUMN visit_count INTEGER;

-- 0001 made (route_id, order_id) unique, which forbids a second trip on the same route. The same rule
-- now holds per visit: one row per order PORTION per route. An unsplit stop (visit_key NULL) counts as
-- portion 1, so two whole-order stops for one order on one route are still refused.
DROP INDEX IF EXISTS idx_route_stops_route_order;
CREATE UNIQUE INDEX IF NOT EXISTS idx_route_stops_route_order_visit
  ON route_stops (route_id, order_id, COALESCE(visit_key, 1));

-- 0023 allowed one PENDING stop per order anywhere. Now: one PENDING stop per order PORTION.
DROP INDEX IF EXISTS idx_route_stops_one_live_per_order;
CREATE UNIQUE INDEX IF NOT EXISTS idx_route_stops_one_live_per_visit
  ON route_stops (order_id, COALESCE(visit_key, 1)) WHERE status = 'PENDING';

-- ONE WORKER PER ORDER (owner 2026-10-14), kept by the database and not only by the planner: the
-- relaxed index above would otherwise let portion 1 sit on one driver's route and portion 2 on
-- another's. A live stop for an order may only be written to the route that already holds that
-- order's other live stops.
CREATE TRIGGER IF NOT EXISTS trg_route_stops_one_worker_per_order
BEFORE INSERT ON route_stops
WHEN NEW.status = 'PENDING' AND EXISTS (
  SELECT 1 FROM route_stops s
   WHERE s.order_id = NEW.order_id AND s.status = 'PENDING' AND s.route_id != NEW.route_id)
BEGIN
  SELECT RAISE(ABORT, 'ONE_WORKER_PER_ORDER: this order already has a live stop on another route');
END;
