import { readdirSync } from 'node:fs';
import { join } from 'node:path';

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

/* ---- WHAT A ROUND RUNS, IN ONE PLACE (gate-shards-1, 2026-10-19) -------------------------------
 *
 * Moved here verbatim from release-gate.mjs so the shard planner (scripts/gate-shard-plan.mjs) and
 * the shard merger discover EXACTLY the list a serial round runs, from the same code. A second copy
 * of this discovery in the planner is how a suite would one day be planned by one and run by the
 * other — or by neither, silently.
 *
 * Order matters and is the serial gate order: every backend suite (sorted), the migration suite,
 * then every browser suite (sorted). Backend suites share one database through the phase, so this
 * order is also the order of the state they hand each other. */
export function discoverSuites(root) {
  const BACKEND = readdirSync(join(root, 'tests/backend')).filter((f) => f.endsWith('.test.mjs')).sort();
  const BROWSER = readdirSync(join(root, 'tests/browser'))
    .filter((f) => f.endsWith('.browser.mjs')).sort();
  return [
    ...BACKEND.map((f) => ({ name: 'backend/' + f, file: 'tests/backend/' + f, category: 'product' })),
    { name: 'migration/migration.test.mjs', file: 'tests/migration/migration.test.mjs', category: 'migration' },
    ...BROWSER.map((f) => {
      const isMobile = /mobile-measure/.test(f);
      return { name: 'browser/' + f.replace(/\.browser\.mjs$/, ''), file: 'tests/browser/' + f,
        category: isMobile ? 'mobile' : 'browser', timeout: isMobile ? 1500000 : 900000 };
    })
  ];
}

/* The gates that are not suites. They check the whole tree, not a server, so a sharded round runs
   each of them exactly once (in the shard the plan names) — except the leak check, which is about
   what THIS shard's suites left running and so runs in every shard. */
export const TREE_GATES_BEFORE = ['syntax'];
export const TREE_GATES_AFTER = ['worker-compile', 'source-deploy-parity', 'no-test-process-leak',
  'secret-scan', 'customer-privacy-scan'];
export const PER_SHARD_GATES = ['no-test-process-leak'];

/* The planned list, in serial order. `owns(name)` limits the tree gates (a shard's own list). */
export function plannedNames(suites, owns = () => true) {
  return [...TREE_GATES_BEFORE.filter(owns), ...suites.map((s) => s.name), ...TREE_GATES_AFTER.filter(owns)];
}
