-- 0097 — THE REFERRAL BONUS LEDGER (driver pay rules, owner 2026-10-11).
--
-- NOT DESTRUCTIVE. One new table, nothing altered, no row rewritten. (0096 is planning-speed's.)
--
-- THE RULE. A driver earns money for every order he referred, by package: JUNIOR $30, SOPHOMORE $10, FRESHMAN $4,
-- SENIOR $100 (an order with several package lines earns the sum; CUSTOM / fill-my-space earns nothing unless a package
-- line applies). It is paid ONCE per referred order, when the order is delivered (COMPLETE). The referrer is the order's
-- own `orders.preferred_driver_id` (referral-pins.mjs), whoever actually drives it.
--
-- WHY A TABLE. "Once per order" has to be a promise the DATABASE keeps, the way `driver_bonuses` keeps one review bonus per
-- match with a UNIQUE index: two syncs a moment apart, a replayed release, or a re-run sweep must not pay the same
-- referral twice. `driver_bonuses` cannot hold it (review_match_id is NOT NULL and a referral has no review), and no
-- other table is keyed by order with room to say which pay record took it. `compensation_id` is that link, exactly as
-- 0075 made it for review bonuses: NULL means earned and not yet in a pay packet; set means it was paid in that packet.
--
-- The amount is written when the referral is first counted and is never recomputed: a later change to the order does not
-- rewrite what a driver was told he earned. `breakdown_json` keeps the package lines it came from.
CREATE TABLE IF NOT EXISTS driver_referral_bonuses (
  id              TEXT PRIMARY KEY,
  order_id        TEXT NOT NULL REFERENCES orders(id),
  driver_id       TEXT NOT NULL REFERENCES drivers(id),
  amount_cents    INTEGER NOT NULL CHECK (amount_cents > 0),
  breakdown_json  TEXT NOT NULL,
  delivered_date  TEXT,
  status          TEXT NOT NULL DEFAULT 'EARNED' CHECK (status IN ('EARNED','VOID')),
  compensation_id TEXT,
  created_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_referral_bonus_order ON driver_referral_bonuses (order_id);
CREATE INDEX IF NOT EXISTS idx_referral_bonus_unpaid
  ON driver_referral_bonuses (driver_id, status) WHERE compensation_id IS NULL;
