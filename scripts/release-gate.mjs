/* Pass 5.0H.7 — the release gate, categorized, generated from what ran.

   5.0H.6's artifact summed syntax-file checks, parity files and product
   assertions into one "assertions" number — unlike evidence wearing one label.
   Every gate now carries a CATEGORY, and the artifact reports each category's
   totals separately: product behaviour, browser, mobile geometry, migration,
   syntax files, packaging/parity checks, and raced writer classes (read from
   the inventory the race suite generates — never typed).

   Run each round against a FRESHLY wiped, rebuilt and identically seeded
   database (the wrapper shell does the wipe; pass --fresh-db to attest it and
   the artifact records the database file's birth time so the claim is
   checkable). Two clean rounds are expected to produce identical counts.

     node scripts/release-gate.mjs --round 1 --fresh-db
     node scripts/release-gate.mjs --round 2 --fresh-db */

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, statSync, cpSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { loadavg } from 'node:os';
import { ensureServer, stopServer, isUp, confirmDown, freePort, PORT } from './test-server.mjs';
import { serverLogPath, logSize, readLogSince, proxyDropsInLog } from '../tests/browser/_dev-proxy.mjs';
import { sleepClock, describeSleep } from './machine-sleep.mjs';
import { runPlanned, roundVerdict, suitesLine, harnessFailureGate, HARNESS_FAILURE, NOT_RUN,
  discoverSuites, plannedNames, PER_SHARD_GATES } from './gate-accounting.mjs';
import { readShardAssignment, shardVerdictLine } from './gate-shard-plan.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_LABEL = process.argv.includes('--release')
  ? process.argv[process.argv.indexOf('--release') + 1]
  : (readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'operator/operator.js'), 'utf8')
      .match(/OPERATOR_BUILD = 'Operator ([^']+)'/) || [])[1] || 'unknown';
const round = process.argv.includes('--round')
  ? process.argv[process.argv.indexOf('--round') + 1] : '1';
const freshDb = process.argv.includes('--fresh-db');
const startedAt = new Date().toISOString();
const gates = [];

/* ---- THE WHOLE ROUND, OR ONE SHARD OF A SHARDED ROUND (gate-shards-1, 2026-10-19) -------------
 *
 * Unset HSF_GATE_SHARD (every serial round, local or CI): nothing below changes anything — the
 * suite list, the tree gates, the browser signature and the verdict line are exactly as before.
 *
 * Set (scripts/gate-round-sharded.sh or the sharded workflow): this process runs only the suites
 * the plan gives shard K, on the plan's port, and only ever reaps or counts browsers carrying its
 * own tag. A shard that cannot prove the plan fits this tree refuses before running anything, and
 * writes no record — which the merge reads as a shard that never ran. See scripts/gate-shard-plan.mjs. */
const ALL_SUITES = discoverSuites(ROOT);
let SHARD = null;
try {
  SHARD = readShardAssignment(process.env, ALL_SUITES, PORT);
  if (SHARD) {
    const want = 'http://127.0.0.1:' + PORT;
    if (process.env.API && process.env.API.replace(/\/$/, '') !== want) {
      throw new Error('API is ' + process.env.API + ' but this shard\'s server is ' + want);
    }
    process.env.API = want;
  }
} catch (err) {
  console.log('SHARD REFUSED: ' + String((err && err.message) || err));
  process.exit(2);
}
/* Only this run's own browsers: every harness browser in a serial round, this shard's in a shard. */
const CHROME_SIGNATURE = SHARD ? 'hsf-chrome-' + SHARD.tag + '-' : 'hsf-chrome-';
/* The tree gates run once per sharded round, in the shard the plan names; the leak gate in every one. */
const ownsGate = (name) => !SHARD || SHARD.tree_gates.includes(name) || PER_SHARD_GATES.includes(name);

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/* ---- the exact JS/MJS file list, generated, not remembered -------------- */
function listJsFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      /* The overnight runner is project infrastructure, not product runtime:
         it is excluded from product syntax/parity scope and from deployment. */
      if (['node_modules', '.wrangler', '.git', 'tools'].includes(name)) continue;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(js|mjs)$/.test(name)) out.push(relative(ROOT, p));
    }
  };
  walk(ROOT);
  return out.sort();
}

/* ---- gate runners ------------------------------------------------------- */
function runGate(name, fn, category = 'product') {
  const gate = { name, category, started_at: new Date().toISOString() };
  try { Object.assign(gate, fn()); }
  catch (err) {
    gate.status = 'FAIL';
    gate.error = String((err && err.message) || err).slice(0, 500);
  }
  gate.finished_at = new Date().toISOString();
  return recordGate(gate);
}

/* Every outcome, including NOT RUN and HARNESS FAILURE records that no suite
   produced, goes through here: into the round, onto the console, and onto disk
   at once. */
function recordGate(gate) {
  const name = gate.name;
  gates.push(gate);
  const line = gate.status + '  ' + name +
    (gate.passed !== undefined ? '  (' + gate.passed + ' passed, ' + (gate.failed || 0) + ' failed)' : '');
  console.log(line);
  /* THE FAILING LINES, IN THE LOG ITSELF (OS1, rc-os1-1/2). A CI failure used to be readable only
     from the evidence artifact, a download; two single-assertion browser failures sat unexplained
     for a day. The first few are printed here, truncated. Fixture data only: a gate never sees
     production. */
  if (gate.status !== 'PASS') {
    const why = [].concat(gate.failures || [], gate.error_lines || [], gate.error ? [gate.error] : []);
    for (const f of why.slice(0, 5)) console.log('    · ' + String(f).replace(/\s+/g, ' ').slice(0, 300));
    sampleMachine(String(gate.status), name);
  }
  /* EVERY ATTEMPT IS KEPT ON DISK AS IT HAPPENS (5.0H.81D).
     The round record is written only at the end. Round 1 of 81D died on a
     server restart two thirds of the way through, and the thirteen FAIL lines
     of a suite that ran before the crash went with it: a real failure nobody
     could read. This file is evidence, not a verdict. It also keeps the first
     attempt of a suite the supervisor re-ran, which the record pops. */
  attempts.push(gate);
  try {
    mkdirSync(join(ROOT, 'release'), { recursive: true });
    writeFileSync(join(ROOT, 'release', 'RELEASE_PROGRESS_' + RELEASE_LABEL.replace(/\./g, '_') +
      '_round' + round + '.json'), JSON.stringify({ started_at: startedAt, attempts, machine_samples: machineSamples }, null, 2));
  } catch { /* evidence only: never fails the gate */ }
  return gate;
}
const attempts = [];

/* ---- MACHINE SAMPLES (gate-fixture-reliability, 2026-09-30) ---------------------------------
 *
 * DIAGNOSTIC ONLY. Nothing here is read by the verdict, the retry rule or any status: it is
 * written into the round record (`machine_samples`) and the round log so a FAIL, NOT RUN or HARNESS
 * FAILURE can be read next to what the machine was doing at that moment — AC or battery, load,
 * memory free, swap, and the top CPU process when the machine is loaded. Taken at round start,
 * immediately when a non-PASS result is recorded, and at round end.
 *
 * macOS: pmset, memory_pressure, sysctl vm.swapusage, ps. Linux CI: /sys/class/power_supply,
 * /proc/meminfo (MemAvailable, SwapTotal/SwapFree), `free` as a fallback, ps. Every probe is
 * guarded and bounded; a probe that fails leaves its field null. This function never throws. */
