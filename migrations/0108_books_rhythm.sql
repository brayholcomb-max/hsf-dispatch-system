-- 0108 — ADDITIVE: CLOSE THE BOOKS (books-rhythm-1, Operator 5.0H.132.0; owner 2026-10-22).
--
-- The owner closes the books every few days for a run of delivery days at once (e.g. Thu-Mon): money in, hours,
-- reviews, then one pay text per driver, the revenue rows for his "2026" sheet and one expense line per day, and
-- finally "I sent the money". Almost everything is already stored (day_closeout_drivers, the pay ledger, the review
-- matches, revenue_entries). This adds only what a person says that had nowhere to live:
--
--   day_closeout_drivers.gas_cents   gas money Bray gives a driver for a day (the distance fee stays with HSF; gas is
--                                    what he passes on when the driver asks). Paid with the pay, its own expense
--                                    category (GAS), never labor.
--   books_order_notes                a note on one delivered order for the revenue row's Details, e.g. "$20 fee not
--                                    charged (app error)". Text only; it changes no money.
--   books_pay_notes                  the last line of a driver's pay text ("Great job!"), per driver per closed range.
--   revenue_settlements              SETTLE AS AGREED: after delivery the owner agreed the customer owes a different
--                                    amount (a refund given, a fee re-figured). The revenue entry becomes ADJUSTED at the
--                                    agreed amount through the same status CORRECT BALANCE writes; this row keeps the
--                                    original charge, what had been received, the refund and the reason, so the
--                                    revenue row's Details can say it and nothing is lost.
--   books_payouts                    "I sent the money": one row per driver per close, with the method, the amount sent
--                                    and the days it covered. The pay ledger (employee_compensation_payments) is still
--                                    the authority for wages; this is the audit of the send itself, tips and gas included.
--                                    BY_HAND is the one-time backfill: days and review bonuses Bray had already paid by
--                                    hand before the app knew, recorded so nothing is paid twice.
--
-- A REVIEW BONUS IS PAID EXACTLY ONCE. driver_bonuses already has status EARNED | PAID and paid_at (0002): a bonus that
-- reaches the pay ledger is stamped with its pay record (compensation_id), and one paid outside it (a Google feed bonus
-- for a day already paid, or one Bray paid by hand) is marked PAID with paid_at. No new column is needed for that.
ALTER TABLE day_closeout_drivers ADD COLUMN gas_cents INTEGER;

CREATE TABLE IF NOT EXISTS books_order_notes (
  order_id     TEXT PRIMARY KEY REFERENCES orders(id),
  note         TEXT NOT NULL,
  updated_by   TEXT,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS books_pay_notes (
  driver_id    TEXT NOT NULL REFERENCES drivers(id),
  from_date    TEXT NOT NULL,
  to_date      TEXT NOT NULL,
  note         TEXT NOT NULL,
  updated_by   TEXT,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (driver_id, from_date, to_date)
);

CREATE TABLE IF NOT EXISTS revenue_settlements (
  id                      TEXT PRIMARY KEY,
  revenue_entry_id        TEXT NOT NULL REFERENCES revenue_entries(id),
  order_id                TEXT,
  kind                    TEXT NOT NULL CHECK (kind IN ('REFUND_GIVEN', 'FEE_REFIGURED', 'OTHER')),
  reason                  TEXT NOT NULL,
  original_amount_cents   INTEGER NOT NULL,
  received_before_cents   INTEGER NOT NULL,
  refund_cents            INTEGER NOT NULL DEFAULT 0,
  refund_method           TEXT,
  agreed_cents            INTEGER NOT NULL,
  status_before           TEXT,
  created_by              TEXT,
  created_at              TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_revenue_settlements_entry ON revenue_settlements (revenue_entry_id, created_at);

CREATE TABLE IF NOT EXISTS books_payouts (
  id            TEXT PRIMARY KEY,
  driver_id     TEXT NOT NULL REFERENCES drivers(id),
  from_date     TEXT NOT NULL,
  to_date       TEXT NOT NULL,
  dates_json    TEXT NOT NULL,
  method        TEXT NOT NULL CHECK (method IN ('VENMO', 'ZELLE')),
  kind          TEXT NOT NULL DEFAULT 'SENT' CHECK (kind IN ('SENT', 'BY_HAND')),   -- BY_HAND: paid before it was in the app
  amount_cents  INTEGER NOT NULL,
  wages_cents   INTEGER NOT NULL DEFAULT 0,
  tips_cents    INTEGER NOT NULL DEFAULT 0,
  gas_cents     INTEGER NOT NULL DEFAULT 0,
  pay_text      TEXT,
  paid_on       TEXT NOT NULL,
  created_by    TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_books_payouts_driver ON books_payouts (driver_id, to_date);
