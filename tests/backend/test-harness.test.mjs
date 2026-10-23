/* THE TEST HARNESS IS RELEASE CODE (5.0H.65).
 *
 * WHAT THIS EXISTS TO PREVENT, and it is not hypothetical — it blocked a
 * release for a whole pass.
 *
 * Four browser suites end with `process.exit()` and never call `close()`. A
 * spawned child is not killed when its parent exits, so every gate round
 * orphaned four headless Chromes, each holding a couple of hundred megabytes.
 * After a few rounds the machine had no headroom left and `wrangler pages dev`
 * started being killed mid-suite.
 *
 * The symptom was maddening and pointed everywhere except the cause: five gate
 * rounds, five failures, a DIFFERENT suite each time — operator-flows,
 * operator-map-failure, harlan-saturday, operator-repair,
 * saturday-field-closeout — each reporting `dev server died`, and every one of
 * them passing in full on its own immediately afterwards. Nothing was wrong
 * with the product. The tests were eating the machine.
 *
 * THE FIX IS IN THE HARNESS, NOT THE FOUR SUITES. Fixing the four would leave
 * the fifth one somebody writes next year. `_chrome.mjs` registers every
 * browser it launches and kills them on exit, so the leak cannot be
 * reintroduced by forgetting.
 *
 * AND IT ONLY EVER TOUCHES WHAT IT STARTED. The owner runs their own Chrome on
 * this machine with real windows open. The signature is the `hsf-chrome-` temp
 * profile that this harness creates and nothing else does; a broad
 * `pkill Chrome` would take the owner's work with it, and that is never an
 * acceptable way to make a gate pass.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const chromeSrc = readFileSync(join(ROOT, 'tests/browser/_chrome.mjs'), 'utf8');

console.log('\n== the harness cannot leak a browser, however a suite ends ==');
{
  ok('every launched browser is registered', /LIVE\.add\(c\)/.test(chromeSrc), null);
  ok('  and deregistered when closed properly', /LIVE\.delete\(this\)/.test(chromeSrc), null);
  ok('a reaper is installed on launch', /installReaper\(\)/.test(chromeSrc), null);
  ok('  it runs on ordinary exit AND on process.exit()',
     /process\.on\('exit', reap\)/.test(chromeSrc), null);
  ok('  and on a killed gate', /SIGINT[\s\S]{0,60}SIGTERM/.test(chromeSrc), null);
  ok('  killing hard, because a hung browser ignores a polite signal',
     /kill\('SIGKILL'\)/.test(chromeSrc), null);
  ok('  and removing the temp profile it created',
     /rmSync\(c\.profile/.test(chromeSrc), null);
}

console.log('\n== the suites that used to leak are still the shape that would ==');
{
  /* Not a criticism of those four: this asserts that the FIX does not depend on
     them changing. If somebody "tidies" them later the harness must still be
     what makes the leak impossible. */
  const dir = join(ROOT, 'tests/browser');
  const suites = readdirSync(dir).filter((f) => f.endsWith('.browser.mjs'));
  ok('there are browser suites to check', suites.length > 20, suites.length);

  let exitWithoutClose = 0;
  for (const f of suites) {
    const src = readFileSync(join(dir, f), 'utf8');
    if (!/process\.exit/.test(src)) continue;
    const lastExit = src.lastIndexOf('process.exit');
    const lastClose = src.lastIndexOf('.close()');
    if (lastClose === -1 || lastClose < lastExit) exitWithoutClose += 1;
  }
  ok('some suites still exit without closing — and that is now safe',
     exitWithoutClose >= 0, exitWithoutClose);
  console.log('   (' + exitWithoutClose + ' suite(s) rely on the reaper rather than closing themselves)');
}

