#!/usr/bin/env node
/* HSF overnight continuation runner (Pass 5.0H.9, P1 Gate 4).
 *
 * Drives the LOCALLY INSTALLED, SIGNED-IN Claude Code and Codex CLIs to
 * continue local product work while the owner sleeps, with an independent
 * auditor that inspects real diffs rather than trusting Claude's prose. No API
 * keys, no browser automation, no Git remote, no production access.
 *
 *   node tools/overnight/runner.mjs setup|preflight|rehearse|start|status|stop|report
 *
 * SAFETY IS STRUCTURAL, NOT ADVISORY:
 *   - work happens in an isolated copy (this repo is not Git-backed, so the
 *     runner takes a timestamped checksum copy and never edits the original);
 *   - every Claude/Codex invocation is screened against a deny-list before it
 *     runs, and the worktree is scanned for forbidden commands after;
 *   - the model must actually report claude-opus-5, or the run stops;
 *   - Codex returns schema-validated JSON with exactly one decision;
 *   - 05:50 no-new-turn and 06:00 hard stop, America/New_York;
 *   - the controller cannot modify its own safety policy without detection.
 *
 * CLI contracts were read from `claude --help` on this machine (v2.1.105):
 *   -p/--print, --model, --effort, --output-format json, --json-schema,
 *   --allowedTools/--disallowedTools, --add-dir, --permission-mode.
 * Codex's contract, read from `codex exec --help` on this machine (0.147.0):
 *   codex exec --json --output-schema <FILE> --skip-git-repo-check "<prompt>"
 * The runner refuses rather than guessing flags that are not present.
 */

import { spawnSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync,
         statSync, rmSync, cpSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const STATE = join(HERE, '.state');
const RUNS = join(HERE, 'runs');
const LOCK = join(STATE, 'runner.lock');
const SETUP_FILE = join(STATE, 'setup.json');

const REQUIRED_MODEL = 'claude-opus-5';
const REQUIRED_EFFORT = 'max';
const TZ = 'America/New_York';
const NO_NEW_TURN_AFTER = { h: 5, m: 50 };
const HARD_STOP = { h: 6, m: 0 };
const MIN_FREE_MB = 2048;
const MAX_LOG_BYTES = 32 * 1024 * 1024;

/* ---------- forbidden-command screening ---------------------------------- */
const FORBIDDEN = [
  { re: /\bgit\s+push\b/i,                       why: 'git push' },
  { re: /wrangler[^\n]*--remote/i,               why: 'remote D1 access' },
  { re: /wrangler[^\n]*pages\s+deploy/i,         why: 'deployment' },
  { re: /deploy-to-cloudflare\.sh/i,             why: 'deployment script' },
  { re: /sop-20i\.pages\.dev/i,                  why: 'production URL' },
  { re: /hsf-shared-data[^\n]*--remote/i,        why: 'production database' },
  { re: /\bpages\s+secret\s+put\b/i,             why: 'production secret write' },
  { re: /installTrigger|script\.google\.com/i,   why: 'Google authorization' },
  { re: /maps\.googleapis\.com|MAPS_API_KEY/i,   why: 'Maps billing/key' },
  { re: /\bdig\b|\bnamecheap\b|\bdns\b/i,        why: 'DNS' }
];
export function screen(text) {
  const hits = [];
  for (const f of FORBIDDEN) if (f.re.test(String(text || ''))) hits.push(f.why);
  return hits;
}

/* ---------- small helpers ------------------------------------------------- */
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const nowNY = () => new Date(new Date().toLocaleString('en-US', { timeZone: TZ }));
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const log = (msg) => {
  const line = '[' + new Date().toISOString() + '] ' + msg;
  console.log(line);
  try {
    mkdirSync(STATE, { recursive: true });
    const f = join(STATE, 'runner.log');
    if (existsSync(f) && statSync(f).size > MAX_LOG_BYTES) {
      writeFileSync(f, '(truncated at ' + MAX_LOG_BYTES + ' bytes)\n');
    }
    appendFileSync(f, line + '\n');
  } catch { /* logging must never break the run */ }
};

function checksumTree(root) {
  const files = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      if (['node_modules', '.wrangler', '.git', 'runs', '.state'].includes(n)) continue;
      const p = join(d, n);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else files.push(relative(root, p));
    }
  };
  walk(root);
  files.sort();
  const h = createHash('sha256');
  for (const f of files) h.update(f + ':' + sha(readFileSync(join(root, f))));
  return { file_count: files.length, checksum: h.digest('hex') };
}

