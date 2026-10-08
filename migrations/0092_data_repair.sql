-- 0092 - DATA REPAIR 1: four owner repairs that leave the evidence alone (data-repair-1).
--
-- ADDITIVE. Three new append-only tables and ONE guard trigger replaced (see D below). Nothing is
-- dropped, no existing row is rewritten, and no existing column changes. 0091 is reserved by
-- driver-pairing-security-1; this is the next free number.
--
--   B  tip_corrections                    a tip that was typed wrong, corrected up or down. The driver's
--                                         own report (payment_status.tip_cents) is never touched: the
--                                         correction is a new row, and readers take the latest one.
--   C  day_association_overrides          a record that was stored against the wrong operating day. The
--                                         record (route_load_events is append-only by trigger) is never
--                                         touched; the override says which day and route it belongs to.
--   D  employee_compensation_payments     every payment to a driver is its own row. employee_compensation
--                                         .paid_cents stays the running total, so every existing reader
--                                         keeps working.
--
-- A (move a past sale) needs no new table: it writes economic_corrections and audit_log rows.
--
-- Every row carries who, when, why. Every repair is idempotent through write_keys (the key is spent in
-- the same batch as the row), and every table here refuses UPDATE and DELETE.
--
-- Rollback: drop the three tables; restore employee_comp_payment_is_final from 0059.

-- ---------------------------------------------------------------------------------------------
-- B. TIP CORRECTIONS (and the settlement of a balance a correction leaves)
--
--   CORRECTION   old_tip_cents -> new_tip_cents for one delivery. raw_tip_cents is the driver's own
--                report as it stood (kept for the record). driver_received_cents is what the owner
--                says the driver already has of it, and balance_cents = received - new tip:
--                positive = the driver owes HSF back, negative = HSF owes the driver.
--   SETTLEMENT   closes the balance a CORRECTION left (settles_id). Nothing else.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tip_corrections (
  id                    TEXT PRIMARY KEY,
  kind                  TEXT NOT NULL DEFAULT 'CORRECTION' CHECK (kind IN ('CORRECTION', 'SETTLEMENT')),
  route_stop_id         TEXT NOT NULL,
  order_id              TEXT,
  driver_id             TEXT,
  delivery_date         TEXT,
  raw_tip_cents         INTEGER,
  old_tip_cents         INTEGER NOT NULL DEFAULT 0 CHECK (old_tip_cents >= 0),
  new_tip_cents         INTEGER NOT NULL DEFAULT 0 CHECK (new_tip_cents >= 0),
  driver_received_cents INTEGER NOT NULL DEFAULT 0 CHECK (driver_received_cents >= 0),
  balance_cents         INTEGER NOT NULL DEFAULT 0,
  settles_id            TEXT,
  reason                TEXT NOT NULL,
  actor                 TEXT NOT NULL,
  write_key             TEXT,
  consequence_json      TEXT,
  created_at            TEXT NOT NULL,
  CHECK (kind <> 'SETTLEMENT' OR settles_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_tip_corrections_stop ON tip_corrections (route_stop_id, kind, created_at);
CREATE INDEX IF NOT EXISTS idx_tip_corrections_settles ON tip_corrections (settles_id);

DROP TRIGGER IF EXISTS trg_tip_corrections_no_update;
CREATE TRIGGER trg_tip_corrections_no_update BEFORE UPDATE ON tip_corrections FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'tip_corrections is append-only: a correction is a new row'); END;
DROP TRIGGER IF EXISTS trg_tip_corrections_no_delete;
CREATE TRIGGER trg_tip_corrections_no_delete BEFORE DELETE ON tip_corrections FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'tip_corrections is append-only: a correction is never deleted'); END;

-- ---------------------------------------------------------------------------------------------
-- C. DAY ASSOCIATION OVERRIDES
--
-- The latest row for an entity is its association. original_* is where the record was filed when the
-- override was made (the record's own timestamp is copied into original_at so the row alone says what
-- was moved); corrected_* is where it belongs. Moving a record back is another row. entity_type is
-- free text on purpose: a second kind of record is a code change, not a migration.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS day_association_overrides (
  id                 TEXT PRIMARY KEY,
  entity_type        TEXT NOT NULL,
  entity_id          TEXT NOT NULL,
  driver_id          TEXT,
  original_route_id  TEXT,
  original_day       TEXT,
  original_at        TEXT,
  corrected_route_id TEXT NOT NULL,
  corrected_day      TEXT NOT NULL CHECK (corrected_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  reason             TEXT NOT NULL,
  actor              TEXT NOT NULL,
  write_key          TEXT,
  consequence_json   TEXT,
  created_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_day_override_entity ON day_association_overrides (entity_type, entity_id, created_at);
CREATE INDEX IF NOT EXISTS idx_day_override_route ON day_association_overrides (corrected_route_id);

DROP TRIGGER IF EXISTS trg_day_overrides_no_update;
CREATE TRIGGER trg_day_overrides_no_update BEFORE UPDATE ON day_association_overrides FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'day_association_overrides is append-only: an override is a new row'); END;
DROP TRIGGER IF EXISTS trg_day_overrides_no_delete;
CREATE TRIGGER trg_day_overrides_no_delete BEFORE DELETE ON day_association_overrides FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'day_association_overrides is append-only: an override is never deleted'); END;

