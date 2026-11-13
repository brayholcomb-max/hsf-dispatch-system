/* NOTIFY LYLE (notify-lyle-1, ported to ops-lane-1 / Operator 5.0H.106 on live main).
 *
 * notify-deeplink-1: DRIVER_TRUCK_CHANGE and DRIVER_NEEDS_TRUCK are DELETED (nothing in the code raised
 * either one; section 0 proves it). Where this suite used them as a fixture it now raises a real,
 * live obligation (a driver needed on a day; a new plan awaiting approval), so the rules, dedupe,
 * quiet hours and the no-key path are proven on kinds that can fire.
 *
 * Owner: "The app has to have the ability to notify Lyle through text messages and stuff." The
 * fastest real path is Web Push to the installed Operator app. This suite holds the rules that
 * make it trustworthy, against the real schema in memory (and the API half against a dev server
 * when one is running):
 *
 *   1. the owner's rules choose the kinds and the people — Lyle, Bray, both, or nobody
 *   2. one buzz per thing; a second only when it gets worse (an escalation)
 *   3. quiet hours hold ordinary alerts and send them once at the end; urgent ones go through
 *   4. the owner split: Lyle's kinds reach Lyle's phone, Bray's reach Bray's
 *   5. no signing key: nothing is sent, nothing is claimed, the card stays, the ledger and the
 *      answer name the exact secret — and never print its value
 *   6. every notification opens the exact TODAY card it was about
 *   7. never a customer or a driver: only the two Operator identities can ever receive one
 *
 *   node tests/backend/notify-lyle.test.mjs            (API half: API=http://127.0.0.1:8788)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { freshDb, ins } from './_memory-db.mjs';
import { raiseMany } from '../../functions/_lib/obligations.mjs';
import { syncOperatorEvents, dispatchPending, dispatchPushes, latestPushFor, PUSH, pushSentence }
  from '../../functions/_lib/operator-events.mjs';
import { readRules, writeRules, decide, recipientsFor, defaultRules, normalizeRules, inQuiet, quietEndAfter,
  cardKeyFor, cardKeysOfNeed, sendingReadiness, NOTIFY_KINDS, TO_CHOICES }
  from '../../functions/_lib/notify-rules.mjs';
import { deepLinkFor, isPushKind } from '../../functions/_lib/notify-target.mjs';
import { routesNotStarted, plannedLeaveMin, lateLevel } from '../../functions/_lib/route-not-started.mjs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { businessToday, businessMinutes, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0, notRun = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* A real ES256 pair made for this run, so signing is exercised for real. Never the HSF key. */
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };

/* An instant at hh:mm on `date`, on the business clock (Eastern), whatever the machine's zone. */
function eastern(date, hh, mm) {
  let t = Date.parse(date + 'T12:00:00Z');
  for (let i = 0; i < 3; i++) t += ((hh * 60 + mm) - businessMinutes(t)) * 60000;
  return t;
}
const iso = (ms) => new Date(ms).toISOString();
const today = businessToday();

/* The phones: Lyle's, Bray's, and — to prove it can never be reached — a row claiming to be a
   driver's. A stub push service records every endpoint it was asked to buzz. */
