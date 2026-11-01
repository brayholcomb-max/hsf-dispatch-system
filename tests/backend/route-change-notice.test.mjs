/* TEXT THESE DRIVERS: THEIR ROUTE CHANGED (route-change-notice-1, owner Sun 2026-11-01).
 *
 * Sunday 11/1 was re-approved four times while five trucks were out; three of the five drivers had HSF alerts off, so
 * the DRIVER_ROUTE_CHANGED push sat PENDING "NO_PHONE" and nothing told Bray. Every re-approval now:
 *   (a) pushes the drivers whose stops changed (driver-notify.mjs, as before), calling it CHANGED, not READY, when his
 *       phone already had an earlier version, and stores WHAT the notice was about (stops_json, migration 0115);
 *   (b) puts one TODAY card per day on Lyle's and Bray's TODAY listing ONLY the drivers whose stops actually changed
 *       since the version their phone has, each with a prefilled text and one TEXT button; it says whether his phone
 *       was buzzed, and clears when his phone downloads the change.
 *
 * Memory tier: the real schema, the real modules and TODAY endpoint, no server, a far-future Sunday on a passed-in
 * clock, a recording push service.
 *
 *   node tests/backend/route-change-notice.test.mjs */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { addDays, businessInstant } from '../../functions/_lib/business-date.mjs';
import { writeRules } from '../../functions/_lib/notify-rules.mjs';
import { SHARED_TYPES, isMine, ownerOf } from '../../functions/_lib/task-ownership.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import * as DN from '../../functions/_lib/driver-notify.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const RC = await import('../../functions/_lib/route-change-notice.mjs').catch((e) => { console.log(e); return null; });
ok('the route-change-notice module exists', !!RC);
if (!RC) { console.log(`\nPASSED ${passes}   FAILED ${failures}`); process.exit(1); }

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };
const hits = [];
const pushFetch = async (url) => { hits.push(String(url)); return new Response('', { status: 201 }); };

const SUN = '2031-03-09';
const at = (hhmm) => Date.parse(businessInstant(SUN, hhmm));
const iso = () => new Date().toISOString();

const { raw, db } = freshDb();
await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
const rows = (sql, ...b) => raw.prepare(sql).all(...b);

