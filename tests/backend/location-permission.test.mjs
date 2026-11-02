/* IS THE DRIVER'S PHONE ON ALWAYS? (release-c location, owner 2026-10-16)
 *
 * Owner: "When they're getting location, we need to know if they don't have it on Always Allow or if they
 * turned it off. Very important for the operator to see and check with the guys, and he should get a
 * notification."
 *
 *   1. the phone's report: only known words are stored, nothing free-text, never a position
 *   2. the driver endpoints: PERMISSION and the readiness check store it once per change
 *   3. the judgement: Always + precise is quiet; While Using, off, blocked, approximate and sharing turned
 *      off are each one card with the words to tell him; UNKNOWN and "never reported" are quiet
 *   4. who is asked about: today's and tomorrow's approved routes, not practice, not a finished day,
 *      not a revoked phone
 *   5. TODAY: one card per driver, Lyle's, with the key a push names and one action (call him)
 *   6. the push: Lyle and Bray, once per driver per day, cleared by itself when the phone is back on Always,
 *      never to a driver or a customer
 *   7. NOW: his truck card carries the same judgement
 *
 * Memory tier: the real schema, the real endpoints, no server.
 *
 *   node tests/backend/location-permission.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { syncOperatorEvents } from '../../functions/_lib/operator-events.mjs';
import { writeRules, NOTIFY_KINDS, recipientsFor, defaultRules, cardKeysOfNeed } from '../../functions/_lib/notify-rules.mjs';
import { notificationFor } from '../../functions/_lib/notify-target.mjs';
import { isMapped, ownerOf, SHARED_TYPES } from '../../functions/_lib/task-ownership.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestPost as locationPost } from '../../functions/api/driver/location.js';
import { onRequestPost as phoneReadyPost } from '../../functions/api/driver/phone-ready.js';
import { whereTrucks } from '../../functions/_lib/where-trucks.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* The module under test, loaded so that a tree without it reports failures rather than crashing. */
const LP = await import('../../functions/_lib/location-permission.mjs').catch(() => null);
ok('the location-permission module exists', !!LP);
const lp = LP || { normalizeReport: () => ({}), judgeLocation: () => null, locationProblems: async () => [],
  precisionFromSamples: () => ({}) };

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };

const today = businessToday();
const tomorrow = addDays(today, 1);
const iso = () => new Date().toISOString();

