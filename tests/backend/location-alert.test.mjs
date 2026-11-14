/* LOCATION OFF ON HIS ROUTE: TOLD AT ONCE (live-track-1, owner 2026-11-13).
 *
 * Owner (Bray), 11/13 night: "I need to know immediately if any of these guys don't allow location permission, that's
 * really, really important, ASAP." What this suite holds, against every migration in an in-memory database:
 *
 *   NO FIX       a driver who tapped GO 5 minutes ago with not one position since is a problem (NO_FIX), whatever his
 *                phone last reported; under 5 minutes, or with a position since GO, it is not
 *   SEVERE       during his route today, location off / blocked, sharing turned off, or NO_FIX is SEVERE: a red
 *                (CRITICAL) TODAY card with one-tap TEXT him in the owner's words, then CALL
 *   ITS OWN PUSH severe buzzes as DRIVER_LOCATION_DENIED (urgent: quiet hours never hold it), apart from the milder
 *                DRIVER_LOCATION_OFF, so a route already buzzed for "not on Always" buzzes again when location goes
 *                off; the same state re-derived buzzes nobody; tomorrow's route is never severe
 *   CLEARS       a position arriving clears NO_FIX by itself
 *   OPENS TODAY  the severe push opens TODAY at his card (the TEXT button), not NOW
 *
 *   node tests/backend/location-alert.test.mjs     (pure: no server) */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { syncOperatorEvents } from '../../functions/_lib/operator-events.mjs';
import { writeRules, NOTIFY_KINDS, recipientsFor, defaultRules } from '../../functions/_lib/notify-rules.mjs';
import { notificationFor, isPushKind } from '../../functions/_lib/notify-target.mjs';
import { judgeLocation, locationProblems, locationOffText, SEVERE_PROBLEMS, NO_FIX_MINUTES }
  from '../../functions/_lib/location-permission.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestPost as locationPost } from '../../functions/api/driver/location.js';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const NOW = Date.now();
const iso = (ms = NOW) => new Date(ms).toISOString();
const minAgo = (m) => iso(NOW - m * 60000);
const today = businessToday();
const tomorrow = addDays(today, 1);

/* ==================================================================================================================
   1. THE RULE
   ================================================================================================================== */
console.log('\n== GO with no position ==');
{
  const nat = (permission) => ({ state: { provider: 'NATIVE_BACKGROUND', permission }, at: minAgo(600) });
  const J = (report, extra = {}) => judgeLocation({ driverName: 'Conrad Halvard', report, departed: true, now: NOW, ...extra });
  eq('5 min is the line', NO_FIX_MINUTES, 5);
  const nf = J(nat('NOT_DETERMINED'), { goAt: minAgo(7), lastFixAt: null });
  eq('GO 7 min ago, no position: NO_FIX (worse than "not answered")', nf && nf.problem, 'NO_FIX');
  ok('  says when he left and how long ago', nf && /^Conrad started his route and HSF has no location from his phone$/.test(nf.headline) &&
     /tapped GO at \d+:\d\d [AP]M \(7 min ago\)/.test(nf.detail), nf);
  eq('  even when his phone last said Always (a denial it never reported looks like this)',
     (J(nat('ALWAYS'), { goAt: minAgo(7), lastFixAt: null }) || {}).problem, 'NO_FIX');
  eq('GO 3 min ago: not yet', (J(nat('ALWAYS'), { goAt: minAgo(3), lastFixAt: null }) || null), null);
  eq('a position since GO: no NO_FIX', J(nat('ALWAYS'), { goAt: minAgo(30), lastFixAt: minAgo(1) }), null);
  eq('  a position from the barn a minute before GO counts', J(nat('ALWAYS'), { goAt: minAgo(30), lastFixAt: minAgo(31) }), null);
  eq('  a position from hours before does not', (J(nat('ALWAYS'), { goAt: minAgo(30), lastFixAt: minAgo(200) }) || {}).problem, 'NO_FIX');
  eq('no GO time known (the status screen, NOW): never NO_FIX', J(nat('ALWAYS'), { goAt: null }), null);
  eq('severe: off, blocked, sharing off, no fix, went dark while driving', SEVERE_PROBLEMS, ['SHARING_OFF', 'LOCATION_OFF', 'LOCATION_BLOCKED', 'NO_FIX', 'STALE']);
  eq('the owner’s words', locationOffText('Conrad'),
    'Hey Conrad, this is Harry, Bray’s AI assistant. Your location is off in the HSF app. Please open Settings > HSF Driver > Location > Always.');
}

