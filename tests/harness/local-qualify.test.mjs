/* scripts/local-qualify.sh — the watcher, the lock, and the machine checks (gate-fixture-reliability).
 *
 *   node tests/harness/local-qualify.test.mjs
 *
 * Runs no gate and starts no server. Every run uses its own temporary qualification root, so the
 * real ~/Desktop/HSF_QUALIFICATION/.qualify.lock is never touched. Machine readings are mocked with
 * the script's test-only HSF_QUAL_FAKE_* overrides except where the real reading is the point.
 *
 * WHY. An ad-hoc watcher used `pgrep -f "run-targeted|gate-round|pages dev"`, and that pattern was
 * in the watcher's own command line: it always found "a gate", so it never started one. */
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = 'scripts/local-qualify.sh';
const QROOT = mkdtempSync(join(tmpdir(), 'hsf-qual-test-'));
const LOCK = join(QROOT, '.qualify.lock');
const SHA = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();

let passes = 0, failures = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* A ready machine, fast clocks, no dev-server check (so this can run beside a targeted run). */
const READY = { HSF_QUAL_ROOT: QROOT, HSF_QUAL_FAKE_POWER: "Now drawing from 'AC Power'",
  HSF_QUAL_FAKE_LOAD: '1.5', HSF_QUAL_FAKE_MEMFREE: '80', HSF_QUAL_FAKE_DEV_SERVERS: 'none',
  HSF_QUAL_STABLE_SECS: '2', HSF_QUAL_POLL_SECS: '1', HSF_QUAL_WAIT_MAX_SECS: '6' };
