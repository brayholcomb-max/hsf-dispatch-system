-- HSF 5.0D — foundation for Operator push notifications. ADDITIVE ONLY.
--
-- STATUS: storage + API only. Nothing can actually be delivered yet, and the
-- Operator app deliberately does NOT offer an "enable notifications" button —
-- a button that promises alerts which never arrive is worse than no button.
--
-- What is still missing to make this live is written down in
-- docs/PUSH_NOTIFICATIONS.md: a VAPID key pair, the private key stored as a
-- Cloudflare secret, and a sender that signs the request to the push service.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id                TEXT PRIMARY KEY,
  operator_device_id TEXT REFERENCES operator_devices(id) ON DELETE CASCADE,
  identity          TEXT NOT NULL,          -- BRAY | OPERATOR
  endpoint          TEXT NOT NULL,          -- the push service URL for this phone
  p256dh            TEXT NOT NULL,          -- client public key
  auth              TEXT NOT NULL,          -- client auth secret
  categories_json   TEXT,                   -- which alert categories this phone wants
  active            INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL,
  last_used_at      TEXT,
  last_error        TEXT
);

-- One row per endpoint: re-subscribing the same phone updates rather than stacks.
CREATE UNIQUE INDEX IF NOT EXISTS idx_push_endpoint ON push_subscriptions (endpoint);
CREATE INDEX IF NOT EXISTS idx_push_active ON push_subscriptions (active, identity);
