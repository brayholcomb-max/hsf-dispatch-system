/* GATE SHARDS: THE PLAN, THE ASSIGNMENT A SHARD READS, AND THE MERGE (gate-shards-1, 2026-10-19).
 *
 * WHY. One round runs ~450 suites one after another against one dev server and one local D1, about
 * 1 h 45 min on the build Mac; a release needs two green rounds in a row. Most of that time is
 * browser suites, and every browser suite already runs in its own clean world (release-gate.mjs
 * restores a byte-identical snapshot of migrate + seed + cutover before each one), so they do not
 * depend on each other or on anything earlier in the round. They can run side by side, each group
 * against its own server and database, as long as nothing else is shared.
 *
 * WHAT A SHARD IS. A complete gate round (scripts/gate-round.sh, scripts/release-gate.mjs, the same
 * suites, the same supervisor, the same retry rule, the same per-suite verdict) restricted to the
 * suites this plan gives it, in its own checkout of the same commit, with its own:
 *   port        8790 + k (8788 is the serial gate's, 8799 belongs to the map-key suites)
 *   database    the checkout's own .wrangler/state (a fresh migrate + seed + cutover, as every round)
 *   Chrome tag  hsf-chrome-s<k>-…, so its reaper and leak check only ever touch its own browsers
 *   logs        /tmp/gate-round-<round>-s<k>.log and the checkout's own release/ record
 *
 * WHAT STAYS TOGETHER, AND WHY (STICKY_GROUPS below):
 *   serial-chain  every backend suite and the migration suite, in serial order, in shard 1. They
 *                 share ONE database through the phase and several depend on what earlier ones left
 *                 (preferred drivers for preauth-logistics, a 400+ roster, operator-core's price).
 *                 Nobody has proved which of 300+ suites are independent, so none are split: the
 *                 backend phase of a shard round is the backend phase of a serial round, byte for
 *                 byte in order and starting state.
 *   map-port-8799 operator-map-usable brings up its own wrangler on 8799 (the only port the browser
 *                 map key's referrer allows), and csp-does-not-break-the-app does too whenever no
 *                 shared server answers. Two shards must never race for 8799.
 *
 * WHAT A SHARDED ROUND MUST PROVE (mergeShards): every planned gate of the serial round is present
 * exactly once (the leak check once per shard), every shard's own round is GREEN on the same sha
 * with a clean tree and the same plan, every shard exited 0, and nothing a shard started is still
 * running. Then the merged record is judged by the same roundVerdict() a serial round is, and the
 * wrapper (scripts/gate-two-rounds.sh) applies the same checks to it. A sharded round can only be
 * stricter than a serial one, never looser.
 *
 * Pure functions only: no server, no process. tests/harness/gate-shards.test.mjs exercises them. */

import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { roundVerdict, plannedNames, TREE_GATES_BEFORE, TREE_GATES_AFTER, PER_SHARD_GATES,
  PASS, FAIL, NOT_RUN, HARNESS_FAILURE } from './gate-accounting.mjs';

export const PLAN_VERSION = 1;
export const MAX_SHARDS = 8;
export const SHARD_BASE_PORT = 8790;
/* 8788 is the serial gate's port; 8799 is the map-key suites'. A shard never takes either. */
export const RESERVED_PORTS = new Set([8788, 8799]);
/* Migrate + seed + cutover at round start, plus the pristine browser world: measured ~90-120 s. */
export const SHARD_SETUP_SECONDS = 120;
/* A suite with no recorded duration (a new one) is costed at its category's median, else this. */
export const UNKNOWN_SUITE_SECONDS = 60;

export const STICKY_GROUPS = [
  { id: 'serial-chain', pin: 1,
    why: 'backend + migration suites share one database through the phase and some depend on state ' +
         'earlier ones left; kept whole, in serial order, starting from the same fresh world',
    test: (s) => s.category === 'product' || s.category === 'migration' },
  { id: 'map-port-8799',
    why: 'these suites bring up their own wrangler on 8799 (the map key\'s only allowed port); two ' +
         'shards must never race for it',
    test: (s) => s.name === 'browser/operator-map-usable' || s.name === 'browser/csp-does-not-break-the-app' ||
      s.name === 'browser/operator-map-visual' }
];

