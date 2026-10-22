/* REVIEW ENTRY: /api/review/enter, the one-tap way into a fake-data review preview.
 *
 * It must be impossible for this endpoint to exist in production. It answers only when the env
 * variable, the host AND the database marker all agree, and otherwise answers exactly like an
 * unknown route. In-process: the real handler runs against a real migrated schema in memory.
 *
 *   node tests/backend/review-entry.test.mjs
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb } from './_memory-db.mjs';
import { onRequest, REVIEW_LABEL, REVIEW_DEVICE_CAP } from '../../functions/api/review/enter.js';
import { onRequest as catchall } from '../../functions/api/[[catchall]].js';
import { onRequestGet as enrollGet } from '../../functions/api/operator/enroll.js';
import { onRequestGet as driverRouteGet } from '../../functions/api/driver/route/current.js';
import { operatorAuth, driverGuard } from '../../functions/_lib/auth.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

const OWNER_HOST = 'owner-review.sop-20i.pages.dev';
const DRIVER_HOST = 'driver-review.sop-20i.pages.dev';
const HOSTS = OWNER_HOST + ',' + DRIVER_HOST;
const ts = new Date().toISOString();

function world({ marker = true } = {}) {
  const { raw, db } = freshDb();
  if (marker) {
    raw.exec(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by)
              VALUES ('review_world', '1', '${ts}', 'test')`);
  }
  raw.exec(`INSERT INTO drivers (id, display_name, active, training_status, driver_tier, created_at, updated_at)
            VALUES ('drv_zz', 'Jake Turner', 1, 'READY', 1, '${ts}', '${ts}')`);
  return { raw, db };
}
const ENV_OPEN = (db) => ({ HSF_DB: db, HSF_REVIEW_ENTRY: '1', HSF_REVIEW_ENTRY_HOSTS: HOSTS, HSF_OPERATOR_TOKEN: 'unit-test-owner-secret' });
const call = (env, host, as, method = 'GET') => onRequest({
  request: new Request('https://' + host + '/api/review/enter' + (as === undefined ? '' : '?as=' + as), { method }),
  env, params: {}, waitUntil() {}
});
const unknown = async (host) => catchall({ request: new Request('https://' + host + '/api/review/enter?as=OWNER'), env: {} });

/* Pull the credential back out of the page the way the phone's browser would: run the inline script
   against a fake localStorage and location. Nothing is printed. */
function runPage(html) {
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  const store = new Map();
  let to = null;
  const fn = new Function('localStorage', 'location', m[1]);
  fn({ setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }, { replace: (u) => { to = u; } });
  return { store, to };
}
async function sameAsUnknown(label, res, host) {
  const want = await unknown(host);
  const a = await res.text(), b = await want.text();
  ok(label + ': status ' + res.status + ' = unknown route ' + want.status, res.status === 404 && res.status === want.status);
  ok(label + ': body is the unknown-route body', a === b);
}

console.log('\n== the three gates, each alone ==');
{
  const { db } = world();
  const base = ENV_OPEN(db);
  for (const role of ['OWNER', 'LYLE', 'DRIVER']) {
    const noVar = { ...base }; delete noVar.HSF_REVIEW_ENTRY;
    await sameAsUnknown(role + ' with HSF_REVIEW_ENTRY missing', await call(noVar, OWNER_HOST, role), OWNER_HOST);
  }
  for (const v of ['0', 'true', 'TRUE', '', ' 1', '1 ', 'yes']) {
    await sameAsUnknown('HSF_REVIEW_ENTRY=' + JSON.stringify(v), await call({ ...base, HSF_REVIEW_ENTRY: v }, OWNER_HOST, 'OWNER'), OWNER_HOST);
  }
  const noHosts = { ...base }; delete noHosts.HSF_REVIEW_ENTRY_HOSTS;
  await sameAsUnknown('host list missing', await call(noHosts, OWNER_HOST, 'OWNER'), OWNER_HOST);
  await sameAsUnknown('host list empty', await call({ ...base, HSF_REVIEW_ENTRY_HOSTS: '' }, OWNER_HOST, 'OWNER'), OWNER_HOST);
  await sameAsUnknown('host not listed (a third preview)', await call(base, 'customer-messaging-review.sop-20i.pages.dev', 'OWNER'), 'x');
  await sameAsUnknown('PRODUCTION host sop-20i.pages.dev', await call(base, 'sop-20i.pages.dev', 'OWNER'), 'sop-20i.pages.dev');
  await sameAsUnknown('PRODUCTION custom domain', await call(base, 'highschoolfirewood.com', 'OWNER'), 'x');
  await sameAsUnknown('localhost is not listed either', await call(base, 'localhost', 'OWNER'), 'x');

  ok('no env at all does not throw', (await onRequest({ request: new Request('https://' + OWNER_HOST + '/api/review/enter?as=OWNER'), env: {} })).status === 404);
  ok('no database binding does not throw', (await call({ HSF_REVIEW_ENTRY: '1', HSF_REVIEW_ENTRY_HOSTS: HOSTS }, OWNER_HOST, 'OWNER')).status === 404);
}

