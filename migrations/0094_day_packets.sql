-- 0094 — THE DAY PACKET: DRIVER GROUP TEXT AND LYLE TEXT, DRAFTED FROM THE PLAN AS SENT.
--
-- NOT DESTRUCTIVE. Two new tables, nothing altered, no row rewritten, nothing that is legal today
-- becomes illegal. Neither table is a planning input: no planning-authority trigger watches them, so
-- writing a packet or an equipment exception can never invalidate a plan token or a sent day.
--
-- WHAT THIS IS FOR. After APPROVE & SEND succeeds, HSF drafts two texts from the EXACT plan that
-- was sent (the plan_versions row it names): one for the drivers' group chat and one for Lyle. HSF
-- sends nothing. This table is the record of THAT DRAFT and of whether a person sent it:
--
--   status NOT_SENT   the draft exists (generated_at, plan_version); nobody has said they sent it.
--                     COPY and OPEN MESSAGES never change this.
--   status SENT       a person pressed I SENT IT (sent_at, sent_by), with the exact words they sent
--                     (sent_text). Written once per (date, kind, fingerprint): a second tap is a no-op.
--
-- THE FINGERPRINT is a hash of the draft's own words (without the optional weather line). The plan
-- changing in a way that changes those words changes the fingerprint; a SENT row whose fingerprint is
-- no longer the day's is shown STALE, NEW PLAN, and is never rewritten: the old text stays as the
-- record of what was actually sent. Same semantics as the customer-message send log
-- (communication_events): explicit I SENT IT only, honest sent_at, body exactly as sent, one actor.
--
-- THE EQUIPMENT EXCEPTION is one tiny date-specific record: "this driver has HSF's wheelbarrow and/or
-- strap on this date". Not an inventory system: no item list, no custody, no history beyond the row.

CREATE TABLE IF NOT EXISTS day_packets (
  id              TEXT PRIMARY KEY,
  delivery_date   TEXT NOT NULL,
  kind            TEXT NOT NULL,                       -- DRIVER_GROUP | LYLE
  plan_version    INTEGER,                             -- plan_versions.version the draft was built from
  fingerprint     TEXT NOT NULL,                       -- hash of the draft's words, weather line excluded
  text            TEXT NOT NULL,                       -- the draft as generated (markers included)
  generated_at    TEXT NOT NULL,
  generated_by    TEXT,
  status          TEXT NOT NULL DEFAULT 'NOT_SENT',    -- NOT_SENT | SENT
  sent_at         TEXT,
  sent_by         TEXT,
  sent_text       TEXT,                                -- exactly what the person said they sent
  superseded_at   TEXT,                                -- a NOT_SENT draft replaced by a newer one
  data_mode       TEXT NOT NULL DEFAULT 'PRODUCTION'
);
CREATE INDEX IF NOT EXISTS idx_day_packets_day ON day_packets (delivery_date, kind, generated_at);
-- Saying I SENT IT twice for the same words is not sending it twice.
CREATE UNIQUE INDEX IF NOT EXISTS uq_day_packets_sent ON day_packets (delivery_date, kind, fingerprint) WHERE status = 'SENT';

CREATE TABLE IF NOT EXISTS day_packet_equipment (
  id               TEXT PRIMARY KEY,
  delivery_date    TEXT NOT NULL,
  driver_id        TEXT NOT NULL,
  hsf_wheelbarrow  INTEGER NOT NULL DEFAULT 0,         -- this driver uses HSF's wheelbarrow on this date
  hsf_strap        INTEGER NOT NULL DEFAULT 0,         -- this driver uses HSF's strap on this date
  note             TEXT,
  updated_at       TEXT NOT NULL,
  updated_by       TEXT,
  UNIQUE (delivery_date, driver_id)
);
