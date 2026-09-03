-- 0049 — where the trucks actually are (5.0H.50).
--
-- Until now HSF has known where a driver SAID they were. The Driver app reports
-- leaving the barn, arriving, parking, completing, reloading; the Operator turns
-- those reports into progress and expected times. That is honest evidence and it
-- remains the business authority — but it is sparse. Between "left the barn at
-- 8:40" and "arrived at Marla's at 9:04" the owner has nothing, and the only way
-- to find out whether a driver is running late is to telephone a teenager.
--
-- This migration adds the second source of truth: real device location, sampled
-- during active HSF work only.
--
-- TWO TABLES, AND THE REASON THERE ARE TWO.
--
-- A location sample on its own cannot answer "is HSF allowed to be collecting
-- this?" — the answer depends on whether a shift is running. So the SESSION is
-- the authority and the SAMPLE belongs to it. A sample with no open session is
-- refused. When the session ends, collection stops; there is no other way to be
-- sure tracking is not quietly running on a Tuesday afternoon.
--
-- NOT A LIFE360 CLONE. The session starts when the driver starts HSF work and
-- ends when the route is closed. Nothing here supports continuous tracking, and
-- the ended_by column exists so that "why did this stop" always has an answer —
-- including STALE_TIMEOUT, the fail-safe for a driver who forgot to close out.

