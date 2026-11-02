/* WHEELBARROW, STRAP AND BLOWER OR BROOM: THE NIGHT BEFORE, AND AT THE BARN (release-c gear, owner 2026-10-17;
 * the blower or broom joined them 2026-10-24: "Those are all three very important.").
 *
 * Saturday 10/17: Bowman arrived at the barn with no wheelbarrow. He never opened the app the night before,
 * so nobody knew until he was standing there.
 *
 *   (b) THE NIGHT BEFORE. From 7:00 PM Eastern, a driver on tomorrow's APPROVED production route whose phone
 *       has not confirmed his gear for that date (he may not have opened the app at all) is one alert to Lyle
 *       AND Bray, and one TODAY card on both of their screens:
 *         "<first name> hasn’t confirmed his wheelbarrow, strap and blower or broom for tomorrow, text him"
 *       with ONE action (TEXT him: the words are copied, Google Voice opens, HSF sends nothing). Deduped per
 *       driver per day; it clears by itself when his phone's readiness receipt for that date says the gear is
 *       ticked. Before 7 PM: nothing for tomorrow. A driver not on tomorrow's approved route never raises.
 *   (c) AT THE BARN. "Wheelbarrow is in my truck right now" and "Strap is in my truck right now" are the
 *       server's WHEELBARROW and STRAPS departure items, and a confirmation counts only on the day it was
 *       made: one ticked last night does not let the truck leave this morning, and Lyle's readiness view
 *       says so.
 *
 * Memory tier: the real schema, the real endpoints and the real event sync, no server. The clock is passed
 * in (a far-future Saturday and the evening before it), so the suite does not depend on when it runs.
 *
 *   node tests/backend/gear-night-before.test.mjs */
import { freshDb, ins } from './_memory-db.mjs';
import { syncOperatorEvents } from '../../functions/_lib/operator-events.mjs';
import { writeRules, NOTIFY_KINDS, recipientsFor, defaultRules, cardKeysOfNeed, cardKeyFor } from '../../functions/_lib/notify-rules.mjs';
import { notificationFor, isPushKind } from '../../functions/_lib/notify-target.mjs';
import { isMapped, ownerOf, SHARED_TYPES, isMine } from '../../functions/_lib/task-ownership.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestPost as phoneReadyPost } from '../../functions/api/driver/phone-ready.js';
import { onRequestGet as readinessGet, onRequestPost as readinessPost } from '../../functions/api/driver/readiness.js';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays, businessInstant } from '../../functions/_lib/business-date.mjs';
import { DEPARTURE_ITEMS, readinessState } from '../../functions/_lib/readiness.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* The module under test, loaded so that a tree without it reports failures rather than crashing. */
const GC = await import('../../functions/_lib/gear-check.mjs').catch(() => null);
ok('the gear-check module exists', !!GC);
const gc = GC || { gearNotConfirmed: async () => [], GEAR_CHECK_MINUTE: null };

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };

/* A far-future Friday evening and the Saturday after it. */
const FRI = '2031-03-07', SAT = addDays(FRI, 1);
const at = (date, hhmm) => businessInstant(date, hhmm);
const iso = () => new Date().toISOString();

