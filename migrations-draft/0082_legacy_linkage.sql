-- 0082 — LEGACY LINKAGE 1: last season's paid history as read-only evidence (DRAFT, 2026-09-28).
--
-- DRAFT. NOT APPLIED ANYWHERE. This file lives in migrations-draft/ on purpose, OUTSIDE
-- migrations/, because everything in migrations/ is applied by the release gate and must have run
-- on production before deploy-to-cloudflare.sh will ship. A draft there would either block the
-- next unrelated deploy or be applied to production without a release. The only database this
-- file has touched is the in-memory one in tests/backend/legacy-linkage-import.test.mjs.
-- To release it: move it to migrations/ with the next free number, classify the three tables in
-- functions/api/operator/export.js, and ship it in a gated release with owner approval.
--
-- Design: docs/LEGACY_LINKAGE_1_DESIGN.md. Nothing here is revenue and nothing here is consent.
-- One IDENTITY per phone. Any number of PURCHASE-EVIDENCE links per identity (one per paid
-- purchase, across seasons). A link says only "this phone is the person who paid this ledger
-- row". Every Repeat Revenue rule (opt-out, open issue, money owed, open order, 18 months, one ask
-- a season) still applies. Only adds tables, indexes and guard triggers. Drops nothing, rewrites nothing.

-- The owner's Revenue Track rows, as EVIDENCE. Never revenue. Never updated.
-- fingerprint is the review export's ledger reference, ledger:<tab>:r<snapshot row>:<8-hex content hash>.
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

