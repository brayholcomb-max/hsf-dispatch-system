/* Pass 5.0H.21 — the gaps an independent audit found in 0030 and 0031.

   Three separate problems, all in the same area: what a delivery was worth.

   ONE. 0030's guards are BEFORE UPDATE only.

   Every writer in the app today reaches the column by UPDATE, so the guards
   held in practice — but `day-commit.mjs` also INSERTs new route_stops rows,
   and the day it starts setting a finalized amount at insert time (or any
   future writer does) the rules the migration claims to enforce silently stop
   applying. A constraint that depends on nobody writing the obvious way is not
   a constraint. The negative-amount rule is restated for INSERT.

   TWO. 0031's backfill restated CUSTOM deliveries at the wrong price.

   Before 0030 existed, a driver reporting a final piece count on a CUSTOM order
   caused `events.js` to reprice and write the result to `orders.amount_due_cents`
   — and NOT to write an amendment row, because the amendment path is for item
   corrections. 0031 looked for an amendment, found none, and fell back to the
   frozen approval snapshot: the price BEFORE the driver counted. Those stops
   were left claiming the customer was charged an amount that is not what they
   were charged.

   The correction is deliberately narrow. It touches only stops that are
   COMPLETE, on a CUSTOM order, whose completion evidence actually carries a
   driver-reported piece count, that 0031 filled from the snapshot, and where
   the order's own amount disagrees. Everything else is left exactly as it is —
   a migration that "fixes" money on rows it cannot prove are wrong is worse
   than the bug.

   It carries basis `CORRECTION:backfill-custom-count`, which is both true and
   what 0030's completed-stop trigger requires: changing a finished delivery's
   value is an audited correction, and this one says so in the row itself.

   And it declines to touch any stop whose order was edited through CORRECT
   RECORD after the delivery — see the note on that clause. The column it copies
   from is mutable, so it is only trustworthy while nothing has overwritten the
   driver's count. Where that cannot be established, the row is left as it is.

   THREE. The evidence of what this migration did is kept.

   The prior value is written to `route_stop_amendments`-adjacent history? No —
   to its own table, because these are not item corrections and pretending they
   are would corrupt the amendment history. `amount_backfill_corrections` exists
   so that "why does this stop say $X when the snapshot says $Y" has an answer
   that outlives this file. */

/* ---------------------------------------------------------------------------
   ONE — the INSERT side of the negative-amount rule
--------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_route_stops_finalized_not_negative_insert;
CREATE TRIGGER trg_route_stops_finalized_not_negative_insert
BEFORE INSERT ON route_stops
FOR EACH ROW
WHEN NEW.finalized_amount_cents IS NOT NULL AND NEW.finalized_amount_cents < 0
BEGIN
  SELECT RAISE(ABORT,
    'a finalized delivery amount cannot be negative; record a credit instead');
END;

/* ---------------------------------------------------------------------------
   THREE — where the evidence goes (created first; TWO writes into it)
--------------------------------------------------------------------------- */
CREATE TABLE IF NOT EXISTS amount_backfill_corrections (
  id                TEXT PRIMARY KEY,
  route_stop_id     TEXT NOT NULL REFERENCES route_stops(id) ON DELETE CASCADE,
  order_id          TEXT,
  was_cents         INTEGER,
  now_cents         INTEGER,
  was_basis         TEXT,
  why               TEXT NOT NULL,
  corrected_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_amount_backfill_stop
  ON amount_backfill_corrections (route_stop_id);

/* ---------------------------------------------------------------------------
   TWO — restate the CUSTOM deliveries 0031 got wrong

   Recorded BEFORE the update, so `was_cents` is the value being replaced.
--------------------------------------------------------------------------- */
INSERT INTO amount_backfill_corrections
  (id, route_stop_id, order_id, was_cents, now_cents, was_basis, why, corrected_at)
SELECT
  'abc_' || s.id,
  s.id,
  s.order_id,
  s.finalized_amount_cents,
  o.amount_due_cents,
  s.finalized_basis,
  'A driver reported a final CUSTOM piece count, which repriced the order but '
    || 'wrote no amendment row. Migration 0031 therefore backfilled the frozen '
    || 'approval price instead of what the customer was actually charged.',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM route_stops s
JOIN orders o ON o.id = s.order_id
WHERE s.status = 'COMPLETE'
  AND s.finalized_basis = 'BACKFILL:snapshot'
  AND UPPER(COALESCE(o.package, '')) = 'CUSTOM'
  AND o.amount_due_cents IS NOT NULL
  AND o.amount_due_cents >= 0
  AND s.finalized_amount_cents IS NOT o.amount_due_cents
  /* Only where a driver actually reported a count — this is the whole
     population the defect applies to, and nothing beyond it is touched. */
  AND EXISTS (
    SELECT 1 FROM completion_events e
     WHERE e.route_stop_id = s.id
       AND e.event_type IN ('DELIVERED', 'COMPLETE', 'CORRECTION')
       AND e.event_payload_json IS NOT NULL
       AND json_valid(e.event_payload_json)
       AND json_extract(e.event_payload_json, '$.custom_pieces') IS NOT NULL)
  /* AND ONLY WHERE `orders.amount_due_cents` IS STILL THE DRIVER'S NUMBER.

     That column is mutable. The reasoning above — "the driver's count was
     written there" — holds only until somebody edits the completed order
     afterwards through CORRECT RECORD, which writes an `order_changes` row and
     no amendment. Past that point the column holds an unrelated later decision,
     and copying it here would restate the delivery to a figure that has nothing
     to do with what the driver counted: the same defect as 0031, with a
     different wrong number.

     There is no way to recover the true figure for those rows from what was
     stored, so they are LEFT ALONE and left flagged as BACKFILL:snapshot. A row
     this migration cannot prove is safe to change is a row it does not change.
     (Codex audit round 2, 5.0H.21.) */
  AND NOT EXISTS (
    SELECT 1 FROM order_changes oc
     WHERE oc.order_id = o.id
       AND oc.field = 'CORRECT_RECORD'
       AND oc.created_at > (
         SELECT MAX(e2.server_received_at) FROM completion_events e2
          WHERE e2.route_stop_id = s.id
            AND e2.event_type IN ('DELIVERED', 'COMPLETE', 'CORRECTION')))
  /* An amendment would have won in 0031; if one exists this row is not ours. */
  AND NOT EXISTS (
    SELECT 1 FROM route_stop_amendments a
     WHERE a.route_stop_id = s.id AND a.amount_due_cents IS NOT NULL);

UPDATE route_stops
   SET finalized_amount_cents = (
         SELECT c.now_cents FROM amount_backfill_corrections c
          WHERE c.route_stop_id = route_stops.id),
       finalized_basis = 'CORRECTION:backfill-custom-count',
       finalized_at = COALESCE(finalized_at, updated_at)
 WHERE EXISTS (SELECT 1 FROM amount_backfill_corrections c
                WHERE c.route_stop_id = route_stops.id);
