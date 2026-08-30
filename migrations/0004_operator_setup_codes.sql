-- HSF 5.0C.1 — short one-time SETUP CODES for enrolling an operator phone.
-- ADDITIVE ONLY.
--
-- Why: enrolling a phone required typing the long high-entropy admin secret on
-- a touch keyboard, which is exactly the friction the driver pairing flow was
-- built to remove. An operator now gets the same 6-character code treatment.
-- The admin secret still works, and is still what mints these codes.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS operator_enroll_codes (
  code           TEXT PRIMARY KEY,          -- short, uppercase, no O/0/I/1
  identity       TEXT NOT NULL,             -- BRAY | OPERATOR
  label          TEXT,
  expires_at     TEXT NOT NULL,
  used_at        TEXT,
  used_device_id TEXT,
  created_at     TEXT NOT NULL,
  created_by     TEXT
);
CREATE INDEX IF NOT EXISTS idx_openroll_open ON operator_enroll_codes (used_at, expires_at);
