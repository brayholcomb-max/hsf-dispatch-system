/* 5.0H.79F — THE OPERATOR DECIDES THE ORDER, THE OPTIMIZER SUGGESTS IT.
 *
 * Lyle asked for one specific thing and it exposed a gap: the make-good delivery
 * owed to a customer HSF let down should go FIRST tomorrow, so that customer is
 * looked after as early as possible. The optimizer has no way to know that. It
 * minimises minutes, and on minutes alone the make-good lands last.
 *
 * HSF already had EARLIER and LATER, and they are not enough for this. They swap
 * two rows on a DRAFT route, and approving the day rewrites every route_stop from
 * a fresh solve — so a reorder made on Friday afternoon would be silently undone
 * by the very approval that sends it. An owner decision that the next click
 * erases is not a decision HSF has recorded.
 *
 * So the decision is stored here, against the DAY and the ORDER rather than
 * against a route_stop, which is the thing that gets rewritten. Every plan for
 * that day reads it, the solver treats it as an invariant, and it survives
 * reloads, replans, traffic refreshes and approvals until Lyle removes it, the
 * delivery leaves the day, or it becomes impossible and a person has to decide.
 *
 * DELIBERATELY NARROW. A pin says "this customer first", not "this whole route".
 * The solver still optimises every other stop around it, which is what Lyle
 * asked for — the make-good first, the rest as efficient as it can be.
 *
 * NOTHING IS DELETED. Removing a pin stamps `removed_at`, so the record of what
 * the owner decided, and when he changed his mind, stays. That is also what lets
 * a later evaluation know a slower route was a CHOICE rather than a planner
 * error: the optimizer must not be blamed for minutes the owner deliberately
 * spent on a customer.
 */
CREATE TABLE IF NOT EXISTS route_order_pins (
  id            TEXT PRIMARY KEY,
  delivery_date TEXT NOT NULL,                       -- YYYY-MM-DD, business date
  order_id      TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL DEFAULT 'FIRST',       -- FIRST is the only kind this pass
  reason        TEXT,                                -- e.g. CUSTOMER_PRIORITY
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  removed_at    TEXT,
  removed_by    TEXT
);

/* ONE LIVE PIN PER CUSTOMER PER DAY. Pinning the same delivery twice is the
   same decision, and a second row would let a reset remove one and leave the
   other quietly in force. */
CREATE UNIQUE INDEX IF NOT EXISTS idx_route_order_pins_live
  ON route_order_pins (delivery_date, order_id)
  WHERE removed_at IS NULL;

/* The only query every plan runs: the live pins for one day. */
CREATE INDEX IF NOT EXISTS idx_route_order_pins_date
  ON route_order_pins (delivery_date)
  WHERE removed_at IS NULL;
