/* WHO CAN READ HSF'S BUSINESS, AND WHAT THE HEADERS SAY (5.0H.56, Parts 32-40).
 *
 * Two separate questions, and the second one had never been asked of the real
 * site: the deployed responses carried `nosniff` and a referrer policy from
 * Cloudflare's defaults and nothing else. No CSP, no frame-ancestors, nothing
 * stopping either app being put inside somebody's iframe — an app whose screens
 * contain SEND THE CHANGE, REVOKE DEVICE and MARK PAID.
 *
 * THE INVARIANTS THIS HOLDS:
 *
 *   1. A protected endpoint answers nothing without a real device token. Not to
 *      a missing header, not to a PIN, not to a guess, not to a driver's token.
 *   2. A PIN IS NOT A CREDENTIAL. The Operator's local PIN is gone (5.0H.134);
 *      four digits were never a bearer token and still buy nothing.
 *   3. A REVOKED DEVICE IS DEAD IMMEDIATELY. That is the whole answer to a lost
 *      phone, and it has to be true the second it is pressed.
 *   4. A DRIVER SEES HIS OWN ROUTE. Not another driver's, not the Operator's
 *      business.
 *   5. NOTHING SECRET REACHES THE BROWSER.
 *
 * The header half runs against a local server; the file itself is checked
 * against the inline boot script it hashes, so the two cannot drift apart and
 * silently stop the Driver app booting.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function raw(path, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE HEADERS FILE, AND THE HASH THAT MUST NOT ROT
   ========================================================================== */

console.log('\n== the response headers HSF actually declares ==');
const headers = readFileSync(join(ROOT, '_headers'), 'utf8');
{
  ok('a headers file exists at all', headers.length > 200);

  /* THE ONE THAT MATTERS MOST. Neither app belongs in an iframe, and both have
     one-tap destructive controls. */
  ok('neither app may be framed (CSP)', /frame-ancestors 'none'/.test(headers), null);
  ok('  and for older browsers too', /X-Frame-Options:\s*DENY/i.test(headers), null);

  ok('MIME sniffing is off', /X-Content-Type-Options:\s*nosniff/i.test(headers), null);
  ok('referrers do not leak paths cross-origin', /Referrer-Policy:/i.test(headers), null);
  ok('HTTPS is pinned', /Strict-Transport-Security:/i.test(headers), null);

  /* THE DRIVER MUST KEEP GEOLOCATION. A Permissions-Policy that switched it off
     would silently kill live location on the one app that needs it. */
  ok('drivers keep geolocation', /geolocation=\(self\)/.test(headers), null);
  ok('  and the things HSF never uses are switched off',
     /camera=\(\)/.test(headers) && /microphone=\(\)/.test(headers), null);

  ok('there is a CSP', /Content-Security-Policy:/i.test(headers), null);
  ok('  and it does not fall back to unsafe-inline for scripts',
     !/script-src[^;]*'unsafe-inline'/.test(headers), null);
  ok('  nor to unsafe-eval anywhere', !/unsafe-eval/.test(headers), null);
  ok('  objects are off', /object-src 'none'/.test(headers), null);

  /* WHAT MUST NOT BREAK. */
  ok('the service worker is allowed', /worker-src 'self'/.test(headers), null);
  ok('the PWA manifest is allowed', /manifest-src 'self'/.test(headers), null);
  ok('Google Maps script is allowed', /script-src[^;]*maps\.googleapis\.com/.test(headers), null);
  ok('  and its tiles', /img-src[^;]*gstatic/.test(headers), null);
  ok('  and its network calls', /connect-src[^;]*googleapis/.test(headers), null);
  ok('the API is reachable from the page', /connect-src 'self'/.test(headers), null);
}

console.log('\n== the inline boot script hash matches the script ==');
{
  /* IF THIS DRIFTS, THE DRIVER APP DOES NOT BOOT. The whole point of hashing
     the inline script instead of allowing unsafe-inline is that a change has to
     be deliberate — so the drift has to be caught here, not on a phone at a
     barn on Saturday morning. */
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  ok('the driver app has an inline boot script', !!m, null);
  if (m) {
    const want = 'sha256-' + createHash('sha256').update(m[1]).digest('base64');
    ok('and the CSP hashes exactly that script', headers.includes(want),
       { expected: want, inHeaders: (headers.match(/sha256-[A-Za-z0-9+/=]+/) || [])[0] });
  }
}

