-- 5.0H.62 — THE DRIVER WHO DID THE WORK RECORDS IT, EVEN IF IT IS TUESDAY.
--
-- Conrad's two 5 September stops need closing honestly. The wrong way to do
-- that is for Bray or Harlan to interview him and type in what he says: it makes
-- the owner do a driver's job, and it puts a second-hand account into the
-- record as though it were first-hand.
--
-- The other wrong way is to let him walk the ordinary wizard three days later.
-- That wizard stamps a completion time of NOW, which would turn a Saturday
-- delivery into a Tuesday one, produce a service duration measured in days, and
-- feed both to the learning layer.
--
-- So a late confirmation is its own kind of record. It says WHAT he confirms,
-- WHEN he confirmed it, and — just as importantly — what he could not remember.
-- UNKNOWN is a first-class answer here, because a driver forced to guess in
-- order to clear a card will guess.

CREATE TABLE IF NOT EXISTS late_closeouts (
  id              TEXT PRIMARY KEY,
  route_stop_id   TEXT NOT NULL REFERENCES route_stops(id) ON DELETE CASCADE,
  order_id        TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  driver_id       TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,

  -- The day the work actually happened, which is NOT the day it was confirmed.
  -- Keeping both is the whole point of this table.
  business_date   TEXT NOT NULL,
  confirmed_at    TEXT NOT NULL,

  -- YES | NO | UNKNOWN
  delivered       TEXT NOT NULL,
  -- CASH | CHECK | VENMO | ZELLE | UNPAID | UNKNOWN, only meaningful when
  -- delivered = YES.
  payment_method  TEXT,
  -- Only when the driver actually knows it. NULL means unknown, never zero.
  amount_cents    INTEGER,

  note            TEXT,
  device_id       TEXT REFERENCES driver_devices(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL
);

-- One confirmation per stop per driver: a second submission revises the first
-- rather than stacking up, which is enforced in the endpoint and indexed here.
CREATE UNIQUE INDEX IF NOT EXISTS idx_late_closeout_stop
  ON late_closeouts (route_stop_id);

CREATE INDEX IF NOT EXISTS idx_late_closeout_driver
  ON late_closeouts (driver_id, business_date);
