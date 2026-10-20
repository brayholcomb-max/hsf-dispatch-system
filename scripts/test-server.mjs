/* THE ONE CONTROLLED TEST SERVER.
 *
 * WHY THIS EXISTS — the defect, exactly.
 *
 * `wrangler pages dev` treats a dropped proxy connection as a fatal error.
 * When an HTTP client abandons a request that is still in flight — which
 * happens every time a suite process exits with a fetch still open, whether
 * from an uncaught exception, an unhandled rejection or a plain process.exit —
 * the ProxyWorker's loopback fetch rejects with:
 *
 *     Error inside ProxyWorker
 *       cause: { message: 'Network connection lost.' }
 *
 * ProxyController.onProxyWorkerMessage escalates that through emitErrorEvent,
 * and wrangler's top-level handler treats ANY controller error as unrecoverable
 * and exits the whole dev server. The console shows an ERROR banner with an
 * empty message, which is why this was invisible for so long.
 *
 * Six occurrences in the wrangler logs between 2026-08-29 and 2026-09-01, all
 * with that identical cause. It is not memory, not the file watcher, not a port
 * collision, and not slow tests.
 *
 * NOT FIXED BY UPGRADING. wrangler 4.128.0 — the current release — contains the
 * byte-identical escalation:
 *     this.emitErrorEvent("Error inside ProxyWorker", message.error);
 * so a version bump would move the crash, not remove it. The pinned 4.121.0
 * stays.
 *
 * WHAT THE RELEASE GATE NEEDS INSTEAD: a server whose death is survivable and
 * VISIBLE. One suite crashing must cost one suite, not the other ninety-four,
 * and the artifact must say a restart happened.
 *
 * Readiness is a 200 from /api/health, never a sleep. A restart reuses the same
 * local D1 directory, so fixture data written before a restart is still there
 * afterwards — the database is a file, not server state.
 */

