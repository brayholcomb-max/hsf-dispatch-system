/* THE TWO HOLES STAY SHUT (security-1, owner 2026-11-29).
 *
 * Until security-1 the live app had two ways in for a stranger with the link:
 *
 *   1. OPERATOR NAME-TAP. POST /api/operator/name-enroll handed a full Operator token (every customer, every
 *      price, all the money) to anyone who posted a name, because the switch was ON unless set to OFF.
 *   2. DRIVER AUTO-PAIR. POST /api/driver/pair-request wrote the request already APPROVED, so any phone could
 *      pick any driver and read that driver's route: customers' names, phones and addresses.
 *
 * The owner's decisions: name-tap is closed; a new driver phone waits as PENDING until an Operator approves it;
 * phones already paired keep working; wrong owner secrets are refused and rate limited.
 *
 * WHAT THIS SUITE PROVES, against a local server:
 *
 *   A. EVERY data and action endpoint (every file under functions/api, every method it exports) refuses with
 *      401 or 403: an anonymous caller, a made-up driver token, a made-up Operator token, a phone whose request
 *      is still PENDING (it holds only its nonce), and a revoked phone. Operator endpoints also refuse a real
 *      driver token. The few endpoints that are public by design are listed by name, each with its reason, and
 *      checked for what they must never hand out.
 *   B. Operator login: a wrong secret is refused (typed on the card or sent as a bearer), and after ten wrong
 *      tries an address is refused even the right secret, with 429, while a phone already signed in from that
 *      same address keeps working.
 *   C. Existing paired devices still work: an Operator phone, a driver phone issued by the Operator, and a
 *      driver phone approved through the new flow.
 *
 *   node scripts/run-targeted.mjs backend/security-closure
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb } from './_memory-db.mjs';
import { onRequestPost as pairAskPost } from '../../functions/api/driver/pair-request.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b }); }

async function call(path, { method = 'GET', token = null, body = undefined, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h,
    body: body === undefined ? (method === 'GET' || method === 'HEAD' ? undefined : '{}') : JSON.stringify(body) });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, text, data };
}
const rand = (n = 40) => Array.from(crypto.getRandomValues(new Uint8Array(n)))
  .map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' - this suite needs one.');
  console.log('\nPASSED 0   FAILED 1'); process.exit(1);
}

/* ------------------------------------------------------------------ the callers */

