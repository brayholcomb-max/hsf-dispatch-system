-- 0117 — one order, split by the Operator across two or more drivers (split-order-1, 2026-11-05).
--
-- Owner, 11/5: "make sure the app is ready to split one order across two drivers or multiple drivers."
-- Ryan Hyllingham ordered three Juniors for 8-11 AM. One driver brings them in two trips (order-split-trips-1,
-- migration 0103) and the second trip lands at 12:34, past his window. Two drivers, 2 Juniors with one and
-- 1 Junior with the other, both arrive inside it.
--
-- The standing rule is still one worker per order (owner 10/14). The owner overrides it only by an explicit
-- choice on the order: the planner never invents this. So the split is a row here, written by the Operator's
-- SPLIT BETWEEN DRIVERS and taken back by MERGE, and nothing else writes it.
--
-- NOTHING EXISTING IS REWRITTEN. One new table, and 0103's trigger replaced with the same rule plus ONE
-- exception: a live stop of an order may sit on a second driver's route when the order's live split puts that
-- very part (visit_key) with that very driver. Every other second route is refused exactly as before.
--
--   part_key      which part this row is (1..part_count); it becomes route_stops.visit_key
--   driver_id     the driver who carries this part
--   items_json    the part's whole packages: [{ "package": "JUNIOR", "quantity": 2 }]
--   collects      1 on the ONE part that collects the order's money; no row with 1 = the part that arrives
--                 last collects (the default). The order stays the unit of money either way.
--   merged_at     set when the Operator merges the order back into one (or replaces the split). Never deleted.
CREATE TABLE IF NOT EXISTS order_split_parts (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  delivery_date TEXT NOT NULL,
  part_key INTEGER NOT NULL CHECK (part_key >= 1),
  part_count INTEGER NOT NULL CHECK (part_count >= 2),
  driver_id TEXT NOT NULL,
  items_json TEXT NOT NULL,
  collects INTEGER NOT NULL DEFAULT 0 CHECK (collects IN (0, 1)),
  created_by TEXT,
  created_at TEXT NOT NULL,
  merged_at TEXT,
  merged_by TEXT
);
-- One live row per part, and one part per driver (two parts on one driver is trips, which 0103 already does).
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_split_parts_live
  ON order_split_parts (order_id, part_key) WHERE merged_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_split_parts_live_driver
  ON order_split_parts (order_id, driver_id) WHERE merged_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_order_split_parts_date
  ON order_split_parts (delivery_date) WHERE merged_at IS NULL;

DROP TRIGGER IF EXISTS trg_route_stops_one_worker_per_order;
CREATE TRIGGER IF NOT EXISTS trg_route_stops_one_worker_per_order
BEFORE INSERT ON route_stops
WHEN NEW.status = 'PENDING' AND EXISTS (
  SELECT 1 FROM route_stops s
   WHERE s.order_id = NEW.order_id AND s.status = 'PENDING' AND s.route_id != NEW.route_id)
 AND NOT EXISTS (
  SELECT 1 FROM order_split_parts p JOIN routes r ON r.id = NEW.route_id
   WHERE p.order_id = NEW.order_id AND p.merged_at IS NULL
     AND p.part_key = COALESCE(NEW.visit_key, 1) AND p.driver_id = r.driver_id)
BEGIN
  SELECT RAISE(ABORT, 'ONE_WORKER_PER_ORDER: this order already has a live stop on another route');
END;
