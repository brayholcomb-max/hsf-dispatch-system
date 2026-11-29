/* A NEW DRIVER PHONE ASKS AND WAITS FOR AN OPERATOR (security-1, owner 2026-11-29).
 *
 * The history, because it explains the shape of this file:
 *
 *   2026-09-05: a request expired before anybody approved it, so requests stopped expiring, and then, on the
 *   owner's instruction, the approval became automatic (AUTO_PAIR): a phone that picked a name was paired on the
 *   spot. The link is public, so anyone could pair as any driver and read that driver's customers.
 *
 *   2026-11-29 (security-1): the owner closed that. A phone that picks a name is PENDING, sees nothing, and is
 *   let in only when an Operator taps APPROVE on TODAY. A request still waits (a week, not thirty minutes), the
 *   Operator hears about it (a TODAY card and a push), and a denial says so on the phone.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { REQUEST_TTL_MINUTES, expiryIso, isExpired, DRIVER_REQUEST_DAYS }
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
  ok('a driver request waits a week for an answer, then lapses', DRIVER_REQUEST_DAYS === 7, DRIVER_REQUEST_DAYS);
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

const newDriver = async (name) => {
  const stamp = String(Date.now()).slice(-6) + String(Math.floor(Math.random() * 90 + 10));
  const dv = await req('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: '(555) 1' + stamp.slice(-2) + '-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  return dv.data && dv.data.driver_id;
};
const approve = (id, action = 'APPROVE') => req('/api/operator/pair-requests', { body: { request_id: id, kind: 'DRIVER', action } });
const poll = (nonce) => req('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce), { token: null });

console.log('\n== a driver taps their name: the phone asks, and gets nothing yet ==');
{
  const DID = await newDriver('Waits Driver');
  ok('a driver exists', !!DID);

  const nonce = freshNonce();
  const asked = await req('/api/driver/pair-request', { token: null, body: {
    driver_id: DID, nonce, device_label: 'Test iPhone' } });
  ok('tapping the name is accepted', asked.status === 200, { status: asked.status, body: asked.data });
  ok('  and is PENDING, not approved', asked.data && asked.data.status === 'PENDING' && !asked.data.approved_by,
     asked.data && { status: asked.data.status, by: asked.data.approved_by });
  ok('  and the phone is told it waits for the Operator', /Operator/i.test((asked.data && asked.data.note) || ''),
     asked.data && asked.data.note);
  ok('  and no token rides on the answer', !/hsfd_/.test(JSON.stringify(asked.data || {})));

  const first = await poll(nonce);
  ok('the poll says PENDING and carries no token',
     first.data && first.data.status === 'PENDING' && !first.data.device_token && !/hsfd_/.test(JSON.stringify(first.data)),
     first.data);

  const list = await req('/api/operator/pair-requests');
  const waiting = ((list.data && list.data.driver_requests) || []).find((r) => r.driver_id === DID);
  ok('the Operator sees it waiting: driver name, device, time',
     !!waiting && /Waits Driver/.test(waiting.driver_name) && waiting.device_label === 'Test iPhone' && !!waiting.created_at,
     waiting);

  const today = await req('/api/operator/today');
  const card = ((today.data && today.data.needs_you) || []).find((x) => x.type === 'DRIVER_PHONE_NEEDS_APPROVAL' && x.driver_id === DID);
  ok('TODAY has a card for it, with the request to approve', !!card && card.request_id === waiting.request_id && card.kind === 'DRIVER',
     card || ((today.data && today.data.needs_you) || []).map((x) => x.type));
  ok('  that names the driver and the device', !!card && /Waits Driver/.test(card.title + card.detail) && /Test iPhone/.test(card.detail), card);

  const yes = await approve(waiting.request_id);
  ok('an Operator approves it', yes.status === 200 && yes.data.status === 'APPROVED', yes.data);

  const polled = await poll(nonce);
  ok('the phone collects its token on the next poll',
     polled.data && polled.data.status === 'APPROVED' && !!polled.data.device_token, polled.data && polled.data.status);
  ok('  bound to the driver whose name was tapped',
     polled.data && polled.data.driver && polled.data.driver.id === DID, polled.data && polled.data.driver);
  ok('  and it works', [200, 404].includes((await req('/api/driver/route/current', { token: polled.data.device_token })).status));
  ok('  exactly once: a second poll mints nothing', !(await poll(nonce)).data?.device_token);

  const devs = await req('/api/operator/driver-devices');
  ok('the phone is on the drivers list, by name, with a Revoke available',
     ((devs.data && devs.data.devices) || []).some((v) => v.driver_id === DID && v.active === 1), devs.status);
  const after = await req('/api/operator/today');
  ok('and the approval card is gone from TODAY',
     !((after.data && after.data.needs_you) || []).some((x) => x.type === 'DRIVER_PHONE_NEEDS_APPROVAL' && x.driver_id === DID));
}

console.log('\n== a denied phone is told so, and never gets a token ==');
{
  const DID = await newDriver('Denied Driver');
  const nonce = freshNonce();
  const asked = await req('/api/driver/pair-request', { token: null, body: { driver_id: DID, nonce, device_label: 'Stranger iPhone' } });
  const no = await approve(asked.data.request_id, 'DENY');
  ok('an Operator denies it', no.status === 200 && no.data.status === 'DENIED', no.data);
  const polled = await poll(nonce);
  ok('the phone hears DENIED, with no token', polled.data && polled.data.status === 'DENIED' && !polled.data.device_token, polled.data);
  const late = await approve(asked.data.request_id);
  ok('  and a later APPROVE cannot revive it', late.status === 409, [late.status, late.data && late.data.error]);
  ok('  still no token', !(await poll(nonce)).data?.device_token);
}

console.log('\n== and the owner can revoke it in one tap ==');
{
  const DID = await newDriver('Revoke Driver');
  const nonce = freshNonce();
  const asked = await req('/api/driver/pair-request', { token: null, body: { driver_id: DID, nonce, device_label: 'Borrowed iPhone' } });
  await approve(asked.data.request_id);
  const got = await poll(nonce);
  const tok = got.data && got.data.device_token, dev = got.data && got.data.device_id;
  ok('the approved phone works', !!tok && [200, 404].includes((await req('/api/driver/route/current', { token: tok })).status));
  const r = await req('/api/operator/driver-devices?id=' + encodeURIComponent(dev), { method: 'DELETE' });
  ok('the Operator revokes it', r.data && r.data.revoked === true, r.data);
  ok('  and it stops working on its very next request',
     (await req('/api/driver/route/current', { token: tok })).status === 401, null);
}

console.log('\n== several phones from one network in a row can all ask, and all be approved ==');
{
  let refused = 0, paired = 0;
  for (let i = 0; i < 5; i++) {
    const DID = await newDriver('Burst Driver ' + i);
    const nonce = freshNonce();
    const asked = await req('/api/driver/pair-request', { token: null, body: { driver_id: DID, nonce, device_label: 'Barn iPhone' } });
    if (asked.status === 429) { refused++; continue; }
    await approve(asked.data.request_id);
    const polled = await poll(nonce);
    if (polled.data && polled.data.device_token) paired++;
  }
  ok('five phones in a row all pair once approved', paired === 5 && refused === 0, { paired, refused });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
