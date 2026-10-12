/* TARGETED SUITES, IN THE FOREGROUND, WITH NOTHING LEFT BEHIND (5.0H.85).
 *
 *   node scripts/run-targeted.mjs backend/money-truth browser/day-workspace ...
 *
 * One command owns the whole run: a fresh local database (copied from the
 * migrated template the field UX audit keeps), the dev server on 8788, the dev
 * seed and cutover, deploy/ synced from source, each named suite in turn, and
 * then the server is stopped and the port is proven free before it returns.
 * This is for development only. The release gate stays scripts/gate-two-rounds.sh.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ensureServer, stopServer, isUp, freePort } from './test-server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/* HSF_TEST_PORT lets parallel worktrees each run their own server and database (OS1). The
   default stays 8788, and every suite reads API, so it is pointed at the same port. */
const PORT = Number(process.env.HSF_TEST_PORT || 8788);
if (PORT !== 8788 && !process.env.API) process.env.API = 'http://127.0.0.1:' + PORT;
const suites = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!suites.length) { console.log('usage: node scripts/run-targeted.mjs backend/<name> browser/<name> ...'); process.exit(2); }
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });

const LATEST = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort().pop().replace(/\.sql$/, '');
const TEMPLATE = join(tmpdir(), 'hsf-ux-audit-template-' + LATEST);
const server = { child: null, adopted: false, restarts: [], starts: 0 };
const results = [];
let code = 0;

try {
  /* A clean slate: nothing of ours still listening, a fresh database. */
  await freePort(PORT);
  run('pkill', ['-f', 'pages dev --port ' + PORT]);
  rmSync(join(ROOT, '.wrangler/state/v3/d1'), { recursive: true, force: true });
  if (!existsSync(join(TEMPLATE, 'READY'))) {
    const prep = run('node', ['scripts/field-ux-audit.mjs', '--prepare-only'], { timeout: 560000 });
    if (!existsSync(join(TEMPLATE, 'READY'))) throw new Error('no migrated template: ' + String(prep.stdout + prep.stderr).slice(-400));
  }
  mkdirSync(join(ROOT, '.wrangler/state/v3'), { recursive: true });
  cpSync(join(TEMPLATE, 'v3', 'd1'), join(ROOT, '.wrangler/state/v3/d1'), { recursive: true });
  const list = run('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'migrations', 'list', 'hsf-shared-data', '--local'], { env: { ...process.env, CI: 'true' }, timeout: 120000 });
  if (!/No migrations to apply/.test(list.stdout + list.stderr)) throw new Error('the local database is not fully migrated');

  await ensureServer(server, PORT, 'targeted suites');
  if (!(await isUp(PORT))) throw new Error('the dev server never came up');
  const seed = run('node', ['scripts/dev-seed.mjs'], { timeout: 240000 });
  if (seed.status !== 0) throw new Error('seed failed: ' + String(seed.stdout + seed.stderr).slice(-300));
  const cut = run('node', ['scripts/cutover.mjs', '--apply'], { timeout: 240000 });
  if (cut.status !== 0) throw new Error('cutover failed: ' + String(cut.stdout + cut.stderr).slice(-300));
  const sync = run('bash', ['-c', [
    'mkdir -p deploy/operator',
    'cp index.html styles.css pricing.js app.js sop-data.js precache-manifest.js service-worker.js manifest.webmanifest business-date-client.js _headers deploy/',
    'cp driver-shared.mjs driver-sync.mjs event-queue.mjs driver-location.mjs deploy/',
    'cp privacy.html support.html deploy/',
    'rsync -a --delete assets/ deploy/assets/',
    'cp operator/index.html operator/operator.js operator/operator.css operator/manifest.webmanifest operator/sw.js deploy/operator/'
  ].join(' && ')]);
  if (sync.status !== 0) throw new Error('deploy sync failed');

  for (const s of suites) {
    const [kind, name] = s.split('/');
    const file = kind === 'browser' ? join('tests/browser', name + '.browser.mjs') : join('tests', kind, name + '.test.mjs');
    if (!existsSync(join(ROOT, file))) { results.push({ suite: s, status: 'MISSING' }); code = 1; continue; }
    const t0 = Date.now();
    const r = run('node', [file], { timeout: 900000 });
    const out = (r.stdout || '') + (r.stderr || '');
    /* Every summary format the suites print, read the way the release gate reads
       them: the last PASSED/FAILED line, then "ALL N ... ASSERTIONS PASS",
       "VERIFIED — N", and finally the PASS/FAIL lines themselves. */
    const sums = [...out.matchAll(/^PASSED (\d+)\s+FAILED (\d+)/gm)];
    const last = sums[sums.length - 1];
    let passed = last ? Number(last[1]) : null, failed = last ? Number(last[2]) : null, m2;
    if (passed === null && (m2 = out.match(/ALL (\d+) [A-Z -]*ASSERTIONS PASS/))) { passed = Number(m2[1]); failed = 0; }
    else if (passed === null && (m2 = out.match(/VERIFIED — (\d+)/))) { passed = Number(m2[1]); failed = 0; }
    else if (passed === null) {
      const pl = (out.match(/^PASS /gm) || []).length, fl = (out.match(/^FAIL /gm) || []).length;
      if (pl + fl > 0) { passed = pl; failed = fl; }
    }
    const status = r.status === 0 && failed === 0 && passed > 0 ? 'PASS' : (passed === 0 && failed === 0 ? 'NOT RUN' : 'FAIL');
    if (status !== 'PASS') code = 1;
    const fails = out.split('\n').filter((l) => /^FAIL /.test(l)).slice(0, 8);
    results.push({ suite: s, status, passed, failed, exit: r.status, seconds: Math.round((Date.now() - t0) / 1000), fails });
    writeFileSync('/tmp/hsf-targeted-' + name + '.log', out);
    console.log(status.padEnd(8), s.padEnd(40), passed + '/' + failed, '(' + Math.round((Date.now() - t0) / 1000) + 's)');
    for (const f of fails) console.log('         ' + f.slice(0, 220));
  }
} catch (e) {
  code = 1;
  console.log('TARGETED RUN FAILED:', String((e && e.message) || e).slice(0, 600));
} finally {
  try { await stopServer(server); } catch { /* gone */ }
  await freePort(PORT);
  run('pkill', ['-f', 'pages dev --port ' + PORT]);
  const still = await isUp(PORT);
  console.log('server stopped:', !still);
  if (still) code = 1;
}
process.exit(code);
