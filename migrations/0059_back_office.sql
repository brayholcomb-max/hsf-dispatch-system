/* 5.0H.72 — THE BACK OFFICE.
 *
 * The owner drew a line this pass. Lyle runs the customer and delivery side.
 * Bray owns expense tracking, employee pay, payment reconciliation and HSF
 * maintenance. HSF's job is to do the arithmetic and the matching so that
 * neither of them retypes a fact the system already holds.
 *
 * AND THE APP WILL NOT ALWAYS BE USED. Deliveries happen off-app, cash changes
 * hands without a flow, shifts are never started, expenses are remembered on
 * Sunday. Every table below therefore records HOW it learned each fact, and
 * refuses to let a manual record impersonate an observed one.
 *
 * NOTHING HERE IS A SECOND REVENUE SYSTEM. `revenue_entries` remains the money
 * authority and is untouched. These tables record the things it never held:
 * who worked, what they are owed, whether they were paid, who is physically
 * holding cash, and what HSF still owes a customer in wood.
 */

/* ------------------------------------------------------------------ RATE
   THE SETTLED DRIVER RATE HAD NO AUTHORITY. $16.00/hour was written as the
   integer 1600 in six separate files — the optimizer's adapter, the committed
   plan, long distance, oversubscription — and a raise would have had to find
   all six. It is a business standard, so it belongs with the other business
   standards, versioned the same way prices are. */
ALTER TABLE standards_revisions ADD COLUMN driver_hourly_cents INTEGER NOT NULL DEFAULT 1600;

/* ------------------------------------------------------- WHO WORKED, WHEN
   A record that somebody worked. NOT a route: a route is a plan HSF made, and
   a work record is a fact about a person's day, which may have happened with
   no route at all.

   `source` is the whole point of the table:
     APP_DERIVED      — built from a day HSF actually watched close.
     MANUAL_CONFIRMED — Bray was told, afterwards, and typed it in.
     CORRECTION       — supersedes an earlier record, which is kept.

   start_at / end_at are NULLABLE ON PURPOSE. "Conrad worked six and a half
   hours" is a complete and useful fact. Inventing 8:00 to 2:30 to store it
   would be inventing a timeline nobody observed. */