async function driver(id, name, { alerts = false } = {}) {
  const ts = iso();
  ins(raw, 'drivers', { id: 'drv_' + id, display_name: name, phone: '(555) 010-01' + String(20 + id.length), active: 1,
    training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: 'drv_' + id, device_token_hash: await sha256Hex('tok_' + id),
    active: 1, created_at: ts });
  if (alerts) {
    ins(raw, 'driver_push_subscriptions', { id: 'dps_' + id, driver_id: 'drv_' + id, driver_device_id: 'dev_' + id,
      endpoint: 'https://push.test/' + id, p256dh: 'p_' + id, auth: 'a_' + id, active: 1, created_at: ts, updated_at: ts });
  }
}
let orderN = 0;
function order(name) {
  const ts = iso();
  const oid = 'ord_' + (++orderN);
  ins(raw, 'orders', { id: oid, canonical_key: 'k_' + oid, customer_name: name, phone: '(555) 010-0188',
    address: orderN + ' Fixture Rd', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED', requested_date: SUN,
    planned_date: SUN, amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
  return oid;
}
function stop(rid, oid, seq, load = 1) {
  const ts = iso();
  ins(raw, 'route_stops', { id: 'stp_' + oid + '_' + seq, route_id: rid, order_id: oid, stop_sequence: seq, load_index: load,
    status: 'PENDING', created_at: ts, updated_at: ts });
}
function route(id, customers, { barn = '11:00 AM' } = {}) {
  const ts = iso();
  const rid = 'rte_' + id;
  ins(raw, 'routes', { id: rid, route_date: SUN, driver_id: 'drv_' + id, status: 'APPROVED', version: 1,
    created_at: ts, updated_at: ts, approved_at: ts, planned_schedule_json: JSON.stringify({ starts_at_barn: barn }) });
  customers.forEach((c, i) => stop(rid, order(c), i + 1));
  return rid;
}
/* One approval of the whole day: every route moves to the same version, as APPROVE_ALL does. */
let version = 1;
const reapprove = async (nowMs) => {
  version += 1;
  raw.prepare(`UPDATE routes SET version = ? WHERE route_date = ?`).run(version, SUN);
  const r = await DN.noteRouteApprovals(db, SUN, { now: nowMs });
  await DN.deliverDriverAlerts(db, ENV, { now: nowMs, fetchImpl: pushFetch });
  return r;
};
const download = (id, v, at) => ins(raw, 'route_downloads', { id: 'dl_' + id + '_' + v + '_' + Math.random().toString(36).slice(2, 7),
  route_id: 'rte_' + id, route_version: v, driver_id: 'drv_' + id, device_id: 'dev_' + id, view: 'full', downloaded_at: at });
const todayCards = async (nowMs) => {
  const res = await todayGet({
    request: new Request('https://x/api/operator/today?date=' + SUN, { headers: { Authorization: 'Bearer t',
      'X-HSF-Test-Now': new Date(nowMs).toISOString() } }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't', HSF_TEST_CONTROLS: '1' }, params: {}, waitUntil: () => {} });
  const body = await res.json();
  return ((body.data || body).needs_you || []).filter((n) => n.type === RC.CARD_TYPE);
};
const names = (card) => ((card && card.change_drivers) || []).map((c) => c.driver_id);

await driver('ansel', 'ZZ Ansel Fixture', { alerts: true });
await driver('clark', 'ZZ Warrick Fixture');                 // alerts off, as Warrick Cleland's phone on 11/1
await driver('conrad', 'ZZ Conrad Fixture', { alerts: true });
await driver('milo', 'ZZ Milo Fixture');                  // never opens the app
route('ansel', ['ZZ Matt Kellingham', 'ZZ Lee Lellingham'], { barn: '8:00 AM' });
const clarkRoute = route('clark', ['ZZ Joseph Mollingham', 'ZZ Allan Edellingham'], { barn: '11:45 AM' });
const conradRoute = route('conrad', ['ZZ Tom Ebellingham', 'ZZ Ruth Ebellingham']);
const miloRoute = route('milo', ['michael sillingham']);

/* =================================================================== 1 */
console.log('\n== 1. v1 is approved and every phone but Milo’s downloads it ==');
{
  const r1 = await DN.noteRouteApprovals(db, SUN, { now: at('07:00') });
  await DN.deliverDriverAlerts(db, ENV, { now: at('07:00'), fetchImpl: pushFetch });
  eq('first approval: READY for each driver', r1.raised.map((x) => x.kind).sort(),
    ['DRIVER_ROUTE_READY', 'DRIVER_ROUTE_READY', 'DRIVER_ROUTE_READY', 'DRIVER_ROUTE_READY']);
  const st = rows(`SELECT stops_json FROM driver_notifications WHERE driver_id = 'drv_clark'`)[0] || {};
  ok('  each notice stores the stops it was about (order, visit, load; no customer)', Array.isArray(JSON.parse(st.stops_json || 'null')) &&
    JSON.parse(st.stops_json).length === 2 && !/ZZ|Fixture/.test(st.stops_json), st);
  for (const id of ['ansel', 'clark', 'conrad']) download(id, 1, new Date(at('07:05')).toISOString());
  eq('nobody to text while every phone has what it drives', (await todayCards(at('07:10'))).length, 0);
}

/* =================================================================== 2 */
console.log('\n== 2. v2 adds Emily Dellingham to Warrick only; every route’s version moves ==');
let card;
{
  stop(clarkRoute, order('EMILY DELLINGHAM'), 3, 2);
  const r2 = await reapprove(at('11:20'));
  eq('  the push is raised for Warrick only (his stops changed)', r2.raised.map((x) => x.driver_id + ':' + x.kind),
    ['drv_clark:DRIVER_ROUTE_CHANGED']);
  ok('  "changed", not "ready": his phone had v1 although he was never SENT an alert',
    (rows(`SELECT kind FROM driver_notifications WHERE driver_id = 'drv_clark' ORDER BY created_at DESC, rowid DESC`)[0] || {}).kind ===
    'DRIVER_ROUTE_CHANGED');
  eq('  his alert waits: his phone has HSF alerts off', (rows(`SELECT last_error FROM driver_notifications
    WHERE driver_id = 'drv_clark' ORDER BY created_at DESC, rowid DESC`)[0] || {}).last_error, 'NO_PHONE: he has not turned alerts on');

  const cards = await todayCards(at('11:21'));
  eq('one card for the day', cards.length, 1);
  card = cards[0] || {};
  eq('  listing only Warrick: Ansel and Conrad are on v1 too, but nothing they drive changed', names(card), ['drv_clark']);
  eq('  hard on the day itself', card.severity, 'HARD');
  const c = (card.change_drivers || [])[0] || {};
  eq('  the change in words', c.what, 'added Emily Dellingham');
  eq('  the text, prefilled (the admin token is nobody, so the company signs)', c.text,
    'Hey Warrick, it’s High School Firewood. Your route changed: added Emily Dellingham. Open the app so it downloads.');
  ok('  the card says only a text reaches him', /alerts off, so only a text reaches him/.test(card.detail || '') &&
    c.pushed === false, { detail: card.detail, c });
  eq('  his number rides on it for the TEXT button', c.driver_phone, '(555) 010-0125');
  eq('  his phone has v1, the route is v2', [c.phone_version, c.route_version], [1, 2]);
  ok('  the title says text him', /^Text Warrick: his route changed/.test(card.title || ''), card.title);
  ok('  Milo (never fetched any version) is not a "change" to text about', !names(card).includes('drv_milo'));

  const asBray = await RC.routeChangeTexts(db, { now: at('11:21'), identity: 'BRAY', dates: [SUN] });
  eq('  signed in as Bray, the text is from Bray', (asBray[0] || {}).text,
    'Hey Warrick, it’s Bray. Your route changed: added Emily Dellingham. Open the app so it downloads.');
  const asLyle = await RC.routeChangeTexts(db, { now: at('11:21'), identity: 'OPERATOR', dates: [SUN] });
  ok('  and from Lyle when Lyle is signed in', /it’s Lyle\./.test((asLyle[0] || {}).text || ''), asLyle[0]);
  ok('  on Lyle’s AND Bray’s TODAY', SHARED_TYPES.has(RC.CARD_TYPE) && isMine({ type: RC.CARD_TYPE }, 'BRAY') &&
    isMine({ type: RC.CARD_TYPE }, 'OPERATOR') && ownerOf({ type: RC.CARD_TYPE }).owner !== undefined);
}

/* =================================================================== 3 */
console.log('\n== 3. v3 moves Ansel’s barn time and swaps his stops; his phone was buzzed ==');
{
  hits.length = 0;
  raw.prepare(`UPDATE routes SET planned_schedule_json = ? WHERE id = 'rte_ansel'`).run(JSON.stringify({ starts_at_barn: '9:00 AM' }));
  raw.prepare(`UPDATE route_stops SET stop_sequence = 3 - stop_sequence WHERE route_id = 'rte_ansel'`).run();
  await reapprove(at('11:40'));
  eq('  Ansel’s phone is buzzed (alerts on)', hits, ['https://push.test/ansel']);
  const cards = await todayCards(at('11:41'));
  eq('  the card now lists Ansel and Warrick', names(cards[0]).sort(), ['drv_ansel', 'drv_clark']);
  const a = ((cards[0] || {}).change_drivers || []).find((c) => c.driver_id === 'drv_ansel') || {};
  eq('  Ansel’s change: the new order and the barn time', a.what, 'your stops are in a new order; be at the barn by 8:45 AM');
  ok('  and it says his phone was sent an alert', a.pushed === true && /An alert went to his phone at 11:40 AM/.test(a.push_words), a);
  ok('  the title counts them', /^Text these 2 drivers/.test((cards[0] || {}).title || ''), (cards[0] || {}).title);

  download('clark', 3, new Date(at('11:45')).toISOString());
  eq('Warrick’s phone downloads v3: he comes off the card by itself', names((await todayCards(at('11:46')))[0]), ['drv_ansel']);
  ins(raw, 'route_version_accepted', { id: 'rva_ansel_3', route_id: 'rte_ansel', route_version: 3, driver_id: 'drv_ansel',
    device_id: 'dev_ansel', delivery_date: SUN, state: 'WAITING', accepted_at: new Date(at('11:50')).toISOString(),
    recorded_at: new Date(at('11:50')).toISOString() });
  eq('Ansel’s phone says it holds v3 (WAITING): the card is gone', (await todayCards(at('11:51'))).length, 0);
}

/* =================================================================== 4 */
console.log('\n== 4. a stop comes off Conrad; Milo’s route changes too but his phone never had it ==');
{
  raw.prepare(`UPDATE route_stops SET status = 'CANCELED' WHERE route_id = ? AND stop_sequence = 2`).run(conradRoute);
  stop(miloRoute, order('ZZ Hunter Whellingham'), 2, 2);
  await reapprove(at('12:10'));
  const cards = await todayCards(at('12:11'));
  eq('  only Conrad is on the card', names(cards[0]), ['drv_conrad']);
  eq('  "is off your route"', ((cards[0] || {}).change_drivers || [{}])[0].what, 'ZZ Ruth Ebellingham is off your route');
  raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE route_id = ? AND status = 'PENDING'`).run(conradRoute);
  eq('Conrad delivers everything left: nothing to text him about', (await todayCards(at('12:30'))).length, 0);
}

/* =================================================================== 5 */
console.log('\n== 5. the words, and a database without migration 0115 ==');
{
  eq('a shouted name is written properly', RC.customerWords('DAVID TOLLINGHAM'), 'David Tollingham');
  eq('  and a lower-case one', RC.customerWords('michael sillingham'), 'Michael Sillingham');
  eq('  a name with its own capitals is left alone', RC.customerWords('Gabe McBurney'), 'Gabe McBurney');
  eq('a second trip to the same customer says so', RC.whatChanged([{ order_id: 'o1', visit: 1, load_index: 1 }],
    [{ order_id: 'o1', visit: 1, load_index: 1 }, { order_id: 'o1', visit: 2, load_index: 2 }],
    { names: new Map([['o1', 'Emily Dellingham']]) }), 'added Emily Dellingham (trip 2)');
  eq('a notice from before 0115 has no detail: "your route changed"', RC.changeText({ driverName: 'ZZ Warrick Fixture',
    what: null, identity: 'BRAY' }), 'Hey Warrick, it’s Bray. Your route changed. Open the app so it downloads.');

  const old = freshDb();
  old.raw.exec(`ALTER TABLE driver_notifications DROP COLUMN stops_json`);
  const ts = iso();
  ins(old.raw, 'drivers', { id: 'drv_o', display_name: 'ZZ Old Fixture', phone: '(555) 010-0190', active: 1, training_status: 'READY',
    driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(old.raw, 'orders', { id: 'ord_o', canonical_key: 'k_o', customer_name: 'ZZ C', phone: '(555) 010-0191', address: '1 Fixture Rd',
    package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED', requested_date: SUN, planned_date: SUN, amount_due_cents: 1,
    data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
  ins(old.raw, 'routes', { id: 'rte_o', route_date: SUN, driver_id: 'drv_o', status: 'APPROVED', version: 1, created_at: ts,
    updated_at: ts, approved_at: ts });
  ins(old.raw, 'route_stops', { id: 'stp_o', route_id: 'rte_o', order_id: 'ord_o', stop_sequence: 1, load_index: 1,
    status: 'PENDING', created_at: ts, updated_at: ts });
  const r = await DN.noteRouteApprovals(old.db, SUN, { now: at('07:00') });
  eq('without the new column the driver alert is still raised (only the detail is lost)', r.raised.length, 1);
}

/* =================================================================== 6 */
console.log('\n== 6. the Operator draws one TEXT per driver and sends nothing ==');
{
  const op = readFileSync(join(ROOT, 'operator', 'operator.js'), 'utf8');
  ok('the card draws a TEXT button per driver on it', /t === 'DRIVER_ROUTE_CHANGED_TEXT'[\s\S]{0,600}change_drivers[\s\S]{0,400}'route-change-text'/.test(op));
  ok('  the button opens the texting app with the prepared words (textInGoogleVoice), or copies them',
    /act === 'route-change-text'[\s\S]{0,700}textInGoogleVoice\(rcx\.text, rcx\.driver_phone/.test(op) &&
    /act === 'route-change-text'[\s\S]{0,700}copyText\(rcx\.text/.test(op));
  ok('  and it is a read-only act (records nothing)', /'route-change-text': 1/.test(op));
  const mod = readFileSync(join(ROOT, 'functions', '_lib', 'route-change-notice.mjs'), 'utf8');
  ok('the card module writes nothing and sends nothing', !/\b(INSERT|UPDATE|DELETE)\b/.test(mod.replace(/\/\*[\s\S]*?\*\//g, '')) &&
    !/sendPush|fetch\(/.test(mod));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
