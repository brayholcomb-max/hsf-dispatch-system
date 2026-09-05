/* A PAIRING REQUEST WAITS UNTIL SOMEBODY ANSWERS IT (5.0H.57A).
 *
 * On the first real Saturday a driver tapped REQUEST ACCESS on a Friday night
 * and the request expired — thirty minutes — before anybody approved it. The
 * pending list filters expired rows, so the Operator saw nothing; the phone had
 * already discarded its nonce, so nothing could be revived; and the only fix
 * was to ring the driver and ask him to tap again. That is the owner doing the
 * software's job.
 *
 * A request names one driver, is approved only by an Operator, and hands a
 * token to the phone that asked and no other. Nothing about it needs a clock.
 */

import { REQUEST_TTL_MINUTES, expiryIso, isExpired }
  from '../../functions/_lib/pair-requests.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

console.log('\n== a request is not on a clock ==');
{
  /* The exact failure: created at 23:20, approved at 00:44 — 84 minutes. */
  const created = Date.parse('2026-09-04T23:20:16Z');
  const row = { expires_at: new Date(created + REQUEST_TTL_MINUTES * 60000).toISOString() };
  const approvedAt = Date.parse('2026-09-05T00:44:00Z');
  ok('a request approved 84 minutes later is still good', !isExpired(row, approvedAt),
     { expires_at: row.expires_at });
  ok('  and one approved the next morning is still good',
     !isExpired(row, created + 12 * 3600 * 1000), null);
  ok('  and one approved a week later is still good',
     !isExpired(row, created + 7 * 24 * 3600 * 1000), null);
  ok('the window is measured in something other than minutes',
     REQUEST_TTL_MINUTES >= 30 * 24 * 60, REQUEST_TTL_MINUTES);
}

console.log('\n== but the column is still a real date every reader can compare ==');
{
  const iso = expiryIso();
  ok('expiryIso still yields a parseable timestamp', Number.isFinite(Date.parse(iso)), iso);
  ok('  in the future', Date.parse(iso) > Date.now(), iso);
  /* A NULL here would have to be handled by every comparison that reads it.
     A far-future date is handled by all of them already. */
  ok('  and not null', iso !== null && iso !== undefined, iso);
}

/* ==========================================================================
   THROUGH THE REAL ENDPOINT
   ========================================================================== */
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

console.log('\n== a driver asks on Friday night; nobody looks until later ==');
{
  const stamp = String(Date.now()).slice(-6);
  const dv = await req('/api/operator/drivers', { body: {
    display_name: 'Waits Driver ' + stamp, phone: '(555) 103-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const DID = dv.data && dv.data.driver_id;
  ok('a driver exists', !!DID, dv.status);

  /* The phone asks. Unauthenticated, with its own nonce — exactly as the app
     does: 32 random bytes as 64 hex characters. The first version of this test
     sent a short made-up string and the server rightly refused to start a
     request for it. */
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map((b) => ('0' + b.toString(16)).slice(-2)).join('');
  const asked = await req('/api/driver/pair-request', { token: null, body: {
    driver_id: DID, nonce, device_label: 'Test iPhone' } });
  ok('the phone can ask', asked.status === 200 && asked.data && asked.data.status === 'PENDING',
     { status: asked.status, body: asked.data });
  const REQ = asked.data && asked.data.request_id;

  ok('  and is told nothing about a deadline it has to beat',
     !asked.data || !asked.data.expires_in_minutes || asked.data.expires_in_minutes >= 30 * 24 * 60,
     asked.data && asked.data.expires_in_minutes);

  /* It is still pending — and still listed — a long time later. Time is not
     mocked on the server, so this asserts the shape the old code would have
     broken: the row is PENDING with a far-future expiry, and the list shows it. */
  const list = await req('/api/operator/pair-requests');
  const mine = ((list.data && list.data.driver_requests) || []).find((r) => (r.request_id || r.id) === REQ);
  ok('the Operator can see it waiting', !!mine, (list.data && list.data.pending_count));
  ok('  and it is not about to expire', mine && Date.parse(mine.expires_at) - Date.now() > 30 * 24 * 3600 * 1000,
     mine && mine.expires_at);

  const approved = await req('/api/operator/pair-requests', { body: {
    request_id: REQ, kind: 'DRIVER', action: 'APPROVE' } });
  ok('approving it works', approved.status === 200 && approved.data && approved.data.ok !== false,
     { status: approved.status, body: approved.data });

  /* And the phone, polling with its nonce, collects the token. */
  const polled = await req('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce), { token: null });
  ok('the phone collects its token', polled.data && polled.data.status === 'APPROVED' && !!polled.data.device_token,
     polled.data && polled.data.status);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
