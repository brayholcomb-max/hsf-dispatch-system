-- ---------------------------------------------------------------------------
-- 0072 — EXECUTION TRUTH (P2R, 2026-09-21)
--
-- Three things a Saturday produces that HSF either recorded wrongly or could
-- not record at all. Nothing here is backfilled with a guess.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 1. WHAT KIND OF CAPACITY EVIDENCE THIS IS.
--
-- A driver's "it did not fit" was stored as one number — the WHOLE planned
-- load — and `refreshBounds` made the smallest such number the truck's ceiling
-- for every future day. So ONE report, of any quality, permanently lowered a
-- truck. The owner's standing policy is different: one strong observation is
-- stored, two consistent ones raise a concern, three may move the working
-- estimate. That needs to know HOW STRONG each observation is and WHY the
-- wood did not go on.
--
--   quality  HIGH  the truck was genuinely full; planned wood physically would
--                  not go on
--            WEAK  anything else: a choice, a schedule change, uncertainty.
--                  Stored, never promoted.
--   cause    SPACE_LIMITED | DRIVER_CHOICE | SCHEDULE_CHANGED |
--            CUSTOMER_CHANGED | UNSURE | OTHER
--   fit_je   what actually DID go on. The old record kept only what did not,
--            and threw away the one number that says what the truck holds.
--
-- Rows written before this migration carry no quality. They are treated as
-- WEAK by the code, because nothing recorded why the wood stayed behind.
-- (On 2026-09-21 production held one observation, a LOAD_FIT; there has never
-- been a LOAD_DID_NOT_FIT, so this changes no live planning.)
-- ---------------------------------------------------------------------------
ALTER TABLE capacity_observations ADD COLUMN quality TEXT;
ALTER TABLE capacity_observations ADD COLUMN cause TEXT;
ALTER TABLE capacity_observations ADD COLUMN fit_je REAL;

-- ---------------------------------------------------------------------------
-- 2. THE WORKING ESTIMATE, and the concern that comes before it.
--
-- Kept apart from the owner's stated capacity and from the model, so a
-- learned number can never impersonate a measured one (the 0041 triggers
-- already refuse a model estimate labelled OBSERVED; this is the same idea).
--   working_capacity_je     promoted only by THREE consistent strong
--                           observations with nothing contradicting them
--   capacity_concern        set by TWO — a question for Bray, not a change
-- ---------------------------------------------------------------------------
ALTER TABLE trucks ADD COLUMN working_capacity_je REAL;
ALTER TABLE trucks ADD COLUMN working_capacity_basis TEXT;
ALTER TABLE trucks ADD COLUMN working_capacity_at TEXT;
ALTER TABLE trucks ADD COLUMN capacity_concern TEXT;
ALTER TABLE trucks ADD COLUMN capacity_concern_at TEXT;