const stamp = String(Date.now()).slice(-7);
const mkDriver = async (name) => {
  const r = await call('/api/operator/drivers', { method: 'POST', token: OP, body: {
    display_name: name + ' ' + stamp, phone: '(555) 01' + stamp.slice(-1) + '-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  return r.data && r.data.driver_id;
};
const ask = (driverId, nonce, label = 'Sweep iPhone') =>
  call('/api/driver/pair-request', { method: 'POST', body: { driver_id: driverId, nonce, device_label: label } });
const poll = (nonce) => call('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce));
const decide = (id, action = 'APPROVE') =>
  call('/api/operator/pair-requests', { method: 'POST', token: OP, body: { request_id: id, kind: 'DRIVER', action } });

const DRV = await mkDriver('Sweep Driver');
ok('a driver to pair as', !!DRV);

/* A phone still waiting: it holds a nonce and nothing else. */
const pendingNonce = 'sweep' + rand(30);
const pendingAsk = await ask(DRV, pendingNonce, 'Pending iPhone');
eq('a new phone asks and waits', [pendingAsk.status, pendingAsk.data && pendingAsk.data.status], [200, 'PENDING']);
const pendingPoll = await poll(pendingNonce);
ok('  and its poll hands over nothing', pendingPoll.data && pendingPoll.data.status === 'PENDING' &&
  !/hsfd_|hsfo_/.test(pendingPoll.text), pendingPoll.text.slice(0, 200));

/* An approved phone, then revoked. */
const revNonce = 'sweep' + rand(30);
const revAsk = await ask(DRV, revNonce, 'Revoked iPhone');
await decide(revAsk.data.request_id);
const revGot = await poll(revNonce);
const revokedToken = revGot.data && revGot.data.device_token;
ok('a phone approved, to revoke', /^hsfd_/.test(String(revokedToken || '')), revGot.data && revGot.data.status);
const revoke = await call('/api/operator/driver-devices?id=' + encodeURIComponent(revGot.data.device_id), { method: 'DELETE', token: OP });
ok('  and revoked', revoke.data && revoke.data.revoked === true, revoke.data);

/* A live, approved driver phone (used against Operator endpoints, and in part C). */
const liveNonce = 'sweep' + rand(30);
const liveAsk = await ask(DRV, liveNonce, 'Live iPhone');
await decide(liveAsk.data.request_id);
const liveGot = await poll(liveNonce);
const liveDriverToken = liveGot.data && liveGot.data.device_token;
ok('a live approved driver phone', /^hsfd_/.test(String(liveDriverToken || '')));

const CALLERS = [
  { who: 'anonymous', token: null },
  { who: 'a made-up driver token', token: 'hsfd_' + rand(43) },
  { who: 'a made-up Operator token', token: 'hsfo_' + rand(43) },
  { who: 'a PENDING phone (its nonce)', token: pendingNonce },
  { who: 'a revoked phone', token: revokedToken },
  { who: 'a four-digit PIN', token: '3131' }
];

/* ------------------------------------------------------------------ the endpoints */

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}
const API_DIR = join(ROOT, 'functions/api');
const files = walk(API_DIR).map((p) => relative(API_DIR, p).replace(/\\/g, '/')).sort();
const methodsOf = (src) => {
  const m = new Set();
  for (const x of src.matchAll(/export\s+(?:const|async\s+function|function)\s+onRequest(Get|Post|Put|Patch|Delete)?\b/g)) {
    if (!x[1]) { m.add('GET'); m.add('POST'); m.add('DELETE'); } else m.add(x[1].toUpperCase());
  }
  return [...m];
};
const urlOf = (rel) => '/api/' + rel.replace(/\.js$/, '').replace(/\[\[?[^\]]+\]?\]/g, 'zz_none');

/* PUBLIC BY DESIGN. Each is here with its reason and is checked below for what it must never hand out. */
const PUBLIC = {
  'health.js': 'liveness only',
  '[[catchall]].js': 'the unknown-path answer',
  'driver/pair-request.js': 'a phone with no credential asks to pair (PENDING until an Operator approves)',
  'operator/device-request.js': 'an Operator phone with no credential asks to be approved',
  'operator/name-enroll.js': 'closed: answers as an unknown path',
  'push/latest.js': 'a service worker proves itself with its own push endpoint, a capability URL',
  'driver/push-latest.js': 'the same, for a driver phone: its own push endpoint, never a customer',
  'quo/webhook.js': 'Quo signs its webhook; an unsigned call is refused',
  'intake/bridge.js': 'GET reports which order sources exist (no orders); POST needs the bridge secret',
  'reviews/bridge.js': 'needs the bridge secret',
  'review/enter.js': 'answers only in a review world (env, host allow-list and a database marker)',
  'test/backdate.js': 'test controls only, and an Operator',
  'test/nudge-arrival.js': 'test controls only, and an Operator',
  'test/writes.js': 'test controls only, and an Operator'
};

console.log('\n== A. every data and action endpoint refuses a caller with no valid credential ==');
const REFUSED = new Set([401, 403]);
let swept = 0;
const leaks = [];
for (const rel of files) {
  if (PUBLIC[rel]) continue;
  const src = readFileSync(join(API_DIR, rel), 'utf8');
  const methods = methodsOf(src);
  const operatorSide = rel.startsWith('operator/');
  for (const method of methods) {
    const callers = operatorSide ? CALLERS.concat([{ who: 'a real driver token', token: liveDriverToken }]) : CALLERS;
    for (const c of callers) {
      const r = await call(urlOf(rel), { method, token: c.token });
      swept++;
      if (!REFUSED.has(r.status) || /hsfd_|hsfo_/.test(r.text)) leaks.push({ endpoint: method + ' ' + urlOf(rel), caller: c.who, status: r.status });
    }
  }
}
ok('every request to every protected endpoint answered 401 or 403 with nothing in it (' + swept + ' requests over ' +
   files.filter((f) => !PUBLIC[f]).length + ' endpoints)', leaks.length === 0, leaks.slice(0, 25));
ok('  and the sweep covered the whole API (at least 150 endpoint files)', files.length >= 150, files.length);

console.log('\n== A2. the public endpoints hand out nothing they should not ==');
{
  for (const rel of Object.keys(PUBLIC)) ok('  ' + rel + ' is public because: ' + PUBLIC[rel], files.includes(rel), rel);

  const names = await call('/api/driver/pair-request?names=1');
  ok('the driver name list carries only short names and ids',
     names.status === 200 && (names.data.drivers || []).every((d) => Object.keys(d).sort().join(',') === 'display_name,driver_id') &&
     !/\(\d{3}\)|\d{3}-\d{4}|address|customer/i.test(names.text), names.text.slice(0, 160));
  const shut = await call('/api/operator/name-enroll', { method: 'POST', body: { identity: 'BRAY', label: 'stranger' } });
  eq('a tap on an Operator name is an unknown path, with no token', [shut.status, /hsfo_/.test(shut.text)], [404, false]);
  const opAsk = await call('/api/operator/device-request', { method: 'POST', body: { identity: 'BRAY', nonce: 'opsweep' + rand(30), device_label: 'stranger' } });
  ok('an Operator phone that asks gets no token', !/hsfo_/.test(opAsk.text), opAsk.text.slice(0, 160));
  const intakeGet = await call('/api/intake/bridge');
  const srcs = (intakeGet.data && intakeGet.data.sources) || [];
  ok('the intake bridge GET carries no order rows: sources only', srcs.every((x) => !('customer_name' in x) && !('address' in x) && !('rows' in x)), Object.keys(srcs[0] || {}));
  const intakePost = await call('/api/intake/bridge', { method: 'POST', body: { rows: [] } });
  ok('the intake bridge POST needs the bridge secret', REFUSED.has(intakePost.status), intakePost.status);
  const reviewsGet = await call('/api/reviews/bridge');
  ok('the reviews bridge needs the bridge secret', REFUSED.has(reviewsGet.status), reviewsGet.status);
  const hook = await call('/api/quo/webhook', { method: 'POST', body: { type: 'message.received' } });
  ok('an unsigned Quo webhook is refused or not set up, never applied', [401, 503].includes(hook.status), hook.status);
  const enter = await call('/api/review/enter', { method: 'POST', body: {} });
  ok('review entry is closed outside a review world', !/hsfo_|hsfd_/.test(enter.text) && enter.status >= 400, enter.status);
  for (const t of ['test/backdate', 'test/nudge-arrival', 'test/writes']) {
    const r = await call('/api/' + t, { method: t === 'test/writes' ? 'GET' : 'POST' });
    ok('  /api/' + t + ' refuses an anonymous caller even here', REFUSED.has(r.status) || r.status === 404, r.status);
    ok('  and is off wherever test controls are off', /testControlsEnabled\(context\.env\)/.test(readFileSync(join(API_DIR, t + '.js'), 'utf8')));
  }
}

console.log('\n== A3. a pending phone sees nothing, and an approval is what lets it in ==');
{
  for (const p of ['/api/driver/route/current', '/api/driver/readiness', '/api/driver/location', '/api/driver/truck']) {
    const r = await call(p, { token: pendingNonce });
    ok('  pending phone on ' + p + ' -> 401/403', REFUSED.has(r.status), r.status);
  }
  const still = await poll(pendingNonce);
  eq('  it is still waiting', still.data && still.data.status, 'PENDING');
  await decide(pendingAsk.data.request_id, 'DENY');
  const denied = await poll(pendingNonce);
  ok('  denied, it hears DENIED and gets no token', denied.data && denied.data.status === 'DENIED' && !/hsfd_/.test(denied.text), denied.text.slice(0, 120));
}

/* ------------------------------------------------------------------ B. Operator login */

console.log('\n== B. a wrong Operator secret is refused, and guessing is rate limited ==');
{
  const ip = '203.0.113.' + (10 + Math.floor(Math.random() * 200));
  const other = '198.51.100.' + (10 + Math.floor(Math.random() * 200));
  const limited = (addr) => ({ 'X-HSF-Test-Limits': 'ON', 'CF-Connecting-IP': addr });

  const typedWrong = await call('/api/operator/enroll', { method: 'POST', headers: limited(ip),
    body: { admin_secret: 'not-the-secret-' + rand(20), identity: 'BRAY', label: 'guess' } });
  eq('a wrong secret typed on the card is refused', typedWrong.status, 401);
  ok('  with no token', !/hsfo_/.test(typedWrong.text));
  const bearerWrong = await call('/api/operator/today', { token: 'not-the-secret-' + rand(20), headers: limited(ip) });
  eq('a wrong secret as a bearer is refused', bearerWrong.status, 401);

  const codes = [];
  for (let i = 0; i < 9; i++) {
    const r = await call('/api/operator/enroll', { method: 'POST', headers: limited(ip),
      body: { admin_secret: 'guess-' + i + '-' + rand(20), identity: 'BRAY', label: 'guess' } });
    codes.push(r.status);
  }
  eq('wrong tries 3 to 10 are refused 401 (ten in all)', codes.slice(0, 8).every((c) => c === 401), true);
  eq('  the eleventh is 429', codes[8], 429);
  const rightButLocked = await call('/api/operator/enroll', { method: 'POST', headers: limited(ip),
    body: { admin_secret: OP, identity: 'BRAY', label: 'locked out' } });
  eq('once locked, even the right secret from that address is 429', rightButLocked.status, 429);
  ok('  with no token', !/hsfo_/.test(rightButLocked.text));
  const bearerLocked = await call('/api/operator/drivers', { token: OP, headers: limited(ip) });
  eq('  and the right secret as a bearer from that address is 429 too', bearerLocked.status, 429);

  const fromElsewhere = await call('/api/operator/drivers', { token: OP, headers: limited(other) });
  eq('the right secret from another address still works', fromElsewhere.status, 200);

  /* A phone already signed in is a device token, not a secret: never limited. */
  const enrolled = await call('/api/operator/enroll', { method: 'POST', headers: limited(other),
    body: { admin_secret: OP, identity: 'OPERATOR', label: 'Sweep Operator phone ' + stamp } });
  const opDevice = enrolled.data && enrolled.data.device_token;
  ok('an Operator phone enrolled with the right secret', /^hsfo_/.test(String(opDevice || '')), enrolled.status);
  const fromLocked = await call('/api/operator/drivers', { token: opDevice, headers: limited(ip) });
  eq('  keeps working from the locked address', fromLocked.status, 200);
  const deviceWrong = await call('/api/operator/drivers', { token: 'hsfo_' + rand(43), headers: limited(other) });
  eq('a made-up device token is refused 401, and is not counted as a secret guess', deviceWrong.status, 401);
  const stillOther = await call('/api/operator/drivers', { token: OP, headers: limited(other) });
  eq('  (the other address is still not locked)', stillOther.status, 200);
  if (enrolled.data && enrolled.data.device_id) {
    await call('/api/operator/enroll?id=' + encodeURIComponent(enrolled.data.device_id), { method: 'DELETE', token: OP });
  }
}

/* ------------------------------------------------------------------ C. existing phones */

console.log('\n== C. phones paired before this change keep working ==');
{
  /* An Operator-issued driver phone: the path every phone paired before the one-tap era took, and what a
     phone paired today holds (a driver_devices row and its token). Nothing in security-1 touches those rows. */
  const issued = await call('/api/operator/drivers', { method: 'POST', token: OP, body: {
    display_name: 'Sweep Existing ' + stamp, phone: '(555) 019-' + stamp.slice(-4), training_status: 'READY',
    driver_tier: 1, issue_device: true } });
  const issuedToken = issued.data && (issued.data.device_token || (issued.data.device && issued.data.device.token));
  ok('a phone issued by the Operator', /^hsfd_/.test(String(issuedToken || '')), Object.keys(issued.data || {}));
  const r1 = await call('/api/driver/route/current', { token: issuedToken });
  /* No route is planned for these drivers today, so "loads" is 200 with a route or 404 with none: either way let in. */
  ok('  is still let in to its route', r1.status === 200 || r1.status === 404, r1.status);
  const r2 = await call('/api/driver/route/current', { token: liveDriverToken });
  ok('a phone approved through the new flow is let in to its route', r2.status === 200 || r2.status === 404, r2.status);
  const r3 = await call('/api/operator/today', { token: OP });
  eq('the owner secret still opens the Operator', r3.status, 200);
}

console.log('\n== D. "my name is not on the list" cannot fill the Operator queue ==');
{
  /* In process, on a fresh database: the live answer is the same either way by design, so the bound is read from
     the obligations it wrote. */
  const { raw, db } = freshDb();
  const askUnlisted = (name, ip, ua = 'Sweep UA ' + rand(6)) => pairAskPost({
    request: new Request('https://x/api/driver/pair-request', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, 'User-Agent': ua },
      body: JSON.stringify({ unlisted_name: name, device_label: 'Sweep phone' }) }),
    env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
  const open = () => raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'DRIVER_NOT_ON_ROSTER'`).get().n;
  const answers = [];
  for (let i = 0; i < 6; i++) {
    const r = await askUnlisted('Zed Sweeper' + 'abcdef'[i], '198.51.100.7');
    answers.push(r.status + ':' + JSON.stringify(await r.json().catch(() => null)));
  }
  eq('one address, six different names, a new browser each time: three asks reach the Operator', open(), 3);
  ok('  and every answer reads the same (nothing says it was cut off)', new Set(answers).size === 1, answers);
  await askUnlisted('Zed Otheraddress', '198.51.100.8');
  eq('  another address is still heard', open(), 4);
  for (let i = 0; i < 40; i++) await askUnlisted('Zed Many ' + i, '203.0.113.' + (i + 1));
  eq('twenty open asks in all, however many addresses', open(), 20);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
