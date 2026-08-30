/* 0026 — the evidence base for actual-versus-planned (5.0H.18, Part 4).

   The system now plans a Saturday: how long each stop should take, how much
   fits on a truck, how many loads a day needs. Every one of those numbers is a
   MODEL. Until this migration nothing recorded what actually happened next to
   what was predicted, so no number could ever be checked, and a wrong service
   time or a wrong capacity would go on being wrong forever while looking
   authoritative on the Operator's screen.

   THE ONE RULE THIS TABLE EXISTS TO ENFORCE: observing reality never rewrites
   the standard. `standards` and `trucks.capacity_juniors` are changed by a
   person, deliberately, with a note. What lives here is evidence a person can
   look at when they decide to make that change — and nothing in the runtime
   reads these rows back into a plan.

   Append-only, like every other evidence table here: a measurement that can be
   edited after the fact is not a measurement. */

CREATE TABLE IF NOT EXISTS plan_actuals (
  id TEXT PRIMARY KEY,
  delivery_date TEXT NOT NULL,
  route_id TEXT,
  driver_id TEXT,
  /* STOP | LOAD | DAY — what this row is about. */
  scope TEXT NOT NULL,
  route_stop_id TEXT,
  order_id TEXT,
  load_index INTEGER,
  /* What was predicted, and what happened. Both nullable: a missing actual is
     "not measured", which is a different fact from zero and is stored as one. */
  metric TEXT NOT NULL,          -- SERVICE_MINUTES | LOAD_MINUTES | DAY_MINUTES | JUNIOR_EQUIVALENTS
  planned REAL,
  actual REAL,
  /* Where each side came from, so nobody has to guess later which of two
     disagreeing numbers was the model and which was the stopwatch. */
  planned_basis TEXT,
  actual_basis TEXT,
  standards_rev INTEGER,
  capacity_je REAL,
  note TEXT,
  write_key TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_plan_actuals_date ON plan_actuals (delivery_date);
CREATE INDEX IF NOT EXISTS idx_plan_actuals_driver ON plan_actuals (driver_id, delivery_date);
CREATE INDEX IF NOT EXISTS idx_plan_actuals_metric ON plan_actuals (metric, delivery_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plan_actuals_write_key
  ON plan_actuals (write_key) WHERE write_key IS NOT NULL;

/* APPEND ONLY. */
CREATE TRIGGER IF NOT EXISTS trg_plan_actuals_no_update
BEFORE UPDATE ON plan_actuals
BEGIN
  SELECT RAISE(ABORT, 'plan_actuals is append-only: recorded evidence is never edited');
END;

CREATE TRIGGER IF NOT EXISTS trg_plan_actuals_no_delete
BEFORE DELETE ON plan_actuals
BEGIN
  SELECT RAISE(ABORT, 'plan_actuals is append-only: recorded evidence is never deleted');
END;

/* A row that is neither planned nor actual records nothing and would dilute
   every average computed from this table. */
CREATE TRIGGER IF NOT EXISTS trg_plan_actuals_needs_a_number
BEFORE INSERT ON plan_actuals
WHEN NEW.planned IS NULL AND NEW.actual IS NULL
BEGIN
  SELECT RAISE(ABORT, 'plan_actuals needs a planned value, an actual value, or both');
END;
