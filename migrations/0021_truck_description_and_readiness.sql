-- 0021 — the descriptive truck fields the Driver already types, and the
-- same-day readiness/return contract (5.0H.13, findings A and F).

------------------------------------------------------------------------------
-- 1. THE TRUCK A DRIVER ACTUALLY DESCRIBES (finding A)
------------------------------------------------------------------------------
-- The Driver app has always asked for year / make / model / trim / cab / bed,
-- and stored the answers in localStorage where no planner could ever see them.
-- `trucks` had no home for any of it, which is part of why the two truths were
-- allowed to drift apart for so long.
--
-- These are DESCRIPTION. They sit deliberately far from capacity_juniors and
-- capacity_evidence, and nothing in the planner may read them: a 2015 F-150
-- SuperCrew with a 6.5' bed is exactly as unknown as a blank row until someone
-- says what fit in it.
ALTER TABLE trucks ADD COLUMN year TEXT;
ALTER TABLE trucks ADD COLUMN make TEXT;
ALTER TABLE trucks ADD COLUMN model TEXT;
ALTER TABLE trucks ADD COLUMN trim TEXT;
ALTER TABLE trucks ADD COLUMN cab_style TEXT;
ALTER TABLE trucks ADD COLUMN bed_description TEXT;
ALTER TABLE trucks ADD COLUMN max_payload_note TEXT;
ALTER TABLE trucks ADD COLUMN driver_notes TEXT;

-- The Driver app writes through an offline outbox, so the same profile can
-- arrive twice. A client-supplied key makes the second arrival a no-op instead
-- of a second row or a silent overwrite of a newer Operator correction.
ALTER TABLE trucks ADD COLUMN last_write_key TEXT;

------------------------------------------------------------------------------
-- 2. SAME-DAY DEPARTURE READINESS (finding F)
------------------------------------------------------------------------------
-- `drivers.training_status = 'READY'` is a QUALIFICATION: this person has been
-- trained. It says nothing about whether they have fuel, gloves, a wheelbarrow
-- and a charged phone this morning, and reusing it for that would destroy the
-- only record of who is actually trained.
--
-- So readiness is its own thing, scoped to a date and a route, append-only in
-- its events and current in its state.
CREATE TABLE IF NOT EXISTS driver_readiness (
  id                TEXT PRIMARY KEY,
  driver_id         TEXT NOT NULL,
  delivery_date     TEXT NOT NULL,
  route_id          TEXT,
  item_key          TEXT NOT NULL,
  -- DRIVER_OWNED: the driver confirms it about themselves (gloves, water).
  -- HSF_OWNED:    HSF property whose custody has to come back (shirt, meter).
  ownership         TEXT NOT NULL DEFAULT 'DRIVER_OWNED',
  state             TEXT NOT NULL DEFAULT 'PENDING',   -- PENDING | CONFIRMED | NOT_APPLICABLE | PROBLEM
  note              TEXT,
  confirmed_by      TEXT,
  confirmed_at      TEXT,
  write_key         TEXT,
  data_mode         TEXT NOT NULL DEFAULT 'PRODUCTION',
  practice_session_id TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

-- One row per driver/date/item. An offline replay updates it rather than
-- adding a second answer to the same question.
CREATE UNIQUE INDEX IF NOT EXISTS idx_readiness_unique
  ON driver_readiness (driver_id, delivery_date, item_key, data_mode);
CREATE INDEX IF NOT EXISTS idx_readiness_date ON driver_readiness (delivery_date, driver_id);

-- The append-only trail behind that current state, so a correction can be seen
-- as a correction rather than replacing history.
CREATE TABLE IF NOT EXISTS readiness_events (
  id            TEXT PRIMARY KEY,
  driver_id     TEXT NOT NULL,
  delivery_date TEXT NOT NULL,
  item_key      TEXT NOT NULL,
  phase         TEXT NOT NULL,          -- DEPARTURE | RETURN
  state         TEXT NOT NULL,
  note          TEXT,
  actor_type    TEXT NOT NULL,
  actor_id      TEXT,
  write_key     TEXT,
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_readiness_events_key
  ON readiness_events (write_key) WHERE write_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_readiness_events_driver
  ON readiness_events (delivery_date, driver_id, phase);

-- Append-only in the strict sense: an event is evidence, and evidence that can
-- be edited is not evidence. A correction is a NEW event.
DROP TRIGGER IF EXISTS trg_readiness_events_no_update;
CREATE TRIGGER trg_readiness_events_no_update
BEFORE UPDATE ON readiness_events FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'readiness_events is append-only — record a correcting event instead');
END;

DROP TRIGGER IF EXISTS trg_readiness_events_no_delete;
CREATE TRIGGER trg_readiness_events_no_delete
BEFORE DELETE ON readiness_events FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'readiness_events is append-only — it cannot be deleted');
END;

------------------------------------------------------------------------------
-- 3. WHAT WENT OUT AND WHAT CAME BACK
------------------------------------------------------------------------------
-- The end-of-day question is not "did the driver tick a box", it is "where is
-- the moisture meter". Custody is a thing with a person attached to it.
CREATE TABLE IF NOT EXISTS equipment_custody (
  id            TEXT PRIMARY KEY,
  item_key      TEXT NOT NULL,          -- HSF_SHIRT | MOISTURE_METER | ...
  label         TEXT NOT NULL,
  driver_id     TEXT,
  delivery_date TEXT,
  state         TEXT NOT NULL DEFAULT 'OUT',   -- OUT | RETURNED | MISSING
  note          TEXT,
  returned_at   TEXT,
  recorded_by   TEXT,
  write_key     TEXT,
  data_mode     TEXT NOT NULL DEFAULT 'PRODUCTION',
  practice_session_id TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_custody_unique
  ON equipment_custody (item_key, driver_id, delivery_date, data_mode);
CREATE INDEX IF NOT EXISTS idx_custody_open
  ON equipment_custody (state, delivery_date);

------------------------------------------------------------------------------
-- 4. LEAVING THE BARN IS A GATE, NOT A REMINDER
------------------------------------------------------------------------------
-- Approval can happen the night before; leaving cannot happen until the
-- checklist is done. Recorded so the refusal has evidence behind it and the
-- release is attributable to a person.
CREATE TABLE IF NOT EXISTS route_departures (
  id            TEXT PRIMARY KEY,
  route_id      TEXT NOT NULL,
  driver_id     TEXT NOT NULL,
  delivery_date TEXT NOT NULL,
  released_by   TEXT,
  released_at   TEXT,
  departed_at   TEXT,
  blocked_reason TEXT,
  write_key     TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_departure_route ON route_departures (route_id);

------------------------------------------------------------------------------
-- 5. TIPS ARE THE DRIVER'S MONEY (5.0H.13, Gate 4)
------------------------------------------------------------------------------
-- A tip had nowhere to be recorded, so a driver handing over cash that included
-- one had to either keep it out by hand or let it land in an HSF total. Giving
-- it a column is what lets the per-driver card SHOW it and deliberately EXCLUDE
-- it from every expected, reconciled and outstanding figure — an outstanding
-- balance that includes a tip is the app asking a driver for their own money.
ALTER TABLE payment_status ADD COLUMN tip_cents INTEGER NOT NULL DEFAULT 0;
