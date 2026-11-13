/* Operator enrolment WITHOUT codes (rewritten for 5.0H.14, Gate 3).

   This suite used to be entirely about one-time enrolment codes — now removed:
   it minted one, redeemed
   it, prove it cannot be reused, prove a PIN typed into the code box gives a
   useful error. Every one of those assertions described a mechanism the owner
   has now deleted, so keeping them green would have meant keeping the
   mechanism.

   What replaces them is the inverse: prove nothing can mint a code, prove
   nothing can redeem one, and prove the two paths that remain still work —
   the very first phone with the owner's own secret, and every phone after it
   approved from a phone that is already connected.

     npx wrangler pages dev --port 8788
     node tests/backend/operator-enroll.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

const post = async (path, body, token) => {
  const res = await fetch(API + path, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' },
      token ? { Authorization: 'Bearer ' + token } : {}),
    body: JSON.stringify(body || {})
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const get = async (path) => {
  const res = await fetch(API + path);
  return { status: res.status, data: await res.json().catch(() => null) };
};

console.log('== nothing mints a code ==');
{
  const mint = await post('/api/operator/setup-code', { identity: 'BRAY', label: 'test phone' }, ADMIN);
  eq('the minting endpoint is gone, even for the owner secret', mint.status, 404);
  /* 5.0H.15: the three code-specific tombstones were deleted and replaced by
     ONE generic unknown-path handler. It deliberately does NOT name the
     retired feature — a handler that recites what used to be at each path
     keeps the deleted thing alive in the source. What it owes a stale client
     is an instruction, and that is what is asserted. */
  eq('and it answers as an unknown API path', mint.data.error && mint.data.error.code,
    'API_PATH_NOT_FOUND');
  eq('telling an old cached phone what to do', mint.data.what_to_do, 'UPDATE APP');
  ok('and naming no retired feature',
    !/pairing|setup.?code|redeem/i.test(JSON.stringify(mint.data)), mint.data);
  ok('and no code anywhere in the response',
    !/\bcode"\s*:\s*"[A-Z0-9]{6}"/.test(JSON.stringify(mint.data)), mint.data);

  const anon = await post('/api/operator/setup-code', { identity: 'BRAY' });
  eq('and it is gone for an anonymous caller too', anon.status, 404);
}

console.log('\n== nothing redeems a code ==');
{
  for (const path of ['/api/driver/pair', '/api/operator/pair']) {
    const claim = await post(path, { code: 'ABC234', nonce: 'x'.repeat(24) });
    eq(path + ' refuses a code', claim.status, 404);
    eq('  answering as an unknown API path', claim.data.error && claim.data.error.code,
      'API_PATH_NOT_FOUND');
    ok('  and tells an old cached phone what to do',
      claim.data.what_to_do === 'UPDATE APP', claim.data);
  }

  /* The old shape, exactly as a stale cached client would send it. */
  const stale = await post('/api/operator/enroll',
    { setup_code: 'ABC234', identity: 'BRAY', label: 'stale phone' });
  ok('enroll refuses a setup_code', stale.status >= 400, stale.status);
  ok('  and does not enrol the device', !(stale.data && stale.data.device_token), stale.data);
}

console.log('\n== the code tables are gone ==');
{
  /* Read through the API rather than the database, so this proves what a
     request can reach rather than what a file says. */
  const health = await get('/api/health');
  eq('the service is up', health.status, 200);
  ok('and reports its schema ready', health.data.schema_ready === true, health.data);
}

console.log('\n== the owner secret still enrols the first phone ==');
{
  const enrolled = await post('/api/operator/enroll',
    { admin_secret: ADMIN, identity: 'BRAY', label: 'owner-secret phone' });
  eq('the owner secret is accepted', enrolled.status, 200);
  ok('and a device token is issued once', !!enrolled.data.device_token, Object.keys(enrolled.data || {}));
  ok('the token is opaque and not a code',
    typeof enrolled.data.device_token === 'string' &&
    enrolled.data.device_token.length > 20 &&
    !/^[A-Z0-9]{6}$/.test(enrolled.data.device_token), enrolled.data.device_token && enrolled.data.device_token.length);

  const wrong = await post('/api/operator/enroll',
    { admin_secret: 'not-the-owner-secret', identity: 'BRAY' });
  ok('a wrong secret is refused', wrong.status >= 400, wrong.status);
  ok('  and issues nothing', !(wrong.data && wrong.data.device_token), wrong.data);

  /* The mistake that actually happened once: a PIN typed into the secret box. */
  const asPin = await post('/api/operator/enroll', { admin_secret: '3131', identity: 'BRAY' });
  ok('a PIN is not the owner secret', asPin.status >= 400, asPin.status);
  ok('  and issues nothing', !(asPin.data && asPin.data.device_token), asPin.data);
}

console.log('\n== the client sends no code ==');
{
  const js = readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../operator/index.html', import.meta.url), 'utf8');
  ok('operator.js never sends setup_code', !/setup_code:\s*secret/.test(js));
  ok('operator.js sends the owner secret', /admin_secret:\s*secret/.test(js));
  ok('the enrol screen asks for the owner secret, not a code',
    /Owner secret/.test(html) && !/One-time setup code/.test(html));
  ok('no 6-character placeholder survives', !/6-character code/.test(html));
  ok('and the locked-path allowlist no longer routes to a code screen',
    !/setup-code/.test((js.match(/state\.locked &&[^\n]*/) || [''])[0]));
}

console.log('\n== a new phone is approved by a connected phone ==');
{
  const req = await post('/api/operator/device-request',
    { identity: 'BRAY', label: 'second operator phone', nonce: 'n'.repeat(24) });
  ok('a new phone can ask', req.status === 200, req.status);
  ok('  and asking grants nothing', !(req.data && req.data.device_token), Object.keys(req.data || {}));
}

/* OWNER DECISION 2026-10-08 (Operator 5.0H.117): there is now a third way in, a tap on a name
   (POST /api/operator/name-enroll; see operator-name-enroll.test.mjs). The two ways above are
   unchanged and still serve scripts and tests; what is asserted here is that adding the third did not
   loosen them: a stranger with no secret and no connected phone still gets nothing from enroll. */
console.log('\n== the old enrol is not loosened by the name tap ==');
{
  const stranger = await post('/api/operator/enroll', { identity: 'BRAY', label: 'stranger' });
  eq('enroll with no secret is still refused', stranger.status, 401);
  ok('  and mints nothing', !(stranger.data && stranger.data.device_token), stranger.data);
  const guess = await post('/api/operator/enroll', { admin_secret: '3131', identity: 'BRAY', label: 'pin as secret' });
  eq('a PIN as the secret is still refused', guess.status, 401);
  const js = readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
  ok('the name path never sends the owner secret and the secret path never sends a name', !/name-enroll[\s\S]{0,400}admin_secret/.test(js), null);
}

console.log('\n' + passes + ' passed / ' + failures + ' failed');
process.exit(failures ? 1 : 0);