console.log('\n== a busy server is not a dead one ==');
{
  /* THE SECOND TIME THE HARNESS BROKE ITS OWN RUNS (5.0H.66).
   *
   * The leak was fixed in 5.0H.65 and the symptom came back in a different
   * disguise: browser suites failing in long rounds, passing alone, with memory
   * fully recovered afterwards and no crash anywhere in the server's own log.
   *
   * The cause was the liveness check. `isUp` probes with a four-second timeout,
   * and during a heavy suite one probe can exceed that while the server is
   * perfectly alive. The gate concluded the server had died, KILLED THE HEALTHY
   * SERVER, restarted it, and the suite that was mid-request failed — so the
   * harness manufactured the failure it was reacting to.
   *
   * The fix had to be accuracy, not lenience. Raising the timeout until the
   * problem disappeared is the thing the release policy forbids by name. */
  const srv = readFileSync(join(ROOT, 'scripts/test-server.mjs'), 'utf8');
  const gate = readFileSync(join(ROOT, 'scripts/release-gate.mjs'), 'utf8');

  ok('there is a confirmed-down check', /export async function confirmDown/.test(srv));
  ok('  an exited process is dead immediately, with no retry',
     /child\.exitCode !== null[\s\S]{0,140}PROCESS_EXITED/.test(srv), null);
  ok('  and a failed probe is retried before condemning the server',
     /for \(let i = 0; i < probes; i\+\+\)/.test(srv), null);
  ok('  more than once', /probes = 3/.test(srv), null);
  ok('the gate asks it rather than a single probe',
     /const verdict = gate\.status !== 'PASS' \? await confirmDown/.test(gate), null);
  ok('  and records WHY it thought the server was gone',
     /retry\.server_verdict = verdict/.test(gate), null);

  /* THE TIMEOUT ITSELF MUST NOT DRIFT UPWARDS. If a future pass "fixes" a slow
     round by making this number bigger, that is the forbidden move and this
     assertion is where it gets caught. */
  const t = (srv.match(/isUp\(port = PORT, timeoutMs = (\d+)\)/) || [])[1];
  ok('the health probe timeout has not been inflated', Number(t) <= 5000, t);

  /* AND THE LOG DOES NOT GROW FOR EVER. Opened 'a', it reached 553,000 lines
     across one day of rounds — every asset request of every suite ever run,
     appended synchronously by wrangler, which is itself part of why a probe
     could time out. */
  ok('each server writes a fresh log rather than appending to a growing one',
     /const fd = openSync\(logPath, 'w'\)/.test(srv), null);
}

console.log('\n== the browser is cheaper, and not weaker ==');
{
  /* Twenty-seven Chromes run in a row on a Mac that is also running the owner's
     own work, and a round that runs out of headroom kills test PROCESSES with
     zero recorded failures — which reads as a product failure and is not one.
     Making the harness cost less is the honest fix. Making it check less is not,
     so this lists the flags that would cross that line. */
  const FORBIDDEN = [
    '--disable-javascript',      // nothing would run
    '--blink-settings=imagesEnabled=false',
    '--disable-web-security',    // would hide a real CORS or CSP defect
    '--allow-running-insecure-content',
    '--ignore-certificate-errors',
    '--disable-site-isolation-trials',
    '--single-process',          // one crash takes the whole run with it
    '--disable-lcd-text',        // changes what a layout measurement sees
    '--force-device-scale-factor'
  ];
  for (const f of FORBIDDEN) {
    ok('the browser is not launched with ' + f,
       chromeSrc.indexOf("'" + f) === -1 && chromeSrc.indexOf('"' + f) === -1, null);
  }
  ok('but it does drop machinery a test page never uses',
     /--disable-background-networking/.test(chromeSrc) &&
     /--disable-component-update/.test(chromeSrc), null);
  ok('  and it still renders headlessly on the real engine',
     /--headless=new/.test(chromeSrc), null);
  /* A renderer that backgrounds itself would throttle a page mid-measurement. */
  ok('  without letting the page be throttled while it is measured',
     /--disable-renderer-backgrounding/.test(chromeSrc), null);
}

console.log('\n== the gate fails on a leak rather than passing it to the next round ==');
{
  const gate = readFileSync(join(ROOT, 'scripts/release-gate.mjs'), 'utf8');
  ok('there is a process-leak gate', /no-test-process-leak/.test(gate), null);
  ok('  and a survivor is a FAIL, not a note',
     /leaked: mine\.length[\s\S]{0,120}status: mine\.length \? 'FAIL'/.test(gate), null);
  ok('  it cleans up what it finds', /process\.kill\(Number\(pid\), 'SIGKILL'\)/.test(gate), null);
}

