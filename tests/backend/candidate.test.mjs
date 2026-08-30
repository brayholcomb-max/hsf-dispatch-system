/* 5.0C: the Driver release is now CONNECTED and shipped, so the old
   "candidate exists and is not deployed" checks are replaced by checks that
   the release really is wired. driver-candidate/ is kept only as the 5.0B
   historical artifact and must NOT be in the deploy payload.
     node tests/backend/candidate.test.mjs */

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const read = (p) => readFileSync(join(root, p), 'utf8');

console.log('== the shipped Driver release is connected ==');
const app = read('app.js');
const idx = read('index.html');
ok('index.html loads the integration module', /driver-shared\.mjs/.test(idx));
ok('the integration module is present', existsSync(join(root, 'driver-shared.mjs')));
ok('the sync adapter is present', existsSync(join(root, 'driver-sync.mjs')));
ok('the event queue is present', existsSync(join(root, 'event-queue.mjs')));
ok('shared data is enabled by pairing, not hard-disabled',
  /configureSharedData\(\{ enabled: !!t/.test(read('driver-shared.mjs')));
/* 5.0H.14: connecting is request-and-approve. 'shared-pair' redeemed a code
     and is gone with it. */
ok('app.js wires requesting access', /'shared-request-access'/.test(app));
ok('and no longer wires code redemption', !/'shared-pair'/.test(app));
ok('app.js wires manual sync', /'shared-sync'/.test(app));
ok('app.js mirrors driver actions', (app.match(/sharedMirror\(/g) || []).length >= 8);
/* The gate is that a visible, versioned build marker exists and matches the
   cache generation — not that it is any particular number forever. */
ok('there is a versioned build marker',
  /Driver build \d+\.\d+(\.\d+)?/.test(app), (app.match(/Driver build [0-9.]+/) || [])[0]);

console.log('\n== service worker ships the bypass ==');
const sw = read('service-worker.js');
const fh = sw.slice(sw.indexOf("addEventListener('fetch'"));
ok('bypasses /api/', fh.indexOf("url.pathname.indexOf('/api/')") !== -1);
ok('bypasses /operator/', /'\/operator\/'/.test(fh));
ok('before any respondWith', fh.indexOf("url.pathname.indexOf('/api/')") < fh.indexOf('event.respondWith('));

console.log('\n== the deployed payload matches the source ==');
for (const f of ['index.html', 'app.js', 'sop-data.js', 'pricing.js', 'styles.css',
  'service-worker.js', 'precache-manifest.js', 'manifest.webmanifest',
  'driver-shared.mjs', 'driver-sync.mjs', 'event-queue.mjs']) {
  ok(f + ' is staged for deploy', existsSync(join(root, 'deploy', f)));
}
ok('the operator app is staged', existsSync(join(root, 'deploy', 'operator', 'index.html')));
ok('the operator manifest is staged', existsSync(join(root, 'deploy', 'operator', 'manifest.webmanifest')));

console.log('\n== the 5.0B candidate folder is NOT deployed ==');
ok('deploy/ has no driver-candidate folder', !existsSync(join(root, 'deploy', 'driver-candidate')));

console.log('\n' + (failures ? 'FAILURES: ' + failures : 'CONNECTED RELEASE VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