function phones(raw, { lyleCats = null, brayCats = null } = {}) {
  const at = new Date().toISOString();
  ins(raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle',
    p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: lyleCats });
  ins(raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://push.test/bray',
    p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: brayCats });
  ins(raw, 'push_subscriptions', { id: 'sub_drv', identity: 'DRIVER', endpoint: 'https://push.test/driver',
    p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
}
function stub() {
  const hits = [];
  return { hits, fetchImpl: async (url, init) => { hits.push({ url, auth: init && init.headers && init.headers.Authorization }); return { status: 201 }; } };
}
/* A real obligation that pushes: kind 'NEED' = a driver still needed on `date` (DRIVER_REQUIRED, Lyle);
   kind 'PLAN' = a new plan awaiting approval for `date` (REPAIR_APPROVAL, Lyle). */
async function raiseNeed(db, { kind = 'NEED', date }) {
  return raiseMany(db, [kind === 'PLAN'
    ? { type: 'ROUTE_REPAIR_NEEDS_APPROVAL', entityType: 'delivery_date', entityId: date, urgency: 'HIGH', summary: 'A new plan needs approval' }
    : { type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: date, urgency: 'HIGH', summary: 'STAFFING SHORT' }]);
}
/* The 7 PM wheelbarrow-and-strap alert (release-c gear) is off here: these fixtures put drivers on tomorrow's routes
   with no phone, so after 7 PM Eastern it would buzz beside the kinds this suite is about (gear-night-before holds it). */
const quietOff = (db) => writeRules(db, { quiet: { on: false }, kinds: { DRIVER_GEAR_NOT_CONFIRMED: { on: false } } }, { actor: 'TEST' });

/* A day with one approved route for one driver, one customer, and nothing done yet. */
function routeDay(raw, { date, leaves = '09:35', id = 'r1', said = 'YES' }) {
  const ts = new Date().toISOString();
  ins(raw, 'drivers', { id: 'drv_' + id, display_name: 'ZZ Driver ' + id.toUpperCase(), active: 1, training_status: 'READY',
    driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'orders', { id: 'ord_' + id, canonical_key: 'k_' + id, customer_name: 'ZZ Customer ' + id.toUpperCase(),
    phone: '(555) 010-0177', address: '177 Fixture Rd', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED',
    requested_date: date, planned_date: date, amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
  ins(raw, 'routes', { id, route_date: date, driver_id: 'drv_' + id, status: 'APPROVED', version: 1, created_at: ts, updated_at: ts,
    planned_schedule_json: JSON.stringify({ starts_at_barn: '09:00', load_segments: [{ segment: 1, leaves_barn: leaves }] }) });
  ins(raw, 'route_stops', { id: 'stp_' + id, route_id: id, order_id: 'ord_' + id, stop_sequence: 1, load_index: 1,
    status: 'PENDING', created_at: ts, updated_at: ts });
  ins(raw, 'driver_availability', { id: 'av_' + id, driver_id: 'drv_' + id, delivery_date: date, response: said,
    created_at: ts, updated_at: ts });
}

console.log('\n== 0. the two truck kinds are deleted: nothing could ever raise them ==');
{
  ok('there is no truck-notice endpoint on this lane', !existsSync('functions/api/driver/truck-notice.js') &&
     !existsSync('functions/_lib/truck-notice.mjs'));
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
  const writers = walk('functions').filter((f) => /\.(m?js)$/.test(f)).filter((f) => {
    const src = readFileSync(f, 'utf8');
    return /(^|[^\w])type:\s*['"]DRIVER_(TRUCK_CHANGE|NEEDS_TRUCK)['"]/.test(src) ||
      /['"]DRIVER_(TRUCK_CHANGE|NEEDS_TRUCK)['"]\s*,\s*entityType/.test(src);
  });
  eq('  and nothing in functions/ raises DRIVER_TRUCK_CHANGE or DRIVER_NEEDS_TRUCK', writers, []);
  ok('  both are gone from the catalogue and from the push set', ['DRIVER_TRUCK_CHANGE', 'DRIVER_NEEDS_TRUCK']
     .every((c) => !NOTIFY_KINDS.some((k) => k.category === c) && !PUSH[c] && !isPushKind(c)));
}

console.log('\n== 1. the catalogue: what can buzz, and who it can ever reach ==');
{
  const cats = NOTIFY_KINDS.map((k) => k.category);
  ok('every kind has words (a title and a body)', cats.every((c) => isPushKind(c) && PUSH[c]), cats.filter((c) => !PUSH[c]));
  ok('  and the words carry a first name at most: never a phone number or an address (the fee kinds name the fee the owner asked for)',
     cats.every((c) => !/\d{3}[-. ]\d{4}|\b\d+ \w+ (Rd|St|Ave|Road|Street)\b|customer_name|driver_name/.test(pushSentence(c, { delivery_date: today }))));
  /* new-order-push-1 (Lyle, 2026-11-02): "The absolute only time I get a notification ... is from the new order comes
     in." Lyle's phone hears NEW_ORDER and nothing else; every other kind that was his goes to Bray, whatever is saved. */
  eq('  Lyle is told about a NEW_ORDER by default, and only Lyle', recipientsFor(defaultRules(), 'NEW_ORDER', 'OPERATOR'), ['OPERATOR']);
  for (const want of ['ROUTE_NOT_STARTED', 'PROMISE_MISS', 'CUSTOMER_COMPLAINT', 'LONG_DISTANCE_UNPRICED',
    'CUSTOMER_ISSUE_OPEN', 'REVIEW_LOW', 'DAY_AFTER_READY']) {
    ok('  ' + want + ' (Lyle\u2019s card) buzzes Bray, never Lyle', recipientsFor(defaultRules(), want, NOTIFY_KINDS.find((k) => k.category === want).owner).join() === 'BRAY');
  }
  {
    const saved = defaultRules();
    for (const c of Object.keys(saved.kinds)) if (saved.kinds[c].to !== 'DRIVER') saved.kinds[c].to = 'BOTH';
    ok('  a rule saved as "Lyle and Bray" still never reaches Lyle for anything but a new order',
       NOTIFY_KINDS.every((k) => recipientsFor(saved, k.category, k.owner).includes('OPERATOR') === (k.category === 'NEW_ORDER')));
  }
  for (const want of ['DRIVER_DROPPED', 'DRIVER_REQUIRED']) {
    ok('  Bray is told about ' + want + ' by default (he asks the drivers)',
       recipientsFor(defaultRules(), want, NOTIFY_KINDS.find((k) => k.category === want).owner).join() === 'BRAY');
  }
  eq('  a payment that does not match is Bray’s (the money split), not Lyle’s',
     recipientsFor(defaultRules(), 'PAYMENT_MISMATCH', 'BRAY'), ['BRAY']);
  const everyone = new Set();
  for (const k of NOTIFY_KINDS) for (const to of TO_CHOICES) for (const own of ['OPERATOR', 'BRAY', 'DRIVER', 'CUSTOMER', null]) {
    const r = normalizeRules({ kinds: { [k.category]: { on: true, to } } });
    for (const x of recipientsFor(r, k.category, own)) everyone.add(x);
  }
  eq('NOBODY BUT LYLE AND BRAY can ever be a recipient, whatever the rules or the owner say', [...everyone].sort(), ['BRAY', 'OPERATOR']);
  const bad = normalizeRules({ kinds: { NOT_A_KIND: { on: true }, DRIVER_DROPPED: { on: 'yes', to: 'CUSTOMER' } },
    quiet: { start: '25:00', end: 'later' } });
  ok('  a made-up kind is dropped, a bad value keeps the default, a bad time keeps the default',
     !bad.kinds.NOT_A_KIND && bad.kinds.DRIVER_DROPPED.on === true && bad.kinds.DRIVER_DROPPED.to === 'OWNER' &&
     bad.quiet.start === '21:00' && bad.quiet.end === '07:00', bad.kinds.DRIVER_DROPPED);
}

console.log('\n== 2. a driver still needed buzzes Lyle once and opens the day at who is available ==');
{
  const { raw, db } = freshDb();
  phones(raw);
  await quietOff(db);
  const date = addDays(today, 1);
  await raiseNeed(db, { kind: 'NEED', date });
  const s = stub();
  const now = () => new Date().toISOString();
  await syncOperatorEvents(db, ENV, { now: now(), today, throttle: false, push: false });
  const r = await dispatchPending(db, ENV, { now: now(), fetchImpl: s.fetchImpl });
  eq('one push, for DRIVER_REQUIRED, to Bray only (he asks the drivers; owner rule 2026-10-11)', [r.length, r[0] && r[0].category, s.hits.map((h) => h.url)],
     [1, 'DRIVER_REQUIRED', ['https://push.test/bray']]);
  ok('  signed with VAPID', /^vapid t=/.test(String(s.hits[0] && s.hits[0].auth)), s.hits[0]);
  const again = await dispatchPending(db, ENV, { now: now(), fetchImpl: s.fetchImpl });
  for (let i = 0; i < 5; i++) await syncOperatorEvents(db, ENV, { now: now(), today, throttle: false, push: false });
  const again2 = await dispatchPending(db, ENV, { now: now(), fetchImpl: s.fetchImpl });
  eq('  the same need again, synced five more times: no second buzz', [again.length, again2.length, s.hits.length], [0, 0, 1]);
  eq('  the ledger holds one delivered row for it',
     raw.prepare(`SELECT category, delivered, attempted FROM notification_sends`).all().map((x) => [x.category, x.delivered, x.attempted]),
     [['DRIVER_REQUIRED', 1, 1]]);
  const lock = await latestPushFor(db, 'https://push.test/bray');
  const obl = raw.prepare(`SELECT id FROM operator_obligations WHERE type = 'DAY_STAFFING'`).get().id;
  const evId = raw.prepare(`SELECT id FROM operator_events WHERE push_category = 'DRIVER_REQUIRED'`).get().id;
  eq('  the lock screen names the day and the one thing to do', [lock.title, lock.body],
     ['A driver is needed tomorrow', 'Nobody is lined up to drive yet. Tap to see who is free.']);
  eq('  and a tap opens that day at who is available, carrying its own alert id and task', lock.url,
     '/operator/#to=routes&date=' + date + '&open=avail&card=' + encodeURIComponent('obl:' + obl) +
     '&task=' + encodeURIComponent('obl:' + obl) + '&ev=' + evId);
  /* TODAY draws the same key on the card, so the phone can find it. */
  const body = await (await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer t' } }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' }, params: {}, waitUntil: () => {} })).json();
  const card = (body.needs_you || []).find((n) => (n.card_keys || []).includes('obl:' + obl));
  ok('  TODAY carries that key on the card the push names', !!card, (body.needs_you || []).map((n) => n.card_keys));
  eq('  and that card is Bray’s (owner rule 2026-10-11)', card && card.owner, 'BRAY');
}

console.log('\n== 3. a driver who has not left: LATE buzzes, NO_SHOW buzzes again (escalation), nothing else does ==');
{
  const { raw, db } = freshDb();
  phones(raw);
  routeDay(raw, { date: today, leaves: '09:35' });
  const s = stub();
  const at = (hh, mm) => iso(eastern(today, hh, mm));
  eq('nobody is late before twenty minutes', (await routesNotStarted(db, { date: today, nowMs: eastern(today, 9, 50) })).length, 0);
  const late = await routesNotStarted(db, { date: today, nowMs: eastern(today, 10, 0) });
  eq('  at 10:00 for a 9:35 leave: LATE, 25 minutes', late.map((x) => [x.level, x.minutes_late, x.planned_leave_words]), [['LATE', 25, '9:35 AM']]);
  await syncOperatorEvents(db, ENV, { now: at(10, 0), today, throttle: false, push: false });
  const r1 = await dispatchPending(db, ENV, { now: at(10, 0), fetchImpl: s.fetchImpl });
  eq('  one ROUTE_NOT_STARTED push, to Bray (Lyle hears new orders only, 2026-11-02)', [r1.map((x) => x.category), s.hits.map((h) => h.url)],
     [['ROUTE_NOT_STARTED'], ['https://push.test/bray']]);
  await syncOperatorEvents(db, ENV, { now: at(10, 10), today, throttle: false, push: false });
  eq('  ten minutes later, still LATE: no second buzz', (await dispatchPending(db, ENV, { now: at(10, 10), fetchImpl: s.fetchImpl })).length, 0);
  await syncOperatorEvents(db, ENV, { now: at(10, 25), today, throttle: false, push: false });
  const r2 = await dispatchPending(db, ENV, { now: at(10, 25), fetchImpl: s.fetchImpl });
  eq('  at 45+ minutes it ESCALATES to a no-show: one more buzz', [r2.map((x) => x.category), s.hits.length], [['ROUTE_NO_SHOW'], 2]);
  await syncOperatorEvents(db, ENV, { now: at(10, 40), today, throttle: false, push: false });
  eq('  and the no-show re-derived does not buzz again', (await dispatchPending(db, ENV, { now: at(10, 40), fetchImpl: s.fetchImpl })).length, 0);
  const lock = await latestPushFor(db, 'https://push.test/bray', { now: eastern(today, 10, 41) });
  /* Each push is handed out ONCE, oldest first: the first fetch is the LATE alert, the second the NO_SHOW. */
  const lateRow = raw.prepare(`SELECT id FROM operator_events WHERE push_category = 'ROUTE_NOT_STARTED'`).get().id;
  const noShowRow = raw.prepare(`SELECT id FROM operator_events WHERE push_category = 'ROUTE_NO_SHOW'`).get().id;
  const urlFor = (id) => '/operator/#to=now&date=' + today + '&driver=drv_r1&card=' + encodeURIComponent('late:r1') + '&task=' + encodeURIComponent('late:r1') + '&ev=' + id;
  eq('  the first push opens that driver on NOW (status and a call button) with its OWN alert id', [lock.url, lock.title, lock.body],
     [urlFor(lateRow), 'Driver hasn\u2019t left the barn', 'He was due to leave at 9:35 AM. Tap to see where he is.']);
  const lock2 = await latestPushFor(db, 'https://push.test/bray', { now: eastern(today, 10, 41) });
  eq('  the second push is the no-show, with ITS OWN id, and says who plainly', [lock2.url, lock2.title, lock2.body],
     [urlFor(noShowRow), 'Driver hasn\u2019t started his route', 'It is 45 minutes past the planned start. Tap to call Driver.']);
  eq('  and a third fetch, with no push behind it, is handed nothing (never the newest again)',
     await latestPushFor(db, 'https://push.test/bray', { now: eastern(today, 10, 42) }), null);
  eq('  Lyle\u2019s phone is handed nothing about a late driver (new orders only, 2026-11-02)',
     await latestPushFor(db, 'https://push.test/lyle', { now: eastern(today, 10, 42) }), null);
  ins(raw, 'route_departures', { id: 'dep1', route_id: 'r1', driver_id: 'drv_r1', delivery_date: today,
    departed_at: at(10, 41), created_at: at(10, 41), updated_at: at(10, 41) });
  eq('  once the phone records leaving, the route is not late any more',
     (await routesNotStarted(db, { date: today, nowMs: eastern(today, 10, 45) })).length, 0);
  routeDay(raw, { date: today, leaves: '09:35', id: 'r2', said: 'NO' });
  eq('  a driver who said NO is a dropped driver (its own louder card), not a late one',
     (await routesNotStarted(db, { date: today, nowMs: eastern(today, 10, 45) })).map((x) => x.route_id), []);
  eq('plannedLeaveMin reads the frozen plan; no plan, no clock', [plannedLeaveMin(JSON.stringify({ starts_at_barn: '08:10' })),
    plannedLeaveMin(null), lateLevel(19), lateLevel(20), lateLevel(45)], [490, null, null, 'LATE', 'NO_SHOW']);
}

console.log('\n== 4. the owner split, a complaint, a payment, and a fee undecided on a sent day ==');
{
  const { raw, db } = freshDb();
  phones(raw);
  await quietOff(db);
  const date = addDays(today, 1);
  routeDay(raw, { date, leaves: '09:00', id: 'r3' });
  const t = new Date().toISOString();
  ins(raw, 'exceptions', { id: 'exc_c', route_stop_id: 'stp_r3', severity: 'CRITICAL', type: 'COMPLAINT', message: 'x', resolved: 0, created_at: t });
  ins(raw, 'exceptions', { id: 'exc_p', route_stop_id: 'stp_r3', severity: 'WARN', type: 'PAYMENT_MISMATCH', message: 'x', resolved: 0, created_at: t });
  const s = stub();
  await syncOperatorEvents(db, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  const r = await dispatchPending(db, ENV, { now: new Date().toISOString(), fetchImpl: s.fetchImpl });
  const by = Object.fromEntries(r.map((x) => [x.category, x.to]));
  eq('a complaint and a payment mismatch both buzz Bray (Lyle hears new orders only, 2026-11-02)', [by.CUSTOMER_COMPLAINT, by.PAYMENT_MISMATCH], [['BRAY'], ['BRAY']]);
  ok('  the driver-identity row is never buzzed', !s.hits.some((h) => /driver$/.test(h.url)), s.hits.map((h) => h.url));
  const lb1 = await latestPushFor(db, 'https://push.test/bray'), lb2 = await latestPushFor(db, 'https://push.test/bray');
  const evOf = (cat) => raw.prepare(`SELECT id FROM operator_events WHERE push_category = ?`).get(cat).id;
  const shown = [lb1, lb2].filter(Boolean).map((x) => [x.title, x.url]).sort();
  eq('  each alert is shown once on Bray\u2019s lock screen, and opens its place', shown,
     [['ZZ reported a problem', '/operator/#to=today&open=order&order=ord_r3&card=exc%3Aexc_c&task=exc%3Aexc_c&ev=' + evOf('CUSTOMER_COMPLAINT')],
      ['ZZ\u2019s payment doesn\u2019t match', '/operator/#to=money&date=' + date + '&order=ord_r3&card=exc%3Aexc_p&task=exc%3Aexc_p&ev=' + evOf('PAYMENT_MISMATCH')]].sort());
  eq('  Lyle\u2019s phone is handed nothing', await latestPushFor(db, 'https://push.test/lyle'), null);
  eq('  the driver-identity row asks and is told nothing', await latestPushFor(db, 'https://push.test/driver'), null);

  /* A fee nobody decided: quiet while the day is a draft, a buzz the moment the day is sent. */
  await raiseMany(db, [{ type: 'LONG_DISTANCE_PRICE_REQUIRED', entityType: 'order', entityId: 'ord_r3', urgency: 'HIGH', summary: 'Decide the fee' }]);
  raw.prepare(`UPDATE routes SET status = 'DRAFT' WHERE id = 'r3'`).run();
  await syncOperatorEvents(db, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  eq('  an undecided fee on a day not yet sent does not buzz',
     (await dispatchPending(db, ENV, { now: new Date().toISOString(), fetchImpl: s.fetchImpl })).map((x) => x.category), []);
  raw.prepare(`UPDATE routes SET status = 'APPROVED' WHERE id = 'r3'`).run();
  await syncOperatorEvents(db, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  eq('  the same fee once the day is sent: one buzz, to Bray',
     (await dispatchPending(db, ENV, { now: new Date().toISOString(), fetchImpl: s.fetchImpl })).map((x) => [x.category, x.to]),
     [['LONG_DISTANCE_UNPRICED', ['BRAY']]]);

  /* TODAY draws the keys those pushes name. */
  const body = await (await todayGet({ request: new Request('https://x/api/operator/today?date=' + date, { headers: { Authorization: 'Bearer t' } }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' }, params: {}, waitUntil: () => {} })).json();
  const keys = (body.needs_you || []).flatMap((n) => n.card_keys || []);
  ok('  TODAY carries exc:exc_c and exc:exc_p on their cards', keys.includes('exc:exc_c') && keys.includes('exc:exc_p'), keys);
  const pay = (body.needs_you || []).find((n) => (n.card_keys || []).includes('exc:exc_p'));
  eq('  and the payment card is Bray’s on TODAY too', pay && pay.owner, 'BRAY');
}

console.log('\n== 5. the owner’s rules: off, both, and a phone that named its kinds ==');
{
  const { raw, db } = freshDb();
  phones(raw);
  await writeRules(db, { quiet: { on: false }, kinds: { REPAIR_APPROVAL: { on: false }, DRIVER_REQUIRED: { to: 'BOTH' } } }, { actor: 'TEST' });
  ins(raw, 'drivers', { id: 'drv_n', display_name: 'ZZ Nobody', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER',
    created_at: iso(Date.now()), updated_at: iso(Date.now()) });
  await raiseNeed(db, { kind: 'PLAN', date: addDays(today, 1) });
  await raiseNeed(db, { kind: 'NEED', date: addDays(today, 2) });
  const s = stub();
  await syncOperatorEvents(db, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  const r = await dispatchPending(db, ENV, { now: new Date().toISOString(), fetchImpl: s.fetchImpl });
  eq('a kind the owner switched off sends nothing and writes nothing', [r.map((x) => x.category),
    raw.prepare(`SELECT COUNT(*) AS n FROM notification_sends WHERE category = 'REPAIR_APPROVAL'`).get().n], [['DRIVER_REQUIRED'], 0]);
  eq('  a kind sent to BOTH still reaches only Bray: Lyle\u2019s phone hears new orders only (2026-11-02)', s.hits.map((h) => h.url).sort(), ['https://push.test/bray']);
  const stored = await readRules(db);
  eq('  the rules were saved as a patch: everything else kept its default',
     [stored.kinds.DRIVER_DROPPED.on, stored.kinds.DRIVER_DROPPED.to, stored.kinds.DRIVER_REQUIRED.to, stored.updated_by],
     [true, 'OWNER', 'BOTH', 'TEST']);
  /* A phone that subscribed with an explicit list (before notify-lyle-1) keeps it. */
  const { raw: raw2, db: db2 } = freshDb();
  phones(raw2, { brayCats: JSON.stringify(['DRIVER_DROPPED']) });
  await quietOff(db2);
  ins(raw2, 'drivers', { id: 'drv_m', display_name: 'ZZ M', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER',
    created_at: iso(Date.now()), updated_at: iso(Date.now()) });
  await raiseNeed(db2, { kind: 'NEED', date: addDays(today, 1) });
  await syncOperatorEvents(db2, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  eq('  a phone that named only DRIVER_DROPPED is not buzzed for a driver-needed alert', (await dispatchPending(db2, ENV,
    { now: new Date().toISOString(), fetchImpl: stub().fetchImpl })).length, 0);
}

console.log('\n== 6. quiet hours: ordinary alerts are held to the morning; urgent ones go through ==');
{
  const R = defaultRules();
  const day = '2026-11-14';                       // EST, so the window is not a DST edge
  ok('21:00–07:00 Eastern by default', inQuiet(R, eastern(day, 23, 0)) && inQuiet(R, eastern(day, 6, 55)) &&
     !inQuiet(R, eastern(day, 7, 0)) && !inQuiet(R, eastern(day, 20, 59)));
  eq('  the end of tonight’s quiet hours is 7:00 the next morning',
     businessMinutes(quietEndAfter(R, eastern(day, 23, 0))), 7 * 60);
  const ev = (cat, owner, hh, mm, d = day) => ({ push_category: cat, owner, occurred_at: iso(eastern(d, hh, mm)) });
  const held = decide(R, ev('DRIVER_REQUIRED', 'OPERATOR', 21, 40), eastern(day, 21, 45));
  eq('a driver-needed alert at 9:40 pm is HELD, until 7:00', [held.send, held.reason, businessMinutes(Date.parse(held.until))], [false, 'QUIET_HOURS', 420]);
  const next = addDays(day, 1);
  eq('  and is news again at 7:00 the next morning', decide(R, ev('DRIVER_REQUIRED', 'OPERATOR', 21, 40), eastern(next, 7, 5)).send, true);
  eq('  but not at 9:00 (held past its moment, still on TODAY)', decide(R, ev('DRIVER_REQUIRED', 'OPERATOR', 21, 40), eastern(next, 9, 0)).reason, 'STALE');
  eq('  an alert from 8:50 pm still unsent at 9:00 pm is held too, not lost',
     [decide(R, ev('DRIVER_REQUIRED', 'OPERATOR', 20, 50), eastern(day, 21, 5)).reason,
      decide(R, ev('DRIVER_REQUIRED', 'OPERATOR', 20, 50), eastern(next, 7, 10)).send], ['QUIET_HOURS', true]);
  eq('a driver dropping out at 6:30 am goes straight through', decide(R, ev('DRIVER_DROPPED', 'OPERATOR', 6, 30), eastern(day, 6, 31)).send, true);
  const R2 = normalizeRules({ kinds: { DRIVER_DROPPED: { through_quiet: false } } });
  eq('  unless the owner says even that waits', decide(R2, ev('DRIVER_DROPPED', 'OPERATOR', 6, 30), eastern(day, 6, 31)).reason, 'QUIET_HOURS');
  eq('quiet hours off: nothing is held', decide(normalizeRules({ quiet: { on: false } }), ev('DRIVER_REQUIRED', 'OPERATOR', 23, 0), eastern(day, 23, 1)).send, true);

  /* End to end through the ledger: held at night (recorded as held, no round used), sent at 7. */
  const { raw, db } = freshDb();
  phones(raw);
  const s = stub();
  const e = { ...ev('DRIVER_REQUIRED', 'OPERATOR', 22, 0), subject_type: 'delivery_date', subject_id: next, dedupe_key: 'dk1' };
  const night = await dispatchPushes(db, ENV, [e], { now: iso(eastern(day, 22, 1)), fetchImpl: s.fetchImpl });
  eq('  at night: held, nothing sent', [night.map((x) => x.held), s.hits.length], [[true], 0]);
  eq('  the ledger says HELD_QUIET_HOURS and has used no round',
     raw.prepare(`SELECT delivered, rounds, substr(last_error, 1, 16) AS e FROM notification_sends`).all().map((x) => [x.delivered, x.rounds, x.e]),
     [[0, 0, 'HELD_QUIET_HOURS']]);
  const morning = await dispatchPushes(db, ENV, [e], { now: iso(eastern(next, 7, 0)), fetchImpl: s.fetchImpl });
  eq('  at 7:00: sent once, delivered', [morning.map((x) => x.delivered), s.hits.length,
    raw.prepare(`SELECT delivered FROM notification_sends`).get().delivered], [[1], 1, 1]);
}

console.log('\n== 7. no signing key: fail honestly, keep the card, name the secret ==');
{
  const { raw, db } = freshDb();
  phones(raw);
  await quietOff(db);
  ins(raw, 'drivers', { id: 'drv_k', display_name: 'ZZ K', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER',
    created_at: iso(Date.now()), updated_at: iso(Date.now()) });
  await raiseNeed(db, { kind: 'NEED', date: addDays(today, 1) });
  await syncOperatorEvents(db, {}, { now: new Date().toISOString(), today, throttle: false, push: false });
  let called = 0;
  const r = await dispatchPending(db, {}, { now: new Date().toISOString(), fetchImpl: async () => { called++; return { status: 201 }; } });
  eq('nothing is sent, and the answer names HSF_VAPID_PRIVATE_KEY', [called, r.map((x) => [x.error, x.missing, x.delivered])],
     [0, [['NOT_CONFIGURED', 'HSF_VAPID_PRIVATE_KEY', 0]]]);
  const row = raw.prepare(`SELECT delivered, rounds, attempted, last_error FROM notification_sends`).get();
  ok('  the ledger records why, without using a round', row.delivered === 0 && row.rounds === 0 && /HSF_VAPID_PRIVATE_KEY/.test(row.last_error), row);
  eq('  the obligation (the TODAY card) is still open',
     raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'DAY_STAFFING' AND completed_at IS NULL`).get().n, 1);
  const s = stub();
  const later = await dispatchPending(db, ENV, { now: new Date().toISOString(), fetchImpl: s.fetchImpl });
  eq('  the moment a sender has the key, it still goes — once', [later.map((x) => x.delivered), s.hits.length], [[1], 1]);
  const none = sendingReadiness({});
  eq('readiness with no key names the secret, where it goes and the exact command',
     [none.pages_signing_key, none.missing.map((m) => m.secret), /pages secret put HSF_VAPID_PRIVATE_KEY --project-name=sop/.test(none.missing[0].fix)],
     [false, ['HSF_VAPID_PRIVATE_KEY'], true]);
  const withKey = sendingReadiness({ HSF_VAPID_PRIVATE_KEY: 'zz-not-a-real-key-zz' });
  ok('  with a key: ready, and the value appears nowhere in the answer',
     withKey.pages_signing_key === true && withKey.missing.length === 0 && !JSON.stringify(withKey).includes('zz-not-a-real-key-zz'), withKey);
}

console.log('\n== 8. where a tap goes: one key, built the same on both sides ==');
{
  eq('obligation, exception, dropped, late, promise', [
    cardKeyFor({ obligation_id: 'obl_1', source: 'OBLIGATION', subject_id: 'x' }),
    cardKeyFor({ source: 'EXCEPTION', subject_id: 'exc_1' }), cardKeyFor({ source: 'ROUTE', subject_id: 'rte_1' }),
    cardKeyFor({ source: 'ROUTE_LATE', subject_id: 'rte_1' }), cardKeyFor({ source: 'PROMISE_RISK', subject_id: 'stp_1' })],
    ['obl:obl_1', 'exc:exc_1', 'drop:rte_1', 'late:rte_1', 'stop:stp_1']);
  eq('  TODAY’s cards produce the same keys', [
    cardKeysOfNeed({ obligation_id: 'obl_1' }), cardKeysOfNeed({ exception_id: 'exc_1' }),
    cardKeysOfNeed({ type: 'DRIVER_DROPPED_OUT', route_id: 'rte_1' }), cardKeysOfNeed({ type: 'ROUTE_NOT_STARTED', route_id: 'rte_1' }),
    cardKeysOfNeed({ type: 'PROMISE_AT_RISK', route_stop_id: 'stp_1' })],
    [['obl:obl_1'], ['exc:exc_1'], ['drop:rte_1'], ['late:rte_1'], ['stop:stp_1']]);
  eq('  an address carries the screen, the place, the card, the task and its own alert id',
     deepLinkFor({ id: 'oev_1', obligation_id: 'obl_1', source: 'OBLIGATION', event_type: 'DRIVER_REQUIRED', delivery_date: '2026-10-10' }),
     '/operator/#to=routes&date=2026-10-10&open=avail&card=obl%3Aobl_1&task=obl%3Aobl_1&ev=oev_1');
  eq('  an event with no card still has a place', deepLinkFor({ id: 'oev_2', source: 'SYSTEM', event_type: 'PLANNER_FAILURE', delivery_date: '2026-10-10' }),
     '/operator/#to=routes&date=2026-10-10&open=plan&ev=oev_2');

  /* The route-not-started card on TODAY itself, on the real clock. */
  const { raw, db } = freshDb();
  const nowMin = businessMinutes();
  const plannedMin = Math.max(0, nowMin - 25);
  const hh = String(Math.floor(plannedMin / 60)).padStart(2, '0'), mm = String(plannedMin % 60).padStart(2, '0');
  routeDay(raw, { date: today, leaves: hh + ':' + mm, id: 'r9' });
  const body = await (await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer t' } }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' }, params: {}, waitUntil: () => {} })).json();
  const card = (body.needs_you || []).find((n) => n.type === 'ROUTE_NOT_STARTED');
  if (nowMin - plannedMin >= 20) {
    ok('TODAY shows the not-left card with the key a push names, on Lyle’s list',
       !!card && (card.card_keys || []).includes('late:r9') && card.owner === 'OPERATOR', card);
    ok('  it asks for a call, never a verdict', !!card && /Call /.test(card.recommended_action) && /not recorded leaving/.test(card.detail), card);
  } else {
    ok('TODAY shows no not-left card in the first twenty minutes after midnight', !card, card);
  }
}

console.log('\n== 9. the API: rules behind the operator login, saved as a patch, honest about the key ==');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || 'local-dev-operator-token-abc123';
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('   (no dev server — the API half needs one)'); notRun++;
} else {
  const call = async (path, { method, body, token = TOKEN } = {}) => {
    const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  eq('no login, no rules', (await call('/api/operator/notify-rules', { token: null })).status, 401);
  const g = await call('/api/operator/notify-rules');
  ok('the rules read, with every kind and who it goes to', g.status === 200 && (g.data.kinds || []).length === NOTIFY_KINDS.length &&
     g.data.kinds.every((k) => k.goes_to.every((x) => x === 'OPERATOR' || x === 'BRAY')), g.data && g.data.kinds && g.data.kinds[0]);
  const before = g.data.rules;
  const s1 = await call('/api/operator/notify-rules', { body: { kinds: { PROMISE_TIGHT: { on: false }, BOGUS: { on: true } } } });
  ok('  a save is a patch: one kind off, the made-up one dropped, the rest untouched',
     s1.status === 200 && s1.data.rules.kinds.PROMISE_TIGHT.on === false && !s1.data.rules.kinds.BOGUS &&
     s1.data.rules.kinds.DRIVER_DROPPED.on === before.kinds.DRIVER_DROPPED.on, s1.data && s1.data.rules);
  eq('  a bad quiet-hours time is refused', (await call('/api/operator/notify-rules', { body: { quiet: { start: '9pm' } } })).status, 400);
  await call('/api/operator/notify-rules', { body: { kinds: { PROMISE_TIGHT: { on: before.kinds.PROMISE_TIGHT.on } } } });
  const sending = g.data.sending || {};
  ok('  the answer says whether this app can sign, as a boolean, never a value',
     typeof sending.pages_signing_key === 'boolean' && !/BEGIN|"d":/.test(JSON.stringify(sending)), sending);
  if (!sending.pages_signing_key) {
    const ep = 'https://push.test/notify-lyle-' + Date.now();
    await call('/api/operator/push-subscription', { body: { endpoint: ep, keys: { p256dh: 'B'.repeat(87), auth: 'C'.repeat(22) } } });
    const t = await call('/api/operator/push-test', { body: {} });
    ok('a test with no key on this server is refused, naming HSF_VAPID_PRIVATE_KEY and where it goes',
       t.status === 400 && /HSF_VAPID_PRIVATE_KEY/.test(t.data.error.message) && /Pages/.test(t.data.error.message), t.data && t.data.error);
    const sub = (await call('/api/operator/push-subscription')).data.subscriptions.find((x) => x.categories === 'OWNER_RULES');
    ok('  a phone that subscribes with no list follows the owner’s rules', !!sub, sub);
    await call('/api/operator/push-subscription?endpoint=' + encodeURIComponent(ep), { method: 'DELETE' });
  } else {
    console.log('   (this server holds a signing key; the no-key half is covered in memory above)'); notRun++;
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN ' + notRun);
process.exit(failures ? 1 : 0);
