-- 0101 — REWRITES delivery_fee_quotes (DROPS the old table after copying every row): A DELIVERED ORDER'S FEE TEXT IS NEVER "UNANSWERED" (operator-release-b-3, Operator 5.0H.120.7; coordinator 2026-10-12, from the
-- production sentinel's first run).
--
-- When a delivered order's long-distance fee is settled without an answer (auto-settled at delivery, or waived by hand like David P. on
-- 10/12), the fee text that was sent has no honest outcome among the old six: NO_RESPONSE says a customer was asked and stayed silent
-- (nobody was asked to pay anything once the wood was delivered), DECLINED_* are decisions about the fee, CANCELLED_OTHER is a cancellation.
-- So one new value, DELIVERED_BEFORE_ANSWER, closes the row. It is NOT a decision about the fee: the economics view reports it on its own
-- line and never counts it as a decline, a no-response or a lost sale.
--
-- SQLite cannot change a CHECK in place, so the table is rebuilt: same columns, same rows, same indexes, one more allowed value.
-- Nothing references delivery_fee_quotes, so nothing else is touched.
ALTER TABLE delivery_fee_quotes RENAME TO delivery_fee_quotes_old;
CREATE TABLE delivery_fee_quotes (
  id                          TEXT PRIMARY KEY,
  order_id                    TEXT NOT NULL,
  customer_id                 TEXT,                 -- joinable history; never an input to a price
  distance_quote_id           TEXT,                 -- the order_distance_quotes row this answers

  quoted_at                   TEXT NOT NULL,        -- the moment "I SENT IT" was pressed
  quoted_by                   TEXT,

  -- WHAT THE RECOMMENDATION USED (operational facts only).
  one_way_minutes             REAL,
  road_miles                  REAL,
  package                     TEXT,
  quantity                    INTEGER,
  order_je                    REAL,                 -- junior-equivalents of the whole order
  computed_trips              INTEGER,              -- ceil(je / trip capacity), by the policy
  expected_trips              INTEGER,              -- what was quoted (the operator may change it)
  subtotal_cents              INTEGER,              -- the wood, before any fee
  wood_cost_cents             INTEGER,              -- configured wood cost at the time (default 0)
  estimated_cost_cents        INTEGER,              -- estimated incremental driver cost, an ESTIMATE
  policy_version              INTEGER,

  -- WHAT WAS RECOMMENDED AND WHAT WAS QUOTED.
  recommended_fee_cents       INTEGER NOT NULL,
  quoted_fee_cents            INTEGER NOT NULL,
  approved_by                 TEXT,
  overridden                  INTEGER NOT NULL DEFAULT 0,   -- 1 when quoted differs from recommended, or trips changed
  override_reason             TEXT,

  -- WHAT THE CUSTOMER DID. All null while waiting.
  outcome                     TEXT,
  outcome_at                  TEXT,
  outcome_by                  TEXT,

  -- STACK or DUMP, from the order's own service field. No dump pricing exists; this is evidence.
  service_mode                TEXT,

  -- ROOM FOR LATER, unused now: what the trip adds to the day, and what it displaced.
  incremental_route_minutes   REAL,
  capacity_displaced_cents    INTEGER,

  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CHECK (outcome IS NULL OR outcome IN ('ACCEPTED', 'DECLINED_FEE', 'DECLINED_TOTAL',
                                        'DECLINED_OTHER', 'NO_RESPONSE', 'CANCELLED_OTHER', 'DELIVERED_BEFORE_ANSWER')),
  CHECK (service_mode IS NULL OR service_mode IN ('STACK', 'DUMP')),
  CHECK (overridden IN (0, 1))
);

INSERT INTO delivery_fee_quotes (id, order_id, customer_id, distance_quote_id, quoted_at, quoted_by, one_way_minutes, road_miles, package, quantity, order_je, computed_trips, expected_trips, subtotal_cents, wood_cost_cents, estimated_cost_cents, policy_version, recommended_fee_cents, quoted_fee_cents, approved_by, overridden, override_reason, outcome, outcome_at, outcome_by, service_mode, incremental_route_minutes, capacity_displaced_cents)
  SELECT id, order_id, customer_id, distance_quote_id, quoted_at, quoted_by, one_way_minutes, road_miles, package, quantity, order_je, computed_trips, expected_trips, subtotal_cents, wood_cost_cents, estimated_cost_cents, policy_version, recommended_fee_cents, quoted_fee_cents, approved_by, overridden, override_reason, outcome, outcome_at, outcome_by, service_mode, incremental_route_minutes, capacity_displaced_cents FROM delivery_fee_quotes_old;

DROP TABLE delivery_fee_quotes_old;

CREATE INDEX IF NOT EXISTS idx_dfq_order ON delivery_fee_quotes (order_id, quoted_at);
CREATE INDEX IF NOT EXISTS idx_dfq_open ON delivery_fee_quotes (quoted_at) WHERE outcome IS NULL;
