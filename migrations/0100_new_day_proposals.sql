-- 0100 — MOVE TO A DAY: THE PROPOSAL, AND WHAT THE CUSTOMER SAID (operator-release-b-3, Operator 5.0H.120.7; owner 2026-10-12).
--
-- An Operator action on an order: "Move to a day". The app drafts the text ("Would Sunday, October 18 work for your delivery? If so,
-- what's the earliest and latest time that works for you?"), the sender sends it from Google Voice, and I SENT IT records ONE
-- communication_events row (type NEW_DAY_PROPOSED, the exact words) and ONE row here, which is the machine-readable part the event
-- table has no column for: the day that was proposed, who proposed it, and the customer's answer.
--
--   OPEN       answer IS NULL                            the order is in the WAITING box as "waiting on a new day"
--   YES        the day works                             planned_date is set to proposed_date (the existing move path), an optional window recorded
--   OTHER_DAY  they gave another day, which Bray typed   the order moves to the day they gave
--   NO         it does not work, no other day given      nothing about the order changes; the row leaves the box
--   SUPERSEDED a newer proposal for the same order replaced it
--
-- At most ONE open proposal per order (the partial unique index): proposing again closes the old one first, in the same batch.
-- Nothing here changes a price. A proposal alone moves nothing; only an answer does.
CREATE TABLE IF NOT EXISTS new_day_proposals (
  id               TEXT PRIMARY KEY,
  order_id         TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  proposed_date    TEXT NOT NULL,                 -- YYYY-MM-DD, the day the text asked about
  proposed_by      TEXT,                          -- OPERATOR (Lyle) or BRAY: who sent it
  proposed_at      TEXT NOT NULL,
  communication_id TEXT,                          -- the NEW_DAY_PROPOSED communication_events row
  body_text        TEXT,                          -- exactly what was sent
  answer           TEXT CHECK (answer IS NULL OR answer IN ('YES', 'OTHER_DAY', 'NO', 'SUPERSEDED')),
  answered_at      TEXT,
  answered_by      TEXT,
  answer_date      TEXT,                          -- OTHER_DAY: the day they gave
  answer_note      TEXT,
  data_mode        TEXT NOT NULL DEFAULT 'PRODUCTION'
);
CREATE INDEX IF NOT EXISTS idx_ndp_order ON new_day_proposals (order_id, proposed_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ndp_one_open ON new_day_proposals (order_id) WHERE answer IS NULL;
