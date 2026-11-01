-- EXTRA WORK BY THE HOUR (extra-work-hourly-1, Operator 5.0H.157.0 / Driver 4.31.0 / hsf-driver-v108).
--
-- Additive only: one new table, two indexes and one nullable column. No UPDATE, no DROP, nothing rewritten.
--
-- Sun 2026-11-01: a customer agreed to "$315 ($295 Junior + $20 long-distance fee) plus $32 an hour for moving the
-- old wood out of his porch rack". The app had nowhere to put "$32 an hour", Conrad timed the move at 1 h 13 min, the
-- payment screen said $315, the customer paid $315, and the $39 was never collected.
--
-- ONE LINE PER ORDER, SET BY A PERSON. The Operator writes what the work is, the rate per hour and an optional
-- estimate. The driver times it at the door (a Start/Stop timer, or the minutes typed) and the stop cannot be
-- finished until he has. The minutes and the charge they make are stored here, on the line.
--
--   order_extra_work.description          what the work is ("Move old wood out of porch rack")
--   order_extra_work.rate_cents_per_hour  what the customer agreed to per hour, in cents (3200 = $32)
--   order_extra_work.estimate_minutes     optional; planning words only, never money
--   order_extra_work.minutes              the time worked; NULL until somebody records it
--   order_extra_work.minutes_source       TIMER / TYPED (the driver at the door) | OPERATOR (entered on the order)
--   order_extra_work.minutes_by/at        who recorded it and when; minutes_stop_id the stop it was timed on
--   order_extra_work.charge_cents         rate x minutes to the nearest dollar (pricing.js extraWorkCents); NULL until
--                                         timed
--   order_extra_work.removed_at/by        REMOVE: the line leaves the order and the driver's stop; the row is kept
--
-- THE CHARGE JOINS THE CUSTOMER AMOUNT THE WAY AN ACCEPTED FEE DOES. orders.extra_work_cents is the timed charge (NULL
-- = none) and price-truth.mjs reads it: CUSTOMER AMOUNT = PRODUCT + ACCEPTED FEE + TIMED EXTRA WORK. It never goes into
-- amount_due_cents (the wood) or the long-distance fee column (the fee). When it is recorded, the order's collecting stop
-- (finalized_amount_cents, CORRECTION:extra-work once the stop is finished) and its revenue line move by the same
-- difference in the same batch, with an audit row and an economic_corrections row, so the day close-out, money by
-- driver, revenue and "still owed" read one figure. Money already received is never touched: a stop finished before
-- the charge was collected owes the rest.
--
-- (route-change-notice-1 holds 0115; this one is 0116.)

CREATE TABLE IF NOT EXISTS order_extra_work (
  id                   TEXT PRIMARY KEY,
  order_id             TEXT NOT NULL REFERENCES orders(id),
  description          TEXT NOT NULL,
  rate_cents_per_hour  INTEGER NOT NULL CHECK (rate_cents_per_hour > 0),
  estimate_minutes     INTEGER CHECK (estimate_minutes IS NULL OR estimate_minutes >= 0),
  minutes              INTEGER CHECK (minutes IS NULL OR minutes >= 0),
  minutes_source       TEXT CHECK (minutes_source IS NULL OR minutes_source IN ('TIMER', 'TYPED', 'OPERATOR')),
  minutes_by           TEXT,
  minutes_at           TEXT,
  minutes_stop_id      TEXT,
  charge_cents         INTEGER CHECK (charge_cents IS NULL OR charge_cents >= 0),
  created_at           TEXT NOT NULL,
  created_by           TEXT,
  updated_at           TEXT NOT NULL,
  updated_by           TEXT,
  removed_at           TEXT,
  removed_by           TEXT
);
-- One live line per order (a REMOVE keeps the row; a new line can follow it).
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_extra_work_live ON order_extra_work (order_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_order_extra_work_order ON order_extra_work (order_id, created_at);

-- The timed charge the customer owes on top of the product and an accepted fee. NULL = no extra work charged.
ALTER TABLE orders ADD COLUMN extra_work_cents INTEGER;