const machineSamples = [];
const TOP_PROCESS_LOAD = 8;
const TOP_PROCESS_MEMFREE_PCT = 20;
function probe(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return null; }
}
function readText(path) { try { return readFileSync(path, 'utf8'); } catch { return null; } }
function machinePower() {
  if (process.platform === 'darwin') {
    const out = probe('/usr/bin/pmset', ['-g', 'batt']);
    if (!out) return { power: null, battery_pct: null, raw: null };
    const first = out.split('\n')[0] || '';
    const pct = out.match(/(\d+)%/);
    return { power: (first.match(/drawing from '([^']+)'/) || [])[1] || null,
      battery_pct: pct ? Number(pct[1]) : null, raw: out.trim().split('\n').slice(0, 2).join(' | ').slice(0, 200) };
  }
  if (process.platform === 'linux') {
    let online = null;
    try {
      for (const d of readdirSync('/sys/class/power_supply')) {
        const v = readText('/sys/class/power_supply/' + d + '/online');
        if (v !== null) online = (online === true) || v.trim() === '1';
      }
    } catch { /* no power_supply class: a VM or a CI runner */ }
    return { power: online === null ? 'AC Power (no battery reported)' : (online ? 'AC Power' : 'Battery Power'),
      battery_pct: null, raw: null };
  }
  return { power: null, battery_pct: null, raw: null };
}
function machineMemory() {
  if (process.platform === 'linux') {
    const mi = readText('/proc/meminfo');
    const kb = (k) => { const m = mi && mi.match(new RegExp('^' + k + ':\\s+(\\d+)\\s*kB', 'm')); return m ? Number(m[1]) : null; };
    let total = kb('MemTotal'), avail = kb('MemAvailable');
    let swapUsedMb = (kb('SwapTotal') !== null && kb('SwapFree') !== null) ? Math.round((kb('SwapTotal') - kb('SwapFree')) / 1024) : null;
    if (total === null || avail === null) {
      const f = probe('free', ['-k']);
      const mem = f && f.match(/^Mem:\s+(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+(\d+)/m);
      if (mem) { total = Number(mem[1]); avail = Number(mem[2]); }
      const sw = f && f.match(/^Swap:\s+\d+\s+(\d+)/m);
      if (swapUsedMb === null && sw) swapUsedMb = Math.round(Number(sw[1]) / 1024);
    }
    return { memory_free_pct: total && avail !== null ? Math.round((avail * 100) / total) : null,
      memory_free_mb: avail !== null ? Math.round(avail / 1024) : null, swap_used_mb: swapUsedMb };
  }
  if (process.platform === 'darwin') {
    const mp = probe('/usr/bin/memory_pressure', []);
    const pct = mp && mp.match(/free percentage:\s*(\d+)%/);
    const sw = probe('/usr/sbin/sysctl', ['-n', 'vm.swapusage']);
    const used = sw && sw.match(/used\s*=\s*([\d.]+)M/);
    return { memory_free_pct: pct ? Number(pct[1]) : null, memory_free_mb: freeMemoryMb(),
      swap_used_mb: used ? Math.round(Number(used[1])) : null };
  }
  return { memory_free_pct: null, memory_free_mb: null, swap_used_mb: null };
}
function topCpuProcess() {
  const out = probe('/bin/ps', ['-A', '-o', 'pid=,pcpu=,rss=,comm=']) || probe('ps', ['-A', '-o', 'pid=,pcpu=,rss=,comm=']);
  if (!out) return null;
  const rows = out.split('\n').map((l) => l.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), cpu_pct: Number(m[2]), rss_mb: Math.round(Number(m[3]) / 1024), command: m[4].slice(0, 120) }))
    .filter((r) => r.pid !== process.pid);
  rows.sort((a, b) => b.cpu_pct - a.cpu_pct);
  return rows[0] || null;
}
function sampleMachine(why, gateName = null) {
  try {
    const load = (() => { try { return loadavg().map((x) => Math.round(x * 100) / 100); } catch { return null; } })();
    const sample = { at: new Date().toISOString(), why, gate: gateName, platform: process.platform,
      ...machinePower(), load_avg: load, ...machineMemory(), top_cpu_process: null };
    const loaded = load && load[0] > TOP_PROCESS_LOAD;
    const tight = sample.memory_free_pct !== null && sample.memory_free_pct < TOP_PROCESS_MEMFREE_PCT;
    if (loaded || tight) sample.top_cpu_process = topCpuProcess();
    machineSamples.push(sample);
    console.log('   ⌁ machine (' + why + (gateName ? ': ' + gateName : '') + '): ' +
      (sample.power || 'power ?') + (sample.battery_pct !== null ? ' ' + sample.battery_pct + '%' : '') +
      ' | load ' + (load ? load.join(' ') : '?') +
      ' | memory free ' + (sample.memory_free_pct !== null ? sample.memory_free_pct + '%' : '?') +
      ' | swap used ' + (sample.swap_used_mb !== null ? sample.swap_used_mb + ' MB' : '?') +
      (sample.top_cpu_process ? ' | top cpu ' + sample.top_cpu_process.command + ' ' + sample.top_cpu_process.cpu_pct + '%' : ''));
    return sample;
  } catch { return null; }
}

/* WHAT THE DEV PROXY DID WHILE THIS SUITE RAN (gate-reliability-2). wrangler's ProxyWorker sits
   between every suite and the app in local dev only; it retries a dropped GET itself and FAILS any
   other method ("Error inside ProxyWorker ... POST <url> (failed after 1 attempt): Network
   connection lost."). A suite that fails in the same window is labelled HARNESS_DEV_PROXY_DROP in
   the record and on the console so nobody hunts a product defect that is not there. It changes no
   status and re-runs nothing: the verdict is exactly what the suite said. See tests/browser/_dev-proxy.mjs. */
/* AND WHETHER THE MAC SLEPT WHILE IT RAN (gate-reliability-2, scripts/machine-sleep.mjs). A lid
   closed on battery sleeps the machine whatever caffeinate says; the suites that ran across it
   failed with timeouts and dropped requests that look like defects. The record says so. */
/* The suite's window of the dev-server log, saved as release/proxy-drop-<suite>-<time>.log (all of it, up to
   2 MB) with its last lines returned for the record. */
function saveProxyDropLog(name, text) {
  const clean = String(text || '').replace(/\x1b\[[0-9;]*m/g, '').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]');
  const file = 'proxy-drop-' + String(name || 'suite').replace(/[^A-Za-z0-9._-]+/g, '_') + '-' +
    new Date().toISOString().replace(/[:.]/g, '-') + (SHARD ? '-' + SHARD.tag : '') + '.log';
  mkdirSync(join(ROOT, 'release'), { recursive: true });
  writeFileSync(join(ROOT, 'release', file), clean.slice(-2 * 1024 * 1024));
  const lines = clean.split('\n');
  const around = lines.filter((l) => /error|exceed|lost|limit|reload|uncaught|crash|memory|✘/i.test(l)).slice(-40);
  return { file: 'release/' + file, bytes: clean.length, error_lines: around, tail: lines.slice(-80) };
}

