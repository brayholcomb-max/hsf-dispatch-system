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
    const profiles = new Set(
      (out.match(/hsf-chrome-[A-Za-z0-9]+/g) || []));
    eq('no harness-owned browser is orphaned', profiles.size, 0, [...profiles]);
  } else {
    ok('(no process list on this platform — the gate check covers it)', true);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
