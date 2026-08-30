-- 0018 — selected-date order authority + mixed-package order items
--        (Pass 5.0H.8)
--
-- TWO CORRECTIONS AND ONE NEW MODEL, ALL ADDITIVE.
--
-- 1. ORDERS STOP COMPETING FOR EVERY DAY. 5.0H.7 made orders a GLOBAL
--    planning input because loadInputs() read every open order with no date
--    filter. The audit was right that this was the wrong contract to enshrine:
--    the planner now reads orders by EFFECTIVE DATE — planned_date when
--    present, else requested_date — so an order for Saturday stales Saturday,
--    not the whole calendar. An open order with NO effective date belongs to
--    the DATE NEEDED category and to no plan at all, so nothing it does can
--    stale anything. The 5.0H.7 global order triggers are replaced by
--    date-scoped ones; a date change advances BOTH affected scopes in the
--    same trigger.
--
-- 2. expected_home JOINS THE CONTRACT. buildOptInput() has always read it
--    (presenceRequired); the hash and triggers never did — a reproducible
--    stale-plan hole. It is now in both, and a mechanical test compares the
--    hash's selected columns to the trigger-watched fields so the two lists
--    cannot drift apart silently again.
--
-- 3. ORDER ITEMS. One order, N package lines: "2 Juniors", "1 Sophomore +
--    1 Junior". Pricing is additive (owner decision: no bundle discount);
--    junior-equivalent load is the sum of quantity × package JE. Every
--    existing order is backfilled to EXACTLY ONE item carrying its current
--    package, preserving meaning, price, routes, completion and money
--    history; the legacy orders.package column becomes a read-compatibility
--    projection kept in sync by the canonical item write path (enforced by
--    trigger: direct package UPDATEs that bypass items are refused once an
--    order has items).

-- ---------------------------------------------------------------------------
-- Order items
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_items (
  id            TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL REFERENCES orders(id),
  package       TEXT NOT NULL CHECK (package IN ('FRESHMAN','SOPHOMORE','JUNIOR','SENIOR','CUSTOM')),
  quantity      INTEGER NOT NULL CHECK (quantity >= 1),
  custom_pieces INTEGER CHECK (custom_pieces IS NULL OR custom_pieces >= 1),
  seq           INTEGER NOT NULL DEFAULT 1,
  standards_rev INTEGER,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (order_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);

-- A CUSTOM item must carry its piece count; a standard item must not.
DROP TRIGGER IF EXISTS trg_items_custom_pieces;
CREATE TRIGGER trg_items_custom_pieces
BEFORE INSERT ON order_items FOR EACH ROW
WHEN (NEW.package = 'CUSTOM' AND NEW.custom_pieces IS NULL)
  OR (NEW.package != 'CUSTOM' AND NEW.custom_pieces IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'ITEM_RULE: CUSTOM items need custom_pieces; standard items must not carry one');
END;
DROP TRIGGER IF EXISTS trg_items_custom_pieces_upd;
CREATE TRIGGER trg_items_custom_pieces_upd
BEFORE UPDATE ON order_items FOR EACH ROW
WHEN (NEW.package = 'CUSTOM' AND NEW.custom_pieces IS NULL)
  OR (NEW.package != 'CUSTOM' AND NEW.custom_pieces IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'ITEM_RULE: CUSTOM items need custom_pieces; standard items must not carry one');
END;

-- Backfill: every existing order gets exactly one item mirroring its current
-- single package. Orders with no package at all (imports awaiting repair) get
-- no item and keep meaning "package unknown".
INSERT INTO order_items (id, order_id, package, quantity, custom_pieces, seq,
                         standards_rev, created_at, updated_at)
SELECT 'itm_bf_' || o.id, o.id, UPPER(o.package), 1,
       CASE WHEN UPPER(o.package) = 'CUSTOM' THEN o.custom_pieces ELSE NULL END,
       1, NULL, o.created_at, o.updated_at
  FROM orders o
 WHERE o.package IS NOT NULL AND TRIM(o.package) != ''
   AND UPPER(o.package) IN ('FRESHMAN','SOPHOMORE','JUNIOR','SENIOR','CUSTOM')
   -- A CUSTOM order with no piece count is an unrepai­red import: it gets NO
   -- item (still "package unknown" until a person supplies the count), rather
   -- than a row the CUSTOM rule would rightly refuse.
   AND NOT (UPPER(o.package) = 'CUSTOM' AND o.custom_pieces IS NULL)
   AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id);

