-- 0077 — A "Just fill my space" line may exist before anyone has measured it.
--
-- The website's featured order is "Just fill my space": show us the rack or porch, we fill it and
-- price it on site. It arrives with no piece count, and a customer can put it in the same cart as a
-- standard package ("1x Junior" + fill my space). 0018 refused any CUSTOM item without a count, so
-- intake could not store that cart at all: it dropped the custom line and the order became a plain
-- $295 Junior that every check read as priced. The customer would have got a Junior and nothing
-- else, with nothing on any screen saying so (owner's live test order, 2026-09-27).
--
-- The count is still required before anything is SENT: order-readiness.mjs counts an unmeasured
-- CUSTOM line as CUSTOM_NEEDS_PIECES, the Saturday and approval preflights refuse it, and the
-- Operator's line editor will not save it without a count. Only the storage rule changes.
-- A standard package still must never carry a piece count.

DROP TRIGGER IF EXISTS trg_items_custom_pieces;
CREATE TRIGGER trg_items_custom_pieces
BEFORE INSERT ON order_items FOR EACH ROW
WHEN (NEW.package != 'CUSTOM' AND NEW.custom_pieces IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'ITEM_RULE: standard items must not carry custom_pieces');
END;

DROP TRIGGER IF EXISTS trg_items_custom_pieces_upd;
CREATE TRIGGER trg_items_custom_pieces_upd
BEFORE UPDATE ON order_items FOR EACH ROW
WHEN (NEW.package != 'CUSTOM' AND NEW.custom_pieces IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'ITEM_RULE: standard items must not carry custom_pieces');
END;