import { spawn, execSync } from 'node:child_process';
import { openSync, mkdirSync, existsSync, statSync, renameSync, readdirSync, unlinkSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PORT = Number(process.env.HSF_TEST_PORT || 8788);
/* THE DEV SERVER'S WRANGLER, AND ONLY THE DEV SERVER'S (RI1-FINAL, 2026-09-24).
 *
 * CI's dev server kept exiting mid-suite with an empty "✘ [ERROR]"; wrangler's own debug log says
 * "Error inside ProxyWorker … Network connection lost." — cloudflare/workers-sdk#14641, a race in
 * the local proxy's 5-second keep-alive that is still open upstream. It lives entirely in
 * `wrangler pages dev`; production never runs that proxy.
 *
 * MEASURED, NOT HOPED (CI run 36050043742, 8 suites x 3 on a fresh database per repetition):
 * 4.121.0 lost the server in operator-capacity 3 times out of 3 and every suite after it went
 * unrun; 4.138.0 had 0 ProxyWorker errors in 49 wrangler logs, operator-capacity 89/0 and
 * operator-repair 35/0 every time. So the TEST dev server runs 4.138.0.
 *
 * This is the test server only. deploy-to-cloudflare.sh and the gate's `pages functions build`
 * check pin their own wrangler, so what ships is built exactly as before. HSF_TEST_WRANGLER
 * overrides it for an experiment; only an exact x.y.z is accepted: this string reaches a command
 * line. */
const TEST_WRANGLER = /^\d+\.\d+\.\d+$/.test(process.env.HSF_TEST_WRANGLER || '')
  ? process.env.HSF_TEST_WRANGLER : '4.138.0';
const WRANGLER = 'wrangler@' + TEST_WRANGLER;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A 200 from /api/health. Anything else — including a listening socket that
 *  never answers — is down. */
/* IS THE SERVER GENUINELY GONE, OR JUST BUSY? (5.0H.66)
 *
 * A SINGLE SLOW HEALTH CHECK IS NOT DEATH, and treating it as one is how the
 * harness broke its own runs. `isUp` probes with a four-second timeout; during a
 * heavy browser suite — dozens of asset requests, a wrangler process appending
 * to a log file half a million lines long — one probe can exceed that while the
 * server is perfectly alive. The gate then declared it dead, KILLED THE HEALTHY
 * SERVER, restarted it, and the suite that was mid-request failed.
 *
 * The symptom was identical to the 5.0H.65 browser leak and had a different
 * cause: suites failing in long rounds, passing alone, with memory fully
 * recovered afterwards and not a single crash in the server's own log.
 *
 * THE FIX IS ACCURACY, NOT LENIENCE. Raising the timeout until the problem goes
 * away would be exactly the thing the release policy forbids. Instead:
 *
 *   - if the process we started has EXITED, it is dead, immediately, no retry;
 *   - if it is still running, a failed probe is retried a few times before we
 *     are willing to say it died.
 *
 * A genuinely dead server is still caught at once. A genuinely wedged one still
 * fails, after three probes rather than one. What no longer happens is a busy
 * server being executed for being busy. */
export async function confirmDown(state, port = PORT, { probes = 3, gapMs = 1500 } = {}) {
  /* THE STRONGEST SIGNAL, AND IT IS FREE. A child we spawned that has exited
     carries an exit code; nothing about load can fake that. */
  const child = state && state.child;
  if (child && !state.adopted && child.exitCode !== null) {
    return { down: true, why: 'PROCESS_EXITED', exit_code: child.exitCode };
  }
  for (let i = 0; i < probes; i++) {
    if (await isUp(port)) return { down: false, why: 'ANSWERED', probe: i + 1 };
    if (i < probes - 1) await new Promise((r) => setTimeout(r, gapMs));
  }
  return { down: true, why: child && !state.adopted && child.exitCode === null
    ? 'RUNNING_BUT_UNRESPONSIVE' : 'NO_ANSWER', probes };
}

export async function isUp(port = PORT, timeoutMs = 4000) {
  try {
    const res = await fetch('http://127.0.0.1:' + port + '/api/health',
      { signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 200) return false;
    /* HEALTHY MEANS THE WORKER ANSWERED, not that a socket accepted.
       A freshly restarted wrangler serves a bare 503 for a moment after it
       prints "Ready on", and it does not log those requests. A suite starting
       in that window sees its first few calls fail with no fixture created and
       no explanation — which is exactly how two browser suites failed in gate
       round 2 while the identical round 1 was clean. The body has to be the
       app's own JSON before this says yes. */
    const body = await res.json().catch(() => null);
    return !!(body && body.ok === true && body.d1_bound === true);
  } catch { return false; }
}

/**
 * Wait until the server is ready, and STAY ready.
 *
 * One good answer is not enough during a restart: the proxy can answer once and
 * then drop the next three requests while the worker finishes booting. Two
 * consecutive good answers a moment apart is the cheapest test that the server
 * is actually serving rather than momentarily reachable.
 */
export async function waitReady(port = PORT, budgetMs = 90000) {
  const deadline = Date.now() + budgetMs;
  let consecutive = 0;
  while (Date.now() < deadline) {
    if (await isUp(port)) {
      consecutive += 1;
      if (consecutive >= 2) return true;
      await sleep(400);
      continue;
    }
    consecutive = 0;
    await sleep(500);
  }
  return false;
}

function portHolders(port) {
  try {
    return execSync('lsof -ti tcp:' + port + ' -sTCP:LISTEN', { encoding: 'utf8' })
      .trim().split('\n').filter(Boolean).map(Number);
  } catch { return []; }
}

/** Free the port and wait for the socket to actually close. */
export async function freePort(port = PORT, budgetMs = 20000) {
  const deadline = Date.now() + budgetMs;
  /* lsof names the workerd child that holds the socket. Killing only the child
     leaves the wrangler parent alive to respawn it, so the port never frees —
     a capture once hung at startup behind exactly that. Name the parent too. */
  try { execSync('pkill -f "pages dev --port ' + port + '"', { stdio: 'ignore' }); } catch { /* none */ }
  for (const pid of portHolders(port)) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  while (Date.now() < deadline) {
    if (!portHolders(port).length) return true;
    await sleep(300);
  }
  for (const pid of portHolders(port)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  await sleep(500);
  return !portHolders(port).length;
}

/**
 * Bring a server up on `port`.
 *
 * If one is already answering, it is ADOPTED: the caller supervises it but does
 * not own it, and will not shut it down at the end. That keeps the everyday
 * "server in another terminal" workflow working while still making the gate
 * deterministic — an adopted server that dies is replaced by one we own.
 */
/* EVERY SERVER OF THE ROUND IS KEPT (release-e, 2026-10-20). Only the newest six used to be kept, so the log
   of the server that served a failing suite early in a round (three official rounds lost the same POST to
   "Network connection lost") had been deleted by the time anyone looked. Now nothing from the last
   ROUND_LOG_HOURS is deleted (a round, even two, is well inside it), and a name that already exists gets a
   suffix rather than being overwritten. Older logs are pruned so the folder stays bounded. */
export const ROUND_LOG_HOURS = 12;
export function setAsidePreviousLog(dir, logPath, base, { now = Date.now() } = {}) {
  if (!(existsSync(logPath) && statSync(logPath).size > 0)) return null;
  const stamp = new Date(statSync(logPath).mtimeMs).toISOString().replace(/[:.]/g, '-');
  let target = logPath.replace(/\.log$/, '') + '.' + stamp + '.log';
  for (let n = 2; existsSync(target) && n < 1000; n++) target = logPath.replace(/\.log$/, '') + '.' + stamp + '-' + n + '.log';
  renameSync(logPath, target);
  const cutoff = now - ROUND_LOG_HOURS * 3600000;
  for (const f of readdirSync(dir)) {
    if (!(f.startsWith(base + '.') && f.endsWith('.log')) || join(dir, f) === logPath) continue;
    try { if (statSync(join(dir, f)).mtimeMs < cutoff) unlinkSync(join(dir, f)); } catch { /* already gone */ }
  }
  return target;
}

export async function ensureServer(state = { child: null, adopted: false, restarts: [], starts: 0 },
                                   port = PORT, reason = 'initial', opts = {}) {
  if (await isUp(port)) {
    if (!state.child) state.adopted = true;
    return state;
  }
  await freePort(port);
  mkdirSync(join(ROOT, 'release'), { recursive: true });
  const logPath = join(ROOT, 'release', opts.logName || 'test-server.log');
  /* A FRESH LOG PER SERVER, NOT A GROWING ONE (5.0H.66).
   *
   * Opened 'a', this file reached 553,000 lines across a day of gate rounds —
   * every asset request of every browser suite ever run, appended for ever.
   * wrangler writes a line per request synchronously, so the file itself became
   * part of why a health check could time out, and the log of the round that
   * actually failed was buried under the four before it.
   *
   * 'w' rather than 'a'. Each server writes its own run, and the file is the
   * evidence for THIS one. Anything worth keeping across rounds is in the
   * release artifact, which is written per round and never overwritten. */
  /* BUT THE LOG OF A SERVER THAT DIED IS EVIDENCE (5.0H.81E). Opening 'w' threw
     away the only record of why the previous server stopped: the 81E gate round 2
     lost three servers (NO_ANSWER, process gone) and each restart overwrote the
     log that could have said why. The previous file is set aside with its time,
     and (since release-e) every one from the round is kept: see setAsidePreviousLog. */
  try {
    setAsidePreviousLog(join(ROOT, 'release'), logPath, (opts.logName || 'test-server.log').replace(/\.log$/, ''));
  } catch { /* keeping a log must never stop a server starting */ }
  const fd = openSync(logPath, 'w');
  /* A DISPOSABLE DATABASE, when the caller wants one (5.0H.49B, Part 2).
   *
   * The visual matrix needs this and nothing else does. A shared local database
   * accumulates every fixture every suite has ever written, which is how a QA
   * screenshot came to be certified with a TODAY badge reading 325 — a number
   * that is correct about the database and meaningless about the state being
   * photographed. Expected counts are part of scenario truth, and they can only
   * be asserted against a database that starts empty. */
  const args = ['--yes', WRANGLER, 'pages', 'dev', '--port', String(port)];
  /* A second server on another port must not fight the first for the inspector port. */
  if (port !== 8788) args.push('--inspector-port', String(port + 1000));
  if (opts.persistTo) args.push('--persist-to', opts.persistTo);
  /* PER-PROCESS BINDINGS, so a credential can be handed to ONE server without
     landing in .dev.vars where every suite would inherit it. The visual matrix
     needs the road-data key to photograph a real route; the release gate, which
     plans hundreds of synthetic days, must never have it — that would be real
     Google billing for fake customers. Values are never logged here. */
  /* OPERATOR NAME ENROLLMENT IN THE TEST WORLD (5.0H.117). Production leaves HSF_OPERATOR_NAME_ENROLL
     unset, which is ON (owner decision 2026-10-08: tap your name and you are in). About seventy older
     browser suites enrol their Operator with the owner secret and a PIN, which is the path the app
     shows only while name enrolment is off, so the test server runs it OFF and a suite that tests the
     name screen asks for ON per request with X-HSF-Test-Name-Enroll (honoured only under
     HSF_TEST_CONTROLS). HSF_TEST_NAME_ENROLL=ON leaves the variable unset, the production shape. */
  const nameEnroll = process.env.HSF_TEST_NAME_ENROLL === 'ON' ? '' : 'OFF';
  const bindingsIn = { HSF_OPERATOR_NAME_ENROLL: nameEnroll, ...(opts.bindings || {}) };
  for (const [k, v] of Object.entries(bindingsIn)) {
    if (v === undefined || v === null || v === '') continue;
    args.push('--binding', k + '=' + v);
  }
  const child = spawn('npx', args,
    { cwd: ROOT, stdio: ['ignore', fd, fd], detached: true });
  child.unref();
  /* WHO STARTED IT, ON RECORD (gate-fixture-reliability, 2026-09-30). The server is detached into
     its own process group so a suite's death cannot take it down — which also means nothing
     reaps it when the round that started it ends. When the round asks (gate-round.sh exports
     HSF_ROUND_SERVER_PIDS), the group id is appended there, and the round's exit trap stops
     exactly these groups and nothing else. Recording must never stop a server starting. */
  if (process.env.HSF_ROUND_SERVER_PIDS && child.pid) {
    try { appendFileSync(process.env.HSF_ROUND_SERVER_PIDS, child.pid + '\n'); } catch { /* evidence only */ }
  }
  state.child = child;
  state.adopted = false;
  state.starts += 1;
  const ready = await waitReady(port);
  state.restarts.push({ at: new Date().toISOString(), reason, ready, pid: child.pid });
  if (!ready) throw new Error('test server never became ready on port ' + port +
    ' — see release/test-server.log');
  return state;
}

/** Only ever stops a server this process started. */
export async function stopServer(state) {
  if (!state || !state.child || state.adopted) return false;
  try { process.kill(-state.child.pid, 'SIGTERM'); } catch { /* already gone */ }
  await sleep(600);
  try { process.kill(-state.child.pid, 'SIGKILL'); } catch { /* already gone */ }
  return true;
}
