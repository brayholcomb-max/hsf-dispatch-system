-- TWO KINDS OF WOOD (wood-type-1, Operator 5.0H.146.0 / Driver 4.26.5, owner 2026-10-24 9 AM).
--
-- DATA CHANGE (two UPDATEs): the active standards revision is marked inactive and a new two-wood
-- revision becomes the active one. Nothing is deleted or rewritten: every old revision stays, readable,
-- and every stop stamped with one keeps pricing exactly as it did.
--
-- Sat 10/24: HSF now sells "Mexican wood" beside its normal wood. Bigger pieces, same pile, same
-- price: a Mexican Junior is 190 pieces (normal 210), a Mexican Sophomore 63 (normal 70, scaled to
-- the website's package photo), a Freshman 20 either way, $295 / $109 / $39 and the fixed Senior
-- for both. A CUSTOM order is priced by the piece, so it must be priced on the curve of ITS wood:
-- 190 Mexican pieces = $295, 210 normal pieces = $295.
--
-- The stopgap that morning was standards revision 2 = 190 / 63 / 20, which priced EVERY custom
-- order as Mexican (the normal-wood ones included) and made the junior-equivalent of every custom
-- order pieces / 190. Today's stops stayed frozen on rev 1.
--
-- What this adds:
--   standards_revisions.wood_counts_json  {"MEXICAN":{"FRESHMAN":{"count":20},...}} — COUNTS ONLY,
--                                         prices are the revision's own. NULL = one list for every
--                                         wood (rev 1, rev 2, every revision before this).
--   orders.wood_type                      NORMAL | MEXICAN, or NULL = "the day's wood" (operator
--                                         setting wood_type:<date>, else wood_type_default, else NORMAL)
--   route_stops.wood_type                 stamped at approval from the order, on a custom stop the
--                                         driver may change it at the door, and the count is priced
--                                         with the wood he chose (phone and server, pricing.js).
--
-- And, once, on a database that already has an active revision (production):
--   1. if the active revision is the stopgap (Junior 190), the business default becomes MEXICAN, so
--      nothing an order would have been priced at changes on the day this ships,
--   2. a new active revision: the active one's prices and settings, normal counts 210 / 70 / 20,
--      and the Mexican counts 190 / 63 / 20. Rev 1 and rev 2 stay exactly as they are, and every
--      stop stamped with them keeps pricing exactly as it did.
-- A fresh database has no revision yet, the code seeds rev 1 with both woods.

ALTER TABLE standards_revisions ADD COLUMN wood_counts_json TEXT;
ALTER TABLE orders ADD COLUMN wood_type TEXT;        -- NORMAL | MEXICAN | NULL (= the day's wood)
ALTER TABLE route_stops ADD COLUMN wood_type TEXT;   -- NORMAL | MEXICAN | NULL (= NORMAL)

-- An order's wood is planner input (it changes a custom order's junior-equivalent and every
-- counted load's target), so changing it advances the date-scoped planning authority exactly like
-- the 0018 trigger does for the other planning fields.
DROP TRIGGER IF EXISTS trg_pa_orders_wood_upd;
CREATE TRIGGER trg_pa_orders_wood_upd AFTER UPDATE OF wood_type ON orders FOR EACH ROW
WHEN COALESCE(NEW.data_mode, 'PRODUCTION') = 'PRODUCTION'
 AND OLD.wood_type IS NOT NEW.wood_type
 AND COALESCE(NEW.planned_date, NEW.requested_date) IS NOT NULL
BEGIN
  INSERT INTO planning_authority_dates (delivery_date, data_mode, revision, updated_at)
  VALUES (COALESCE(NEW.planned_date, NEW.requested_date), 'PRODUCTION', 1,
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(delivery_date, data_mode) DO UPDATE SET
    revision = revision + 1, updated_at = excluded.updated_at;
END;

-- 1. The stopgap meant "everything going out is Mexican": keep meaning that.
INSERT INTO operator_settings (key, value_json, updated_at, updated_by)
SELECT 'wood_type_default', '"MEXICAN"', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'MIGRATION:0111'
 WHERE EXISTS (SELECT 1 FROM standards_revisions
                WHERE active = 1 AND wood_counts_json IS NULL
                  AND CAST(json_extract(packages_json, '$.JUNIOR.count') AS INTEGER) = 190)
   AND NOT EXISTS (SELECT 1 FROM operator_settings WHERE key = 'wood_type_default');

-- 2. The two-wood revision. Built from the active row so prices, the dump rate, Better Value, the
--    recheck tolerance and the driver wage carry forward untouched.
INSERT INTO standards_revisions
  (id, rev, packages_json, dump_discount_bp, better_value_bp, senior_sections, recheck_tolerance_bp,
   note, created_at, created_by, active, driver_hourly_cents, wood_counts_json)
SELECT 'std_wood_' || lower(hex(randomblob(8))),
       (SELECT MAX(rev) FROM standards_revisions) + 1,
       json_set(a.packages_json, '$.FRESHMAN.count', 20, '$.SOPHOMORE.count', 70, '$.JUNIOR.count', 210),
       a.dump_discount_bp, a.better_value_bp, a.senior_sections, a.recheck_tolerance_bp,
       'wood-type-1 (0111): normal 210/70/20 and Mexican 190/63/20, same prices (owner 2026-10-24)',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'MIGRATION:0111', 2, a.driver_hourly_cents,
       '{"MEXICAN":{"FRESHMAN":{"count":20},"SOPHOMORE":{"count":63},"JUNIOR":{"count":190}}}'
  FROM standards_revisions a
 WHERE a.active = 1 AND a.wood_counts_json IS NULL
 ORDER BY a.rev DESC LIMIT 1;

-- Exactly one active row: the new one (marked 2 above for one statement only).
UPDATE standards_revisions SET active = 0 WHERE active = 1
   AND EXISTS (SELECT 1 FROM standards_revisions WHERE active = 2);
UPDATE standards_revisions SET active = 1 WHERE active = 2;