CREATE TABLE IF NOT EXISTS employee_work (
  id                TEXT PRIMARY KEY,
  driver_id         TEXT NOT NULL REFERENCES drivers(id),
  work_date         TEXT NOT NULL,            -- YYYY-MM-DD business date
  work_type         TEXT NOT NULL DEFAULT 'DELIVERY_DRIVER',
  start_at          TEXT,                     -- NULL when only a duration is known
  end_at            TEXT,
  minutes           INTEGER NOT NULL CHECK (minutes >= 0),
  source            TEXT NOT NULL CHECK (source IN
                      ('APP_DERIVED','MANUAL_CONFIRMED','CORRECTION')),
  /* Which closed day this came from, when it came from one. */
  route_id          TEXT REFERENCES routes(id) ON DELETE SET NULL,
  day_close_id      TEXT,
  /* OBSERVED when HSF watched the clock — STATED when a person reported it. */
  evidence          TEXT NOT NULL DEFAULT 'STATED'
                      CHECK (evidence IN ('OBSERVED','STATED','ESTIMATED')),
  status            TEXT NOT NULL DEFAULT 'RECORDED'
                      CHECK (status IN ('RECORDED','SUPERSEDED','VOID')),
  supersedes_id     TEXT REFERENCES employee_work(id) ON DELETE SET NULL,
  void_reason       TEXT,
  notes             TEXT,
  data_mode         TEXT NOT NULL DEFAULT 'PRODUCTION',
  entered_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_work_driver_date ON employee_work (driver_id, work_date);
/* ONE APP-DERIVED RECORD PER PERSON PER DAY. A day that closes twice must not
   pay somebody twice, and the derivation is idempotent because of this line
   rather than because of care taken at every call site. Manual records are
   deliberately NOT constrained here — a person can genuinely work a morning
   and an evening — and the duplicate DETECTOR, not the database, is what
   raises an app record and a manual record for the same day. */
CREATE UNIQUE INDEX IF NOT EXISTS uniq_work_app_derived
  ON employee_work (driver_id, work_date)
  WHERE source = 'APP_DERIVED' AND status = 'RECORDED' AND data_mode = 'PRODUCTION';

/* -------------------------------------------------- WHAT THEY ARE OWED, PAID
   OWED IS A CALCULATION. PAID IS A FACT ABOUT THE WORLD.

   They are separate columns because they are separate kinds of statement, and
   the app may only ever compute the first. A payment that happened on Venmo on
   a Sunday evening is something a person tells HSF — HSF never concludes it. */
CREATE TABLE IF NOT EXISTS employee_compensation (
  id                TEXT PRIMARY KEY,
  driver_id         TEXT NOT NULL REFERENCES drivers(id),
  work_id           TEXT REFERENCES employee_work(id) ON DELETE SET NULL,
  work_date         TEXT NOT NULL,
  pay_period_ref    TEXT,
  minutes           INTEGER NOT NULL DEFAULT 0,
  hourly_cents      INTEGER NOT NULL,         -- the rate ACTUALLY used, stored
  base_cents        INTEGER NOT NULL DEFAULT 0,
  bonus_cents       INTEGER NOT NULL DEFAULT 0,
  bonus_reason      TEXT,
  adjustment_cents  INTEGER NOT NULL DEFAULT 0,
  adjustment_reason TEXT,
  owed_cents        INTEGER NOT NULL DEFAULT 0,
  /* Every payment column is NULL until a person states the payment happened. */
  paid_cents        INTEGER,
  paid_at           TEXT,
  paid_method       TEXT,                     -- CASH|CHECK|VENMO|ZELLE|OTHER
  paid_note         TEXT,
  payment_status    TEXT NOT NULL DEFAULT 'OWED'
                      CHECK (payment_status IN ('OWED','PAID','PARTIAL','VOID')),
  source            TEXT NOT NULL CHECK (source IN
                      ('SYSTEM_DERIVED','MANUAL_CONFIRMED','CORRECTION')),
  status            TEXT NOT NULL DEFAULT 'RECORDED'
                      CHECK (status IN ('RECORDED','SUPERSEDED','VOID')),
  supersedes_id     TEXT REFERENCES employee_compensation(id) ON DELETE SET NULL,
  void_reason       TEXT,
  notes             TEXT,
  data_mode         TEXT NOT NULL DEFAULT 'PRODUCTION',
  entered_by        TEXT NOT NULL,
  verified_by       TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comp_driver_date ON employee_compensation (driver_id, work_date);
/* ONE LIVE COMPENSATION ROW PER WORK RECORD. This is the line that makes
   paying somebody twice through two screens impossible rather than unlikely. */
CREATE UNIQUE INDEX IF NOT EXISTS uniq_comp_per_work
  ON employee_compensation (work_id)
  WHERE work_id IS NOT NULL AND status = 'RECORDED' AND data_mode = 'PRODUCTION';

/* --------------------------------------------------- WHO IS HOLDING THE CASH
   A delivery marked COMPLETE with method CASH is not money the business has.
   It is money in a seventeen-year-old's pocket. Until somebody says otherwise
   that is exactly what HSF should report, and the row below is what says
   otherwise. It is append-only in spirit: a handoff is a new row, never an
   edit of the old one. */
CREATE TABLE IF NOT EXISTS cash_custody (
  id                TEXT PRIMARY KEY,
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  instrument        TEXT NOT NULL DEFAULT 'CASH' CHECK (instrument IN ('CASH','CHECK')),
  /* Where the money came from, when that is known. */
  revenue_entry_id  TEXT REFERENCES revenue_entries(id) ON DELETE SET NULL,
  route_stop_id     TEXT REFERENCES route_stops(id) ON DELETE SET NULL,
  order_id          TEXT REFERENCES orders(id) ON DELETE SET NULL,
  /* WITH_DRIVER -> WITH_OWNER -> DEPOSITED. Nothing skips to DEPOSITED on its
     own — every move is somebody saying it moved. */
  held_by_kind      TEXT NOT NULL CHECK (held_by_kind IN ('DRIVER','OWNER','DEPOSITED','UNKNOWN')),
  held_by_driver_id TEXT REFERENCES drivers(id) ON DELETE SET NULL,
  held_by_identity  TEXT,                     -- BRAY | OPERATOR when an owner holds it
  handed_over_at    TEXT,
  received_by       TEXT,
  source            TEXT NOT NULL CHECK (source IN
                      ('APP_DERIVED','MANUAL_CONFIRMED','CORRECTION')),
  status            TEXT NOT NULL DEFAULT 'OPEN'
                      CHECK (status IN ('OPEN','SETTLED','SUPERSEDED','VOID')),
  supersedes_id     TEXT REFERENCES cash_custody(id) ON DELETE SET NULL,
  notes             TEXT,
  data_mode         TEXT NOT NULL DEFAULT 'PRODUCTION',
  entered_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_custody_status ON cash_custody (status, held_by_kind);

/* ------------------------------------------------- WHAT HSF STILL OWES IN WOOD
   A make-good is work with no revenue. It is not an order — an order is a sale
   — and it is not a note, because a note is forgotten. It is an obligation the
   business owes a customer, and it stays visible until it is delivered.

   `custom_description` exists so that "220 large sticks" can be recorded as
   what it is. Bending it into "1 Junior" to make the planner accept it would
   be putting a number HSF invented into the load. */
CREATE TABLE IF NOT EXISTS service_recovery (
  id                TEXT PRIMARY KEY,
  customer_id       TEXT,
  original_order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  original_date     TEXT,
  reason            TEXT NOT NULL,
  /* Either a package quantity HSF understands, or a truthful custom line. */
  package           TEXT,
  quantity          INTEGER,
  custom_description TEXT,
  custom_quantity   INTEGER,
  custom_unit       TEXT,                     -- e.g. LARGE_STICK
  /* NULL means nobody has worked out what this weighs in a truck yet, and the
     planner must say so rather than assume. */
  load_equivalent_juniors REAL,
  load_evidence     TEXT CHECK (load_evidence IS NULL OR load_evidence IN
                      ('MEASURED','OBSERVED','ESTIMATED')),
  /* Money treatment is explicit. COMPLIMENTARY means $0 charged, not $0 work. */
  charge_cents      INTEGER,
  pricing_treatment TEXT NOT NULL DEFAULT 'UNRESOLVED'
                      CHECK (pricing_treatment IN
                      ('UNRESOLVED','STANDARD','PERCENT_DISCOUNT','DOLLAR_DISCOUNT',
                       'CUSTOM_PRICE','COMPLIMENTARY')),
  requested_date    TEXT,
  due_by            TEXT,
  fulfilled_order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  fulfilled_at      TEXT,
  status            TEXT NOT NULL DEFAULT 'OPEN'
                      CHECK (status IN ('OPEN','SCHEDULED','FULFILLED','CANCELLED')),
  cancel_reason     TEXT,
  notes             TEXT,
  data_mode         TEXT NOT NULL DEFAULT 'PRODUCTION',
  entered_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recovery_status ON service_recovery (status, data_mode);

/* -------------------------------------------------------- PRICING TREATMENT
   `amount_override_cents` and its reason have existed since 0003 and remain
   the mechanism. What was missing was the INTENT: an override of $0 could mean
   a make-good, a mistake, or a customer dispute, and the reason string was the
   only place to tell them apart. */
ALTER TABLE orders ADD COLUMN pricing_treatment TEXT;
ALTER TABLE orders ADD COLUMN pricing_reference_cents INTEGER;
ALTER TABLE orders ADD COLUMN pricing_set_by TEXT;
ALTER TABLE orders ADD COLUMN pricing_set_at TEXT;
ALTER TABLE orders ADD COLUMN service_recovery_id TEXT REFERENCES service_recovery(id) ON DELETE SET NULL;

/* -------------------------------------------------------- EXPENSE EVIDENCE
   The fast path stays two fields: amount, and what it was. Everything below is
   optional and may be added after the save. A $42 tank of gas must never
   become a twelve-field form.

   `business_date` is separate from `occurred_at` because the expense was
   entered on Sunday and happened on Saturday, and the books care which. */
ALTER TABLE expenses ADD COLUMN business_date TEXT;
ALTER TABLE expenses ADD COLUMN vendor TEXT;
ALTER TABLE expenses ADD COLUMN category TEXT;
ALTER TABLE expenses ADD COLUMN payment_method TEXT;
ALTER TABLE expenses ADD COLUMN document_id TEXT;
ALTER TABLE expenses ADD COLUMN notes TEXT;

/* ---------------------------------------------------------- DOCUMENT SEAM
   The reference, not the file. HSF is not becoming a photo library in this
   pass: this table is the seam a receipt store plugs into later, and an
   expense saves perfectly well with nothing in it. */
CREATE TABLE IF NOT EXISTS supporting_documents (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL DEFAULT 'RECEIPT',
  content_type    TEXT,
  byte_size       INTEGER,
  /* Where the bytes live, once somewhere exists. NULL means "promised, not
     stored", which the screen is allowed to say and must not hide. */
  storage_key     TEXT,
  storage_backend TEXT,
  linked_kind     TEXT,                       -- expense | compensation | revenue_entry
  linked_id       TEXT,
  uploaded_at     TEXT,
  data_mode       TEXT NOT NULL DEFAULT 'PRODUCTION',
  entered_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_linked ON supporting_documents (linked_kind, linked_id);

/* ------------------------------------------------------------- IMMUTABILITY
   A corrected record is superseded, never rewritten. The original stays
   readable for ever, because "what did we think last month" is a question the
   books have to be able to answer. */
CREATE TRIGGER IF NOT EXISTS employee_work_no_rewrite
BEFORE UPDATE OF driver_id, work_date, minutes, source, start_at, end_at
ON employee_work
FOR EACH ROW WHEN OLD.status <> 'RECORDED'
BEGIN
  SELECT RAISE(ABORT, 'a superseded or void work record is evidence and cannot be rewritten');
END;

CREATE TRIGGER IF NOT EXISTS employee_comp_no_rewrite
BEFORE UPDATE OF driver_id, work_date, minutes, hourly_cents, owed_cents, source
ON employee_compensation
FOR EACH ROW WHEN OLD.status <> 'RECORDED'
BEGIN
  SELECT RAISE(ABORT, 'a superseded or void compensation record is evidence and cannot be rewritten');
END;

/* A PAYMENT IS NOT UNMADE BY EDITING IT. Marking somebody paid twice, or
   quietly changing what they were paid, is the failure this table exists to
   prevent — so once paid, the payment columns are frozen and a mistake is
   fixed by superseding the row. */
CREATE TRIGGER IF NOT EXISTS employee_comp_payment_is_final
BEFORE UPDATE OF paid_cents, paid_at, paid_method
ON employee_compensation
FOR EACH ROW WHEN OLD.paid_cents IS NOT NULL AND OLD.status = 'RECORDED'
BEGIN
  SELECT RAISE(ABORT, 'this payment is already recorded; supersede the row instead of editing it');
END;