CREATE TABLE IF NOT EXISTS driver_tracking_sessions (
  id              TEXT PRIMARY KEY,
  driver_id       TEXT NOT NULL,
  /* The route this session is working. Null only for a session that started
     before a route existed, which the API refuses — kept nullable so a route
     deleted in a repair cannot orphan the audit trail. */
  route_id        TEXT,
  delivery_date   TEXT NOT NULL,
  device_id       TEXT,

  started_at      TEXT NOT NULL,
  /* WHAT OPENED IT. Every one of these is a deliberate act of HSF work.
     DEPARTED       — the driver passed the departure checklist and left
     LOAD_LEFT_BARN — the truck left the barn with a load on it
     DRIVER_STARTED — the driver turned sharing on from the app itself */
  started_by      TEXT NOT NULL,

  ended_at        TEXT,
  /* WHAT CLOSED IT.
     ROUTE_COMPLETE — the last stop was completed and the route closed out
     DRIVER_STOPPED — the driver stopped sharing by hand
     STALE_TIMEOUT  — nothing has been heard for long enough that HSF assumes
                      the day is over rather than assuming it is still running
     DAY_ROLLED     — the delivery date is in the past and the session is still
                      open, which cannot be true of live work */
  ended_by        TEXT,

  /* WHERE THE SAMPLES COME FROM, so the Operator can say honestly whether this
     is real background tracking or a web page that only reports while it is
     open and in front of the driver.
     NATIVE_BACKGROUND — the native shell's OS location service
     WEB_FOREGROUND    — browser geolocation: app open, screen on, only
     MANUAL_TEST       — a fixture */
  provider        TEXT NOT NULL DEFAULT 'WEB_FOREGROUND',

  /* A PRACTICE RUN IS NOT A SATURDAY (Part 29). Practice sessions may be kept
     for QA, and must never reach service standards, travel learning, capacity
     learning, paid time or any production analytic. */
  is_practice     INTEGER NOT NULL DEFAULT 0,

  sample_count    INTEGER NOT NULL DEFAULT 0,
  quarantined_count INTEGER NOT NULL DEFAULT 0,
  last_sample_at  TEXT,
  last_lat        REAL,
  last_lng        REAL,
  last_accuracy_m REAL,

  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

/* One open session per driver is the invariant the API enforces. This index is
   what makes finding it cheap.
   NO SEMICOLONS IN A BLOCK COMMENT IN A MIGRATION: wrangler's local runner
   tolerates one, and the remote D1 API splits the file on it and reports
   "incomplete input" on a statement that was never finished. This file applied
   cleanly on a laptop and failed against production for exactly that reason. */
CREATE INDEX IF NOT EXISTS idx_tracking_sessions_open
  ON driver_tracking_sessions (driver_id, ended_at);
CREATE INDEX IF NOT EXISTS idx_tracking_sessions_day
  ON driver_tracking_sessions (delivery_date, driver_id);


CREATE TABLE IF NOT EXISTS driver_locations (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL,
  driver_id       TEXT NOT NULL,
  route_id        TEXT,
  delivery_date   TEXT NOT NULL,
  /* The plan the driver was executing when this was recorded, so a sample taken
     before a re-plan is never read as evidence about the route that replaced
     it. */
  route_version   INTEGER,

  /* THE PHONE'S CLOCK for when the fix was taken, and the server's for when it
     arrived. They differ by minutes after a tunnel and by hours after a day
     with no signal, and the difference is the whole reason a queued sample must
     never be drawn as the driver's current position. */
  recorded_at     TEXT NOT NULL,
  received_at     TEXT NOT NULL,

  lat             REAL NOT NULL,
  lng             REAL NOT NULL,
  accuracy_m      REAL,
  heading         REAL,
  speed_mps       REAL,

  source          TEXT NOT NULL,

  /* GOOD or QUARANTINED. A phone that reports a jump of forty miles in eleven
     seconds has not driven forty miles. It has just re-acquired a signal. Such
     a sample is kept, because throwing away evidence makes a bug unprovable,
     but it is never the driver's current position and never reaches learning. */
  quality         TEXT NOT NULL DEFAULT 'GOOD',
  quality_reason  TEXT,

  /* The phone's own key for this sample. A queue that replays after a tunnel
     must not be able to write the same fix twice. */
  write_key       TEXT,

  created_at      TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_driver_locations_write_key
  ON driver_locations (write_key) WHERE write_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_driver_locations_session
  ON driver_locations (session_id, recorded_at);
CREATE INDEX IF NOT EXISTS idx_driver_locations_live
  ON driver_locations (driver_id, delivery_date, quality, recorded_at);


/* THE LIVE ETA, CACHED, BECAUSE IT COSTS MONEY.
 *
 * A location sample is a cheap write. Asking Google how long it now takes to
 * reach the next customer is a paid request, and a driver moving down a road
 * produces a sample every forty-five seconds. Recomputing on every sample would
 * turn one Saturday into thousands of Routes calls for an answer that changes
 * by seconds.
 *
 * So the two are separated: samples land here continuously, and the ETA is
 * recomputed only when the answer could have meaningfully changed — the target
 * changed, the driver has moved a material distance, or enough time has passed.
 * This table holds the last answer per driver per day, and what it was computed
 * from, so the Operator can show it, age it honestly, and decide whether asking
 * again is worth a request. */
CREATE TABLE IF NOT EXISTS driver_live_eta (
  id              TEXT PRIMARY KEY,
  driver_id       TEXT NOT NULL,
  delivery_date   TEXT NOT NULL,
  route_id        TEXT,
  route_version   INTEGER,

  computed_at     TEXT NOT NULL,
  /* The sample it was computed FROM, so a stale ETA is detectable without
     re-deriving it. */
  from_lat        REAL NOT NULL,
  from_lng        REAL NOT NULL,
  from_sample_at  TEXT NOT NULL,

  /* CUSTOMER | RELOAD | BARN — and which one. */
  target_kind     TEXT NOT NULL,
  target_ref      TEXT,
  target_name     TEXT,
  target_lat      REAL,
  target_lng      REAL,

  drive_seconds   INTEGER,
  distance_m      INTEGER,
  /* ROAD when Google answered. ESTIMATE when it could not and HSF fell back to
     the planned travel time. The Operator says which. */
  basis           TEXT NOT NULL,
  requests        INTEGER NOT NULL DEFAULT 0,

  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_live_eta_driver_day
  ON driver_live_eta (driver_id, delivery_date);
