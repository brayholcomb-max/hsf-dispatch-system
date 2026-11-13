/* A truck's VIN belongs to the truck (OS1, migration 0080). Checked on write so a misread photo is
   caught; only the last six characters leave the server in a view; never inferred.
   Uses the public textbook example VIN, not a customer's or driver's. */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { vinProblem, normalizeVin, vinLast6 } from '../../functions/_lib/trucks.mjs';
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 300) : '')); } else { passes++; console.log('PASS ' + l); } };
const GOOD = '1HGCM82633A004352';
ok('a valid VIN passes', vinProblem(GOOD) === null);
ok('spaces, dashes and lower case are normalized', normalizeVin(' 1hgcm-8263 3a004352 ') === GOOD);
ok('one misread character fails the check digit', /check digit/.test(vinProblem('1HGCM82633A004353') || ''));
ok('I, O and Q are refused', /I, O or Q/.test(vinProblem('1HGCM8263OA004352') || ''));
ok('the wrong length is refused', /17 characters/.test(vinProblem('1HGCM8263') || ''));
ok('only the last six are shown', vinLast6(GOOD) === '…004352');
async function req(path, body, method) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP }, body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {} return { status: r.status, data: d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) === 200) {
  const stamp = String(Date.now()).slice(-6);
  const drv = await req('/api/operator/drivers', { display_name: 'ZZ Vin Driver ' + stamp, training_status: 'NEEDS_TRAINING' });
  const id = drv.data && drv.data.driver_id;
  const bad = await req('/api/operator/trucks', { driver_id: id, vin: '1HGCM82633A004353', capacity_evidence: 'UNKNOWN' });
  ok('a VIN that fails its check digit is not saved', bad.status === 400, bad.data);
  const good = await req('/api/operator/trucks', { driver_id: id, vin: GOOD.toLowerCase(), capacity_evidence: 'UNKNOWN' });
  ok('a good VIN is saved on the truck', good.status === 200, good.data);
  const list = await req('/api/operator/trucks');
  const row = ((list.data && list.data.drivers) || []).find((r) => r.driver_id === id);
  const view = JSON.stringify(row || {});
  ok('the view says a VIN is on file and shows its last six', /"has_vin":true/.test(view) && /004352/.test(view), row && row.profile);
  ok('the full VIN is not in the list view', !view.includes(GOOD), 'full VIN leaked');
  ok('a VIN alone does not make the truck plannable', !(row && row.profile && row.profile.ready), row && row.profile);
  const keep = await req('/api/operator/trucks', { driver_id: id, make: 'Ford', capacity_evidence: 'UNKNOWN' });
  const again = JSON.stringify(((await req('/api/operator/trucks')).data.drivers || []).find((r) => r.driver_id === id) || {});
  ok('saving other fields keeps the VIN', keep.status === 200 && /004352/.test(again));
} else console.log('server part NOT RUN (no dev server)');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
