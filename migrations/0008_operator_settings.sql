-- HSF 5.0F — Operator-configurable settings. ADDITIVE ONLY.
--
-- Business timing belongs to the owner, not to a constant in the source. The
-- day-before send-by time and how long an unacknowledged order may sit are the
-- first two: they have sensible conservative defaults, and Bray or Harlan can
-- change them without a deploy.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS operator_settings (
  key         TEXT PRIMARY KEY,
  value_json  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT
);

-- Defaults are written on first read if the row is absent, so an empty table is
-- a valid state rather than a missing-configuration error.
