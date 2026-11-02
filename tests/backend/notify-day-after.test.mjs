/* THE DAY-AFTER MORNING PUSH, AND THE CUSTOMER WHO HAS AN ISSUE (notify-deeplink-1, owner addendum D).
 *
 * Owner-approved new push: NO per-customer pushes for the routine day-after texts. One push each Eastern
 * morning to the owner of the work (Bray): "6 customer follow-ups are ready", and a tap opens Bray's
 * day-after queue at his first ranked customer. A customer who has an issue gets their OWN push to whoever
 * owns service recovery (Lyle), opening that customer's case. The aggregate is raised by the notifier
 * Worker's existing scheduled pass and nowhere else.
 *
 *   node tests/backend/notify-day-after.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { dayAfterAggregate, DAY_AFTER_WINDOW } from '../../functions/_lib/day-after-notify.mjs';
import { syncOperatorEvents, dispatchPending, latestPushFor, eventFeed } from '../../functions/_lib/operator-events.mjs';
import { writeRules } from '../../functions/_lib/notify-rules.mjs';
import { messageQueue, DAY_AFTER_TYPES } from '../../functions/_lib/message-queue.mjs';
import { alertStatus } from '../../functions/_lib/notify-target.mjs';
import { businessToday, addDays, businessMinutes } from '../../functions/_lib/business-date.mjs';
import { run as notifierRun } from '../../workers/notifier/index.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };
const today = businessToday();
const iso = (ms) => new Date(ms).toISOString();
function eastern(date, hh, mm) {
  let t = Date.parse(date + 'T12:00:00Z');
  for (let i = 0; i < 3; i++) t += ((hh * 60 + mm) - businessMinutes(t)) * 60000;
  return t;
}
const stub = () => { const hits = []; return { hits, fetchImpl: async (url) => { hits.push(url); return { status: 201 }; } }; };
const NOW = new Date().toISOString();
const YESTERDAY = addDays(today, -1);
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  const at = NOW;
  ins(raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle', p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
  ins(raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://push.test/bray', p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
  return { raw, db };
}
/* A delivery done yesterday afternoon: due its day-after text today. */
function delivered(raw, name) {
  const n = ++seq, id = 'ord_da' + n;
  ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, title: null, phone: '404-555-02' + String(10 + n).padStart(2, '0'),
    address: n + ' Test Rd', package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED', requested_date: YESTERDAY, planned_date: YESTERDAY,
    data_mode: 'PRODUCTION', pre_cutover: 0, amount_due_cents: 29500, revision: 1, created_at: NOW, updated_at: NOW });
  if (!raw.prepare('SELECT 1 FROM drivers WHERE id = ?').get('drv_da')) ins(raw, 'drivers', { id: 'drv_da', display_name: 'Silas Fixture', active: 1, training_status: 'READY', created_at: NOW });
  const rid = 'rte_da';
  if (!raw.prepare('SELECT 1 FROM routes WHERE id = ?').get(rid)) ins(raw, 'routes', { id: rid, route_date: YESTERDAY, driver_id: 'drv_da', status: 'APPROVED', version: 1, approved_at: NOW, created_at: NOW, updated_at: NOW });
  ins(raw, 'route_stops', { id: 'stp_' + id, route_id: rid, order_id: id, stop_sequence: n, status: 'COMPLETE', created_at: NOW, updated_at: NOW });
  const at = YESTERDAY + 'T19:00:00.000Z';
  ins(raw, 'completion_events', { event_id: 'cev_' + id, route_stop_id: 'stp_' + id, event_type: 'COMPLETE', event_payload_json: '{}', client_created_at: at, server_received_at: at });
  return id;
}
const NAMES = ['Nancy Fields', 'Dave Brown', 'Carol Smith', 'Evan Park', 'Gina Ruiz', 'Hal Moore'];
const MORNING = eastern(today, 8, 5);

