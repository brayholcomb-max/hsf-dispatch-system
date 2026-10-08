-- 0093 — DELIVERY IS INCLUDED THROUGH 45 MINUTES; A LONG-DISTANCE FEE IS A QUOTE WITH AN OUTCOME.
--
-- NOT DESTRUCTIVE. One new table and four nullable columns on the existing quote store. No row is
-- rewritten, nothing that is legal today becomes illegal, no fee already agreed moves.
--
-- WHAT THIS IS FOR. The old fee (0052) was a formula for what a long drive costs HSF. The owner's
-- rule (2026-10-08) is a different question: delivery is included in every product through 45 road
-- minutes one way, and past that a fee is a PRICE, set to maximise expected contribution profit by
-- balancing the fee against the sales it loses. A price can only be learned from what customers said
-- to it. So every fee quote that is actually sent is recorded here, with the operational facts the
-- recommendation used and, later, what the customer did.
--
-- NEVER A SECOND FEE SYSTEM. The fee a customer agrees to is still order_distance_quotes.answered_*
-- and orders.distance_fee_cents (0052); it still flows to the order total, the plan, the Driver
-- amount due, Money and the books exactly once, by convergeChargeExpectation. This table is the
-- record of the conversation (what was asked, what was answered), not a place money is kept.
--
-- OPERATIONAL INPUTS ONLY. Nothing here holds a customer attribute the price could depend on: the
-- recommendation reads minutes, miles, package, quantity and the policy. customer_id is stored so a
-- quote can be joined to history; it is never an input.
--
-- THE OUTCOME IS WRITTEN ONCE. A later change of mind is an audit_log row, not an edit, so the
-- learning view never rewrites its own evidence. NO_RESPONSE is recorded as exactly that and is
-- never counted as a fee that lost the sale.

CREATE TABLE IF NOT EXISTS delivery_fee_quotes (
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
                                        'DECLINED_OTHER', 'NO_RESPONSE', 'CANCELLED_OTHER')),
  CHECK (service_mode IS NULL OR service_mode IN ('STACK', 'DUMP')),
  CHECK (overridden IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_dfq_order ON delivery_fee_quotes (order_id, quoted_at);
CREATE INDEX IF NOT EXISTS idx_dfq_open ON delivery_fee_quotes (quoted_at) WHERE outcome IS NULL;

-- WHAT THE POLICY WAS WHEN THE ADDRESS WAS MEASURED. Changing the policy never re-prices an order
-- that was already measured: the quote keeps the policy it was made under, and its working is
-- rebuilt from this snapshot, not from today's settings.
ALTER TABLE order_distance_quotes ADD COLUMN policy_version INTEGER;
ALTER TABLE order_distance_quotes ADD COLUMN policy_json TEXT;
ALTER TABLE order_distance_quotes ADD COLUMN expected_trips INTEGER;
ALTER TABLE order_distance_quotes ADD COLUMN order_je REAL;