/* One driver, one paired phone, one approved route with one customer on `date`. */
async function driverDay(raw, { id, name, date, phone = '(555) 010-0144', practice = false }) {
  const ts = iso();
  ins(raw, 'drivers', { id: 'drv_' + id, display_name: name, phone, active: 1, training_status: 'READY',
    driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: 'drv_' + id, device_token_hash: await sha256Hex('tok_' + id),
    active: 1, created_at: ts });
  ins(raw, 'orders', { id: 'ord_' + id, canonical_key: 'k_' + id, customer_name: 'ZZ Customer ' + id,
    phone: '(555) 010-0177', address: '177 Fixture Rd', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED',
    requested_date: date, planned_date: date, amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
  if (practice) {
    ins(raw, 'practice_sessions', { id: 'prs_' + id, driver_id: 'drv_' + id, started_at: ts });
  }
  ins(raw, 'routes', { id: 'rte_' + id, route_date: date, driver_id: 'drv_' + id, status: 'APPROVED', version: 1,
    created_at: ts, updated_at: ts, approved_at: ts, practice_session_id: practice ? 'prs_' + id : null });
  ins(raw, 'route_stops', { id: 'stp_' + id, route_id: 'rte_' + id, order_id: 'ord_' + id, stop_sequence: 1, load_index: 1,
    status: 'PENDING', created_at: ts, updated_at: ts });
}
const ctx = (db, id, body) => ({ request: new Request('https://x/api/driver/location', { method: 'POST',
  headers: { Authorization: 'Bearer tok_' + id, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
const tell = async (db, id, report) => (await (await locationPost(ctx(db, id, { action: 'PERMISSION', ...report }))).json());
const reportRows = (raw, id) => raw.prepare(`SELECT after_json FROM audit_log WHERE entity_type = 'device_location_permission'
  AND entity_id = ? ORDER BY created_at, rowid`).all('dev_' + id).map((r) => JSON.parse(r.after_json));
const todayBody = async (db, date) => (await (await todayGet({ request: new Request('https://x/api/operator/today' +
  (date ? '?date=' + date : ''), { headers: { Authorization: 'Bearer t' } }), env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' },
  params: {}, waitUntil: () => {} })).json());
const locCards = (body) => (body.needs_you || []).filter((n) => n.type === 'DRIVER_LOCATION_NOT_ALWAYS');

console.log('\n== 1. what the phone says, and only that ==');
{
  const n = lp.normalizeReport({ provider: 'native_background', permission: 'when_in_use', precision: 'nonsense',
    lat: 34.2, lng: -84.1, note: 'Mr. Smith at 12 Main St', services: true, low_power: 'OFF', error: 'PERMISSION_DENIED' });
  eq('known words are kept, an unknown word is UNKNOWN, nothing else survives (no position, no free text)', n,
    { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE', precision: 'UNKNOWN', services: 'UNKNOWN',
      low_power: 'OFF', error: 'PERMISSION_DENIED' });
}

console.log('\n== 2. the driver endpoints store a change once ==');
{
  const { raw, db } = freshDb();
  await driverDay(raw, { id: 'a', name: 'Silas Fixture', date: tomorrow });
  const r1 = await tell(db, 'a', { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE' });
  ok('PERMISSION is accepted with no route running', r1 && r1.ok === true && r1.recorded === true, r1);
  await tell(db, 'a', { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE' });
  eq('  the same answer again writes nothing', reportRows(raw, 'a').length, 1);
  await tell(db, 'a', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' });
  eq('  a change is a new row, newest last', reportRows(raw, 'a').map((r) => r.permission), ['WHEN_IN_USE', 'ALWAYS']);
  const ready = await (await phoneReadyPost({ request: new Request('https://x/api/driver/phone-ready', { method: 'POST',
    headers: { Authorization: 'Bearer tok_a', 'Content-Type': 'application/json' },
    body: JSON.stringify({ verdict: 'READY', reason_codes: [], location: { provider: 'NATIVE_BACKGROUND', permission: 'DENIED' } }) }),
    env: { HSF_DB: db }, params: {}, waitUntil: () => {} })).json();
  ok('the readiness check carries it too', ready && ready.location && ready.location.permission === 'DENIED', ready);
  eq('  stored on its own, as a change', reportRows(raw, 'a').map((r) => r.permission), ['WHEN_IN_USE', 'ALWAYS', 'DENIED']);
  const rdy = raw.prepare(`SELECT verdict FROM device_readiness WHERE driver_id = 'drv_a'`).get();
  eq('  and the readiness verdict is untouched by it', rdy && rdy.verdict, 'READY');
}

console.log('\n== 3. the judgement ==');
{
  const J = (state, more = {}) => lp.judgeLocation({ driverName: 'Silas Fixture', report: state ? { state, at: iso() } : null, ...more });
  const nat = (permission, extra = {}) => ({ provider: 'NATIVE_BACKGROUND', permission, ...extra });
  const web = (permission) => ({ provider: 'WEB_FOREGROUND', permission });
  eq('Always is quiet', J(nat('ALWAYS')), null);
  eq('a phone that never reported is quiet (the readiness card covers a silent phone)', J(null), null);
  eq('UNKNOWN is quiet: nothing is invented', J(nat('UNKNOWN')), null);
  const wiu = J(nat('WHEN_IN_USE'));
  eq('While Using is NOT_ALWAYS', wiu && wiu.problem, 'NOT_ALWAYS');
  ok('  and says what to tell him, in the Settings words he will see',
     wiu && /^Tell Silas: Settings > HSF Driver > Location > Always, and Precise Location on\.$/.test(wiu.tell), wiu && wiu.tell);
  ok('  in plain words', wiu && wiu.headline === 'Silas’s location is on While Using, not Always', wiu && wiu.headline);
  eq('Never / off is LOCATION_OFF', (J(nat('DENIED')) || {}).problem, 'LOCATION_OFF');
  ok('  and covers Location Services off for the whole phone', /Location Services/.test((J(nat('DENIED')) || {}).tell || ''));
  eq('a restriction is LOCATION_BLOCKED', (J(nat('RESTRICTED')) || {}).problem, 'LOCATION_BLOCKED');
  eq('not asked yet, before he leaves the barn, is quiet (the app asks at GO)', J(nat('NOT_DETERMINED')), null);
  eq('  not answered once he has left is NOT_ANSWERED', (J(nat('NOT_DETERMINED'), { departed: true }) || {}).problem, 'NOT_ANSWERED');
  eq('the web app allowed while open is quiet (the best a web page can be)', J(web('GRANTED')), null);
  const wd = J(web('DENIED'));
  eq('the web app blocked is LOCATION_OFF', wd && wd.problem, 'LOCATION_OFF');
  ok('  with the Safari words, not the app’s', wd && /Safari Websites/.test(wd.tell) && !/HSF Driver >/.test(wd.tell), wd && wd.tell);
  const rough = [{ accuracy_m: 3200 }, { accuracy_m: 3100 }, { accuracy_m: 3300 }];
  const ap = J(nat('ALWAYS'), { samples: rough });
  eq('three rough fixes in a row is APPROXIMATE (Precise Location off)', ap && ap.problem, 'APPROXIMATE');
  ok('  and the detail says how rough', ap && /about 2 mi wide/.test(ap.detail), ap && ap.detail);
  eq('one tight fix is precise: quiet', J(nat('ALWAYS'), { samples: [{ accuracy_m: 3200 }, { accuracy_m: 3100 }, { accuracy_m: 12 }] }), null);
  eq('the phone’s own word on precision wins over the fixes', (J(nat('ALWAYS', { precision: 'APPROXIMATE' })) || {}).problem, 'APPROXIMATE');
  const both = J(nat('WHEN_IN_USE'), { samples: rough });
  ok('worst first, the rest named: While Using AND approximate', both && both.problem === 'NOT_ALWAYS' &&
     /Also: he has Precise Location off/.test(both.detail), both && both.detail);
  const off = J(nat('ALWAYS'), { session: { ended_at: iso(), ended_by: 'DRIVER_STOPPED' }, departed: true });
  eq('sharing turned off by him in the app is SHARING_OFF', off && off.problem, 'SHARING_OFF');
  ok('  and tells him how to turn it back on', off && /TURN LOCATION SHARING BACK ON/.test(off.tell), off && off.tell);
  eq('the day ending is not him turning it off', J(nat('ALWAYS'), { session: { ended_at: iso(), ended_by: 'DAY_CLOSED' } }), null);
  eq('a finished day is never asked about', J(nat('DENIED'), { dayClosed: true }), null);
}

console.log('\n== 4-7. who is asked about, TODAY, the push, NOW ==');
{
  const { raw, db } = freshDb();
  /* The 7 PM wheelbarrow-and-strap alert (release-c gear) is off here: tomorrow's drivers below have no gear receipt,
     so after 7 PM Eastern it would buzz Lyle and Bray beside the location alerts this suite counts. */
  await writeRules(db, { quiet: { on: false }, kinds: { DRIVER_GEAR_NOT_CONFIRMED: { on: false } } }, { actor: 'TEST' });
  const at = iso();
  for (const [sid, ident] of [['lyle', 'OPERATOR'], ['bray', 'BRAY'], ['drv', 'DRIVER']]) {
    ins(raw, 'push_subscriptions', { id: 'sub_' + sid, identity: ident, endpoint: 'https://push.test/' + sid,
      p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
  }
  const hits = [];
  const env = { ...ENV, __fetch: null };
  const fetchImpl = async (url) => { hits.push(String(url)); return { status: 201 }; };
  globalThis.__realFetch = globalThis.__realFetch || globalThis.fetch;
  globalThis.fetch = fetchImpl;

  await driverDay(raw, { id: 'a', name: 'Silas Fixture', date: today });           // While Using, on the road today
  await driverDay(raw, { id: 'b', name: 'Cole Fixture', date: tomorrow });        // Always: quiet
  await driverDay(raw, { id: 'c', name: 'Drew Fixture', date: tomorrow });        // never reported: quiet
  await driverDay(raw, { id: 'd', name: 'Eli Fixture', date: tomorrow });         // off, tomorrow
  await driverDay(raw, { id: 'e', name: 'Finn Fixture', date: today, practice: true });   // practice: never asked
  await driverDay(raw, { id: 'f', name: 'Gus Fixture', date: today });            // day finished
  await driverDay(raw, { id: 'g', name: 'Hal Fixture', date: tomorrow });         // revoked phone
  await tell(db, 'a', { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE' });
  await tell(db, 'b', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' });
  await tell(db, 'd', { provider: 'NATIVE_BACKGROUND', permission: 'DENIED' });
  await tell(db, 'e', { provider: 'NATIVE_BACKGROUND', permission: 'DENIED' });
  await tell(db, 'f', { provider: 'NATIVE_BACKGROUND', permission: 'DENIED' });
  await tell(db, 'g', { provider: 'NATIVE_BACKGROUND', permission: 'DENIED' });
  ins(raw, 'route_day_close', { route_id: 'rte_f', driver_id: 'drv_f', delivery_date: today, closed_at: at, received_at: at,
    closed_by: 'DRIVER', created_at: at });
  raw.prepare(`UPDATE driver_devices SET active = 0 WHERE id = 'dev_g'`).run();

  const probs = await lp.locationProblems(db, {});
  eq('asked about: Silas today (While Using) and Eli tomorrow (off); nobody else',
     probs.map((p) => [p.driver_name, p.route_date === today ? 'today' : 'tomorrow', p.problem]),
     [['Silas Fixture', 'today', 'NOT_ALWAYS'], ['Eli Fixture', 'tomorrow', 'LOCATION_OFF']]);

  /* TODAY */
  const body = await todayBody(db);
  const cards = locCards(body);
  eq('TODAY: one card each for Silas and Eli', cards.map((c) => c.driver_id).sort(), ['drv_a', 'drv_d']);
  const silas = cards.find((c) => c.driver_id === 'drv_a') || {};
  eq('  Silas’s card is Lyle’s', silas.owner, 'OPERATOR');
  ok('  carries the key a push names', (silas.card_keys || []).includes('loc:rte_a'), silas.card_keys);
  ok('  the route in progress is HARD, tomorrow’s a warning',
     silas.severity === 'HARD' && (cards.find((c) => c.driver_id === 'drv_d') || {}).severity === 'WARN');
  ok('  says what is wrong and what to tell him', silas.title === 'Silas’s location is on While Using, not Always' &&
     /Settings > HSF Driver > Location > Always/.test(silas.recommended_action || ''), [silas.title, silas.recommended_action]);
  ok('  and carries his number for the one action (call him) and what his phone said',
     silas.driver_phone === '(555) 010-0144' && silas.location_phone && silas.location_phone.permission === 'WHEN_IN_USE', silas);
  ok('the card type is mapped, Lyle’s, and not a shared card', isMapped('DRIVER_LOCATION_NOT_ALWAYS') &&
     ownerOf({ type: 'DRIVER_LOCATION_NOT_ALWAYS' }).owner === 'OPERATOR' && !SHARED_TYPES.has('DRIVER_LOCATION_NOT_ALWAYS'));
  eq('  and its key is the push’s', cardKeysOfNeed({ type: 'DRIVER_LOCATION_NOT_ALWAYS', route_id: 'rte_a' }), ['loc:rte_a']);

  /* THE PUSH */
  const kind = NOTIFY_KINDS.find((k) => k.category === 'DRIVER_LOCATION_OFF');
  /* new-order-push-1 (Lyle, 2026-11-02): Lyle's phone hears new orders only, so a "both" kind buzzes Bray alone. */
  ok('the kind exists and buzzes Bray by default (Lyle hears new orders only)', !!kind &&
     recipientsFor(defaultRules(), 'DRIVER_LOCATION_OFF', 'OPERATOR').join() === 'BRAY');
  hits.length = 0;
  await syncOperatorEvents(db, env, { throttle: false });
  const evs = () => raw.prepare(`SELECT state_key, level, resolved_at, summary FROM operator_events
    WHERE event_type = 'DRIVER_LOCATION_NOT_ALWAYS' ORDER BY state_key, created_at`).all();
  const open = () => evs().filter((e) => !e.resolved_at).map((e) => e.state_key + '#' + e.level);
  eq('one open alert per driver per day', open(), ['LOCPERM:rte_a#NOT_ALWAYS', 'LOCPERM:rte_d#LOCATION_OFF']);
  const sends = () => raw.prepare(`SELECT subject_id, delivered FROM notification_sends WHERE category = 'DRIVER_LOCATION_OFF'
    ORDER BY subject_id`).all().map((r) => [r.subject_id, r.delivered]);
  /* (The fixture day also has order sync off, which buzzes Bray on its own: counted by category, not by hit.) */
  eq('  each was delivered to Bray\u2019s phone, once per route', sends(), [['rte_a', 1], ['rte_d', 1]]);
  ok('  Bray\u2019s phone was buzzed for both; never Lyle\u2019s, never a driver\u2019s', hits.filter((h) => /bray/.test(h)).length >= 2 &&
     !hits.some((h) => /lyle|drv/.test(h)), hits);

  hits.length = 0;
  await syncOperatorEvents(db, env, { throttle: false });
  eq('a second sync buzzes nobody', hits.length, 0);

  const evRow = raw.prepare(`SELECT * FROM operator_events WHERE state_key = 'LOCPERM:rte_a' AND resolved_at IS NULL`).get();
  const note = notificationFor(evRow || {}, { driver_id: 'drv_a', driverFirst: 'Silas', route_date: today, today });
  ok('the push names him and the problem, and opens his card on NOW for that day',
     note && note.title === 'Silas has location on While Using, not Always' &&
     /^\/operator\/#to=now&date=\d{4}-\d{2}-\d{2}&driver=drv_a&card=loc%3Arte_a/.test(note.url), note);

  /* He fixes it: the alert clears by itself. */
  await tell(db, 'a', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' });
  await syncOperatorEvents(db, env, { throttle: false });
  eq('Always again: his alert is resolved by itself', open(), ['LOCPERM:rte_d#LOCATION_OFF']);
  eq('  and his TODAY card is gone', locCards(await todayBody(db)).map((c) => c.driver_id), ['drv_d']);

  /* He flips it back the same day: the card returns, the phone does not buzz twice. */
  hits.length = 0;
  await tell(db, 'a', { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE' });
  await syncOperatorEvents(db, env, { throttle: false });
  ok('back to While Using the same day: the alert is open again', open().includes('LOCPERM:rte_a#NOT_ALWAYS'), open());
  eq('  and nobody is buzzed a second time that day', hits.length, 0);

  /* Sharing turned off in the app mid-route. */
  await tell(db, 'a', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' });
  await locationPost(ctx(db, 'a', { action: 'START', route_id: 'rte_a', provider: 'NATIVE_BACKGROUND' }));
  await locationPost(ctx(db, 'a', { action: 'STOP', reason: 'DRIVER_STOPPED' }));
  const offCard = locCards(await todayBody(db)).find((c) => c.driver_id === 'drv_a');
  eq('he turns sharing off for the route: TODAY says so', offCard && offCard.location_problem, 'SHARING_OFF');
  await syncOperatorEvents(db, env, { throttle: false });
  ok('  the alert says so too', open().includes('LOCPERM:rte_a#SHARING_OFF'), open());
  await locationPost(ctx(db, 'a', { action: 'START', route_id: 'rte_a', provider: 'NATIVE_BACKGROUND' }));
  eq('  he turns it back on: the card is gone', locCards(await todayBody(db)).filter((c) => c.driver_id === 'drv_a').length, 0);

  /* NOW */
  await tell(db, 'a', { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE' });
  const now = await whereTrucks(db, today);
  const row = now.find((d) => d.driver_id === 'drv_a');
  ok('NOW: his truck card carries the same judgement', row && row.location_check && row.location_check.problem === 'NOT_ALWAYS' &&
     row.location_check.tell === silas.recommended_action, row && row.location_check);
  globalThis.fetch = globalThis.__realFetch;
}

/* TWO ANSWERS IN THE SAME MILLISECOND (release-c-1 merge run): the readiness check and the change report can land
   together. The newest is the one written last, never whichever random id sorts higher. */
console.log('\n== two answers with the same timestamp: the one written last wins ==');
{
  const lp = await import('../../functions/_lib/location-permission.mjs');
  const { raw, db } = freshDb();
  ins(raw, 'drivers', { id: 'drv_tie', display_name: 'Tie Fixture', active: 1, training_status: 'READY', created_at: new Date().toISOString() });
  const at = '2031-05-17T12:00:00.000Z';
  let wrong = 0;
  for (let i = 0; i < 40; i++) {
    const id = 'driver:drv_tie';
    raw.prepare(`DELETE FROM audit_log WHERE entity_id = ?`).run(id);
    await lp.recordLocationPermission(db, { driverId: 'drv_tie', report: { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE' }, now: at });
    await lp.recordLocationPermission(db, { driverId: 'drv_tie', report: { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' }, now: at });
    const third = await lp.recordLocationPermission(db, { driverId: 'drv_tie', report: { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' }, now: at });
    const latest = ((await lp.latestReports(db, ['drv_tie'])).get('drv_tie') || []);
    if (third.recorded || latest.length !== 1 || latest[0].state.permission !== 'ALWAYS') wrong++;
  }
  eq('  40 tries: the same answer again is never a new row, and the newest is ALWAYS, one row per phone', wrong, 0);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
