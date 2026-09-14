/* THE TWO RELEASE GUARDS THAT COULD NOT FAIL (5.0H.83, Phase 7).
 *
 * 1. THE RECOVERY POINT. The 5.0H.82 ship asked Cloudflare for a D1 Time
 *    Travel bookmark before touching production. Cloudflare answered
 *    "Authentication error [code: 10000]". The script had `|| true` on the call
 *    and `grep | head -1 || die` on the answer; `head` exits 0 on nothing, so
 *    the release carried on with no recovery point. scripts/d1-recovery-point.sh
 *    replaces both lines. This suite runs it against a stub wrangler that
 *    answers each way the real one has (or could), and proves every wrong
 *    answer is a refusal that leaves no record, and only a real bookmark is a
 *    success.
 *
 * 2. THE ROUND RECORD. When the dev server never came up, `ensureServer` threw
 *    out of the gate, the process died, and no round record was written: the
 *    remaining suites were absent rather than NOT RUN, and an older record was
 *    the only thing on disk. scripts/gate-accounting.mjs holds the supervised
 *    loop and the verdict; this suite drives the SAME functions release-gate.mjs
 *    uses, with runners that pass, fail, and throw.
 *
 * No server, no network, no Cloudflare. Everything runs in a temp directory.
 */

import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), a === b, { expected: b });

const BOOK = '0000019c-0000024c-000050e6-face1731889acf9204b311d4219886d1';
const OTHER = '0000019c-0000024c-000050e7-0123456789abcdef0123456789abcdef';
const TS = '2026-09-19T11:00:00Z';

const work = mkdtempSync(join(tmpdir(), 'hsf-guard-'));
const stub = join(work, 'stub-wrangler.sh');
/* The stub prints what wrangler printed in the field. SUCCESS is the exact
   shape of the 82 recovery answer; AUTH is the exact shape of its failure. */
writeFileSync(stub, `#!/bin/bash
case "$STUB_MODE" in
  SUCCESS) printf "\\n ⛅️ wrangler 4.121.0\\nResource location: remote\\n\\n🚧 Time Traveling...\\n⚠️ Timestamp '%s' corresponds with bookmark '${BOOK}'\\n⚡️ To restore to this specific bookmark, run:\\n \\\`wrangler d1 time-travel restore hsf-shared-data --bookmark=${BOOK}\\\`\\n" "\${3#--timestamp=}"; exit 0;;
  CURRENT) printf "🚧 The current bookmark is '${BOOK}'\\n"; exit 0;;
  AUTH) printf "✘ [ERROR] A request to the Cloudflare API failed.\\n\\n  Authentication error [code: 10000]\\n"; exit 1;;
  AUTH_EXIT0) printf "✘ [ERROR] A request to the Cloudflare API failed.\\n  Authentication error [code: 10000]\\n"; exit 0;;
  SILENT) exit 0;;
  NO_BOOKMARK) printf "🚧 Time Traveling...\\nsomething else entirely\\n"; exit 0;;
  MALFORMED) printf "corresponds with bookmark '0000019c-zzzz'\\n"; exit 0;;
  TWO) printf "corresponds with bookmark '${BOOK}'\\ncorresponds with bookmark '${OTHER}'\\n"; exit 0;;
  CRASH) exit 137;;
esac
`);

