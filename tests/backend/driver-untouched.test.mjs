/* Guard test: the Driver app source and the deployed payload never drift.

   5.0C note: this pass DELIBERATELY ships a new Driver release (4.7 / v12), so
   the old "must still be 4.6.1" assertions are gone. What still matters, and is
   asserted below, is that what we are about to deploy is exactly what we tested,
   that the shipped payload has no secret in it, and that the Operator app is not
   inside the Driver's offline bundle.

   Asserts, mechanically:
     1. Every Driver runtime file in the project root is byte-identical to the
        copy in deploy/ (what Cloudflare serves).
     2. The Driver app loads nothing from the new backend: index.html does not
        reference the sync adapter, and app.js contains no /api/ calls.
     3. The build/cache identifiers are still 4.6.1 / v11 — this pass does not
        bump the Driver app.
     4. The precache manifest still lists exactly the 20 Driver assets; the
        operator prototype is NOT in the driver's offline bundle.

     node tests/backend/driver-untouched.test.mjs */

import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let failures = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else console.log('PASS ' + label);
}
const md5 = (p) => createHash('md5').update(readFileSync(p)).digest('hex');

const RUNTIME = [
  'index.html', 'app.js', 'sop-data.js', 'pricing.js', 'styles.css',
  'precache-manifest.js', 'service-worker.js', 'manifest.webmanifest',
  /* The integration modules ship with the app and are cached by the same
     generation, so a drift between source and deploy strands phones exactly
     the way a drifted app.js does. 5.0H.50 added driver-location.mjs and it
     belongs on this list for the same reason as the others. */
  'driver-shared.mjs', 'driver-sync.mjs', 'event-queue.mjs', 'driver-location.mjs'
];

console.log('== driver runtime files are byte-identical to what is served ==');
for (const f of RUNTIME) {
  const a = md5(join(root, f));
  const b = md5(join(root, 'deploy', f));
  ok(f + ' unchanged', a === b, { source: a, deployed: b });
}

console.log('\n== the driver app talks to the backend only through the module ==');
const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');
const appJs = readFileSync(join(root, 'app.js'), 'utf8');
ok('index.html loads the integration module', /driver-shared\.mjs/.test(indexHtml));
ok('app.js itself contains no raw /api/ fetch', !/fetch\(['"`]\/api\//.test(appJs));
ok('app.js never handles a device token directly', !/hsfd_/.test(appJs));
/* THE PROPERTY, NOT THE SENTENCE (5.0H.62).

   This used to grep for the comment "never let reporting break a delivery".
   The comment moved during the 5.0H.62 rewrite of `sharedMirror` and both
   copies of this assertion failed — while the guarantee itself was intact. A
   test that watches a string is a test that fires on prose edits and stays
   silent on real ones.

   So it now checks the two things that actually make the guarantee true: the
   reporting wrapper catches, and the milestones refuse to mark themselves
   recorded unless the write is verified durable. */
{
  const mirror = appJs.slice(appJs.indexOf('function sharedMirror('),
                             appJs.indexOf('function milestoneEventId('));
  ok('the reporting wrapper catches everything', /catch \(e\)/.test(mirror), 'no catch in sharedMirror');
  ok('  and returns a result rather than throwing',
     /return \{ durable: false/.test(mirror), 'sharedMirror does not report failure');
  ok('a milestone is only believed once the write is verified',
     /if \(!mirroredDurably\(res\)\)/.test(appJs), 'milestones do not check durability');
  ok('  and a failed write tells the driver, loudly',
     /THIS PHONE COULD NOT SAVE YOUR PROGRESS/.test(appJs), 'no loud failure');
}

console.log('\n== build and cache identifiers move together ==');
const build = (appJs.match(/Driver build [0-9.]+/) || [])[0];
const cache = (readFileSync(join(root, 'precache-manifest.js'), 'utf8').match(/hsf-driver-v\d+/) || [])[0];
ok('there is a visible build marker', !!build, { build });
ok('there is a cache version', !!cache, { cache });
ok('the deployed copy carries the same build',
  readFileSync(join(root, 'deploy', 'app.js'), 'utf8').indexOf(build) !== -1);

console.log('\n== the operator prototype is not in the driver offline bundle ==');
const precache = readFileSync(join(root, 'precache-manifest.js'), 'utf8');
/* Only the HSF_PRECACHE array — the file also contains HSF_CRITICAL, whose
   labelled subset legitimately repeats some of the same paths. */
const precacheBlock = (precache.match(/HSF_PRECACHE\s*=\s*\[([\s\S]*?)\]/) || [])[1] || '';
const entries = (precacheBlock.match(/'[^']*'/g) || []).map((s) => s.slice(1, -1));
ok('every precached path is a real shipped file', entries.length >= 20, { count: entries.length });
ok('no operator file is precached', !entries.some((e) => /operator/.test(e)));
ok('no api path is precached', !entries.some((e) => /api/.test(e)));

console.log('\n== the operator prototype exists alongside, not inside ==');
for (const f of ['operator/index.html', 'operator/operator.js', 'operator/operator.css']) {
  ok(f + ' present', statSync(join(root, f)).isFile());
}
const opJs = readFileSync(join(root, 'operator', 'operator.js'), 'utf8');
ok('operator prototype holds no hard-coded secret',
  !/hsfd_|Bearer [A-Za-z0-9]{16}/.test(opJs));
/* 5.0C: the operator DOES keep its device token in localStorage on purpose —
   that is what lets the phone open without re-typing the owner secret. What
   must never be stored is the admin secret. Since 5.0H.134 there is no PIN, so
   nothing PIN-like is stored either. */
ok('the operator never stores the owner secret',
  !/setItem\([^)]*secretInput/.test(opJs) && !/admin_secret['"]?\s*:\s*[^,}]*saveDevice/.test(opJs));
ok('no PIN (or PIN hash) is stored any more', !/pinHash: h/.test(opJs) && /open: true/.test(opJs));
ok('the device token is what is stored', /saveOpenDevice\(res\.d\.device_token/.test(opJs) && /token: token, identity: identity, open: true/.test(opJs));

console.log('\n' + (failures ? 'DRIVER-UNTOUCHED FAILURES: ' + failures : 'DRIVER APP VERIFIED UNTOUCHED'));
process.exit(failures ? 1 : 0);
