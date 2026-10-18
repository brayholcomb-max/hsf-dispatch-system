-- 0105: DRIVER PHONE ALERTS (driver-push-1, owner 2026-10-17: "make sure the app can send notifications to the
-- drivers. Make it easy for them.").
--
-- Web Push already existed for the two Operator identities (0006 push_subscriptions, 0056 notification_sends,
-- functions/_lib/web-push.mjs). Drivers get their OWN two tables rather than rows in those, on purpose:
--
--   * push_subscriptions is read by every Operator sender with `identity IN (OPERATOR, BRAY)` and by the Operator's
--     diagnostics with no identity filter at all. A driver's phone in that table would be one missed filter away
--     from being buzzed about a customer complaint, or from showing up as "a phone registered for alerts" on Lyle's
--     screen. A separate table makes "a driver never hears an Operator alert" structural, not a WHERE clause.
--   * a driver alert is about ONE driver's own day. The ledger is keyed on that driver, so "never notify a driver
--     about another driver's route" is the primary key's shape, not a rule a query has to remember.
--
-- WHAT IS SENT IS STILL BODILESS (web-push.mjs): the phone's service worker asks /api/driver/push-latest with its
-- own push endpoint and is told the words of its own oldest unclaimed alert. Nothing about a customer is ever in
-- a driver alert: the words are the day, the barn time and what to bring (functions/_lib/driver-notify.mjs).
--
-- Additive. Two new tables; nothing existing is rewritten.

CREATE TABLE IF NOT EXISTS driver_push_subscriptions (
  id               TEXT PRIMARY KEY,
  driver_id        TEXT NOT NULL REFERENCES drivers(id),
  driver_device_id TEXT REFERENCES driver_devices(id),   -- the paired phone that subscribed
  endpoint         TEXT NOT NULL,                        -- the push service URL for this phone (a credential)
  p256dh           TEXT NOT NULL,
  auth             TEXT NOT NULL,
  active           INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  last_used_at     TEXT,
  last_error       TEXT
);
-- One row per endpoint: the same phone turning alerts on again updates its row (and may move it to the driver who
-- is paired on it now), never stacks a second.
CREATE UNIQUE INDEX IF NOT EXISTS idx_driver_push_endpoint ON driver_push_subscriptions (endpoint);
CREATE INDEX IF NOT EXISTS idx_driver_push_driver ON driver_push_subscriptions (driver_id, active);

-- THE DRIVER ALERT LEDGER AND OUTBOX, one row per alert per driver.
--
--   kind         DRIVER_ROUTE_READY | DRIVER_ROUTE_CHANGED | DRIVER_DAY_BEFORE | DRIVER_NIGHT_BEFORE
--   subject_key  what makes it one alert: the route and its approved version for the route kinds, the route
--                date for the day-before and night-before kinds. UNIQUE with driver and kind, so a heartbeat
--                that runs every 15 minutes, a second sender, or the same approval replayed can never buzz twice.
--   status       PENDING  waiting to be sent (no phone yet, no signing key where it was raised, or a bad minute
--                         at the push service: a sender that can send claims it on its next pass)
--                HELD     quiet hours; due_at is when they end
--                SENT     a push service accepted it for at least one of his phones
--                FAILED   ROUND_LIMIT attempts reached nobody
--                OFF      the owner switched this kind off before it went
--                EXPIRED  no longer true or no longer useful (the day passed, the evening ended, he got ready)
--                SUPERSEDED  a newer approval of his route replaced this one before it was sent
--   claimed_json the subscriptions that have already shown it (the service worker's question is answered once
--                per phone, oldest first)
CREATE TABLE IF NOT EXISTS driver_notifications (
  id              TEXT PRIMARY KEY,
  driver_id       TEXT NOT NULL REFERENCES drivers(id),
  kind            TEXT NOT NULL,
  subject_key     TEXT NOT NULL,
  route_id        TEXT,
  route_date      TEXT,
  route_version   INTEGER,
  fingerprint     TEXT,            -- route kinds: the stop order and barn time the driver sees (driver-notify.mjs)
  barn_by_min     INTEGER,         -- the "be at the barn by" minute the phone shows (app.js barnByMin), or NULL
  status          TEXT NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING', 'HELD', 'SENT', 'FAILED', 'OFF', 'EXPIRED', 'SUPERSEDED')),
  due_at          TEXT NOT NULL,
  expires_at      TEXT,
  title           TEXT,            -- the words as sent (set when it is sent)
  body            TEXT,
  url             TEXT,
  attempted       INTEGER NOT NULL DEFAULT 0,
  delivered       INTEGER NOT NULL DEFAULT 0,
  rounds          INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TEXT,
  last_error      TEXT,
  claimed_json    TEXT,
  created_at      TEXT NOT NULL,
  sent_at         TEXT,
  updated_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_driver_notif_subject ON driver_notifications (driver_id, kind, subject_key);
CREATE INDEX IF NOT EXISTS idx_driver_notif_due ON driver_notifications (status, due_at);
CREATE INDEX IF NOT EXISTS idx_driver_notif_day ON driver_notifications (driver_id, route_date);
