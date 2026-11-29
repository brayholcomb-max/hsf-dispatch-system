/* ALERTS ON THE DRIVER'S OWN PHONE (driver-push-1, owner 2026-10-17).
 *
 * Owner: "make sure the app can send notifications to the drivers. Make it easy for them." Then: "the driver alert
 * should just be the morning of the day before so they're ready, and then another one the night before too."
 *
 *   1. a driver phone subscribes (its own table, its own driver, moved when the phone is re-paired, off on revoke)
 *   2. ROUTE_READY / ROUTE_CHANGED: only the driver whose route it is, only when what he sees changed, once
 *   3. quiet hours hold a route notice until 7 AM; the newest version supersedes a held one
 *   4. DAY_BEFORE at 9 AM the day before, once; not before 9; not right after a route notice
 *   5. NIGHT_BEFORE at 7 PM only for a driver who has not prepared (Lyle's gear-card detection), once; held by
 *      quiet hours it expires rather than saying "tomorrow" on the day
 *   6. the owner's switches: a kind switched off sends nothing; no signing key sends nothing (and waits)
 *   7. what the lock screen says: his own alert, once per phone, never another driver's, never a customer
 *   8. the test alert, the rules catalogue, the notifier heartbeat and the approval hook
 *
 * Memory tier: the real schema, the real modules and endpoints, no server. The clock is passed in (a far-future
 * Friday and the Saturday after it) and the push service is a recording fetch.
 *
 *   node tests/backend/driver-push.test.mjs */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { addDays, businessInstant } from '../../functions/_lib/business-date.mjs';
import { writeRules, readRules, recipientsFor, defaultRules, normalizeRules, NOTIFY_KINDS, DRIVER_NOTIFY_KINDS,
  isDriverKind } from '../../functions/_lib/notify-rules.mjs';
