/* WHAT A GATE ROUND ACTUALLY PROVED (5.0H.83).
 *
 * Four outcomes, never fewer:
 *
 *   PASS             the suite ran and every assertion held
 *   FAIL             the suite ran and at least one assertion did not
 *   NOT RUN          the suite never executed (no server, the round stopped
 *                    before it, or it printed no assertions)
 *   HARNESS FAILURE  the machinery around the suite broke: the dev server never
 *                    came up, the gate itself threw
 *
 * THE DEFECT THIS REPLACES. `ensureServer` throws "test server never became
 * ready". In the 5.0H.82 gate that throw escaped `runSuiteSupervised`, the
 * gate process died, and no round record was written at all: the suites after
 * it were not NOT RUN, they were simply absent, and the only record on disk was
 * whatever an earlier round had left. A reader could not tell a slept machine
 * from a missing suite from a stale green log.
 *
 * So the supervised loop lives here, where it can be tested without a server:
 * a harness throw is recorded against the suite it happened on, every suite
 * after it is recorded NOT RUN with the reason, and the verdict compares what
 * ran against what was PLANNED. A round is green only when every planned gate
 * is present and PASS. A partial round is never green. */

export const PASS = 'PASS';
export const FAIL = 'FAIL';
export const NOT_RUN = 'NOT RUN';
export const HARNESS_FAILURE = 'HARNESS FAILURE';

export function notRunGate(name, category, reason) {
  return { name, category, status: NOT_RUN, passed: null, failed: null,
    not_run_reason: reason, started_at: null, finished_at: new Date().toISOString() };
}

export function harnessFailureGate(name, category, err) {
  return { name, category, status: HARNESS_FAILURE, passed: null, failed: null,
    error: String((err && err.message) || err).slice(0, 500),
    started_at: null, finished_at: new Date().toISOString() };
}

/* Run each planned item with `runOne(item)`, which returns a gate record or
   throws. `record(gate)` persists it immediately. After the first harness
   failure nothing else is attempted: a dead harness makes every later result
   meaningless, and the reader needs to see them as NOT RUN, not as FAIL. */
export async function runPlanned(items, runOne, record, state = { harness: null }) {
  for (const item of items) {
    if (state.harness) {
      record(notRunGate(item.name, item.category, 'HARNESS FAILURE earlier: ' + state.harness));
      continue;
    }
    let gate;
    try {
      gate = await runOne(item);
    } catch (err) {
      state.harness = item.name + ': ' + String((err && err.message) || err).slice(0, 200);
      record(harnessFailureGate(item.name, item.category, err));
      continue;
    }
    if (!gate || !gate.status) {
      record(harnessFailureGate(item.name, item.category, 'runner returned no status'));
      state.harness = item.name + ': runner returned no status';
    }
  }
  return state;
}

/* The round's verdict, from what was planned and what was recorded. The last
   record for a name wins (a supervised re-run replaces its first attempt). */
export function roundVerdict(planned, gates) {
  const last = new Map();
  for (const g of gates) last.set(g.name, g);
  const plannedNames = [...new Set(planned)];
  const missing = plannedNames.filter((n) => !last.has(n));
  const final = [...last.values()];
  const count = (s) => final.filter((g) => g.status === s).length;
  const counts = {
    planned: plannedNames.length,
    recorded: final.length,
    pass: count(PASS),
    fail: count(FAIL),
    not_run: count(NOT_RUN) + missing.length,
    harness_failure: count(HARNESS_FAILURE),
    missing: missing.length,
    other: final.filter((g) => ![PASS, FAIL, NOT_RUN, HARNESS_FAILURE].includes(g.status)).length
  };
  const green = plannedNames.length > 0 && missing.length === 0 &&
    counts.fail === 0 && counts.not_run === 0 && counts.harness_failure === 0 &&
    counts.other === 0 && final.every((g) => g.status === PASS);
  const verdict = green ? 'GREEN'
    : counts.harness_failure ? 'HARNESS FAILURE'
    : counts.fail ? 'FAIL'
    : 'INCOMPLETE';
  return { green, verdict, counts, missing };
}

export function suitesLine(counts) {
  return 'suites: ' + counts.pass + ' PASS, ' + counts.fail + ' FAIL, ' +
    counts.not_run + ' NOT RUN, ' + counts.harness_failure + ' HARNESS FAILURE' +
    ' (planned ' + counts.planned + ', missing ' + counts.missing + ')';
}
