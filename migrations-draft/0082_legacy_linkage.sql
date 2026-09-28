-- 0082 — LEGACY LINKAGE 1: last season's paid history as read-only evidence (DRAFT, 2026-09-28).
--
-- DRAFT. NOT APPLIED ANYWHERE. This file lives in migrations-draft/ on purpose, OUTSIDE
-- migrations/, because everything in migrations/ is applied by the release gate and must have run
-- on production before deploy-to-cloudflare.sh will ship. A draft there would either block the
-- next unrelated deploy or be applied to production without a release. The only database this
-- file has touched is the in-memory one in tests/backend/legacy-linkage-import.test.mjs.
-- To release it: move it to migrations/ with the next free number, classify both tables in
-- functions/api/operator/export.js, and ship it in a gated release with owner approval.
--
-- Design: docs/LEGACY_LINKAGE_1_DESIGN.md. Nothing here is revenue and nothing here is consent.
-- A link says only "this phone is the person who paid this ledger row". Every Repeat Revenue
-- rule (opt-out, open issue, money owed, open order, 18 months, one ask a season) still applies.
-- Only adds tables, indexes and guard triggers. Drops nothing, rewrites nothing.

-- The owner's Revenue Track rows, as EVIDENCE. Never revenue. Never updated.
-- fingerprint is the review export's ledger reference, ledger:<tab>:r<row>:<8-hex content hash>.
-- name_text exists for the operator review card and is left NULL by the dry-run importer.
CREATE TABLE IF NOT EXISTS legacy_ledger_rows (
  id                 TEXT PRIMARY KEY,
  fingerprint        TEXT NOT NULL UNIQUE,
  ledger_tab         TEXT NOT NULL,
  ledger_row_index   INTEGER,
  content_hash       TEXT NOT NULL,
  name_text          TEXT,
  ledger_date        TEXT,
  package_text       TEXT,
  due_cents          INTEGER,
  paid_cents         INTEGER,
  canceled           INTEGER NOT NULL DEFAULT 0 CHECK (canceled IN (0,1)),
  free               INTEGER NOT NULL DEFAULT 0 CHECK (free IN (0,1)),
  no_contact         INTEGER NOT NULL DEFAULT 0 CHECK (no_contact IN (0,1)),
  source             TEXT NOT NULL,
  import_batch       TEXT NOT NULL,
  provenance         TEXT NOT NULL,
  data_mode          TEXT NOT NULL DEFAULT 'PRODUCTION',
  created_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_legacy_ledger_batch ON legacy_ledger_rows (import_batch);

-- Read-only evidence: a ledger row is never edited. Undoing an import batch deletes its rows.
DROP TRIGGER IF EXISTS trg_legacy_ledger_rows_read_only;
CREATE TRIGGER trg_legacy_ledger_rows_read_only
BEFORE UPDATE ON legacy_ledger_rows FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'LEGACY_LEDGER_READ_ONLY: ledger rows are evidence and are never edited');
END;

-- One phone, one form submission, one paid ledger row. submission_key is the archived order id
-- or 'form row N' for the order-form rows that were never imported. order_date is the REAL
-- order date from the form sheet, never raw_order_sources.source_timestamp (import time).
CREATE TABLE IF NOT EXISTS purchase_evidence_links (
  id                  TEXT PRIMARY KEY,
  phone_key           TEXT NOT NULL CHECK (length(phone_key) = 10),
  submission_key      TEXT NOT NULL,
  ledger_fingerprint  TEXT NOT NULL UNIQUE REFERENCES legacy_ledger_rows(fingerprint),
  decision_key        TEXT NOT NULL UNIQUE,
  order_date          TEXT NOT NULL,
  package             TEXT,
  bucket              TEXT NOT NULL CHECK (bucket IN ('HIGH_CONFIDENCE','REVIEW_NEEDED')),
  why                 TEXT,
  state               TEXT NOT NULL DEFAULT 'SUGGESTED' CHECK (state IN
                        ('SUGGESTED','CONFIRMED','REJECTED','LATER')),
  decided_by          TEXT,
  decided_at          TEXT,
  import_batch        TEXT NOT NULL,
  provenance          TEXT NOT NULL,
  data_mode           TEXT NOT NULL DEFAULT 'PRODUCTION',
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  CHECK (state = 'SUGGESTED' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_evidence_links_phone ON purchase_evidence_links (phone_key, state);
CREATE INDEX IF NOT EXISTS idx_evidence_links_batch ON purchase_evidence_links (import_batch);

-- Who and what a link joins, and where it came from, never change. Only the state moves.
DROP TRIGGER IF EXISTS trg_evidence_links_identity_fixed;
CREATE TRIGGER trg_evidence_links_identity_fixed
BEFORE UPDATE ON purchase_evidence_links FOR EACH ROW
WHEN (NEW.phone_key IS NOT OLD.phone_key OR NEW.submission_key IS NOT OLD.submission_key
      OR NEW.ledger_fingerprint IS NOT OLD.ledger_fingerprint OR NEW.decision_key IS NOT OLD.decision_key
      OR NEW.import_batch IS NOT OLD.import_batch OR NEW.provenance IS NOT OLD.provenance)
BEGIN
  SELECT RAISE(ABORT, 'EVIDENCE_LINK_IDENTITY: a link never changes who or what it joins');
END;

-- A link Bray said is NOT the same person never comes back.
DROP TRIGGER IF EXISTS trg_evidence_links_rejected_final;
CREATE TRIGGER trg_evidence_links_rejected_final
BEFORE UPDATE OF state ON purchase_evidence_links FOR EACH ROW
WHEN (OLD.state = 'REJECTED' AND NEW.state != 'REJECTED')
BEGIN
  SELECT RAISE(ABORT, 'EVIDENCE_LINK_REJECTED: a rejected link never returns');
END;
