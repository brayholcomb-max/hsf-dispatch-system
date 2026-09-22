-- 0075  CASH THAT REACHED HSF IS NOT CASH IN THE BANK (MB1, 2026-09-22)
--
-- The custody ledger followed HSF cash from the customer to the driver and stopped the moment
-- the business recorded it received: the OPEN row was SETTLED and the money left the record.
-- So HSF could answer "who owes us cash" and could not answer "how much cash is sitting in the
-- house". The owner asked for that second answer, and for nothing more than that — this is not
-- bank reconciliation. There is no bank account here, no statement, no matching.
--
-- The trail is the same ledger, one link longer:
--
--   DRIVER   OPEN      cash a delivery says was collected and nobody has counted in
--   DRIVER   SETTLED   the business has it  ->  and a new OWNER OPEN row carries it forward
--   OWNER    OPEN      cash in the house, waiting to be deposited
--   OWNER    SETTLED   deposited: deposited_at, and whatever reference the owner wrote down
--
-- Both columns are nullable and nothing is backfilled: rows settled before today were never
-- carried forward, and inventing a deposit date for them would be inventing a fact.
ALTER TABLE cash_custody ADD COLUMN deposited_at TEXT;
ALTER TABLE cash_custody ADD COLUMN deposit_reference TEXT;

-- The deposit queue is read by date and by who holds the money, on every money screen.
CREATE INDEX IF NOT EXISTS idx_custody_holder
  ON cash_custody (held_by_kind, status, created_at);

-- A BONUS CAN ONLY BE PAID ONCE, AND HSF HAS TO BE ABLE TO SHOW WHERE (MB1)
--
-- `driver_bonuses` recorded that $5 was earned and the pay ledger hard-coded bonus_cents = 0, so
-- the two systems never met: a bonus could be earned forever and never reach a pay packet, or be
-- typed into one by hand with nothing to say it had been. This column is the link — the
-- compensation row a bonus was paid in — and it is what makes "already in a pay packet"
-- answerable rather than remembered.
ALTER TABLE driver_bonuses ADD COLUMN compensation_id TEXT;

CREATE INDEX IF NOT EXISTS idx_bonus_unpaid
  ON driver_bonuses (driver_id, status) WHERE compensation_id IS NULL;