export const shardTag = (k) => 's' + k;
export function shardPort(k) {
  let p = SHARD_BASE_PORT - 1, n = 0;
  while (n < k) { p += 1; if (!RESERVED_PORTS.has(p)) n += 1; }
  return p;
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
/* Canonical JSON (sorted keys) so a plan's hash is a function of its content only. */
export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}
export function planHash(plan) {
  const { plan_sha256, ...body } = plan; // eslint-disable-line no-unused-vars
  return sha256(canonical(body));
}

/* ---- costs ------------------------------------------------------------------------------------ */
export function suiteCost(suite, durations) {
  const d = durations && durations.suites ? durations.suites[suite.name] : null;
  if (d && typeof d.seconds === 'number' && d.seconds > 0) return d.seconds;
  const c = durations && durations.category_median ? durations.category_median[suite.category] : null;
  return typeof c === 'number' && c > 0 ? c : UNKNOWN_SUITE_SECONDS;
}
export function treeGateCost(name, durations) {
  const d = durations && durations.tree_gates ? durations.tree_gates[name] : null;
  return typeof d === 'number' && d >= 0 ? d : 5;
}

/* ---- the plan --------------------------------------------------------------------------------- */
/* Deterministic: the same suites on disk, the same durations file and the same N always give the
   same plan, on the Mac and on a CI runner. Longest-processing-time-first, sticky groups as units,
   the serial chain pinned to shard 1, ties broken by serial order and lowest shard index. */
export function makePlan({ suites, shards, durations = null, durationsSha256 = null }) {
  const N = Number(shards);
  if (!Number.isInteger(N) || N < 1 || N > MAX_SHARDS) throw new Error('shards must be an integer 1..' + MAX_SHARDS + ', got ' + shards);
  if (!Array.isArray(suites) || !suites.length) throw new Error('no suites to plan');
  const index = new Map(suites.map((s, i) => [s.name, i]));
  if (index.size !== suites.length) throw new Error('duplicate suite names on disk');

  /* Units: each sticky group (with at least one member), then every other suite alone. */
  const units = [];
  const groupOf = new Map();
  for (const g of STICKY_GROUPS) {
    const members = suites.filter((s) => g.test(s) && !groupOf.has(s.name));
    if (!members.length) continue;
    const u = { id: g.id, pin: g.pin || null, why: g.why, suites: members.map((s) => s.name),
      cost: members.reduce((a, s) => a + suiteCost(s, durations), 0) };
    for (const s of members) groupOf.set(s.name, u);
    units.push(u);
  }
  for (const s of suites) {
    if (groupOf.has(s.name)) continue;
    units.push({ id: s.name, pin: null, why: null, suites: [s.name], cost: suiteCost(s, durations) });
  }
  if (units.length < N) throw new Error('only ' + units.length + ' plannable units for ' + N + ' shards');

  /* The tree gates run with the serial chain (shard 1). */
  const treeGates = [...TREE_GATES_BEFORE, ...TREE_GATES_AFTER].filter((g) => !PER_SHARD_GATES.includes(g));
  const loads = Array.from({ length: N }, (_, i) => ({
    index: i + 1, cost: SHARD_SETUP_SECONDS + treeGateCost('no-test-process-leak', durations), names: [] }));
  loads[0].cost += treeGates.reduce((a, g) => a + treeGateCost(g, durations), 0);

  const firstIndex = (u) => index.get(u.suites[0]);
  const pinned = units.filter((u) => u.pin);
  const free = units.filter((u) => !u.pin)
    .sort((a, b) => (b.cost - a.cost) || (firstIndex(a) - firstIndex(b)));
  for (const u of pinned) {
    const slot = loads[Math.min(u.pin, N) - 1];
    slot.cost += u.cost; slot.names.push(...u.suites);
  }
  for (const u of free) {
    let best = loads[0];
    for (const l of loads) if (l.cost < best.cost - 1e-9) best = l;
    best.cost += u.cost; best.names.push(...u.suites);
  }
  for (const l of loads) if (!l.names.length) throw new Error('shard ' + l.index + ' would run no suites; use fewer shards');

  const assignment = loads.map((l) => ({
    index: l.index,
    tag: shardTag(l.index),
    port: shardPort(l.index),
    suites: l.names.slice().sort((a, b) => index.get(a) - index.get(b)),
    tree_gates: l.index === 1 ? treeGates : [],
    est_seconds: Math.round(l.cost)
  }));
  const plan = {
    version: PLAN_VERSION,
    shards: N,
    planned: plannedNames(suites),
    suites: suites.map((s) => s.name),
    per_shard_gates: PER_SHARD_GATES.slice(),
    groups: units.filter((u) => u.why).map((u) => ({ id: u.id, why: u.why, suites: u.suites,
      shard: assignment.find((a) => a.suites.includes(u.suites[0])).index })),
    durations_sha256: durationsSha256,
    assignment,
    est_round_seconds: Math.max(...assignment.map((a) => a.est_seconds))
  };
  plan.plan_sha256 = planHash(plan);
  return plan;
}