console.log('\n== the push kind ==');
{
  const k = NOTIFY_KINDS.find((x) => x.category === 'DRIVER_LOCATION_DENIED');
  ok('DRIVER_LOCATION_DENIED exists and is urgent (quiet hours never hold it)', !!k && k.urgent === true, k);
  ok('  it is a push kind', isPushKind('DRIVER_LOCATION_DENIED'));
  ok('  Bray hears it (Lyle’s phone hears new orders only)', recipientsFor(defaultRules(), 'DRIVER_LOCATION_DENIED', 'OPERATOR').includes('BRAY'));
  ok('  a phone can subscribe to it', /'DRIVER_LOCATION_DENIED'/.test(readFileSync(join(ROOT, 'functions/api/operator/push-subscription.js'), 'utf8')));
}

/* ==================================================================================================================
   2. A SATURDAY MORNING ON A REAL SCHEMA
   ================================================================================================================== */
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };

async function driverDay(raw, { id, name, date, departedMin = null, phone = '(555) 010-0144' }) {
  const ts = iso();
  ins(raw, 'drivers', { id: 'drv_' + id, display_name: name, phone, active: 1, training_status: 'READY',
    driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: 'drv_' + id, device_token_hash: await sha256Hex('tok_' + id),
    active: 1, created_at: ts });
  ins(raw, 'orders', { id: 'ord_' + id, canonical_key: 'k_' + id, customer_name: 'ZZ Customer ' + id,
    phone: '(555) 010-0177', address: '177 Fixture Rd', package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED',
    requested_date: date, planned_date: date, amount_due_cents: 34500, data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
  ins(raw, 'routes', { id: 'rte_' + id, route_date: date, driver_id: 'drv_' + id, status: 'APPROVED', version: 1,
    created_at: ts, updated_at: ts, approved_at: ts });
  ins(raw, 'route_stops', { id: 'stp_' + id, route_id: 'rte_' + id, order_id: 'ord_' + id, stop_sequence: 1, load_index: 1,
    status: 'PENDING', created_at: ts, updated_at: ts });
  if (departedMin !== null) {
    ins(raw, 'route_departures', { id: 'dep_' + id, route_id: 'rte_' + id, driver_id: 'drv_' + id, delivery_date: date,
      departed_at: minAgo(departedMin), created_at: minAgo(departedMin), updated_at: minAgo(departedMin) });
  }
}
function fixes(raw, id, date, minutesAgo) {
  const sid = 'trk_' + id;
  if (!raw.prepare(`SELECT 1 FROM driver_tracking_sessions WHERE id = ?`).get(sid)) {
    ins(raw, 'driver_tracking_sessions', { id: sid, driver_id: 'drv_' + id, route_id: 'rte_' + id, delivery_date: date,
      started_at: minAgo(Math.max(...minutesAgo) + 1), started_by: 'DEPARTED', provider: 'NATIVE_BACKGROUND', is_practice: 0,
      device_id: 'dev_' + id, created_at: iso(), updated_at: iso() });
  }
  minutesAgo.forEach((m, i) => ins(raw, 'driver_locations', { id: 'loc_' + id + '_' + m + '_' + i, session_id: sid,
    driver_id: 'drv_' + id, delivery_date: date, recorded_at: minAgo(m), received_at: minAgo(m), created_at: minAgo(m),
    lat: 34.2 + i * 0.001, lng: -84.1, accuracy_m: 8, speed_mps: 12, speed_basis: 'DEVICE', source: 'NATIVE_BACKGROUND', quality: 'GOOD' }));
}
const ctx = (db, id, body) => ({ request: new Request('https://x/api/driver/location', { method: 'POST',
  headers: { Authorization: 'Bearer tok_' + id, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
const tell = async (db, id, report) => (await (await locationPost(ctx(db, id, { action: 'PERMISSION', ...report }))).json());
const todayBody = async (db) => (await (await todayGet({ request: new Request('https://x/api/operator/today',
  { headers: { Authorization: 'Bearer t' } }), env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' },
  params: {}, waitUntil: () => {} })).json());
const locCards = (body) => (body.needs_you || []).filter((n) => n.type === 'DRIVER_LOCATION_NOT_ALWAYS');

console.log('\n== Saturday morning: five drivers ==');
{
  const { raw, db } = freshDb();
  await writeRules(db, { quiet: { on: false }, kinds: { DRIVER_GEAR_NOT_CONFIRMED: { on: false } } }, { actor: 'TEST' });
  for (const [sid, ident] of [['lyle', 'OPERATOR'], ['bray', 'BRAY']]) {
    ins(raw, 'push_subscriptions', { id: 'sub_' + sid, identity: ident, endpoint: 'https://push.test/' + sid,
      p256dh: 'x', auth: 'y', active: 1, created_at: iso(), categories_json: null });
  }
  const hits = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { hits.push(String(url)); return { status: 201 }; };

  await driverDay(raw, { id: 'a', name: 'Conrad Fixture', date: today, departedMin: 7 });   // GO 7 min ago, nothing since
  await driverDay(raw, { id: 'b', name: 'Milo Fixture', date: today, departedMin: 2 });     // GO 2 min ago, not answered yet
  await driverDay(raw, { id: 'c', name: 'Warrick Fixture', date: today, departedMin: 30 });    // While Using, positions arriving
  await driverDay(raw, { id: 'd', name: 'Brax Fixture', date: today, departedMin: 30 });    // said Don't Allow at GO
  await driverDay(raw, { id: 'e', name: 'Eli Fixture', date: tomorrow });                   // off, but his day is tomorrow
  for (const id of ['a', 'b']) await tell(db, id, { provider: 'NATIVE_BACKGROUND', permission: 'NOT_DETERMINED' });
  await tell(db, 'c', { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE' });
  await tell(db, 'd', { provider: 'NATIVE_BACKGROUND', permission: 'DENIED' });
  await tell(db, 'e', { provider: 'NATIVE_BACKGROUND', permission: 'DENIED' });
  fixes(raw, 'c', today, [25, 12, 1]);

  const probs = await locationProblems(db, {});
  const by = Object.fromEntries(probs.map((p) => [p.driver_name.split(' ')[0], p]));
  eq('who is asked about, and what is wrong', probs.map((p) => [p.driver_name.split(' ')[0], p.problem, p.severe]).sort(),
    [['Brax', 'LOCATION_OFF', true], ['Conrad', 'NO_FIX', true], ['Eli', 'LOCATION_OFF', false],
     ['Milo', 'NOT_ANSWERED', false], ['Warrick', 'NOT_ALWAYS', false]]);
  eq('Conrad’s text is the owner’s, with his first name', by.Conrad && by.Conrad.driver_text, locationOffText('Conrad'));
  eq('  a mild problem carries no text', by.Warrick && by.Warrick.driver_text, null);

  /* TODAY */
  const cards = locCards(await todayBody(db));
  const card = (n) => cards.find((c) => c.driver_id === 'drv_' + n) || {};
  eq('TODAY: Conrad and Brax are red (CRITICAL)', [card('a').severity, card('d').severity], ['CRITICAL', 'CRITICAL']);
  eq('  Warrick today is HARD, Eli tomorrow a warning', [card('c').severity, card('e').severity], ['HARD', 'WARN']);
  ok('  Conrad’s card names him and carries the text, his first name and his number', card('a').location_severe === true &&
     /^Conrad started his route/.test(card('a').title) && card('a').driver_text === locationOffText('Conrad') &&
     card('a').driver_first === 'Conrad' && card('a').driver_phone === '(555) 010-0144', card('a'));

  /* THE PUSH */
  hits.length = 0;
  await syncOperatorEvents(db, ENV, { throttle: false });
  const sends = (cat) => raw.prepare(`SELECT subject_id FROM notification_sends WHERE category = ? AND delivered > 0
    ORDER BY subject_id`).all(cat).map((r) => r.subject_id);
  eq('the severe ones buzz as DRIVER_LOCATION_DENIED', sends('DRIVER_LOCATION_DENIED'), ['rte_a', 'rte_d']);
  eq('  the mild ones as DRIVER_LOCATION_OFF', sends('DRIVER_LOCATION_OFF'), ['rte_b', 'rte_c', 'rte_e']);
  ok('  Bray’s phone was buzzed', hits.some((h) => /bray/.test(h)), hits);
  const ev = raw.prepare(`SELECT * FROM operator_events WHERE state_key = 'LOCPERM:rte_a' AND resolved_at IS NULL`).get() || {};
  eq('  the alert row is URGENT', ev.severity, 'URGENT');
  const note = notificationFor(ev, { driver_id: 'drv_a', driverFirst: 'Conrad', route_date: today, today });
  ok('  the push names him, says to text him, and opens TODAY at his card', note &&
     note.title === 'Conrad started his route and HSF has no location' && /Tap to text him/.test(note.body) &&
     /^\/operator\/#to=today/.test(note.url) && /card=loc%3Arte_a/.test(note.url), note);

  hits.length = 0;
  await syncOperatorEvents(db, ENV, { throttle: false });
  eq('a second sync buzzes nobody', hits.length, 0);

  /* GETTING WORSE: Warrick (already buzzed for While Using) turns location off. */
  await tell(db, 'c', { provider: 'NATIVE_BACKGROUND', permission: 'DENIED' });
  hits.length = 0;
  await syncOperatorEvents(db, ENV, { throttle: false });
  eq('Warrick goes from While Using to off: he buzzes again, as DRIVER_LOCATION_DENIED', sends('DRIVER_LOCATION_DENIED'), ['rte_a', 'rte_c', 'rte_d']);
  ok('  a phone was buzzed for it', hits.length > 0, hits);
  eq('  his card is now red', (locCards(await todayBody(db)).find((c) => c.driver_id === 'drv_c') || {}).severity, 'CRITICAL');

  /* CLEARS BY ITSELF: Conrad's first position arrives. */
  fixes(raw, 'a', today, [0]);
  const after = (await locationProblems(db, {})).find((p) => p.driver_id === 'drv_a') || {};
  eq('a position arrives: no longer NO_FIX', after.problem, 'NOT_ANSWERED');
  eq('  and no longer severe', after.severe, false);
  globalThis.fetch = realFetch;
}

console.log('\n== the Operator draws it ==');
{
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('the severe card’s first action is TEXT him, then CALL', /deadBtn\('TEXT ' \+ esc\(locFirst\), 'loc-text'/.test(op) &&
     /deadBtn\('CALL ' \+ esc\(locFirst\), 'call-driver'/.test(op));
  ok('  no number: the text is copied', /deadBtn\('COPY THE TEXT', 'loc-text'/.test(op));
  ok('  the words are shown on the card', /data-loc-text="1"/.test(op));
  ok('TEXT opens Google Voice with his number and the words; HSF sends nothing',
     /if \(act === 'loc-text'\) \{[\s\S]{0,600}textInGoogleVoice\(lx\.driver_text, lx\.driver_phone/.test(op));
  ok('  works with no signal (the words are already on the screen)', /'loc-text': 1/.test(op));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