function recovery(mode, { label = 'guardtest', ts = TS, pre = null } = {}) {
  const dir = join(work, 'rel-' + mode + '-' + Math.random().toString(36).slice(2, 7));
  const rec = join(dir, 'RECOVERY_POINT_' + label + '.json');
  if (pre) {
    spawnSync('mkdir', ['-p', dir]);
    writeFileSync(rec, pre);
    writeFileSync(join(dir, 'recovery-point-' + label + '.log'),
      "corresponds with bookmark '" + OTHER + "'\n");
  }
  const args = [join(ROOT, 'scripts/d1-recovery-point.sh'), label];
  if (ts !== null) args.push(ts);
  const r = spawnSync('bash', args, {
    encoding: 'utf8',
    env: { ...process.env, HSF_WRANGLER: 'bash ' + stub, HSF_RECOVERY_DIR: dir, STUB_MODE: mode }
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '', rec, exists: existsSync(rec),
    json: existsSync(rec) ? JSON.parse(readFileSync(rec, 'utf8')) : null };
}

console.log('\n== 1. a real bookmark is the only success ==');
{
  const r = recovery('SUCCESS');
  eq('wrangler answered with a bookmark: exit 0', r.code, 0);
  ok('it prints the recovery point line', r.out.includes('RECOVERY POINT guardtest ' + TS + ' ' + BOOK), r.out);
  ok('and persists the record', r.exists);
  eq('  with the bookmark', r.json && r.json.bookmark, BOOK);
  eq('  with the timestamp it was asked for', r.json && r.json.timestamp, TS);
  ok('  and the restore command, NOT run', r.json && /time-travel restore hsf-shared-data --bookmark=/.test(r.json.restore_command_not_run));
  const c = recovery('CURRENT');
  eq('the "current bookmark is" answer is also a real bookmark', c.code, 0);
}

console.log('\n== 2. every wrong answer refuses and leaves no record ==');
for (const [mode, why] of [
  ['AUTH', 'Cloudflare authentication error 10000 (the 82 ship)'],
  ['AUTH_EXIT0', 'the error printed but the exit code said 0'],
  ['SILENT', 'wrangler printed nothing'],
  ['NO_BOOKMARK', 'an answer with no bookmark in it'],
  ['MALFORMED', 'a bookmark that is not a bookmark'],
  ['TWO', 'two different bookmarks'],
  ['CRASH', 'wrangler killed']
]) {
  const r = recovery(mode);
  ok(why + ': refuses (non-zero exit)', r.code !== 0 && r.code !== null, { code: r.code, out: r.out });
  ok(why + ': no record left behind', !r.exists);
  ok(why + ': says NO RECOVERY POINT', /NO RECOVERY POINT/.test(r.err), r.err.slice(-200));
  ok(why + ': never prints a recovery point line', !/^RECOVERY POINT /m.test(r.out));
}

console.log('\n== 3. a previous run\'s answer can never be read as this one ==');
{
  const r = recovery('AUTH', { pre: JSON.stringify({ bookmark: OTHER, label: 'guardtest' }) });
  ok('an old record plus a failing call is a refusal', r.code !== 0);
  ok('and the old record is gone, not left looking current', !r.exists);
  const s = recovery('SUCCESS', { pre: JSON.stringify({ bookmark: OTHER }) });
  eq('a fresh success replaces it with THIS answer', s.json && s.json.bookmark, BOOK);
}

console.log('\n== 4. bad inputs refuse before anything is asked ==');
{
  eq('no label', recovery('SUCCESS', { label: '' }).code !== 0, true);
  eq('a label that could escape the directory', recovery('SUCCESS', { label: '../x' }).code !== 0, true);
  eq('a timestamp in the wrong shape', recovery('SUCCESS', { ts: '2026-09-19 11:00' }).code !== 0, true);
}

console.log('\n== 5. the script cannot mask an exit code ==');
{
  const src = readFileSync(join(ROOT, 'scripts/d1-recovery-point.sh'), 'utf8')
    .split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  ok('no `|| true` anywhere in it', !/\|\|\s*true/.test(src));
  ok('the wrangler exit code is read', /CODE=\$\?/.test(src));
  ok('the bookmark is checked non-empty after the pipe, not by the pipe', /\[ -n "\$FOUND" \]/.test(src));
  ok('it never restores', !/time-travel restore[^"]*\$DB --bookmark=\$BOOKMARK"\s*$/m.test(src.replace(/restore_command_not_run.*$/m, '')) &&
    !/^\s*\$WRANGLER d1 time-travel restore/m.test(src));
}

console.log('\n== 6. the gate round: a dead harness is recorded, never skipped ==');
const acc = await import('../../scripts/gate-accounting.mjs');
{
  const planned = ['syntax', 'backend/a', 'backend/b', 'browser/c', 'browser/d', 'worker-compile'];
  const gates = [];
  const record = (g) => gates.push(g);
  record({ name: 'syntax', status: 'PASS' });
  const suites = ['backend/a', 'backend/b', 'browser/c', 'browser/d'].map((name) => ({ name, category: 'product' }));
  const state = await acc.runPlanned(suites, async (s) => {
    if (s.name === 'backend/b') throw new Error('test server never became ready on port 8788');
    const g = { name: s.name, status: 'PASS', passed: 3, failed: 0 }; record(g); return g;
  }, record);
  const by = Object.fromEntries(gates.map((g) => [g.name, g]));
  eq('the suite before the crash kept its PASS', by['backend/a'].status, 'PASS');
  eq('the suite the server died on is HARNESS FAILURE', by['backend/b'].status, 'HARNESS FAILURE');
  ok('  with the reason kept', /never became ready/.test(by['backend/b'].error));
  eq('every suite after it is NOT RUN', [by['browser/c'].status, by['browser/d'].status].join(','), 'NOT RUN,NOT RUN');
  ok('  and says why', /HARNESS FAILURE earlier/.test(by['browser/c'].not_run_reason));
  ok('the runner was not called after the harness died', !gates.some((g) => g.name === 'browser/c' && g.passed === 3));
  ok('the state names the failure', /backend\/b/.test(state.harness));

  const v = acc.roundVerdict(planned, gates);
  eq('that round is not green', v.green, false);
  eq('its verdict is HARNESS FAILURE', v.verdict, 'HARNESS FAILURE');
  eq('a gate never recorded (worker-compile) counts as NOT RUN', v.counts.not_run, 3);
  ok('  and is named as missing', v.missing.includes('worker-compile'));
  ok('the suites line says all four outcomes', /0 FAIL, 3 NOT RUN, 1 HARNESS FAILURE/.test(acc.suitesLine(v.counts)), acc.suitesLine(v.counts));
}
{
  const planned = ['syntax', 'backend/a', 'backend/b'];
  const all = [{ name: 'syntax', status: 'PASS' }, { name: 'backend/a', status: 'PASS' }, { name: 'backend/b', status: 'PASS' }];
  eq('every planned gate PASS is green', acc.roundVerdict(planned, all).green, true);
  const partial = all.slice(0, 2);
  eq('a partial round (one planned suite with no record) is never green', acc.roundVerdict(planned, partial).green, false);
  eq('  its verdict is INCOMPLETE', acc.roundVerdict(planned, partial).verdict, 'INCOMPLETE');
  eq('an empty plan is never green', acc.roundVerdict([], []).green, false);
  /* The label must not contain the summary format itself: the 83 gate's parser
     read this assertion's name as the suite's own summary and scored it NOT RUN. */
  eq('a NOT RUN suite (zero assertions) is never green',
    acc.roundVerdict(planned, [...all.slice(0, 2), { name: 'backend/b', status: 'NOT RUN' }]).green, false);
  eq('a FAIL is FAIL', acc.roundVerdict(planned, [...all.slice(0, 2), { name: 'backend/b', status: 'FAIL' }]).verdict, 'FAIL');
  eq('an unknown status is never green', acc.roundVerdict(planned, [...all.slice(0, 2), { name: 'backend/b', status: 'MAYBE' }]).green, false);
  eq('a supervised re-run that passed replaces its killed first attempt',
    acc.roundVerdict(planned, [...all.slice(0, 2), { name: 'backend/b', status: 'NOT RUN' }, { name: 'backend/b', status: 'PASS' }]).green, true);
}

console.log('\n== 7. release-gate.mjs and gate-round.sh are wired to it ==');
{
  const gate = readFileSync(join(ROOT, 'scripts/release-gate.mjs'), 'utf8');
  ok('the server-backed suites run through runPlanned', /await runPlanned\(SERVER_SUITES/.test(gate));
  ok('the plan is built before anything runs', gate.indexOf('const PLANNED =') < gate.indexOf("runGate('syntax'"));
  ok('an escaped throw writes the record (uncaughtException)', /process\.on\('uncaughtException', onHarnessCrash\)/.test(gate));
  ok('and a rejected promise does too', /process\.on\('unhandledRejection', onHarnessCrash\)/.test(gate));
  ok('exit is decided by the verdict, not by fail/not_run alone', /process\.exit\(verdict\.green \? 0 : 1\)/.test(gate));
  ok('it prints ROUND VERDICT', /ROUND VERDICT: /.test(gate));
  ok('the suite summary is the LAST summary line, never text inside an assertion label',
    /summaries\[summaries\.length - 1\]/.test(gate) && /matchAll\(\/\^PASSED/.test(gate));
  const round = readFileSync(join(ROOT, 'scripts/gate-round.sh'), 'utf8');
  ok('gate-round deletes the previous log before running', /rm -f \/tmp\/gate-round-\$ROUND\.log/.test(round));
  ok('  and the previous round record', /RELEASE_RESULTS_\$\{LABEL\}_round\$ROUND\.json/.test(round));
  ok('  refuses when a server survived the reap', /SETUP REFUSED: workerd still running/.test(round));
  ok('  proves the database was reset', /the local database was not reset/.test(round));
  ok('  proves every migration applied', /migrations did not all apply/.test(round));
  ok('  and passes the gate exit code through', /exit \$CODE/.test(round));
  const two = readFileSync(join(ROOT, 'scripts/gate-two-rounds.sh'), 'utf8');
  ok('the two-round wrapper requires the GREEN verdict line for this exact sha',
    /"ROUND VERDICT: GREEN ON \$WANT"/.test(two));
  ok('  and a round record written by THIS run (newer than the round start)', /"\$REC" -nt "\$STAMP"/.test(two));
  ok('  that says green, for this sha, with nothing failed, not run, harness-failed or missing',
    /d\.green === true/.test(two) && /harness_failure === 0/.test(two) && /missing \|\| \[\]\)\.length === 0/.test(two));
  ok('  and prints BOTH ROUNDS GREEN only after both rounds', two.lastIndexOf('BOTH ROUNDS GREEN') > two.lastIndexOf('=== ROUND $ROUND GREEN ==='));
}

rmSync(work, { recursive: true, force: true });
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