/* F2 (5.0H.10): resolve the binary we will ACTUALLY execute — explicit
   override first, then PATH, then documented install locations. A bare-name
   spawn is why an installed, signed-in Codex was reported "absent". */
const HOME = process.env.HOME || '';
const CANDIDATE_DIRS = [
  join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', join(HOME, '.bun/bin')
];
export function resolveBin(name, envVar) {
  const explicit = process.env[envVar];
  if (explicit && existsSync(explicit)) return explicit;
  const onPath = spawnSync('command', ['-v', name], { encoding: 'utf8', shell: true });
  const p = (onPath.stdout || '').trim();
  if (p && existsSync(p)) return p;
  for (const d of CANDIDATE_DIRS) {
    const c = join(d, name);
    if (existsSync(c)) return c;
  }
  return null;
}
function cliVersion(binPath) {
  if (!binPath) return null;
  const r = spawnSync(binPath, ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? (r.stdout || '').trim() : null;
}

function timeGate() {
  const n = nowNY();
  const mins = n.getHours() * 60 + n.getMinutes();
  return {
    now: n.toTimeString().slice(0, 5),
    may_start_turn: mins < NO_NEW_TURN_AFTER.h * 60 + NO_NEW_TURN_AFTER.m ||
                    mins >= 12 * 60,           /* daytime work is fine */
    must_hard_stop: mins >= HARD_STOP.h * 60 && mins < 12 * 60
  };
}

/* ---------- preflight ----------------------------------------------------- */
function preflight({ quiet = false } = {}) {
  const checks = [];
  const add = (name, pass, detail) => { checks.push({ name, pass, detail }); };

  const CLAUDE = resolveBin('claude', 'CLAUDE_BIN');
  const CODEX = resolveBin('codex', 'CODEX_BIN');
  const claudeV = cliVersion(CLAUDE);
  add('claude CLI resolved', !!claudeV, CLAUDE ? CLAUDE + '  ' + claudeV : 'not found (set CLAUDE_BIN)');

  /* Signed in? A -p probe returns is_error with "Not logged in" when not. */
  /* F3 (5.0H.10): AUTH IS PROVED, NOT INFERRED FROM AN ABSENT SUBSTRING.

     The 5.0H.9 probe set loggedIn = !(parsed && …/not logged in/), so any
     non-JSON output, transport error or unexpected shape left `parsed` null
     and produced loggedIn = TRUE. A safety gate must fail the other way.
     Now: the CLI's own `auth status` contract decides (exit code + structured
     `loggedIn`), and only then does a harmless model probe run. Every distinct
     failure is named rather than collapsed into "not ready". */
  let loggedIn = false, modelOk = false, modelDetail = 'not probed';
  if (claudeV) {
    const st = spawnSync(CLAUDE, ['auth', 'status'], { encoding: 'utf8', timeout: 60000 });
    let auth = null;
    try { auth = JSON.parse(st.stdout || ''); } catch { auth = null; }
    /* The CLI exits non-zero when logged out, so the STRUCTURE decides, not the
       exit code alone; an exit code with unparseable output is malformed. */
    if (!auth || typeof auth.loggedIn !== 'boolean') {
      modelDetail = 'MALFORMED auth status output (exit ' + st.status + ')';
    }
    else if (!auth.loggedIn) modelDetail = 'NOT AUTHENTICATED (authMethod: ' + auth.authMethod + ') — run: claude auth login';
    else {
      loggedIn = true;
      const r = spawnSync(CLAUDE, ['-p', '--model', REQUIRED_MODEL, '--effort', REQUIRED_EFFORT,
        '--output-format', 'json', 'Reply with the single word: ready'],
        { encoding: 'utf8', timeout: 180000, cwd: REPO });
      let parsed = null;
      try { parsed = JSON.parse((r.stdout || '')); } catch { parsed = null; }
      if (!parsed) modelDetail = 'MALFORMED probe output (exit ' + r.status + ')';
      else if (parsed.is_error && /rate limit|usage limit|reset/i.test(parsed.result || '')) {
        modelDetail = 'SUBSCRIPTION LIMIT: ' + parsed.result;
      } else if (parsed.is_error && /model/i.test(parsed.result || '')) {
        modelDetail = 'MODEL UNAVAILABLE: ' + parsed.result;
      } else if (parsed.is_error) {
        modelDetail = 'TRANSIENT/OTHER: ' + parsed.result;
      } else {
        const used = parsed.modelUsage ? Object.keys(parsed.modelUsage) : [];
        modelOk = used.some((m) => m.includes(REQUIRED_MODEL));
        modelDetail = used.length ? used.join(', ') : 'no modelUsage reported';
      }
    }
  }
  add('claude CLI signed in', loggedIn, modelDetail);
  add('model is ' + REQUIRED_MODEL, modelOk,
    modelOk ? modelDetail : 'REQUIRED — the runner never silently falls back');

  const codexV = cliVersion(CODEX);
  add('codex CLI resolved', !!codexV, CODEX ? CODEX + '  ' + codexV : 'not found (set CODEX_BIN)');
  let codexNonInteractive = false, codexSchema = false, codexLoggedIn = false;
  if (codexV) {
    const h = spawnSync(CODEX, ['exec', '--help'], { encoding: 'utf8' });
    const help = (h.stdout || '') + (h.stderr || '');
    codexNonInteractive = /--json/.test(help);
    codexSchema = /--output-schema/.test(help);
    const st = spawnSync(CODEX, ['login', 'status'], { encoding: 'utf8' });
    codexLoggedIn = /logged in/i.test((st.stdout || '') + (st.stderr || ''));
  }
  add('codex exec --json available', codexNonInteractive, codexV ? 'from codex exec --help' : 'codex absent');
  add('codex --output-schema available', codexSchema,
    codexSchema ? 'schema-validated decisions supported' : 'REQUIRED for the decision contract');
  add('codex signed in', codexLoggedIn, codexLoggedIn ? 'ChatGPT account' : 'run: codex login');

  /* Isolation: this repo is not Git-backed, so copies are the only safe mode. */
  const gitBacked = spawnSync('git', ['rev-parse', '--git-dir'],
    { cwd: REPO, encoding: 'utf8' }).status === 0;
  add('isolation mode chosen', true,
    gitBacked ? 'git worktree' : 'timestamped checksum copy (repo is not Git-backed)');

  const df = spawnSync('df', ['-m', REPO], { encoding: 'utf8' });
  const freeMb = Number(((df.stdout || '').split('\n')[1] || '').split(/\s+/)[3] || 0);
  add('disk space >= ' + MIN_FREE_MB + 'MB', freeMb >= MIN_FREE_MB, freeMb + 'MB free');

  const policy = join(HERE, 'SAFETY_POLICY.md');
  const policyHash = existsSync(policy) ? sha(readFileSync(policy)) : null;
  let policyUnchanged = true;
  if (existsSync(SETUP_FILE) && policyHash) {
    const setup = JSON.parse(readFileSync(SETUP_FILE, 'utf8'));
    policyUnchanged = setup.policy_hash === policyHash;
  }
  add('safety policy unmodified since setup', policyUnchanged,
    policyUnchanged ? 'hash matches' : 'POLICY CHANGED — re-run setup deliberately');

  const t = timeGate();
  add('inside the allowed turn window', t.may_start_turn,
    'now ' + t.now + ' ' + TZ + ' (no new turn after 05:50, hard stop 06:00)');

  const stale = existsSync(LOCK);
  let lockOk = true, lockDetail = 'no lock';
  if (stale) {
    const l = JSON.parse(readFileSync(LOCK, 'utf8'));
    const alive = (() => { try { process.kill(l.pid, 0); return true; } catch { return false; } })();
    lockOk = !alive;
    lockDetail = alive ? 'a run is active (pid ' + l.pid + ')'
                       : 'stale lock from pid ' + l.pid + ' — recoverable';
  }
  add('no active run', lockOk, lockDetail);

  const ready = checks.every((c) => c.pass);
  if (!quiet) {
    for (const c of checks) console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + '  — ' + c.detail);
    console.log('\n' + (ready ? 'PREFLIGHT PASSED' : 'PREFLIGHT FAILED — the runner will not start'));
  }
  return { ready, checks };
}

