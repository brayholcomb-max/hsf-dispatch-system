-- 5.0H.62 — CAN THIS PHONE ACTUALLY DO SATURDAY?
--
-- The Driver app has always been able to say "my offline files are present".
-- That is not the same question. A phone is ready for a Saturday when the
-- business state needed to run the assigned route is usable locally, with no
-- signal, from a cold start: the right build, a complete cache, storage that
-- actually persists, a valid identity, and THE APPROVED ROUTE ITSELF.
--
-- On 5 September nobody could have said whether Conrad's phone was ready,
-- because nothing ever asked and nothing was ever recorded. This is where the
-- answer lives so Harlan can be told the evening before rather than finding out
-- at the barn.
--
-- DELIBERATELY NON-PII. No customer name, address, phone, message, route
-- geometry or location sample may be written here. The route is identified by
-- its id and version only.

CREATE TABLE IF NOT EXISTS device_readiness (
  id                  TEXT PRIMARY KEY,
  driver_id           TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  device_id           TEXT REFERENCES driver_devices(id) ON DELETE SET NULL,

  checked_at          TEXT NOT NULL,
  -- The business date this receipt is ABOUT, which is not always the day it was
  -- taken: a phone gets ready on Friday evening for Saturday's route.
  for_date            TEXT,

  app_build           TEXT,
  cache_generation    TEXT,

  -- READY | NOT_READY | UNKNOWN. UNKNOWN is a real answer: a phone that has
  -- never reported is not a phone that has reported bad news.
  verdict             TEXT NOT NULL,
  -- Machine-readable reasons, JSON array of short codes. Never free text about
  -- a customer.
  reason_codes        TEXT,

  -- Each component, so a failure names its own layer rather than being one
  -- undifferentiated red light.
  sw_controlling      INTEGER,
  cache_complete      INTEGER,
  storage_persisted   INTEGER,
  storage_probe       INTEGER,
  queue_probe         INTEGER,
  queue_corrupt       INTEGER,
  identity_ok         INTEGER,

  route_id            TEXT,
  route_version       INTEGER,
  local_route_id      TEXT,
  local_route_version INTEGER,
  stop_count_server   INTEGER,
  stop_count_local    INTEGER,
  truck_matches       INTEGER,

  unsent_events       INTEGER,
  dead_events         INTEGER,

  created_at          TEXT NOT NULL
);

-- "What is the latest word from this driver's phone?" — the only question the
-- Operator screens ask, so it is the one that gets an index.
CREATE INDEX IF NOT EXISTS idx_readiness_latest
  ON device_readiness (driver_id, checked_at DESC);

CREATE INDEX IF NOT EXISTS idx_readiness_day
  ON device_readiness (for_date, driver_id);
