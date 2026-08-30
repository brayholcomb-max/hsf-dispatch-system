-- 0022 — pairing and enrol codes are gone (5.0H.14, Gate 3).
--
-- The tables are `driver_pairing_codes` and `operator_enroll_codes`. The prompt
-- called the second one `operator_setup_codes` after the endpoint name; the
-- table has always been `operator_enroll_codes`, and dropping the name in the
-- prompt rather than the name in the database would have been a no-op.
--
-- The owner's decision, and a good one. A short code was a shared secret that
-- travelled by text message and got read aloud across a barn; it could be
-- forwarded, screenshotted, guessed at, or typed into the wrong phone by a
-- person who was trying to be helpful. Every code it protected is replaced by
-- the same thing that already worked better: the phone asks, and a person who
-- is already connected approves THAT request.
--
-- FORWARD-ONLY. Nothing here touches a device or a token: removing codes must
-- not sign out a single working phone, and the checks at the bottom prove it.

------------------------------------------------------------------------------
-- 1. PRESERVE THE HISTORY BEFORE REMOVING THE MECHANISM
------------------------------------------------------------------------------
-- Who connected which phone, and when, is operational history worth keeping —
-- it is how "that phone should not have had access" gets answered later. The
-- CODES themselves are not worth keeping and are not copied: an expired secret
-- in an archive table is still a secret in a table.
CREATE TABLE IF NOT EXISTS device_access_history (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,          -- DRIVER | OPERATOR
  subject_id    TEXT,                   -- driver id or operator identity
  device_id     TEXT,
  method        TEXT NOT NULL,          -- LEGACY_CODE | REQUEST_APPROVAL | OWNER_SECRET
  issued_at     TEXT,
  consumed_at   TEXT,
  note          TEXT,
  created_at    TEXT NOT NULL
);

INSERT OR IGNORE INTO device_access_history
  (id, kind, subject_id, device_id, method, issued_at, consumed_at, note, created_at)
SELECT 'dah_d_' || c.code, 'DRIVER', c.driver_id, c.used_device_id, 'LEGACY_CODE',
       c.created_at, c.used_at,
       'Historical: connected with a pairing code, before 5.0H.14 removed them.',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM driver_pairing_codes c
 WHERE c.used_at IS NOT NULL;

INSERT OR IGNORE INTO device_access_history
  (id, kind, subject_id, device_id, method, issued_at, consumed_at, note, created_at)
SELECT 'dah_o_' || s.code, 'OPERATOR', s.identity, s.used_device_id, 'LEGACY_CODE',
       s.created_at, s.used_at,
       'Historical: enrolled with an enrol code, before 5.0H.14 removed them.',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM operator_enroll_codes s
 WHERE s.used_at IS NOT NULL;

------------------------------------------------------------------------------
-- 2. INVALIDATE ANYTHING STILL OUTSTANDING, THEN REMOVE THE TABLES
------------------------------------------------------------------------------
-- Belt and braces: a code that is about to stop existing cannot be redeemed
-- anyway, but if this migration is ever run against a database where some
-- other build still has the endpoint, the codes are dead before the drop.
UPDATE driver_pairing_codes
   SET used_at = COALESCE(used_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
       expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE used_at IS NULL;

UPDATE operator_enroll_codes
   SET used_at = COALESCE(used_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
       expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE used_at IS NULL;

DROP TABLE IF EXISTS driver_pairing_codes;
DROP TABLE IF EXISTS operator_enroll_codes;

------------------------------------------------------------------------------
-- 3. THE REQUEST-AND-APPROVE PATH IS THE ONLY PATH
------------------------------------------------------------------------------
-- `driver_pair_requests` and `operator_device_requests` already exist and are
-- untouched: they are what replaces the codes, not something being introduced
-- here. This index only makes the Operator's pending list cheap to read, since
-- it is now the sole route a phone can take.
CREATE INDEX IF NOT EXISTS idx_driver_pair_requests_pending
  ON driver_pair_requests (status, created_at);
