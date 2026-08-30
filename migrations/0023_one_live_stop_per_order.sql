-- 0023 — one live stop per order (5.0H.15, Codex finding 2).
--
-- `route_stops` was unique on (route_id, order_id), which stops the SAME route
-- holding a customer twice and does nothing about two DIFFERENT routes holding
-- them at once. Two Operators assigning the same customer to two drivers in the
-- same moment both inserted successfully, and the reader — `.first()` — then
-- showed one of them and hid the other. A customer silently belonging to two
-- drivers is the worst outcome this board can produce: both drivers load the
-- wood, one arrives second, and nothing in the app ever said so.
--
-- A partial unique index makes the second insert fail instead. Scoped to
-- PENDING stops so a completed delivery and a later re-order of the same
-- customer are still allowed — history is not a live commitment.
CREATE UNIQUE INDEX IF NOT EXISTS idx_route_stops_one_live_per_order
  ON route_stops (order_id) WHERE status = 'PENDING';
