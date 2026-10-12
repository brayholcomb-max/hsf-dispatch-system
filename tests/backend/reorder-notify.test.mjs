/* REORDER OPPORTUNITIES REACH LYLE AND BRAY (ops-lane-1, owner answers 2026-10-05).
 *
 *   WHO     both are reminded; whoever acts first wins. The queue is one server table, so when
 *           Lyle marks a customer I SENT IT, Bray's list no longer shows it, and no second
 *           notification goes for it
 *   HOW     one evening notification through the owner's rules (REORDER_DUE, to BOTH by default),
 *           "N past customers are due for a reorder text", at most once a day, only in the
 *           evening, never in quiet hours (and never released the next morning), only when
 *           customers became due since the last one that reached a phone; the tap opens ORDERS ->
 *           Reorder opportunities; and one TODAY card on both owners' TODAY while any are due
 *   NEVER   anything to a customer: the only recipients are the two Operator identities
 *
 * Against the real schema in memory (every migration applied), the real API handlers and the
 * real event sync. A stub push service records every endpoint it was asked to buzz.
 *
 *   node tests/backend/reorder-notify.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { syncOperatorEvents, dispatchPending, latestPushFor, pushSentence } from '../../functions/_lib/operator-events.mjs';
import { writeRules, readRules, recipientsFor, defaultRules } from '../../functions/_lib/notify-rules.mjs';
import { reorderEvent, eveningWindow, inEvening, reordersDue } from '../../functions/_lib/reorder-notify.mjs';
import { seasonOf } from '../../functions/_lib/repeat-revenue.mjs';
import { businessToday, businessMinutes, addDays } from '../../functions/_lib/business-date.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { onRequestGet as rrGet, onRequestPost as rrPost } from '../../functions/api/operator/repeat-revenue.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };

function eastern(date, hh, mm) {
  let t = Date.parse(date + 'T12:00:00Z');
  for (let i = 0; i < 3; i++) t += ((hh * 60 + mm) - businessMinutes(t)) * 60000;
  return t;
}
const iso = (ms) => new Date(ms).toISOString();
const today = businessToday();
const season = seasonOf(today);
const stub = () => { const hits = []; return { hits, fetchImpl: async (url) => { hits.push(url); return { status: 201 }; } }; };

const LYLE = 'hsfo_rr_lyle', BRAY = 'hsfo_rr_bray';
async function world() {
  const { raw, db } = freshDb();
  const at = iso(Date.now());
  ins(raw, 'operator_devices', { id: 'opd_j', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE), active: 1, created_at: at });
  ins(raw, 'operator_devices', { id: 'opd_b', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY), active: 1, created_at: at });
  for (const [id, who] of [['sub_lyle', 'OPERATOR'], ['sub_bray', 'BRAY'], ['sub_drv', 'DRIVER']]) {
    ins(raw, 'push_subscriptions', { id, identity: who, endpoint: 'https://push.test/' + who.toLowerCase(), p256dh: 'x', auth: 'y',
      active: 1, created_at: at, categories_json: null });
  }
  return { raw, db };
}
/* A past customer due today: an anchor order (the name) and the queue row derive() would write. */
function due(raw, n, { createdAt, name } = {}) {
  const ts = createdAt || iso(Date.now() - 3600000);
  /* owner rule 2026-10-06: the greeting uses Mr. + surname only when Mr. is recorded, so the
     fixture records it (the old rule defaulted every surname to "Mr."). */
  ins(raw, 'orders', { id: 'ord_rr' + n, canonical_key: 'k_rr' + n, customer_name: name || ('ZZ Ann Rrdue' + n), title: 'Mr.',
    phone: '(555) 019-01' + String(n).padStart(2, '0'), address: n + ' Fixture Rd', package: 'JUNIOR', service: 'STACKED',
    order_status: 'COMPLETED', requested_date: addDays(today, -350), planned_date: addDays(today, -350), amount_due_cents: 29500,
    data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
  ins(raw, 'reorder_opportunities', { id: 'rro_' + n, phone_key: '55501901' + String(n).padStart(2, '0'), season,
    anchor_order_id: 'ord_rr' + n, evidence: 'APP_PAID', state: 'ELIGIBLE', trigger_model: 'ANNIVERSARY',
    eligible_on: addDays(today, -2), window_closes_on: addDays(today, 30), anniversary_date: addDays(today, 12),
    last_paid_date: addDays(today, -350), last_package: 'JUNIOR', last_amount_cents: 29500, seasons_bought: 1,
    paid_orders: 1, days_since_last: 350, policy_json: '{}', data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
}
const ctx = (db, token, url, body) => ({
  request: new Request('https://x' + url, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
  env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'admin-not-used' }, params: {}, waitUntil: () => {} });
const queueAs = async (db, token) => (await (await rrGet(ctx(db, token, '/api/operator/repeat-revenue'))).json());
const act = async (db, token, body) => (await (await rrPost(ctx(db, token, '/api/operator/repeat-revenue', body))).json());
const todayAs = async (db, token) => (await (await todayGet(ctx(db, token, '/api/operator/today'))).json());
const syncAt = async (db, ms, env = ENV) => {
  await syncOperatorEvents(db, env, { now: iso(ms), today, throttle: false, push: false });
  const s = stub();
  const r = await dispatchPending(db, env, { now: iso(ms), fetchImpl: s.fetchImpl });
  return { r, hits: s.hits };
};

console.log('\n== 1. the kind: to Lyle AND Bray by default, a count, never a customer ==');
{
  eq('REORDER_DUE goes to both by default', recipientsFor(defaultRules(), 'REORDER_DUE', 'OPERATOR'), ['OPERATOR', 'BRAY']);
  eq('  and is held in quiet hours (not urgent)', defaultRules().kinds.REORDER_DUE.through_quiet, false);
  eq('the lock-screen words carry a count', pushSentence('REORDER_DUE', { summary: '8 past customers are due for a reorder text' }),
     '8 past customers can reorder. Tap to look over the reorder texts and send them.');
  eq('  one customer reads naturally', pushSentence('REORDER_DUE', { count: 1 }), '1 past customer can reorder. Tap to look over the reorder texts and send them.');
  const W = eveningWindow(defaultRules());
  eq('the evening window is 5 pm until half an hour before quiet hours (8:30 pm)', [W.from, W.to], [17 * 60, 20 * 60 + 30]);
  eq('  quiet hours from 8 pm end it at 7:30 pm', eveningWindow(await (async () => { const r = defaultRules(); r.quiet.start = '20:00'; return r; })()).to, 19 * 60 + 30);
  ok('  4:59 pm is not evening, 5:00 pm is', !inEvening(defaultRules(), eastern(today, 16, 59)) && inEvening(defaultRules(), eastern(today, 17, 0)));
}

console.log('\n== 2. one evening reminder, to both phones, opening the reorder list ==');
let W2;
{
  W2 = await world();
  const { raw, db } = W2;
  for (const n of [1, 2, 3]) due(raw, n);
  const morning = await syncAt(db, eastern(today, 10, 0));
  eq('in the morning: no reminder (evening only)', [morning.r.length, morning.hits.length], [0, 0]);
  eq('  but the queue holds 3 due', (await reordersDue(db, today)).length, 3);
  const ev = await syncAt(db, eastern(today, 17, 5));
  eq('at 5:05 pm: one REORDER_DUE push, to Lyle and to Bray, never the driver row',
     [ev.r.map((x) => [x.category, x.to]), ev.hits.slice().sort()],
     [[['REORDER_DUE', ['OPERATOR', 'BRAY']]], ['https://push.test/bray', 'https://push.test/operator']]);
  const lockJ = await latestPushFor(db, 'https://push.test/operator', { now: eastern(today, 17, 6) });
  const lockB = await latestPushFor(db, 'https://push.test/bray', { now: eastern(today, 17, 6) });
  eq('both lock screens: the count, and a tap opens ORDERS at the reorder list',
     [lockJ && lockJ.title, lockJ && lockJ.url.replace(/&ev=.*/, ''), lockB && lockB.title, lockB && lockB.url.replace(/&ev=.*/, '')],
     ['3 past customers can reorder', '/operator/#to=messages&open=reorder&task=queue%3Areorders',
      '3 past customers can reorder', '/operator/#to=messages&open=reorder&task=queue%3Areorders']);
  eq('  and it is ONE alert for both of them: the same row id on Lyle\u2019s phone and on Bray\u2019s', lockJ.notification_id === lockB.notification_id && /^oev_/.test(lockJ.notification_id), true);
  ok('  no customer name or phone on a lock screen', !/ZZ|Rrdue|555/.test(lockJ.body + lockB.body), [lockJ.body]);
  eq('  the driver-identity row asks and is told nothing', await latestPushFor(db, 'https://push.test/driver'), null);
  const again = await syncAt(db, eastern(today, 18, 30));
  eq('the same evening, synced again: no second reminder', again.hits.length, 0);
  due(raw, 4, { createdAt: iso(eastern(today, 19, 0)) });
  const later = await syncAt(db, eastern(today, 19, 30));
  eq('  a new customer due the same evening still waits for tomorrow (at most once a day)', later.hits.length, 0);
}

console.log('\n== 3. both see one TODAY card; whoever acts first wins ==');
{
  const { db } = W2;
  const cardJ = ((await todayAs(db, LYLE)).needs_you || []).find((n) => n.type === 'REORDERS_DUE');
  const cardB = ((await todayAs(db, BRAY)).needs_you || []).find((n) => n.type === 'REORDERS_DUE');
  ok('Lyle\'s TODAY has the card', !!cardJ && /^4 past customers are due for a reorder text$/i.test(cardJ.title), cardJ);
  ok('Bray\'s TODAY has the same card', !!cardB && cardB.reorders_due === 4, cardB);
  eq('  the card is shared, not Lyle\'s alone', cardJ && cardJ.shared_owners, ['OPERATOR', 'BRAY']);
  const qJ = await queueAs(db, LYLE), qB = await queueAs(db, BRAY);
  eq('Lyle and Bray read the same queue', [qJ.count, qB.count], [4, 4]);
  const target = qJ.opportunities.find((o) => o.id === 'rro_1');
  ok('  with a drafted text that greets by surname', !!target && /^Hi Mr\. Rrdue1, this is Lyle with High School Firewood\. /.test(target.draft || ''), target && target.draft);
  ok('  and the text ENDS with the website on its own last line (owner 2026-10-08)', !!target && (target.draft || '').split('\n').pop() === 'Order anytime at highschoolfirewood.com' && /\n\nOrder anytime at highschoolfirewood\.com$/.test(target.draft), target && target.draft);
  ok('  no em dash in the reorder text', !!target && !/\u2014/.test(target.draft));
  const ap = await act(db, LYLE, { id: 'rro_1', action: 'APPROVE' });
  const sent = await act(db, LYLE, { id: 'rro_1', action: 'SENT' });
  ok('Lyle approves and marks I SENT IT', ap.approved === true && sent.sent === true, { ap, sent });
  const qB2 = await queueAs(db, BRAY);
  ok('Bray\'s list no longer shows that customer', !qB2.opportunities.some((o) => o.id === 'rro_1') && qB2.count === 3, qB2.opportunities.map((o) => o.id));
  const bTwice = await act(db, BRAY, { id: 'rro_1', action: 'SENT' });
  ok('  and Bray cannot record a second send for it', bTwice.already === true, bTwice);
  const sk = await act(db, BRAY, { id: 'rro_2', action: 'SKIP' });
  ok('Bray skips another', sk.skipped === true, sk);
  eq('  Lyle\'s list no longer shows it either', (await queueAs(db, LYLE)).opportunities.map((o) => o.id).sort(), ['rro_3', 'rro_4']);
  const cardB2 = ((await todayAs(db, BRAY)).needs_you || []).find((n) => n.type === 'REORDERS_DUE');
  eq('  the TODAY card counts what is left, for both', cardB2 && cardB2.reorders_due, 2);
  const tomorrow = addDays(today, 1);
  const next = await syncOperatorEvents(db, ENV, { now: iso(eastern(tomorrow, 17, 10)), today: tomorrow, throttle: false, push: false })
    .then(async () => { const s = stub(); const r = await dispatchPending(db, ENV, { now: iso(eastern(tomorrow, 17, 10)), fetchImpl: s.fetchImpl }); return { r, hits: s.hits }; });
  eq('the next evening: the handled customers bring no second reminder (only the one new since last night)',
     [next.r.map((x) => x.category), next.hits.length], [['REORDER_DUE'], 2]);
  const lock = await latestPushFor(db, 'https://push.test/operator', { now: eastern(tomorrow, 17, 11) });
  eq('  and it counts the 2 still due, not the 4 of last night', lock && lock.title, '2 past customers can reorder');
  const after = await syncOperatorEvents(db, ENV, { now: iso(eastern(addDays(today, 2), 17, 10)), today: addDays(today, 2), throttle: false, push: false })
    .then(async () => { const s = stub(); await dispatchPending(db, ENV, { now: iso(eastern(addDays(today, 2), 17, 10)), fetchImpl: s.fetchImpl }); return s.hits; });
  eq('  and the evening after, with nobody new due: nothing', after.length, 0);
}

console.log('\n== 4. never in quiet hours, never released the next morning ==');
{
  const { raw, db } = await world();
  due(raw, 7);
  await writeRules(db, { quiet: { on: true, start: '17:00', end: '07:00' } }, { actor: 'TEST' });
  const q = await syncAt(db, eastern(today, 18, 0));
  eq('quiet hours from 5 pm: the evening window is closed, nothing is sent', q.hits.length, 0);
  await writeRules(db, { quiet: { on: true, start: '21:00', end: '07:00' } }, { actor: 'TEST' });
  const late = await syncAt(db, eastern(today, 20, 20));
  eq('with quiet hours back at 9 pm, at 8:20 pm it goes', late.hits.length, 2);
  const { raw: raw3, db: db3 } = await world();
  due(raw3, 6);
  eq('  at 8:45 pm (inside half an hour of quiet hours) it is not raised at all',
     (await syncAt(db3, eastern(today, 20, 45))).hits.length, 0);
  eq('  and 7:05 the next morning does not release it', (await syncAt(db3, eastern(addDays(today, 1), 7, 5))).hits.length, 0);
  const { raw: raw2, db: db2 } = await world();
  due(raw2, 8);
  await writeRules(db2, { quiet: { on: true, start: '20:30', end: '07:00' }, kinds: { REORDER_DUE: { through_quiet: false } } }, { actor: 'TEST' });
  const held = await syncAt(db2, eastern(today, 20, 45));
  eq('inside quiet hours that start at 8:30 pm: nothing', held.hits.length, 0);
  const morning = await syncAt(db2, eastern(addDays(today, 1), 7, 5));
  eq('  and at 7:05 the next morning: still nothing (evening only, never released)', morning.hits.length, 0);
}

console.log('\n== 5. switched off by the owner: nothing ==');
{
  const { raw, db } = await world();
  due(raw, 9);
  await writeRules(db, { kinds: { REORDER_DUE: { on: false } } }, { actor: 'TEST' });
  eq('REORDER_DUE off: no push in the evening', (await syncAt(db, eastern(today, 17, 30))).hits.length, 0);
  ok('  the TODAY card still shows (the work is not hidden)', ((await todayAs(db, BRAY)).needs_you || []).some((n) => n.type === 'REORDERS_DUE'));
  const ev = await reorderEvent(db, { today, now: iso(eastern(today, 17, 30)), rules: await readRules(db) });
  eq('  the event names no person', ev && /ZZ|Rrdue/.test(JSON.stringify(ev)), false);
}

console.log('\n== 5. names typed in one case are capitalised in the reorder queue, and every draft ends with the website ==');
{
  const { raw, db } = await world();
  due(raw, 11, { name: 'dave smith' });       /* a recorded Mr. (due() stores one): "Hi Mr. Smith" */
  due(raw, 12, { name: 'MARY-KATE O\'NEIL' });
  raw.prepare(`UPDATE orders SET title = NULL WHERE id = 'ord_rr12'`).run();   /* nothing recorded: first name */
  due(raw, 13, { name: 'BOB' });
  raw.prepare(`UPDATE orders SET title = NULL WHERE id = 'ord_rr13'`).run();
  const q = await queueAs(db, LYLE);
  const by = (id) => (q.opportunities.find((o) => o.id === id) || {}).draft || '';
  ok('"dave smith" with a recorded Mr.: "Hi Mr. Smith,"', /^Hi Mr\. Smith, /.test(by('rro_11')), by('rro_11'));
  ok('"MARY-KATE O\'NEIL" with no title: "Hi Mary-Kate," (first name, properly capitalised)', /^Hi Mary-Kate, /.test(by('rro_12')), by('rro_12'));
  ok('"BOB" with no title: "Hi Bob,"', /^Hi Bob, /.test(by('rro_13')), by('rro_13'));
  for (const id of ['rro_11', 'rro_12', 'rro_13']) {
    ok(id + ': last line is the website, alone', by(id).split('\n').pop() === 'Order anytime at highschoolfirewood.com' && by(id).split('\n').length === 3, by(id));
    ok(id + ': no lower-case name, no em dash', !/\b(dave|smith|bob|o'neil)\b/.test(by(id)) && !/\u2014/.test(by(id)), by(id));
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