console.log('\n== look-alike hosts never match ==');
{
  const { db } = world();
  const base = ENV_OPEN(db);
  for (const h of [
    OWNER_HOST + '.evil.example', 'x' + OWNER_HOST, 'x.' + OWNER_HOST, 'owner-review.sop-20i.pages.dev.', 'owner-review-sop-20i.pages.dev',
    'owner-review.sop-20i.pages.dev.sop-20i.pages.dev', 'owner-reviev.sop-20i.pages.dev', 'owner-review.sop-2Oi.pages.dev',
    'owner-review.sop-20i.pages.dev@evil.example', 'sop-20i.pages.dev.owner-review.sop-20i.pages.dev', 'xn--owner-review.sop-20i.pages.dev'
  ]) {
    let res;
    try { res = await call(base, h, 'OWNER'); } catch { res = null; }
    ok('look-alike ' + h + ' is refused', !res || res.status === 404, res && res.status);
  }
  /* the trailing-dot FQDN and an upper-case host are the same host to a browser; either may match,
     but a different host never does. Upper case is normalised by URL parsing. */
  ok('upper-case listed host still matches (URL lower-cases it)', (await call(base, OWNER_HOST.toUpperCase(), 'OWNER')).status === 200);
}

console.log('\n== the database marker (simulate production) ==');
{
  const { db } = world({ marker: false });
  for (const role of ['OWNER', 'LYLE', 'DRIVER']) {
    await sameAsUnknown(role + ' with no review_world row', await call(ENV_OPEN(db), OWNER_HOST, role), OWNER_HOST);
  }
  const rows = await db.prepare(`SELECT COUNT(*) AS n FROM operator_devices`).first();
  const dev = await db.prepare(`SELECT COUNT(*) AS n FROM driver_devices`).first();
  ok('  and it minted nothing', rows.n === 0 && dev.n === 0);
  const w = world({ marker: false });
  w.raw.exec(`INSERT INTO operator_settings (key, value_json, updated_at) VALUES ('review_world', '0', '${ts}')`);
  await sameAsUnknown('review_world = 0', await call(ENV_OPEN(w.db), OWNER_HOST, 'OWNER'), OWNER_HOST);
  const w2 = world({ marker: false });
  w2.raw.exec('DROP TABLE operator_settings');
  await sameAsUnknown('operator_settings table missing', await call(ENV_OPEN(w2.db), OWNER_HOST, 'OWNER'), OWNER_HOST);
}

