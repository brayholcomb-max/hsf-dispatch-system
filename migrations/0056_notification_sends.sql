-- 5.0H.64 — WHAT HAS ALREADY BEEN BUZZED ABOUT.
--
-- A scheduler that runs every fifteen minutes and a follow-up that stays due
-- until somebody sends a text are a bad combination without a ledger: the same
-- obligation would light up a lock screen ninety-six times a day. The owner
-- would turn notifications off, and then the one that mattered would be the one
-- he never saw.
--
-- So a notification is recorded against the thing it was about. One row per
-- (subject, category), written before the obligation is closed and outliving
-- it, because the point is to remember having buzzed even after the reason is
-- gone.
--
-- DELIBERATELY NON-PII. The subject is a route stop id. There is no customer
-- name, phone, address or amount here, and there is none in the notification
-- either — HSF sends a bodiless push and the service worker supplies a fixed
-- sentence, so there is no payload for anything to leak into.

CREATE TABLE IF NOT EXISTS notification_sends (
  id             TEXT PRIMARY KEY,
  category       TEXT NOT NULL,        -- CUSTOMER_FOLLOW_UP_DUE | ...
  subject_type   TEXT NOT NULL,        -- route_stop | order | route
  subject_id     TEXT NOT NULL,
  sent_at        TEXT NOT NULL,
  -- How many subscriptions were attempted and how many took it. A send that
  -- reached nobody is still recorded, because retrying it every quarter hour
  -- for ever is the spam this table exists to prevent.
  attempted      INTEGER NOT NULL DEFAULT 0,
  delivered      INTEGER NOT NULL DEFAULT 0,
  last_error     TEXT,
  created_at     TEXT NOT NULL
);

-- The dedupe key. One buzz per thing per category, for ever.
CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_subject
  ON notification_sends (category, subject_type, subject_id);
