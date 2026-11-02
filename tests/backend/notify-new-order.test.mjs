/* A NEW ORDER IS THE ONLY PUSH LYLE'S PHONE GETS (new-order-push-1, Lyle through Bray, 2026-11-02).
 *
 * Lyle: "The absolute only time I get a notification on my phone through the Operator app is from the new order comes
 * in... I am already ignoring the notifications on the Operator app because when I click on the notification, I can't
 * tell what the notification is."
 *
 *   1. THE RULE       NEW_ORDER is a kind of its own, Lyle's; every other kind that would reach Lyle goes to Bray,
 *                     whatever a saved rule says (even "Lyle and Bray")
 *   2. ONE PUSH       an order arriving through the intake bridge buzzes Lyle's phone once, from the notifier's own
 *                     pass (nobody has opened TODAY), with who, what and for when, and opens that order's confirmation
 *   3. NEVER TWICE    the same order from the other sheet (its twin), more notifier passes, TODAY raising the
 *                     ACKNOWLEDGE obligation, the order waiting past its grace hours: still one push
 *   4. NOT AT ALL     a test order, an archived one, a practice one, one already confirmed, one from before this ran
 *   5. QUIET HOURS    an order at 10 PM waits until 7 AM, then buzzes once
 *   6. HANDLED        once the confirmation is sent the alert says so, and the words never hold an address or amount
 *
 *   node tests/backend/notify-new-order.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as bridgePost } from '../../functions/api/intake/bridge.js';
import { syncOperatorEvents, dispatchPending, latestPushFor, pushSentence } from '../../functions/_lib/operator-events.mjs';
import { NOTIFY_KINDS, defaultRules, recipientsFor, writeRules, LYLE_ONLY_KINDS } from '../../functions/_lib/notify-rules.mjs';
import { raiseMany } from '../../functions/_lib/obligations.mjs';
import { alertStatus, dayWords } from '../../functions/_lib/notify-target.mjs';
import { businessToday, addDays, businessMinutes } from '../../functions/_lib/business-date.mjs';
import { run as notifierRun } from '../../workers/notifier/index.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* No network: a push to a test phone is answered 201; nothing else (a map, Google) is reachable. */
const wire = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (/^https:\/\/push\.test\//.test(u)) { wire.push(u); return { status: 201, ok: true, text: async () => '' }; }
  return { status: 503, ok: false, json: async () => ({}), text: async () => '' };
};
process.on('exit', () => { globalThis.fetch = realFetch; });

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const VAPID = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };
const SECRET = 'zz-bridge-secret-for-tests';
const today = businessToday();
const DAY = addDays(today, 4);
function eastern(date, hh, mm) {
  let t = Date.parse(date + 'T12:00:00Z');
  for (let i = 0; i < 3; i++) t += ((hh * 60 + mm) - businessMinutes(t)) * 60000;
  return t;
}
const iso = (ms) => new Date(ms).toISOString();