/* One driver, one paired phone, and (unless route:false) one route with one customer on `date`. */
async function driverDay(raw, { id, name, date, phone = '(555) 010-0155', status = 'APPROVED', practice = false, route = true }) {
  const ts = iso();
  ins(raw, 'drivers', { id: 'drv_' + id, display_name: name, phone, active: 1, training_status: 'READY',
    driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: 'drv_' + id, device_token_hash: await sha256Hex('tok_' + id),
    active: 1, created_at: ts });
  if (!route) return;
  ins(raw, 'orders', { id: 'ord_' + id, canonical_key: 'k_' + id, customer_name: 'ZZ Customer ' + id,
    phone: '(555) 010-0188', address: '188 Fixture Rd', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED',
    requested_date: date, planned_date: date, amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
  if (practice) ins(raw, 'practice_sessions', { id: 'prs_' + id, driver_id: 'drv_' + id, started_at: ts });
  ins(raw, 'routes', { id: 'rte_' + id, route_date: date, driver_id: 'drv_' + id, status, version: 1,
    created_at: ts, updated_at: ts, approved_at: status === 'APPROVED' ? ts : null, practice_session_id: practice ? 'prs_' + id : null });
  ins(raw, 'route_stops', { id: 'stp_' + id, route_id: 'rte_' + id, order_id: 'ord_' + id, stop_sequence: 1, load_index: 1,
    status: 'PENDING', created_at: ts, updated_at: ts });
}
const ctxFor = (db, id, url, body) => ({ request: new Request('https://x' + url, { method: body ? 'POST' : 'GET',
  headers: { Authorization: 'Bearer tok_' + id, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
  env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
/* What the phone sends with READY FOR TOMORROW (driver-shared.mjs reportReadiness): GEAR_NOT_CONFIRMED rides
   along while the boxes are not all ticked for that date. */
const receipt = async (db, id, forDate, gearTicked) => (await (await phoneReadyPost(ctxFor(db, id, '/api/driver/phone-ready', {
  for_date: forDate, verdict: 'READY', reason_codes: gearTicked ? [] : ['GEAR_NOT_CONFIRMED'] }))).json());
const todayBody = async (db, nowIso, identity) => (await (await todayGet({
  request: new Request('https://x/api/operator/today?date=' + FRI, { headers: { Authorization: 'Bearer t', 'X-HSF-Test-Now': nowIso } }),
  env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't', HSF_TEST_CONTROLS: '1' }, params: {}, waitUntil: () => {} })).json());
const gearCards = (body) => (body.needs_you || []).filter((n) => n.type === 'DRIVER_GEAR_NOT_CONFIRMED');

console.log('\n== (b) the night before: who is asked about, and when ==');
const { raw, db } = freshDb();
await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
for (const [sid, ident] of [['lyle', 'OPERATOR'], ['bray', 'BRAY'], ['drv', 'DRIVER']]) {
  ins(raw, 'push_subscriptions', { id: 'sub_' + sid, identity: ident, endpoint: 'https://push.test/' + sid,
    p256dh: 'x', auth: 'y', active: 1, created_at: iso(), categories_json: null });
}
await driverDay(raw, { id: 'bowman', name: 'ZZ Bowman Fixture', date: SAT, phone: '(555) 010-0161' });   // never opened HSF
await driverDay(raw, { id: 'cole', name: 'ZZ Cole Fixture', date: SAT });                              // opened, did not tick
await driverDay(raw, { id: 'drew', name: 'ZZ Drew Fixture', date: SAT });                              // ticked: quiet
await driverDay(raw, { id: 'eli', name: 'ZZ Eli Fixture', date: SAT, route: false });                 // not on a route
await driverDay(raw, { id: 'finn', name: 'ZZ Finn Fixture', date: SAT, status: 'DRAFT' });            // route not approved
await driverDay(raw, { id: 'gus', name: 'ZZ Gus Fixture', date: SAT, practice: true });               // practice
await driverDay(raw, { id: 'hal', name: 'ZZ Hal Fixture', date: addDays(SAT, 1) });                   // Sunday: not tomorrow
await receipt(db, 'cole', SAT, false);
await receipt(db, 'drew', SAT, true);
await receipt(db, 'eli', SAT, false);
await receipt(db, 'finn', SAT, false);
await receipt(db, 'gus', SAT, false);
/* Gear ticked for a different date is not gear ticked for Saturday. */
await receipt(db, 'bowman', FRI, true);

const BEFORE = at(FRI, '18:59'), AFTER = at(FRI, '19:01'), LATER = at(FRI, '21:30');
eq('the check is at 7:00 PM Eastern', gc.GEAR_CHECK_MINUTE, 19 * 60);
eq('before 7 PM: nothing for tomorrow', (await gc.gearNotConfirmed(db, { now: Date.parse(BEFORE) })).map((g) => g.driver_id), []);
const after = await gc.gearNotConfirmed(db, { now: Date.parse(AFTER) });
eq('after 7 PM: Bowman (never opened HSF) and Cole (opened, did not tick), nobody else',
   after.map((g) => g.driver_id), ['drv_bowman', 'drv_cole']);
const bowman = after.find((g) => g.driver_id === 'drv_bowman') || {};
eq('  in the owner’s words, with his first name', bowman.headline, 'Bowman hasn’t confirmed his wheelbarrow, strap and blower or broom for tomorrow, text him');
ok('  says his phone has not checked in for that day', /has not opened HSF for tomorrow/.test(bowman.detail || ''), bowman.detail);
ok('  Cole: opened HSF and did not tick them', /opened HSF but has not ticked/.test((after.find((g) => g.driver_id === 'drv_cole') || {}).detail || ''));
ok('  carries his number and the text Lyle sends himself (never sent by HSF)',
   bowman.driver_phone === '(555) 010-0161' && /^Hi Bowman, /.test(bowman.text || '') && /No wheelbarrow, strap or blower\/broom = you can’t drive\./.test(bowman.text || ''), bowman);

console.log('\n== (b) TODAY: one card for each, on Lyle’s and Bray’s TODAY, one action ==');
{
  const early = await todayBody(db, BEFORE);
  eq('TODAY before 7 PM: no gear card', gearCards(early).length, 0);
  const body = await todayBody(db, AFTER);
  const cards = gearCards(body);
  eq('TODAY after 7 PM: one card each for Bowman and Cole', cards.map((c) => c.driver_id).sort(), ['drv_bowman', 'drv_cole']);
  const c = cards.find((x) => x.driver_id === 'drv_bowman') || {};
  eq('  the title is the owner’s sentence', c.title, 'Bowman hasn’t confirmed his wheelbarrow, strap and blower or broom for tomorrow, text him');
  ok('  carries his number and the words for the ONE action (TEXT him)', c.driver_phone === '(555) 010-0161' && /^Hi Bowman, /.test(c.gear_text || ''), c);
  ok('  and the key a push names', (c.card_keys || []).includes('gear:rte_bowman'), c.card_keys);
  ok('the card type is mapped and SHARED: on Lyle’s and Bray’s TODAY', isMapped('DRIVER_GEAR_NOT_CONFIRMED') &&
     SHARED_TYPES.has('DRIVER_GEAR_NOT_CONFIRMED') && isMine({ type: 'DRIVER_GEAR_NOT_CONFIRMED' }, 'OPERATOR') &&
     isMine({ type: 'DRIVER_GEAR_NOT_CONFIRMED' }, 'BRAY'));
  eq('  its key is the push’s', cardKeysOfNeed({ type: 'DRIVER_GEAR_NOT_CONFIRMED', route_id: 'rte_bowman' }), ['gear:rte_bowman']);
  eq('  and the alert names the same key', cardKeyFor({ source: 'ROUTE_GEAR', subject_id: 'rte_bowman' }), 'gear:rte_bowman');
}

console.log('\n== (b) the alert: Lyle and Bray, once per driver per day, clears itself ==');
{
  const hits = [];
  globalThis.__realFetch = globalThis.__realFetch || globalThis.fetch;
  globalThis.fetch = async (url) => { hits.push(String(url)); return { status: 201 }; };
  const kind = NOTIFY_KINDS.find((k) => k.category === 'DRIVER_GEAR_NOT_CONFIRMED');
  /* new-order-push-1 (Lyle, 2026-11-02): Lyle's phone hears new orders only, so a "both" kind buzzes Bray alone. */
  ok('the kind exists, can push, and buzzes Bray by default (Lyle hears new orders only)', !!kind && isPushKind('DRIVER_GEAR_NOT_CONFIRMED') &&
     recipientsFor(defaultRules(), 'DRIVER_GEAR_NOT_CONFIRMED', 'OPERATOR').join() === 'BRAY');
  const evs = () => raw.prepare(`SELECT state_key, resolved_at FROM operator_events WHERE event_type = 'DRIVER_GEAR_NOT_CONFIRMED'
    ORDER BY state_key, created_at`).all();
  const open = () => evs().filter((e) => !e.resolved_at).map((e) => e.state_key);
  const sends = () => raw.prepare(`SELECT subject_id, delivered FROM notification_sends WHERE category = 'DRIVER_GEAR_NOT_CONFIRMED'
    ORDER BY subject_id`).all().map((r) => [r.subject_id, r.delivered]);

  await syncOperatorEvents(db, ENV, { now: BEFORE, throttle: false });
  eq('a sync before 7 PM raises nothing', open(), []);
  hits.length = 0;
  await syncOperatorEvents(db, ENV, { now: AFTER, throttle: false });
  eq('a sync after 7 PM: one open alert per driver for the day', open(), ['GEAR:rte_bowman', 'GEAR:rte_cole']);
  eq('  each delivered to Bray’s phone, once per route', sends(), [['rte_bowman', 1], ['rte_cole', 1]]);
  ok('  no driver’s phone is ever buzzed, nor Lyle’s', hits.length > 0 && !hits.some((h) => /drv|lyle/.test(h)), hits);

  hits.length = 0;
  await syncOperatorEvents(db, ENV, { now: LATER, throttle: false });
  eq('a later sync that evening buzzes nobody and keeps one alert each', [hits.length, open()], [0, ['GEAR:rte_bowman', 'GEAR:rte_cole']]);

  const evRow = raw.prepare(`SELECT * FROM operator_events WHERE state_key = 'GEAR:rte_bowman' AND resolved_at IS NULL`).get();
  const note = notificationFor(evRow || {}, { driver_id: 'drv_bowman', driverFirst: 'Bowman', route_date: SAT, today: FRI });
  ok('the push names him and opens his card on TODAY', note && note.title === 'Bowman hasn’t confirmed his gear' && /wheelbarrow, strap or blower\/broom/.test(note.body) &&
     /tomorrow/.test(note.body) && /text him/i.test(note.body) && /^\/operator\/#to=today&card=gear%3Arte_bowman/.test(note.url), note);

  /* Bowman opens HSF and ticks them: his phone's receipt for Saturday carries the gear. */
  await receipt(db, 'bowman', SAT, true);
  await syncOperatorEvents(db, ENV, { now: LATER, throttle: false });
  eq('his phone confirms the gear for Saturday: his alert resolves by itself', open(), ['GEAR:rte_cole']);
  eq('  and his TODAY card is gone', gearCards(await todayBody(db, LATER)).map((c) => c.driver_id), ['drv_cole']);
  hits.length = 0;
  await receipt(db, 'bowman', SAT, false);   // a second, unticked phone of his reporting later
  await syncOperatorEvents(db, ENV, { now: LATER, throttle: false });
  eq('  a later unticked receipt does not bring it back (he did confirm) and buzzes nobody', [open(), hits.length], [['GEAR:rte_cole'], 0]);

  /* Saturday morning, Cole still has not ticked: the card stays until he leaves the barn. */
  const MORNING = at(SAT, '07:10');
  /* A route first sent on its own morning was never part of the night-before check: the barn asks him. */
  await driverDay(raw, { id: 'ike', name: 'ZZ Ike Fixture', date: SAT });
  const sat = await gc.gearNotConfirmed(db, { now: Date.parse(MORNING) });
  eq('the next morning Cole is still asked about, for today (and not Ike, sent that morning)', sat.map((g) => [g.driver_id, g.headline]),
     [['drv_cole', 'Cole hasn’t confirmed his wheelbarrow, strap and blower or broom for today, text him']]);
  hits.length = 0;
  await syncOperatorEvents(db, ENV, { now: MORNING, throttle: false });
  eq('  the same alert, not a second buzz', [open(), hits.length], [['GEAR:rte_cole'], 0]);
  ins(raw, 'route_departures', { id: 'dep_cole', route_id: 'rte_cole', driver_id: 'drv_cole', delivery_date: SAT,
    departed_at: MORNING, created_at: MORNING, updated_at: MORNING });
  eq('  once he has left the barn there is nothing to text him about', (await gc.gearNotConfirmed(db, { now: Date.parse(MORNING) })).length, 0);
  globalThis.fetch = globalThis.__realFetch;
}

console.log('\n== (c) at the barn: "in my truck right now" counts only on the day it is said ==');
{
  const { raw: r2, db: d2 } = freshDb();
  const DAY = businessToday();
  await driverDay(r2, { id: 'ivan', name: 'ZZ Ivan Fixture', date: DAY });
  const byKey = Object.fromEntries(DEPARTURE_ITEMS.map((i) => [i.key, i]));
  eq('the barn words are the server’s WHEELBARROW, STRAPS and BLOWER_BROOM items',
     [byKey.WHEELBARROW && byKey.WHEELBARROW.label, byKey.STRAPS && byKey.STRAPS.label, byKey.BLOWER_BROOM && byKey.BLOWER_BROOM.label],
     ['Wheelbarrow is in my truck right now', 'Strap is in my truck right now', 'Blower or broom is in my truck right now']);
  ok('  all three required, all three marked as said-today-only', ['WHEELBARROW', 'STRAPS', 'BLOWER_BROOM'].every((k) =>
     byKey[k] && !byKey[k].optional && byKey[k].today_only === true), [byKey.WHEELBARROW, byKey.STRAPS, byKey.BLOWER_BROOM]);
  const post = async (body) => (await (await readinessPost(ctxFor(d2, 'ivan', '/api/driver/readiness', { date: DAY, route_id: 'rte_ivan', ...body }))).json());
  for (const i of DEPARTURE_ITEMS.filter((x) => !x.optional)) await post({ item_key: i.key, state: 'CONFIRMED', write_key: 'w1_' + i.key });
  let st = await readinessState(d2, 'drv_ivan', DAY);
  eq('everything confirmed this morning: ready to leave', st.ready, true);
  /* Wheelbarrow and strap were ticked last night, not this morning. */
  const yesterday = new Date(Date.now() - 26 * 3600000).toISOString();
  r2.prepare(`UPDATE driver_readiness SET confirmed_at = ? WHERE driver_id = 'drv_ivan' AND item_key IN ('WHEELBARROW','STRAPS')`).run(yesterday);
  st = await readinessState(d2, 'drv_ivan', DAY);
  eq('ticked last night: not ready, and it names the two', [st.ready, st.missing.map((m) => m.key)], [false, ['WHEELBARROW', 'STRAPS']]);
  const item = st.items.find((i) => i.key === 'WHEELBARROW') || {};
  ok('  Lyle’s readiness view sees it as still to confirm, with when it was last said', item.state === 'PENDING' && item.earlier_confirmed_at === yesterday, item);
  const got = await (await readinessGet(ctxFor(d2, 'ivan', '/api/driver/readiness?date=' + DAY))).json();
  ok('  the phone is told the same', got && got.ready === false && (got.items || []).find((i) => i.key === 'STRAPS').state === 'PENDING', got && got.missing);
  const refused = await (await readinessPost(ctxFor(d2, 'ivan', '/api/driver/readiness', { action: 'DEPART', route_id: 'rte_ivan', date: DAY }))).json();
  ok('  START is refused, naming them', refused && refused.ok === false && /Wheelbarrow is in my truck right now/.test(JSON.stringify(refused)), refused);
  /* He looks in the truck and taps them again this morning (the phone's write key carries the day). */
  await post({ item_key: 'WHEELBARROW', state: 'CONFIRMED', write_key: 'w2_WHEELBARROW' });
  await post({ item_key: 'STRAPS', state: 'CONFIRMED', write_key: 'w2_STRAPS' });
  st = await readinessState(d2, 'drv_ivan', DAY);
  eq('confirmed again this morning: ready', st.ready, true);
  const left = await (await readinessPost(ctxFor(d2, 'ivan', '/api/driver/readiness', { action: 'DEPART', route_id: 'rte_ivan', date: DAY }))).json();
  ok('  and the route starts', left && left.departed === true, left);
  /* The other items keep yesterday's tick: only these two are "right now". */
  r2.prepare(`UPDATE driver_readiness SET confirmed_at = ? WHERE driver_id = 'drv_ivan' AND item_key = 'FUEL'`).run(yesterday);
  eq('  (only the barn items are said-today-only)', (await readinessState(d2, 'drv_ivan', DAY)).ready, true);
}

console.log('\n== (d) the blower or broom is on the same level (owner 2026-10-24) ==');
{
  /* "Make sure bringing a blower/broom is on the same level as bringing a strap and wheelbarrow." A driver who says
     the wheelbarrow and the strap but not the blower or broom has not confirmed his gear: the card stays and the
     truck does not leave. */
  const { raw: r3, db: d3 } = freshDb();
  const DAY = businessToday();
  const EVE = addDays(DAY, -1);
  await driverDay(r3, { id: 'jay', name: 'ZZ Jay Fixture', date: DAY });
  /* Raised the evening before (the card carries into the morning only if it was raised then). */
  await syncOperatorEvents(d3, ENV, { now: at(EVE, '19:30'), throttle: false });
  ok('raised the evening before', !!r3.prepare(`SELECT 1 FROM operator_events WHERE state_key = 'GEAR:rte_jay'`).get());
  const post = async (body) => (await (await readinessPost(ctxFor(d3, 'jay', '/api/driver/readiness', { date: DAY, route_id: 'rte_jay', ...body }))).json());
  for (const i of DEPARTURE_ITEMS.filter((x) => !x.optional && x.key !== 'BLOWER_BROOM')) await post({ item_key: i.key, state: 'CONFIRMED', write_key: 'w1_' + i.key });
  const now = Date.now();
  const still = await gc.gearNotConfirmed(d3, { now });
  eq('wheelbarrow and strap said at the barn, no blower or broom: he is still asked about', still.map((g) => g.driver_id), ['drv_jay']);
  let st = await readinessState(d3, 'drv_jay', DAY);
  eq('  and he is not ready, missing exactly the blower or broom', [st.ready, st.missing.map((m) => m.key)], [false, ['BLOWER_BROOM']]);
  const refused = await (await readinessPost(ctxFor(d3, 'jay', '/api/driver/readiness', { action: 'DEPART', route_id: 'rte_jay', date: DAY }))).json();
  ok('  START is refused, naming the blower or broom', refused && refused.ok === false &&
     /Blower or broom is in my truck right now/.test(JSON.stringify(refused)), refused);
  /* A night-before receipt whose phone ticked only the wheelbarrow and the strap carries GEAR_NOT_CONFIRMED (the phone
     decides that from all three must items, driver-gear-must.browser.mjs); it does not clear the card. */
  await receipt(d3, 'jay', DAY, false);
  eq('  a receipt still saying GEAR_NOT_CONFIRMED does not clear him', (await gc.gearNotConfirmed(d3, { now })).map((g) => g.driver_id), ['drv_jay']);
  await post({ item_key: 'BLOWER_BROOM', state: 'CONFIRMED', write_key: 'w1_BLOWER_BROOM' });
  eq('the blower or broom said too: the card clears', (await gc.gearNotConfirmed(d3, { now })).length, 0);
  st = await readinessState(d3, 'drv_jay', DAY);
  eq('  and he is ready to leave', st.ready, true);
  /* Said last night is not said this morning, for the blower or broom as for the other two. */
  r3.prepare(`UPDATE driver_readiness SET confirmed_at = ? WHERE driver_id = 'drv_jay' AND item_key = 'BLOWER_BROOM'`)
    .run(new Date(Date.now() - 26 * 3600000).toISOString());
  st = await readinessState(d3, 'drv_jay', DAY);
  eq('  a blower or broom ticked last night is not an answer this morning', [st.ready, st.missing.map((m) => m.key)], [false, ['BLOWER_BROOM']]);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
