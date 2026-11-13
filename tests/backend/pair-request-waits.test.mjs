/* A PHONE PAIRS ITSELF WHEN A DRIVER TAPS THEIR NAME (owner decision, 2026-09-05).
 *
 * The history, because it explains the shape of this file:
 *
 *   A driver tapped REQUEST ACCESS on a Friday night. The request expired
 *   thirty minutes later before anybody approved it; the pending list filters
 *   expired rows so the Operator saw nothing; the phone had discarded its
 *   nonce so nothing could be revived. He had to be rung and asked to tap
 *   again — the owner doing the software's job.
 *
 *   First fix: requests stop expiring. Second, on the owner's instruction after
 *   the risk was put to him plainly: there is no request at all. The phone picks
 *   a name and is paired on the spot. The token is still minted by the same
 *   claim path as before; only the approval became automatic.
 *
 * What replaces the Operator's tap is SIGHT — every new phone on TODAY, one-tap
 * revoke under Devices — and this file holds both halves.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { REQUEST_TTL_MINUTES, expiryIso, isExpired }
  from '../../functions/_lib/pair-requests.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

console.log('\n== a row is never on a clock ==');
{
  const created = Date.parse('2026-09-04T23:20:16Z');
  const row = { expires_at: new Date(created + REQUEST_TTL_MINUTES * 60000).toISOString() };
  ok('84 minutes later it is still good', !isExpired(row, Date.parse('2026-09-05T00:44:00Z')), row);
  ok('  a week later it is still good', !isExpired(row, created + 7 * 24 * 3600 * 1000), null);
  ok('the window is not measured in minutes', REQUEST_TTL_MINUTES >= 30 * 24 * 60, REQUEST_TTL_MINUTES);
  const iso = expiryIso();
  ok('expires_at is still a real future date, not null', Number.isFinite(Date.parse(iso)) && Date.parse(iso) > Date.now(), iso);
}

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the endpoint half needs one)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(failures ? 1 : 0);
}
async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: Object.assign({ 'Content-Type': 'application/json' },
      opts.token === null ? {} : { Authorization: 'Bearer ' + (opts.token || OP) }),
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}
const freshNonce = () => Array.from(crypto.getRandomValues(new Uint8Array(32)))
  .map((b) => ('0' + b.toString(16)).slice(-2)).join('');

console.log('\n== a driver taps their name, and that is the whole thing ==');
{
  const stamp = String(Date.now()).slice(-6);
  const dv = await req('/api/operator/drivers', { body: {
    display_name: 'Waits Driver ' + stamp, phone: '(555) 103-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const DID = dv.data && dv.data.driver_id;
  ok('a driver exists', !!DID, dv.status);

  const nonce = freshNonce();
  const asked = await req('/api/driver/pair-request', { token: null, body: {
    driver_id: DID, nonce, device_label: 'Test iPhone' } });
  ok('tapping the name is accepted', asked.status === 200, { status: asked.status, body: asked.data });
  ok('  and is already approved — nobody has to tap anything',
     asked.data && asked.data.status === 'APPROVED' && asked.data.approved_by === 'AUTO_PAIR',
     asked.data && { status: asked.data.status, by: asked.data.approved_by });
  ok('  and the phone is not told to wait for anybody',
     !/Operator/i.test((asked.data && asked.data.note) || ''), asked.data && asked.data.note);

  /* DRIVER rows, specifically: pending_count also counts Operator phones, and
     a freshly seeded database carries one of those. */
  const list = await req('/api/operator/pair-requests');
  ok('no driver is left waiting in the approval queue',
     ((list.data && list.data.driver_requests) || []).length === 0,
     list.data && list.data.driver_requests);

  const polled = await req('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce), { token: null });
  ok('the phone collects its token on the first poll',
     polled.data && polled.data.status === 'APPROVED' && !!polled.data.device_token,
     polled.data && polled.data.status);
  ok('  bound to the driver whose name was tapped',
     polled.data && polled.data.driver && polled.data.driver.id === DID, polled.data && polled.data.driver);

  /* AND TODAY DOES NOT NAG ABOUT IT. A phone pairing itself is not something
     Harlan must act on; sight lives on the drivers list. */
  const devs = await req('/api/operator/driver-devices');
  ok('the phone is on the drivers list, by name, with a Revoke available',
     ((devs.data && devs.data.devices) || []).some((v) => v.driver_id === DID && v.active === 1),
     devs.status);
  const today = await req('/api/operator/today');
  const mine = ((today.data && today.data.needs_you) || []).filter((x) => x.driver_id === DID);
  ok('TODAY asks nothing about a single phone that paired itself', mine.length === 0,
     mine.map((x) => x.type));
}

console.log('\n== and the owner can revoke it in one tap ==');
{
  const stamp = String(Date.now()).slice(-6);
  const dv = await req('/api/operator/drivers', { body: {
    display_name: 'Revoke Driver ' + stamp, phone: '(555) 107-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const nonce = freshNonce();
  await req('/api/driver/pair-request', { token: null, body: { driver_id: dv.data.driver_id, nonce, device_label: 'Borrowed iPhone' } });
  const got = await req('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce), { token: null });
  const tok = got.data && got.data.device_token, dev = got.data && got.data.device_id;
  ok('the phone paired itself and works', !!tok && (await req('/api/driver/route/current', { token: tok })).status !== 401);
  const r = await req('/api/operator/driver-devices?id=' + encodeURIComponent(dev), { method: 'DELETE' });
  ok('the Operator revokes it', r.data && r.data.revoked === true, r.data);
  ok('  and it stops working on its very next request',
     (await req('/api/driver/route/current', { token: tok })).status === 401, null);
}

console.log('\n== several phones from one network in a row are not refused ==');
{
  let refused = 0, paired = 0;
  for (let i = 0; i < 5; i++) {
    const stamp = String(Date.now()).slice(-6) + i;
    const dv = await req('/api/operator/drivers', { body: {
      display_name: 'Burst Driver ' + stamp, phone: '(555) 105-' + String(Date.now() % 10000),
      training_status: 'READY', driver_tier: 1 } });
    const nonce = freshNonce();
    const asked = await req('/api/driver/pair-request', { token: null, body: {
      driver_id: dv.data.driver_id, nonce, device_label: 'Barn iPhone' } });
    if (asked.status === 429) { refused++; continue; }
    const polled = await req('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce), { token: null });
    if (polled.data && polled.data.device_token) paired++;
  }
  ok('five phones in a row all pair', paired === 5 && refused === 0, { paired, refused });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