/* Every way a plan can be wrong for THIS tree. An empty list means it is usable. */
export function validatePlan(plan, suites) {
  const problems = [];
  if (!plan || typeof plan !== 'object') return ['no plan'];
  if (plan.version !== PLAN_VERSION) problems.push('plan version ' + plan.version + ' is not ' + PLAN_VERSION);
  if (plan.plan_sha256 !== planHash(plan)) problems.push('plan_sha256 does not match the plan\'s content (edited after it was made)');
  const want = plannedNames(suites);
  if (canonical(plan.planned) !== canonical(want)) {
    const have = new Set(plan.planned || []);
    const missing = want.filter((n) => !have.has(n));
    const extra = (plan.planned || []).filter((n) => !want.includes(n));
    problems.push('the plan was made for a different suite list (missing ' + missing.length + ': ' +
      missing.slice(0, 5).join(' ') + '; extra ' + extra.length + ': ' + extra.slice(0, 5).join(' ') + ')');
  }
  if (canonical(plan.suites) !== canonical(suites.map((s) => s.name))) problems.push('plan.suites is not this tree\'s suite list in serial order');
  const A = Array.isArray(plan.assignment) ? plan.assignment : [];
  if (A.length !== plan.shards) problems.push('assignment has ' + A.length + ' shards, plan says ' + plan.shards);
  const seen = new Map();
  const ports = new Set(), tags = new Set();
  A.forEach((a, i) => {
    if (a.index !== i + 1) problems.push('shard at position ' + (i + 1) + ' says index ' + a.index);
    if (a.tag !== shardTag(a.index)) problems.push('shard ' + a.index + ' tag ' + a.tag);
    if (!Number.isInteger(a.port) || RESERVED_PORTS.has(a.port) || a.port < SHARD_BASE_PORT) problems.push('shard ' + a.index + ' port ' + a.port + ' is not a shard port');
    if (ports.has(a.port)) problems.push('two shards on port ' + a.port);
    if (tags.has(a.tag)) problems.push('two shards tagged ' + a.tag);
    ports.add(a.port); tags.add(a.tag);
    for (const n of [...(a.suites || []), ...(a.tree_gates || [])]) {
      if (seen.has(n)) problems.push(n + ' is planned in shard ' + seen.get(n) + ' AND shard ' + a.index);
      seen.set(n, a.index);
    }
    for (const g of (a.tree_gates || [])) if (PER_SHARD_GATES.includes(g)) problems.push(g + ' is per-shard, not assigned');
    const order = (a.suites || []).map((n) => plan.suites.indexOf(n));
    if (order.some((x, j) => x < 0 || (j && x <= order[j - 1]))) problems.push('shard ' + a.index + ' suites are not in serial order');
  });
  for (const n of want) {
    if (PER_SHARD_GATES.includes(n)) continue;
    if (!seen.has(n)) problems.push(n + ' is planned in no shard');
  }
  for (const n of seen.keys()) if (!want.includes(n)) problems.push(n + ' is not a planned gate of this tree');
  /* Sticky groups hold. */
  for (const g of STICKY_GROUPS) {
    const members = suites.filter((s) => g.test(s)).map((s) => s.name);
    const where = new Set(members.map((n) => seen.get(n)));
    if (where.size > 1) problems.push('sticky group ' + g.id + ' is split across shards ' + [...where].join(','));
    if (g.pin && members.length && seen.get(members[0]) !== Math.min(g.pin, plan.shards)) problems.push('sticky group ' + g.id + ' is not in shard ' + g.pin);
  }
  return problems;
}

/* ---- what one shard reads (release-gate.mjs) -------------------------------------------------- */
/* null for a serial round. Otherwise the shard's assignment, after checking that the plan fits this
   tree and that this process was started on the plan's port and Chrome tag. Throws on any mismatch:
   a shard that cannot prove what it is must not run as one. */