/* ==========================================================================
   2. PROTECTED ENDPOINTS ANSWER NOTHING WITHOUT A REAL TOKEN
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the live half of this suite needs one)');
  failures++;
  console.log('FAIL the live half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

console.log('\n== nothing is readable without a device token ==');
{
  for (const [what, path] of [['the order book', '/api/operator/orders'],
                              ['the money', '/api/operator/money'],
                              ['the roster', '/api/operator/roster'],
                              ['system health', '/api/operator/system-status']]) {
    const r = await raw(path);
    eq('  ' + what + ' refuses an anonymous read', r.status, 401);
  }
  const w = await raw('/api/operator/orders', { method: 'POST', body: { customer_name: 'X' } });
  eq('  and an anonymous write', w.status, 401);
}

console.log('\n== a PIN is not a credential ==');
{
  /* THE INVARIANT THIS PROTECTS. The Operator once had a local 4-digit PIN (removed in 5.0H.134).
     A short number must never be accepted as a bearer token: knowing four digits would be knowing
     the business. */
  for (const guess of ['1234', '0000', '9999']) {
    const r = await raw('/api/operator/orders', { token: guess });
    eq('  the PIN "' + guess + '" is not a token', r.status, 401);
  }
  const bad = await raw('/api/operator/orders', { token: 'hsfo_' + 'x'.repeat(40) });
  eq('  and neither is a token-shaped guess', bad.status, 401);
}

console.log('\n== a driver token is not an operator token ==');
{
  const d = await raw('/api/operator/drivers', { method: 'POST', token: OP, body: {
    display_name: 'Auth Probe ' + (Date.now() % 100000),
    phone: '(555) 044-' + String(Date.now()).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverToken = d.data && d.data.device_token;
  ok('a driver device token was issued', !!driverToken, d.status);

  if (driverToken) {
    for (const [what, path] of [['the order book', '/api/operator/orders'],
                                ['the money', '/api/operator/money'],
                                ['the roster', '/api/operator/roster']]) {
      const r = await raw(path, { token: driverToken });
      ok('  a driver cannot read ' + what, r.status === 401 || r.status === 403,
         { status: r.status });
    }
    /* And the operator token is not a driver identity either. */
    const asDriver = await raw('/api/driver/route/current', { token: OP });
    ok('  and an operator token is not a driver', asDriver.status !== 200,
       { status: asDriver.status });
  }
}

console.log('\n== nothing secret is in what the browser downloads ==');
{
  for (const path of ['/operator/operator.js', '/app.js', '/operator/index.html']) {
    const t = await fetch(API + path).then((r) => r.text()).catch(() => '');
    ok('  no operator token in ' + path, !/hsfo_[A-Za-z0-9_\-]{20,}/.test(t), null);
    ok('  no Google key in ' + path, !/AIza[0-9A-Za-z_\-]{25,}/.test(t), null);
    ok('  no owner secret in ' + path,
       !/HSF_BRIDGE_SECRET|OPERATOR_SECRET\s*=\s*['"][^'"]{10,}/.test(t), null);
  }
}

console.log('\n== a refusal explains itself without leaking ==');
{
  const r = await raw('/api/operator/orders');
  const body = JSON.stringify(r.data || {});
  ok('the 401 says something useful', body.length > 10, body.slice(0, 120));
  ok('  and echoes no credential', !/hsfo_|hsfd_|Bearer /.test(body), body.slice(0, 160));
}

console.log('\n== a phone enrolled by tapping a name is a real, revocable device and nothing more (5.0H.117) ==');
{
  const enrol = await fetch(API + '/api/operator/name-enroll', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-HSF-Test-Name-Enroll': 'ON', 'CF-Connecting-IP': '198.51.100.' + (1 + Math.floor(Math.random() * 200)) },
    body: JSON.stringify({ identity: 'OPERATOR', label: 'posture ' + Date.now() }) });
  const e = await enrol.json().catch(() => ({}));
  ok('a name tap yields an operator device token', enrol.status === 200 && /^hsfo_/.test(String(e.device_token)), enrol.status);
  const as = (t) => fetch(API + '/api/operator/orders', { headers: { Authorization: 'Bearer ' + t } }).then((r) => r.status);
  ok('  it opens the operator API', (await as(e.device_token)) === 200, null);
  ok('  a driver cannot use it the other way round (it is not a driver token)',
    (await fetch(API + '/api/driver/route/current', { headers: { Authorization: 'Bearer ' + e.device_token } })).status === 401, null);
  ok('  the PIN is still not a credential', (await as('3131')) === 401, null);
  /* operator-no-pin-1: a phone learns its OWN device id from the read it already makes on open, so SIGN OUT
     revokes the row. Only the caller's own id, and only for a caller the server already accepted. */
  const mine = await fetch(API + '/api/operator/enroll', { headers: { Authorization: 'Bearer ' + e.device_token } }).then((r) => r.json());
  eq('  GET /operator/enroll tells the device its own id', mine.this_device_id, e.device_id);
  const anon = await fetch(API + '/api/operator/enroll');
  eq('  and says nothing to a caller with no token', anon.status, 401);
  const viaSecret = await fetch(API + '/api/operator/enroll', { headers: { Authorization: 'Bearer ' + OP } }).then((r) => r.json());
  eq('  the owner secret is no device, so no id', viaSecret.this_device_id, null);
  const gone = await fetch(API + '/api/operator/enroll?id=' + encodeURIComponent(e.device_id), { method: 'DELETE', headers: { Authorization: 'Bearer ' + OP } });
  ok('  and revoking it kills it at once', gone.status === 200 && (await as(e.device_token)) === 401, gone.status);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
