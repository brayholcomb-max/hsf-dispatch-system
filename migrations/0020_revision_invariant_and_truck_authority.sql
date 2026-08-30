-- 0020 — the order-revision invariant, and one authoritative capacity rule
-- (5.0H.12, findings B and D).
--
-- FORWARD-ONLY AND CORRECTIVE. Migration 0019 is already represented in the
-- 5.0H.11 checkpoint, so it is not edited: everything that needs changing about
-- it is redone here, written to be safe whether or not 0019's version ran.

------------------------------------------------------------------------------
-- 1. THE REVISION INVARIANT (finding D)
------------------------------------------------------------------------------
-- 0019 gave `orders.revision` a compare-and-swap contract, and then relied on
-- individual writers to advance it. `grep -rn "UPDATE orders" functions/`
-- returns THIRTEEN writers; three advanced it. The other ten — assignment,
-- acknowledgment (×3), the package/amount projections (×3), driver completion
-- (×2), route stops, approval — did not. So an Operator with an order open
-- could pass their CAS and overwrite a delivery that had already been
-- completed, because completing it never moved the token.
--
-- A list of writers is a rule that the next writer forgets. This is the same
-- rule as a database invariant: ANY material change advances the revision,
-- whoever makes it and whether or not they know the rule exists.
--
-- `WHEN NEW.revision = OLD.revision` means a writer that advances it
-- explicitly (Operator PATCH, MOVE) is respected rather than double-counted.
-- SQLite runs with recursive_triggers OFF by default, so the UPDATE inside the
-- trigger does not re-enter it.
--
-- Deliberately NOT material: `revision` and `updated_at` (bookkeeping),
-- `geocode_*` (a lookup cache that no human decision depends on), and
-- `standards_rev` (stamped, not chosen).
DROP TRIGGER IF EXISTS trg_orders_revision;
CREATE TRIGGER trg_orders_revision
AFTER UPDATE ON orders FOR EACH ROW
WHEN NEW.revision = OLD.revision
 AND (
      OLD.customer_name IS NOT NEW.customer_name
   OR OLD.title IS NOT NEW.title
   OR OLD.phone IS NOT NEW.phone
   OR OLD.email IS NOT NEW.email
   OR OLD.address IS NOT NEW.address
   OR OLD.package IS NOT NEW.package
   OR OLD.service IS NOT NEW.service
   OR OLD.custom_pieces IS NOT NEW.custom_pieces
   OR OLD.amount_due_cents IS NOT NEW.amount_due_cents
   OR OLD.amount_override_cents IS NOT NEW.amount_override_cents
   OR OLD.amount_override_reason IS NOT NEW.amount_override_reason
   OR OLD.expected_home IS NOT NEW.expected_home
   OR OLD.review_status IS NOT NEW.review_status
   OR OLD.placement_access IS NOT NEW.placement_access
   OR OLD.time_window IS NOT NEW.time_window
   OR OLD.time_commitment IS NOT NEW.time_commitment
   OR OLD.notes IS NOT NEW.notes
   OR OLD.requested_date IS NOT NEW.requested_date
   OR OLD.planned_date IS NOT NEW.planned_date
   OR OLD.payment_preference IS NOT NEW.payment_preference
   OR OLD.burn_by_context IS NOT NEW.burn_by_context
   OR OLD.order_status IS NOT NEW.order_status
   OR OLD.preferred_driver_id IS NOT NEW.preferred_driver_id
   OR OLD.preferred_driver_note IS NOT NEW.preferred_driver_note
 )
BEGIN
  UPDATE orders SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;

------------------------------------------------------------------------------
-- 2. CORRECTIVE DE-DUPLICATION (finding D, second half)
------------------------------------------------------------------------------
-- 0019's dedupe statements kept `MIN(id)`. Ids are random strings from
-- newId(), so MIN(id) is lexicographic — it is not the oldest row, and the
-- comments claiming otherwise were wrong. On the four real production rows
-- nothing would have been removed either way, but the statement did not do
-- what it said.
--
-- Redone by TIMESTAMP, with id only as a deterministic tie-break. A no-op on
-- data 0019 already left clean.
UPDATE operator_obligations
   SET completed_at = created_at,
       completed_by = 'MIGRATION_0020_DEDUPE'
 WHERE completed_at IS NULL
   AND EXISTS (
     SELECT 1 FROM operator_obligations o2
      WHERE o2.completed_at IS NULL
        AND o2.type = operator_obligations.type
        AND o2.entity_type = operator_obligations.entity_type
        AND o2.entity_id = operator_obligations.entity_id
        AND (o2.created_at < operator_obligations.created_at
             OR (o2.created_at = operator_obligations.created_at
                 AND o2.id < operator_obligations.id)));

UPDATE exceptions
   SET resolved = 1,
       resolved_at = created_at,
       resolution_note = 'superseded — migration 0020 duplicate cleanup'
 WHERE resolved = 0
   AND type = 'ORDER_CHANGED_AFTER_APPROVAL'
   AND route_stop_id IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM exceptions e2
      WHERE e2.resolved = 0
        AND e2.type = 'ORDER_CHANGED_AFTER_APPROVAL'
        AND e2.route_stop_id = exceptions.route_stop_id
        AND (e2.created_at < exceptions.created_at
             OR (e2.created_at = exceptions.created_at AND e2.id < exceptions.id)));

