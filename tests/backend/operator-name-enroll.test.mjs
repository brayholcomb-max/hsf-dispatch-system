/* OPERATOR NAME ENROLLMENT (owner-review-train-3, Operator 5.0H.117; owner decision 2026-10-08).
 *
 * "When we launch this app, it should just be: I select my name, and then I'm in." One tap on BRAY or
 * LYLE enrols the phone (POST /api/operator/name-enroll), with no owner secret and no approval. The
 * risk was told once (anyone with the link can pick a name) and the call stands. What this suite holds:
 *
 *   - the switch: unset (or anything but OFF) is ON, OFF turns it off and the endpoint then answers as
 *     an unknown path; the local test server runs OFF and a suite asks per request with
 *     X-HSF-Test-Name-Enroll (honoured only under HSF_TEST_CONTROLS);
 *   - a tap mints the same operator device token the owner-secret enrol mints, for BRAY or OPERATOR
 *     only, and the token works; the enrolment is audited OPERATOR_PAIRED_BY_NAME, never with the token;
 *   - the endpoint is POST only (everything else is 405), returns nothing that already exists, and is
 *     rate limited at 10 tries an hour per network address;
 *   - the old owner-secret enrol and the approve-from-another-phone request still work.
 *
 *   node scripts/run-targeted.mjs backend/operator-name-enroll */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const stamp = String(Date.now()).slice(-7);
let ipN = 0;
const freshIp = () => '203.0.' + (100 + Math.floor((++ipN + Number(stamp.slice(-3))) / 250) % 100) + '.' + ((ipN * 7 + Number(stamp.slice(-2))) % 250 + 1);

async function req(path, { method = 'GET', body = null, token = null, enroll = null, ip = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (enroll) headers['X-HSF-Test-Name-Enroll'] = enroll;
  if (ip) headers['CF-Connecting-IP'] = ip;
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, data, text, headers: res.headers };
}

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('No dev server on ' + API + ' - this suite needs one.');
  console.log('\nPASSED 0   FAILED 1'); process.exit(1);
}