async function world({ quiet = false } = {}) {
  const { raw, db } = freshDb();
  const NOW = iso(Date.now() - 60000);
  ins(raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle', p256dh: 'x', auth: 'y', active: 1, created_at: NOW, categories_json: null });
  ins(raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://push.test/bray', p256dh: 'x', auth: 'y', active: 1, created_at: NOW, categories_json: null });
  if (!quiet) await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
  const env = { HSF_DB: db, DB: db, HSF_BRIDGE_SECRET: SECRET, HSF_OPERATOR_TOKEN: 't', HSF_TEST_CONTROLS: '1', ...VAPID };
  const jobs = [];
  const post = async (sourceId, sheetName, rows) => {
    const res = await bridgePost({ request: new Request('https://x/api/intake/bridge', { method: 'POST',
      headers: { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_id: sourceId, spreadsheet_id: 'zz-' + sourceId, sheet_name: sheetName, rows }) }),
      env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null);
    await Promise.allSettled(jobs.splice(0));
    return ((data && data.results) || [])[0] || {};
  };
  const website = (row_number, name, phone, { items = '1x Sophomore — $109', total = '$109.00', date = DAY } = {}) => post('SOURCE_A', 'Orders', [{ row_number, values: {
    'Submitted At': today, 'Status': 'new', 'Customer Name': name, 'Phone': phone, 'Email': '',
    'Delivery Address': row_number + ' Zzfixture Way, Cumming, GA 30040', 'Line Items': items, 'Subtotal': total,
    'Discount': '$0.00', 'Total': total, 'Requested Date': date, 'Delivery Date': date, 'Order Notes': '' } }]);
  const oldForm = (row_number, values) => post('SOURCE_B', 'Form Responses 1', [{ row_number, values }]);
  /* Only the new-order kind is counted: a fresh database derives alerts of its own (a map that is off, a sync check). */
  const newOrderSends = () => raw.prepare(`SELECT subject_id, delivered FROM notification_sends WHERE category = 'NEW_ORDER'`).all();
  const lyleHits = () => wire.filter((u) => /lyle$/.test(u)).length;
  return { raw, db, env, website, oldForm, newOrderSends, lyleHits };
}
/* An order put straight into the table, the way a test needs it (status, mode, age). */
let seq = 0;
function rawOrder(raw, { name = 'Zed Fixture', status = 'NEW', mode = 'PRODUCTION', archived = null, practice = null, ageMin = 1 } = {}) {
  const id = 'ord_n' + (++seq);
  const at = iso(Date.now() - ageMin * 60000);
  ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, title: null, phone: '(555) 020-' + String(1000 + seq),
    address: seq + ' Fixture Rd, Canton, GA 30114', package: 'JUNIOR', service: 'STACKED', order_status: status,
    requested_date: DAY, data_mode: mode, pre_cutover: 0, amount_due_cents: 29500, revision: 1,
    archived_at: archived, practice_session_id: practice, created_at: at, updated_at: at });
  ins(raw, 'order_items', { id: id + '_i', order_id: id, package: 'JUNIOR', quantity: 1, seq: 1, created_at: at });
  return id;
}

console.log('\n== 1. the rule: Lyle hears new orders, and nothing else ==');
{
  const k = NOTIFY_KINDS.find((x) => x.category === 'NEW_ORDER');
  eq('NEW_ORDER is a kind of its own: Lyle’s card, held in quiet hours (not urgent), on by default',
     [!!k, k && k.owner, k && k.urgent, defaultRules().kinds.NEW_ORDER.on, defaultRules().kinds.NEW_ORDER.to], [true, 'OPERATOR', false, true, 'OWNER']);
  eq('  it goes to Lyle by default', recipientsFor(defaultRules(), 'NEW_ORDER', 'OPERATOR'), ['OPERATOR']);
  eq('  and it is the only kind Lyle may hear', [...LYLE_ONLY_KINDS], ['NEW_ORDER']);
  ok('  every other kind, by default, never reaches Lyle', NOTIFY_KINDS.filter((x) => x.category !== 'NEW_ORDER')
    .every((x) => !recipientsFor(defaultRules(), x.category, x.owner).includes('OPERATOR')));
  ok('  every other kind that was Lyle’s goes to Bray instead (nothing goes unheard)', NOTIFY_KINDS.filter((x) => x.category !== 'NEW_ORDER')
    .every((x) => recipientsFor(defaultRules(), x.category, x.owner).includes('BRAY')));
  const saved = defaultRules();
  for (const c of Object.keys(saved.kinds)) if (saved.kinds[c].to !== 'DRIVER') saved.kinds[c].to = 'OPERATOR';
  ok('  a rule saved as "Lyle" for every kind still reaches Lyle only for a new order',
     NOTIFY_KINDS.every((x) => recipientsFor(saved, x.category, x.owner).includes('OPERATOR') === (x.category === 'NEW_ORDER')));
  saved.kinds.NEW_ORDER.to = 'BOTH';
  eq('  Bray can choose to hear new orders too', recipientsFor(saved, 'NEW_ORDER', 'OPERATOR'), ['OPERATOR', 'BRAY']);
  eq('the rules screen’s example', pushSentence('NEW_ORDER', { delivery_date: '2026-10-10' }),
     'New order: Mr. Smith. A Junior for Sat, Oct 10. Tap to send the confirmation.');
}