import { onRequestPost as phoneReadyPost } from '../../functions/api/driver/phone-ready.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* Loaded so a tree without them reports failures rather than crashing. */
const DN = await import('../../functions/_lib/driver-notify.mjs').catch((e) => { console.log(e); return null; });
const SUB = await import('../../functions/api/driver/push-subscription.js').catch(() => null);
const LATEST = await import('../../functions/api/driver/push-latest.js').catch(() => null);
const TEST = await import('../../functions/api/driver/push-test.js').catch(() => null);
ok('the driver-notify module and the three driver endpoints exist', !!(DN && SUB && LATEST && TEST));
if (!(DN && SUB && LATEST && TEST)) { console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 0`); process.exit(1); }
const { KINDS } = DN;

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV_KEYED = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };

/* The push service: records which endpoint was poked, answers 201 (or what a test asks for). */
const hits = [];
let pushStatus = 201;
const pushFetch = async (url) => { hits.push(String(url)); return { status: pushStatus }; };
const take = () => hits.splice(0, hits.length).sort();

const FRI = '2031-03-07', SAT = addDays(FRI, 1), SUN = addDays(SAT, 1);
const at = (date, hhmm) => Date.parse(businessInstant(date, hhmm));
const iso = () => new Date().toISOString();

const { raw, db } = freshDb();
const ENV = { HSF_DB: db, ...ENV_KEYED };

async function driver(id, name) {
  const ts = iso();
  ins(raw, 'drivers', { id: 'drv_' + id, display_name: name, phone: '(555) 010-01' + String(10 + id.length), active: 1,
    training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: 'drv_' + id, device_token_hash: await sha256Hex('tok_' + id),
    active: 1, created_at: ts });
}
let orderN = 0;
function route(id, date, { barn = '7:00 AM', stops = 2, version = 1 } = {}) {
  const ts = iso();
  const rid = 'rte_' + id + '_' + date;
  ins(raw, 'routes', { id: rid, route_date: date, driver_id: 'drv_' + id, status: 'APPROVED', version,
    created_at: ts, updated_at: ts, approved_at: ts, planned_schedule_json: JSON.stringify({ starts_at_barn: barn }) });
  for (let i = 1; i <= stops; i++) {
    const oid = 'ord_' + (++orderN);
    ins(raw, 'orders', { id: oid, canonical_key: 'k_' + oid, customer_name: 'ZZ Customer ' + oid, phone: '(555) 010-0188',
      address: orderN + ' Fixture Rd', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED', requested_date: date,
      planned_date: date, amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
    ins(raw, 'route_stops', { id: 'stp_' + oid, route_id: rid, order_id: oid, stop_sequence: i, load_index: 1,
      status: 'PENDING', created_at: ts, updated_at: ts });
  }
  return rid;
}
const ctx = (id, url, { method = 'GET', body } = {}) => ({
  request: new Request('https://x' + url, { method, headers: { ...(id ? { Authorization: 'Bearer tok_' + id } : {}),
    'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
  env: ENV, params: {}, waitUntil: () => {} });
const call = async (fn, c) => { const r = await fn(c); return { status: r.status, data: await r.json().catch(() => null) }; };
const subscribe = (id, endpoint) => call(SUB.onRequestPost, ctx(id, '/api/driver/push-subscription', { method: 'POST',
  body: { endpoint, keys: { p256dh: 'p_' + id, auth: 'a_' + id } } }));
const rows = (sql, ...b) => raw.prepare(sql).all(...b);
const notices = (driverId) => rows(`SELECT kind, status, subject_key, title, body, url, last_error FROM driver_notifications
  WHERE driver_id = ? AND kind <> 'DRIVER_TEST' ORDER BY created_at, rowid`, driverId);

await driver('silas', 'ZZ Silas Fixture');
await driver('bowman', 'ZZ Bowman Fixture');
await driver('cole', 'ZZ Cole Fixture');

/* =================================================================== 1 */
console.log('\n== 1. a driver phone subscribes: its own table, its own driver ==');
{
  eq('no device token, no subscription', (await subscribe(null, 'https://push.test/x')).status, 401);
  eq('  a made-up endpoint is refused', (await subscribe('silas', 'ftp://nope')).status, 400);
  const a = await subscribe('silas', 'https://push.test/silas');
  ok('Silas’s phone subscribes', a.status === 200 && a.data.on === true, a);
  await subscribe('bowman', 'https://push.test/bowman');
  await subscribe('cole', 'https://push.test/cole');
  eq('  stored against his driver and his paired phone, in the driver table',
    rows(`SELECT driver_id, driver_device_id, active FROM driver_push_subscriptions WHERE endpoint = 'https://push.test/silas'`),
    [{ driver_id: 'drv_silas', driver_device_id: 'dev_silas', active: 1 }]);
  eq('  and never in the Operator’s push_subscriptions', rows(`SELECT COUNT(*) AS n FROM push_subscriptions`)[0].n, 0);
  await subscribe('silas', 'https://push.test/silas');
  eq('  the same phone again is the same row', rows(`SELECT COUNT(*) AS n FROM driver_push_subscriptions WHERE driver_id = 'drv_silas'`)[0].n, 1);
  const g = await call(SUB.onRequestGet, ctx('silas', '/api/driver/push-subscription?endpoint=' + encodeURIComponent('https://push.test/silas')));
  ok('  GET says this phone is on, and returns no keys or endpoint', g.data.this_phone.on === true && !/p_silas|push\.test/.test(JSON.stringify(g.data)), g.data);
  const other = await call(SUB.onRequestGet, ctx('bowman', '/api/driver/push-subscription?endpoint=' + encodeURIComponent('https://push.test/silas')));
  eq('  another driver asking about Silas’s endpoint hears "not yours/off"', other.data.this_phone.on, false);
  /* A spare phone: subscribe, then Lyle revokes it. */
  await driver('spare', 'ZZ Spare Fixture');
  await subscribe('spare', 'https://push.test/spare');
  raw.prepare(`UPDATE driver_devices SET active = 0 WHERE id = 'dev_spare'`).run();
  const d = await call(SUB.onRequestDelete, ctx('cole', '/api/driver/push-subscription?endpoint=' + encodeURIComponent('https://push.test/cole')));
  ok('  Cole turns alerts off (SWITCH DRIVER does this)', d.status === 200 &&
    rows(`SELECT active FROM driver_push_subscriptions WHERE endpoint = 'https://push.test/cole'`)[0].active === 0);
  await subscribe('cole', 'https://push.test/cole');
}

/* =================================================================== 2 */
console.log('\n== 2. ROUTE_READY / ROUTE_CHANGED: only his, only when it changed, once ==');
/* live-track-1's GO reminder (barn time + 10 min, no GO) is its own suite (location-effortless); it is off here so the
   fixture days' routes, which never record a departure, do not buzz in the counts below. */
await writeRules(db, { quiet: { on: true, start: '21:00', end: '07:00' }, kinds: { DRIVER_GO_REMINDER: { on: false } } }, { actor: 'TEST' });
const silasSat = route('silas', SAT, { barn: '7:00 AM' });
const bowmanSat = route('bowman', SAT, { barn: '8:10 AM' });
{
  const now = at(FRI, '15:00');
  const r1 = await DN.noteRouteApprovals(db, SAT, { now });
  eq('the day is approved: a READY for each driver on it', r1.raised.map((x) => x.driver_id + ':' + x.kind).sort(),
    ['drv_bowman:DRIVER_ROUTE_READY', 'drv_silas:DRIVER_ROUTE_READY']);
  const d1 = await DN.deliverDriverAlerts(db, ENV, { now, fetchImpl: pushFetch });
  eq('  each goes to that driver’s phone and nobody else’s', take(), ['https://push.test/bowman', 'https://push.test/silas']);
  ok('  both SENT', d1.sent === 2, d1);
  const s = notices('drv_silas')[0] || {};
  eq('  Silas’s words: the day, his barn-by time (7:00 rounded down, 15 early), one thing to do',
    [s.title, s.body, s.url], ['Your route for tomorrow is ready', 'Be at the barn by 6:45 AM. Tap to see it.', '#/home']);
  eq('  Bowman’s barn time is his own (8:10 -> 7:45)', (notices('drv_bowman')[0] || {}).body, 'Be at the barn by 7:45 AM. Tap to see it.');
  ok('  no customer anywhere in what a driver is sent', rows(`SELECT title, body FROM driver_notifications`)
    .every((r) => !/Customer|Fixture Rd|\(555\)|\$/.test(r.title + r.body)));

  const r2 = await DN.noteRouteApprovals(db, SAT, { now: now + 60000 });
  await DN.deliverDriverAlerts(db, ENV, { now: now + 60000, fetchImpl: pushFetch });
  eq('a re-approval that changed nothing: nothing raised, nothing sent', [r2.raised.length, take().length], [0, 0]);

  /* Lyle swaps the order of Silas's two stops and re-approves (version 2). Bowman's route is untouched. */
  raw.prepare(`UPDATE route_stops SET stop_sequence = 3 - stop_sequence WHERE route_id = ?`).run(silasSat);
  raw.prepare(`UPDATE routes SET version = 2 WHERE id = ?`).run(silasSat);
  const r3 = await DN.noteRouteApprovals(db, SAT, { now: now + 120000 });
  eq('Silas’s stops changed order: CHANGED for Silas only', r3.raised.map((x) => x.driver_id + ':' + x.kind), ['drv_silas:DRIVER_ROUTE_CHANGED']);
  await DN.deliverDriverAlerts(db, ENV, { now: now + 120000, fetchImpl: pushFetch });
  eq('  only Silas’s phone buzzes', take(), ['https://push.test/silas']);
  eq('  "changed"', (notices('drv_silas')[1] || {}).title, 'Your route for tomorrow changed');

  /* The barn time moves: that is a change he must hear. A minutes-only drift of a stop is not. */
  raw.prepare(`UPDATE routes SET version = 3, planned_schedule_json = ? WHERE id = ?`).run(JSON.stringify({ starts_at_barn: '6:30 AM' }), silasSat);
  const r4 = await DN.noteRouteApprovals(db, SAT, { now: now + 180000 });
  eq('his barn time moved: CHANGED', r4.raised.map((x) => x.kind), ['DRIVER_ROUTE_CHANGED']);
  await DN.deliverDriverAlerts(db, ENV, { now: now + 180000, fetchImpl: pushFetch });
  take();
  raw.prepare(`UPDATE route_stops SET planned_arrival_min = 600 WHERE route_id = ?`).run(silasSat);
  raw.prepare(`UPDATE routes SET version = 4 WHERE id = ?`).run(silasSat);
  eq('a stop’s planned minute drifting is not a change to buzz about', (await DN.noteRouteApprovals(db, SAT, { now: now + 240000 })).raised.length, 0);

  const before = take().length;
  await DN.deliverDriverAlerts(db, ENV, { now: now + 300000, fetchImpl: pushFetch });
  eq('  and nothing already sent is ever sent again', [before, take().length], [0, 0]);
  eq('a day already past is never announced', (await DN.noteRouteApprovals(db, addDays(FRI, -1), { now })).raised.length, 0);
}

/* =================================================================== 3 */
console.log('\n== 3. quiet hours hold a route notice until 7 AM; the newest version wins ==');
const silasSun = route('silas', SUN, { barn: '9:00 AM' });
{
  const night = at(FRI, '22:10');
  await DN.noteRouteApprovals(db, SUN, { now: night });
  const d = await DN.deliverDriverAlerts(db, ENV, { now: night, fetchImpl: pushFetch });
  ok('approved at 10:10 PM: HELD, nothing buzzes', d.held === 1 && take().length === 0, d);
  /* 11 PM: Lyle changes it again before anybody was told. */
  raw.prepare(`UPDATE route_stops SET stop_sequence = 3 - stop_sequence WHERE route_id = ?`).run(silasSun);
  raw.prepare(`UPDATE routes SET version = 2 WHERE id = ?`).run(silasSun);
  await DN.noteRouteApprovals(db, SUN, { now: night + 3000000 });
  const sun = rows(`SELECT kind, status FROM driver_notifications WHERE route_date = ? ORDER BY created_at, rowid`, SUN);
  eq('  the held one is SUPERSEDED, the new one is still READY (he was never told)', sun.map((x) => x.kind + ':' + x.status),
    ['DRIVER_ROUTE_READY:SUPERSEDED', 'DRIVER_ROUTE_READY:PENDING']);
  await DN.deliverDriverAlerts(db, ENV, { now: night + 3000000, fetchImpl: pushFetch });
  eq('  still quiet at 11 PM', take().length, 0);
  await DN.deliverDriverAlerts(db, ENV, { now: at(SAT, '06:55'), fetchImpl: pushFetch });
  eq('  6:55 AM: still held', take().length, 0);
  await DN.deliverDriverAlerts(db, ENV, { now: at(SAT, '07:00'), fetchImpl: pushFetch });
  eq('  7:00 AM: ONE buzz, the newest version', take(), ['https://push.test/silas']);
  const sent = rows(`SELECT title, status FROM driver_notifications WHERE route_date = ? AND status = 'SENT'`, SUN);
  eq('  said as of the morning it went', sent.map((x) => x.title), ['Your route for tomorrow is ready']);
}

/* =================================================================== 4 */
console.log('\n== 4. DAY_BEFORE: 9 AM the day before, once ==');
{
  /* Saturday morning, for Sunday: Cole now has a Sunday route approved long ago, so his ROUTE_READY is old news. */
  route('cole', SUN, { barn: '7:30 AM' });
  raw.prepare(`INSERT INTO driver_notifications (id, driver_id, kind, subject_key, route_date, status, due_at, sent_at, created_at, updated_at)
    VALUES ('dnt_old', 'drv_cole', 'DRIVER_ROUTE_READY', 'old', ?, 'SENT', ?, ?, ?, ?)`)
    .run(SUN, new Date(at(FRI, '10:00')).toISOString(), new Date(at(FRI, '10:00')).toISOString(), iso(), iso());
  const early = await DN.raiseScheduledDriverAlerts(db, { now: at(SAT, '08:59') });
  eq('8:59 AM: nothing (the GO reminder aside: off here, raised but never sent)', early.raised.filter((r) => r.kind !== 'DRIVER_GO_REMINDER').length, 0);
  const nine = await DN.driverAlertsTick(db, ENV, { now: at(SAT, '09:00'), fetchImpl: pushFetch });
  ok('9:00 AM: raised and sent', nine.raised >= 1 && nine.sent >= 1, nine);
  const hitsNine = take();
  ok('  Cole hears it (his ready notice was a day ago)', hitsNine.includes('https://push.test/cole'), hitsNine);
  ok('  Silas does not: his Sunday route was announced at 7:00 AM, under three hours ago', !hitsNine.includes('https://push.test/silas'), hitsNine);
  ok('  Bowman has no Sunday route: nothing', !hitsNine.includes('https://push.test/bowman'), hitsNine);
  const c = rows(`SELECT title, body, url FROM driver_notifications WHERE driver_id = 'drv_cole' AND kind = 'DRIVER_DAY_BEFORE'`)[0] || {};
  eq('  his words', [c.title, c.body, c.url], ['Tomorrow you’re driving', 'Be at the barn by 7:15 AM. Tap to see your stops.', '#/stops']);
  const again = await DN.driverAlertsTick(db, ENV, { now: at(SAT, '09:15'), fetchImpl: pushFetch });
  eq('9:15 AM: once only', [again.raised, take().length], [0, 0]);
  eq('noon: no more morning alerts are raised', (await DN.raiseScheduledDriverAlerts(db, { now: at(SAT, '12:00') })).raised.length, 0);
}

/* =================================================================== 5 */
console.log('\n== 5. NIGHT_BEFORE: 7 PM, only if he has not prepared ==');
{
  /* Saturday evening, for Sunday: Silas and Cole are on. Cole did Ready for tomorrow with his gear ticked. */
  const receipt = async (id, forDate, gear) => phoneReadyPost(ctx(id, '/api/driver/phone-ready', { method: 'POST',
    body: { for_date: forDate, verdict: 'READY', reason_codes: gear ? [] : ['GEAR_NOT_CONFIRMED'] } }));
  await receipt('cole', SUN, true);
  eq('6:59 PM: nothing', (await DN.raiseScheduledDriverAlerts(db, { now: at(SAT, '18:59') })).raised.length, 0);
  const t = await DN.driverAlertsTick(db, ENV, { now: at(SAT, '19:00'), fetchImpl: pushFetch });
  eq('7:00 PM: Silas only (Cole prepared)', take(), ['https://push.test/silas']);
  const n = rows(`SELECT title, body, url FROM driver_notifications WHERE driver_id = 'drv_silas' AND kind = 'DRIVER_NIGHT_BEFORE'`)[0] || {};
  /* practice-eta-1 (owner 2026-10-21): "Tomorrow: be at the barn by H:MM. Open the app and tap Prepare for tomorrow." */
  eq('  his words: barn time, then open the app and tap Prepare for tomorrow', [n.title, n.body, n.url],
    ['Tomorrow: be at the barn by 8:45 AM', 'Open the app and tap Prepare for tomorrow.', '#/checkapp']);
  ok('  one raised', t.raised === 1, t);
  await DN.driverAlertsTick(db, ENV, { now: at(SAT, '19:15'), fetchImpl: pushFetch });
  eq('7:15 PM: once only', take().length, 0);

  /* A driver with no phone on alerts: raised, waits; turns alerts on at 8:30 PM, gets it then. */
  await driver('dale', 'ZZ Dale Fixture');
  route('dale', SUN, { barn: '7:00 AM' });
  await DN.driverAlertsTick(db, ENV, { now: at(SAT, '19:30'), fetchImpl: pushFetch });
  eq('Dale has no phone with alerts on: nothing sent, the row says why', [take().length,
    (rows(`SELECT last_error FROM driver_notifications WHERE driver_id = 'drv_dale' AND kind = 'DRIVER_NIGHT_BEFORE'`)[0] || {}).last_error],
    [0, 'NO_PHONE: he has not turned alerts on']);
  await subscribe('dale', 'https://push.test/dale');
  await DN.driverAlertsTick(db, ENV, { now: at(SAT, '20:30'), fetchImpl: pushFetch });
  ok('  he turns them on at 8:30 PM and it arrives (route ready and night before, both still true)', take().includes('https://push.test/dale'));

  /* Prepared before it could go: never sent. */
  await driver('eli', 'ZZ Eli Fixture');
  route('eli', SUN, { barn: '7:00 AM' });
  await DN.raiseScheduledDriverAlerts(db, { now: at(SAT, '20:40') });
  await subscribe('eli', 'https://push.test/eli');
  await receipt('eli', SUN, true);
  await DN.deliverDriverAlerts(db, ENV, { now: at(SAT, '20:45'), fetchImpl: pushFetch });
  const eliNight = rows(`SELECT status, last_error FROM driver_notifications WHERE driver_id = 'drv_eli' AND kind = 'DRIVER_NIGHT_BEFORE'`)[0] || {};
  eq('Eli got ready between the raise and the send: EXPIRED, never sent', [eliNight.status, eliNight.last_error], ['EXPIRED', 'he has prepared for tomorrow']);
  take();

  /* Raised in quiet hours: held, then expired at midnight, never "tomorrow" on the day. */
  await driver('finn', 'ZZ Finn Fixture');
  route('finn', SUN, { barn: '7:00 AM' });
  await subscribe('finn', 'https://push.test/finn');
  raw.prepare(`UPDATE driver_notifications SET status = 'SENT', sent_at = ? WHERE driver_id = 'drv_finn'`).run(iso());
  await DN.driverAlertsTick(db, ENV, { now: at(SAT, '21:30'), fetchImpl: pushFetch });
  const finn = rows(`SELECT status FROM driver_notifications WHERE driver_id = 'drv_finn' AND kind = 'DRIVER_NIGHT_BEFORE'`)[0] || {};
  eq('9:30 PM (quiet hours): Finn’s night-before is HELD, no buzz', [finn.status, take().length], ['HELD', 0]);
  await DN.deliverDriverAlerts(db, ENV, { now: at(SUN, '07:00'), fetchImpl: pushFetch });
  eq('  7 AM on the day: EXPIRED, not sent as "tomorrow"', [(rows(`SELECT status FROM driver_notifications WHERE driver_id = 'drv_finn' AND kind = 'DRIVER_NIGHT_BEFORE'`)[0] || {}).status,
    take().filter((h) => /finn/.test(h)).length], ['EXPIRED', 0]);
}

/* =================================================================== 6 */
console.log('\n== 6. the owner’s switches, and no signing key ==');
{
  const MON = addDays(SUN, 1);
  await driver('gil', 'ZZ Gil Fixture');
  await subscribe('gil', 'https://push.test/gil');
  route('gil', MON);
  await writeRules(db, { kinds: { DRIVER_ROUTE_READY: { on: false } } }, { actor: 'TEST' });
  await DN.noteRouteApprovals(db, MON, { now: at(SUN, '10:00') });
  await DN.deliverDriverAlerts(db, ENV, { now: at(SUN, '10:00'), fetchImpl: pushFetch });
  eq('ROUTE_READY switched off: OFF, nothing sent', [(rows(`SELECT status FROM driver_notifications WHERE driver_id = 'drv_gil'`)[0] || {}).status, take().length], ['OFF', 0]);
  await writeRules(db, { kinds: { DRIVER_ROUTE_READY: { on: true } } }, { actor: 'TEST' });

  await driver('hal', 'ZZ Hal Fixture');
  await subscribe('hal', 'https://push.test/hal');
  route('hal', MON);
  await DN.noteRouteApprovals(db, MON, { now: at(SUN, '10:05') });
  await DN.deliverDriverAlerts(db, { HSF_DB: db }, { now: at(SUN, '10:05'), fetchImpl: pushFetch });
  const hal = rows(`SELECT status, last_error FROM driver_notifications WHERE driver_id = 'drv_hal'`)[0] || {};
  eq('no signing key where it ran: nothing sent, PENDING, says which secret', [take().length, hal.status, /HSF_VAPID_PRIVATE_KEY/.test(hal.last_error || '')], [0, 'PENDING', true]);
  await DN.deliverDriverAlerts(db, ENV, { now: at(SUN, '10:20'), fetchImpl: pushFetch });
  eq('  the notifier (which holds the key) sends it on its next pass', take(), ['https://push.test/hal']);

  /* The spare phone Lyle revoked hears nothing even with a subscription row still active. */
  route('spare', MON);
  await DN.noteRouteApprovals(db, MON, { now: at(SUN, '10:30') });
  await DN.deliverDriverAlerts(db, ENV, { now: at(SUN, '10:30'), fetchImpl: pushFetch });
  eq('a revoked phone is never buzzed', take().filter((h) => /spare/.test(h)).length, 0);

  /* A push service that says the subscription is gone retires it. */
  pushStatus = 410;
  const r = await DN.sendDriverTest(db, ENV, { driverId: 'drv_gil', deviceId: 'dev_gil', fetchImpl: pushFetch });
  pushStatus = 201; take();
  ok('a 410 retires that phone’s subscription', r.ok === false &&
    rows(`SELECT active FROM driver_push_subscriptions WHERE endpoint = 'https://push.test/gil'`)[0].active === 0, r);
  await subscribe('gil', 'https://push.test/gil');
}

/* =================================================================== 7 */
console.log('\n== 7. what the lock screen says: his own alert, once per phone ==');
{
  const MON = addDays(SUN, 1);
  await driver('ike', 'ZZ Ike Fixture');
  await subscribe('ike', 'https://push.test/ike');
  route('ike', MON, { barn: '7:00 AM' });
  const now = at(SUN, '11:00');
  await DN.noteRouteApprovals(db, MON, { now });
  await DN.deliverDriverAlerts(db, ENV, { now, fetchImpl: pushFetch });
  take();
  const ask = (endpoint) => call(LATEST.onRequestPost, { request: new Request('https://x/api/driver/push-latest', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint }) }), env: ENV, params: {} });
  const a = await ask('https://push.test/ike');
  eq('Ike’s phone asks: his own alert', [a.data.title, a.data.body, a.data.url], ['Your route for tomorrow is ready', 'Be at the barn by 6:45 AM. Tap to see it.', '#/home']);
  const b = await ask('https://push.test/ike');
  eq('  asked again (no new push): the plain fallback, never a repeat', b.data.title + ' / ' + b.data.body, 'High School Firewood / Open HSF to see what changed.');
  const c = await ask('https://push.test/nobody');
  eq('  an endpoint HSF does not know: the fallback, never somebody’s alert', c.data.body, 'Open HSF to see what changed.');
  eq('  no endpoint: refused', (await ask(42)).status, 400);
  const g = await ask('https://push.test/gil');
  ok('  Gil’s phone never gets Ike’s alert', !/6:45/.test(g.data.body || ''), g.data);

  /* security-1 (owner 2026-11-29: "revoke kicks it out"). The spare phone was revoked with its subscription row still
     active; an alert for its driver goes out; the old endpoint asks. */
  const ts = iso();
  ins(raw, 'driver_notifications', { id: 'dn_spare_latest', driver_id: 'drv_spare', kind: 'DRIVER_ROUTE_READY',
    subject_key: 'sk_spare_latest', status: 'SENT', due_at: ts, title: 'Your route for tomorrow is ready',
    body: 'Be at the barn by 6:15 AM. Tap to see it.', url: '#/home', last_attempt_at: ts, created_at: ts, updated_at: ts });
  ok('  (the revoked phone’s subscription row is still active)',
    rows(`SELECT active FROM driver_push_subscriptions WHERE endpoint = 'https://push.test/spare'`)[0].active === 1);
  const sp = await ask('https://push.test/spare');
  ok('a revoked phone asking with its old endpoint gets the fallback, never its driver’s alert',
    sp.status === 200 && !/6:15/.test(sp.data.body || ''), sp.data);
  ins(raw, 'driver_notifications', { id: 'dn_ike_latest2', driver_id: 'drv_ike', kind: 'DRIVER_ROUTE_READY',
    subject_key: 'sk_ike_latest2', status: 'SENT', due_at: ts, title: 'Your route for tomorrow is ready',
    body: 'Be at the barn by 6:20 AM. Tap to see it.', url: '#/home', last_attempt_at: ts, created_at: ts, updated_at: ts });
  const ik = await ask('https://push.test/ike');
  ok('  while a paired phone still gets its own', /6:20/.test(ik.data.body || ''), ik.data);

  /* Revoking from the Operator retires the phone's subscription too. */
  const DD = await import('../../functions/api/operator/driver-devices.js');
  await driver('kim', 'ZZ Kim Fixture');
  await subscribe('kim', 'https://push.test/kim');
  const rv = await call(DD.onRequestDelete, { request: new Request('https://x/api/operator/driver-devices?id=dev_kim',
    { method: 'DELETE', headers: { Authorization: 'Bearer optok-sweep' } }), env: { ...ENV, HSF_OPERATOR_TOKEN: 'optok-sweep' },
    params: {}, waitUntil: () => {} });
  eq('the Operator revokes a phone', rv.status, 200);
  eq('  and its push subscription is retired with it',
    rows(`SELECT active FROM driver_push_subscriptions WHERE endpoint = 'https://push.test/kim'`)[0].active, 0);
}

/* =================================================================== 8 */
console.log('\n== 8. the test alert, the rules, the heartbeat, the approval hook ==');
{
  /* The endpoint sends with the real fetch: the push service is replaced for the length of the call. */
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => (/^https:\/\/push\.test\//.test(String(url)) ? pushFetch(url, opts) : realFetch(url, opts));
  const t = await call(TEST.onRequestPost, ctx('ike', '/api/driver/push-test', { method: 'POST', body: {} }));
  globalThis.fetch = realFetch;
  ok('Send me a test alert: accepted by the push service, honest about what that means', t.status === 200 &&
    t.data.accepted === 1 && t.data.delivered_proof === false, t.data);
  ok('  sent to Ike’s phone only', JSON.stringify(take()) === JSON.stringify(['https://push.test/ike']));
  hits.length = 0;
  const lock = await call(LATEST.onRequestPost, { request: new Request('https://x/api/driver/push-latest', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: 'https://push.test/ike' }) }), env: ENV, params: {} });
  eq('  and the lock screen says it is a test', lock.data.body, 'Test alert: this phone will get your HSF alerts.');
  const noKey = await call(TEST.onRequestPost, { ...ctx('ike', '/api/driver/push-test', { method: 'POST', body: {} }), env: { HSF_DB: db } });
  eq('  with no signing key: a plain refusal, not a 500', noKey.status, 400);
  await driver('jay', 'ZZ Jay Fixture');
  eq('  a driver with alerts off is told to turn them on', (await call(TEST.onRequestPost, ctx('jay', '/api/driver/push-test', { method: 'POST', body: {} }))).status, 400);

  eq('the five driver kinds, and only those', DRIVER_NOTIFY_KINDS.map((k) => k.category),
    ['DRIVER_ROUTE_READY', 'DRIVER_ROUTE_CHANGED', 'DRIVER_DAY_BEFORE', 'DRIVER_NIGHT_BEFORE', 'DRIVER_GO_REMINDER']);
  /* The owner dropped a morning-of "leave for the barn" alert (10/17); on 11/14, after three drivers drove without GO, he
     asked for one only when GO was not tapped by his barn time + 10 min (live-track-1). Still no plain morning alarm. */
  ok('  there is no morning-of "leave for the barn" kind; the only morning one is the missed-GO reminder',
     !DRIVER_NOTIFY_KINDS.some((k) => /LEAVE|MORNING_OF/.test(k.category)));
  ok('  none reaches Lyle or Bray, whatever the rules say', DRIVER_NOTIFY_KINDS.every((k) => ['OWNER', 'OPERATOR', 'BRAY', 'BOTH']
    .every((to) => recipientsFor(normalizeRules({ kinds: { [k.category]: { on: true, to } } }), k.category, 'OPERATOR').length === 0)));
  ok('  none is in the Operator catalogue', !NOTIFY_KINDS.some((k) => isDriverKind(k.category)));
  const R = defaultRules();
  ok('  on by default, and held by quiet hours by default (the GO reminder goes through: a 6 AM barn time)',
     DRIVER_NOTIFY_KINDS.every((k) => R.kinds[k.category].on && R.kinds[k.category].through_quiet === (k.category === 'DRIVER_GO_REMINDER')));
  const saved = await readRules(db);
  ok('  a save of an Operator kind leaves the driver kinds alone', saved.kinds.DRIVER_NIGHT_BEFORE.on === true);

  const { onRequestGet: rulesGet } = await import('../../functions/api/operator/notify-rules.js');
  const rg = await call(rulesGet, { request: new Request('https://x/api/operator/notify-rules', { headers: { Authorization: 'Bearer t' } }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' }, params: {} });
  ok('the rules screen lists the driver kinds separately, each going to "the driver whose route it is"', rg.status === 200 &&
    (rg.data.driver_kinds || []).length === 5 && rg.data.driver_kinds.every((k) => k.goes_to === 'DRIVER' && k.says) &&
    rg.data.kinds.every((k) => k.goes_to.every((x) => x === 'OPERATOR' || x === 'BRAY')), rg.data && rg.data.driver_kinds);

  const { onRequestGet: devicesGet } = await import('../../functions/api/operator/driver-devices.js');
  const dg = await call(devicesGet, { request: new Request('https://x/api/operator/driver-devices', { headers: { Authorization: 'Bearer t' } }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' }, params: {} });
  const byDev = new Map(((dg.data && dg.data.devices) || []).map((v) => [v.id, v.alerts_on]));
  eq('Driver Phones says, per phone, whether alerts are on (Ike yes, Jay no), and never the endpoint',
    [byDev.get('dev_ike'), byDev.get('dev_jay'), /push\.test/.test(JSON.stringify(dg.data))], [true, false, false]);

  const notifier = await import('../../workers/notifier/index.mjs');
  const out = await notifier.run({ DB: db, ...ENV_KEYED }, { now: at(SUN, '12:30') });
  ok('the notifier heartbeat runs the driver tick and reports counts only', out.ok && out.drivers && typeof out.drivers.raised === 'number' &&
    !/push\.test|ZZ /.test(JSON.stringify(out.drivers)), out.drivers);

  const plan = readFileSync(join(ROOT, 'functions/api/operator/plan.js'), 'utf8');
  ok('every approval (APPROVE & SEND, MANUAL, REPAIR) tells the drivers, after the response',
    /noteRouteApprovals\(db, date/.test(plan) && /context\.waitUntil\(driverAlerts\)/.test(plan));
  const sw = readFileSync(join(ROOT, 'service-worker.js'), 'utf8');
  ok('the Driver service worker shows a push and opens the Driver app on a tap',
    /addEventListener\('push'/.test(sw) && /api\/driver\/push-latest/.test(sw) && /addEventListener\('notificationclick'/.test(sw));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 0`);
process.exit(failures ? 1 : 0);