-- ---------------------------------------------------------------------------------------------
-- D. PAYMENTS TO A DRIVER, ONE ROW EACH
--
-- employee_compensation.paid_cents is one column and 0059 froze it once set (employee_comp_payment_is_final),
-- so a second payment had nowhere to go. Each payment is now its own row here; paid_cents on the
-- compensation row stays the running total (the sum of these rows) so day-money, people-to-pay and
-- the pay-readiness check read the same number they always did.
--
--   source PAYMENT        recorded through MARK PAID
--   source PRE_ITEMIZED   a payment recorded before payments were itemized (backfilled below, one per
--                         compensation row that already had paid_cents), so sum(payments) = paid_cents
--                         holds for every row from the first day.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS employee_compensation_payments (
  id               TEXT PRIMARY KEY,
  compensation_id  TEXT NOT NULL REFERENCES employee_compensation(id),
  driver_id        TEXT NOT NULL,
  amount_cents     INTEGER NOT NULL CHECK (amount_cents > 0),
  paid_at          TEXT,
  method           TEXT,
  note             TEXT,
  write_key        TEXT,
  source           TEXT NOT NULL DEFAULT 'PAYMENT' CHECK (source IN ('PAYMENT', 'PRE_ITEMIZED')),
  entered_by       TEXT NOT NULL,
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comp_payments_comp ON employee_compensation_payments (compensation_id, created_at);

DROP TRIGGER IF EXISTS trg_comp_payments_no_update;
CREATE TRIGGER trg_comp_payments_no_update BEFORE UPDATE ON employee_compensation_payments FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'a payment is evidence: it is never edited'); END;
DROP TRIGGER IF EXISTS trg_comp_payments_no_delete;
CREATE TRIGGER trg_comp_payments_no_delete BEFORE DELETE ON employee_compensation_payments FOR EACH ROW
BEGIN SELECT RAISE(ABORT, 'a payment is evidence: it is never deleted'); END;

-- A LATER PAYMENT CAN NEVER TAKE A PERSON PAST WHAT IS OWED, even when two requests race. The first
-- payment on a row keeps the rule it always had (the amount actually handed over, with a reason when
-- it differs from the amount owed); this guards every payment after it.
DROP TRIGGER IF EXISTS trg_comp_payments_no_overpay;
CREATE TRIGGER trg_comp_payments_no_overpay BEFORE INSERT ON employee_compensation_payments FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM employee_compensation_payments p WHERE p.compensation_id = NEW.compensation_id)
 AND (SELECT COALESCE(SUM(p.amount_cents), 0) FROM employee_compensation_payments p
       WHERE p.compensation_id = NEW.compensation_id) + NEW.amount_cents
     > (SELECT c.owed_cents FROM employee_compensation c WHERE c.id = NEW.compensation_id)
BEGIN SELECT RAISE(ABORT, 'OVERPAY: that payment is more than is still owed'); END;

-- Payments made before this migration: one PRE_ITEMIZED row per row that already had paid_cents and no itemized
-- payment yet (so it is safe to run again: a row that has any payment row is never itemized a second time).
INSERT INTO employee_compensation_payments
  (id, compensation_id, driver_id, amount_cents, paid_at, method, note, write_key, source, entered_by, created_at)
SELECT 'cpay_pre_' || c.id, c.id, c.driver_id, c.paid_cents, c.paid_at, c.paid_method, c.paid_note, NULL,
       'PRE_ITEMIZED', COALESCE(c.verified_by, c.entered_by, 'SYSTEM'), COALESCE(c.updated_at, c.created_at)
  FROM employee_compensation c
 WHERE c.paid_cents IS NOT NULL AND c.paid_cents > 0
   AND NOT EXISTS (SELECT 1 FROM employee_compensation_payments x WHERE x.compensation_id = c.id);

-- 0059 froze paid_cents / paid_at / paid_method for ever once set. That stays true, with ONE exception:
-- the figure may rise to exactly the sum of the itemized payments (a later payment row must exist first),
-- so a part-payment can be completed. Anything else on a paid row still aborts, including clearing it.
DROP TRIGGER IF EXISTS employee_comp_payment_is_final;
CREATE TRIGGER employee_comp_payment_is_final
BEFORE UPDATE OF paid_cents, paid_at, paid_method
ON employee_compensation
FOR EACH ROW WHEN OLD.paid_cents IS NOT NULL AND OLD.status = 'RECORDED'
  AND COALESCE(NEW.paid_cents > OLD.paid_cents
               AND NEW.paid_cents = (SELECT COALESCE(SUM(p.amount_cents), 0) FROM employee_compensation_payments p
                                      WHERE p.compensation_id = OLD.id), 0) = 0
BEGIN
  SELECT RAISE(ABORT, 'this payment is already recorded; supersede the row instead of editing it');
END;
