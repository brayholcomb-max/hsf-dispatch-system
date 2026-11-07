-- 0120 (was 0119 on no-idle-1; renumbered at integration because maps-cost-1 is 0119) — what the CUSTOMER asked for and what HSF TOLD them, kept apart; and the driver's "ask to come early"
-- (no-idle-1, Operator 5.0H.167.0 / Driver 4.35.0 / hsf-driver-v112, 2026-11-07).
--
-- Additive only: two new tables and their indexes. No UPDATE, no DROP, nothing rewritten.
--
-- Owner (Bray, 11/7): "When I look at some orders, I don't know if they truly want 5 to 6 if that's what they put in
-- their order, or if that's what we've recently told them and that's what we've limited ourselves to." Saturday 11/7
-- Dan's time_commitment had been set to 5:00pm-6:30pm, the window he was TOLD; he had only asked for "tomorrow evening"
-- because nobody would be home to pay. Conrad waited about 2.5 paid hours for it.
--
-- order_time_windows: append-only; the newest row of a kind for an order is what it says now.
--   kind ASKED   what the customer asked for, in their words: window_text is what the planner reads ("after 4:00pm",
--                "evening", "8:00am-6:00pm"; null = any time), firmness HARD (they cannot do otherwise: the planner holds
--                it) or FLEXIBLE (a preference: scored, never blocking), source FORM | CUSTOMER_TEXT | CALL | OPERATOR,
--                quote = their own words. Recording one also sets orders.time_commitment (HARD -> the text, FLEXIBLE ->
--                NULL), so every reader of the promise plans against the customer's real constraint; replaced_commitment
--                keeps what it said before.
--   kind TOLD    a window HSF told the customer that no day-before snapshot carries (a call, a hand-sent text):
--                window_text, delivery_date, source CALL | CUSTOMER_TEXT | OPERATOR. The day-before and update texts
--                are already rows in customer_message_snapshots (0058) and are read from there.
--
-- early_arrival_asks: the driver's one tap "Ask to come early" (kind ASKED, with the time he proposed) and the
-- customer's answer (kind ANSWER, YES | NO). One row per (stop, kind, client key): a replay lands once. A YES lets the
-- planner start the told window at the proposed time for that stop; it is never a promise HSF made.
--
-- Rollback: drop both tables. Only functions/_lib/time-windows.mjs, /api/operator/orders/:id/time-windows and
-- /api/driver/early-ask read or write them.

CREATE TABLE IF NOT EXISTS order_time_windows (
  id                   TEXT PRIMARY KEY,
  order_id             TEXT NOT NULL,
  kind                 TEXT NOT NULL CHECK (kind IN ('ASKED', 'TOLD')),
  window_text          TEXT,
  firmness             TEXT CHECK (firmness IS NULL OR firmness IN ('HARD', 'FLEXIBLE')),
  source               TEXT NOT NULL CHECK (source IN ('FORM', 'CUSTOMER_TEXT', 'CALL', 'OPERATOR')),
  quote                TEXT,
  delivery_date        TEXT,
  replaced_commitment  TEXT,
  recorded_by          TEXT,
  recorded_at          TEXT NOT NULL,
  created_at           TEXT NOT NULL,
  CHECK (kind <> 'ASKED' OR firmness IS NOT NULL),
  CHECK (kind <> 'TOLD' OR (window_text IS NOT NULL AND delivery_date IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_order_time_windows_order ON order_time_windows (order_id, kind, recorded_at);

CREATE TABLE IF NOT EXISTS early_arrival_asks (
  id              TEXT PRIMARY KEY,
  route_id        TEXT NOT NULL,
  route_stop_id   TEXT NOT NULL,
  order_id        TEXT,
  driver_id       TEXT NOT NULL,
  route_date      TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('ASKED', 'ANSWER')),
  proposed_min    INTEGER CHECK (proposed_min IS NULL OR (proposed_min >= 0 AND proposed_min < 1440)),
  answer          TEXT CHECK (answer IS NULL OR answer IN ('YES', 'NO')),
  client_key      TEXT NOT NULL,
  client_at       TEXT,
  recorded_at     TEXT NOT NULL,
  device_id       TEXT,
  created_at      TEXT NOT NULL,
  CHECK (kind <> 'ASKED' OR proposed_min IS NOT NULL),
  CHECK (kind <> 'ANSWER' OR answer IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_early_arrival_key ON early_arrival_asks (route_stop_id, kind, client_key);
CREATE INDEX IF NOT EXISTS idx_early_arrival_day ON early_arrival_asks (route_date, driver_id);
