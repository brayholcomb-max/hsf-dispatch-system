# Optional backfill for migration 0092 (driver payments)

**What it is.** `scripts/backfill-0092-pay-payments.sql` writes one `PRE_ITEMIZED` row into `employee_compensation_payments` for every
pay record that was marked paid before migration 0092 (`paid_cents > 0`, no payment row). It copies the amount, date, method and note
already on the record. It changes nothing else: `employee_compensation` is not touched, no amount changes, nothing is sent.

**Why it is not a migration.** It writes money rows into an append-only table (no edit, no delete afterwards). That needs the owner's
yes, and it is not needed for the software to be right. Migration 0092 is schema only.

**What happens without it.** A record paid before 0092 reads from `paid_cents` as it always did (PAID, or PART PAID with the balance).
The first further payment recorded on it writes the earlier amount as the same `PRE_ITEMIZED` row, then the new payment, in one
batch (`recordPayment` in `functions/_lib/comp-payments.mjs`). Pay-readiness, people-to-pay and the day pay line read `paid_cents`,
so they do not move either way.

**Safe to run twice.** A record with any payment row is skipped. Row ids are `cpay_pre_<compensation id>`.

**How to run and verify** (never against production without the owner's yes):

1. Recovery point first (`scripts/d1-recovery-point.sh`).
2. Run the BEFORE query in the script header. Keep the count and cents.
3. `wrangler d1 execute hsf-shared-data --remote --file scripts/backfill-0092-pay-payments.sql`
4. Run the AFTER queries in the script header: the `PRE_ITEMIZED` count and cents equal what BEFORE said, and the mismatch query
   returns no rows.
5. Open BACK OFFICE, people to pay: nobody's owed, paid or part-paid figure has moved.

Tests: `tests/backend/data-repair.test.mjs` (cases 17 and 17b) run this exact file against the real schema.
