/* GATE SHARDS, THE COMMAND LINE (gate-shards-1, 2026-10-19). The logic is in gate-shard-plan.mjs.
 *
 *   node scripts/gate-shards.mjs plan --shards N [--durations scripts/gate-durations.json] [--out plan.json]
 *       The shard plan for THIS tree: which suites each shard runs, its port and Chrome tag, and the
 *       estimated time. Deterministic: same suites + same durations file + same N = same plan.
 *
 *   node scripts/gate-shards.mjs merge --round R --plan plan.json
 *         --shard-record K=<path> --shard-log K=<path> --shard-exit K=<code|file> (once per shard)
 *         [--machine-leak <n>] [--since <epoch ms>] [--log-out /tmp/gate-round-R.log] [--record-out <path>]
 *       One round record and one round log from N shard rounds, judged by the same roundVerdict() a
 *       serial round is, plus every shard check (gate-shard-plan.mjs mergeShards). Writes
 *       release/RELEASE_RESULTS_<label>_round<R>.json and the round log; exit 0 only when GREEN.
 *
 *   node scripts/gate-shards.mjs durations --out scripts/gate-durations.json <evidence dir> ...
 *       Per-suite cost (median of passing runs) from past round records in
 *       ~/Desktop/HSF_QUALIFICATION/<sha>/ — only records whose sha is the directory's own.
 *
 *   node scripts/gate-shards.mjs compare --baseline <round record> [--baseline2 <round record>]
 *         --candidate <round record> [--changed-tests <file>] [--out report.json]
 *       Validation: does a sharded round run exactly the serial round's suites, with the same results? */

import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, basename } from 'node:path';
import { discoverSuites, suitesLine, NOT_RUN, HARNESS_FAILURE } from './gate-accounting.mjs';
import { makePlan, validatePlan, mergeShards, compareRounds, sha256, PASS } from './gate-shard-plan.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (name, dflt = null) => { const i = argv.indexOf('--' + name); return i === -1 ? dflt : argv[i + 1]; };
const opts = (name) => { const out = []; argv.forEach((a, i) => { if (a === '--' + name) out.push(argv[i + 1]); }); return out; };
const kv = (name) => {
  const m = new Map();
  for (const v of opts(name)) {
    const x = /^(\d+)=(.*)$/.exec(v || '');
    if (!x) { console.log('bad --' + name + ' ' + v + ' (want K=value)'); process.exit(2); }
    m.set(Number(x[1]), x[2]);
  }
  return m;
};
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const DEFAULT_DURATIONS = join(ROOT, 'scripts/gate-durations.json');

function loadDurations(path) {
  if (!path || !existsSync(path)) return { durations: null, sha: null };
  const text = readFileSync(path, 'utf8');
  return { durations: JSON.parse(text), sha: sha256(text) };
}

/* ------------------------------------------------------------------------------------------ plan */
if (cmd === 'plan') {
  const N = Number(opt('shards'));
  const { durations, sha } = loadDurations(opt('durations', DEFAULT_DURATIONS));
  const suites = discoverSuites(ROOT);
  let plan;
  try { plan = makePlan({ suites, shards: N, durations, durationsSha256: sha }); }
  catch (e) { console.log('PLAN REFUSED: ' + e.message); process.exit(2); }
  const problems = validatePlan(plan, suites);
  if (problems.length) { console.log('PLAN INVALID: ' + problems.join('; ')); process.exit(2); }
  const out = opt('out');
  if (out) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, JSON.stringify(plan, null, 2) + '\n'); }
  console.log('shard plan ' + plan.plan_sha256.slice(0, 12) + ': ' + plan.suites.length + ' suites in ' + N + ' shard(s)' +
    (durations ? '' : ' (no durations file: every suite costed equally)'));
  for (const a of plan.assignment) {
    const be = a.suites.filter((n) => !n.startsWith('browser/')).length;
    console.log('  shard ' + a.index + '  port ' + a.port + '  ' + a.tag.padEnd(3) + '  ' + String(a.suites.length).padStart(3) +
      ' suites (' + be + ' backend/migration, ' + (a.suites.length - be) + ' browser)' +
      (a.tree_gates.length ? ' + tree gates' : '') + '  ~' + Math.round(a.est_seconds / 60) + ' min');
  }
  for (const g of plan.groups) console.log('  kept together: ' + g.id + ' (' + g.suites.length + ' suites, shard ' + g.shard + ')');
  console.log('  estimated round: ~' + Math.round(plan.est_round_seconds / 60) + ' min (the slowest shard, on a quiet machine)');
  process.exit(0);
}

