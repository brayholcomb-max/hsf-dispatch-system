/* Pass 5.0H.7 — the deployed-config contract, checked against the live site.

   Proves, from outside, that production carries no test controls:

     1. /api/health reports test_controls: false (the same env read that gates
        the pause and the failure injection);
     2. an UNAUTHENTICATED plan POST carrying both test headers is refused
        fast — no pause was honoured anywhere on its path;
     3. the deployed Operator build is the expected one.

   What this deliberately does NOT do: authenticate to production or attempt
   any real approval — the hard boundaries forbid production fixtures and real
   route approvals, so the authenticated-path proof is structural (the header
   read sits behind the same testControlsEnabled() the health endpoint
   reports, asserted by tests/backend/test-controls.test.mjs).

     node scripts/deployed-config-check.mjs [base-url] */

import { writeFileSync, mkdirSync } from 'node:fs';

const BASE = (process.argv[2] || 'https://sop-20i.pages.dev').replace(/\/$/, '');
const out = { checked_at: new Date().toISOString(), base: BASE, checks: [] };
let failed = 0;
const check = (name, cond, detail) => {
  out.checks.push({ name, pass: !!cond, detail });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + JSON.stringify(detail) : ''));
  if (!cond) failed++;
};

const health = await fetch(BASE + '/api/health').then((r) => r.json()).catch(() => null);
check('health answers', !!health);
check('production reports test_controls: false', health && health.test_controls === false,
  { test_controls: health && health.test_controls });

const t0 = Date.now();
const probe = await fetch(BASE + '/api/operator/plan', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json',
             'X-HSF-Test-Pause-Ms': '4000', 'X-HSF-Test-Fail-At': '0' },
  body: JSON.stringify({ date: '2026-01-01' })
});
const elapsed = Date.now() - t0;
check('an unauthenticated POST with both test headers is refused', probe.status === 401,
  { status: probe.status });
check('and returns fast — no pause honoured on its path', elapsed < 2500, { elapsed_ms: elapsed });

const opJs = await fetch(BASE + '/operator/operator.js').then((r) => r.text()).catch(() => '');
const build = (opJs.match(/OPERATOR_BUILD = '([^']+)'/) || [])[1] || null;
/* Read the expected build FROM SOURCE — a hardcoded version string turns every
   release into a false failure, which is what happened at 5.0H.9. */
const { readFileSync: rf } = await import('node:fs');
const expected = (rf(new URL('../operator/operator.js', import.meta.url), 'utf8')
  .match(/OPERATOR_BUILD = '([^']+)'/) || [])[1];
check('the deployed Operator build matches source (' + expected + ')',
  build === expected, { deployed: build, source: expected });

const writes = await fetch(BASE + '/api/test/writes');
check('the write-meter endpoint does not exist in production', writes.status === 404 || writes.status === 401,
  { status: writes.status });

mkdirSync('release', { recursive: true });
writeFileSync('release/DEPLOYED_CONFIG_5_0H_12.json', JSON.stringify(out, null, 2));
console.log('\n→ release/DEPLOYED_CONFIG_5_0H_12.json');
process.exit(failed ? 1 : 0);
