/* OS1 FIELD LANE — A REFUSED REVOKE SAYS SO (port of 4ae1177).
 *
 * Driver-phone revoke, device revoke and remove-this-device went through a bare `fetch`, which
 * resolves on a 403 or a 500 as happily as on a 200. So the Operator said "Phone revoked" about a
 * phone that still had access: a lost phone that looks revoked and is not. They go through api()
 * now, which rejects a refusal, and each says what is still true when it fails.
 *
 *   node tests/backend/honest-refusals.test.mjs     (static: no server)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x) : '')); } else { passes++; console.log('PASS ' + l); } };

ok('no bare fetch revokes a driver phone', !/fetch\('\/api\/operator\/driver-devices\?id=/.test(op));
ok('no bare fetch revokes an Operator device', !/fetch\('\/api\/operator\/enroll\?id=/.test(op));
ok('the driver-phone revoke goes through api() with DELETE',
   /api\('\/operator\/driver-devices\?id=' \+ encodeURIComponent\(id\), \{ method: 'DELETE' \}\)/.test(op));
ok('  and a refusal says the phone still has access', /Not revoked: ' \+ err\.message \+ '\. That phone still has access\./.test(op));
ok('the device revoke says the device still has access', /Not revoked: ' \+ err\.message \+ '\. That device still has access\./.test(op));
/* REMOVE THIS DEVICE went with the PIN (operator-no-pin-1, 5.0H.134); SIGN OUT OF THIS PHONE is the revoke now. */
ok('sign-out-phone revokes through api() before forgetting the token',
   /\? api\('\/operator\/enroll\?id=' \+ encodeURIComponent\(mine\.deviceId\), \{ method: 'DELETE' \}\)[\s\S]{0,200}return revoke\.then\(function \(\) \{\s*forgetDevice\(\);/.test(op));
ok('ADD REVENUE sends one write key per opened sheet',
   /var writeKey = 'rev-'[\s\S]{0,4000}source_type: 'MANUAL', write_key: writeKey/.test(op));

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
