-- OPTIONAL, OWNER-APPROVED, NOT A MIGRATION. Do not move this into migrations/.
--
-- Itemizes the driver payments that were recorded before migration 0092 existed: one PRE_ITEMIZED row in
-- employee_compensation_payments for every employee_compensation row that already has paid_cents > 0 and no payment row yet.
-- It is the INSERT ... SELECT that 0092 used to carry (split out in operator-release-b-2). Read
-- scripts/backfill-0092-pay-payments.README.md before running it.
--
-- NOT NEEDED FOR THE SOFTWARE TO BE CORRECT. Without it, such a record reads from paid_cents, and the first further payment
-- on it itemizes the earlier amount itself, in the same batch (functions/_lib/comp-payments.mjs, recordPayment). Running this
-- only makes history uniform ahead of time. It is idempotent: a record that has ANY payment row (including one the code wrote
-- by itself) is skipped, and the row ids are fixed ('cpay_pre_' || compensation id), so a second run writes nothing.
--
-- It writes rows into an append-only money table, and those rows cannot be edited or deleted afterwards (triggers), so take a
-- recovery point first and run the BEFORE queries.
--
--   BEFORE (read only, run these first and keep the answers):
--     SELECT COUNT(*) AS to_itemize, COALESCE(SUM(paid_cents), 0) AS cents FROM employee_compensation c
--      WHERE c.paid_cents IS NOT NULL AND c.paid_cents > 0
--        AND NOT EXISTS (SELECT 1 FROM employee_compensation_payments x WHERE x.compensation_id = c.id);
--
--   RUN:  wrangler d1 execute hsf-shared-data --remote --file scripts/backfill-0092-pay-payments.sql
--
--   AFTER (the two answers must match what BEFORE said, and the last query must return no rows):
--     SELECT COUNT(*) AS itemized, COALESCE(SUM(amount_cents), 0) AS cents FROM employee_compensation_payments WHERE source = 'PRE_ITEMIZED';
--     SELECT c.id, c.paid_cents, p.itemized FROM employee_compensation c
--       JOIN (SELECT compensation_id, SUM(amount_cents) AS itemized FROM employee_compensation_payments GROUP BY compensation_id) p
--         ON p.compensation_id = c.id WHERE c.paid_cents IS NOT NULL AND c.paid_cents <> p.itemized;

INSERT INTO employee_compensation_payments
  (id, compensation_id, driver_id, amount_cents, paid_at, method, note, write_key, source, entered_by, created_at)
SELECT 'cpay_pre_' || c.id, c.id, c.driver_id, c.paid_cents, c.paid_at, c.paid_method, c.paid_note, NULL,
       'PRE_ITEMIZED', COALESCE(c.verified_by, c.entered_by, 'SYSTEM'), COALESCE(c.updated_at, c.created_at)
  FROM employee_compensation c
 WHERE c.paid_cents IS NOT NULL AND c.paid_cents > 0
   AND NOT EXISTS (SELECT 1 FROM employee_compensation_payments x WHERE x.compensation_id = c.id);
