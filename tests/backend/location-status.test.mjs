/* WHICH DRIVERS SHARE LOCATION THE WAY HSF NEEDS? (location-status-1, owner 2026-11-10)
 *
 * The owner released the HSF Driver iPhone app and wants every driver on Location "Always" with Precise Location on,
 * and to see who has not. GET /api/operator/location-status answers it, one row per active driving driver.
 *
 *   1. the verdict mapping (pure): GOOD only for the native app + Always + Precise; While Using / never answered,
 *      Precise off, off / blocked / Location Services off, web app only, unconfirmed, nothing at all
 *   2. the endpoint over the real schema, with reports written by the real driver endpoint: every driver, worst first,
 *      the native app's answer chosen over a web phone's, a revoked phone not heard, splitters and inactive drivers
 *      not listed, points counted for 7 days without practice runs, precision read from native fixes only
 *   3. it NEVER returns a position: no lat / lng key, no coordinate value, from any table
 *   4. it is read-only: run against a database that refuses anything but SELECT, and nothing changes
 *   5. it needs the Operator: no token, no answer
 *   6. the Operator screen asks for it on Drivers & trucks, rem not px
 *
 * Memory tier: the real schema, the real endpoints, no server.
 *
 *   node tests/backend/location-status.test.mjs
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as locationPost } from '../../functions/api/driver/location.js';
import { recordLocationPermission } from '../../functions/_lib/location-permission.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* Loaded so a tree without them reports failures rather than crashing. */
const LS = await import('../../functions/_lib/location-status.mjs').catch((e) => { console.log(String(e)); return null; });
const EP = await import('../../functions/api/operator/location-status.js').catch((e) => { console.log(String(e)); return null; });
ok('the location-status module exists', !!LS);
ok('the location-status endpoint exists', !!EP && typeof EP.onRequestGet === 'function');
const ls = LS || { locationVerdict: () => ({}), locationStatus: async () => ({ drivers: [] }), chooseReport: () => null };
const get = EP ? EP.onRequestGet : async () => new Response('{}', { status: 500 });

const today = businessToday();
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const DAY = 86400000;
/* Coordinates no other number in the answer could be: if either string appears, a position leaked. */
const LAT = 34.271946, LNG = -84.130587;

