-- 0099 — THE DAY CLOSE-OUT (operator-release-b-3, Operator 5.0H.120.4; owner 2026-10-12).
--
-- ADDITIVE. Three new tables, one unique index on `expenses`, one nullable column. No row is rewritten,
-- no existing constraint is loosened, and nothing a suite writes today becomes illegal.
--
-- WHAT THIS IS FOR. The owner paid his drivers for 10/10 and 10/11 out of a chat: "notice how I needed that
-- specific information from you to pay the guys. That's how I want the payment feature to be on the app."
-- The close-out is ONE screen per delivery day (Customers, Cash, Drivers, Reviews, Close) built from the
-- facts HSF already holds; what it could not hold before is what a PERSON says on that day:
--
--   driver_cash_handovers   "Silas handed me $300". Lyle's one tap (or Bray's entry) when a driver is back.
--                           One live row per driver and day; DIFFERENT AMOUNT supersedes it, never edits it.
--   day_closeout_drivers    the two hours facts a person owns: the barn time Bray TOLD the driver when he
--                           edits it (otherwise the sent group text / approved plan is read as before), and the
--                           OFFICIAL END Bray confirmed (the driver's finish tap) or changed. Also whether the
--                           tip money HSF held for the driver has been sent on.
--   day_closeouts           the day closed out: the one expense line, kept as text, and who closed it.
--
-- EXPENSES. Closing a day writes HSF's OWN record of what the day cost, one row per category per day, source
-- DAY_CLOSEOUT. The unique index is what makes writing it twice impossible rather than unlikely. Tips never
-- go in. dayMoney() leaves these rows out of "recorded expenses" (the same labor is already counted from the
-- pay ledger; counting it from both would double the day's cost).
--
-- REVIEWS. A review the owner pastes from Google that nobody could match stays open in "Couldn't match, review
-- later". `deferred_at` is Bray saying "later" on one of them: it stays on the list and stops blocking the close.

CREATE TABLE IF NOT EXISTS driver_cash_handovers (
  id             TEXT PRIMARY KEY,
  delivery_date  TEXT NOT NULL,
  driver_id      TEXT NOT NULL REFERENCES drivers(id),
  amount_cents   INTEGER NOT NULL CHECK (amount_cents >= 0),
  expected_cents INTEGER,                    -- what the screen expected back when it was recorded (evidence)
  source         TEXT NOT NULL CHECK (source IN ('LYLE_TAP', 'BRAY_ENTRY')),
  entered_by     TEXT NOT NULL,
  note           TEXT,
  write_key      TEXT,
  status         TEXT NOT NULL DEFAULT 'RECORDED' CHECK (status IN ('RECORDED', 'SUPERSEDED')),
  supersedes_id  TEXT,
  created_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_handover_live
  ON driver_cash_handovers (delivery_date, driver_id) WHERE status = 'RECORDED';
CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_handover_key
  ON driver_cash_handovers (write_key) WHERE write_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS day_closeout_drivers (
  delivery_date      TEXT NOT NULL,
  driver_id          TEXT NOT NULL REFERENCES drivers(id),
  told_start_at      TEXT,                   -- ISO instant Bray set; NULL = read the sent text / plan
  official_end_at    TEXT,                   -- ISO instant: the end Bray confirmed or changed
  end_basis          TEXT CHECK (end_basis IS NULL OR end_basis IN ('CONFIRMED_PROPOSED', 'CHANGED')),
  end_proposed_at    TEXT,                   -- what the app proposed when he answered (kept as evidence)
  end_confirmed_by   TEXT,
  end_confirmed_at   TEXT,
  tip_paid_cents     INTEGER,                -- tip money HSF held, sent on with the pay text
  tip_paid_at        TEXT,
  tip_paid_method    TEXT,
  updated_at         TEXT NOT NULL,
  PRIMARY KEY (delivery_date, driver_id)
);

CREATE TABLE IF NOT EXISTS day_closeouts (
  delivery_date  TEXT PRIMARY KEY,
  closed_at      TEXT NOT NULL,
  closed_by      TEXT NOT NULL,
  expense_line   TEXT NOT NULL,
  summary_json   TEXT NOT NULL
);

-- One row per category per day, source DAY_CLOSEOUT (a retry updates the amount, never adds a second row).
CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_day_closeout
  ON expenses (business_date, category)
  WHERE source = 'DAY_CLOSEOUT' AND status <> 'VOID' AND data_mode = 'PRODUCTION';

ALTER TABLE review_matches ADD COLUMN deferred_at TEXT;