-- ---------------------------------------------------------------------------
-- 3. TODAY'S TRUTH ABOUT ONE TRUCK, separate from what it teaches.
--
-- A truck that would not take its planned load has to be planned as the truck
-- it actually is for the REST OF TODAY — immediately, without waiting for
-- three Saturdays of evidence. That is operational truth for one day, and it
-- must not leak into tomorrow's plan. One row per truck per day; a second
-- report the same day replaces the first rather than stacking.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS truck_day_capacity (
  id              TEXT PRIMARY KEY,
  delivery_date   TEXT NOT NULL,
  truck_id        TEXT NOT NULL,
  driver_id       TEXT NOT NULL,
  capacity_je     REAL NOT NULL,        -- what actually fit today
  planned_je      REAL,                 -- what the plan asked it to take
  observation_id  TEXT,                 -- the evidence row this came from
  route_id        TEXT,
  load_index      INTEGER,
  /* WHOSE WOOD IS ON THE TRUCK AND WHOSE STAYED AT THE BARN. The repair uses
     these to keep the plan physically true: a customer whose wood is still at
     the barn must come after the customers whose wood is aboard, or the new
     route sends the driver to a house with the wrong wood in the bed. Order
     ids, because route stops are rewritten when a repair applies. */
  loaded_order_ids_json      TEXT,
  left_behind_order_ids_json TEXT,
  recorded_at     TEXT NOT NULL,
  recorded_by     TEXT NOT NULL,
  CHECK (capacity_je > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS truck_day_capacity_one
  ON truck_day_capacity (delivery_date, truck_id);

-- ---------------------------------------------------------------------------
-- 4. A DRIVER'S PROPOSED CORRECTION, which is not yet a correction.
--
-- `/api/driver/order-correction` wrote a stop amendment AND repriced the stop
-- and the revenue ledger on the driver's word, then raised an exception after
-- the fact. The order's own item lines were never touched, which was right —
-- but the MONEY moved without anybody approving it.
--
-- A proposal lives in its own table ON PURPOSE. The route download reads
-- "latest amendment wins"; a proposal stored as an amendment would appear on
-- the driver's route as though it had been approved. Here it cannot.
-- On APPROVE the existing correction transaction runs exactly once. On
-- REJECT nothing changes but this row.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_correction_proposals (
  id                 TEXT PRIMARY KEY,
  route_stop_id      TEXT NOT NULL,
  order_id           TEXT NOT NULL,
  driver_id          TEXT NOT NULL,
  from_items_json    TEXT NOT NULL,
  to_items_json      TEXT NOT NULL,
  from_summary       TEXT,
  to_summary         TEXT,
  from_amount_cents  INTEGER,
  to_amount_cents    INTEGER,
  reason             TEXT NOT NULL,
  expected_revision  INTEGER,
  write_key          TEXT,
  status             TEXT NOT NULL DEFAULT 'PROPOSED',
  decided_by         TEXT,
  decided_at         TEXT,
  decision_note      TEXT,
  amendment_id       TEXT,              -- the amendment an APPROVE produced
  created_at         TEXT NOT NULL,
  -- APPLYING is the claim an approval takes before it runs the transaction, so two
  -- taps a moment apart cannot both apply one correction.
  CHECK (status IN ('PROPOSED', 'APPLYING', 'APPROVED', 'REJECTED', 'SUPERSEDED'))
);
CREATE UNIQUE INDEX IF NOT EXISTS order_correction_proposals_key
  ON order_correction_proposals (write_key) WHERE write_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_correction_proposals_open
  ON order_correction_proposals (status, created_at);

-- ---------------------------------------------------------------------------
-- 5. EVERY TIME HSF CONSIDERED REPAIRING A DAY, AND WHAT IT DECIDED.
--
-- Two jobs. It is the COALESCING guard: ten execution events arriving in one
-- second when a phone reconnects must not re-plan the day ten times, so a run
-- that starts while another began moments ago is recorded as COALESCED and does
-- nothing. And it is the record of what the machine did on its own — every
-- automatic change to a route a driver is holding has to be answerable later:
-- what triggered it, what was proposed, and why it was or was not applied.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS repair_attempts (
  id              TEXT PRIMARY KEY,
  delivery_date   TEXT NOT NULL,
  trigger_kind    TEXT NOT NULL,         -- CAPACITY_MISS | DRIVER_WITHDREW | ...
  trigger_ref     TEXT,                  -- the event/row that caused it
  verdict         TEXT,                  -- NO_CHANGE | AUTO_APPLIED | NEEDS_APPROVAL | COALESCED | FAILED
  reasons_json    TEXT,
  plan_id         TEXT,
  plan_version    INTEGER,
  started_at      TEXT NOT NULL,
  finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS repair_attempts_date ON repair_attempts (delivery_date, started_at);

-- ---------------------------------------------------------------------------
-- 6. A STOP A RE-PLAN REMOVED, REMEMBERED.
--
-- A commit deletes any stop the new plan no longer holds — deliberately, so a
-- cancelled delivery does not linger on a driver's phone. But a phone that was
-- offline still holds that stop and replays events for it, and a deleted row
-- could only be answered NOT_YOURS: true, and unhelpful. The driver was never
-- told the customer had CANCELLED, which is the whole point of STOP_CANCELED
-- (5.0H.21). Automatic repairs make re-plans more frequent, so this is recorded
-- in the same batch as the delete, and the refusal stays precise.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS route_stop_tombstones (
  stop_id     TEXT PRIMARY KEY,
  order_id    TEXT,
  route_id    TEXT,
  driver_id   TEXT,
  removed_at  TEXT NOT NULL
);