console.log('\n== 2. an order arrives: ONE push, to Lyle, from the notifier’s own pass ==');
const w = await world();
const before = wire.length;
const r1 = await w.website(9101, 'Donald Pensworth', '(555) 010-9101');
eq('the bridge makes one new order', r1.decision, 'NEW');
const id1 = r1.order_id;
w.raw.prepare(`UPDATE orders SET title = 'Mr.' WHERE id = ?`).run(id1);
const run1 = await notifierRun(w.env, { now: Date.now() });
ok('the notifier ran (nobody opened TODAY)', run1 && run1.ok, run1);
eq('one NEW_ORDER push, delivered', w.newOrderSends().map((x) => [x.subject_id, x.delivered]), [[id1, 1]]);
eq('  to Lyle’s phone only', [w.lyleHits(), wire.slice(before).filter((u) => /lyle$/.test(u)).length], [1, 1]);
const lock = await latestPushFor(w.db, 'https://push.test/lyle');
eq('  the lock screen says who, what and for when, and the one thing to do', [lock.title, lock.body],
   ['New order: Mr. Pensworth', 'A Sophomore for ' + dayWords(DAY, today) + '. Tap to send the confirmation.']);
ok('  no address, no amount, no phone in it', !/Zzfixture|Cumming|\$|109|555/.test(lock.title + lock.body), [lock.title, lock.body]);
eq('  a tap opens THAT order’s confirmation, ready to send', [lock.target.screen, lock.target.open, lock.target.order_id, lock.target.target_type],
   ['today', 'ack', id1, 'order']);
ok('  and the address says so, with the alert’s own id', lock.url.indexOf('#to=today&open=ack&order=' + id1) !== -1 && /&ev=oev_/.test(lock.url), lock.url);
eq('  Lyle’s phone is handed nothing else', await latestPushFor(w.db, 'https://push.test/lyle'), null);
const brayLock = await latestPushFor(w.db, 'https://push.test/bray');
ok('  Bray’s phone is not told about the new order (his rule says Lyle)', !brayLock || brayLock.kind !== 'NEW_ORDER', brayLock);

console.log('\n== 3. never twice ==');
{
  /* THE TWIN: the same order arriving from the old form too (hsf-orders-arrive-twice) is merged into the one order. */
  const twin = await w.oldForm(412, { 'Timestamp': today, 'First and Last Name': 'Donald Pensworth', 'Phone number:': '5550109101',
    'Address: (Please include street and town)': '9101 Zzfixture Way, Cumming, GA 30040', 'Your order': 'Sophomore' });
  eq('the same order from the old form is the same order (its twin)', [twin.order_id, w.raw.prepare(`SELECT COUNT(*) AS n FROM orders WHERE customer_name = 'Donald Pensworth'`).get().n], [id1, 1]);
  await notifierRun(w.env, { now: Date.now() });
  eq('  and the twin brings no second push', [w.newOrderSends().length, w.lyleHits()], [1, 1]);
  const again = await w.website(9101, 'Donald Pensworth', '(555) 010-9101');
  eq('the same sheet row again is the same order', again.decision, 'ALREADY_HAVE_IT');
  for (let i = 0; i < 3; i++) await notifierRun(w.env, { now: Date.now() + i * 1000 });
  eq('three more notifier passes: still one push', [w.newOrderSends().length, w.lyleHits()], [1, 1]);
  /* TODAY raises the ACKNOWLEDGE obligation for the same order: the same state, not a second one. */
  await raiseMany(w.db, [{ type: 'ACKNOWLEDGE', entityType: 'order', entityId: id1, urgency: 'NORMAL', summary: 'Acknowledge Donald Pensworth' }]);
  await syncOperatorEvents(w.db, w.env, { throttle: false });
  const rows = w.raw.prepare(`SELECT state_key, resolved_at FROM operator_events WHERE event_type = 'NEW_ORDER' AND subject_id = ?`).all(id1);
  eq('TODAY’s obligation is the same alert row (one state per order)', rows.map((r) => [r.state_key, !!r.resolved_at]), [['NEWORDER:' + id1, false]]);
  eq('  and no second push', [w.newOrderSends().length, w.lyleHits()], [1, 1]);
  /* Past the grace hours the card turns HIGH; the news is the same. */
  w.raw.prepare(`UPDATE operator_obligations SET urgency = 'HIGH' WHERE type = 'ACKNOWLEDGE' AND entity_id = ?`).run(id1);
  await syncOperatorEvents(w.db, w.env, { throttle: false });
  eq('  an order that has waited past its grace hours does not buzz again', [w.newOrderSends().length, w.lyleHits()], [1, 1]);
}