-- ONE CANONICAL IDENTITY PER PHONE. A separate table because one person can have several paid
-- purchases (several seasons, several orders), and the name must be chosen once, not per purchase.
-- canonical_name is chosen by precedence: APP_CUSTOMER (the existing app customer name, when
-- present and trustworthy), then HISTORICAL_ORDER (the archived paid order), then ORDER_FORM (only
-- for an order that never entered the app). A missing surname is never guessed: surname stays NULL
-- and surname_missing = 1 flags it for Bray.
CREATE TABLE IF NOT EXISTS customer_identities (
  id                 TEXT PRIMARY KEY,
  phone_key          TEXT NOT NULL UNIQUE CHECK (length(phone_key) = 10),
  canonical_name     TEXT,
  surname            TEXT,
  surname_missing    INTEGER NOT NULL DEFAULT 0 CHECK (surname_missing IN (0,1)),
  name_source        TEXT NOT NULL CHECK (name_source IN ('APP_CUSTOMER','HISTORICAL_ORDER','ORDER_FORM','NONE')),
  import_batch       TEXT NOT NULL,
  provenance         TEXT NOT NULL,
  data_mode          TEXT NOT NULL DEFAULT 'PRODUCTION',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  CHECK (surname_missing = 1 OR surname IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_identities_batch ON customer_identities (import_batch);

-- One row per (phone, form submission, paid ledger row) the owner decided about.
--   CONFIRMED  owner said YES: evidence on the phone's identity (identity_id set)
--   LATER      owner said REVIEW: parked, unresolved, never linked
--   REJECTED   owner said NO: this exact evidence is never suggested again automatically. Not a
--              ban on the phone: a different ledger row or a different submission may be suggested.
--   SUGGESTED  reserved for the operator review card
-- submission_key is the archived order id or 'form row FORM-ROW-N'. order_date is the REAL order
-- date from the form sheet, never raw_order_sources.source_timestamp (import time).
-- A ledger row can be CONFIRMED for one phone only (partial unique index). Parked and rejected
-- rows claim nothing, so rivals for one ledger row can be parked side by side.
-- decided_* is the first decision. A parked row resolved by a later export keeps it and records
-- the resolution in resolved_*, so undoing that export restores the parked row exactly.
CREATE TABLE IF NOT EXISTS purchase_evidence_links (
  id                  TEXT PRIMARY KEY,
  phone_key           TEXT NOT NULL CHECK (length(phone_key) = 10),
  identity_id         TEXT REFERENCES customer_identities(id),
  submission_key      TEXT NOT NULL,
  ledger_fingerprint  TEXT NOT NULL REFERENCES legacy_ledger_rows(fingerprint),
  decision_key        TEXT NOT NULL,
  order_date          TEXT,
  package             TEXT,
  bucket              TEXT NOT NULL CHECK (bucket IN ('HIGH_CONFIDENCE','REVIEW_NEEDED')),
  why                 TEXT,
  name_source         TEXT CHECK (name_source IS NULL OR name_source IN ('APP_CUSTOMER','HISTORICAL_ORDER','ORDER_FORM','NONE')),
  state               TEXT NOT NULL DEFAULT 'SUGGESTED' CHECK (state IN
                        ('SUGGESTED','CONFIRMED','REJECTED','LATER')),
  decided_by          TEXT,
  decided_at          TEXT,
  resolved_by         TEXT,
  resolved_at         TEXT,
  resolved_batch      TEXT,
  resolved_provenance TEXT,
  import_batch        TEXT NOT NULL,
  provenance          TEXT NOT NULL,
  data_mode           TEXT NOT NULL DEFAULT 'PRODUCTION',
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  UNIQUE (phone_key, submission_key, ledger_fingerprint),
  CHECK (state = 'SUGGESTED' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (state != 'CONFIRMED' OR (identity_id IS NOT NULL AND order_date IS NOT NULL AND name_source IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_evidence_links_confirmed_ledger
  ON purchase_evidence_links (ledger_fingerprint) WHERE state = 'CONFIRMED';
CREATE INDEX IF NOT EXISTS idx_evidence_links_phone ON purchase_evidence_links (phone_key, state);
CREATE INDEX IF NOT EXISTS idx_evidence_links_batch ON purchase_evidence_links (import_batch);
CREATE INDEX IF NOT EXISTS idx_evidence_links_resolved ON purchase_evidence_links (resolved_batch);

-- Who and what a link joins, and where it came from, never change. Only the state moves.
DROP TRIGGER IF EXISTS trg_evidence_links_identity_fixed;
CREATE TRIGGER trg_evidence_links_identity_fixed
BEFORE UPDATE ON purchase_evidence_links FOR EACH ROW
WHEN (NEW.phone_key IS NOT OLD.phone_key OR NEW.submission_key IS NOT OLD.submission_key
      OR NEW.ledger_fingerprint IS NOT OLD.ledger_fingerprint OR NEW.decision_key IS NOT OLD.decision_key
      OR NEW.import_batch IS NOT OLD.import_batch OR NEW.provenance IS NOT OLD.provenance
      OR NEW.decided_by IS NOT OLD.decided_by OR NEW.decided_at IS NOT OLD.decided_at)
BEGIN
  SELECT RAISE(ABORT, 'EVIDENCE_LINK_IDENTITY: a link never changes who or what it joins');
END;

-- A link Bray said is NOT the same person never comes back. The one exception is undoing the very
-- export that rejected a parked row: resolved_batch cleared, the row returns to LATER.
DROP TRIGGER IF EXISTS trg_evidence_links_rejected_final;
CREATE TRIGGER trg_evidence_links_rejected_final
BEFORE UPDATE OF state ON purchase_evidence_links FOR EACH ROW
WHEN (OLD.state = 'REJECTED' AND NEW.state != 'REJECTED'
      AND NOT (NEW.state = 'LATER' AND OLD.resolved_batch IS NOT NULL AND NEW.resolved_batch IS NULL))
BEGIN
  SELECT RAISE(ABORT, 'EVIDENCE_LINK_REJECTED: a rejected link never returns');
END;

-- An identity's phone never changes.
DROP TRIGGER IF EXISTS trg_identities_phone_fixed;
CREATE TRIGGER trg_identities_phone_fixed
BEFORE UPDATE OF phone_key ON customer_identities FOR EACH ROW
WHEN (NEW.phone_key IS NOT OLD.phone_key)
BEGIN
  SELECT RAISE(ABORT, 'IDENTITY_PHONE_FIXED: an identity never changes phone');
END;
