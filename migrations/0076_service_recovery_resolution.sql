-- 0076  A MAKE-GOOD THAT WAS DELIVERED IS FINISHED (CL1, 2026-09-22)
--
-- `service_recovery.status` has allowed FULFILLED since 0059 and nothing in the codebase has ever
-- written it. `fulfilled_at` was declared in the same migration and has never held a value. So a
-- make-up delivery that actually happened stayed SCHEDULED for ever, and SCHEDULED counts as owed:
-- it blocks that customer's next-day follow-up (OPEN_SERVICE_ISSUE), blocks their review ask, and
-- keeps a CUSTOMER_ISSUE event open. The only exit was CANCEL, which asserts HSF no longer owes the
-- delivery — a false statement about a delivery that was made.
--
-- Production has exactly one of these: a case opened 2026-09-09 whose make-good order is COMPLETED
-- and whose stop is COMPLETE, still reading SCHEDULED today.
--
-- Two columns, because "it is finished" and "how it finished" are different facts:
--   resolution   what actually settled it, in the owner's words, from a small fixed set
--   resolved_by  who said so — a person, or the system when the delivery itself is the evidence
--
-- Nothing is backfilled. The delivered make-good above is closed by the derivation at run time,
-- which records SYSTEM:MAKE_GOOD_DELIVERED against evidence that is already in the database; a
-- migration inventing a resolution for it would be inventing a human decision.
ALTER TABLE service_recovery ADD COLUMN resolution TEXT;
ALTER TABLE service_recovery ADD COLUMN resolved_by TEXT;

-- The open-case reads run on every TODAY load.
CREATE INDEX IF NOT EXISTS idx_recovery_open
  ON service_recovery (data_mode, status, created_at);
