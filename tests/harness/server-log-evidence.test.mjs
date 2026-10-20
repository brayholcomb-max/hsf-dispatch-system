/* THE DEV SERVER'S LOGS ARE EVIDENCE FOR THE WHOLE ROUND (release-e, 2026-10-20).
 *
 * Three official rounds lost the same POST of backend/scheduling to wrangler's dev proxy ("Network
 * connection lost"), and each time the log of the server that served it had already been deleted: only the
 * newest six rotated logs were kept. This proves:
 *   1. every rotated log from the round is kept (twenty rotations, twenty files), a same-second rotation
 *      gets a suffix instead of overwriting, and only logs older than ROUND_LOG_HOURS are pruned;
 *   2. a HARNESS_DEV_PROXY_DROP saves the suite's window of the server log into release/ and its tail into
 *      the record (source contract on release-gate.mjs), and both qualification paths copy those files.
 *
 *   node tests/harness/server-log-evidence.test.mjs */
import { mkdtempSync, writeFileSync, readdirSync, utimesSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setAsidePreviousLog, ROUND_LOG_HOURS } from '../../scripts/test-server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };

console.log('\n== 1. every rotated log of the round is kept ==');
{
  const dir = mkdtempSync(join(tmpdir(), 'hsf-logs-'));
  const log = join(dir, 'test-server.log');
  const fixed = new Date('2026-10-20T03:45:07.000Z');
  for (let i = 0; i < 20; i++) {
    writeFileSync(log, 'server ' + i + '\n');
    /* Every one with the SAME mtime: the old naming would have overwritten nineteen of them. */
    utimesSync(log, fixed, fixed);
    setAsidePreviousLog(dir, log, 'test-server', { now: fixed.getTime() + 60000 });
  }
  const kept = readdirSync(dir).filter((f) => f.startsWith('test-server.') && f.endsWith('.log'));
  ok('twenty rotations keep twenty logs (none deleted, none overwritten)', kept.length === 20, kept.length);
  ok('  and each still says which server it was', new Set(kept.map((f) => readFileSync(join(dir, f), 'utf8'))).size === 20);
  /* A log from a round long gone is pruned. */
  const stale = join(dir, 'test-server.2026-10-18T00-00-00-000Z.log');
  writeFileSync(stale, 'old round\n');
  const old = new Date(fixed.getTime() - (ROUND_LOG_HOURS + 1) * 3600000);
  utimesSync(stale, old, old);
  writeFileSync(log, 'one more\n');
  setAsidePreviousLog(dir, log, 'test-server', { now: fixed.getTime() + 60000 });
  const after = readdirSync(dir);
  ok('a log older than ROUND_LOG_HOURS is pruned, so the folder stays bounded', !after.includes('test-server.2026-10-18T00-00-00-000Z.log'), after.length);
  ok('  and the round\'s logs are all still there', after.filter((f) => f.startsWith('test-server.') && f.endsWith('.log')).length === 21);
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n== 2. a proxy drop saves the server\'s own words ==');
{
  const gate = readFileSync(join(ROOT, 'scripts/release-gate.mjs'), 'utf8');
  ok('release-gate saves the suite\'s window of the server log when a drop fails a suite',
    /HARNESS_DEV_PROXY_DROP[\s\S]{0,900}saveProxyDropLog\(name, readLogSince\(logPath, offset\)\)/.test(gate));
  ok('  into release/proxy-drop-<suite>-<time>.log, keys redacted, the tail in the record',
    /'proxy-drop-'/.test(gate) && /\[REDACTED\]/.test(gate) && /tail: lines\.slice\(-80\)/.test(gate));
  ok('  and every suite passes its name to it', !/withDevProxyDrops\(\(\) => nodeSuite\(file, timeoutMs\)\)/.test(gate));
  ok('local-qualify copies the proxy-drop logs into the evidence',
    /release\/test-server\*\.log release\/proxy-drop-\*\.log/.test(readFileSync(join(ROOT, 'scripts/local-qualify.sh'), 'utf8')));
  ok('  and so does each shard', /"\$D"\/release\/proxy-drop-\*\.log/.test(readFileSync(join(ROOT, 'scripts/gate-round-sharded.sh'), 'utf8')));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
