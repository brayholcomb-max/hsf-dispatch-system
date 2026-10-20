/* scripts/gate-shard-plan.mjs — the shard plan, a shard's assignment, and the merge (gate-shards-1).
 *
 *   node tests/harness/gate-shards.test.mjs
 *
 * Runs no gate, no server and no browser. The plan is made from the suites really on disk; the
 * merge is fed synthetic shard records and logs, then broken one way at a time — and must never be
 * green when any shard result is missing, extra, duplicated, failing, stale, from another sha or
 * another plan, or when a harness browser survived. A sharded round may only be stricter than a
 * serial one. */
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverSuites, plannedNames, roundVerdict } from '../../scripts/gate-accounting.mjs';
import { makePlan, validatePlan, mergeShards, readShardAssignment, shardVerdictLine, planHash,
  shardPort, STICKY_GROUPS } from '../../scripts/gate-shard-plan.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const suites = discoverSuites(ROOT);
const durations = JSON.parse(readFileSync(join(ROOT, 'scripts/gate-durations.json'), 'utf8'));
const TMP = mkdtempSync(join(tmpdir(), 'hsf-shards-test-'));

try {
  console.log('\n== 1. the serial round is unchanged ==');
  {
    const literal = ['syntax', ...suites.map((s) => s.name), 'worker-compile', 'source-deploy-parity',
      'no-test-process-leak', 'secret-scan', 'customer-privacy-scan'];
    ok('plannedNames() is exactly the list release-gate.mjs always planned', JSON.stringify(plannedNames(suites)) === JSON.stringify(literal));
    const gate = readFileSync(join(ROOT, 'scripts/release-gate.mjs'), 'utf8');
    ok('a serial round still prints "ROUND VERDICT: <v> ON <short>"',
      /'ROUND VERDICT: ' \+ verdict\.verdict \+ ' ON ' \+ \(summary\.source\.short \|\| 'unknown'\)/.test(gate));
    ok('a serial round still reaps every hsf-chrome- browser', /CHROME_SIGNATURE = SHARD \? 'hsf-chrome-' \+ SHARD\.tag \+ '-' : 'hsf-chrome-'/.test(gate));
    ok('without HSF_GATE_SHARD there is no shard', readShardAssignment({}, suites, 8788) === null);
    const round = readFileSync(join(ROOT, 'scripts/gate-round.sh'), 'utf8');
    ok('gate-round.sh defaults to port 8788 and the unsuffixed log', /\nPORT=8788\nSFX=""\nCHROME_SIG="hsf-chrome-"\n/.test(round));
  }

  console.log('\n== 2. plans for 1..8 shards are complete, disjoint, sticky and deterministic ==');
  for (const N of [1, 2, 3, 4, 6, 8]) {
    const plan = makePlan({ suites, shards: N, durations, durationsSha256: 'x' });
    const again = makePlan({ suites, shards: N, durations, durationsSha256: 'x' });
    ok(N + ' shards: valid for this tree', validatePlan(plan, suites).length === 0, validatePlan(plan, suites));
    ok(N + ' shards: deterministic', plan.plan_sha256 === again.plan_sha256 && plan.plan_sha256 === planHash(plan));
    const all = plan.assignment.flatMap((a) => a.suites);
    ok(N + ' shards: every suite exactly once', all.length === suites.length && new Set(all).size === suites.length);
    const chain = suites.filter((s) => s.category === 'product' || s.category === 'migration').map((s) => s.name);
    const s1 = plan.assignment[0].suites;
    ok(N + ' shards: backend + migration all in shard 1, in serial order', JSON.stringify(s1.filter((n) => chain.includes(n))) === JSON.stringify(chain));
    const map = suites.filter((s) => STICKY_GROUPS[1].test(s)).map((s) => s.name);
    ok(N + ' shards: the 8799 suites share a shard', new Set(map.map((n) => plan.assignment.find((a) => a.suites.includes(n)).index)).size <= 1);
    ok(N + ' shards: ports avoid 8788 and 8799', plan.assignment.every((a) => a.port >= 8790 && a.port !== 8799));
    ok(N + ' shards: tree gates once, in shard 1', JSON.stringify(plan.assignment.map((a) => a.tree_gates.length)) ===
      JSON.stringify(plan.assignment.map((a) => (a.index === 1 ? 5 : 0))));
  }
  ok('ports skip 8799', shardPort(9) === 8798 && shardPort(1) === 8790);

  console.log('\n== 3. a plan that does not fit is refused ==');
  {
    const plan = makePlan({ suites, shards: 3, durations });
    const moved = clone(plan); moved.assignment[2].suites.push(moved.assignment[1].suites.shift());
    ok('an edited plan fails its own hash', validatePlan(moved, suites).some((p) => /plan_sha256/.test(p)));
    moved.plan_sha256 = planHash(moved);
    ok('  and a re-hashed one with a suite out of order is still refused', validatePlan(moved, suites).some((p) => /serial order/.test(p)));
    const dropped = clone(plan); dropped.assignment[1].suites.pop(); dropped.plan_sha256 = planHash(dropped);
    ok('a suite planned in no shard is refused', validatePlan(dropped, suites).some((p) => /planned in no shard/.test(p)));
    const dup = clone(plan); dup.assignment[2].suites = [...dup.assignment[2].suites, dup.assignment[1].suites[0]]
      .sort((a, b) => plan.suites.indexOf(a) - plan.suites.indexOf(b)); dup.plan_sha256 = planHash(dup);
    ok('a suite planned twice is refused', validatePlan(dup, suites).some((p) => /AND shard/.test(p)));
    const split = clone(plan); const b = split.assignment[0].suites.find((n) => n.startsWith('backend/'));
    split.assignment[0].suites = split.assignment[0].suites.filter((n) => n !== b);
    split.assignment[1].suites = [b, ...split.assignment[1].suites]; split.plan_sha256 = planHash(split);
    ok('splitting the backend chain is refused', validatePlan(split, suites).some((p) => /serial-chain is split/.test(p)));
    ok('a plan for another suite list is refused', validatePlan(plan, suites.slice(1)).some((p) => /different suite list/.test(p)));

    const file = join(TMP, 'plan.json'); writeFileSync(file, JSON.stringify(plan));
    const env = { HSF_GATE_SHARD: '2/3', HSF_GATE_SHARD_PLAN: file, HSF_CHROME_TAG: 's2' };
    const a = readShardAssignment(env, suites, plan.assignment[1].port);
    ok('shard 2 reads its own suites, tag and port', a && a.index === 2 && a.tag === 's2' && a.suites.size === plan.assignment[1].suites.length);
    const throws = (label, e, port) => { let t = false; try { readShardAssignment(e, suites, port); } catch { t = true; } ok(label, t); };
    throws('the wrong Chrome tag refuses', { ...env, HSF_CHROME_TAG: 's1' }, plan.assignment[1].port);
    throws('the wrong port refuses', env, 8788);
    throws('a shard that is also a targeted run refuses', { ...env, HSF_GATE_ONLY: 'browser/x' }, plan.assignment[1].port);
    throws('a shard of a different count refuses', { ...env, HSF_GATE_SHARD: '2/4' }, plan.assignment[1].port);
    throws('a missing plan file refuses', { ...env, HSF_GATE_SHARD_PLAN: join(TMP, 'nope.json') }, plan.assignment[1].port);
  }

  console.log('\n== 4. the merge: green only when everything holds ==');
  {
    const N = 3;
    const plan = makePlan({ suites, shards: N, durations });
    const SHA = 'a'.repeat(40), SHORT = SHA.slice(0, 7);
    const expect = { sha: SHA, short: SHORT };
    const mk = () => plan.assignment.map((a) => {
      const planned = plannedNames(suites.filter((s) => a.suites.includes(s.name)),
        (g) => a.tree_gates.includes(g) || g === 'no-test-process-leak');
      const gates = planned.map((name) => ({ name, status: 'PASS', passed: 3, failed: 0,
        category: name.startsWith('browser/') ? 'browser' : (name.startsWith('backend/') ? 'product' : 'packaging') }));
      return { index: a.index, exit_code: 0,
        log: 'PASS  x\n' + shardVerdictLine(a.index, N, 'GREEN', SHORT) + '\n',
        record: { shard: { index: a.index, of: N, tag: a.tag, port: a.port, plan_sha256: plan.plan_sha256 },
          source: { sha: SHA, short: SHORT, dirty: false }, fresh_db_attested: true, targeted_only: null,
          green: true, verdict: 'GREEN', gates } };
    });
    const good = mergeShards({ plan, suites, shards: mk(), expect, machineLeak: 0 });
    ok('all shards green: the merged round is GREEN', good.verdict.green === true && good.verdict.verdict === 'GREEN', good.problems);
    ok('  planned and recorded are the whole serial list', good.verdict.counts.planned === plannedNames(suites).length &&
      good.gates.length === plannedNames(suites).length);
    ok('  and it agrees with roundVerdict over the same gates', roundVerdict(plannedNames(suites), good.gates).green === true);

    const cases = [
      ['a suite missing from its shard', (S) => { S[1].record.gates.splice(3, 1); }],
      ['a suite also run by another shard', (S) => { S[2].record.gates.push({ ...S[1].record.gates[2] }); }],
      ['one FAIL', (S) => { S[2].record.gates[4].status = 'FAIL'; S[2].record.gates[4].failed = 1; }],
      ['one NOT RUN', (S) => { S[0].record.gates[7].status = 'NOT RUN'; }],
      ['a shard exited 1', (S) => { S[1].exit_code = 1; }],
      ['a shard with no exit code', (S) => { S[1].exit_code = null; }],
      ['a shard wrote no record', (S) => { S[2].record = null; }],
      ['a shard is absent', (S) => { S.pop(); }],
      ['a shard\'s log has no verdict line', (S) => { S[0].log = 'PASS  x\n'; }],
      ['a shard\'s log ends INCOMPLETE', (S) => { S[0].log += shardVerdictLine(1, N, 'INCOMPLETE', SHORT) + '\n'; }],
      ['a shard\'s log carries a whole-round verdict', (S) => { S[1].log = 'ROUND VERDICT: GREEN ON ' + SHORT + '\n' + S[1].log; }],
      ['a shard tested another sha', (S) => { S[1].record.source.sha = 'b'.repeat(40); }],
      ['a shard\'s tree was dirty', (S) => { S[1].record.source.dirty = true; }],
      ['a shard ran another plan', (S) => { S[2].record.shard.plan_sha256 = 'f'.repeat(64); }],
      ['a shard says it is another shard', (S) => { S[2].record.shard.index = 2; }],
      ['a shard ran on the wrong port', (S) => { S[2].record.shard.port = 8788; }],
      ['a shard had no fresh database', (S) => { S[0].record.fresh_db_attested = false; }],
      ['a shard was a targeted run', (S) => { S[0].record.targeted_only = ['x']; }],
      ['a shard\'s own leak check failed', (S) => { const g = S[1].record.gates.find((x) => x.name === 'no-test-process-leak'); g.status = 'FAIL'; }],
      ['a shard recorded a gate it was not given', (S) => { S[1].record.gates.push({ name: 'syntax', status: 'PASS' }); }],
      ['a shard\'s record says green over a FAIL gate', (S) => { S[1].record.gates[0].status = 'FAIL'; }]
    ];
    for (const [label, mutate] of cases) {
      const S = mk(); mutate(S);
      const m = mergeShards({ plan, suites, shards: S, expect, machineLeak: 0 });
      ok('not green: ' + label, m.verdict.green === false && m.verdict.verdict !== 'GREEN', { v: m.verdict.verdict, p: m.problems.slice(0, 2) });
    }
    const leak = mergeShards({ plan, suites, shards: mk(), expect, machineLeak: 2 });
    ok('not green: a harness browser survived every shard', leak.verdict.green === false &&
      leak.gates.find((g) => g.name === 'no-test-process-leak').status === 'FAIL');
    const otherTree = mergeShards({ plan, suites: suites.slice(0, -1), shards: mk(), expect, machineLeak: 0 });
    ok('not green: the plan does not fit the merging tree', otherTree.verdict.green === false);
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