/* ----------------------------------------------------------------------------------------- merge */
function sourceOf(root) {
  /* The same reading release-gate.mjs makes of the tree it tested (summary.source). */
  const git = (args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); } catch { return null; } };
  const sha = git(['rev-parse', 'HEAD']);
  const status = git(['status', '--porcelain']);
  const changed = status ? status.split('\n').filter(Boolean)
    .map((l) => l.replace(/^\s*[A-Z?! ]{1,2}\s+/, '').replace(/^.* -> /, '').trim()).filter(Boolean) : [];
  const isGateOutput = (f) => f.startsWith('tests/browser/artifacts/') || f.startsWith('release/') || f.startsWith('deploy/');
  const sourceDirty = changed.filter((f) => !isGateOutput(f));
  return { sha, short: sha ? sha.slice(0, 7) : null, branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty: status === null ? null : sourceDirty.length > 0, dirty_files: sourceDirty.length,
    dirty_paths: sourceDirty.slice(0, 20), gate_outputs_changed: changed.length - sourceDirty.length };
}

if (cmd === 'merge') {
  const round = opt('round');
  const planPath = opt('plan');
  if (!round || !planPath) { console.log('usage: merge --round R --plan plan.json --shard-record K=… --shard-log K=… --shard-exit K=…'); process.exit(2); }
  const plan = readJson(planPath);
  const suites = discoverSuites(ROOT);
  const since = opt('since') ? Number(opt('since')) : null;
  const records = kv('shard-record'), logs = kv('shard-log'), exits = kv('shard-exit');
  const machineLeak = opt('machine-leak') === null ? null : Number(opt('machine-leak'));
  const source = sourceOf(ROOT);
  const shards = [];
  const stale = [];
  for (let k = 1; k <= plan.shards; k++) {
    let record = null, log = null, exit_code = null;
    const rp = records.get(k);
    if (rp && existsSync(rp)) {
      if (since !== null && statSync(rp).mtimeMs < since) stale.push('shard ' + k + ': its record is older than this round (' + rp + ')');
      else { try { record = readJson(rp); } catch (e) { stale.push('shard ' + k + ': unreadable record ' + rp + ': ' + e.message); } }
    }
    const lp = logs.get(k);
    if (lp && existsSync(lp)) {
      if (since !== null && statSync(lp).mtimeMs < since) stale.push('shard ' + k + ': its log is older than this round (' + lp + ')');
      else log = readFileSync(lp, 'utf8');
    }
    const ev = exits.get(k);
    if (ev !== undefined) {
      const txt = /^-?\d+$/.test(ev) ? ev : (existsSync(ev) ? readFileSync(ev, 'utf8').trim() : '');
      exit_code = /^-?\d+$/.test(txt) ? Number(txt) : null;
    }
    shards.push({ index: k, record, log, exit_code, record_path: rp || null, log_path: lp || null });
  }
  const m = mergeShards({ plan, suites, shards, expect: { sha: source.sha, short: source.short }, machineLeak });
  m.problems.unshift(...stale);
  if (stale.length) { m.verdict.green = false; if (m.verdict.verdict === 'GREEN') m.verdict.verdict = HARNESS_FAILURE; m.verdict.counts.shard_problems = m.problems.length; }
  if (source.dirty !== false) {
    m.problems.push('the coordinating checkout is not clean (dirty ' + source.dirty + ')');
    m.verdict.green = false; if (m.verdict.verdict === 'GREEN') m.verdict.verdict = HARNESS_FAILURE;
  }

  const label = (readFileSync(join(ROOT, 'operator/operator.js'), 'utf8').match(/OPERATOR_BUILD = 'Operator ([^']+)'/) || [])[1] || 'unknown';
  const recs = shards.map((s) => s.record).filter(Boolean);
  const byCategory = {};
  for (const g of m.gates) {
    const c = g.category || 'product';
    byCategory[c] = byCategory[c] || { suites: 0, passed: 0, failed: 0, not_run: 0, harness_failure: 0 };
    byCategory[c].suites += 1; byCategory[c].passed += g.passed || 0; byCategory[c].failed += g.failed || 0;
    if (g.status === NOT_RUN) byCategory[c].not_run += 1;
    if (g.status === HARNESS_FAILURE) byCategory[c].harness_failure += 1;
  }
  const race = recs.find((r) => r.raced_writer_classes !== undefined && r.raced_writer_classes !== 'NOT RUN');
  const fp = recs.map((r) => r.fingerprints && r.fingerprints.tested_tree).filter(Boolean);
  if (new Set(fp).size > 1) { m.problems.push('shards tested different trees (tested_tree fingerprints differ)'); m.verdict.green = false; if (m.verdict.verdict === 'GREEN') m.verdict.verdict = HARNESS_FAILURE; }
  const first = recs.find((r) => r.shard && r.shard.index === 1) || recs[0] || {};
  const summary = {
    release: label,
    round: String(round),
    fresh_db_attested: recs.length === plan.shards && recs.every((r) => r.fresh_db_attested === true),
    db_file_created_at: null,
    started_at: recs.map((r) => r.started_at).filter(Boolean).sort()[0] || null,
    finished_at: new Date().toISOString(),
    builds: first.builds || null,
    source,
    fingerprints: first.fingerprints || null,
    database: first.database || null,
    sharded: {
      shards: plan.shards,
      plan_sha256: plan.plan_sha256,
      plan_file: relative(ROOT, planPath),
      durations_sha256: plan.durations_sha256,
      est_round_seconds: plan.est_round_seconds,
      machine_wide_leak: machineLeak,
      problems: m.problems,
      per_shard: shards.map((s) => {
        const r = s.record || {};
        const a = plan.assignment[s.index - 1];
        return { index: s.index, tag: a.tag, port: a.port, planned_suites: a.suites.length, tree_gates: a.tree_gates,
          exit_code: s.exit_code, verdict: r.verdict || null, green: r.green === undefined ? null : r.green,
          suites: r.suites || null, started_at: r.started_at || null, finished_at: r.finished_at || null,
          minutes: r.started_at && r.finished_at ? Math.round((new Date(r.finished_at) - new Date(r.started_at)) / 6000) / 10 : null,
          db_file_created_at: r.db_file_created_at || null, test_server: r.test_server || null, machine: r.machine || null,
          browser_isolation: r.browser_isolation || null, record: s.record_path, log: s.log_path };
      })
    },
    machine_samples: recs.flatMap((r) => (r.machine_samples || []).map((x) => ({ ...x, shard: r.shard && r.shard.index }))),
    targeted_only: null,
    totals_by_category: byCategory,
    raced_writer_classes: race ? race.raced_writer_classes : 'NOT RUN',
    non_invalidation_cases: race ? race.non_invalidation_cases : 'NOT RUN',
    suites: {
      total: m.gates.length,
      planned: m.verdict.counts.planned,
      pass: m.verdict.counts.pass,
      fail: m.verdict.counts.fail,
      not_run: m.verdict.counts.not_run,
      harness_failure: m.verdict.counts.harness_failure,
      missing: m.verdict.missing,
      shard_problems: m.problems.length
    },
    verdict: m.verdict.verdict,
    green: m.verdict.green,
    harness_failure: (recs.find((r) => r.harness_failure) || {}).harness_failure || null,
    gates: m.gates
  };
  const recordOut = opt('record-out', join(ROOT, 'release', 'RELEASE_RESULTS_' + label.replace(/\./g, '_') + '_round' + round + '.json'));
  mkdirSync(dirname(recordOut), { recursive: true });
  writeFileSync(recordOut, JSON.stringify(summary, null, 2));

  /* THE ROUND LOG. Each shard's log, every line prefixed with its tag so no shard line can be read
     as the round's own (the wrapper greps "^ROUND VERDICT: "); then the round's own lines in the
     serial format: every final non-PASS gate, the category totals, the suites line, the verdict. */
  const L = [];
  L.push('== release gate, round ' + round + ' — SHARDED: ' + plan.shards + ' shards, plan ' + plan.plan_sha256.slice(0, 12) + ' ==');
  for (const s of shards) {
    const a = plan.assignment[s.index - 1];
    L.push('', '---- shard ' + s.index + '/' + plan.shards + '  port ' + a.port + '  ' + a.tag + '  ' + a.suites.length + ' suites' +
      (a.tree_gates.length ? ' + ' + a.tree_gates.join(' ') : '') + '  exit ' + s.exit_code + ' ----');
    for (const line of String(s.log || '(no log)').split('\n')) L.push('[' + a.tag + '] ' + line);
  }
  L.push('', '---- the round, merged ----');
  for (const g of m.gates) {
    if (g.status === PASS) continue;
    L.push(g.status + '  ' + g.name + (g.passed !== undefined && g.passed !== null ? '  (' + g.passed + ' passed, ' + (g.failed || 0) + ' failed)' : '') + (g.shard ? '  [shard ' + g.shard + ']' : ''));
    const why = [].concat(g.failures || [], g.error_lines || [], g.error ? [g.error] : []);
    for (const f of why.slice(0, 5)) L.push('    · ' + String(f).replace(/\s+/g, ' ').slice(0, 300));
  }
  for (const g of m.gates) if (g.rerun_after_server_restart) L.push('   ↻ ' + g.name + ' was re-run once (' + g.rerun_reason + ') in shard ' + g.shard);
  L.push('', 'Wrote ' + relative(ROOT, recordOut));
  for (const [c, t] of Object.entries(byCategory)) {
    L.push('  ' + c.padEnd(10) + t.passed + ' passed / ' + t.failed + ' failed across ' + t.suites + ' suite(s)' + (t.not_run ? ' (' + t.not_run + ' NOT RUN)' : ''));
  }
  L.push('  raced writer classes: ' + summary.raced_writer_classes + ' · non-invalidation cases: ' + summary.non_invalidation_cases);
  for (const p of m.problems) L.push('SHARD PROBLEM: ' + p);
  L.push(suitesLine(m.verdict.counts));
  if (m.verdict.missing.length) L.push('never recorded: ' + m.verdict.missing.slice(0, 20).join(', '));
  L.push('ROUND VERDICT: ' + m.verdict.verdict + ' ON ' + (source.short || 'unknown'));
  const logOut = opt('log-out', '/tmp/gate-round-' + round + '.log');
  writeFileSync(logOut, L.join('\n') + '\n');
  for (const line of L.slice(L.indexOf('---- the round, merged ----'))) console.log(line);
  process.exit(m.verdict.green ? 0 : 1);
}