console.log('\n== 1. the verdict mapping ==');
{
  const V = (state, more = {}) => ls.locationVerdict({ driverName: 'Silas Fixture',
    report: state ? { state, at: iso(), device_id: 'dev_x' } : null, ...more });
  const nat = (permission, extra = {}) => ({ provider: 'NATIVE_BACKGROUND', permission, ...extra });
  const web = (permission, extra = {}) => ({ provider: 'WEB_FOREGROUND', permission, ...extra });
  const rough = [{ accuracy_m: 3200 }, { accuracy_m: 3100 }, { accuracy_m: 3300 }];
  const tight = [{ accuracy_m: 9 }];
  const native = { at: iso(), provider: 'NATIVE_BACKGROUND' };
  const webPt = { at: iso(), provider: 'WEB_FOREGROUND' };

  eq('native app, Always, Precise (the phone says) = GOOD', V(nat('ALWAYS', { precision: 'PRECISE' })).verdict, 'GOOD');
  eq('native app, Always, precise read from a tight native fix = GOOD', V(nat('ALWAYS'), { nativeSamples: tight }).verdict, 'GOOD');
  eq('  and says where the precision came from', V(nat('ALWAYS'), { nativeSamples: tight }).report.precision_basis, 'FIXES');
  eq('  the phone’s own word wins over rough fixes', V(nat('ALWAYS', { precision: 'PRECISE' }), { nativeSamples: rough }).verdict, 'GOOD');
  const wiu = V(nat('WHEN_IN_USE', { precision: 'PRECISE' }));
  eq('While Using = NEEDS_ALWAYS', wiu.verdict, 'NEEDS_ALWAYS');
  ok('  in plain words', wiu.says === 'iPhone app is on While Using, needs Always', wiu.says);
  ok('  with the Settings path from judgeLocation', /Settings > HSF Driver > Location > Always, and Precise Location on/.test(wiu.tell || ''), wiu.tell);
  eq('never answered the question = NEEDS_ALWAYS', V(nat('NOT_DETERMINED')).verdict, 'NEEDS_ALWAYS');
  const ap = V(nat('ALWAYS', { precision: 'APPROXIMATE' }));
  eq('Always but Precise off (the phone says) = NEEDS_PRECISE', ap.verdict, 'NEEDS_PRECISE');
  ok('  in plain words', ap.says === 'Precise Location is off (Always is on)', ap.says);
  eq('Always, three rough native fixes = NEEDS_PRECISE', V(nat('ALWAYS'), { nativeSamples: rough }).verdict, 'NEEDS_PRECISE');
  eq('  While Using AND approximate: Always first (worst first, as judgeLocation ranks)', V(nat('WHEN_IN_USE'), { nativeSamples: rough }).verdict, 'NEEDS_ALWAYS');
  eq('native app, location off = DENIED', V(nat('DENIED')).verdict, 'DENIED');
  eq('native app, blocked by a restriction = DENIED', V(nat('RESTRICTED')).verdict, 'DENIED');
  const svc = V(nat('ALWAYS', { services: 'OFF' }));
  eq('Location Services off for the whole phone = DENIED', svc.verdict, 'DENIED');
  ok('  and says so', svc.says === 'Location Services is off on his phone', svc.says);
  const wo = V(web('GRANTED'), { lastPoint: webPt });
  eq('only the web app has reported = WEB_ONLY', wo.verdict, 'WEB_ONLY');
  ok('  in plain words', /^Not on the iPhone app yet \(web app only, location allowed while open\)$/.test(wo.says), wo.says);
  eq('the web app blocked is still WEB_ONLY (the fix is the iPhone app)', V(web('DENIED')).verdict, 'WEB_ONLY');
  eq('web positions and no answer at all = WEB_ONLY', V(null, { lastPoint: webPt }).verdict, 'WEB_ONLY');
  eq('a web report says nothing about native precision', V(web('GRANTED', { precision: 'PRECISE' }), { lastPoint: native,
    nativePoints: true }).report.precision, 'UNKNOWN');
  const un = V(nat('ALWAYS'));
  eq('native app on Always, no precision and no fixes = UNCONFIRMED, never GOOD', un.verdict, 'UNCONFIRMED');
  ok('  and says what is not confirmed', un.says === 'iPhone app; Precise not confirmed yet', un.says);
  eq('native app that reports no permission = UNCONFIRMED', V(nat('UNKNOWN', { precision: 'PRECISE' })).verdict, 'UNCONFIRMED');
  eq('native positions, no answer, tight fixes = UNCONFIRMED (Always not said)', V(null, { lastPoint: native, nativeSamples: tight }).verdict, 'UNCONFIRMED');
  eq('native positions, no answer, rough fixes = NEEDS_PRECISE', V(null, { lastPoint: native, nativeSamples: rough }).verdict, 'NEEDS_PRECISE');
  const nd = V(null);
  eq('nothing at all = NO_DATA', nd.verdict, 'NO_DATA');
  ok('  in plain words', nd.says === 'Nothing from his phone yet', nd.says);
  eq('  with no report', nd.report, null);

  const both = [
    { state: web('GRANTED'), at: iso(1000), device_id: 'dev_web' },
    { state: nat('ALWAYS', { precision: 'PRECISE' }), at: iso(5 * DAY), device_id: 'dev_app' }];
  eq('chooseReport: the native app’s answer over a newer web phone’s', (ls.chooseReport(both) || {}).device_id, 'dev_app');
  eq('  the newest when none is native', (ls.chooseReport([{ state: web('PROMPT'), at: iso(9000), device_id: 'a' },
    { state: web('GRANTED'), at: iso(10), device_id: 'b' }]) || {}).device_id, 'b');
  eq('  none: null', ls.chooseReport([]), null);
}

