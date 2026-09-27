-- 0078 — REPEAT REVENUE 1: the reorder queue and the opt-out log (2026-09-27).
--
-- Design: docs/REPEAT_REVENUE_1_DESIGN.md. Nothing here sends anything. HSF drafts a reorder
-- text for a past paid customer; a person copies it, sends it from their own phone, and taps
-- I SENT IT. Owner defaults 2026-09-27: timing BOTH (around the same time last season, and time
-- since the last paid order), no discount, approval queue first.
--
-- One opportunity per phone per season (July to June). States are the lifecycle; the outcome
-- columns are the learning record. Nothing is deleted: SKIPPED, SUPPRESSED and EXPIRED rows are
-- evidence of what did not convert.
CREATE TABLE IF NOT EXISTS reorder_opportunities (
  id                      TEXT PRIMARY KEY,
  phone_key               TEXT NOT NULL,
  season                  TEXT NOT NULL,
  anchor_order_id         TEXT REFERENCES orders(id) ON DELETE SET NULL,
  evidence                TEXT NOT NULL,
  evidence_ref            TEXT,
  state                   TEXT NOT NULL DEFAULT 'ELIGIBLE' CHECK (state IN
                            ('ELIGIBLE','DRAFTED','APPROVED','SENT_MANUALLY',
                             'SKIPPED','SUPPRESSED','EXPIRED')),
  blocker                 TEXT,
  suppress_reason         TEXT,
  trigger_model           TEXT,
  eligible_on             TEXT,
  window_closes_on        TEXT,
  anniversary_date        TEXT,
  elapsed_due_date        TEXT,
  last_paid_date          TEXT,
  last_package            TEXT,
  last_amount_cents       INTEGER,
  seasons_bought          INTEGER,
  paid_orders             INTEGER,
  days_since_last         INTEGER,
  policy_json             TEXT NOT NULL,
  approved_at             TEXT,
  approved_by             TEXT,
  sent_at                 TEXT,
  sent_by                 TEXT,
  sent_comm_id            TEXT,
  offer_code              TEXT,
  response                TEXT,
  response_text           TEXT,
  response_at             TEXT,
  converted_order_id      TEXT REFERENCES orders(id) ON DELETE SET NULL,
  converted_at            TEXT,
  days_to_order           INTEGER,
  converted_package       TEXT,
  converted_revenue_cents INTEGER,
  discount_used_cents     INTEGER,
  data_mode               TEXT NOT NULL DEFAULT 'PRODUCTION',
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL,
  UNIQUE (phone_key, season, data_mode)
);
CREATE INDEX IF NOT EXISTS idx_reorder_state ON reorder_opportunities (data_mode, state, eligible_on);
CREATE INDEX IF NOT EXISTS idx_reorder_phone ON reorder_opportunities (phone_key);

-- Append-only consent and opt-out log, per phone. Current state = the latest row per
-- (phone, scope). A literal STOP is recorded as ALL_TEXT; "not interested" as MARKETING_TEXT.
CREATE TABLE IF NOT EXISTS contact_consent_events (
  id              TEXT PRIMARY KEY,
  phone_key       TEXT NOT NULL,
  scope           TEXT NOT NULL CHECK (scope IN ('MARKETING_TEXT','ALL_TEXT')),
  action          TEXT NOT NULL CHECK (action IN ('OPT_OUT','OPT_IN_WRITTEN','WRONG_NUMBER')),
  method          TEXT NOT NULL,
  evidence_text   TEXT,
  source_comm_id  TEXT,
  recorded_by     TEXT NOT NULL,
  occurred_at     TEXT NOT NULL,
  recorded_at     TEXT NOT NULL,
  data_mode       TEXT NOT NULL DEFAULT 'PRODUCTION'
);
CREATE INDEX IF NOT EXISTS idx_consent_phone ON contact_consent_events (phone_key, scope, occurred_at);
