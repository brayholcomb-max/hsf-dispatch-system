-- 0121 — a stop closed at the door stays on the route, and a same-day add is recorded (live-dispatch-1, Operator
-- 5.0H.169.0 / Driver 4.37.0 / hsf-driver-v114, 2026-11-07).
--
-- Additive only: four nullable columns on route_stops and one new table. No UPDATE, no DROP, nothing rewritten.
--
-- Owner (Bray, 11/7): "Make sure the app is ready so this doesn't happen again." Saturday 11/7 Dan canceled at the door
-- after Bowman had tapped PARKED. The Operator set the order CANCELED, and from then on every whole-day approval was
-- impossible: the plan carried Dan (CANCELED_ORDER) or tried to DELETE his stop, which 0029's trigger refuses for a
-- stop with work on it (COMMIT_FAILED). Two same-day orders (Athens for Barrett, Verity for Bowman) never reached a phone.
--
-- route_stops.door_outcome   NULL on every ordinary stop. CANCELED_AT_DOOR or REFUSED_AT_DOOR when the stop was closed
--                            at the customer's door (the driver's "Customer canceled / refused" or the Operator's), with
--                            door_outcome_reason (the reason in words), door_outcome_at and door_outcome_by (DRIVER |
--                            OPERATOR). The stop's status is CANCELED (so 0029/0031 keep every payment, revenue and
--                            event off it) and its finalized amount is $0. A CANCELED stop with work on it and no
--                            door_outcome (production's Dan, 11/7) reads as CANCELED_AT_DOOR: live-dispatch.mjs owns that.
--                            An approval keeps every such stop exactly as it is and never deletes it (day-commit.mjs).
--
-- live_adds: one row per "Add to driver now" that was SENT (functions/_lib/live-add.mjs): which order went on whose route,
-- at which position, the route version it made, the ETAs it showed, and the typed reason when the Operator sent it over a
-- warning (a promise it breaks, past the driver's stated end, the barn closed). Evidence only; nothing plans from it.
--
-- Rollback: drop live_adds; the route_stops and orders columns are ignored by older code.

ALTER TABLE route_stops ADD COLUMN door_outcome TEXT;
ALTER TABLE route_stops ADD COLUMN door_outcome_reason TEXT;
ALTER TABLE route_stops ADD COLUMN door_outcome_at TEXT;
ALTER TABLE route_stops ADD COLUMN door_outcome_by TEXT;

CREATE TABLE IF NOT EXISTS live_adds (
  id                 TEXT PRIMARY KEY,
  delivery_date      TEXT NOT NULL,
  driver_id          TEXT NOT NULL,
  route_id           TEXT NOT NULL,
  order_id           TEXT NOT NULL,
  position           INTEGER,
  new_load           INTEGER NOT NULL DEFAULT 0,
  route_version      INTEGER,
  anchor_kind        TEXT,
  warnings_json      TEXT,
  override_reason    TEXT,
  preview_json       TEXT,
  created_by         TEXT,
  created_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_adds_date ON live_adds (delivery_date, created_at);

-- orders.office_contact_reason (live-dispatch-1, owner 11/7: Barrett was stuck on "Call the customer" while Lyle was
-- already texting Mr. Mullingham): NULL on every ordinary order. Set by the Operator ("Office handles customer contact": the
-- customer is texting with Lyle, has no working phone, is out of the country) with when and who; the driver's phone
-- then skips the arrival text and every call prompt for that stop and says "Office is in touch with this customer, just
-- deliver". Read live by /api/driver/route/current, so it reaches a route already sent.
ALTER TABLE orders ADD COLUMN office_contact_reason TEXT;
ALTER TABLE orders ADD COLUMN office_contact_at TEXT;
ALTER TABLE orders ADD COLUMN office_contact_by TEXT;