-- ---------------------------------------------------------------------------
-- Selected-date order authority: replace the 5.0H.7 GLOBAL order triggers.
-- Effective date = COALESCE(planned_date, requested_date).
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_pa_orders_ins;
CREATE TRIGGER trg_pa_orders_ins AFTER INSERT ON orders FOR EACH ROW
WHEN COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION'
 AND NEW.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
 AND COALESCE(NEW.planned_date, NEW.requested_date) IS NOT NULL
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (COALESCE(NEW.planned_date, NEW.requested_date), 'PRODUCTION', 1,
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;

DROP TRIGGER IF EXISTS trg_pa_orders_upd;
CREATE TRIGGER trg_pa_orders_upd AFTER UPDATE ON orders FOR EACH ROW
WHEN (COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION'
   OR COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION')
 AND (
      (OLD.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED'))
        IS NOT (NEW.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED'))
   OR COALESCE(OLD.planned_date, OLD.requested_date)
        IS NOT COALESCE(NEW.planned_date, NEW.requested_date)
   OR OLD.address IS NOT NEW.address
   OR OLD.package IS NOT NEW.package
   OR OLD.service IS NOT NEW.service
   OR OLD.amount_override_cents IS NOT NEW.amount_override_cents
   OR OLD.custom_pieces IS NOT NEW.custom_pieces
   OR OLD.time_window IS NOT NEW.time_window
   OR OLD.time_commitment IS NOT NEW.time_commitment
   OR OLD.expected_home IS NOT NEW.expected_home
   OR COALESCE(OLD.data_mode,'PRODUCTION') IS NOT COALESCE(NEW.data_mode,'PRODUCTION')
 )
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT COALESCE(OLD.planned_date, OLD.requested_date), 'PRODUCTION', 1,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE COALESCE(OLD.planned_date, OLD.requested_date) IS NOT NULL
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT COALESCE(NEW.planned_date, NEW.requested_date), 'PRODUCTION', 1,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE COALESCE(NEW.planned_date, NEW.requested_date) IS NOT NULL
     AND COALESCE(NEW.planned_date, NEW.requested_date)
           IS NOT COALESCE(OLD.planned_date, OLD.requested_date)
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;

DROP TRIGGER IF EXISTS trg_pa_orders_del;
CREATE TRIGGER trg_pa_orders_del AFTER DELETE ON orders FOR EACH ROW
WHEN COALESCE(OLD.data_mode, 'PRODUCTION') = 'PRODUCTION'
 AND OLD.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
 AND COALESCE(OLD.planned_date, OLD.requested_date) IS NOT NULL
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (COALESCE(OLD.planned_date, OLD.requested_date), 'PRODUCTION', 1,
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;

-- Item changes are order-content changes for the order's effective date.
DROP TRIGGER IF EXISTS trg_pa_items_ins;
CREATE TRIGGER trg_pa_items_ins AFTER INSERT ON order_items FOR EACH ROW
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT COALESCE(o.planned_date, o.requested_date), 'PRODUCTION', 1,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM orders o
   WHERE o.id = NEW.order_id
     AND COALESCE(o.data_mode,'PRODUCTION') = 'PRODUCTION'
     AND o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
     AND COALESCE(o.planned_date, o.requested_date) IS NOT NULL
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_items_upd;
CREATE TRIGGER trg_pa_items_upd AFTER UPDATE ON order_items FOR EACH ROW
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT COALESCE(o.planned_date, o.requested_date), 'PRODUCTION', 1,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM orders o
   WHERE o.id = NEW.order_id
     AND COALESCE(o.data_mode,'PRODUCTION') = 'PRODUCTION'
     AND o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
     AND COALESCE(o.planned_date, o.requested_date) IS NOT NULL
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;
DROP TRIGGER IF EXISTS trg_pa_items_del;
CREATE TRIGGER trg_pa_items_del AFTER DELETE ON order_items FOR EACH ROW
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  SELECT COALESCE(o.planned_date, o.requested_date), 'PRODUCTION', 1,
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM orders o
   WHERE o.id = OLD.order_id
     AND COALESCE(o.data_mode,'PRODUCTION') = 'PRODUCTION'
     AND o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
     AND COALESCE(o.planned_date, o.requested_date) IS NOT NULL
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;

-- ---------------------------------------------------------------------------
-- One canonical write path: once an order HAS items, its legacy package column
-- may only change through the item service (which stamps this flag). A direct
-- UPDATE that changes package while bypassing the service is refused, so the
-- projection and the items cannot drift.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_item_sync_flags (
  order_id TEXT PRIMARY KEY,
  syncing  INTEGER NOT NULL DEFAULT 0
);
DROP TRIGGER IF EXISTS trg_orders_package_guard;
CREATE TRIGGER trg_orders_package_guard
BEFORE UPDATE OF package, custom_pieces ON orders FOR EACH ROW
WHEN (OLD.package IS NOT NEW.package OR OLD.custom_pieces IS NOT NEW.custom_pieces)
 AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = OLD.id)
 AND NOT EXISTS (SELECT 1 FROM order_item_sync_flags f
                  WHERE f.order_id = OLD.id AND f.syncing = 1)
BEGIN
  SELECT RAISE(ABORT, 'ITEMS_CANONICAL: this order has item rows; change packages through the item service, not the legacy column');
END;

-- Audit the model change.
INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
                       before_json, after_json, created_at)
VALUES ('aud_mig0018_scope_items', 'SYSTEM', 'migration-0018',
        'SELECTED_DATE_ORDERS_AND_ITEMS', 'orders', NULL,
        '{"orders_scope":"global","expected_home":"unwatched","items":"none — one package column"}',
        '{"orders_scope":"per effective date (planned_date, else requested_date); no-date orders are DATE NEEDED and stale nothing","expected_home":"hashed and watched","items":"order_items backfilled 1:1; legacy column is a projection guarded by trigger"}',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