export function readShardAssignment(env, suites, port) {
  const spec = env.HSF_GATE_SHARD || '';
  if (!spec) return null;
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(spec);
  if (!m) throw new Error('HSF_GATE_SHARD must be K/N, got ' + JSON.stringify(spec));
  const K = Number(m[1]), N = Number(m[2]);
  if (K > N || N > MAX_SHARDS) throw new Error('HSF_GATE_SHARD ' + spec + ' is out of range');
  const file = env.HSF_GATE_SHARD_PLAN || '';
  if (!file || !existsSync(file)) throw new Error('HSF_GATE_SHARD_PLAN does not name a plan file: ' + JSON.stringify(file));
  const plan = JSON.parse(readFileSync(file, 'utf8'));
  const problems = validatePlan(plan, suites);
  if (problems.length) throw new Error('the shard plan does not fit this tree: ' + problems.slice(0, 4).join('; '));
  if (plan.shards !== N) throw new Error('HSF_GATE_SHARD says ' + N + ' shards, the plan has ' + plan.shards);
  const a = plan.assignment[K - 1];
  if ((env.HSF_CHROME_TAG || '') !== a.tag) throw new Error('HSF_CHROME_TAG is ' + JSON.stringify(env.HSF_CHROME_TAG || '') + ', shard ' + K + ' must run as ' + a.tag);
  if (Number(port) !== a.port) throw new Error('this gate is on port ' + port + ', shard ' + K + ' must run on ' + a.port);
  if (env.HSF_GATE_ONLY) throw new Error('HSF_GATE_ONLY (a targeted proof run) cannot be combined with a shard');
  return { index: K, of: N, tag: a.tag, port: a.port, suites: new Set(a.suites), tree_gates: a.tree_gates.slice(),
    plan_sha256: plan.plan_sha256, plan_file: file, planned_suites: a.suites.slice() };
}

/* The exact verdict line a shard prints. It can never be read as a round's verdict: the wrapper and
   the merger both look for lines that START with "ROUND VERDICT: ". */
export const shardVerdictLine = (k, n, verdict, short) =>
  'SHARD ' + k + '/' + n + ' (not a whole round) — ROUND VERDICT: ' + verdict + ' ON ' + short;

/* ---- the merge -------------------------------------------------------------------------------- */
/* shards: [{ index, record (parsed or null), log (text or null), exit_code (number or null) }]
   expect: { sha (full), short (7) }   machineLeak: profiles of ours still alive after every shard
   ended (null when not measured, e.g. on CI where each shard had its own runner).
   Returns { gates, verdict, problems } — gates in serial planned order, one per planned name. */