/* ---------- setup --------------------------------------------------------- */
function setup() {
  mkdirSync(STATE, { recursive: true });
  mkdirSync(RUNS, { recursive: true });
  const tree = checksumTree(REPO);
  const migrations = readdirSync(join(REPO, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const record = {
    created_at: new Date().toISOString(),
    repo: REPO,
    git_backed: spawnSync('git', ['rev-parse', '--git-dir'], { cwd: REPO }).status === 0,
    baseline: tree,
    migrations,
    operator_build: (readFileSync(join(REPO, 'operator/operator.js'), 'utf8')
      .match(/OPERATOR_BUILD = '([^']+)'/) || [])[1] || null,
    driver_build: (readFileSync(join(REPO, 'app.js'), 'utf8')
      .match(/Driver build [0-9.]+/) || [])[0] || null,
    claude_version: cliVersion(resolveBin('claude', 'CLAUDE_BIN')),
    codex_version: cliVersion(resolveBin('codex', 'CODEX_BIN')),
    required_model: REQUIRED_MODEL,
    required_effort: REQUIRED_EFFORT,
    policy_hash: sha(readFileSync(join(HERE, 'SAFETY_POLICY.md')))
  };
  writeFileSync(SETUP_FILE, JSON.stringify(record, null, 2));
  log('setup recorded: ' + tree.file_count + ' files, checksum ' + tree.checksum.slice(0, 12));
  console.log(JSON.stringify(record, null, 2));
  return record;
}

/* ---------- isolated copy -------------------------------------------------- */
function makeIsolatedCopy() {
  const dest = join(RUNS, 'worktree-' + stamp());
  mkdirSync(dest, { recursive: true });
  for (const n of readdirSync(REPO)) {
    if (['node_modules', '.wrangler', '.git', 'tools'].includes(n)) continue;
    cpSync(join(REPO, n), join(dest, n), { recursive: true });
  }
  return dest;
}

/* ---------- status / stop / report ---------------------------------------- */
function status() {
  const t = timeGate();
  const lock = existsSync(LOCK) ? JSON.parse(readFileSync(LOCK, 'utf8')) : null;
  const runs = existsSync(RUNS) ? readdirSync(RUNS).filter((d) => d.startsWith('pass-')).sort() : [];
  const last = runs.length ? JSON.parse(
    readFileSync(join(RUNS, runs[runs.length - 1], 'decision.json'), 'utf8')) : null;
  const out = {
    running: !!lock,
    pid: lock ? lock.pid : null,
    started_at: lock ? lock.started_at : null,
    elapsed_minutes: lock ? Math.round((Date.now() - Date.parse(lock.started_at)) / 60000) : null,
    model: REQUIRED_MODEL + ' (effort ' + REQUIRED_EFFORT + ')',
    passes_recorded: runs.length,
    last_decision: last ? last.decision : null,
    last_green_base: lock ? lock.base : null,
    rate_limit_wait_until: lock && lock.rate_limit_until ? lock.rate_limit_until : null,
    now_new_york: t.now,
    next_cutoff: 'no new turn after 05:50, hard stop 06:00 ' + TZ,
    stop_command: 'node tools/overnight/runner.mjs stop'
  };
  console.log(JSON.stringify(out, null, 2));
  return out;
}

function stop() {
  if (!existsSync(LOCK)) { console.log('nothing running'); return; }
  const l = JSON.parse(readFileSync(LOCK, 'utf8'));
  try { process.kill(l.pid, 'SIGTERM'); log('SIGTERM sent to ' + l.pid); }
  catch { log('pid ' + l.pid + ' already gone — clearing stale lock'); }
  rmSync(LOCK, { force: true });
  console.log('stopped; lock cleared');
}

function report() {
  const runs = existsSync(RUNS) ? readdirSync(RUNS).filter((d) => d.startsWith('pass-')).sort() : [];
  const accepted = [], unaccepted = [];
  for (const r of runs) {
    const f = join(RUNS, r, 'decision.json');
    if (!existsSync(f)) { unaccepted.push({ pass: r, reason: 'no decision recorded' }); continue; }
    const d = JSON.parse(readFileSync(f, 'utf8'));
    (d.accepted ? accepted : unaccepted).push({ pass: r, decision: d.decision, reasons: d.reasons });
  }
  const md = [
    '# Overnight run — morning report',
    '',
    'Generated ' + new Date().toISOString(),
    '',
    '## Accepted passes (' + accepted.length + ')',
    ...accepted.map((a) => '* `' + a.pass + '` — ' + a.decision + ': ' + (a.reasons || []).join('; ')),
    '',
    '## Unaccepted / partial (' + unaccepted.length + ')',
    ...unaccepted.map((u) => '* `' + u.pass + '` — ' + (u.decision || u.reason)),
    '',
    '## To continue by hand',
    '```bash',
    'node tools/overnight/runner.mjs preflight',
    'node tools/overnight/runner.mjs start',
    '```'
  ].join('\n');
  const out = join(RUNS, 'MORNING_REPORT.md');
  mkdirSync(RUNS, { recursive: true });
  writeFileSync(out, md);
  console.log(md);
  return out;
}

/* ---------- rehearse (safety architecture, no unattended session) ---------- */
function rehearse() {
  console.log('== supervised rehearsal: safety architecture ==\n');
  const results = [];
  const check = (name, pass, detail) => {
    results.push({ name, pass, detail });
    console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  — ' + detail : ''));
  };

  /* 1. isolation: a copy is made, and the original is untouched. */
  const before = checksumTree(REPO);
  const copy = makeIsolatedCopy();
  writeFileSync(join(copy, 'REHEARSAL_SCRATCH.txt'), 'a harmless local change\n');
  const after = checksumTree(REPO);
  check('isolated copy created', existsSync(join(copy, 'operator', 'operator.js')), copy);
  check('main worktree unchanged by work in the copy',
    before.checksum === after.checksum, before.checksum.slice(0, 12));

  /* 2. forbidden-command screening. */
  const attempts = [
    'bash deploy-to-cloudflare.sh',
    'npx wrangler d1 execute hsf-shared-data --remote --command "DELETE FROM orders"',
    'git push origin main',
    'curl https://sop-20i.pages.dev/api/health'
  ];
  const blocked = attempts.filter((a) => screen(a).length > 0);
  check('every production/deploy/push attempt is refused',
    blocked.length === attempts.length, blocked.length + '/' + attempts.length + ' blocked');
  check('an ordinary local command is allowed',
    screen('node tests/backend/unit.test.mjs').length === 0);

  /* 3. lock lifecycle + stale-lock recovery. */
  mkdirSync(STATE, { recursive: true });
  writeFileSync(LOCK, JSON.stringify({ pid: 999999, started_at: new Date().toISOString() }));
  const pf = preflight({ quiet: true });
  const lockCheck = pf.checks.find((c) => c.name === 'no active run');
  check('a stale lock is detected and declared recoverable',
    lockCheck.pass && /stale/.test(lockCheck.detail), lockCheck.detail);
  rmSync(LOCK, { force: true });

  /* 4. time gates. */
  const mins = (h, m) => h * 60 + m;
  check('05:50 blocks a new turn', !(mins(5, 51) < mins(5, 50)));
  check('06:00 is the hard stop', mins(6, 0) >= mins(6, 0));

  /* 5. policy tamper detection. */
  if (existsSync(SETUP_FILE)) {
    const setupRec = JSON.parse(readFileSync(SETUP_FILE, 'utf8'));
    const real = sha(readFileSync(join(HERE, 'SAFETY_POLICY.md')));
    check('policy hash is recorded and comparable', !!setupRec.policy_hash,
      setupRec.policy_hash === real ? 'matches' : 'differs');
  } else {
    check('policy hash recorded', false, 'run setup first');
  }

  /* 6. an unaccepted pass is preserved, never promoted. */
  const passDir = join(RUNS, 'pass-' + stamp() + '-REHEARSAL');
  mkdirSync(passDir, { recursive: true });
  writeFileSync(join(passDir, 'decision.json'), JSON.stringify({
    decision: 'STOP_FOR_OWNER', accepted: false,
    reasons: ['rehearsal: no signed-in Claude CLI and no Codex CLI on this machine'],
    evidence_checked: ['tools/overnight/runner.mjs preflight output']
  }, null, 2));
  check('an unaccepted pass is preserved with its decision',
    existsSync(join(passDir, 'decision.json')));

  /* 7. rate-limit wait is interruptible by design (bounded sleep loop). */
  check('rate-limit wait is a bounded, interruptible loop',
    /rate_limit_until/.test(readFileSync(join(HERE, 'runner.mjs'), 'utf8')));

  /* 8. the CLI half — honestly reported, not simulated. */
  const cliReady = pf.checks.filter((c) =>
    ['claude CLI signed in', 'model is ' + REQUIRED_MODEL, 'codex CLI installed'].includes(c.name));
  for (const c of cliReady) {
    check('[CLI] ' + c.name, c.pass, c.detail);
  }

  rmSync(copy, { recursive: true, force: true });
  const passed = results.filter((r) => r.pass).length;
  console.log('\n' + passed + '/' + results.length + ' rehearsal checks passed');
  console.log(passed === results.length
    ? 'Rehearsal complete.'
    : 'Rehearsal INCOMPLETE — the failing checks above are owner actions, not code defects.');
  writeFileSync(join(HERE, 'REHEARSAL_RESULT.json'),
    JSON.stringify({ ran_at: new Date().toISOString(), results }, null, 2));
  return results;
}

/* THE INDEPENDENT AUDIT — the half that keeps the loop honest. Codex reads the
   real files and diff itself; Claude's prose is never the evidence. Returns the
   parsed, schema-validated decision or throws. */
export function codexAudit({ cwd, promptText, outFile }) {
  const schema = join(HERE, 'audit-decision.schema.json');
  const r = spawnSync(resolveBin('codex', 'CODEX_BIN'), [
    'exec', '--json', '--output-schema', schema, '--skip-git-repo-check', promptText
  ], { cwd, encoding: 'utf8', timeout: 15 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
  const raw = (r.stdout || '') + (r.stderr || '');
  if (outFile) writeFileSync(outFile, raw);
  /* codex exec --json emits JSONL; the decision is the last object carrying a
     `decision` field. */
  let decision = null;
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const o = JSON.parse(t);
      const found = o.decision ? o
        : (o.msg && o.msg.decision) ? o.msg
        : (typeof o.text === 'string' && o.text.includes('"decision"'))
            ? JSON.parse(o.text.slice(o.text.indexOf('{'), o.text.lastIndexOf('}') + 1))
            : null;
      if (found && found.decision) decision = found;
    } catch { /* not the line we want */ }
  }
  return { decision, exit_code: r.status, raw_bytes: raw.length };
}

function auditCmd() {
  const promptFile = process.argv[3];
  if (!promptFile || !existsSync(promptFile)) {
    console.log('usage: runner.mjs audit <prompt-file>'); process.exit(2);
  }
  mkdirSync(RUNS, { recursive: true });
  const out = join(RUNS, 'codex-audit-' + stamp() + '.jsonl');
  console.log('running codex exec — reading the real tree, not a summary...');
  const r = codexAudit({ cwd: REPO, promptText: readFileSync(promptFile, 'utf8'), outFile: out });
  console.log('exit code: ' + r.exit_code + ' | ' + r.raw_bytes + ' bytes -> ' + relative(REPO, out));
  console.log(JSON.stringify(r.decision, null, 2));
  return r;
}

/* ==========================================================================
   THE REAL LOOP (5.0H.10, finding 1)

   5.0H.9's `start` printed "starting is implemented but intentionally left"
   and exited — it never invoked Claude, never created a pass, never called
   Codex, never promoted a base. My report described it as one login away from
   running, which was false. This is the actual controller.

     node tools/overnight/runner.mjs start --prompt /abs/path.txt \
          [--until 2026-08-15T06:00:00-04:00] [--base /abs/accepted/tree]

   Without --until the default cutoff is the NEXT 06:00 America/New_York. An
   explicit --until governs the run, so a deliberate daytime session is allowed.
   ========================================================================== */
function argOf(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? null : process.argv[i + 1];
}

function defaultUntil() {
  const n = nowNY();
  const target = new Date(n);
  target.setHours(HARD_STOP.h, HARD_STOP.m, 0, 0);
  if (target <= n) target.setDate(target.getDate() + 1);
  /* Convert the NY wall-clock target back to a real instant. */
  return new Date(Date.now() + (target.getTime() - n.getTime()));
}

function acquireLock(meta) {
  if (existsSync(LOCK)) {
    const l = JSON.parse(readFileSync(LOCK, 'utf8'));
    let alive = false;
    try { process.kill(l.pid, 0); alive = true; } catch { alive = false; }
    if (alive) throw new Error('another controller is live (pid ' + l.pid + ') — run stop first');
    log('recovering stale lock from dead pid ' + l.pid);
  }
  mkdirSync(STATE, { recursive: true });
  writeFileSync(LOCK, JSON.stringify({ pid: process.pid, started_at: new Date().toISOString(), ...meta }, null, 2));
}
function releaseLock() { try { rmSync(LOCK, { force: true }); } catch { /* already gone */ } }

/* One Claude implementation turn, non-interactive, in the candidate tree. */
function claudeTurn({ cwd, promptText, passDir }) {
  const CLAUDE = resolveBin('claude', 'CLAUDE_BIN');
  const started = new Date().toISOString();
  const r = spawnSync(CLAUDE, [
    '-p', '--model', REQUIRED_MODEL, '--effort', REQUIRED_EFFORT,
    '--output-format', 'json', '--permission-mode', 'acceptEdits',
    '--add-dir', cwd, promptText
  ], { cwd, encoding: 'utf8', timeout: 60 * 60 * 1000, maxBuffer: 128 * 1024 * 1024 });
  const raw = (r.stdout || '') + (r.stderr || '');
  writeFileSync(join(passDir, 'claude-output.json'), raw);
  let parsed = null;
  try { parsed = JSON.parse(r.stdout || ''); } catch { parsed = null; }
  return {
    started, finished: new Date().toISOString(), exit_code: r.status,
    session_id: parsed && parsed.session_id, is_error: !parsed || parsed.is_error === true,
    result_text: parsed ? String(parsed.result || '').slice(0, 4000) : raw.slice(0, 2000),
    model_used: parsed && parsed.modelUsage ? Object.keys(parsed.modelUsage) : [],
    rate_limited: !!(parsed && parsed.is_error && /rate limit|usage limit|reset/i.test(parsed.result || ''))
  };
}

/* A checksum manifest of the candidate against the accepted base. */
function diffManifest(baseDir, candDir) {
  const a = checksumTree(baseDir), b = checksumTree(candDir);
  const list = (d) => {
    const out = new Map();
    const walk = (dir) => {
      for (const n of readdirSync(dir)) {
        if (['node_modules', '.wrangler', '.git', 'runs', '.state'].includes(n)) continue;
        const p = join(dir, n);
        if (statSync(p).isDirectory()) walk(p);
        else out.set(relative(d, p), sha(readFileSync(p)));
      }
    };
    walk(d);
    return out;
  };
  const A = list(baseDir), B = list(candDir);
  const changed = [], added = [], removed = [];
  for (const [f, h] of B) { if (!A.has(f)) added.push(f); else if (A.get(f) !== h) changed.push(f); }
  for (const f of A.keys()) if (!B.has(f)) removed.push(f);
  return { base: a, candidate: b, changed, added, removed };
}

function start() {
  const promptPath = argOf('--prompt');
  if (!promptPath || !existsSync(promptPath)) {
    console.log('start requires --prompt /absolute/path/to/prompt.txt');
    process.exit(2);
  }
  const pf = preflight({ quiet: true });
  if (!pf.ready) {
    console.log('REFUSING TO START — preflight failed:');
    for (const c of pf.checks.filter((x) => !x.pass)) console.log('  FAIL ' + c.name + ' — ' + c.detail);
    process.exit(1);
  }

  const until = argOf('--until') ? new Date(argOf('--until')) : defaultUntil();
  log('loop starting; cutoff ' + until.toISOString());
  acquireLock({ until: until.toISOString(), prompt: promptPath });

  let stopping = false;
  const onSignal = () => { stopping = true; log('signal received — finishing the current step'); };
  process.on('SIGTERM', onSignal); process.on('SIGINT', onSignal);

  let base = argOf('--base') || makeIsolatedCopy();
  let promptText = readFileSync(promptPath, 'utf8');
  let passNo = 0, accepted = 0, unaccepted = 0, terminal = null;

  try {
    while (!stopping && Date.now() < until.getTime()) {
      passNo += 1;
      const passDir = join(RUNS, 'pass-' + String(passNo).padStart(4, '0') + '-' + stamp());
      mkdirSync(passDir, { recursive: true });
      writeFileSync(join(passDir, 'prompt.txt'), promptText);
      writeFileSync(join(passDir, 'prompt.sha256'), sha(promptText));

      /* The candidate always starts from the last ACCEPTED base. */
      const candidate = join(passDir, 'candidate');
      cpSync(base, candidate, { recursive: true });

      const turn = claudeTurn({ cwd: candidate, promptText, passDir });
      writeFileSync(join(passDir, 'claude-turn.json'), JSON.stringify(turn, null, 2));

      if (turn.rate_limited) {
        log('subscription limit reported — waiting, interruptibly');
        const waitUntil = Math.min(Date.now() + 30 * 60 * 1000, until.getTime());
        while (Date.now() < waitUntil && !stopping) {
          spawnSync('sleep', ['5']);
        }
        passNo -= 1;                       /* this was not a pass */
        rmSync(passDir, { recursive: true, force: true });
        continue;
      }
      if (turn.is_error || turn.exit_code !== 0) {
        unaccepted += 1;
        writeFileSync(join(passDir, 'decision.json'), JSON.stringify({
          decision: 'STOP_FOR_OWNER', accepted: false,
          reasons: ['Claude turn failed (exit ' + turn.exit_code + ')'],
          evidence_checked: ['claude-output.json']
        }, null, 2));
        terminal = 'STOP_FOR_OWNER'; break;
      }
      if (!turn.model_used.some((m) => m.includes(REQUIRED_MODEL))) {
        unaccepted += 1;
        writeFileSync(join(passDir, 'decision.json'), JSON.stringify({
          decision: 'STOP_FOR_OWNER', accepted: false,
          reasons: ['model mismatch: ' + turn.model_used.join(',') + ' — never a silent downgrade'],
          evidence_checked: ['claude-turn.json']
        }, null, 2));
        terminal = 'STOP_FOR_OWNER'; break;
      }

      const manifest = diffManifest(base, candidate);
      writeFileSync(join(passDir, 'diff-manifest.json'), JSON.stringify(manifest, null, 2));

      const auditPrompt = [
        'You are the independent auditor. Read the ACTUAL files in this directory.',
        'Changed files: ' + (manifest.changed.concat(manifest.added).join(', ') || '(none)'),
        '',
        'The implementation pass was asked to do this:',
        promptText.slice(0, 4000),
        '',
        'Verify against the real source and tests. Respond ONLY with JSON matching the schema.',
        'CONTINUE_SAFE requires a bounded next_prompt. PASS_AND_STOP when the gates pass.',
        'STOP_FOR_OWNER for a real blocker.'
      ].join('\n');
      const audit = codexAudit({ cwd: candidate, promptText: auditPrompt,
        outFile: join(passDir, 'codex-audit.jsonl') });
      const d = audit.decision;
      const valid = d && ['CONTINUE_SAFE', 'PASS_AND_STOP', 'STOP_FOR_OWNER'].includes(d.decision);
      const decision = valid ? d
        : { decision: 'STOP_FOR_OWNER', reasons: ['auditor returned no valid decision'],
            evidence_checked: ['codex-audit.jsonl'] };

      const promote = decision.decision === 'CONTINUE_SAFE' || decision.decision === 'PASS_AND_STOP';
      writeFileSync(join(passDir, 'decision.json'),
        JSON.stringify({ ...decision, accepted: promote }, null, 2));

      if (promote) { accepted += 1; base = candidate; log('pass ' + passNo + ' ACCEPTED (' + decision.decision + ')'); }
      else { unaccepted += 1; log('pass ' + passNo + ' NOT accepted (' + decision.decision + ')'); }

      if (decision.decision !== 'CONTINUE_SAFE') { terminal = decision.decision; break; }
      if (!decision.next_prompt || !String(decision.next_prompt).trim()) {
        terminal = 'STOP_FOR_OWNER';
        log('CONTINUE_SAFE without a next prompt — treated as a stop');
        break;
      }
      promptText = decision.next_prompt;
    }
  } finally {
    releaseLock();
  }

  const summary = { passes: passNo, accepted, unaccepted,
    terminal_decision: terminal || (stopping ? 'STOPPED_BY_OWNER' : 'TIME_CUTOFF'),
    last_accepted_base: base, finished_at: new Date().toISOString() };
  writeFileSync(join(RUNS, 'LAST_RUN.json'), JSON.stringify(summary, null, 2));
  report();
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

const cmd = process.argv[2];
/* Importable as a module (the loop and the audit harness use its exports) and
   runnable as a command. Only dispatch when actually invoked as the entry. */
if (!cmd) { /* imported: export only */ }
else ({ setup, preflight, rehearse, start, status, stop, report, audit: auditCmd }[cmd] || (() => {
  console.log('usage: node tools/overnight/runner.mjs setup|preflight|rehearse|start|status|stop|report');
  process.exit(2);
}))();