/* ------------------------------------------------------------------------------------- durations */
const SUITE_RE = /^(backend|browser|migration)\//;
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
if (cmd === 'durations') {
  const dirs = argv.slice(1).filter((a, i, all) => !a.startsWith('--') && (i === 0 || all[i - 1] !== '--out'));
  const samples = new Map(), tree = new Map(), from = [];
  for (const dir of dirs) {
    let q = ''; try { q = readFileSync(join(dir, 'QUALIFICATION.txt'), 'utf8'); } catch { continue; }
    const want = (q.match(/^sha: (\w+)/m) || [])[1];
    if (!want) continue;
    for (const f of readdirSync(dir).filter((x) => /^RELEASE_RESULTS_.*_round\d+\.json$/.test(x))) {
      let r; try { r = readJson(join(dir, f)); } catch { continue; }
      if (!r.source || r.source.sha !== want || !Array.isArray(r.gates)) continue;
      /* Only rounds that ran browser suites in clean worlds: the harness this plan is for. */
      if (!r.browser_isolation || !(r.browser_isolation.restores > 0)) continue;
      from.push({ dir: basename(dir), file: f, sha: want.slice(0, 7), verdict: r.verdict });
      const gs = r.gates.filter((g) => g.started_at && g.finished_at);
      /* What a suite costs the round is its own run plus the clean world restored before it and the
         sweep after: the gap from one suite's start to the next's. Measured per round as the median
         gap between consecutive suites of the same kind, added to each suite's own duration. */
      const gapsBy = { browser: [], product: [] };
      for (let i = 0; i + 1 < gs.length; i++) {
        const a = gs[i], b = gs[i + 1];
        if (!SUITE_RE.test(a.name) || !SUITE_RE.test(b.name)) continue;
        const kind = a.name.startsWith('browser/') && b.name.startsWith('browser/') ? 'browser'
          : (a.name.startsWith('backend/') && b.name.startsWith('backend/') ? 'product' : null);
        if (!kind) continue;
        const gap = (new Date(b.started_at) - new Date(a.finished_at)) / 1000;
        if (gap >= 0 && gap < 300) gapsBy[kind].push(gap);
      }
      const over = { browser: median(gapsBy.browser) || 0, product: median(gapsBy.product) || 0 };
      for (const g of gs) {
        const secs = (new Date(g.finished_at) - new Date(g.started_at)) / 1000;
        if (!(secs >= 0)) continue;
        if (!SUITE_RE.test(g.name)) { if (g.status === PASS) { if (!tree.has(g.name)) tree.set(g.name, []); tree.get(g.name).push(secs); } continue; }
        if (g.status !== PASS) continue;
        const cost = secs + (g.name.startsWith('browser/') ? over.browser : over.product);
        if (!samples.has(g.name)) samples.set(g.name, []);
        samples.get(g.name).push(cost);
      }
    }
  }
  const suites = {};
  for (const n of [...samples.keys()].sort()) {
    const xs = samples.get(n);
    suites[n] = { seconds: Math.round(median(xs) * 10) / 10, n: xs.length };
  }
  const cat = (n) => n.startsWith('browser/') ? (/mobile-measure/.test(n) ? 'mobile' : 'browser') : (n.startsWith('migration/') ? 'migration' : 'product');
  const byCat = {};
  for (const [n, d] of Object.entries(suites)) (byCat[cat(n)] = byCat[cat(n)] || []).push(d.seconds);
  const category_median = {};
  for (const c of Object.keys(byCat).sort()) category_median[c] = Math.round(median(byCat[c]) * 10) / 10;
  const tree_gates = {};
  for (const n of [...tree.keys()].sort()) tree_gates[n] = Math.round(median(tree.get(n)) * 10) / 10;
  from.sort((a, b) => (a.dir + a.file).localeCompare(b.dir + b.file));
  const out = { what: 'median seconds each gate suite costs a serial round (own run + clean-world restore/sweep gap), passing runs only; generated by scripts/gate-shards.mjs durations',
    generated_from: from, category_median, tree_gates, suites };
  const outPath = opt('out', DEFAULT_DURATIONS);
  writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n');
  const total = Object.values(suites).reduce((a, d) => a + d.seconds, 0);
  console.log('durations: ' + Object.keys(suites).length + ' suites from ' + from.length + ' round records, ~' + Math.round(total / 60) + ' min of suite time; wrote ' + outPath);
  process.exit(0);
}