const env = (extra = {}) => ({ ...process.env, ...READY, ...extra });
const run = (args, extra = {}, via = null) => {
  const r = via
    ? spawnSync('bash', ['-c', via], { cwd: ROOT, env: env(extra), encoding: 'utf8', timeout: 60000 })
    : spawnSync('bash', [SCRIPT, ...args], { cwd: ROOT, env: env(extra), encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
const probe = (extra = {}, via = null) => run(['--probe'], extra, via);
const activeLine = (out) => (out.match(/^active: .*$/m) || [''])[0];

/* A background process whose argv is exactly what a gate process shows in `ps`. */
const fakes = [];
function fakeProcess(argv0) {
  const child = spawn('bash', ['-c', 'exec -a "' + argv0 + '" sleep 300'], { cwd: ROOT, stdio: 'ignore' });
  fakes.push(child);
  return child;
}
function stop(child) { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } }
async function waitFor(fn, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(200); }
  return false;
}
const lockPid = () => { try { return (readFileSync(join(LOCK, 'info'), 'utf8').match(/^pid=(\d+)/m) || [])[1] || null; } catch { return null; } };

try {
  console.log('\n== 1. the watcher does not detect itself ==');
  {
    /* Exactly the shape that broke the ad-hoc watcher: the patterns are in the parent's own
       command line. */
    const r = probe({}, 'P="run-targeted|gate-round|pages dev|scripts/gate-round.sh|node scripts/release-gate.mjs"; bash ' + SCRIPT + ' --probe');
    ok('a probe whose parent command line contains every gate pattern reports nothing active',
      activeLine(r.out) === 'active: NO', r.out);

    /* Even an ANCESTOR whose argv IS a gate script is excluded — the watcher never counts its own
       chain. */
    const r2 = probe({}, 'exec -a "bash scripts/gate-round.sh 1" bash -c "bash ' + SCRIPT + ' --probe"');
    ok('an ancestor whose argv is "bash scripts/gate-round.sh 1" is not counted',
      activeLine(r2.out) === 'active: NO', r2.out);

    /* The full --wait-ready path, launched from a command line full of the patterns, becomes
       ready and takes the lock (then releases it: test hold of 0 s). */
    const r3 = run([], { HSF_QUAL_TEST_HOLD_SECS: '0' },
      'X="gate-round.sh release-gate.mjs gate-two-rounds.sh pages dev"; bash ' + SCRIPT + ' ' + SHA + ' --wait-ready');
    ok('--wait-ready launched from such a command line reaches READY', /READY for 2s/.test(r3.out), r3.out);
    ok('  and takes the lock', /lock taken: /.test(r3.out) && r3.code === 0, r3);
    ok('  and releases it on exit', !existsSync(LOCK), LOCK);
  }

  console.log('\n== 2. a real gate is detected ==');
  {
    for (const argv0 of ['bash scripts/gate-round.sh 1', 'node scripts/release-gate.mjs --round 1 --fresh-db',
      'bash scripts/gate-two-rounds.sh abc1234', 'node ' + ROOT + '/scripts/release-gate.mjs --round 2']) {
      const f = fakeProcess(argv0);
      await sleep(400);
      const r = probe();
      ok('detected: ' + argv0.replace(ROOT, '<repo>'),
        /^active: YES — gate process running: \d+ /m.test(r.out) && r.out.includes(argv0.split(' ')[1]), r.out);
      stop(f); await sleep(200);
    }
    /* Look-alikes that are NOT a gate: a grep for the name, an editor on the file, a node running
       another script with the gate's name as an argument. */
    for (const argv0 of ['grep scripts/gate-round.sh', 'vim scripts/release-gate.mjs',
      'node scripts/run-targeted.mjs scripts/release-gate.mjs', 'bash -c scripts/gate-round.sh']) {
      const f = fakeProcess(argv0);
      await sleep(400);
      const r = probe();
      ok('not a gate: ' + argv0, activeLine(r.out) === 'active: NO', r.out);
      stop(f); await sleep(200);
    }
    const f = fakeProcess('bash scripts/gate-round.sh 1');
    await sleep(400);
    const w = run([SHA, '--wait-ready'], { HSF_QUAL_WAIT_MAX_SECS: '3', HSF_QUAL_TEST_HOLD_SECS: '0' });
    ok('--wait-ready does not start while a gate is running', w.code === 3 &&
      /WAIT TIMED OUT after 3s: active qualification: gate process running/.test(w.out) && !/lock taken/.test(w.out), w);
    const nw = run([SHA], { HSF_QUAL_TEST_HOLD_SECS: '0' });
    ok('a direct run refuses to start beside a gate that holds no lock', nw.code === 1 &&
      /a gate is already running without the lock/.test(nw.out), nw);
    ok('  and gives the lock back when it refuses', !existsSync(LOCK), LOCK);
    const pf = run([SHA, '--preflight-only']);
    ok('--preflight-only refuses while a gate is running', pf.code === 1 && /a qualification is active: gate process running/.test(pf.out), pf);
    stop(f); await sleep(300);
    ok('and once it has exited, nothing is active', activeLine(probe().out) === 'active: NO');
  }

  console.log('\n== 3. a second qualification refuses while one holds the lock ==');
  {
    const holder = spawn('bash', [SCRIPT, SHA], { cwd: ROOT, env: env({ HSF_QUAL_TEST_HOLD_SECS: '30' }), stdio: 'ignore' });
    fakes.push(holder);
    const held = await waitFor(() => lockPid() === String(holder.pid));
    ok('the first qualification takes the lock, recording its pid, sha and start time', held &&
      /sha=[0-9a-f]{40}/.test(readFileSync(join(LOCK, 'info'), 'utf8')) && /started=\d{4}-/.test(readFileSync(join(LOCK, 'info'), 'utf8')),
      held ? readFileSync(join(LOCK, 'info'), 'utf8') : 'no lock');
    const second = run([SHA], { HSF_QUAL_TEST_HOLD_SECS: '0' });
    ok('a second invocation refuses and names the holder', second.code === 1 &&
      second.out.includes('REFUSED: another qualification is active — lock held by pid ' + holder.pid) &&
      /Not launching a duplicate/.test(second.out), second);
    ok('  and did not take or break the lock', lockPid() === String(holder.pid), lockPid());
    const probeWhileHeld = probe();
    ok('the probe reports the lock as active', activeLine(probeWhileHeld.out).startsWith('active: YES — lock held by pid ' + holder.pid), probeWhileHeld.out);
    const waiter = run([SHA, '--wait-ready'], { HSF_QUAL_WAIT_MAX_SECS: '3', HSF_QUAL_TEST_HOLD_SECS: '0' });
    ok('a --wait-ready watcher waits on the lock instead of launching', waiter.code === 3 &&
      /WAIT TIMED OUT after 3s: active qualification: lock held by pid/.test(waiter.out), waiter);
    process.kill(holder.pid, 'SIGTERM');
    const released = await waitFor(() => !existsSync(LOCK));
    ok('the holder gives the lock back when it is stopped (SIGTERM)', released, LOCK);

    /* Atomicity: many racers, one winner. */
    const racers = [];
    for (let i = 0; i < 6; i++) {
      racers.push(new Promise((res) => {
        const c = spawn('bash', [SCRIPT, SHA], { cwd: ROOT, env: env({ HSF_QUAL_TEST_HOLD_SECS: '4' }) });
        let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
        c.on('close', (code) => res({ code, out }));
      }));
    }
    const results = await Promise.all(racers);
    const winners = results.filter((r) => /lock taken: /.test(r.out));
    const refused = results.filter((r) => r.code === 1 && /REFUSED: another qualification/.test(r.out));
    ok('six simultaneous invocations: exactly one takes the lock', winners.length === 1, results.map((r) => r.out.split('\n')[0]));
    ok('  and the other five refuse', refused.length === 5, results.map((r) => r.code));
  }

  console.log('\n== 4. a stale lock (dead pid) is cleared, a live one never is ==');
  {
    const dead = spawnSync('bash', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim();
    ok('the pid used for the stale lock is not running', spawnSync('kill', ['-0', dead]).status !== 0, dead);
    mkdirSync(LOCK, { recursive: true });
    writeFileSync(join(LOCK, 'info'), 'pid=' + dead + '\nsha=deadbeef\nstarted=2026-09-30T00:00:00Z\n');
    const r = run([SHA], { HSF_QUAL_TEST_HOLD_SECS: '0' });
    ok('a new qualification clears the stale lock', r.out.includes('cleared stale lock (pid ' + dead + ' is not running'), r.out);
    ok('  and then takes it itself', /lock taken: /.test(r.out) && r.code === 0, r);
    ok('  and releases it at the end', !existsSync(LOCK));

    /* A holder killed with SIGKILL cannot run its trap: that is the real way a lock goes stale. */
    const holder = spawn('bash', [SCRIPT, SHA], { cwd: ROOT, env: env({ HSF_QUAL_TEST_HOLD_SECS: '30' }), stdio: 'ignore' });
    fakes.push(holder);
    await waitFor(() => lockPid() === String(holder.pid));
    process.kill(holder.pid, 'SIGKILL');
    await sleep(500);
    ok('a SIGKILLed holder leaves its lock behind', lockPid() === String(holder.pid));
    ok('  which the probe does NOT count as active', activeLine(probe().out) === 'active: NO', probe().out);
    const r2 = run([SHA], { HSF_QUAL_TEST_HOLD_SECS: '0' });
    ok('  and the next qualification clears it', r2.out.includes('cleared stale lock (pid ' + holder.pid) && /lock taken/.test(r2.out), r2.out);
    ok('  and releases it', !existsSync(LOCK));
  }

  console.log('\n== 5. the machine checks read correctly ==');
  {
    const fake = probe({ HSF_QUAL_FAKE_LOAD: '6.25', HSF_QUAL_FAKE_MEMFREE: '33',
      HSF_QUAL_FAKE_POWER: "Now drawing from 'Battery Power'" });
    ok('the probe reports the mocked readings', /^power: 'Battery Power'$/m.test(fake.out) &&
      /^load1: 6\.25$/m.test(fake.out) && /^memfree_pct: 33$/m.test(fake.out), fake.out);

    /* The real readings, against independent reads of the same sources. */
    const real = spawnSync('bash', [SCRIPT, '--probe'], { cwd: ROOT, env: { ...process.env, HSF_QUAL_ROOT: QROOT }, encoding: 'utf8' }).stdout;
    const pm = spawnSync('pmset', ['-g', 'batt'], { encoding: 'utf8' }).stdout || '';
    const ac = /AC Power/.test(pm.split('\n')[0]);
    ok('the real power reading matches pmset', ac ? /^power: .*AC Power/m.test(real) : !/^power: .*AC Power/m.test(real), { real, pm: pm.split('\n')[0] });
    const sysLoad = Number(spawnSync('sysctl', ['-n', 'vm.loadavg'], { encoding: 'utf8' }).stdout.replace(/[{}]/g, '').trim().split(/\s+/)[0]);
    const gotLoad = Number((real.match(/^load1: ([\d.]+)$/m) || [])[1]);
    ok('the real load reading is the 1-minute load average', Number.isFinite(gotLoad) && Math.abs(gotLoad - sysLoad) < 2, { gotLoad, sysLoad });
    const mp = spawnSync('memory_pressure', [], { encoding: 'utf8' }).stdout || '';
    const mpFree = Number((mp.match(/free percentage: (\d+)%/) || [])[1]);
    const gotMem = Number((real.match(/^memfree_pct: (\d+)$/m) || [])[1]);
    ok('the real memory reading is memory_pressure\'s free percentage', Number.isFinite(gotMem) && Math.abs(gotMem - mpFree) <= 5, { gotMem, mpFree });

    const cases = [
      ['battery refuses to become ready', { HSF_QUAL_FAKE_POWER: "Now drawing from 'Battery Power'" }, [], /WAIT TIMED OUT after 3s: not on AC power/],
      ['--allow-battery makes battery acceptable', { HSF_QUAL_FAKE_POWER: "Now drawing from 'Battery Power'" }, ['--allow-battery'], /READY for 2s/],
      ['load 5.0 is not ready (needs < 5)', { HSF_QUAL_FAKE_LOAD: '5.0' }, [], /WAIT TIMED OUT after 3s: load 5\.0 >= 5/],
      ['load 4.99 is ready', { HSF_QUAL_FAKE_LOAD: '4.99' }, [], /READY for 2s/],
      ['memory 39% is not ready (needs >= 40%)', { HSF_QUAL_FAKE_MEMFREE: '39' }, [], /WAIT TIMED OUT after 3s: memory free 39% < 40%/],
      ['memory 40% is ready', { HSF_QUAL_FAKE_MEMFREE: '40' }, [], /READY for 2s/]
    ];
    for (const [label, extra, flags, want] of cases) {
      const r = run([SHA, '--wait-ready', ...flags], { HSF_QUAL_WAIT_MAX_SECS: '3', HSF_QUAL_TEST_HOLD_SECS: '0', ...extra });
      ok(label, want.test(r.out), r.out.slice(-400));
    }
    /* Ready has to HOLD: the watcher waits the whole stable period before it proceeds. */
    const t0 = Date.now();
    const held = run([SHA, '--wait-ready'], { HSF_QUAL_STABLE_SECS: '3', HSF_QUAL_WAIT_MAX_SECS: '10', HSF_QUAL_TEST_HOLD_SECS: '0' });
    ok('ready is held for the whole stable period before starting', /READY for 3s/.test(held.out) && Date.now() - t0 >= 3000, { ms: Date.now() - t0, out: held.out });

    const pfBattery = run([SHA, '--preflight-only'], { HSF_QUAL_FAKE_POWER: "Now drawing from 'Battery Power'" });
    ok('--preflight-only on battery refuses without --allow-battery', pfBattery.code === 1 && /PREFLIGHT REFUSED: not on AC power/.test(pfBattery.out), pfBattery.out);
    const pfAllowed = run([SHA, '--preflight-only', '--allow-battery'], { HSF_QUAL_FAKE_POWER: "Now drawing from 'Battery Power'" });
    ok('  and with --allow-battery it passes the power check and says so', !/not on AC power/.test(pfAllowed.out) &&
      /WARNING: on battery, allowed by --allow-battery/.test(pfAllowed.out), pfAllowed.out);
    ok('--preflight-only takes no lock', !existsSync(LOCK));
  }

  console.log('\n== 6. --shards (gate-shards-1) ==');
  {
    for (const bad of [['--shards', '9'], ['--shards', '0'], ['--shards', 'abc'], ['--shards'], ['--shards=5']]) {
      const r = run([SHA, ...bad], { HSF_QUAL_TEST_HOLD_SECS: '0' });
      ok('refused before anything runs: ' + bad.join(' '), r.code === 2 && /--shards must be 1\.\.4/.test(r.out) && !/lock taken/.test(r.out), r);
    }
    ok('  and no lock was taken', !existsSync(LOCK));
    for (const good of [['--shards', '3'], ['--shards=2'], ['--shards', '1']]) {
      const r = run([SHA, '--wait-ready', ...good], { HSF_QUAL_TEST_HOLD_SECS: '0' });
      ok('accepted with --wait-ready: ' + good.join(' '), r.code === 0 && /READY for 2s/.test(r.out) && /lock taken/.test(r.out), r.out.slice(-300));
    }
    const f = fakeProcess('bash scripts/gate-round-sharded.sh 1 3');
    await sleep(400);
    const r = probe();
    ok('a sharded round in progress is detected as a gate', /^active: YES — gate process running: \d+ .*gate-round-sharded\.sh/m.test(r.out), r.out);
    stop(f); await sleep(200);
  }
} finally {
  for (const f of fakes) stop(f);
  rmSync(QROOT, { recursive: true, force: true });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