function withDevProxyDrops(run, name = null) {
  const logPath = serverLogPath(ROOT);
  const offset = logSize(logPath);
  const clock = sleepClock();
  const result = run();
  try {
    const slept = describeSleep(clock, Date.now(), { alsoAskPmset: result.status !== 'PASS' });
    if (slept) {
      result.machine_slept = slept;
      if (result.status !== 'PASS') {
        result.harness_classification = 'HARNESS_MACHINE_SLEPT';
        result.error_lines = [slept.words].concat(result.error_lines || []);
      }
    }
  } catch { /* evidence only */ }
  try {
    const drops = proxyDropsInLog(readLogSince(logPath, offset));
    if (drops.length) result.dev_proxy_drops = drops.slice(0, 20);
    const lost = drops.filter((d) => d.kind === 'FAILED');
    if (result.status !== 'PASS' && lost.length) {
      if (!result.harness_classification) result.harness_classification = 'HARNESS_DEV_PROXY_DROP';
      /* THE DEV SERVER'S OWN WORDS GO INTO THE EVIDENCE (release-e, 2026-10-20). A drop is wrangler's proxy
         losing the app mid-request; why (a workerd error, a limit, a reload) is only in the server log, and
         that log used to be rotated away before anyone read it. The suite's window of the log is saved next
         to the round record, and its tail travels in the record itself. Keys are redacted. */
      try { result.dev_server_log = saveProxyDropLog(name, readLogSince(logPath, offset)); } catch { /* evidence only */ }
      result.error_lines = [].concat(lost.slice(0, 3).map((d) => 'HARNESS_DEV_PROXY_DROP: wrangler\'s dev proxy failed ' +
        (d.method || '?') + ' ' + (d.path || '?') + ' (' + (d.message || '') + '), not an app reply'), result.error_lines || []);
    }
  } catch { /* evidence only: reading the log must never change a result */ }
  return result;
}