export function mergeShards({ plan, suites, shards, expect, machineLeak = null }) {
  const problems = [...validatePlan(plan, suites).map((p) => 'plan: ' + p)];
  const N = plan.shards;
  const byIndex = new Map();
  for (const s of shards || []) {
    if (byIndex.has(s.index)) problems.push('shard ' + s.index + ' was given twice');
    byIndex.set(s.index, s);
  }
  const lastByName = (gates) => { const m = new Map(); for (const g of gates || []) m.set(g.name, g); return m; };
  const recs = new Map();
  for (let k = 1; k <= N; k++) {
    const s = byIndex.get(k);
    const a = plan.assignment[k - 1];
    if (!s) { problems.push('shard ' + k + ': no result at all'); continue; }
    if (s.exit_code !== 0) problems.push('shard ' + k + ': its round exited ' + s.exit_code);
    const r = s.record;
    if (!r) { problems.push('shard ' + k + ': wrote no round record'); continue; }
    const sh = r.shard || {};
    if (sh.index !== k || sh.of !== N) problems.push('shard ' + k + ': its record says shard ' + sh.index + '/' + sh.of);
    if (sh.plan_sha256 !== plan.plan_sha256) problems.push('shard ' + k + ': ran a different plan (' + String(sh.plan_sha256).slice(0, 12) + ')');
    if (sh.tag !== a.tag || sh.port !== a.port) problems.push('shard ' + k + ': ran as ' + sh.tag + ' on ' + sh.port + ', planned ' + a.tag + ' on ' + a.port);
    if (!r.source || r.source.sha !== expect.sha) problems.push('shard ' + k + ': tested ' + (r.source && r.source.sha) + ', not ' + expect.sha);
    if (!r.source || r.source.dirty !== false) problems.push('shard ' + k + ': its tree was not clean (dirty ' + (r.source && r.source.dirty) + ')');
    if (r.fresh_db_attested !== true) problems.push('shard ' + k + ': no fresh database attested');
    if (r.targeted_only) problems.push('shard ' + k + ': was a targeted proof run');
    if (r.green !== true || r.verdict !== 'GREEN') problems.push('shard ' + k + ': verdict ' + r.verdict);
    const shardPlanned = plannedNames(suites.filter((x) => a.suites.includes(x.name)),
      (g) => a.tree_gates.includes(g) || PER_SHARD_GATES.includes(g));
    const names = [...lastByName(r.gates).keys()];
    const extra = names.filter((n) => !shardPlanned.includes(n));
    if (extra.length) problems.push('shard ' + k + ': recorded gates it was not given: ' + extra.slice(0, 5).join(' '));
    const missing = shardPlanned.filter((n) => !names.includes(n));
    if (missing.length) problems.push('shard ' + k + ': never recorded ' + missing.length + ': ' + missing.slice(0, 5).join(' '));
    const lines = String(s.log || '').split('\n').filter((l) => /ROUND VERDICT: /.test(l));
    const wantLine = shardVerdictLine(k, N, 'GREEN', expect.short);
    if (!lines.length || lines[lines.length - 1].trim() !== wantLine) {
      problems.push('shard ' + k + ': its log does not end with "' + wantLine + '" (got ' + JSON.stringify(lines[lines.length - 1] || null) + ')');
    }
    if (lines.some((l) => /^ROUND VERDICT: /.test(l))) problems.push('shard ' + k + ': its log carries a whole-round verdict line');
    recs.set(k, lastByName(r.gates));
  }
  if (machineLeak !== null && machineLeak !== 0) problems.push(machineLeak + ' harness browser profile(s) survived every shard');

  const owner = new Map();
  for (const a of plan.assignment) for (const n of [...a.suites, ...a.tree_gates]) owner.set(n, a.index);
  const gates = [];
  for (const name of plan.planned) {
    if (PER_SHARD_GATES.includes(name)) {
      const per = [];
      for (let k = 1; k <= N; k++) {
        const g = recs.has(k) ? recs.get(k).get(name) : null;
        per.push({ shard: k, status: g ? g.status : 'MISSING', detail: g ? (g.detail || null) : null, leaked: g ? g.leaked : null });
      }
      if (per.some((p) => p.status === 'MISSING')) continue; /* missing: roundVerdict counts it */
      const allPass = per.every((p) => p.status === PASS) && (machineLeak === null || machineLeak === 0);
      gates.push({ name, category: 'packaging', status: allPass ? PASS : FAIL, per_shard: per,
        machine_wide_leak: machineLeak,
        detail: allPass ? 'no test-owned browser survived any shard' : 'a test-owned browser survived (see per_shard / machine_wide_leak)' });
      continue;
    }
    const k = owner.get(name);
    for (const [j, m] of recs) {
      if (j !== k && m.has(name)) problems.push(name + ' was recorded by shard ' + j + ' but planned in shard ' + k + ' (duplicate)');
    }
    const g = recs.has(k) ? recs.get(k).get(name) : null;
    if (g) gates.push({ ...g, shard: k });
  }
  const base = roundVerdict(plan.planned, gates);
  const green = base.green && problems.length === 0;
  const verdict = green ? 'GREEN' : (base.green ? HARNESS_FAILURE : base.verdict);
  return { gates, problems, verdict: { ...base, green, verdict, counts: { ...base.counts, shard_problems: problems.length } } };
}

/* For reports: how a merged round's suites compare with a serial round's (validation). */
export function compareRounds(baselineGates, candidateGates) {
  const last = (gs) => { const m = new Map(); for (const g of gs || []) m.set(g.name, g); return m; };
  const A = last(baselineGates), B = last(candidateGates);
  const onlyBaseline = [...A.keys()].filter((n) => !B.has(n));
  const onlyCandidate = [...B.keys()].filter((n) => !A.has(n));
  const rows = [];
  for (const [n, a] of A) {
    if (!B.has(n)) continue;
    const b = B.get(n);
    /* A tree gate's "passed" is a file count (syntax counts every .js/.mjs file), not assertions,
       so it is compared by status only. Suites are compared by status AND assertion count. */
    const isSuite = /^(backend|browser|migration)\//.test(n);
    rows.push({ name: n, baseline_status: a.status, candidate_status: b.status,
      baseline_passed: a.passed === undefined ? null : a.passed, candidate_passed: b.passed === undefined ? null : b.passed,
      same_status: a.status === b.status, same_count: !isSuite || (a.passed ?? null) === (b.passed ?? null) });
  }
  return { onlyBaseline, onlyCandidate, rows };
}

export { PASS, FAIL, NOT_RUN, HARNESS_FAILURE };
