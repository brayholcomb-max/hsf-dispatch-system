-- 0129 — MOVE A STOP TO ANOTHER DRIVER mid-day (move-stop-1, 2026-11-22).
--
-- Additive only: one new table and two indexes. No ALTER, no UPDATE, no DROP.
--
-- Owner (Bray, Sunday 11/22 5:10 PM, after six stops were moved between drivers by text: Bowditch, Cibelli, Venable, Hubbell,
-- McArdle, Bowen): "You need to have better infrastructure so we can next time get the order to Mose. This is
-- ridiculous." The app could only move ALL of a driver's stops (DRIVER IS OUT, which also takes him out of the crew). One
-- stop could not leave a sent route for another driver's phone, so the drivers kept asking "will the app change?", and
-- Desmond could not tap FINISH DAY because the handed-off stops were still open on his phone.
--
-- stop_moves   one row per stop the office moved off one driver's sent route (POST /api/operator/day-recovery
--              { action: 'MOVE_STOPS' }): where it went (to_driver_id; NULL = held for a driver), how it left the first
--              route (REMOVED with a tombstone, or CLOSED: kept CANCELED with door_outcome DRIVER_OUT because the driver had
--              already texted his ETA or set off for it), the batch it was sent in, and the typed reason when a promise
--              broke. Evidence, and what the receiving driver's phone reads to say "NEW STOP added by the office"
--              (route/current office_added). driver_outs (0124) stays the record of DRIVER IS OUT.
--
-- Apply BEFORE the code that writes it. Code without the table: MOVE_STOPS SEND fails as one batch ("Nothing was sent and
-- nothing changed") and the phone simply shows no "added by the office" banner. Rollback: drop the table.

CREATE TABLE IF NOT EXISTS stop_moves (
  id                 TEXT PRIMARY KEY,
  batch_id           TEXT NOT NULL,
  delivery_date      TEXT NOT NULL,
  order_id           TEXT NOT NULL,
  from_driver_id     TEXT NOT NULL,
  from_route_id      TEXT,
  from_stop_id       TEXT,
  to_driver_id       TEXT,
  outcome            TEXT NOT NULL,
  left_as            TEXT,
  override_reason    TEXT,
  created_by         TEXT,
  created_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stop_moves_day_to ON stop_moves (delivery_date, to_driver_id);
CREATE INDEX IF NOT EXISTS idx_stop_moves_batch ON stop_moves (batch_id);