console.log('\n== 1. six follow-ups are ready: ONE push to Bray (Lyle hears new orders only), at 8 AM Eastern, never one per customer ==');
{
  const { raw, db } = world();
  await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
  const ids = NAMES.map((n) => delivered(raw, n));
  const q = await messageQueue(db, { identity: 'OPERATOR' }, { today, dayAfterOnly: true });
  const items = q.items.filter((i) => DAY_AFTER_TYPES.has(i.type));
  eq('setup: six day-after texts are owed', items.length, 6);
  const s = stub();
  const before = await dayAfterAggregate(db, ENV, { now: iso(eastern(today, 7, 30)), fetchImpl: s.fetchImpl });
  eq('at 7:30 AM (quiet hours just ended, the morning has not begun): nothing', [before.skipped, s.hits.length], ['OUTSIDE_MORNING', 0]);
  const r = await dayAfterAggregate(db, ENV, { now: iso(MORNING), fetchImpl: s.fetchImpl });
  eq('at 8:05 AM: one aggregate, six customers', [r.raised, r.count, r.pushed.length], [true, 6, 1]);
  eq('  sent to Bray’s phone ONLY (Lyle’s phone hears new orders only, 2026-11-02), once', s.hits, ['https://push.test/bray']);
  const lock = await latestPushFor(db, 'https://push.test/bray', { now: MORNING + 1000 });
  eq('  the lock screen says the count and the one thing to do', [lock.title, lock.body],
     ['6 customer follow-ups are ready', 'Tap to start with the first customer.']);
  ok('  and it names no customer (it is the aggregate, not the first one)', !NAMES.some((n) => lock.title.includes(n.split(' ')[0]) || lock.body.includes(n.split(' ')[0])));
  ok('  a tap opens the day-after queue (the sheet that opens on the first ranked customer)', /^\/operator\/#to=today&open=dayafter&task=queue%3Adayafter&ev=oev_/.test(lock.url), lock.url);
  eq('  it is a doorway into the canonical queue: the first ranked customer is the first item the queue serves',
     items[0].order_id && ids.includes(items[0].order_id), true);
  const again = await dayAfterAggregate(db, ENV, { now: iso(MORNING + 15 * 60000), fetchImpl: s.fetchImpl });
  eq('a second pass the same morning: nothing more', [again.skipped, s.hits.length], ['ALREADY_RAISED', 1]);
  for (let i = 0; i < 3; i++) await syncOperatorEvents(db, ENV, { now: iso(MORNING + (20 + i) * 60000), today, throttle: false });
  eq('  the ordinary syncs of the day send nothing for the follow-ups either: still ONE push, to Bray', s.hits, ['https://push.test/bray']);
  const lyle = await latestPushFor(db, 'https://push.test/lyle', { now: MORNING + 2000 });
  eq('  Lyle’s phone is told nothing about the day-after texts (new orders only)', lyle, null);
  ok('  the aggregate is one active feed row for Lyle, opening the queue; Bray’s feed does not carry it',
     (await eventFeed(db, { identity: 'OPERATOR' })).filter((e) => e.event_type === 'DAY_AFTER_READY' && e.active && e.target.open === 'dayafter').length === 1 &&
     (await eventFeed(db, { identity: 'BRAY' })).filter((e) => e.event_type === 'DAY_AFTER_READY').length === 0);
  const st = await alertStatus(db, lock.notification_id, { now: MORNING + 3000 });
  eq('  still open while texts are owed', st.open, true);
  // Lyle sends/skips every one of them: the tap says so.
  for (const i of items) {
    for (const type of ['FOLLOW_UP_SENT', 'REVIEW_REQUEST_SENT']) {
      ins(raw, 'communication_events', { id: 'cm_' + type + i.order_id, order_id: i.order_id, type, channel: 'SMS', body_text: 'x', actor_type: 'OPERATOR', actor_id: 'BRAY', status: 'SENT', occurred_at: iso(MORNING + 60 * 60000), created_at: NOW });
    }
  }
  const done = await alertStatus(db, lock.notification_id, { now: MORNING + 3600000 });
  ok('  once every text is sent, the tap shows who handled it and when (not a scary toast)',
     done.open === false && /^Already handled: every day-after text was sent or skipped by Bray at /.test(done.line), done);
}

console.log('\n== 2. when there is nothing to say, nothing is sent ==');
{
  const { raw, db } = world();
  const s = stub();
  eq('no follow-ups owed: no push, no row', [(await dayAfterAggregate(db, ENV, { now: iso(MORNING), fetchImpl: s.fetchImpl })).skipped, s.hits.length,
    raw.prepare(`SELECT COUNT(*) AS n FROM operator_events WHERE event_type = 'DAY_AFTER_READY'`).get().n], ['NOTHING_READY', 0, 0]);
  delivered(raw, 'Nancy Fields');
  eq('after the morning is over (12:30 PM): no push for a morning that has passed', (await dayAfterAggregate(db, ENV, { now: iso(eastern(today, 12, 30)), fetchImpl: s.fetchImpl })).skipped, 'OUTSIDE_MORNING');
  const one = await dayAfterAggregate(db, ENV, { now: iso(MORNING), fetchImpl: s.fetchImpl });
  eq('one follow-up reads naturally', [one.raised, (await latestPushFor(db, 'https://push.test/bray', { now: MORNING + 1000 })).title], [true, '1 customer follow-up is ready']);
  eq('the window is 8:00 AM to noon Eastern', [DAY_AFTER_WINDOW.from / 60, DAY_AFTER_WINDOW.to / 60], [8, 12]);
}

console.log('\n== 3. it lives in the notifier Worker’s existing scheduled pass ==');
{
  const { raw, db } = world();
  await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
  NAMES.slice(0, 4).forEach((n) => delivered(raw, n));
  /* The order bridge is working in this world. A fresh database has never been polled, and the notifier now
     checks intake on every pass (order-sync-30min), so without this Bray's ORDER SYNC IS OFF alert would be on
     the wire next to the one push this block counts. */
  raw.prepare(`UPDATE order_sources SET last_poll_at = ?, last_success_at = ?`).run(iso(MORNING - 60000), iso(MORNING - 60000));
  const realFetch = globalThis.fetch, wire = [];
  globalThis.fetch = async (url) => { wire.push(String(url)); return { status: 201 }; };
  const r1 = await notifierRun({ DB: db, ...ENV }, { now: MORNING });
  eq('the Worker’s pass raises it: four customers', [r1.day_after.raised, r1.day_after.count], [true, 4]);
  const r2 = await notifierRun({ DB: db, ...ENV }, { now: MORNING + 15 * 60000 });
  eq('  the next 15-minute pass does not raise it again', [r2.day_after.raised, r2.day_after.skipped], [false, 'ALREADY_RAISED']);
  globalThis.fetch = realFetch;
  eq('  and the ledger holds ONE delivered push for the morning, sent to Bray only',
     [raw.prepare(`SELECT COUNT(*) AS n FROM notification_sends WHERE category = 'DAY_AFTER_READY' AND delivered > 0`).get().n, wire], [1, ['https://push.test/bray']]);
  const src = readFileSync(join(ROOT, 'workers/notifier/index.mjs'), 'utf8');
  ok('  the schedule is untouched (every 15 minutes) and the Worker needs a redeploy to carry this',
     /\*\/15 \* \* \* \*/.test(readFileSync(join(ROOT, 'workers/notifier/wrangler.toml'), 'utf8')) && /dayAfterAggregate/.test(src));
  const pagesSrc = ['functions/api/operator/today.js', 'functions/api/operator/events.js', 'functions/api/operator/messages.js']
    .map((f) => readFileSync(join(ROOT, f), 'utf8')).join('');
  ok('  and no Pages endpoint raises it (only the scheduled pass does)', !/dayAfterAggregate/.test(pagesSrc));
}

console.log('\n== 4. a customer who has an issue gets their OWN push, opening that customer’s case ==');
{
  const { raw, db } = world();
  await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
  const oid = delivered(raw, 'Carol Smith');
  ins(raw, 'orders', { id: 'ord_t', canonical_key: 'k_ord_t', customer_name: 'Pat Titled', title: 'Mr.', phone: '404-555-0299', address: '9 Test Rd', package: 'JUNIOR',
    service: 'STACKED', order_status: 'COMPLETED', requested_date: YESTERDAY, planned_date: YESTERDAY, data_mode: 'PRODUCTION', pre_cutover: 0, amount_due_cents: 1, revision: 1, created_at: NOW, updated_at: NOW });
  ins(raw, 'service_recovery', { id: 'rec_1', original_order_id: 'ord_t', original_date: YESTERDAY, reason: 'Short on wood', status: 'OPEN',
    data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: NOW, updated_at: NOW });
  const s = stub();
  await syncOperatorEvents(db, ENV, { now: NOW, today, throttle: false, push: false });
  const sent = await dispatchPending(db, ENV, { now: NOW, fetchImpl: s.fetchImpl });
  eq('the issue is pushed once, to Bray (Lyle hears new orders only, 2026-11-02)', [sent.map((x) => [x.category, x.to]), s.hits], [[['CUSTOMER_ISSUE_OPEN', ['BRAY']]], ['https://push.test/bray']]);
  const lock = await latestPushFor(db, 'https://push.test/bray', { now: Date.now() + 1000 });
  eq('  it names the customer (a recorded title and surname) and the one thing to do', [lock.title, lock.body],
     ['Mr. Titled has an issue', 'It was raised from the day-after text. Tap to open their case.']);
  ok('  and opens THAT customer’s case, not the queue', /^\/operator\/#to=today&open=recovery&item=rec_1&card=[^&]*&task=[^&]*&ev=oev_/.test(lock.url) || /^\/operator\/#to=today&open=recovery&item=rec_1&ev=oev_/.test(lock.url), lock.url);
  await syncOperatorEvents(db, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  await dispatchPending(db, ENV, { now: new Date().toISOString(), fetchImpl: s.fetchImpl });
  eq('  the same case again: no second push', s.hits.length, 1);
  void oid;
  raw.prepare(`UPDATE service_recovery SET status = 'FULFILLED', updated_at = ? WHERE id = 'rec_1'`).run(NOW);
  await syncOperatorEvents(db, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  const st = await alertStatus(db, lock.notification_id);
  ok('  when the case is closed the tap says so, naming the customer', st.open === false && /^Already handled: the make-up for Mr\. Titled is done/.test(st.line), st);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
