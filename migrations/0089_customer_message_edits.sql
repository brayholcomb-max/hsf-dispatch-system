-- 0089 (customer-messaging-1): THE OWNER'S OWN WORDS FOR A CUSTOMER MESSAGE.
--
-- Numbered 0089 on purpose: 0084, 0085 and 0086 are reserved by parked branches
-- (profit-sensors, driver-certification, unattended-delivery), 0087 is live, and
-- driver-native-1 proposed 0088 for phone motion.
--
-- WHY A TABLE AT ALL. Every customer message HSF prepares is DERIVED: the day-before
-- text from the approved route, the follow-up from the delivery, the reorder ask from
-- last season. What was sent is already recorded (communication_events, with its
-- idempotency keys), what a customer was promised is already recorded
-- (customer_message_snapshots), and opt-outs are already recorded
-- (contact_consent_events). None of that is duplicated here.
--
-- The one thing nothing recorded is a person EDITING a draft. Without it an edit lives
-- only on one phone until the next refresh, the other owner never sees it, and a
-- rebuilt draft silently overwrites it. So this table holds exactly that: the edited
-- words, who wrote them, and the draft version (a fingerprint of the facts the draft
-- was built from) they were written against. When the facts move on, the queue says
-- DRAFT MAY BE STALE and offers REBUILD DRAFT or KEEP MY EDIT. It never chooses.
--
-- APPEND-ONLY. An edit, a keep and a rebuild are each a new row. The latest row for a
-- message key is the current answer, and a REBUILD row means "use the built draft".

CREATE TABLE IF NOT EXISTS customer_message_edits (
  id              TEXT PRIMARY KEY,
  -- One message: its type and what it is about, e.g. FOLLOW_UP:<order id>,
  -- DAY_BEFORE:<route stop id>, REORDER:<reorder opportunity id>.
  message_key     TEXT NOT NULL,
  type            TEXT NOT NULL,
  order_id        TEXT,
  route_stop_id   TEXT,
  reorder_id      TEXT,
  action          TEXT NOT NULL CHECK (action IN ('EDIT', 'KEEP', 'REBUILD')),
  -- The words the owner wants sent. NULL only on a REBUILD row.
  edited_text     TEXT,
  -- The draft version the edit was made against, and the built draft at that moment.
  basis_version   TEXT NOT NULL,
  basis_text      TEXT,
  edited_by       TEXT NOT NULL,
  edited_at       TEXT NOT NULL,
  data_mode       TEXT NOT NULL DEFAULT 'PRODUCTION',
  CHECK (action = 'REBUILD' OR (edited_text IS NOT NULL AND length(edited_text) > 0))
);

CREATE INDEX IF NOT EXISTS idx_message_edits_key ON customer_message_edits (message_key, edited_at);

DROP TRIGGER IF EXISTS trg_message_edits_append_only;
CREATE TRIGGER trg_message_edits_append_only
BEFORE UPDATE ON customer_message_edits FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'customer_message_edits is append-only');
END;