/* ------------------------------------------------------------------ fixtures */
async function driver(raw, id, name, { role = 'DRIVER', active = 1, devices = ['a'] } = {}) {
  const ts = iso();
  ins(raw, 'drivers', { id: 'drv_' + id, display_name: name, phone: '(555) 010-0144', active, training_status: 'READY',
    driver_tier: 1, role, created_at: ts, updated_at: ts });
  for (const d of devices) {
    ins(raw, 'driver_devices', { id: 'dev_' + id + d, driver_id: 'drv_' + id,
      device_token_hash: await sha256Hex('tok_' + id + d), active: 1, created_at: ts });
  }
}
const say = async (db, tok, report) => (await (await locationPost({ request: new Request('https://x/api/driver/location', {
  method: 'POST', headers: { Authorization: 'Bearer tok_' + tok, 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'PERMISSION', ...report }) }), env: { HSF_DB: db }, params: {}, waitUntil: () => {} })).json());
let seq = 0;
/* One tracking session with its points. Each point: [msAgo, accuracy_m, quality]. */
function session(raw, driverId, { provider, practice = 0, points = [] }) {
  const sid = 'trs_' + (++seq);
  const newest = points.length ? Math.min(...points.map((p) => p[0])) : null;
  const date = addDays(today, -Math.floor((newest || 0) / DAY));
  ins(raw, 'driver_tracking_sessions', { id: sid, driver_id: driverId, delivery_date: date, started_at: iso(newest + 3600000),
    started_by: 'DEPARTED', ended_at: iso(newest), ended_by: 'ROUTE_COMPLETE', provider, is_practice: practice,
    sample_count: points.length, last_sample_at: newest === null ? null : iso(newest), last_lat: LAT, last_lng: LNG,
    last_accuracy_m: 9, created_at: iso(), updated_at: iso() });
  for (const [ago, acc, quality = 'GOOD'] of points) {
    ins(raw, 'driver_locations', { id: 'loc_' + (++seq), session_id: sid, driver_id: driverId, delivery_date: date,
      recorded_at: iso(ago), received_at: iso(ago), lat: LAT, lng: LNG, accuracy_m: acc, source: provider === 'NATIVE_BACKGROUND' ? 'NATIVE' : 'WEB',
      quality, created_at: iso() });
  }
}
const opGet = async (db, token = 't') => {
  const res = await get({ request: new Request('https://x/api/operator/location-status', { headers: token ? { Authorization: 'Bearer ' + token } : {} }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' }, params: {}, waitUntil: () => {} });
  return { status: res.status, body: await res.json().catch(() => null) };
};

console.log('\n== 2. the endpoint, over the real schema ==');
const { raw, db } = freshDb();
await driver(raw, 'good', 'ZZ Ann Good');
await say(db, 'gooda', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS', precision: 'PRECISE', services: 'ON', low_power: 'OFF' });
session(raw, 'drv_good', { provider: 'NATIVE_BACKGROUND', points: [[2 * DAY + 600000, 8], [2 * DAY, 7], [8 * DAY, 9]] });
session(raw, 'drv_good', { provider: 'NATIVE_BACKGROUND', practice: 1, points: [[3600000, 8], [3500000, 8]] });

await driver(raw, 'wiu', 'ZZ Ben While');
await say(db, 'wiua', { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE', precision: 'PRECISE' });

await driver(raw, 'rough', 'ZZ Cal Rough');
await say(db, 'rougha', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' });
session(raw, 'drv_rough', { provider: 'NATIVE_BACKGROUND', points: [[DAY + 3000, 3200], [DAY + 2000, 3100], [DAY + 1000, 3300]] });
/* A tight WEB fix after them must not make the native app precise. */
session(raw, 'drv_rough', { provider: 'WEB_FOREGROUND', points: [[DAY, 6]] });

await driver(raw, 'off', 'ZZ Dan Off');
await say(db, 'offa', { provider: 'NATIVE_BACKGROUND', permission: 'DENIED' });

await driver(raw, 'web', 'ZZ Eli Web');
await say(db, 'weba', { provider: 'WEB_FOREGROUND', permission: 'GRANTED' });
session(raw, 'drv_web', { provider: 'WEB_FOREGROUND', points: [[3 * DAY, 15], [3 * DAY - 60000, 14, 'QUARANTINED']] });

await driver(raw, 'none', 'ZZ Fay None', { devices: [] });

await driver(raw, 'unc', 'ZZ Gus Unconfirmed');
await say(db, 'unca', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' });

/* Two phones: the old web pairing reported LAST, the iPhone app earlier. The app's answer speaks for him. */
await driver(raw, 'two', 'ZZ Hal Two', { devices: ['app', 'web'] });
await recordLocationPermission(db, { driverId: 'drv_two', deviceId: 'dev_twoapp', now: iso(2 * DAY),
  report: { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS', precision: 'PRECISE' } });
await recordLocationPermission(db, { driverId: 'drv_two', deviceId: 'dev_twoweb', now: iso(1000),
  report: { provider: 'WEB_FOREGROUND', permission: 'GRANTED' } });

/* A revoked phone's answer is not his answer. */
await driver(raw, 'rev', 'ZZ Ian Revoked');
await say(db, 'reva', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS', precision: 'PRECISE' });
raw.prepare(`UPDATE driver_devices SET active = 0 WHERE id = 'dev_reva'`).run();

/* Practice only: no production positions. */
await driver(raw, 'prac', 'ZZ Jay Practice');
session(raw, 'drv_prac', { provider: 'NATIVE_BACKGROUND', practice: 1, points: [[60000, 8]] });

await driver(raw, 'split', 'ZZ Ken Splitter', { role: 'SPLITTER' });
await driver(raw, 'gone', 'ZZ Lou Inactive', { active: 0 });
await driver(raw, 'both', 'ZZ Mose Both', { role: 'BOTH' });
await say(db, 'botha', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS', precision: 'APPROXIMATE' });

const before = raw.prepare(`SELECT (SELECT COUNT(*) FROM audit_log) AS a, (SELECT COUNT(*) FROM driver_locations) AS l,
  (SELECT COUNT(*) FROM driver_tracking_sessions) AS s`).get();
const { status, body } = await opGet(db);
eq('GET answers 200', status, 200);
const rows = (body && body.drivers) || [];
const by = Object.fromEntries(rows.map((r) => [r.name, r]));
const V = (n) => (by[n] || {}).verdict;
eq('every active driving driver, one row each (no splitter, no inactive driver)', rows.map((r) => r.name).sort(),
  ['ZZ Ann Good', 'ZZ Ben While', 'ZZ Cal Rough', 'ZZ Dan Off', 'ZZ Eli Web', 'ZZ Fay None', 'ZZ Gus Unconfirmed',
    'ZZ Hal Two', 'ZZ Ian Revoked', 'ZZ Jay Practice', 'ZZ Mose Both']);
eq('Ann: native, Always, Precise = GOOD', V('ZZ Ann Good'), 'GOOD');
eq('  her report as the phone said it', by['ZZ Ann Good'] && by['ZZ Ann Good'].report && {
  provider: by['ZZ Ann Good'].report.provider, permission: by['ZZ Ann Good'].report.permission,
  precision: by['ZZ Ann Good'].report.precision, services: by['ZZ Ann Good'].report.services,
  low_power: by['ZZ Ann Good'].report.low_power },
  { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS', precision: 'PRECISE', services: 'ON', low_power: 'OFF' });
ok('  with when it was sent', by['ZZ Ann Good'] && /^\d{4}-\d{2}-\d{2}T/.test(by['ZZ Ann Good'].report.reported_at || ''), by['ZZ Ann Good']);
eq('  2 points in the last 7 days (8 days ago and practice runs not counted)', by['ZZ Ann Good'] && by['ZZ Ann Good'].points_7d, 2);
eq('  last point: 2 days ago, native (the practice run later is not his work)', by['ZZ Ann Good'] && by['ZZ Ann Good'].last_point &&
  { at: by['ZZ Ann Good'].last_point.at.slice(0, 13), provider: by['ZZ Ann Good'].last_point.provider },
  { at: iso(2 * DAY).slice(0, 13), provider: 'NATIVE_BACKGROUND' });
eq('  one paired phone', by['ZZ Ann Good'] && by['ZZ Ann Good'].devices, 1);
eq('Ben: While Using = NEEDS_ALWAYS', V('ZZ Ben While'), 'NEEDS_ALWAYS');
eq('Cal: Always, rough native fixes (a tight web fix ignored) = NEEDS_PRECISE', V('ZZ Cal Rough'), 'NEEDS_PRECISE');
eq('  precision read from the fixes', by['ZZ Cal Rough'] && by['ZZ Cal Rough'].report && by['ZZ Cal Rough'].report.precision_basis, 'FIXES');
eq('  4 good points this week (both apps count)', by['ZZ Cal Rough'] && by['ZZ Cal Rough'].points_7d, 4);
eq('Dan: native, location off = DENIED', V('ZZ Dan Off'), 'DENIED');
eq('Eli: web app only = WEB_ONLY', V('ZZ Eli Web'), 'WEB_ONLY');
eq('  1 good point (a quarantined fix is not counted)', by['ZZ Eli Web'] && by['ZZ Eli Web'].points_7d, 1);
eq('  last point from the web app', by['ZZ Eli Web'] && by['ZZ Eli Web'].last_point && by['ZZ Eli Web'].last_point.provider, 'WEB_FOREGROUND');
eq('Fay: no phone, nothing = NO_DATA', V('ZZ Fay None'), 'NO_DATA');
eq('  0 phones, no report, no point, 0 points', by['ZZ Fay None'] && [by['ZZ Fay None'].devices, by['ZZ Fay None'].report,
  by['ZZ Fay None'].last_point, by['ZZ Fay None'].points_7d], [0, null, null, 0]);
eq('Gus: native Always, precision not known = UNCONFIRMED', V('ZZ Gus Unconfirmed'), 'UNCONFIRMED');
eq('Hal: two phones, the iPhone app’s answer wins over a newer web one = GOOD', V('ZZ Hal Two'), 'GOOD');
eq('  2 phones', by['ZZ Hal Two'] && by['ZZ Hal Two'].devices, 2);
eq('Ian: only a revoked phone answered = NO_DATA', V('ZZ Ian Revoked'), 'NO_DATA');
eq('Jay: practice positions only = NO_DATA', V('ZZ Jay Practice'), 'NO_DATA');
eq('Mose (splitter + driver): approximate = NEEDS_PRECISE', V('ZZ Mose Both'), 'NEEDS_PRECISE');
eq('worst first, GOOD last', rows.map((r) => r.verdict),
  ['DENIED', 'NEEDS_ALWAYS', 'NEEDS_PRECISE', 'NEEDS_PRECISE', 'WEB_ONLY', 'UNCONFIRMED', 'NO_DATA', 'NO_DATA', 'NO_DATA', 'GOOD', 'GOOD']);
eq('counts by verdict', body && body.counts,
  { DENIED: 1, NEEDS_ALWAYS: 1, NEEDS_PRECISE: 2, WEB_ONLY: 1, UNCONFIRMED: 1, NO_DATA: 3, GOOD: 2 });
ok('every row says itself in plain words', rows.every((r) => typeof r.says === 'string' && r.says.length > 5 && !/_/.test(r.says)),
  rows.map((r) => r.says));

console.log('\n== 3. it never returns a position ==');
{
  const text = JSON.stringify(body);
  ok('no lat / lng / latitude / longitude key anywhere', !/"(lat|lng|lon|latitude|longitude|last_lat|last_lng|from_lat|from_lng)"\s*:/i.test(text));
  ok('no coordinate value anywhere (neither the points’ nor the sessions’ last position)',
    text.indexOf(String(LAT)) === -1 && text.indexOf(String(LNG)) === -1 && text.indexOf('34.27') === -1 && text.indexOf('84.13') === -1);
  const src = readFileSync(join(ROOT, 'functions/_lib/location-status.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('the module never names a position column', !/\b(lat|lng|last_lat|last_lng|latitude|longitude)\b/.test(src));
  ok('  and never SELECT * (a new column cannot leak in)', !/SELECT\s+\*|\.\*/i.test(src));
}

console.log('\n== 4. it is read-only ==');
{
  const after = raw.prepare(`SELECT (SELECT COUNT(*) FROM audit_log) AS a, (SELECT COUNT(*) FROM driver_locations) AS l,
    (SELECT COUNT(*) FROM driver_tracking_sessions) AS s`).get();
  eq('no audit row, no point, no session written by the GET', after, before);
  /* A database that throws on any statement that is not a SELECT. */
  const seen = [];
  const guard = (sql) => { seen.push(sql); if (!/^\s*SELECT\b/i.test(sql)) throw new Error('not a SELECT: ' + sql.slice(0, 60)); };
  const ro = { prepare: (sql) => { guard(sql); return db.prepare(sql); }, batch: () => { throw new Error('batch'); } };
  let err = null, res = null;
  try { res = await LS.locationStatus(ro); } catch (e) { err = e; }
  ok('locationStatus runs on a SELECT-only database', !err && res && res.drivers && res.drivers.length === rows.length, String(err));
  ok('  every statement it prepared was a SELECT', seen.length > 0 && seen.every((s) => /^\s*SELECT\b/i.test(s)), seen.length);
  const src = readFileSync(join(ROOT, 'functions/_lib/location-status.mjs'), 'utf8') +
    readFileSync(join(ROOT, 'functions/api/operator/location-status.js'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
  ok('no INSERT / UPDATE / DELETE / audit / planner in the code', !/\b(INSERT|UPDATE|DELETE|REPLACE)\b|audit\(|recordLocationPermission|solve|plan/i.test(code));
  ok('the endpoint has no POST', !EP.onRequestPost && !EP.onRequest);
}

console.log('\n== 5. it needs the Operator ==');
{
  const none = await opGet(db, null);
  eq('no token: 401', none.status, 401);
  const wrong = await opGet(db, 'nope');
  eq('a wrong token: 401', wrong.status, 401);
  ok('  and says nothing about anybody', !JSON.stringify(wrong.body || {}).includes('ZZ '));
}

console.log('\n== 6. the Operator screen ==');
{
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  ok('Drivers & trucks asks for it', /api\('\/operator\/location-status'\)/.test(op));
  ok('  into its own section, beside the roster (the roster is not replaced)', /id="locStatusBody"/.test(op) && /id="rosterBody"/.test(op));
  const block = (css.match(/\/\* LOCATION SHARING \(location-status-1[\s\S]*?\/\* END LOCATION SHARING \*\//) || [''])[0];
  ok('  its CSS exists', block.length > 0);
  ok('  in rem, never a px font', block.length > 0 && !/font(-size)?\s*:[^;]*\d+px/i.test(block));
  ok('Operator 5.0H.180.0', /OPERATOR_BUILD = 'Operator 5\.0H\.180\.0'/.test(op));
  ok('prod-read allows the read', /\\\/api\\\/operator\\\/location-status\$/.test(readFileSync(join(ROOT, 'scripts/prod-read.mjs'), 'utf8')));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
