/* 5.0H.82 - BUSINESS TRUTH, CLOSEOUT RECONCILIATION, REVENUE BRIDGE.
 *
 * HSF Money (revenue_entries) is the canonical structured economic ledger.
 * Revenue Track v2 is a human-readable report, never operational authority.
 *
 * revenue_entries.source_key
 *   The stable HSF economic key for one real order: 'HSF-ORDER-<order id>'.
 *   Unique when present, so a replayed COMPLETE, a manual-day retry, a
 *   reconciliation run and a tracker sync can never book the same charge twice.
 *
 * revenue_entries.charge_kind
 *   CHARGED or COMPLIMENTARY. A make-good is real physical work with $0 revenue.
 *   reference_value_cents keeps what the wood would have cost, separately, and
 *   is never booked as revenue.
 *
 * revenue_entries.payment_verification_source / payment_date / paid_raw_cents /
 * tip_cents
 *   Due (amount_cents), verified received (received_cents), money actually
 *   handed over (paid_raw_cents, which already exists), the part of it that was a
 *   tip, how the payment was verified and when it was paid. Never collapsed into
 *   one number. Expected is not verified.
 *
 * revenue_entries.covers_order_ids_json
 *   A person's single money line that pays for several orders (a lump recorded
 *   by hand) names the orders it covers, so confirming those orders later books
 *   nothing a second time.
 *
 * economic_corrections
 *   Old value, new value, who or what changed it, when, why. The current value
 *   on revenue_entries may move, and this history never does.
 *
 * external_sync_state
 *   One row per external system per HSF source key: the row HSF intends the
 *   tracker to hold, its checksum, and whether it got there. Answers "did this
 *   real business event make it into the human-readable tracker?"
 *
 * ADDITIVE ONLY.
 */
ALTER TABLE revenue_entries ADD COLUMN source_key TEXT;
ALTER TABLE revenue_entries ADD COLUMN charge_kind TEXT;
ALTER TABLE revenue_entries ADD COLUMN reference_value_cents INTEGER;
ALTER TABLE revenue_entries ADD COLUMN payment_verification_source TEXT;
ALTER TABLE revenue_entries ADD COLUMN payment_date TEXT;
ALTER TABLE revenue_entries ADD COLUMN tip_cents INTEGER;
ALTER TABLE revenue_entries ADD COLUMN covers_order_ids_json TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_revenue_source_key
  ON revenue_entries (source_key) WHERE source_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS economic_corrections (
  id                TEXT PRIMARY KEY,
  revenue_entry_id  TEXT NOT NULL,
  source_key        TEXT,
  field             TEXT NOT NULL,
  old_value         TEXT,
  new_value         TEXT,
  actor             TEXT NOT NULL,
  source            TEXT NOT NULL,
  reason            TEXT,
  created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_economic_corrections_entry
  ON economic_corrections (revenue_entry_id, created_at);

CREATE TABLE IF NOT EXISTS external_sync_state (
  id                TEXT PRIMARY KEY,
  external_system   TEXT NOT NULL,
  source_key        TEXT NOT NULL,
  intended_json     TEXT,
  source_checksum   TEXT,
  last_synced_at    TEXT,
  last_sync_result  TEXT NOT NULL,
  external_ref      TEXT,
  detail            TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  UNIQUE (external_system, source_key)
);
