-- HSF 5.0E — approve-once identity. ADDITIVE ONLY.
--
-- The owner does not want to hand out codes. A driver picks their own name and
-- asks; an already-trusted Operator phone approves. The code paths are kept as
-- fallback and emergency recovery, not as the daily experience.
--
-- SECURITY, stated plainly because it is the whole point of this table:
-- selecting a name is IDENTIFICATION, never AUTHORIZATION. A route carries a
-- customer's address and what is happening at their house right now, so the
-- only thing a name gets you is a pending request. The Operator's approval is
-- the trust step, and nothing about the route is readable before it.
--
-- The requesting phone proves it is the same phone at collection time with a
-- high-entropy nonce it generated and never sent in the clear — only its
-- SHA-256 hash is stored here, exactly like every other credential in this
-- system.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- A driver phone asking to be paired.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS driver_pair_requests (
  id             TEXT PRIMARY KEY,
  driver_id      TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  nonce_hash     TEXT NOT NULL,          -- SHA-256 of the requesting phone's secret
  device_label   TEXT,                   -- "iPhone · Safari", supplied by the phone
  client_hint    TEXT,                   -- coarse origin hint for rate limiting only
  status         TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING|APPROVED|DENIED|EXPIRED|CONSUMED
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL,
  approved_at    TEXT,
  approved_by    TEXT,                   -- BRAY | OPERATOR
  denied_at      TEXT,
  denied_by      TEXT,
  consumed_at    TEXT,
  issued_device_id TEXT                  -- the driver_devices row this produced
);

-- The collection query: a phone polls with its own nonce and nothing else.
CREATE UNIQUE INDEX IF NOT EXISTS idx_dpr_nonce ON driver_pair_requests (nonce_hash);
-- The Operator's queue.
CREATE INDEX IF NOT EXISTS idx_dpr_pending ON driver_pair_requests (status, created_at);
-- Rate limiting, and "is this phone already asking?"
CREATE INDEX IF NOT EXISTS idx_dpr_driver ON driver_pair_requests (driver_id, status, created_at);

-- ---------------------------------------------------------------------------
-- An OPERATOR phone asking to be enrolled, so Bray can approve Harlan's phone
-- and neither has to type the long secret again.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS operator_pair_requests (
  id             TEXT PRIMARY KEY,
  identity       TEXT NOT NULL,          -- BRAY | OPERATOR (Harlan)
  nonce_hash     TEXT NOT NULL,
  device_label   TEXT,
  client_hint    TEXT,
  status         TEXT NOT NULL DEFAULT 'PENDING',
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL,
  approved_at    TEXT,
  approved_by    TEXT,
  denied_at      TEXT,
  denied_by      TEXT,
  consumed_at    TEXT,
  issued_device_id TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_opr_nonce ON operator_pair_requests (nonce_hash);
CREATE INDEX IF NOT EXISTS idx_opr_pending ON operator_pair_requests (status, created_at);