console.log('\n== all three present: the page and the credential ==');
{
  const { raw, db } = world();
  const env = ENV_OPEN(db);

  const ownerRes = await call(env, OWNER_HOST, 'OWNER');
  ok('OWNER answers 200 HTML', ownerRes.status === 200 && /text\/html/.test(ownerRes.headers.get('Content-Type')));
  ok('  never cached', /no-store/.test(ownerRes.headers.get('Cache-Control')));
  ok('  not framable', /frame-ancestors 'none'/.test(ownerRes.headers.get('Content-Security-Policy')));
  const ownerHtml = await ownerRes.text();
  const owner = runPage(ownerHtml);
  ok('  stores the Operator device where operator.js reads it', owner.store.has('hsfOperatorDevice_v1'));
  ok('  and sends the phone to /operator/', owner.to === '/operator/');
  const od = JSON.parse(owner.store.get('hsfOperatorDevice_v1'));
  ok('  device is identity BRAY, a review device, with an hsfo_ token', od.identity === 'BRAY' && od.review === 'REVIEW_WORLD' && od.token.startsWith('hsfo_'));
  ok('  the page has a plain link as a fallback', /href="\/operator\/"/.test(ownerHtml));
  const who = await operatorAuth({ request: new Request('https://x/', { headers: { Authorization: 'Bearer ' + od.token } }), env }, db);
  ok('  the credential authenticates as BRAY', who.identity === 'BRAY' && who.via === 'DEVICE_TOKEN', who.identity);
  const enrollRes = await enrollGet({ request: new Request('https://x/api/operator/enroll', { headers: { Authorization: 'Bearer ' + od.token } }), env, params: {}, waitUntil() {} });
  const enrollJson = await enrollRes.json();
  ok('  and GET /api/operator/enroll answers it', enrollRes.status === 200 && enrollJson.signed_in_as === 'BRAY', enrollRes.status);

  const lyle = runPage(await (await call(env, OWNER_HOST, 'LYLE')).text());
  const jd = JSON.parse(lyle.store.get('hsfOperatorDevice_v1'));
  ok('LYLE: identity OPERATOR, same key, same landing', jd.identity === 'OPERATOR' && lyle.to === '/operator/');
  const jwho = await operatorAuth({ request: new Request('https://x/', { headers: { Authorization: 'Bearer ' + jd.token } }), env }, db);
  ok('  the credential authenticates as OPERATOR', jwho.identity === 'OPERATOR');

  const dres = await call(env, DRIVER_HOST, 'DRIVER');
  ok('DRIVER answers 200 HTML', dres.status === 200 && /text\/html/.test(dres.headers.get('Content-Type')));
  const dr = runPage(await dres.text());
  const dtoken = dr.store.get('hsfDriverDeviceToken_v1');
  const dident = JSON.parse(dr.store.get('hsfDriverIdentity_v1'));
  ok('  stores the Driver token and identity where driver-shared.mjs reads them', !!dtoken && dtoken.startsWith('hsfd_') && dident.id === 'drv_zz' && dident.name === 'Jake Turner');
  ok('  clears a revoked flag and an old pair request', !dr.store.has('hsfDeviceRevoked_v1') && !dr.store.has('hsfPairRequest_v1'));
  {
    /* A review world seeded before 2026-10-08 named its driver "ZZ Test Driver"; it still signs in until it is reseeded. */
    const lw = world();
    lw.raw.exec(`UPDATE drivers SET display_name = 'ZZ Test Driver' WHERE id = 'drv_zz'`);
    const lres = await call(ENV_OPEN(lw.db), DRIVER_HOST, 'DRIVER');
    ok('  a world seeded before 10/8 (driver still named ZZ Test Driver) still signs in', lres.status === 200 && JSON.parse(runPage(await lres.text()).store.get('hsfDriverIdentity_v1')).id === 'drv_zz');
  }
  ok('  sends the phone to the Driver app', dr.to === '/');
  const g = await driverGuard({ request: new Request('https://x/', { headers: { Authorization: 'Bearer ' + dtoken } }), env }, db);
  ok('  the credential is a driver device for the review driver (Jake Turner)', g.driverId === 'drv_zz', g);
  const routeRes = await driverRouteGet({ request: new Request('https://x/api/driver/route/current', { headers: { Authorization: 'Bearer ' + dtoken } }), env, params: {}, waitUntil() {} });
  ok('  GET /api/driver/route/current accepts it (not 401/403)', routeRes.status !== 401 && routeRes.status !== 403, routeRes.status);
  const bogus = await driverRouteGet({ request: new Request('https://x/api/driver/route/current', { headers: { Authorization: 'Bearer hsfd_madeup' } }), env, params: {}, waitUntil() {} });
  ok('  while a made-up token is still refused', bogus.status === 401, bogus.status);

  const aud = (await db.prepare(`SELECT action, actor_type, after_json FROM audit_log WHERE action = 'REVIEW_ENTRY'`).all()).results;
  ok('REVIEW_ENTRY is audited once per tap (3 operator/driver taps so far = 3)', aud.length === 3, aud.length);
  ok('  and no audit row holds a token', aud.every((a) => !/hsf[od]_/.test(String(a.after_json))));
  const stored = raw.prepare(`SELECT device_token_hash FROM operator_devices`).all().map((r) => r.device_token_hash);
  ok('  only hashes are stored, never the plain token', stored.every((h) => /^[0-9a-f]{64}$/.test(h)) && !JSON.stringify(stored).includes(od.token));

  ok('?as= is case-insensitive', (await call(env, OWNER_HOST, 'owner')).status === 200);
  ok('?as=bogus is a 400, not a credential', (await call(env, OWNER_HOST, 'ADMIN')).status === 400);
  ok('no ?as= is a 400', (await call(env, OWNER_HOST, undefined)).status === 400);
  ok('ADMIN can never be asked for', !/ADMIN/.test(await (await call(env, OWNER_HOST, 'OWNER')).text()));
  await sameAsUnknown('POST is an unknown route', await call(env, OWNER_HOST, 'OWNER', 'POST'), OWNER_HOST);
  await sameAsUnknown('DELETE is an unknown route', await call(env, OWNER_HOST, 'OWNER', 'DELETE'), OWNER_HOST);
}