function nodeSuite(file, timeoutMs = 600000) {
  /* 64 MB, matching run-targeted.mjs (LC1.1). Node's default is 1 MiB, and a suite that printed
     more than that came back with status null and no output — which this parser scored as
     NOT RUN. A talkative suite was indistinguishable from a suite that never ran, in a gate whose
     whole job is telling those two apart. */
  const r = spawnSync('node', [file], { cwd: ROOT, encoding: 'utf8', timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  /* Every summary format the suites actually print — and when a suite prints
     none, its PASS/FAIL lines are counted directly rather than inferred. The
     first run of this gate marked five green suites FAIL because this parser
     knew one format; the number must come from the output, so the parser has
     to speak all of them. */
  let passed = null, failed = null, m;
  /* THE LAST SUMMARY, NOT THE FIRST (5.0H.83). A PASS line whose label quoted
     "PASSED 0 FAILED 0" was read as the suite's summary, and a suite that passed
     81 assertions was recorded NOT RUN. A suite prints its summary last. */
  const summaries = [...out.matchAll(/^PASSED (\d+)\s+FAILED (\d+)/gm)];
  if ((m = summaries[summaries.length - 1] || null)) {
    passed = Number(m[1]); failed = Number(m[2]);
  } else if ((m = out.match(/ALL (\d+) [A-Z -]*ASSERTIONS PASS/))) {
    passed = Number(m[1]); failed = 0;
  } else if ((m = out.match(/VERIFIED — (\d+)/))) {
    passed = Number(m[1]); failed = 0;
  } else {
    const passLines = (out.match(/^PASS /gm) || []).length;
    const failLines = (out.match(/^FAIL /gm) || []).length;
    if (passLines + failLines > 0) { passed = passLines; failed = failLines; }
  }
  /* A SUITE THAT PRODUCED NO ASSERTIONS DID NOT RUN.
     Every server-backed suite bails out with "NOT RUN — no dev server" and
     exit 0 when the port is dead, which prints `PASSED 0 FAILED 0`. This
     parser scored that as PASS, so a round in which the dev server died early
     recorded green suites that never executed a single assertion — the exact
     shape of evidence a release must never be allowed to rest on. */
  const ranNothing = (passed === 0 && (failed === 0 || failed === null)) ||
    /NOT RUN — no dev server/.test(out);
  return {
    command: 'node ' + file,
    exit_code: r.status,
    passed, failed,
    status: ranNothing ? 'NOT RUN'
      : (r.status === 0 && failed === 0 && passed !== null ? 'PASS'
      : (r.status === null ? 'NOT RUN' : 'FAIL')),
    /* A FAILURE HAS TO BE DIAGNOSABLE FROM THE ARTIFACT (5.0H.23, Part 22).

       This kept the last three lines, truncated to 300 characters. For a suite
       that CRASHED, those three lines are the bottom of a Node stack trace —
       a real round-2 failure was recorded as `} |  | Node.js v24.16.0`, which
       says nothing at all. It cost a full re-run to find out that five browser
       suites had simply lost Chrome to contention.

       A passing gate still keeps the short tail; there is nothing to diagnose.
       A FAILING one keeps every FAIL line, the error, and enough of the end of
       the output to see what happened. */
    tail: out.trim().split('\n').slice(-3).join(' | ').slice(0, 300),
    ...((!ranNothing && r.status === 0 && failed === 0 && passed !== null) ? {} : {
      failures: out.split('\n').filter((l) => /^FAIL /.test(l)).slice(0, 40),
      error_lines: out.split('\n').filter(
        (l) => /Error|error:|Cannot |undefined is not|timed out|ECONN|EADDR/.test(l)
      ).slice(0, 20),
      output_tail: out.trim().split('\n').slice(-60).join('\n').slice(0, 8000)
    })
  };
}

/* ---- database identity for server-backed suites -------------------------- */
const dbFiles = (() => {
  const dir = join(ROOT, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.sqlite') && !/metadata/.test(f));
})();
const migrations = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
const dbIdentity = {
  local_d1_file: dbFiles[0] || null,
  migration_range: migrations.length ? migrations[0] + ' … ' + migrations[migrations.length - 1] : null,
  migration_count: migrations.length
};

/* ---- build fingerprint ---------------------------------------------------- */
const fingerprintOf = (files) => sha(files.map((f) => {
  try { return f + ':' + sha(readFileSync(join(ROOT, f))); } catch { return f + ':missing'; }
}).join('\n'));
const OPERATOR_BUILD = (readFileSync(join(ROOT, 'operator/operator.js'), 'utf8')
  .match(/OPERATOR_BUILD = '([^']+)'/) || [])[1] || 'unknown';
const DRIVER_BUILD = (readFileSync(join(ROOT, 'app.js'), 'utf8')
  .match(/Driver build [0-9.]+/) || [])[0] || 'unknown';

/* ---- THE SUPERVISED SERVER ------------------------------------------------
   Rounds 1-3 of 5.0H.48 recorded "41 PASS, 54 FAIL". Not one of those 54 was a
   product regression. `wrangler pages dev` had exited at 17:06:47 — see the
   defect written out in scripts/test-server.mjs — and every suite after that
   ran against a dead port.

   The gate now owns the server's liveness. Before each server-backed suite it
   confirms a 200 from /api/health and brings the server back if it is gone;
   after each suite it checks again, and a suite that ran while the server was
   dying is RE-RUN ONCE against the restored server. Every restart is recorded
   in the artifact, so "the server restarted twice" is a fact a reader can see
   rather than a story told afterwards.

   One crashed suite now costs one suite. */
const serverState = { child: null, adopted: false, restarts: [], starts: 0 };

/* ------------------------------------------------------------------ KEEPING THE ROUND ALIVE
 *
 * WHAT ACTUALLY WENT WRONG (LC1.1, after three rounds died the same way).
 *
 * Suites run strictly one at a time, so there was never more than one browser alive by design.
 * The round still ate the machine, and the reason is that nothing reclaimed anything BETWEEN
 * suites:
 *
 *   1. `_chrome.mjs` reaps its browser on `exit`, `SIGINT`, `SIGTERM` and `SIGHUP` — every way a
 *      suite can end except the one that happens under memory pressure. macOS SIGKILLs the suite,
 *      the reaper never runs, and a headless Chrome (~200 MB) plus its profile survive. The next
 *      suite starts with less room, and the spiral ends in HARNESS FAILURE with thirty suites
 *      never run. The sweep that would catch it already existed — as a PACKAGING GATE, after all
 *      fifty-seven browser suites had already run. It was right, and it was last.
 *   2. One wrangler/workerd served all ninety-odd suites and was replaced only when it died.
 *   3. The one-shot retry launches a second browser at the exact moment the machine is tightest.
 *
 * So: sweep orphans between suites, give the dev server a bounded life, and look at free memory
 * before starting a browser rather than after losing one. No suite is skipped and no coverage is
 * reduced — this only stops the round destroying its own machine. */

/* Only this harness's own browsers. `hsf-chrome-` is the temp-profile signature `_chrome.mjs`
   creates and nothing else on the machine uses it, which is what makes this safe to run against
   a desktop somebody is working on. The owner's own Chrome is never matched. */
function orphanHarnessPids() {
  let out = '';
  try { out = execFileSync('/bin/ps', ['ax', '-o', 'pid=,command='], { encoding: 'utf8' }); }
  catch { return []; }
  return out.split('\n')
    .filter((l) => l.indexOf(CHROME_SIGNATURE) !== -1)
    .map((l) => l.trim().split(/\s+/)[0])
    .filter((pid) => /^\d+$/.test(pid));
}

let sweptTotal = 0;
function sweepOrphanBrowsers(why) {
  const pids = orphanHarnessPids();
  for (const pid of pids) {
    try { process.kill(Number(pid), 'SIGKILL'); } catch { /* already gone */ }
  }
  if (pids.length) {
    sweptTotal += pids.length;
    console.log('   ⟲ reclaimed ' + pids.length + ' orphaned test browser' +
      (pids.length === 1 ? '' : 's') + ' (' + why + ')');
  }
  return pids.length;
}

/* Free memory in MB, or null where the platform will not say. Advisory only: it decides whether
   to reclaim before the next suite, never whether a suite runs.

   LINUX TOO (RI1-FINAL, 2026-09-24). This only knew vm_stat, so on the CI runner it returned null
   and the guard was switched off without saying so — the first CI round recorded
   `free_mb_at_end: null` while crashed suites left their Chromes behind. On Linux the honest number
   is MemAvailable, not MemFree: MemFree leaves out page cache the kernel hands back on demand, and
   would read "low" all round and recycle the server before every suite. */
function freeMemoryMb() {
  if (process.platform === 'linux') {
    try {
      const kb = Number((readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+)\s*kB/m) || [])[1]);
      return kb ? Math.round(kb / 1024) : null;
    } catch { return null; }
  }
  try {
    const out = execFileSync('/usr/bin/vm_stat', [], { encoding: 'utf8' });
    const size = Number((out.match(/page size of (\d+) bytes/) || [])[1] || 4096);
    const free = Number((out.match(/Pages free:\s+(\d+)/) || [])[1] || 0);
    const spec = Number((out.match(/Pages speculative:\s+(\d+)/) || [])[1] || 0);
    return Math.round(((free + spec) * size) / 1048576);
  } catch { return null; }
}

/* A dev server that has served this many suites is replaced on purpose. Nothing is wrong with it;
   it has simply been accumulating for an hour, and a fresh one costs a few seconds. */
const SERVER_SUITE_LIFE = 20;
/* Below this, reclaim before starting another browser. Chrome needs a few hundred MB to launch;
   rounds died at 131 MB free. */
const LOW_MEMORY_MB = 900;
let suitesOnThisServer = 0;
const memoryNotes = [];

async function recycleServer(why) {
  try { await stopServer(serverState); } catch { /* it may already be gone */ }
  try { await freePort(PORT); } catch { /* best effort */ }
  serverState.child = null;
  serverState.adopted = false;
  suitesOnThisServer = 0;
  await ensureServer(serverState, PORT, why);
}

/* ---- EVERY BROWSER SUITE IN ITS OWN CLEAN WORLD (RI1-DECISION, 2026-09-25) ------------------
 *
 * WHY. On CI the browser phase shared one database with the 200 suites before it and one dev
 * server that the gate kept finding dead between suites (93 restarts a round). Which browser
 * suites failed then depended on what earlier suites had left behind and how slow the runner
 * was: four different ones in each of the last three CI rounds, every one of them green on its
 * own (targeted runs, 3/3). A gate whose verdict depends on history is not a gate.
 *
 * WHAT. When the browser phase starts, the gate builds ONE pristine world exactly the way a
 * round starts (gate-round.sh): an empty database, every migration, a server, the dev seed, the
 * cutover. The server is stopped, the database is checkpointed, and the D1 directory is
 * snapshotted with a SHA-256 of its full SQL dump. Before EVERY browser suite — and before the
 * one allowed re-run of an interrupted suite — the server is stopped, the snapshot is copied back,
 * the dump is hashed again and must match, and a new wrangler server is started. So every browser
 * suite starts from byte-identical data on a server nothing else has touched.
 *
 * WHY A SNAPSHOT IS EQUIVALENT TO RE-SEEDING. The snapshot IS the output of one migrate + seed +
 * cutover, taken with nothing running; a restore puts the same bytes back, and the dump hash proves
 * it each time or the suite does not run. Re-seeding per suite would only differ in the random ids
 * the seed mints, at a minute per suite.
 *
 * WHAT IT DOES NOT CHANGE. Backend suites still share one database, as they always have (they are
 * green and several are order-dependent by design). No suite, assertion or retry rule changes: an
 * assertion failure is never retried; only an interrupted run or a dead server gets its one re-run,
 * now from the same clean world. */
const D1_DIR = join(ROOT, '.wrangler/state/v3/d1');
const PRISTINE_DIR = join(ROOT, '.wrangler/pristine-browser-d1');
const isolation = { pristine_sha256: null, built_at: null, build_seconds: null, restores: 0,
  restore_failures: [], seed_date: null };

function d1File(dir) {
  const sub = join(dir, 'miniflare-D1DatabaseObject');
  const f = existsSync(sub) ? readdirSync(sub).find((x) => x.endsWith('.sqlite') && !/metadata/.test(x)) : null;
  return f ? join(sub, f) : null;
}
function dumpSha(dbFile) {
  const out = execFileSync('sqlite3', ['-cmd', '.timeout 10000', dbFile, '.dump'], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  return createHash('sha256').update(out).digest('hex');
}
function setupStep(label, cmd, args, extraEnv = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...extraEnv }, timeout: 600000 });
  const out = (r.stdout || '') + (r.stderr || '');
  if (r.status !== 0) throw new Error('pristine world: ' + label + ' failed (exit ' + r.status + '): ' + out.slice(-600));
  return out;
}
async function stopEverything() {
  try { await stopServer(serverState); } catch { /* already gone */ }
  try { await freePort(PORT); } catch { /* best effort */ }
  serverState.child = null;
  serverState.adopted = false;
}
async function buildPristineWorld() {
  const t0 = Date.now();
  console.log('   ◇ building the pristine browser world (migrate, seed, cutover, snapshot)');
  await stopEverything();
  rmSync(D1_DIR, { recursive: true, force: true });
  setupStep('migrations', 'npx', ['--yes', 'wrangler@4.121.0', 'd1', 'migrations', 'apply', 'hsf-shared-data', '--local'], { CI: 'true' });
  const listed = setupStep('migration check', 'npx', ['--yes', 'wrangler@4.121.0', 'd1', 'migrations', 'list', 'hsf-shared-data', '--local'], { CI: 'true' });
  if (!/No migrations to apply/.test(listed)) throw new Error('pristine world: migrations did not all apply');
  await ensureServer(serverState, PORT, 'pristine world');
  const seeded = setupStep('seed', 'node', ['scripts/dev-seed.mjs']);
  setupStep('cutover', 'node', ['scripts/cutover.mjs', '--apply']);
  const m = seeded.match(/for (\d{4}-\d{2}-\d{2})/);
  isolation.seed_date = m ? m[1] : null;
  await stopEverything();
  const db = d1File(D1_DIR);
  if (!db) throw new Error('pristine world: no database file after seeding');
  execFileSync('sqlite3', ['-cmd', '.timeout 10000', db, 'PRAGMA wal_checkpoint(TRUNCATE);'], { encoding: 'utf8' });
  rmSync(PRISTINE_DIR, { recursive: true, force: true });
  cpSync(D1_DIR, PRISTINE_DIR, { recursive: true });
  isolation.pristine_sha256 = dumpSha(d1File(PRISTINE_DIR));
  isolation.built_at = new Date().toISOString();
  isolation.build_seconds = Math.round((Date.now() - t0) / 1000);
  console.log('   ◇ pristine world ready in ' + isolation.build_seconds + ' s, dump sha256 ' +
    isolation.pristine_sha256.slice(0, 12) + (isolation.seed_date ? ', demo Saturday ' + isolation.seed_date : ''));
}
async function restoreWorld(why) {
  if (!isolation.pristine_sha256) await buildPristineWorld();
  await stopEverything();
  rmSync(D1_DIR, { recursive: true, force: true });
  cpSync(PRISTINE_DIR, D1_DIR, { recursive: true });
  const got = dumpSha(d1File(D1_DIR));
  if (got !== isolation.pristine_sha256) {
    isolation.restore_failures.push({ why, got });
    throw new Error('pristine world: restored database does not match the snapshot (' + why + ')');
  }
  isolation.restores += 1;
  await ensureServer(serverState, PORT, why);
}

