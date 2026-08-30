-- HSF Pass 5.0C — connected Driver release + real Operator install.
-- ADDITIVE ONLY. No drops, no rewrites. Safe to apply to the 5.0B database.
-- Backup first: see docs/LOCAL_BACKEND_TESTING.md (row-level JSON checkpoint).

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- 1. OPERATOR DEVICES — so the operator never pastes a long token again.
--
-- Enrollment (once per device) requires the high-entropy admin secret. The
-- server then issues a separate high-entropy OPERATOR DEVICE TOKEN and stores
-- only its SHA-256 hash. The phone keeps the token; day to day the human only
-- sees the local 3131 PIN gate.
--
-- 3131 is NEVER sent to the server and is NEVER an API credential. It only
-- unlocks the locally-stored device token.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS operator_devices (
  id                TEXT PRIMARY KEY,
  identity          TEXT NOT NULL,              -- BRAY | OPERATOR
  label             TEXT,
  device_token_hash TEXT NOT NULL,
  active            INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL,
  last_seen_at      TEXT,
  revoked_at        TEXT
);
-- Query: every authenticated operator request resolves the token by hash.
CREATE UNIQUE INDEX IF NOT EXISTS idx_opdev_token ON operator_devices (device_token_hash);
CREATE INDEX IF NOT EXISTS idx_opdev_active ON operator_devices (active, identity);

-- ---------------------------------------------------------------------------
-- 2. DRIVER PAIRING CODES — short-lived, single-use.
-- The driver types a 6-character code once; the phone receives its real
-- high-entropy device token in exchange. No driver ever types a bearer token.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS driver_pairing_codes (
  code          TEXT PRIMARY KEY,               -- short, uppercase, unambiguous
  driver_id     TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  label         TEXT,
  expires_at    TEXT NOT NULL,
  used_at       TEXT,
  used_device_id TEXT,
  created_at    TEXT NOT NULL,
  created_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_pairing_driver ON driver_pairing_codes (driver_id, used_at);

-- ---------------------------------------------------------------------------
-- 3. DRIVER ROSTER additions.
-- `preferred_group` is Operator-controlled data. Analytics may RECOMMEND a
-- change; nothing changes membership silently.
-- ---------------------------------------------------------------------------
ALTER TABLE drivers ADD COLUMN preferred_group INTEGER NOT NULL DEFAULT 0;
ALTER TABLE drivers ADD COLUMN role TEXT;               -- DRIVER | SPLITTER | BOTH
ALTER TABLE drivers ADD COLUMN notes TEXT;

-- Training history is preserved: a driver moving READY is an event, not an edit.
CREATE TABLE IF NOT EXISTS training_events (
  id            TEXT PRIMARY KEY,
  driver_id     TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  route_stop_id TEXT REFERENCES route_stops(id) ON DELETE SET NULL,
  event_type    TEXT NOT NULL,   -- SUPERVISED_ASSIGNED | RESULT_PASS | RESULT_NEEDS_MORE | STATUS_CHANGE
  from_status   TEXT,
  to_status     TEXT,
  supervisor    TEXT,
  note          TEXT,
  created_at    TEXT NOT NULL,
  created_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_training_driver ON training_events (driver_id, created_at);

-- A stop may be explicitly flagged as a supervised training delivery. This does
-- NOT make the driver READY, and it keeps the delivery out of baselines later.
ALTER TABLE route_stops ADD COLUMN supervised_training INTEGER NOT NULL DEFAULT 0;
ALTER TABLE route_stops ADD COLUMN supervisor TEXT;

-- ---------------------------------------------------------------------------
-- 4. ORDER MODEL — first-class operational fields the Operator can edit.
-- custom_pieces is canonical order data, not a note.
-- ---------------------------------------------------------------------------
ALTER TABLE orders ADD COLUMN custom_pieces INTEGER;
ALTER TABLE orders ADD COLUMN amount_override_cents INTEGER;   -- explicit, with a reason
ALTER TABLE orders ADD COLUMN amount_override_reason TEXT;
ALTER TABLE orders ADD COLUMN requested_date TEXT;             -- what the customer asked for
ALTER TABLE orders ADD COLUMN planned_date TEXT;               -- what HSF scheduled
ALTER TABLE orders ADD COLUMN payment_preference TEXT;         -- CASH | CHECK | VENMO | ZELLE
ALTER TABLE orders ADD COLUMN burn_by_context TEXT;            -- "when do you need to burn it by?"
ALTER TABLE orders ADD COLUMN title TEXT;                      -- only if the operator knows it

-- Query: the SATURDAY board plans one day at a time.
CREATE INDEX IF NOT EXISTS idx_orders_planned ON orders (planned_date, order_status);

-- ---------------------------------------------------------------------------
-- 5. ROUTE/ORDER CHANGE after approval — never a silent mutation.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_changes (
  id             TEXT PRIMARY KEY,
  order_id       TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  route_stop_id  TEXT REFERENCES route_stops(id) ON DELETE SET NULL,
  field          TEXT NOT NULL,
  before_value   TEXT,
  after_value    TEXT,
  affects_route  INTEGER NOT NULL DEFAULT 0,
  needs_reapproval INTEGER NOT NULL DEFAULT 0,
  actor_type     TEXT NOT NULL,
  actor_id       TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_changes_order ON order_changes (order_id, created_at);
