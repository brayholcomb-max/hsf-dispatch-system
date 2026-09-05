-- ---------------------------------------------------------------------------
-- AN ADDRESS THAT COSTS MORE TO REACH THAN IT PAYS (5.0H.58, Phase 6)
--
-- NOT DESTRUCTIVE. Two nullable columns and one new table. No row is deleted,
-- no column is rewritten, nothing that is legal today becomes illegal. Every
-- existing order reads as LOCAL, which is what they have always been treated
-- as, so nothing about a Saturday already planned changes.
--
-- WHAT THIS IS FOR. HSF prices firewood, not driving. A Freshman eight minutes
-- from the barn and a Freshman fifty-five minutes away are the same price and
-- nothing like the same job — the second is nearly two hours of a driver's
-- Saturday, there and back, before any wood is moved. Nobody noticed until the
-- day was planned and the route was impossible, and by then the customer had
-- been given a price.
--
-- THE FEE IS STORED SEPARATELY FROM THE PRODUCT REVENUE, and that is the point
-- of a table rather than one more column on `orders`:
--
--   * the money screens, the mirror export and the 2026 revenue reconciliation
--     all read wood as wood. A delivery fee folded into `amount_due_cents`
--     would quietly inflate what HSF believes it sells wood for, and every
--     average built on that would be wrong for ever after.
--
--   * a quote has a VERSION. The address changes, the road changes, the
--     standards change — and the figure a customer agreed to in October is a
--     fact about October, not a number to be recomputed later. Each recompute
--     writes a new row; the newest is current, and the one that was accepted
--     stays exactly as it was accepted.
--
--   * ACCEPTANCE IS EVIDENCE, not a flag. Who recorded it, when, and in what
--     words. "The customer said yes" with nobody's name on it is not something
--     to charge somebody money on.
--
-- WHAT THIS DELIBERATELY DOES NOT DO: change a price by itself. Every row here
-- is a proposal until a person records an answer. An order sitting in
-- AWAITING_DISTANCE_FEE_APPROVAL is not refused and not cancelled — it is
-- waiting on one conversation, and until that happens HSF does not promise it
-- and does not finally plan it.
-- ---------------------------------------------------------------------------

-- 1. Where the order stands on the question, and what it was measured at.
--
--    LOCAL                           inside the normal area; nothing to decide
--    AWAITING_DISTANCE_FEE_APPROVAL  a fee is proposed and nobody has answered
--    FEE_ACCEPTED                    the customer said yes
--    FEE_WAIVED                      Harlan decided not to charge it, with a reason
--    MANUAL_QUOTE_REQUIRED           too far for a formula to be honest about
--    NEEDS_REVIEW                    the map works and could not route THIS address
--    UNCHECKED                       the map is off; nobody has been able to look
--
--  THE LAST TWO ARE NOT THE SAME, and the difference is worth a state of its
--  own. NEEDS_REVIEW is a fact about the address: a map that cannot find it is
--  a warning that a driver may not find it either, and it stops the day.
--  UNCHECKED is a fact about HSF's tooling, and it stops nothing — a Saturday
--  must go out whether or not a Google key is working. Neither ever reads as
--  LOCAL and neither carries a fee, so the failure this feature exists to
--  prevent, a long address treated as a short one by default, is prevented in
--  both.
--
--  NULL means the same as LOCAL and is what every existing row holds. It is
--  left nullable on purpose: backfilling 261 orders to a value the road has
--  never been asked about would be inventing evidence.
ALTER TABLE orders ADD COLUMN distance_state TEXT;

--  The accepted or waived figure, in cents, and NEVER part of amount_due_cents.
--  Null until somebody answers.
ALTER TABLE orders ADD COLUMN distance_fee_cents INTEGER;

-- 2. Every quote ever made for an order, newest last.
CREATE TABLE IF NOT EXISTS order_distance_quotes (
  id                  TEXT PRIMARY KEY,
  order_id            TEXT NOT NULL,

  -- Monotonic per order. Version 1 is the first time the address was measured.
  quote_version       INTEGER NOT NULL,

  -- WHAT THE ROAD SAID, one way, from real road data. Never a straight line:
  -- a crow flies over Lake Lanier and a truck drives round it.
  address_measured    TEXT NOT NULL,
  road_minutes        REAL,
  road_miles          REAL,
  road_basis          TEXT,            -- REAL_ROAD_DATA, or why it is missing

  -- THE ARITHMETIC, kept so the figure can be checked years later rather than
  -- believed. Every one of these is derivable from the two numbers above and
  -- the constants of the day — which is exactly why the constants of the day
  -- are worth storing with it.
  excess_minutes      REAL,
  excess_miles        REAL,
  labour_cents        INTEGER,
  mileage_cents       INTEGER,
  cost_cents          INTEGER,
  overhead_multiplier REAL,
  proposed_fee_cents  INTEGER,

  -- The wood, at the moment of the quote, so the total that was quoted can be
  -- reconstructed even if the order is edited afterwards.
  subtotal_cents      INTEGER,

  state               TEXT NOT NULL,
  created_at          TEXT NOT NULL,

  -- HOW IT WAS ANSWERED. All null while it is waiting.
  --   ACCEPTED  the customer agreed to the figure as proposed
  --   EDITED    Harlan charged a different figure
  --   WAIVED    Harlan decided not to charge it
  answered_as         TEXT,
  answered_fee_cents  INTEGER,
  answered_by         TEXT,
  answered_at         TEXT,
  -- The evidence: what the customer said, or why it was waived. Required by
  -- the endpoint for WAIVED and EDITED, because a figure nobody can explain
  -- later is a figure nobody should have charged.
  answered_note       TEXT,

  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CHECK (state IN ('LOCAL', 'AWAITING_DISTANCE_FEE_APPROVAL', 'FEE_ACCEPTED',
                   'FEE_WAIVED', 'MANUAL_QUOTE_REQUIRED', 'NEEDS_REVIEW',
                   'UNCHECKED')),
  CHECK (answered_as IS NULL OR answered_as IN ('ACCEPTED', 'EDITED', 'WAIVED'))
);

-- One version number per order. A recompute that raced another recompute must
-- not produce two version 3s.
CREATE UNIQUE INDEX IF NOT EXISTS idx_distance_quote_version
  ON order_distance_quotes (order_id, quote_version);

CREATE INDEX IF NOT EXISTS idx_distance_quote_open
  ON order_distance_quotes (state, created_at)
  WHERE answered_at IS NULL;