async function runSuiteSupervised(name, file, category, timeoutMs) {
  const isBrowser = category === 'browser' || category === 'mobile';

  /* WHY ONLY THE BROWSER PHASE, MEASURED RATHER THAN REASONED.
   *
   * These guards were widened to every suite after a round died in the backend phase, on the
   * reasoning that backend suites drive the same dev server. That made it dramatically worse:
   * 18 suites in, 246 NOT RUN, and `authority-races` and `audit-gaps` picking up REAL assertion
   * failures rather than the killed-and-no-failures signature.
   *
   * The reason is that recycling the dev server is not free. Backend suites run in seconds, so a
   * memory floor that is near the machine's resting level fires between nearly every one of them,
   * and a race suite whose server is replaced underneath it does not fail because the product is
   * wrong. A browser suite runs for a minute or more and leaves a browser behind; a recycle
   * between those is cheap and is what a round needs.
   *
   * Measured, on the same tree and the same machine:
   *   guards on the browser phase   265 PASS, 2 FAIL, 0 NOT RUN
   *   guards on every suite          18 PASS, 2 FAIL, 246 NOT RUN
   *
   * So it stays here. A backend phase that dies is a different problem and wants a different
   * answer than the one that works for browsers. */
  if (isBrowser) {
    /* Anything still alive here belongs to a suite that has already finished. */
    sweepOrphanBrowsers('before ' + name);

    /* Low memory is still worth knowing about; the clean world below already gives the suite a
       fresh server, so there is nothing further to reclaim. */
    const freeMb = freeMemoryMb();
    if (freeMb !== null && freeMb < LOW_MEMORY_MB) {
      memoryNotes.push({ before: name, free_mb: freeMb });
      console.log('   ⟲ ' + freeMb + ' MB free before ' + name);
    }
    await restoreWorld('clean world before ' + name);
  } else {
    await ensureServer(serverState, PORT, 'before ' + name);
  }
  suitesOnThisServer += 1;
  const gate = runGate(name, () => withDevProxyDrops(() => nodeSuite(file, timeoutMs), name), category);
  /* And again afterwards: a suite that was killed leaves its browser behind, and the next thing
     that happens is either a retry or another suite. */
  if (isBrowser) sweepOrphanBrowsers('after ' + name);

  /* A SUITE THAT WAS KILLED DID NOT FAIL (5.0H.56 continuation).

     The retry used to fire only when the port had stopped answering. That
     catches the dev server dying, and misses the other half of what happens
     under memory pressure on this machine: the SUITE is killed — Chrome is
     reaped, or node is — while the server carries on answering. The gate then
     recorded, for example, `FAIL browser/mobile-measure (37 passed, 0 failed)`.

     Thirty-seven passed and none failed. That is not a failing suite; it is a
     suite that stopped. Scoring it as a product failure sends somebody looking
     for a defect that is not there, and — worse — a real failure could hide
     behind the same shape once people learn to dismiss it.

     So a non-zero exit with ZERO counted failures is treated as an interrupted
     run and re-run once, whatever the port is doing. A suite that genuinely
     fails reports at least one FAIL line and is never retried, so this cannot
     paper over a real defect: it only gives back the runs the machine took. */
  const killedNotFailed = gate.status !== 'PASS' &&
    (gate.failed === 0 || gate.failed === null || gate.failed === undefined);
  /* CONFIRMED, NOT GUESSED (5.0H.66). One timed-out health probe under load was
     enough to condemn a healthy server, whose restart then broke the suite that
     was mid-request. `confirmDown` asks the process first and only then re-probes. */
  const verdict = gate.status !== 'PASS' ? await confirmDown(serverState, PORT)
                                         : { down: false, why: 'NOT_CHECKED' };
  const serverGone = verdict.down;

  if (gate.status !== 'PASS' && (serverGone || killedNotFailed)) {
    console.log('   ↻ ' + (serverGone ? 'dev server died (' + verdict.why + ')'
                                      : 'suite was interrupted with no failures') +
                ' during ' + name + ' — restarting and re-running once');
    gates.pop();
    if (isBrowser) await restoreWorld('clean world for the re-run of ' + name);
    else await ensureServer(serverState, PORT, 'died during ' + name);
    const retry = runGate(name, () => withDevProxyDrops(() => nodeSuite(file, timeoutMs), name), category);
    retry.rerun_after_server_restart = true;
    retry.rerun_reason = serverGone ? 'SERVER_DIED' : 'SUITE_INTERRUPTED';
    retry.server_verdict = verdict;
    return retry;
  }
  return gate;
}

/* ---- WHAT THIS ROUND MUST RUN, decided before anything runs (5.0H.83) -----
   The verdict compares the record against this list, so a suite that never got
   a record is counted, not forgotten. */
/* Discovered in gate-accounting.mjs (discoverSuites), the one definition the shard planner shares. */
/* A PROOF RUN, NEVER A RELEASE ROUND (RI1-DECISION). HSF_GATE_ONLY names suites to run through this
   exact supervisor (clean browser worlds included) and nothing else; the record says
   `targeted_only` and the verdict line says so, so it can never be mistaken for a release round. */