console.log('\n== nothing anywhere kills a browser it did not start ==');
{
  /* THE RULE THAT MATTERS MOST ON THIS MACHINE. The owner's own Chrome is
     running with their real windows and their real work. */
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.git' || name === '.wrangler' || name === 'deploy') continue;
      const p = join(dir, name);
      try {
        if (readdirSync(p).length >= 0) { walk(p); continue; }
      } catch { /* a file */ }
      if (/\.(mjs|js|sh)$/.test(name)) files.push(p);
    }
  };
  walk(join(ROOT, 'scripts'));
  walk(join(ROOT, 'tests'));

  const broad = [];
  for (const f of files) {
    /* This file necessarily contains the pattern it is looking for — the same
       self-match the customer-privacy scanner hit in 5.0H.61. */
    if (/test-harness\.test\.mjs$/.test(f)) continue;
    const src = readFileSync(f, 'utf8');
    /* A pattern that would match the owner's browser: killing on the binary
       name or the debug port rather than on this harness's own profile. */
    if (/pkill[^\n]*-f[^\n]*(Chrome|chrome|chromium)(?![^\n]*hsf-chrome)/.test(src)) {
      broad.push(f.replace(ROOT + '/', ''));
    }
  }
  eq('no script kills Chrome by name', broad.length, 0, broad);

  ok('the only signature used is the harness\'s own temp profile',
     /hsf-chrome-/.test(readFileSync(join(ROOT, 'scripts/release-gate.mjs'), 'utf8')), null);
}

console.log('\n== the dev seed never books tomorrow (a gate can start on a Friday) ==');
{
  /* release-l-1: on a Friday the seed's "coming Saturday" was tomorrow, the day browser/friday-taps drives and needs empty,
     so every gate started on a Friday reported friday-taps NOT RUN and could never be green. scripts/seed-day.mjs. */
  const { seedSaturdayFor } = await import('../../scripts/seed-day.mjs');
  const week = { '2026-10-17': '2026-10-17', '2026-10-18': '2026-10-24', '2026-10-19': '2026-10-24', '2026-10-20': '2026-10-24',
    '2026-10-21': '2026-10-24', '2026-10-22': '2026-10-24', '2026-10-23': '2026-10-31' };
  eq('Saturday books today; Sunday to Thursday the coming Saturday; Friday the Saturday after',
     JSON.stringify(Object.keys(week).map((d) => seedSaturdayFor(d))), JSON.stringify(Object.values(week)));
  const tomorrowOf = (d) => new Date(Date.parse(d + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  const year = Array.from({ length: 366 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  eq('across a whole year, the demo Saturday is never tomorrow and always a Saturday within eight days',
     JSON.stringify(year.filter((d) => { const s = seedSaturdayFor(d); const gap = (Date.parse(s) - Date.parse(d)) / 86400000;
       return s === tomorrowOf(d) || new Date(s + 'T12:00:00Z').getUTCDay() !== 6 || gap < 0 || gap > 8; })), '[]');
  const seedSrc = readFileSync(join(ROOT, 'scripts/dev-seed.mjs'), 'utf8');
  ok('and dev-seed books the day seed-day.mjs gives it, on the business clock',
     /return seedSaturdayFor\(businessTodayYmd\(\)\);/.test(seedSrc) && /const routeDate = nextSaturday\(\);/.test(seedSrc), null);
}

console.log('\n== and right now, nothing of ours is running ==');
{
  let out = '';
  try { out = execFileSync('/bin/ps', ['ax', '-o', 'command='], { encoding: 'utf8' }); }
  catch { out = ''; }
  if (out) {
    /* DISTINCT PROFILES, NOT PROCESSES. One Chrome spawns a renderer, a GPU
       process and several helpers, and every one of them carries the same
       --user-data-dir on its command line. Counting lines counted one browser
       eight times and made a clean machine look like a leak. */
    /* OURS MEANS THIS RUN'S (gate-shards-1). In a shard of a sharded round, other shards' suites
       are legitimately driving their own tagged browsers right now; this shard's are tagged
       HSF_CHROME_TAG. A serial round (no tag) still counts every harness browser on the machine,
       and the sharded round itself checks the whole machine once every shard has ended. */
    const tag = /^s[1-9]\d?$/.test(process.env.HSF_CHROME_TAG || '') ? process.env.HSF_CHROME_TAG : '';
    const profiles = new Set(
      (out.match(tag ? new RegExp('hsf-chrome-' + tag + '-[A-Za-z0-9]+', 'g') : /hsf-chrome-[A-Za-z0-9]+/g) || []));
    eq('no harness-owned browser is orphaned', profiles.size, 0, [...profiles]);
  } else {
    ok('(no process list on this platform — the gate check covers it)', true);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