------------------------------------------------------------------------------
-- 3. UNKNOWN CAPACITY MEANS UNKNOWN (finding B)
------------------------------------------------------------------------------
-- The settled rule is that UNKNOWN never becomes a number. 0019 introduced
-- `capacity_evidence` but left `capacity_juniors` untouched, and its DEFAULT
-- is 1 — so every truck nobody had measured carried a stored capacity of one
-- Junior that looked exactly like a real one.
--
-- Normalise first, then make it impossible to store again.
-- 0019 mapped the LEGACY DEFAULT `capacity_source = 'ESTIMATE'` to
-- `capacity_evidence = 'ESTIMATED'`. That looks harmless and is not: every
-- truck row ever created carried that default alongside `capacity_juniors`'s
-- own default of 1, so the upgrade would have promoted "nobody ever measured
-- this" into "someone estimated one Junior" — an invented capacity wearing an
-- evidence label, which is the exact thing finding B is about. The
-- production-shaped upgrade test caught it before it reached the live database.
--
-- The test for real evidence is the same one the triggers below enforce: a
-- positive number AND a note saying where it came from. Anything claiming
-- ESTIMATED or OBSERVED without a note was never a claim a person made.
UPDATE trucks
   SET capacity_evidence = 'UNKNOWN',
       capacity_source = 'UNKNOWN'
 WHERE capacity_evidence IN ('ESTIMATED', 'OBSERVED')
   AND (evidence_note IS NULL OR TRIM(evidence_note) = '');

UPDATE trucks SET capacity_juniors = 0
 WHERE capacity_evidence = 'UNKNOWN' AND capacity_juniors <> 0;

DROP TRIGGER IF EXISTS trg_truck_unknown_has_no_capacity_ins;
CREATE TRIGGER trg_truck_unknown_has_no_capacity_ins
BEFORE INSERT ON trucks FOR EACH ROW
WHEN NEW.capacity_evidence = 'UNKNOWN' AND COALESCE(NEW.capacity_juniors, 0) <> 0
BEGIN
  SELECT RAISE(ABORT, 'UNKNOWN capacity cannot carry a number — record ESTIMATED or OBSERVED evidence instead');
END;

DROP TRIGGER IF EXISTS trg_truck_unknown_has_no_capacity_upd;
CREATE TRIGGER trg_truck_unknown_has_no_capacity_upd
BEFORE UPDATE ON trucks FOR EACH ROW
WHEN NEW.capacity_evidence = 'UNKNOWN' AND COALESCE(NEW.capacity_juniors, 0) <> 0
BEGIN
  SELECT RAISE(ABORT, 'UNKNOWN capacity cannot carry a number — record ESTIMATED or OBSERVED evidence instead');
END;

-- The mirror rule: evidence that claims to be real must carry a real number
-- and say where it came from. An ESTIMATED capacity with no note is a guess
-- wearing a label.
DROP TRIGGER IF EXISTS trg_truck_evidence_needs_number_ins;
CREATE TRIGGER trg_truck_evidence_needs_number_ins
BEFORE INSERT ON trucks FOR EACH ROW
WHEN NEW.capacity_evidence IN ('ESTIMATED', 'OBSERVED')
 AND (COALESCE(NEW.capacity_juniors, 0) <= 0
      OR NEW.evidence_note IS NULL OR TRIM(NEW.evidence_note) = '')
BEGIN
  SELECT RAISE(ABORT, 'ESTIMATED and OBSERVED capacity need a positive junior-equivalent number and a note saying where it came from');
END;

DROP TRIGGER IF EXISTS trg_truck_evidence_needs_number_upd;
CREATE TRIGGER trg_truck_evidence_needs_number_upd
BEFORE UPDATE ON trucks FOR EACH ROW
WHEN NEW.capacity_evidence IN ('ESTIMATED', 'OBSERVED')
 AND (COALESCE(NEW.capacity_juniors, 0) <= 0
      OR NEW.evidence_note IS NULL OR TRIM(NEW.evidence_note) = '')
BEGIN
  SELECT RAISE(ABORT, 'ESTIMATED and OBSERVED capacity need a positive junior-equivalent number and a note saying where it came from');
END;

------------------------------------------------------------------------------
-- 4. Capacity evidence moves the planning authority
------------------------------------------------------------------------------
-- 0019 added capacity_evidence to trg_pa_trucks_upd's watch list. The INSERT
-- side never watched anything beyond existence, which is right, but the
-- evidence NOTE and the entered_by identity also change what a plan is
-- allowed to conclude, so they join the list.
DROP TRIGGER IF EXISTS trg_pa_trucks_upd;
CREATE TRIGGER trg_pa_trucks_upd AFTER UPDATE ON trucks FOR EACH ROW
WHEN (NEW.practice_session_id IS NULL OR OLD.practice_session_id IS NULL)
 AND (
      OLD.driver_id IS NOT NEW.driver_id
   OR OLD.capacity_juniors IS NOT NEW.capacity_juniors
   OR OLD.capacity_source IS NOT NEW.capacity_source
   OR OLD.capacity_evidence IS NOT NEW.capacity_evidence
   OR OLD.evidence_note IS NOT NEW.evidence_note
   OR OLD.truck_type IS NOT NEW.truck_type
   OR OLD.truck_size IS NOT NEW.truck_size
   OR OLD.stacking_method IS NOT NEW.stacking_method
   OR OLD.cover_method IS NOT NEW.cover_method
   OR OLD.active IS NOT NEW.active
   OR OLD.practice_session_id IS NOT NEW.practice_session_id
 )
BEGIN
  UPDATE planning_authority SET revision = revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE data_mode = 'PRODUCTION';
END;