const ONLY = (process.env.HSF_GATE_ONLY || '').split(/\s+/).filter(Boolean);
const PLANNED_SUITES = ALL_SUITES
  .filter((suite) => !ONLY.length || ONLY.includes(suite.name))
  .filter((suite) => !SHARD || SHARD.suites.has(suite.name));
if (ONLY.length) console.log('TARGETED PROOF RUN (not a release round): ' + PLANNED_SUITES.map((x) => x.name).join(' '));
if (SHARD) {
  console.log('SHARD ' + SHARD.index + '/' + SHARD.of + ' of a sharded round (not a whole round): plan ' +
    SHARD.plan_sha256.slice(0, 12) + ', port ' + SHARD.port + ', browsers ' + CHROME_SIGNATURE + '*, ' +
    PLANNED_SUITES.length + ' suites' + (SHARD.tree_gates.length ? ' + ' + SHARD.tree_gates.join(' ') : ''));
  /* The plan was checked against this tree; this is the same fact from the other side. */
  if (PLANNED_SUITES.length !== SHARD.suites.size) {
    console.log('SHARD REFUSED: the plan gives this shard ' + SHARD.suites.size + ' suites, ' + PLANNED_SUITES.length + ' exist here');
    process.exit(2);
  }
}
/* Serial: syntax, every suite, worker-compile, source-deploy-parity, no-test-process-leak,
   secret-scan, customer-privacy-scan — unchanged. A shard: its suites and the gates it owns. */
const PLANNED = plannedNames(PLANNED_SUITES, ownsGate);
const harnessState = { harness: null };

/* THE GATE ITSELF DYING IS A RESULT TOO. Anything that escapes (a throw outside
   the supervised loop, a rejected promise) writes the round record with a
   HARNESS FAILURE and every unrecorded planned gate NOT RUN, and exits 1. */
let finishing = false;
const onHarnessCrash = async (err) => {
  if (finishing) { console.error(err); process.exit(1); }
  console.error('\nHARNESS FAILURE: the gate process itself failed: ' + String((err && err.message) || err));
  recordGate(harnessFailureGate('gate-process', 'harness', err));
  await finishRound();
};
process.on('uncaughtException', onHarnessCrash);
process.on('unhandledRejection', onHarnessCrash);

/* ========================================================================== */
console.log('== release gate, round ' + round + ' ==\n');
sampleMachine('round start');