/* --------------------------------------------------------------------------------------- compare */
if (cmd === 'compare') {
  const base = readJson(opt('baseline'));
  const base2 = opt('baseline2') ? readJson(opt('baseline2')) : null;
  const cand = readJson(opt('candidate'));
  const changed = opt('changed-tests') && existsSync(opt('changed-tests'))
    ? readFileSync(opt('changed-tests'), 'utf8').split('\n').map((x) => x.trim()).filter(Boolean) : [];
  const suiteFile = (n) => n.startsWith('browser/') ? 'tests/browser/' + n.slice(8) + '.browser.mjs'
    : n.startsWith('backend/') ? 'tests/backend/' + n.slice(8) : n.startsWith('migration/') ? 'tests/migration/' + n.slice(10) : null;
  const c = compareRounds(base.gates, cand.gates);
  const c2 = base2 ? compareRounds(base.gates, base2.gates) : null;
  const variesSerially = new Set(c2 ? c2.rows.filter((r) => !r.same_count).map((r) => r.name) : []);
  /* SERIAL HISTORY (--history <dir of evidence dirs>). A count difference is explained when a
     SERIAL round of a commit whose copy of that suite file is byte-identical to the baseline's
     recorded the candidate's count as a PASS: the suite takes a data-dependent branch (e.g. how
     many load segments the planner drew), and that branch is not something sharding introduced. */
  const seenSerially = new Map();
  const histDir = opt('history');
  if (histDir && existsSync(histDir)) {
    const blob = (sha, f) => { try { return execFileSync('git', ['rev-parse', sha + ':' + f], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
    const baseSha = base.source && base.source.sha;
    const wanted = new Set(c.rows.filter((r) => r.same_status && !r.same_count).map((r) => r.name));
    for (const d of readdirSync(histDir)) {
      const dir = join(histDir, d);
      let q = ''; try { q = readFileSync(join(dir, 'QUALIFICATION.txt'), 'utf8'); } catch { continue; }
      const sha = (q.match(/^sha: (\w+)/m) || [])[1]; if (!sha) continue;
      for (const f of readdirSync(dir).filter((x) => /^RELEASE_RESULTS_.*_round\d+\.json$/.test(x))) {
        let r; try { r = readJson(join(dir, f)); } catch { continue; }
        if (!r.source || r.source.sha !== sha || r.sharded || !Array.isArray(r.gates)) continue;
        for (const g of r.gates) {
          if (!wanted.has(g.name) || g.status !== PASS) continue;
          const file = suiteFile(g.name);
          if (!file || blob(sha, file) === null || blob(sha, file) !== blob(baseSha, file)) continue;
          if (!seenSerially.has(g.name)) seenSerially.set(g.name, new Map());
          const m = seenSerially.get(g.name);
          if (!m.has(g.passed)) m.set(g.passed, d + '/' + f);
        }
      }
    }
  }
  const diffs = c.rows.filter((r) => !r.same_status || !r.same_count).map((r) => ({
    ...r, file_changed_since_baseline: changed.includes(suiteFile(r.name)),
    count_varies_between_serial_rounds: variesSerially.has(r.name) ||
      !!(seenSerially.get(r.name) && seenSerially.get(r.name).has(r.candidate_passed)),
    serial_round_with_candidate_count: (seenSerially.get(r.name) && seenSerially.get(r.name).get(r.candidate_passed)) || null,
    baseline2_passed: c2 ? ((c2.rows.find((x) => x.name === r.name) || {}).candidate_passed ?? null) : null }));
  const report = {
    baseline: { sha: base.source && base.source.sha, round: base.round, verdict: base.verdict, planned: base.suites && base.suites.planned, pass: base.suites && base.suites.pass },
    baseline2: base2 ? { round: base2.round, verdict: base2.verdict, pass: base2.suites && base2.suites.pass } : null,
    candidate: { sha: cand.source && cand.source.sha, round: cand.round, verdict: cand.verdict, planned: cand.suites && cand.suites.planned,
      pass: cand.suites && cand.suites.pass, shards: cand.sharded ? cand.sharded.shards : null,
      shard_minutes: cand.sharded ? cand.sharded.per_shard.map((s) => s.minutes) : null },
    same_gate_list: c.onlyBaseline.length === 0 && c.onlyCandidate.length === 0,
    only_in_baseline: c.onlyBaseline, only_in_candidate: c.onlyCandidate,
    compared: c.rows.length,
    identical_status_and_count: c.rows.filter((r) => r.same_status && r.same_count).length,
    differences: diffs,
    unexplained_count_differences: diffs.filter((d) => d.same_status && !d.file_changed_since_baseline && !d.count_varies_between_serial_rounds).map((d) => d.name),
    status_differences: diffs.filter((d) => !d.same_status).map((d) => d.name + ': ' + d.baseline_status + ' -> ' + d.candidate_status)
  };
  if (opt('out')) writeFileSync(opt('out'), JSON.stringify(report, null, 2) + '\n');
  console.log('baseline  ' + report.baseline.sha + ' round ' + report.baseline.round + ': ' + report.baseline.verdict + ', ' + report.baseline.pass + '/' + report.baseline.planned + ' PASS');
  if (base2) console.log('baseline2 round ' + report.baseline2.round + ': ' + report.baseline2.verdict + ', ' + report.baseline2.pass + ' PASS');
  console.log('candidate ' + report.candidate.sha + ' round ' + report.candidate.round + ': ' + report.candidate.verdict + ', ' + report.candidate.pass + '/' + report.candidate.planned + ' PASS' +
    (report.candidate.shards ? ' (' + report.candidate.shards + ' shards: ' + report.candidate.shard_minutes.join(' / ') + ' min)' : ''));
  console.log('same gate list: ' + (report.same_gate_list ? 'YES' : 'NO') + (c.onlyBaseline.length ? '  only in baseline: ' + c.onlyBaseline.join(' ') : '') + (c.onlyCandidate.length ? '  only in candidate: ' + c.onlyCandidate.join(' ') : ''));
  console.log('identical status and assertion count: ' + report.identical_status_and_count + ' of ' + report.compared);
  for (const d of diffs) {
    console.log('  DIFF ' + d.name + '  ' + d.baseline_status + ' ' + d.baseline_passed + (d.baseline2_passed !== null ? ' (round 2: ' + d.baseline2_passed + ')' : '') + ' -> ' + d.candidate_status + ' ' + d.candidate_passed +
      (d.file_changed_since_baseline ? '  [suite file differs from baseline]' : '') + (d.count_varies_between_serial_rounds ? '  [count varies between serial rounds too' +
        (d.serial_round_with_candidate_count ? ': ' + d.candidate_passed + ' in serial ' + d.serial_round_with_candidate_count + ', same suite file' : '') + ']' : ''));
  }
  const ok = report.same_gate_list && cand.green === true && report.status_differences.length === 0 && report.unexplained_count_differences.length === 0;
  console.log(ok ? 'EQUIVALENT: same suites, every one PASS, every count difference explained'
    : 'NOT SHOWN EQUIVALENT: ' + [!report.same_gate_list && 'gate lists differ', cand.green !== true && 'candidate not green',
      report.status_differences.length && report.status_differences.length + ' status difference(s)',
      report.unexplained_count_differences.length && report.unexplained_count_differences.length + ' unexplained count difference(s)'].filter(Boolean).join(', '));
  process.exit(ok ? 0 : 1);
}

console.log('usage: node scripts/gate-shards.mjs plan|merge|durations|compare … (see the header of this file)');
process.exit(2);