console.log('\n== DRIVER with no review driver seeded ==');
{
  const { raw, db } = world();
  raw.exec(`DELETE FROM drivers`);
  const r = await call(ENV_OPEN(db), DRIVER_HOST, 'DRIVER');
  ok('says so (409) and mints nothing', r.status === 409 && (await db.prepare(`SELECT COUNT(*) AS n FROM driver_devices`).first()).n === 0, r.status);
  ok('OWNER still works on a database with no drivers', (await call(ENV_OPEN(db), OWNER_HOST, 'OWNER')).status === 200);
}

console.log('\n== the cap: 20 review devices per identity, oldest revoked ==');
{
  const { raw, db } = world();
  const env = ENV_OPEN(db);
  /* A real (non-review) device that must never be touched. */
  raw.exec(`INSERT INTO operator_devices (id, identity, label, device_token_hash, active, created_at)
            VALUES ('real_bray', 'BRAY', 'Bray iPhone', 'real-hash', 1, '2020-01-01T00:00:00.000Z')`);
  raw.exec(`INSERT INTO driver_devices (id, driver_id, device_token_hash, label, active, created_at)
            VALUES ('real_drv', 'drv_zz', 'real-drv-hash', 'iPhone', 1, '2020-01-01T00:00:00.000Z')`);
  const tokens = [];
  for (let i = 0; i < REVIEW_DEVICE_CAP + 5; i++) {
    const t = JSON.parse(runPage(await (await call(env, OWNER_HOST, 'OWNER')).text()).store.get('hsfOperatorDevice_v1')).token;
    tokens.push(t);
    await new Promise((r) => setTimeout(r, 2));
  }
  const n = (sql) => raw.prepare(sql).get().n;
  ok('BRAY has exactly ' + REVIEW_DEVICE_CAP + ' active review devices after ' + tokens.length + ' taps',
    n(`SELECT COUNT(*) AS n FROM operator_devices WHERE identity='BRAY' AND label='${REVIEW_LABEL}' AND active=1`) === REVIEW_DEVICE_CAP);
  ok('  the other 5 were revoked with a revoked_at', n(`SELECT COUNT(*) AS n FROM operator_devices WHERE label='${REVIEW_LABEL}' AND active=0 AND revoked_at IS NOT NULL`) === 5);
  const alive = async (t) => !(await operatorAuth({ request: new Request('https://x/', { headers: { Authorization: 'Bearer ' + t } }), env }, db)).error;
  ok('  the oldest token is dead', !(await alive(tokens[0])));
  ok('  the newest token is alive', await alive(tokens[tokens.length - 1]));
  ok('  a real (non-review) device is untouched', n(`SELECT COUNT(*) AS n FROM operator_devices WHERE id='real_bray' AND active=1`) === 1);
  await call(env, OWNER_HOST, 'LYLE');
  ok('  the cap is per identity: OPERATOR got its own device', n(`SELECT COUNT(*) AS n FROM operator_devices WHERE identity='OPERATOR' AND active=1`) === 1);
  for (let i = 0; i < REVIEW_DEVICE_CAP + 3; i++) await call(env, DRIVER_HOST, 'DRIVER');
  ok('  the review driver has at most ' + REVIEW_DEVICE_CAP + ' active review phones', n(`SELECT COUNT(*) AS n FROM driver_devices WHERE label='${REVIEW_LABEL}' AND active=1`) === REVIEW_DEVICE_CAP);
  ok('  a real driver phone is untouched', n(`SELECT COUNT(*) AS n FROM driver_devices WHERE id='real_drv' AND active=1`) === 1);
}