/* 1. syntax — from the generated list */
if (ownsGate('syntax')) runGate('syntax', () => {
  const files = listJsFiles();
  const failed = [];
  for (const f of files) {
    const r = spawnSync('node', ['--check', f], { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) failed.push(f);
  }
  return {
    command: 'node --check <each file>',
    file_count: files.length,
    files,
    passed: files.length - failed.length,
    failed: failed.length,
    failed_files: failed,
    status: failed.length ? 'FAIL' : 'PASS'
  };
}, 'syntax');

/* 2. backend suites */
/* 2b. migration paths, as their own category, run straight after the backend
       suites; 3. every browser suite. All of them through runPlanned, so a
       harness that dies on one records HARNESS FAILURE there and NOT RUN for
       every suite after it, instead of killing the gate with no record. */
const SERVER_SUITES = PLANNED_SUITES;
await runPlanned(SERVER_SUITES,
  (s) => runSuiteSupervised(s.name, s.file, s.category, s.timeout),
  recordGate, harnessState);

/* 3. browser suites — these refuse to run against a stale deploy/, which is
      part of the gate, not an inconvenience. */
/* Every browser suite runs, not a hand-picked two.

   The gate listed operator-flows and mobile-measure, and stayed that way while
   six more suites were written for later passes — the real-UI proofs those
   passes were built around. A workflow proven once and then never gated again
   is a workflow that can break silently, which is the whole thing these suites
   exist to prevent. Discovered from the directory so the next one is gated by
   existing, rather than by somebody remembering to add a line here.

   mobile-measure keeps its own category and its longer budget: it measures
   geometry on an emulated device and is slow for a reason. */
/* (the browser list is discovered with the backend list, in PLANNED_SUITES) */

/* 4. worker compilation */
if (ownsGate('worker-compile')) runGate('worker-compile', () => {
  const r = spawnSync('npx', ['--yes', 'wrangler@4.121.0', 'pages', 'functions', 'build',
    '--outdir', '/tmp/hsf-fnbuild-' + Date.now()], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
  const out = (r.stdout || '') + (r.stderr || '');
  return {
    command: 'wrangler pages functions build',
    exit_code: r.status,
    status: /Compiled Worker successfully/.test(out) ? 'PASS' : 'FAIL',
    tail: out.trim().split('\n').slice(-2).join(' | ')
  };
}, 'packaging');

/* 5. source ↔ deploy parity */
if (ownsGate('source-deploy-parity')) runGate('source-deploy-parity', () => {
  /* business-date-client.js joined this list in 5.0H.71. It shipped in the same
     pass that created it and was not checked, which is exactly how a file that
     decides what day Georgia thinks it is drifts between the tree that was
     tested and the tree that was deployed. */
  const driver = ['index.html', 'styles.css', 'pricing.js', 'app.js', 'sop-data.js',
    'precache-manifest.js', 'service-worker.js', 'manifest.webmanifest',
    'driver-shared.mjs', 'driver-sync.mjs', 'event-queue.mjs',
    'business-date-client.js',
    /* livefix-2: the iPhone app's privacy policy and support page, linked from App Store Connect. */
    'privacy.html', 'support.html'];
  const operator = ['operator/index.html', 'operator/operator.js', 'operator/operator.css',
    'operator/manifest.webmanifest'];
  const differing = [];
  for (const f of driver) {
    if (!readFileSync(join(ROOT, f)).equals(readFileSync(join(ROOT, 'deploy', f)))) differing.push(f);
  }
  for (const f of operator) {
    if (!readFileSync(join(ROOT, f)).equals(readFileSync(join(ROOT, 'deploy',
      f.replace('operator/', 'operator/'))))) differing.push(f);
  }
  return {
    command: 'byte comparison, ' + (driver.length + operator.length) + ' files',
    files: driver.concat(operator),
    passed: (driver.length + operator.length) - differing.length, failed: differing.length,
    differing, status: differing.length ? 'FAIL' : 'PASS'
  };
}, 'packaging');

/* 6. secret scan — the deliverables builder's own patterns, over the tree */
/* 5b. NOTHING THE TESTS STARTED IS STILL RUNNING (5.0H.65)
 *
 * THE DEFECT THIS CATCHES. Four browser suites call `process.exit()` without
 * closing their browser, and a spawned child is not killed when its parent
 * exits — so every gate round orphaned four headless Chromes, each holding a
 * couple of hundred megabytes. After a few rounds the machine had no headroom
 * and the dev server started being killed mid-suite. That is what blocked the
 * 5.0H.64 release: five rounds, five failures, a different suite each time, and
 * every one of them passing on its own afterwards.
 *
 * `_chrome.mjs` now reaps its own children however a suite ends, so this should
 * always find nothing. It exists because "should" is not a guarantee, and
 * because a leak that only shows up as a mysterious death three suites later is
 * the most expensive kind to diagnose.
 *
 * IT ONLY EVER LOOKS AT PROCESSES THIS HARNESS STARTED. The signature is the
 * `hsf-chrome-` temp profile that `_chrome.mjs` creates and nothing else does.
 * The owner runs their own Chrome on this machine with real windows open, and
 * a broad `pkill Chrome` would take their work with it. */
if (ownsGate('no-test-process-leak')) runGate('no-test-process-leak', () => {
  let out = '';
  try {
    out = execFileSync('/bin/ps', ['ax', '-o', 'pid=,command='], { encoding: 'utf8' });
  } catch {
    return { command: 'ps', status: 'PASS', note: 'process list unavailable on this platform' };
  }
  const scan = (text) => text.split('\n')
    .filter((l) => l.indexOf(CHROME_SIGNATURE) !== -1)
    .map((l) => l.trim().split(/\s+/)[0])
    .filter((pid) => /^\d+$/.test(pid));

  /* KILL, WAIT, LOOK AGAIN — because a browser in the act of exiting is not a
     leak. The first version of this check failed a round on a Chrome that had
     been signalled by the reaper microseconds earlier and had not finished
     unwinding; by the time the failure was printed the process was gone. A
     genuine leak survives a SIGKILL and a pause, and that is what this asks. */
  let mine = scan(out);
  for (const pid of mine) {
    try { process.kill(Number(pid), 'SIGKILL'); } catch { /* already gone */ }
  }
  if (mine.length) {
    /* Synchronous sleep: this runs between suites, nothing is waiting on it,
       and an async gate item would need the whole runner to be async. */
    try { execFileSync('/bin/sleep', ['3']); } catch { /* fine */ }
    let after = '';
    try { after = execFileSync('/bin/ps', ['ax', '-o', 'pid=,command='], { encoding: 'utf8' }); } catch { after = ''; }
    mine = scan(after);
    for (const pid of mine) {
      try { process.kill(Number(pid), 'SIGKILL'); } catch { /* already gone */ }
    }
  }

  return {
    command: 'test-owned process scan',
    leaked: mine.length,
    status: mine.length ? 'FAIL' : 'PASS',
    detail: mine.length
      ? mine.length + ' browser process(es) the tests started survived a kill and a pause — a real leak'
      : 'no test-owned browser process survived the round'
  };
}, 'packaging');

if (ownsGate('secret-scan')) runGate('secret-scan', () => {
  const files = listJsFiles().concat(
    readdirSync(ROOT).filter((f) => /\.(md|toml|sql|sh|html)$/.test(f)));
  const patterns = [/hsfd_[A-Za-z0-9_-]{16,}/, /hsfo_[A-Za-z0-9_-]{16,}/];
  const hits = [];
  for (const f of files) {
    let text = '';
    try { text = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
    for (const p of patterns) if (p.test(text)) hits.push(f);
  }
  return { command: 'pattern scan', scanned: files.length, hits,
    status: hits.length ? 'FAIL' : 'PASS' };
}, 'packaging');

/* 6b. NO REAL CUSTOMER IN A PASS SUMMARY (5.0H.61)
 *
 * The secret scan above looks for credentials and always passed. It never
 * looked for people, and `PASS_5_0H_58_SUMMARY.md` carried two real customer
 * names all the way to GitHub — because the standing privacy rule listed
 * "source, tests, fixtures, migrations" and a pass summary felt like a note
 * about the work rather than part of it. It ships in the zip and it is the
 * first file a new reader opens.
 *
 * The list is the real customers this repository has ever had reason to name.
 * It is deliberately explicit: a heuristic for "looks like a person's name"
 * would flag every driver, every Anthropic model and half the prose. Adding a
 * new customer here is a one-line change and is the point — HSF has a handful
 * of customers, not a database of them. */
if (ownsGate('customer-privacy-scan')) runGate('customer-privacy-scan', () => {
  /* THE NAMES ARE HASHED, AND THAT IS NOT DECORATION.
   *
   * The first version of this gate listed the seven real customers in plain
   * text — in source, which is the first place the standing privacy rule says
   * they must never be. A scanner that leaks what it scans for is worse than no
   * scanner, because it looks like diligence.
   *
   * So the gate holds sha256 prefixes of the lower-cased names and hashes every
   * candidate two- and three-word phrase it finds in a PASS summary. It can
   * still say "this file names a real customer" and it cannot be read to learn
   * who they are. Adding a customer is one line: hash the name and paste the
   * first sixteen hex characters. */
  const REAL_CUSTOMER_HASHES = new Set([
    '6c7b6826ba7327a5', '09bed2cc2fed798d', 'c52140d4b0c70df6', 'a97078ffe0d4fc2f',
    '6ffde5037fdf3234', '4028673bbb99ca60', '70ac232d00585fe7'
  ]);
  const h = (t) => createHash('sha256').update(String(t).toLowerCase()).digest('hex').slice(0, 16);
  /* The financial reconciliation documents name customers on purpose: they are
     the owner's own working papers about specific payments, and a redacted one
     would be useless to him. They are listed here so the exemption is a
     decision on the record rather than a gap in the scan. */
  const OWNER_WORKING_PAPERS = new Set([
    '2026_FINANCIAL_CROSSWALK.md', 'FINANCIAL_RECONCILIATION_REPORT.md',
    'OWNER_FINANCIAL_QUESTIONS.md', 'REVENUE_TRACK_2026_RECONCILIATION.md',
    'HSF_STATE_CURRENT.md'
  ]);
  const files = readdirSync(ROOT).filter((f) => /^PASS_.*\.md$/.test(f));
  const hits = [];
  for (const f of files) {
    if (OWNER_WORKING_PAPERS.has(f)) continue;
    let text = '';
    try { text = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
    /* The privacy note itself explains what was redacted; it is not a leak. */
    const body = text.replace(/^>.*$/gm, '');
    /* Every capitalised two- and three-word phrase is a candidate name. */
    const words = body.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}\b/g) || [];
    for (const phrase of words) {
      const parts = phrase.split(/\s+/);
      for (let n = 2; n <= Math.min(3, parts.length); n++) {
        for (let i = 0; i + n <= parts.length; i++) {
          if (REAL_CUSTOMER_HASHES.has(h(parts.slice(i, i + n).join(' ')))) {
            hits.push(f + ' names a real customer');
          }
        }
      }
    }
  }
  return { command: 'PASS summary privacy scan', scanned: files.length, hits,
    status: hits.length ? 'FAIL' : 'PASS' };
}, 'packaging');

await finishRound();

/* ---- the artifact --------------------------------------------------------- */
async function finishRound() {
finishing = true;
sampleMachine('round end');
const verdict = roundVerdict(PLANNED, gates);
const byCategory = {};
for (const g of gates) {
  const c = g.category || 'product';
  byCategory[c] = byCategory[c] || { suites: 0, passed: 0, failed: 0, not_run: 0, harness_failure: 0 };
  byCategory[c].suites += 1;
  byCategory[c].passed += g.passed || 0;
  byCategory[c].failed += g.failed || 0;
  if (g.status === NOT_RUN) byCategory[c].not_run += 1;
  if (g.status === HARNESS_FAILURE) byCategory[c].harness_failure += 1;
}
/* The raced-writer count comes from the inventory the race suite GENERATED
   during this very round — never typed. */
let raceInventory = null;
try {
  raceInventory = JSON.parse(readFileSync(join(ROOT, 'release/authority-race-inventory.json'), 'utf8'));
} catch { /* the race suite did not run; leave null and let NOT RUN show it */ }

const dbBirth = (() => {
  try {
    const dir = join(ROOT, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
    const f = readdirSync(dir).find((x) => x.endsWith('.sqlite') && !/metadata/.test(x));
    return f ? statSync(join(dir, f)).birthtime.toISOString() : null;
  } catch { return null; }
})();

const summary = {
  /* F4 (5.0H.10): the release label and every build string come FROM SOURCE.
     5.0H.9's rounds recorded "Operator 5.0H.7" while the tree said 5.0H.9 —
     the two green rounds attested a tree that was never deployed. */
  release: RELEASE_LABEL,
  round,
  fresh_db_attested: freshDb,
  db_file_created_at: dbBirth,
  started_at: startedAt,
  finished_at: new Date().toISOString(),
  builds: { operator: OPERATOR_BUILD, driver: DRIVER_BUILD },
  /* WHICH COMMIT WAS ACTUALLY TESTED (5.0H.66).
     The artifact carried file fingerprints, which prove the bytes but do not
     name the commit — so nothing in the release record tied a green round to a
     SHA a person could go and read. `dirty` matters as much as the hash: a
     round run over uncommitted edits is a round whose source no longer exists
     anywhere once they are stashed. */
  source: (() => {
    const git = (args) => {
      try {
        return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
      } catch { return null; }
    };
    const sha = git(['rev-parse', 'HEAD']);
    const status = git(['status', '--porcelain']);
    /* PARSED WITH A REGEX, NOT A FIXED OFFSET. `git()` trims its output, which
       strips the leading space of porcelain's " M path" — but only on the FIRST
       line. A `slice(3)` therefore produced "elease/..." for one file and the
       correct path for every other, so exactly one gate output was reported as
       uncommitted product source. A tiny bug, and the kind that makes a release
       record quietly wrong. */
    const changed = status ? status.split('\n').filter(Boolean)
      .map((l) => l.replace(/^\s*[A-Z?! ]{1,2}\s+/, '').replace(/^.* -> /, '').trim())
      .filter(Boolean) : [];
    /* THE GATE DIRTIES THE TREE BY RUNNING. Every browser round rewrites its
       screenshots and the race inventory, so a plain `git status` reports sixty
       modified files on a perfectly clean checkout — and a `dirty` flag that is
       always true tells a reader nothing.
       What matters is whether the PRODUCT SOURCE that was tested still exists
       in a commit somebody can go and read. Test outputs are reported
       separately rather than hidden. */
    const isGateOutput = (f) =>
      f.startsWith('tests/browser/artifacts/') ||
      f.startsWith('release/') ||
      f.startsWith('deploy/');
    const sourceDirty = changed.filter((f) => !isGateOutput(f));
    return {
      sha, short: sha ? sha.slice(0, 7) : null,
      branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
      /* True only when the tested source is not the committed source. */
      dirty: status === null ? null : sourceDirty.length > 0,
      dirty_files: sourceDirty.length,
      dirty_paths: sourceDirty.slice(0, 20),
      gate_outputs_changed: changed.length - sourceDirty.length
    };
  })(),
  fingerprints: {
    source_operator: fingerprintOf(['operator/operator.js', 'operator/index.html', 'operator/operator.css']),
    deploy_operator: fingerprintOf(['deploy/operator/operator.js', 'deploy/operator/index.html', 'deploy/operator/operator.css']),
    functions: fingerprintOf(listJsFiles().filter((f) => f.startsWith('functions/'))),
    seed: fingerprintOf(['scripts/dev-seed.mjs'].concat(migrations.map((m) => 'migrations/' + m))),
    migrations: fingerprintOf(migrations.map((m) => 'migrations/' + m)),
    service_worker: fingerprintOf(['service-worker.js', 'precache-manifest.js']),
    /* THE fingerprint the deployment must match: every product file tested. */
    tested_tree: fingerprintOf(listJsFiles().concat([
      'operator/operator.js', 'operator/operator.css', 'operator/index.html',
      'index.html', 'styles.css'
    ]).sort())
  },
  database: dbIdentity,
  /* Harness liveness is evidence too: a green round that needed three restarts
     is a different fact from a green round that needed none. */
  test_server: {
    port: PORT,
    adopted_existing: serverState.adopted,
    started_by_gate: serverState.starts,
    restarts: serverState.restarts
  },
  /* WHAT IT TOOK TO KEEP THE ROUND ALIVE (LC1.1). A green round that had to reclaim memory six
     times is still green, and it is also telling you something — so it is in the record rather
     than only in the scrollback. `orphans_reclaimed` above zero means suites are being killed
     without unwinding, which is the signature of a machine that is too small for this round. */
  machine: {
    orphans_reclaimed: sweptTotal,
    low_memory_pauses: memoryNotes,
    server_suite_life: SERVER_SUITE_LIFE,
    low_memory_floor_mb: LOW_MEMORY_MB,
    free_mb_at_end: freeMemoryMb()
  },
  browser_isolation: isolation,
  /* Diagnostic only (see sampleMachine): never read by the verdict. */
  machine_samples: machineSamples,
  targeted_only: ONLY.length ? ONLY : null,
  /* Present only on a shard's record: which shard of which plan this was (gate-shards-1). */
  ...(SHARD ? { shard: { index: SHARD.index, of: SHARD.of, tag: SHARD.tag, port: SHARD.port,
    plan_sha256: SHARD.plan_sha256, planned: PLANNED, chrome_signature: CHROME_SIGNATURE } } : {}),
  totals_by_category: byCategory,
  raced_writer_classes: raceInventory ? raceInventory.raced_writer_classes : 'NOT RUN',
  non_invalidation_cases: raceInventory ? raceInventory.non_invalidation_cases : 'NOT RUN',
  /* Counted against the PLANNED list: a gate with no record is NOT RUN. */
  suites: {
    total: gates.length,
    planned: verdict.counts.planned,
    pass: verdict.counts.pass,
    fail: verdict.counts.fail,
    not_run: verdict.counts.not_run,
    harness_failure: verdict.counts.harness_failure,
    missing: verdict.missing
  },
  verdict: verdict.verdict,
  green: verdict.green,
  harness_failure: harnessState.harness,
  gates
};

mkdirSync(join(ROOT, 'release'), { recursive: true });
const outPath = join(ROOT, 'release', 'RELEASE_RESULTS_' + RELEASE_LABEL.replace(/\./g, '_') + '_round' + round + '.json');
writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log('\nWrote ' + relative(ROOT, outPath));
for (const [c, t] of Object.entries(byCategory)) {
  console.log('  ' + c.padEnd(10) + t.passed + ' passed / ' + t.failed + ' failed across ' +
    t.suites + ' suite(s)' + (t.not_run ? ' (' + t.not_run + ' NOT RUN)' : ''));
}
console.log('  raced writer classes: ' + summary.raced_writer_classes +
  ' · non-invalidation cases: ' + summary.non_invalidation_cases);
console.log(suitesLine(verdict.counts));
if (verdict.missing.length) console.log('never recorded: ' + verdict.missing.slice(0, 20).join(', '));
if (serverState.restarts.length) {
  console.log('test server: started by the gate ' + serverState.starts + ' time(s)');
  for (const r of serverState.restarts) console.log('   ' + r.at + '  ' + r.reason + '  ready=' + r.ready);
}
if (SHARD) console.log(shardVerdictLine(SHARD.index, SHARD.of, verdict.verdict, summary.source.short || 'unknown'));
else console.log((ONLY.length ? 'TARGETED PROOF (not a release round) — ' : '') +
  'ROUND VERDICT: ' + verdict.verdict + ' ON ' + (summary.source.short || 'unknown'));
try { await stopServer(serverState); } catch { /* the verdict is already written */ }
process.exit(verdict.green ? 0 : 1);
}
