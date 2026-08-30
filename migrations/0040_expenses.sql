/* Pass 5.0H.33 — what HSF spent.

   HSF has always known what it earned and never what it cost. The 2025 expense
   record lives in a free-text column of a spreadsheet — "$23.02 (rebuilding
   broken fence), $80 (labor), $89.17 (gas)…" — which is a record, but not one
   anything can add up.

   TWO FIELDS. Amount and description. Nothing else is required, because
   everything else is a reason not to bother: a category dropdown, a vendor, a
   payment method and a receipt turn "chainsaw gas, $46.72" into a form, and a
   form on a Saturday evening does not get filled in. Category can come later,
   from data that actually exists.

   NO HARD DELETE. A wrong expense is corrected or voided, and both keep what
   was there before. Money that quietly disappears is how a set of books stops
   being trustworthy. */

CREATE TABLE IF NOT EXISTS expenses (
  id             TEXT PRIMARY KEY,
  amount_cents   INTEGER NOT NULL,
  description    TEXT NOT NULL,
  occurred_at    TEXT NOT NULL,
  /* OPERATOR for anything Harlan types; other sources may follow. */
  source         TEXT NOT NULL DEFAULT 'OPERATOR',
  status         TEXT NOT NULL DEFAULT 'RECORDED',   -- RECORDED | CORRECTED | VOID
  void_reason    TEXT,
  /* The figures as first entered, kept even after a correction. */
  original_amount_cents INTEGER,
  original_description  TEXT,
  correction_reason     TEXT,
  data_mode      TEXT NOT NULL DEFAULT 'PRODUCTION',
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_expenses_occurred ON expenses (occurred_at);
CREATE INDEX IF NOT EXISTS idx_expenses_status ON expenses (status);

/* An expense is money leaving. Zero is not an expense and a negative one is a
   refund wearing a disguise — both mean somebody typed the wrong thing, and
   the database says so rather than storing it. */
DROP TRIGGER IF EXISTS trg_expense_amount_positive;
CREATE TRIGGER trg_expense_amount_positive
BEFORE INSERT ON expenses FOR EACH ROW
WHEN NEW.amount_cents <= 0
BEGIN
  SELECT RAISE(ABORT, 'an expense has to be a positive amount');
END;

DROP TRIGGER IF EXISTS trg_expense_needs_description;
CREATE TRIGGER trg_expense_needs_description
BEFORE INSERT ON expenses FOR EACH ROW
WHEN NEW.description IS NULL OR TRIM(NEW.description) = ''
BEGIN
  SELECT RAISE(ABORT, 'an expense needs a description — "$46.72" on its own means nothing in March');
END;