console.log('\n== 4. not at all ==');
{
  const v = await world();
  rawOrder(v.raw, { name: 'Tess Testmode', mode: 'TEST' });
  rawOrder(v.raw, { name: 'Archie Archived', archived: iso(Date.now()) });
  rawOrder(v.raw, { name: 'Pat Practice', practice: 'prs_1' });
  rawOrder(v.raw, { name: 'Olive Older', ageMin: 120 });
  rawOrder(v.raw, { name: 'Ann Acknowledged', status: 'ACKNOWLEDGED' });
  const acked = rawOrder(v.raw, { name: 'Cal Confirmed' });
  ins(v.raw, 'communication_events', { id: 'cev_ack', order_id: acked, type: 'ACK_SENT', status: 'SENT', channel: 'SMS', actor_id: 'OPERATOR',
    occurred_at: iso(Date.now()), created_at: iso(Date.now()) });
  const hitsBefore = v.lyleHits();
  await notifierRun(v.env, { now: Date.now() });
  eq('a test order, an archived one, a practice one, one from two hours ago (before this ran), one marked acknowledged, one already confirmed: no push',
     [v.newOrderSends().length, v.lyleHits() - hitsBefore], [0, 0]);
  const open = v.raw.prepare(`SELECT subject_id FROM operator_events WHERE event_type = 'NEW_ORDER' AND resolved_at IS NULL`).all().map((r) => r.subject_id);
  eq('  only the two-hour-old order is still on the feed as owed (the news was before this ran, so no buzz)', open.length, 1);
}

console.log('\n== 5. quiet hours: an order at 10 PM waits until 7 AM, then buzzes once ==');
{
  const q = await world({ quiet: true });
  const night = eastern(today, 22, 0);
  const id = rawOrder(q.raw, { name: 'Nora Night' });
  q.raw.prepare(`UPDATE orders SET created_at = ? WHERE id = ?`).run(iso(night), id);
  await syncOperatorEvents(q.db, q.env, { now: iso(night + 5 * 60000), throttle: false, push: false });
  const held = await dispatchPending(q.db, q.env, { now: iso(night + 5 * 60000) });
  eq('at 10:05 PM it is held, not sent', held.filter((x) => x.category === 'NEW_ORDER').map((x) => [!!x.held, x.delivered]), [[true, 0]]);
  const morning = eastern(addDays(today, 1), 7, 0) + 60000;
  const sent = await dispatchPending(q.db, q.env, { now: iso(morning) });
  eq('at 7:01 AM it goes, to Lyle', sent.filter((x) => x.category === 'NEW_ORDER').map((x) => [x.delivered, x.to]), [[1, ['OPERATOR']]]);
  const later = await dispatchPending(q.db, q.env, { now: iso(morning + 15 * 60000) });
  eq('  and the next pass does not send it again', later.filter((x) => x.category === 'NEW_ORDER').length, 0);
}

console.log('\n== 6. handled: once the confirmation is sent, the alert says so ==');
{
  const ev = w.raw.prepare(`SELECT id FROM operator_events WHERE event_type = 'NEW_ORDER' AND subject_id = ?`).get(id1);
  ins(w.raw, 'communication_events', { id: 'cev_p', order_id: id1, type: 'ACK_SENT', status: 'SENT', channel: 'SMS', actor_id: 'OPERATOR',
    occurred_at: iso(Date.now()), created_at: iso(Date.now()) });
  await syncOperatorEvents(w.db, w.env, { throttle: false });
  const row = w.raw.prepare(`SELECT resolved_at FROM operator_events WHERE id = ?`).get(ev.id);
  ok('the alert closes once the confirmation is recorded', !!row.resolved_at, row);
  const st = await alertStatus(w.db, ev.id);
  ok('  a late tap says who confirmed it', st && st.open === false && /Mr\. Pensworth’s order was confirmed by Lyle/.test(st.line || ''), st);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
