-- timekeeping-1 — THE SHIFT'S TWO FACTS THAT HAD NO HOME. ADDITIVE ONLY.
--
-- Pay on 468173c runs from route_departures.departed_at to route_day_close.closed_at. Every other moment of a driver's
-- day already has a table (loading and reloads in route_load_events, stops in completion_events, FINISH DAY in
-- route_day_close) EXCEPT two:
--
--   BARN_ARRIVAL   when the driver was first at the barn that day. 4.20.0 has no "I'm at the barn" button; the facts
--                  that prove it are the first load-1 LOAD_STARTED / LOAD_COUNTED / LOAD_CONFIRMED tap and the
--                  departure tick for HSF property kept at the barn (shirt, moisture meter). Each such tap is one row
--                  here; the read model (functions/_lib/shift-evidence.mjs) takes the earliest.
--   BARN_RETURN    the truck back at the barn at the end of the day, as its own event. Written at the tap
--                  (RETURNED_TO_BARN on the last load) and again from FINISH DAY's return (return_kind BARN), each
--                  under its own key, so a return is known even when only one of them reaches the server.
--   NO_BARN_RETURN an owner's statement that the day ended away from the barn ("went home"). Owner source only.
--
-- One row per (route, event, client key): a double tap or an offline replay carries the same key and is the same row.
-- No row is ever updated; a correction is a new row with source OWNER.
--
-- Columns:
--   occurred_at     UTC ISO instant the fact describes (the phone's tap time when plausible, else the receipt)
--   business_date   Georgia calendar date of occurred_at (business-date.mjs), never the UTC slice
--   route_date      the route's delivery day, so a write can be compared with the day it claims
--   source          PHONE | SERVER | OWNER   who stated it
--   time_basis      PHONE | RECEIPT | OWNER  which clock the time came from
--   evidence        what produced it, e.g. LOAD_EVENT:LOAD_STARTED:1, CHECKLIST:HSF_SHIRT, DAY_CLOSE:BARN
--   client_key      idempotency key (the phone's write key, or the source row's id)
--   source_ref      id of the row the fact was read from (rle_…, rdy_…, the route for a day close, aud_…)
--   client_at       the phone's claimed time exactly as sent, kept even when it was not believed
--   recorded_at     when the server heard (receipt)
--   offline_minutes recorded_at minus occurred_at when the phone's time was used (a queued tap)
--   device_id       the paired device that sent it, when a phone sent it
--
-- Rollback: drop table shift_events. Nothing else reads or writes it.

CREATE TABLE IF NOT EXISTS shift_events (
  id               TEXT PRIMARY KEY,
  route_id         TEXT NOT NULL,
  driver_id        TEXT NOT NULL,
  route_date       TEXT NOT NULL,
  business_date    TEXT NOT NULL,
  event            TEXT NOT NULL CHECK (event IN ('BARN_ARRIVAL', 'BARN_RETURN', 'NO_BARN_RETURN')),
  occurred_at      TEXT,
  source           TEXT NOT NULL CHECK (source IN ('PHONE', 'SERVER', 'OWNER')),
  time_basis       TEXT NOT NULL CHECK (time_basis IN ('PHONE', 'RECEIPT', 'OWNER')),
  evidence         TEXT NOT NULL,
  client_key       TEXT NOT NULL,
  source_ref       TEXT,
  client_at        TEXT,
  recorded_at      TEXT NOT NULL,
  offline_minutes  INTEGER,
  device_id        TEXT,
  entered_by       TEXT,
  note             TEXT,
  data_mode        TEXT NOT NULL DEFAULT 'PRODUCTION',
  created_at       TEXT NOT NULL,
  CHECK (event = 'NO_BARN_RETURN' OR occurred_at IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shift_event_key ON shift_events (route_id, event, client_key);
CREATE INDEX IF NOT EXISTS idx_shift_event_route ON shift_events (route_id, event, occurred_at);
CREATE INDEX IF NOT EXISTS idx_shift_event_driver_day ON shift_events (driver_id, route_date);
