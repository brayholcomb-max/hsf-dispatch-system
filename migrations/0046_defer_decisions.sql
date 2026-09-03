-- 0046 — WHEN SATURDAY WILL NOT FIT, WHAT HAPPENED AND WHO DECIDED IT.
--
-- Most Saturdays every customer fits and nothing here is ever written. But some
-- Saturday there will be more wood ordered than the trucks and the promised
-- windows can cover, somebody will be told "next week", and a year later
-- nobody will remember why it was them.
--
-- THE CUSTOMER IS NOT CANCELLED.
--
-- This is the whole point of storing it this way. A deferred order stays a
-- real, open order: same status, same price, same customer. Nothing is
-- archived, deleted, voided or marked delivered. The only thing that has
-- happened is that HSF has not yet agreed a new date with them, and that is a
-- fact about the CONVERSATION, not about the order.
--
-- So the deferral is recorded beside the order rather than inside its status.
-- Putting it in order_status would have meant inventing a DEFERRED state that
-- every screen, every report and every money query would then have to know
-- about — and the first one that forgot would quietly stop counting a customer
-- who is still owed a delivery.
--
-- WHY THE REASONING IS KEPT, NOT JUST THE OUTCOME.
--
-- "We moved the Hendersons" is not reviewable. "We moved the Hendersons because
-- serving them needed a second driver for two hours, while the other twelve all
-- had promised times" is. The second one can be argued with, and being able to
-- argue with it is what stops a policy drifting into an accident.
--
-- Deliberately NOT shown on TODAY. Harlan is asked one question when the day is
-- short and never has to look at this again; it exists to be exported.

CREATE TABLE IF NOT EXISTS defer_decisions (
  id                 TEXT PRIMARY KEY,
  delivery_date      TEXT NOT NULL,
  -- Which policy produced this. Bumped when the tiers or their order change, so
  -- an old decision is never re-read as though today's rules made it.
  policy_revision    INTEGER NOT NULL DEFAULT 1,

  -- The whole day as it stood, so the decision can be re-examined against what
  -- was actually known at the time rather than against today's data.
  orders_considered  INTEGER NOT NULL,
  judgements_json    TEXT NOT NULL,     -- per order: tier, reasons, revenue

  -- What the software recommended.
  recommended_served_json   TEXT NOT NULL,
  recommended_deferred_json TEXT NOT NULL,
  economics_json     TEXT,              -- revenue served/deferred, paid minutes, labour
  alternatives_json  TEXT,              -- shown only when the choice was close
  headline           TEXT,
  why                TEXT,

  -- What the person actually did. NULL until they decide, so an abandoned
  -- screen leaves an unanswered question rather than a fabricated answer.
  chosen_deferred_json TEXT,
  decided_by         TEXT,
  decided_at         TEXT,
  -- Set when the owner picked somebody other than the recommendation. The
  -- disagreement is the interesting row, so it is a column and not a note.
  owner_overrode     INTEGER NOT NULL DEFAULT 0,
  override_reason    TEXT,

  created_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_defer_decisions_date
  ON defer_decisions (delivery_date, created_at DESC);

-- Query: demand pressure over time — how often HSF could not serve what it
-- sold. Persistent inability to meet demand is commercially useful evidence
-- about pricing and about buying more wood, and it is only evidence if somebody
-- wrote it down as it happened.
CREATE INDEX IF NOT EXISTS idx_defer_decisions_decided
  ON defer_decisions (decided_at);

-- ---------------------------------------------------------------------------
-- The order side. Three facts, all of them about the conversation with the
-- customer rather than about the order itself.
-- ---------------------------------------------------------------------------

-- The date this order was moved OFF. Non-null means "we could not fit them on
-- that Saturday", which is exactly the number the demand-pressure export needs.
ALTER TABLE orders ADD COLUMN deferred_from_date TEXT;

-- When it happened, and which decision it came from.
ALTER TABLE orders ADD COLUMN deferred_at TEXT;
ALTER TABLE orders ADD COLUMN defer_decision_id TEXT;

-- Query: who is waiting for a new date.
CREATE INDEX IF NOT EXISTS idx_orders_deferred
  ON orders (deferred_from_date, deferred_at);

-- ---------------------------------------------------------------------------
-- A deferred customer is still owed a delivery, and forgetting that is the
-- failure this whole design is arranged against. An order that has been moved
-- off a date must either have a new date or be visibly waiting for one — never
-- silently nowhere.
--
-- Enforced as a trigger rather than trusted to the endpoint, because "the code
-- always sets both" is exactly the kind of promise that survives right up until
-- the second code path.
-- ---------------------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS deferred_order_is_not_lost
BEFORE UPDATE OF deferred_from_date ON orders
WHEN NEW.deferred_from_date IS NOT NULL
 AND NEW.archived_at IS NULL
 AND NEW.order_status IN ('CANCELED', 'VOID')
BEGIN
  SELECT RAISE(ABORT,
    'A customer who could not be fitted in is not a cancelled customer. Move the date or record a real cancellation, but not both.');
END;

-- ---------------------------------------------------------------------------
-- The durable note.
-- ---------------------------------------------------------------------------
INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
                       before_json, after_json, created_at)
VALUES ('aud_mig0046_defer_policy', 'SYSTEM', 'migration-0046',
        'OVER_SUBSCRIBED_DAY_POLICY', 'orders', NULL,
        '{"who_moves":"whichever customer the solver happened to place last","recorded":"nothing","customer_state":"an order that silently did not appear on any route"}',
        '{"who_moves":"decided by _lib/priority.mjs: promises first, then stated urgency, then set economics, then relationship, then first-come — compared in that order so revenue cannot outbid a promise","recorded":"defer_decisions, including what was recommended and what the owner actually chose","customer_state":"a real open order with deferred_from_date set; never cancelled, archived or marked delivered"}',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