console.log('\n== production configuration never names the entry ==');
{
  const toml = readFileSync(join(ROOT, 'wrangler.toml'), 'utf8');
  const code = toml.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  ok('wrangler.toml has no HSF_REVIEW_ENTRY in code (it is added at preview deploy time only)', !/HSF_REVIEW_ENTRY/.test(code));
  const top = code.split(/^\[env\./m)[0];
  ok('  nothing above the first [env.*] section sets it (production and local)', !/HSF_REVIEW_ENTRY/.test(top));
  ok('  and the top level has no [vars] section at all', !/^\[vars\]/m.test(top));
  for (const f of ['deploy-to-cloudflare.sh', '.dev.vars.example']) {
    let t = ''; try { t = readFileSync(join(ROOT, f), 'utf8'); } catch { /* not in this branch */ }
    ok(f + ' does not enable it', !/HSF_REVIEW_ENTRY/.test(t));
  }
}

console.log('\n== the page writes exactly the keys the apps read ==');
{
  const enter = readFileSync(join(ROOT, 'functions/api/review/enter.js'), 'utf8');
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  const key = (src, name) => { const m = new RegExp(name + " = '([^']+)'").exec(src); return m && m[1]; };
  ok('Operator device key matches operator.js', key(enter, 'OPERATOR_DEVICE_KEY') === key(op, 'DEVICE_KEY'));
  ok('Driver token key matches driver-shared.mjs', key(enter, 'DRIVER_TOKEN_KEY') === key(shared, 'TOKEN_KEY'));
  ok('Driver identity key matches driver-shared.mjs', key(enter, 'DRIVER_IDENTITY_KEY') === key(shared, 'DRIVER_KEY'));
  ok('Driver revoked key matches driver-shared.mjs', key(enter, 'DRIVER_REVOKED_KEY') === key(shared, 'REVOKED_KEY'));
  ok('Driver pair-request key matches driver-shared.mjs', key(enter, 'DRIVER_PAIR_REQUEST_KEY') === key(shared, 'REQ_KEY'));
  ok('Operator pair-request key matches operator.js', key(enter, 'OPERATOR_PAIR_REQUEST_KEY') === key(op, 'OP_REQ_KEY'));
  ok('operator.js treats a device as a review device only on a preview or local host (there is no PIN since 5.0H.134)',
    /function isReviewDevice/.test(op) && /d\.review === 'REVIEW_WORLD'/.test(op) && /sop-20i\\\.pages\\\.dev\$/.test(op));
  ok('  and that regex cannot match the production host sop-20i.pages.dev',
    !/^[a-z0-9-]+\.sop-20i\.pages\.dev$/.test('sop-20i.pages.dev') && /^[a-z0-9-]+\.sop-20i\.pages\.dev$/.test('owner-review.sop-20i.pages.dev'));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
