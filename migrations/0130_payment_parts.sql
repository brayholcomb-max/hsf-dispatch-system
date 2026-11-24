-- 0130 — ONE DELIVERY PAID TWO WAYS (split-pay-1, 2026-11-24).
--
-- Additive only: one new table and two indexes. No ALTER, no UPDATE, no DROP.
--
-- Driver Ansel Dalvane, Tue 11/24 10:16 AM (Michael Barbridge, Junior $345 + $55 tip): "A customer split his payment with
-- cash and Venmo. Make it on the app to where I can enter that in." Owner Bray: "correct the app accordingly and make sure
-- to have the right records." payment_status holds ONE method per stop, so the cash part could not reach the driver's
-- envelope and the Venmo part could not be checked on its own.
--
-- payment_parts   one LIVE row per method on a stop the driver recorded as SPLIT (payment_status.method = 'SPLIT'):
--                 what the customer handed over that way (gross_cents), the part of the one tip inside it (tip_cents:
--                 cash first, then check, Venmo, Zelle; pricing.js splitPayment), and HSF's part of the price
--                 (amount_cents = gross - tip). Each part is checked on its own: an electronic part is RECONCILED when the
--                 office sees it in the account (verified_amount_cents), a cash or check part when it is counted in
--                 (custody_state RECEIVED). A later correction from the phone SUPERSEDES the pending parts and keeps any
--                 part the office already checked.
--
-- WHY NOT A SECOND revenue_entries LINE PER METHOD. Ten writers and readers keep ONE charge line per order (the key
-- HSF-ORDER-<order>, unique): reconciliation, price-truth, extra work, data repair, the tracker bridge. A second line would
-- double the charge in every year total and raise DUPLICATE_CHARGE. The charge line stays one; its received_cents is the
-- sum of the parts that reached HSF, its payment_method is SPLIT, and these rows are the per-method record.
--
-- Apply BEFORE the code that writes it. Code without the table: a SPLIT payment from the phone is refused as one batch
-- (the phone keeps it queued and says so); every reader treats a missing table as "no split" (all reads are guarded).
-- Rollback: drop the table (only SPLIT stops lose their per-method detail; their totals stay on payment_status).

CREATE TABLE IF NOT EXISTS payment_parts (
  id                     TEXT PRIMARY KEY,
  route_stop_id          TEXT NOT NULL REFERENCES route_stops(id) ON DELETE CASCADE,
  order_id               TEXT,
  seq                    INTEGER NOT NULL DEFAULT 0,
  method                 TEXT NOT NULL CHECK (method IN ('CASH', 'CHECK', 'VENMO', 'ZELLE')),
  gross_cents            INTEGER NOT NULL CHECK (gross_cents >= 0),
  tip_cents              INTEGER NOT NULL DEFAULT 0 CHECK (tip_cents >= 0),
  amount_cents           INTEGER NOT NULL CHECK (amount_cents >= 0),
  reconciliation_status  TEXT NOT NULL DEFAULT 'PENDING' CHECK (reconciliation_status IN ('PENDING', 'RECONCILED')),
  verified_amount_cents  INTEGER,
  verified_by            TEXT,
  verified_at            TEXT,
  custody_state          TEXT,
  event_id               TEXT,
  status                 TEXT NOT NULL DEFAULT 'LIVE' CHECK (status IN ('LIVE', 'SUPERSEDED')),
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payment_parts_stop ON payment_parts (route_stop_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_parts_live_method ON payment_parts (route_stop_id, method) WHERE status = 'LIVE';
