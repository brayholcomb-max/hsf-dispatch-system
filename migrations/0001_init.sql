-- HSF shared data foundation — migration 0001 (Pass 5.0A)
--
-- Design rules for this schema:
--   * Text ids with a type prefix (drv_, ord_, rte_, stp_) so a stray id in a
--     log or payload is self-describing.
--   * Timestamps are ISO-8601 UTC strings ('2026-08-12T14:03:00.000Z').
--     SQLite has no date type; ISO strings sort correctly as text.
--   * Booleans are INTEGER 0/1.
--   * Money is always integer cents. Never floats. Matches pricing.js.
--   * Raw order source rows are append-only history and are NEVER deleted by
--     the app: no ON DELETE CASCADE points at raw_order_sources, and nothing
--     in the API issues a DELETE against it.
--
-- Every index below exists for one named query. No speculative indexes.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- drivers: the people who can be assigned a route.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS drivers (
  id              TEXT PRIMARY KEY,
  display_name    TEXT NOT NULL,
  phone           TEXT,
  active          INTEGER NOT NULL DEFAULT 1,
  training_status TEXT NOT NULL DEFAULT 'NEEDS_TRAINING',  -- NEEDS_TRAINING | IN_TRAINING | READY
  driver_tier     INTEGER NOT NULL DEFAULT 3,              -- 1 = first pick for a Saturday
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- Query: the SATURDAY screen lists assignable drivers, best pick first.
--   SELECT * FROM drivers WHERE active = 1 ORDER BY driver_tier, display_name
CREATE INDEX IF NOT EXISTS idx_drivers_assignable
  ON drivers (active, driver_tier, display_name);

-- ---------------------------------------------------------------------------
-- driver_devices: one row per phone that may pull a route.
-- Only the SHA-256 hash of the device token is stored. The plaintext token
-- exists exactly once, at creation time, and is shown to the operator then.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS driver_devices (
  id                TEXT PRIMARY KEY,
  driver_id         TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  device_token_hash TEXT NOT NULL,
  label             TEXT,
  active            INTEGER NOT NULL DEFAULT 1,
  last_seen_at      TEXT,
  created_at        TEXT NOT NULL
);

-- Query: EVERY authenticated driver request does exactly this lookup.
--   SELECT driver_id FROM driver_devices WHERE device_token_hash = ? AND active = 1
-- UNIQUE also guarantees two devices can never share one token.
CREATE UNIQUE INDEX IF NOT EXISTS idx_driver_devices_token
  ON driver_devices (device_token_hash);

-- Query: list/revoke the devices belonging to one driver.
CREATE INDEX IF NOT EXISTS idx_driver_devices_driver
  ON driver_devices (driver_id);

-- ---------------------------------------------------------------------------
-- raw_order_sources: append-only history of every inbound order row, exactly
-- as received (website form, sheet row, phone call typed by the operator).
-- Canonicalization NEVER edits or deletes these; it only points them at the
-- canonical order it decided they belong to.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS raw_order_sources (
  id                 TEXT PRIMARY KEY,
  source_type        TEXT NOT NULL,          -- WEBSITE | SHEET | PHONE | TEXT | MANUAL
  source_key         TEXT,                   -- provider row id / submission id when one exists
  source_timestamp   TEXT,                   -- when the customer submitted, per the source
  raw_fingerprint    TEXT NOT NULL,          -- hash of normalized identity+order fields
  imported_at        TEXT NOT NULL,
  raw_payload_json   TEXT NOT NULL,          -- verbatim payload, never rewritten
  canonical_order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  review_flag        INTEGER NOT NULL DEFAULT 0,  -- 1 = ambiguous, operator must look
  review_reason      TEXT
);

-- Query: re-importing the same provider row must be a no-op.
--   SELECT id FROM raw_order_sources WHERE source_type = ? AND source_key = ?
-- Partial index so the many rows with no source_key (phone orders) do not
-- collide with each other on NULL.
CREATE UNIQUE INDEX IF NOT EXISTS idx_raw_source_key
  ON raw_order_sources (source_type, source_key)
  WHERE source_key IS NOT NULL;

-- Query: duplicate detection compares an incoming row's fingerprint to recent ones.
CREATE INDEX IF NOT EXISTS idx_raw_fingerprint
  ON raw_order_sources (raw_fingerprint);

-- Query: the ORDERS review queue.
--   SELECT * FROM raw_order_sources WHERE review_flag = 1
CREATE INDEX IF NOT EXISTS idx_raw_review
  ON raw_order_sources (review_flag);

-- ---------------------------------------------------------------------------
-- orders: the CANONICAL order. One row per real delivery the business owes,
-- no matter how many raw rows described it.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS orders (
  id                TEXT PRIMARY KEY,
  canonical_key     TEXT NOT NULL,
  customer_name     TEXT NOT NULL,
  phone             TEXT,
  email             TEXT,
  address           TEXT,
  package           TEXT,          -- FRESHMAN | SOPHOMORE | JUNIOR | SENIOR | CUSTOM
  service           TEXT,          -- STACKED | DUMPED
  amount_due_cents  INTEGER,       -- NULL = price from the standard/count at delivery
  expected_home     TEXT,          -- YES | NO | UNKNOWN
  review_status     TEXT,          -- ASK | ALREADY | UNKNOWN
  placement_access  TEXT,
  time_window       TEXT,          -- MORNING | AFTERNOON | ''
  time_commitment   TEXT,
  notes             TEXT,
  order_status      TEXT NOT NULL DEFAULT 'NEW',  -- NEW | ACKNOWLEDGED | ASSIGNED | COMPLETED | CANCELED
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

-- Query: the dedupe anchor. Canonicalization looks up an existing order by key
-- before creating one, and UNIQUE makes a race impossible.
--   SELECT * FROM orders WHERE canonical_key = ?
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_canonical_key
  ON orders (canonical_key);

-- Query: the ORDERS screen lists by status, newest first.
--   SELECT * FROM orders WHERE order_status = ? ORDER BY created_at DESC
CREATE INDEX IF NOT EXISTS idx_orders_status
  ON orders (order_status, created_at);

-- Query: "has this customer ordered before?" during duplicate review.
CREATE INDEX IF NOT EXISTS idx_orders_phone
  ON orders (phone);

-- ---------------------------------------------------------------------------
-- routes: one driver's day.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS routes (
  id          TEXT PRIMARY KEY,
  route_date  TEXT NOT NULL,                     -- YYYY-MM-DD
  driver_id   TEXT NOT NULL REFERENCES drivers(id) ON DELETE RESTRICT,
  status      TEXT NOT NULL DEFAULT 'DRAFT',     -- DRAFT | APPROVED | CANCELED
  approved_at TEXT,
  version     INTEGER NOT NULL DEFAULT 0,        -- bumps on every approve
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Query: one route per driver per day — the operator cannot accidentally
-- create a second Saturday route for the same driver.
CREATE UNIQUE INDEX IF NOT EXISTS idx_routes_driver_day
  ON routes (route_date, driver_id);

-- Query: the driver's current-route endpoint.
--   SELECT * FROM routes WHERE driver_id = ? AND status = 'APPROVED'
--     AND route_date >= ? ORDER BY route_date LIMIT 1
CREATE INDEX IF NOT EXISTS idx_routes_driver_status_date
  ON routes (driver_id, status, route_date);

-- ---------------------------------------------------------------------------
-- route_stops: an order placed at a position on a route.
-- operational_snapshot_json is frozen at approve time: exactly the fields the
-- Driver app needs, so later edits to the order never silently change a route
-- a driver already downloaded.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS route_stops (
  id                        TEXT PRIMARY KEY,
  route_id                  TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  order_id                  TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  stop_sequence             INTEGER NOT NULL,
  operational_snapshot_json TEXT,
  status                    TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING | COMPLETE | SKIPPED | CANCELED
  version                   INTEGER NOT NULL DEFAULT 0,
  created_at                TEXT NOT NULL,
  updated_at                TEXT NOT NULL
);

-- Query: the same canonical order can never be placed twice on one route.
-- This is the schema-level half of the duplicate-delivery guarantee (the API
-- also refuses an order already assigned to another route on the same date).
CREATE UNIQUE INDEX IF NOT EXISTS idx_route_stops_route_order
  ON route_stops (route_id, order_id);

-- Query: read a route in driving order.
--   SELECT * FROM route_stops WHERE route_id = ? ORDER BY stop_sequence
-- Deliberately NOT unique: reordering stops would collide mid-update.
CREATE INDEX IF NOT EXISTS idx_route_stops_sequence
  ON route_stops (route_id, stop_sequence);

-- Query: "is this order already on a route?" before assigning it.
CREATE INDEX IF NOT EXISTS idx_route_stops_order
  ON route_stops (order_id);

-- ---------------------------------------------------------------------------
-- completion_events: append-only facts reported by a driver device.
-- event_id is the PRIMARY KEY, which is what makes retries idempotent: the
-- same event posted five times inserts once.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS completion_events (
  event_id           TEXT PRIMARY KEY,
  route_stop_id      TEXT NOT NULL REFERENCES route_stops(id) ON DELETE CASCADE,
  event_type         TEXT NOT NULL,   -- ARRIVED | DELIVERED | PAYMENT | REVIEW | PHOTO | COMPLETE | EXCEPTION
  event_payload_json TEXT,
  client_created_at  TEXT,
  server_received_at TEXT NOT NULL
);

-- Query: rebuild one stop's history / show the operator what happened.
--   SELECT * FROM completion_events WHERE route_stop_id = ? ORDER BY server_received_at
CREATE INDEX IF NOT EXISTS idx_events_stop
  ON completion_events (route_stop_id, server_received_at);

-- ---------------------------------------------------------------------------
-- payment_status: current money state per stop. One row per stop (upsert), so
-- a replayed PAYMENT event cannot create a second payment fact.
-- verified_amount_cents stays NULL when the driver could not verify it —
-- the app never invents an amount.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payment_status (
  route_stop_id         TEXT PRIMARY KEY REFERENCES route_stops(id) ON DELETE CASCADE,
  method                TEXT,          -- CASH | CHECK | VENMO | ZELLE | UNPAID
  verified_amount_cents INTEGER,       -- NULL = not verified by the driver
  reconciliation_status TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING | RECONCILED | SHORT | FLAGGED
  updated_at            TEXT NOT NULL
);

-- Query: the MONEY screen — what still needs reconciling.
CREATE INDEX IF NOT EXISTS idx_payment_reconciliation
  ON payment_status (reconciliation_status);

-- ---------------------------------------------------------------------------
-- exceptions: the only things that should interrupt the operator.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS exceptions (
  id            TEXT PRIMARY KEY,
  route_stop_id TEXT REFERENCES route_stops(id) ON DELETE CASCADE,
  severity      TEXT NOT NULL DEFAULT 'INFO',   -- INFO | WARN | CRITICAL
  type          TEXT NOT NULL,
  message       TEXT,
  resolved      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  resolved_at   TEXT
);

-- Query: the PROBLEMS screen — open items, worst first.
--   SELECT * FROM exceptions WHERE resolved = 0 ORDER BY severity, created_at
CREATE INDEX IF NOT EXISTS idx_exceptions_open
  ON exceptions (resolved, severity, created_at);

-- ---------------------------------------------------------------------------
-- audit_log: who changed what. Written by operator mutations and by driver
-- event ingestion, so a disputed delivery has a paper trail.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  actor_type  TEXT NOT NULL,     -- OPERATOR | DRIVER | SYSTEM
  actor_id    TEXT,
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT,
  before_json TEXT,
  after_json  TEXT,
  created_at  TEXT NOT NULL
);

-- Query: "show me everything that happened to this route/order/stop."
CREATE INDEX IF NOT EXISTS idx_audit_entity
  ON audit_log (entity_type, entity_id, created_at);