console.log('== the switch: closed unless set to ON (security-1) ==');
{
  const { nameEnrollEnabled } = await import('../../functions/_lib/name-enroll.mjs');
  /* security-1 (owner 2026-11-29): CLOSED BY DEFAULT. Only the word ON opens it; production never sets it. */
  eq('unset is OFF (closed by default, security-1)', nameEnrollEnabled({}), false);
  eq('undefined env is OFF', nameEnrollEnabled(undefined), false);
  eq('empty is OFF', nameEnrollEnabled({ HSF_OPERATOR_NAME_ENROLL: '' }), false);
  eq('ON is ON', nameEnrollEnabled({ HSF_OPERATOR_NAME_ENROLL: 'ON' }), true);
  eq('  case and spaces do not matter for ON', nameEnrollEnabled({ HSF_OPERATOR_NAME_ENROLL: ' on ' }), true);
  eq('garbage is OFF', nameEnrollEnabled({ HSF_OPERATOR_NAME_ENROLL: 'maybe' }), false);
  eq('OFF is OFF', nameEnrollEnabled({ HSF_OPERATOR_NAME_ENROLL: 'OFF' }), false);
  eq('  case and spaces do not matter', nameEnrollEnabled({ HSF_OPERATOR_NAME_ENROLL: ' off ' }), false);
  const hdr = (v) => ({ headers: { get: (k) => (/x-hsf-test-name-enroll/i.test(k) ? v : null) } });
  eq('a header cannot switch it on where test controls are off', nameEnrollEnabled({ HSF_OPERATOR_NAME_ENROLL: 'OFF' }, hdr('ON')), false);
  eq('  nor off where test controls are off', nameEnrollEnabled({ HSF_OPERATOR_NAME_ENROLL: 'ON' }, hdr('OFF')), true);
  eq('only a test server honours the header (ON)', nameEnrollEnabled({ HSF_OPERATOR_NAME_ENROLL: 'OFF', HSF_TEST_CONTROLS: '1' }, hdr('ON')), true);
  eq('  and OFF', nameEnrollEnabled({ HSF_TEST_CONTROLS: '1' }, hdr('OFF')), false);
  const toml = readFileSync(join(ROOT, 'wrangler.toml'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  ok('production (wrangler.toml) sets no HSF_OPERATOR_NAME_ENROLL, so it is OFF', !/HSF_OPERATOR_NAME_ENROLL/.test(toml), null);
}

console.log('\n== the app asks the server whether to show the name screen ==');
{
  /* security-1: with no per-request switch, the server says closed and the endpoint is not there. (Unset
     meaning OFF is proven on the function above; the production smoke test reads the live answer.) */
  const dflt = await req('/api/operator/device-request?state=1');
  eq('no per-request switch: name_enroll is false', dflt.data && dflt.data.name_enroll, false);
  const shut = await req('/api/operator/name-enroll', { method: 'POST', body: { identity: 'BRAY', label: 'stranger' } });
  eq('  and a tap on a name gets a 404, no token', [shut.status, /hsfo_/.test(shut.text)], [404, false]);
  const on = await req('/api/operator/device-request?state=1', { enroll: 'ON' });
  eq('ON: name_enroll is true', on.data && on.data.name_enroll, true);
  const off = await req('/api/operator/device-request?state=1', { enroll: 'OFF' });
  eq('OFF: name_enroll is false', off.data && off.data.name_enroll, false);
  ok('  and the state probe still lists no device and no token', !/hsfo_/.test(on.text) && !('devices' in (on.data || {})), on.text.slice(0, 200));
}

console.log('\n== OFF: the endpoint answers as an unknown path and enrols nothing ==');
{
  const before = (await req('/api/operator/enroll', { token: ADMIN })).data.devices.length;
  const off = await req('/api/operator/name-enroll', { method: 'POST', enroll: 'OFF', ip: freshIp(), body: { identity: 'BRAY', label: 'off ' + stamp } });
  eq('404', off.status, 404);
  eq('  as an unknown API path', off.data && off.data.error && off.data.error.code, 'API_PATH_NOT_FOUND');
  ok('  with no token in it', !/hsfo_/.test(off.text), off.text.slice(0, 200));
  const offGet = await req('/api/operator/name-enroll', { method: 'GET', enroll: 'OFF' });
  eq('and a GET while OFF is the same 404, not a 405 that admits the route exists', offGet.status, 404);
  const after = (await req('/api/operator/enroll', { token: ADMIN })).data.devices.length;
  eq('and no device was made', after, before);
}

console.log('\n== ON: one tap on BRAY enrols a phone as BRAY, one tap on LYLE as OPERATOR ==');
let brayDev = null, lyleDev = null;
{
  const ip = freshIp();
  const b = await req('/api/operator/name-enroll', { method: 'POST', enroll: 'ON', ip, body: { identity: 'BRAY', label: 'QA Bray ' + stamp } });
  eq('BRAY: 200', b.status, 200);
  ok('  an operator device token', /^hsfo_/.test(String(b.data.device_token)), null);
  eq('  identity BRAY', b.data.identity, 'BRAY');
  eq('  named for the screen', b.data.display_name, 'Bray Holcomb');
  brayDev = b.data;
  const me = await req('/api/operator/enroll', { token: b.data.device_token });
  eq('  the token works and says who', [me.status, me.data.signed_in_as, me.data.via], [200, 'BRAY', 'DEVICE_TOKEN']);

  const j = await req('/api/operator/name-enroll', { method: 'POST', enroll: 'ON', ip, body: { identity: 'OPERATOR', label: 'QA Lyle ' + stamp } });
  eq('LYLE (OPERATOR): 200', j.status, 200);
  eq('  identity OPERATOR', j.data.identity, 'OPERATOR');
  lyleDev = j.data;
  const me2 = await req('/api/operator/enroll', { token: j.data.device_token });
  eq('  the token works and says who', [me2.status, me2.data.signed_in_as], [200, 'OPERATOR']);
  ok('the two tokens differ', brayDev.device_token !== lyleDev.device_token, null);

  const list = await req('/api/operator/enroll', { token: ADMIN });
  const mine = list.data.devices.filter((d) => d.id === brayDev.device_id || d.id === lyleDev.device_id);
  eq('both phones are listed for the owner to revoke', mine.length, 2);
  ok('  active, with the labels the phones gave', mine.every((d) => d.active === 1 && /QA (Bray|Lyle)/.test(d.label)), mine);

  const audit = await req('/api/operator/export?entity=audit_log', { token: ADMIN });
  const rows = (audit.data.rows || []).filter((r) => r.action === 'OPERATOR_PAIRED_BY_NAME' && (r.entity_id === brayDev.device_id || r.entity_id === lyleDev.device_id));
  eq('each enrolment is audited OPERATOR_PAIRED_BY_NAME', rows.length, 2);
  ok('  never with a token in it', !rows.some((r) => /hsfo_/.test(JSON.stringify(r))), null);
  ok('  and never with the owner secret', !JSON.stringify(rows).includes(ADMIN), null);

  const revoked = await req('/api/operator/enroll?id=' + encodeURIComponent(lyleDev.device_id), { method: 'DELETE', token: ADMIN });
  eq('a name-enrolled phone can be revoked like any other', revoked.status, 200);
  const dead = await req('/api/operator/enroll', { token: lyleDev.device_token });
  eq('  and its token stops working at once', dead.status, 401);
}

console.log('\n== only BRAY or LYLE; nothing else becomes an Operator ==');
{
  const ip = freshIp();
  for (const who of ['ADMIN', 'DRIVER', '', 'bray; DROP', null]) {
    const r = await req('/api/operator/name-enroll', { method: 'POST', enroll: 'ON', ip, body: { identity: who } });
    eq('identity ' + JSON.stringify(who) + ' is refused', r.status, 400);
    ok('  without a token', !/hsfo_/.test(r.text), null);
  }
  const lower = await req('/api/operator/name-enroll', { method: 'POST', enroll: 'ON', ip, body: { identity: 'bray' } });
  eq('lower case bray still means BRAY', [lower.status, lower.data && lower.data.identity], [200, 'BRAY']);
  const bad = await fetch(API + '/api/operator/name-enroll', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HSF-Test-Name-Enroll': 'ON', 'CF-Connecting-IP': ip }, body: '{not json' });
  eq('a body that is not JSON is a 400', bad.status, 400);
}

console.log('\n== POST only; nothing that exists is ever returned ==');
{
  const ip = freshIp();
  for (const m of ['GET', 'PUT', 'DELETE', 'PATCH']) {
    const r = await req('/api/operator/name-enroll', { method: m, enroll: 'ON', ip, body: m === 'GET' ? null : { identity: 'BRAY' } });
    eq(m + ' is 405', r.status, 405);
    eq('  and says Allow: POST', r.headers.get('allow'), 'POST');
    ok('  with no token, no device and no list in it', !/hsfo_/.test(r.text) && !/devices/.test(r.text) && !('device_token' in (r.data || {})), r.text.slice(0, 200));
  }
  const withAdmin = await req('/api/operator/name-enroll', { method: 'GET', enroll: 'ON', ip, token: ADMIN });
  eq('even the owner secret gets no list from it', [withAdmin.status, /hsfo_|devices/.test(withAdmin.text)], [405, false]);
  const ok1 = await req('/api/operator/name-enroll', { method: 'POST', enroll: 'ON', ip, body: { identity: 'BRAY', label: 'only mine ' + stamp } });
  const keys = Object.keys(ok1.data || {}).sort();
  eq('a successful POST returns only the new phone', keys, ['device_id', 'device_token', 'display_name', 'identity', 'ok']);
  const hits = (ok1.text.match(/hsfo_/g) || []).length;
  eq('  and exactly one token', hits, 1);
}

console.log('\n== ten tries an hour per network address, then 429 ==');
{
  const ip = freshIp();
  const other = freshIp();
  const codes = [];
  for (let i = 0; i < 12; i++) {
    const r = await req('/api/operator/name-enroll', { method: 'POST', enroll: 'ON', ip, body: { identity: i % 2 ? 'BRAY' : 'OPERATOR', label: 'rl ' + stamp + ' ' + i } });
    codes.push(r.status);
  }
  eq('the first ten pass', codes.slice(0, 10).every((c) => c === 200), true);
  eq('the eleventh and twelfth are 429', [codes[10], codes[11]], [429, 429]);
  const blocked = await req('/api/operator/name-enroll', { method: 'POST', enroll: 'ON', ip, body: { identity: 'BRAY' } });
  ok('  with no token in the refusal', blocked.status === 429 && !/hsfo_/.test(blocked.text), blocked.text.slice(0, 160));
  const free = await req('/api/operator/name-enroll', { method: 'POST', enroll: 'ON', ip: other, body: { identity: 'BRAY', label: 'other ip ' + stamp } });
  eq('another network address is not affected', free.status, 200);
  const badTries = [];
  const ip3 = freshIp();
  for (let i = 0; i < 11; i++) badTries.push((await req('/api/operator/name-enroll', { method: 'POST', enroll: 'ON', ip: ip3, body: { identity: 'NOPE' } })).status);
  eq('refused tries count too: ten 400s, then 429', [badTries.slice(0, 10).every((c) => c === 400), badTries[10]], [true, 429]);
  const sameIpOldPath = await req('/api/operator/enroll', { method: 'POST', body: { admin_secret: ADMIN, identity: 'BRAY', label: 'owner secret after limit ' + stamp } });
  eq('the limit does not touch the old owner-secret enrol', sameIpOldPath.status, 200);
}

console.log('\n== the old ways in still work (scripts and tests) ==');
{
  const sec = await req('/api/operator/enroll', { method: 'POST', body: { admin_secret: ADMIN, identity: 'BRAY', label: 'secret ' + stamp } });
  eq('the owner secret still enrols a phone', [sec.status, /^hsfo_/.test(String(sec.data.device_token))], [200, true]);
  const wrong = await req('/api/operator/enroll', { method: 'POST', body: { admin_secret: 'not-the-secret-' + stamp, identity: 'BRAY', label: 'x' } });
  eq('and a wrong secret is still refused', wrong.status, 401);
  const nonce = 'qa' + stamp + 'n'.repeat(30);
  const ask = await req('/api/operator/device-request', { method: 'POST', body: { identity: 'OPERATOR', nonce, device_label: 'QA asks ' + stamp } });
  eq('and a phone can still ask another to approve it', [ask.status, ask.data && ask.data.status], [200, 'PENDING']);
}

console.log('\n== the client: the name screen, no PIN for a signed-in phone, a manual sign out ==');
{
  const js = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const html = readFileSync(join(ROOT, 'operator/index.html'), 'utf8');
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  ok('the build says 5.0H.189.0 (order-photos-1, then rc-1103), driver-scorecard-1, lyle-texts-1, new-order-push-1, senior-3-1', /OPERATOR_BUILD = 'Operator 5\.0H\.189\.0'/.test(js), null);
  ok('there is no PIN anywhere in the client (operator-no-pin-1): no PIN card, no PIN field, no PIN check',
    !/id="pinCard"|id="pinInput"|id="newPin"|id="lockBtn"/.test(html) && !/function showPin|function pinHash|pinHash\(/.test(js), null);
  ok('an old PIN phone is migrated in place: same token, pinHash dropped, marked open',
    /function migratedDevice/.test(js) && /k !== 'pinHash'/.test(js) && /upgraded\.open = true/.test(js), null);
  ok('the name card has BRAY and LYLE and nothing else to tap',
    /id="nameCard"/.test(html) && /data-name-enroll="BRAY"[^>]*>BRAY</.test(html) && /data-name-enroll="OPERATOR"[^>]*>LYLE</.test(html) &&
    (html.match(/<section[^>]*id="nameCard"[\s\S]*?<\/section>/)[0].match(/<button/g) || []).length === 2, null);
  ok('  with no primary button (two equal names, so none is promoted)', !/class="[^"]*btn--primary[^"]*"[^>]*data-name-enroll/.test(html), null);
  ok('  and the heading asks Who’s using this phone', /Who&rsquo;s using this phone\?/.test(html), null);
  ok('the app shows it only when the server says name_enroll', /d\.name_enroll === true/.test(js), null);
  ok('a signed-in phone has no PIN step: open devices go straight in', /function openDirect/.test(js) && /device\.open === true/.test(js), null);
  ok('SIGN OUT OF THIS PHONE is in MORE, behind one confirm', /data-act="sign-out-phone">SIGN OUT OF THIS PHONE</.test(js) && /act === 'sign-out-phone'/.test(js), null);
  const block = css.slice(css.indexOf("WHO'S USING THIS PHONE?"));
  ok('the name screen CSS is rem only', block.length > 50 && !/\dpx/.test(block), block.slice(0, 200));
  const added = js.slice(js.indexOf('function openDirect'), js.indexOf('function enrollByName') + 2400);
  ok('no em dash in what the owner reads on the new screens', !/—/.test(html.match(/<section[^>]*id="nameCard"[\s\S]*?<\/section>/)[0]), null);
  ok('the owner secret is never sent from the name path', !/admin_secret/.test(js.slice(js.indexOf('function enrollByName'), js.indexOf('function enrollByName') + 1400)), null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
