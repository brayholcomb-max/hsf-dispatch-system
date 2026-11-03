/* OWNER CHANGE 9 (2026-10-16) — reorder texts: a third touch, every past contact, priority and a
 * daily batch.
 *
 *   (a) ONE TEXT, THEN DONE (OWNER 2026-11-03, Lyle, replacing the 10/16 friendly reminder and the
 *       10/31 weekly follow-ups): after the ask nothing is ever drafted, offered or recordable. The
 *       old reminder words (still in the file, never drafted) keep the one greeting rule, the sender
 *       who is signed in, no em dash, no offer.
 *   (b) EVERY PAST CONTACT with a phone, all seasons and sources (paid, unpaid, canceled, history
 *       orders, parked form links), no 18-month cutoff; VOID, test and practice data never; a
 *       REJECTED link resurrects nothing (not a contact, not its money, not its no-contact flag);
 *       a parked link's no-contact flag is honoured; nobody is offered a second text the same day.
 *   (c) PRIORITY and TODAY'S BATCH: repeat buyers, bigger orders, recent season, anniversary
 *       closest; no follow-up ever takes a place; the owner's daily number from
 *       operator_settings 'reorder' (default 25, 1 to 200), every text sent today counted.
 *
 * Against the real schema in memory (every migration applied) and the real handlers. Nothing is
 * sent: every "send" here is the I SENT IT record. Synthetic ZZ names, 555-01xx phones, 2034.
 *
 *   node tests/backend/reorder-third-touch.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { POLICY, nextMessage, reminderDraftFor, followUpDraftFor, readBatchSize, REMINDER_KEY, rank, batchOf } from '../../functions/_lib/repeat-revenue.mjs';
import { dueTodayCount } from '../../functions/_lib/reorder-notify.mjs';
import { businessDayRange } from '../../functions/_lib/business-date.mjs';
import { messageQueue } from '../../functions/_lib/message-queue.mjs';
import { onRequestGet as rrGet, onRequestPost as rrPost, reorderView } from '../../functions/api/operator/repeat-revenue.js';
import { onRequestPost as settingsPost } from '../../functions/api/operator/settings.js';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const LYLE = 'hsfo_tt_lyle_token', BRAY = 'hsfo_tt_bray_token';
async function world() {
  const { raw, db } = freshDb();
  const at = new Date().toISOString();
  ins(raw, 'operator_devices', { id: 'opd_j', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE), active: 1, created_at: at });
  ins(raw, 'operator_devices', { id: 'opd_b', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY), active: 1, created_at: at });
  return { raw, db };
}
const ENV = (db) => ({ HSF_DB: db, HSF_OPERATOR_TOKEN: 'admin-not-used', HSF_TEST_CONTROLS: '1' });
const ctx = (db, token, url, body) => ({
  request: new Request('https://x' + url, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
  env: ENV(db), params: {}, waitUntil: () => {} });
const queue = async (db, asOf, token = LYLE) => (await (await rrGet(ctx(db, token, '/api/operator/repeat-revenue?as_of=' + asOf))).json());
const act = async (db, asOf, body, token = LYLE) => {
  const r = await rrPost(ctx(db, token, '/api/operator/repeat-revenue?as_of=' + asOf, body));
  return { status: r.status, data: await r.json() };
};
const setting = async (db, value) => {
  const r = await settingsPost(ctx(db, LYLE, '/api/operator/settings', { key: 'reorder', value }));
  return { status: r.status, data: await r.json() };
};
const phone = (n) => '(555) 018-01' + String(n).padStart(2, '0');
const pk = (n) => '55501801' + String(n).padStart(2, '0');

/* One order, delivered (COMPLETED) on `date` unless a status says otherwise; `paid` cents arrived. */
function order(raw, n, { name, title = 'Mr.', date, status = 'COMPLETED', paid = 0, pkg = 'JUNIOR', archived = false,
  mode = 'PRODUCTION', practice = null, suffix = '' }) {
  const id = 'ord_tt' + n + suffix;
  const created = archived ? '2026-08-29T15:00:00.000Z' : date + 'T15:00:00.000Z';
  ins(raw, 'orders', { id, canonical_key: 'k_tt' + n + suffix, customer_name: name, title, phone: phone(n), address: n + ' Zzt Way',
    package: pkg, service: 'STACKED', order_status: status, requested_date: date, planned_date: date,
    amount_due_cents: paid || 29500, data_mode: mode, practice_session_id: practice,
    archived_at: archived ? '2026-08-30T00:00:00.000Z' : null, archive_reason: archived ? 'pre-cutover history' : null,
    created_at: created, updated_at: created });
  if (paid) {
    ins(raw, 'revenue_entries', { id: 'rev_' + id, occurred_date: date, customer_name: name, description: 'zz', amount_cents: paid,
      received_cents: paid, status: 'RECEIVED', source_type: 'APP_DELIVERY', order_id: id, data_mode: 'PRODUCTION',
      created_at: created, updated_at: created });
  }
  return id;
}
let ledgerN = 0;
function link(raw, n, { state, noContact = 0, due = 90000, paid = 90000, orderDate = '2033-10-20' }) {
  const i = ++ledgerN, hash = ('0000000' + (i * 7919).toString(16)).slice(-8), fp = 'ledger:zz:r' + i + ':' + hash;
  const ts = '2034-01-01T00:00:00.000Z';
  ins(raw, 'legacy_ledger_rows', { id: 'llr_tt' + i, fingerprint: fp, ledger_tab: 'zz', ledger_row_index: i, content_hash: hash,
    ledger_date: orderDate, due_cents: due, paid_cents: paid, canceled: 0, free: 0, no_contact: noContact, source: 'ZZ_TEST',
    decisions_sha256: 'zz', decided_by: 'BRAY', decided_at: ts, import_batch: 'zz-tt', provenance: '{}', created_at: ts });
  const sub = 'form row FORM-ROW-TT' + i;
  ins(raw, 'purchase_evidence_links', { id: 'pel_tt' + i, phone_key: pk(n), identity_id: null, submission_key: sub, ledger_fingerprint: fp,
    decision_key: sub + '|' + fp, order_date: orderDate, package: 'JUNIOR', bucket: 'REVIEW_NEEDED', why: 'zz', name_source: null,
    state, decision: state === 'REJECTED' ? 'NO' : 'REVIEW', owner_confirmed: 1, decisions_sha256: 'zz', decided_by: 'BRAY', decided_at: ts,
    import_batch: 'zz-tt', provenance: '{}', created_at: ts, updated_at: ts });
}
const sentToday = (raw, id, day, { key, orderId = null, type = 'REORDER_ASK_SENT' } = {}) => ins(raw, 'communication_events', {
  id: 'com_' + id, order_id: orderId, type, channel: 'SMS', body_text: 'zz', actor_type: 'OPERATOR', actor_id: 'OPERATOR',
  status: 'SENT', occurred_at: businessDayRange(day).startIso.replace(/T.*/, 'T16:00:00.000Z'), created_at: day + 'T16:00:00.000Z',
  idempotency_key: key || null });

console.log('\n== (a) the third text: the owner\'s words, the one greeting rule, the sender signed in (pure) ==');
{
  const o = { customer_name: 'ZZ Wren Pureton', title: 'Mr.' };
  eq('Lyle signs the reminder as Lyle', reminderDraftFor(o, 'OPERATOR').text,
    'Hi Mr. Pureton, this is Lyle with High School Firewood. Just a friendly reminder that it is firewood season and we usually run out, so I wanted to follow up with you. You can order anytime on our website:\n\nhighschoolfirewood.com');
  ok('Bray signs it as Bray', /^Hi Mr\. Pureton, this is Bray with High School Firewood\. Just a friendly reminder/.test(reminderDraftFor(o, 'BRAY').text));
  ok('nobody signed in: the company, never an invented person', /this is High School Firewood\. Just a friendly reminder/.test(reminderDraftFor(o, 'ADMIN').text));
  eq('the one greeting rule: no title recorded, an ambiguous name, first name', reminderDraftFor({ customer_name: 'Jordan Smith' }, 'OPERATOR').text.split(',')[0], 'Hi Jordan');
  eq('  an obvious first name, Mr. + surname', reminderDraftFor({ customer_name: 'Dave Smith' }, 'OPERATOR').text.split(',')[0], 'Hi Mr. Smith');
  eq('  no usable name: no words', reminderDraftFor({ customer_name: '' }, 'OPERATOR').ok, false);
  const t = reminderDraftFor(o, 'OPERATOR').text;
  ok('no em dash, no discount or offer words', !/—/.test(t) && !/discount|%|\boff\b|deal|coupon|free|offer/i.test(t), t);
  ok('the follow-up and the reminder are different words', followUpDraftFor(o, 'OPERATOR').text !== t);
  /* OWNER 2026-11-03 (Lyle): one text per customer per season, then done. Replaces the 10/31 weekly follow-ups. */
  eq('the policy: one text a season, no follow-ups, no weekly interval left',
    [POLICY.max_messages_per_season, POLICY.follow_ups, 'follow_up_every_days' in POLICY], [1, 'NONE', false]);
  eq('the old reminder key (still read, for texts recorded before 11/3)', REMINDER_KEY('rro_x'), 'repeat:rro_x:reminder');
  const s = { state: 'SENT_MANUALLY', sent_at: '2034-10-10T15:00:00Z' };
  const days = ['2034-10-11', '2034-10-17', '2034-10-28', '2034-10-31', '2034-11-13', '2035-02-01'];
  eq('after the ask nothing is ever drafted again: no follow-up, no reminder, any day of the season',
    days.map((d) => nextMessage(s, d)), days.map(() => ({ kind: null, why: 'ONE_TEXT_ONLY', max_messages_per_season: 1 })));
  eq('  not even for a row with a follow-up or a reminder recorded before 11/3',
    [nextMessage({ ...s, follow_up_at: '2034-10-22T15:00:00Z', follow_ups_sent: 1 }, '2034-10-31').kind,
      nextMessage({ ...s, reminder_at: '2034-11-06T15:00:00Z', follow_ups_sent: 2 }, '2034-11-14').kind,
      nextMessage({ ...s, blocker: 'NOT_NOW:2034-10-30' }, '2034-10-31').kind], [null, null, null]);
  eq('  a reply, an order, a stop or a skip still says so first', [nextMessage({ ...s, response: 'OTHER' }, '2034-11-06').why, nextMessage({ ...s, converted_order_id: 'o' }, '2034-11-06').why,
    nextMessage({ ...s, current_reason: 'OPTED_OUT' }, '2034-11-06').why, nextMessage({ ...s, state: 'SKIPPED' }, '2034-11-06').why],
    ['REPLIED', 'ORDERED', 'OPTED_OUT', 'SKIPPED']);
  eq('the initial ask is unchanged: ELIGIBLE and APPROVED rows are asked once', [nextMessage({ state: 'ELIGIBLE' }, '2034-10-31'),
    nextMessage({ state: 'APPROVED' }, '2034-10-31'), nextMessage({ state: 'SKIPPED' }, '2034-10-31')],
    [{ kind: 'INITIAL' }, { kind: 'INITIAL' }, { kind: null, why: 'SKIPPED' }]);
}

console.log('\n== (b) every past contact; nothing rejected comes back; nobody twice in a day ==');
const T = '2034-11-20';
const W = await world();
{
  const { raw, db } = W;
  order(raw, 1, { name: 'ZZ Al Twoorders', date: '2032-11-01', paid: 29500, suffix: 'a' });
  order(raw, 1, { name: 'ZZ Al Twoorders', date: '2033-11-05', paid: 29500, suffix: 'b' });
  order(raw, 2, { name: 'ZZ Bo Senior', date: '2033-10-01', paid: 42500, pkg: 'SENIOR' });
  order(raw, 3, { name: 'ZZ Cy Recent', date: '2034-08-01', paid: 29500 });
  order(raw, 4, { name: 'ZZ Dan Nearann', date: '2033-11-25', paid: 29500 });
  order(raw, 6, { name: 'ZZ Ed Farann', date: '2033-09-01', paid: 29500 });
  order(raw, 7, { name: 'ZZ Fred Unpaid', date: '2033-12-01' });
  order(raw, 8, { name: 'ZZ Gus Canceled', date: '2033-10-10', status: 'CANCELED' });
  order(raw, 9, { name: 'ZZ Hal History', date: '2025-12-05', status: 'NEW', archived: true });
  order(raw, 10, { name: 'ZZ Ian Ancient', date: '2030-10-01', paid: 29500 });
  order(raw, 11, { name: 'ZZ Jon Void', date: '2033-10-01', status: 'VOID' });
  order(raw, 12, { name: 'ZZ Ken Testdata', date: '2033-10-01', paid: 29500, mode: 'TEST' });
  order(raw, 13, { name: 'ZZ Lou Practice', date: '2033-10-01', practice: 'prs_tt' });
  link(raw, 14, { state: 'REJECTED' });
  order(raw, 15, { name: 'ZZ Mose Rejlink', date: '2033-10-15', paid: 29500 });
  link(raw, 15, { state: 'REJECTED', noContact: 1, due: 90000, paid: 90000, orderDate: '2034-10-01' });
  order(raw, 16, { name: 'ZZ Ned Parked', date: '2033-10-15', paid: 29500 });
  link(raw, 16, { state: 'LATER', noContact: 1 });
  order(raw, 17, { name: 'ZZ Ola Stopped', date: '2033-10-15', paid: 29500 });
  ins(raw, 'contact_consent_events', { id: 'cns_tt', phone_key: pk(17), scope: 'ALL_TEXT', action: 'OPT_OUT', method: 'REPLY_STOP',
    recorded_by: 'TEST', occurred_at: '2034-01-01T00:00:00Z', recorded_at: '2034-01-01T00:00:00Z', data_mode: 'PRODUCTION' });
  const textedOrder = order(raw, 18, { name: 'ZZ Pat Textedtoday', date: '2031-10-15', paid: 29500 });
  sentToday(raw, 'tt_thanks', T, { orderId: textedOrder, type: 'THANK_YOU_SENT' });

  const q = await queue(db, T);
  const ids = (q.opportunities || []).map((o) => o.phone_key);
  const row = (n) => raw.prepare(`SELECT state, suppress_reason, evidence, last_amount_cents, last_paid_date FROM reorder_opportunities WHERE phone_key = ?`).get(pk(n)) || null;
  for (const [n, what] of [[7, 'a delivered order with no money recorded'], [8, 'a canceled order'], [9, 'a pre-cutover history order'],
    [10, 'a paid order four years ago (no 18-month cutoff)']]) {
    ok(what + ' is a contact, offered', ids.includes(pk(n)) && row(n) && row(n).state === 'ELIGIBLE', row(n));
  }
  eq('  the history order is HISTORY_ORDER, the unpaid one APP_ORDER, neither carries money',
    [row(9).evidence, row(7).evidence, row(9).last_amount_cents, row(7).last_amount_cents, row(7).last_paid_date], ['HISTORY_ORDER', 'APP_ORDER', 0, 0, null]);
  const o7 = q.opportunities.find((o) => o.phone_key === pk(7)), o9 = q.opportunities.find((o) => o.phone_key === pk(9));
  ok('  the unpaid contact\'s reason never says "Paid"', /^Ordered from HSF in Dec 2033 \(in the app; no payment on record\)\./.test(o7.reason) && !/Paid/.test(o7.reason), o7.reason);
  ok('  a contact with no delivery on record is never told "your last delivery"', /since you ordered from us/.test(o9.draft) && !/last delivery/.test(o9.draft), o9.draft);
  ok('  and the history order date is never the 2026-08-29 import', !/Aug 2026/.test(o9.reason + o9.why.join(' ')), [o9.reason, o9.why]);
  for (const [n, what] of [[11, 'a VOID order'], [12, 'test data (data_mode TEST)'], [13, 'a practice order'], [14, 'a phone whose only evidence is a REJECTED link']]) {
    eq(what + ' never qualifies: no row', row(n), null);
  }
  eq('a REJECTED link never adds its money or its no-contact flag', [row(15).state, row(15).last_amount_cents], ['ELIGIBLE', 29500]);
  ok('  nor its date (the app order\'s Oct 2033 stays the last order)', /^Last order: Oct 2033$/.test(q.opportunities.find((o) => o.phone_key === pk(15)).why[0]));
  eq('a PARKED link whose ledger row says no contact: never asked (when in doubt, do not text)', [row(16), ids.includes(pk(16)), q.not_asked.NO_CONTACT], [null, false, 1]);
  eq('STOP is never asked', [row(17), ids.includes(pk(17)), q.not_asked.OPTED_OUT], [null, false, 1]);
  ok('a phone that got another customer text today is not offered a reorder text today', !ids.includes(pk(18)) && q.not_asked.TEXTED_TODAY === 1, q.not_asked);
  ok('  and is offered the next day', (await queue(db, '2034-11-21')).opportunities.some((o) => o.phone_key === pk(18)));

  console.log('\n== (c) priority: repeat buyers, bigger orders, recent season, anniversary closest ==');
  const order1 = (await queue(db, T)).opportunities.map((o) => o.phone_key);
  eq('the queue order', order1.filter((k) => [1, 2, 3, 4, 6, 7, 8, 9, 10, 15].map(pk).includes(k)),
    [1, 2, 3, 4, 15, 6, 10, 7, 9, 8].map(pk));
  eq('  and it is the same on every read (deterministic)', (await queue(db, T)).opportunities.map((o) => o.phone_key), order1);
  ok('a row blocked on a name ranks after every row HSF can send', (() => {
    const r = rank([{ phone_key: 'a', sendable: false, priority: { past_orders: 9, biggest_cents: 99999, last_season: '2034-35', anniversary_gap: 0 } },
      { phone_key: 'b', sendable: true, priority: { past_orders: 1, biggest_cents: 0, last_season: '2020-21', anniversary_gap: 300 } }]);
    return r[0].phone_key === 'b';
  })());

  console.log('\n== (c) today\'s batch: the owner\'s number, texts sent today counted ==');
  eq('no setting: 25 a day', [await readBatchSize(db), q.batch.size], [25, 25]);
  for (const bad of [0, 201, 2.5, 'abc', -3]) eq('  ' + JSON.stringify(bad) + ' is refused', (await setting(db, { daily_batch: bad })).status, 400);
  eq('  25 still', await readBatchSize(db), 25);
  const s3 = await setting(db, { daily_batch: 3 });
  eq('3 a day is stored in operator_settings', [s3.status, JSON.parse(raw.prepare(`SELECT value_json FROM operator_settings WHERE key = 'reorder'`).get().value_json).daily_batch], [200, 3]);
  sentToday(raw, 'tt_r1', T, { key: 'repeat:rro_elsewhere' });
  const qb = await queue(db, T);
  eq('one reorder text already sent today counts: 2 left, the best two', [qb.batch.size, qb.batch.sent_today, qb.batch.open, qb.batch.in_batch,
    qb.opportunities.filter((o) => o.in_batch).map((o) => o.phone_key)], [3, 1, 2, 2, [pk(1), pk(2)]]);
  eq('  the rest wait, still in priority order', [qb.batch.rest, qb.opportunities.slice(2).every((o) => o.in_batch === false)], [qb.opportunities.length - 2, true]);
  eq('the TODAY card and the evening reminder count the batch, not the whole list', await dueTodayCount(db, T), 2);
  const mq = await messageQueue(db, { identity: 'OPERATOR' }, { today: T, reorders: (d) => reorderView(db, { identity: 'OPERATOR' }, d, { withMetrics: false }) });
  eq('Customer messages: today\'s batch in the list, the rest apart behind SHOW THE REST',
    [mq.items.filter((i) => i.type === 'REORDER').map((i) => i.phone_key), mq.reorders_rest.length, mq.reorder_batch && mq.reorder_batch.size],
    [[pk(1), pk(2)], qb.opportunities.length - 2, 3]);
  ok('  a new ask in the batch is due today, never "late"', mq.items.filter((i) => i.type === 'REORDER').every((i) => i.bucket === 'TODAY' && i.age_days === 0));
  sentToday(raw, 'tt_r2', T, { key: 'repeat:rro_e2' });
  sentToday(raw, 'tt_r3', T, { key: 'repeat:rro_e3:follow-up' });
  const qd = await queue(db, T);
  eq('three sent today: the batch is done, nothing more today', [qd.batch.open, qd.batch.in_batch, await dueTodayCount(db, T)], [0, 0, 0]);
  eq('the next day the batch is full again', (await queue(db, '2034-11-21')).batch.in_batch, 3);
  eq('reading the queue sent nothing', raw.prepare(`SELECT COUNT(*) AS n FROM communication_events`).get().n, 4);
}

console.log('\n== (a)+(c) one text, then done, in the real queue: no follow-up card, none recordable (owner 2026-11-03) ==');
{
  const { raw, db } = await world();
  const D = '2034-10-31';
  const rid = order(raw, 30, { name: 'ZZ Ray Reminded', date: '2033-10-01', paid: 29500 });
  for (const n of [31, 32, 33]) order(raw, n, { name: 'ZZ Sam Ask' + n, date: '2033-10-0' + (n - 29), paid: 29500 });
  ins(raw, 'reorder_opportunities', { id: 'rro_tt30', phone_key: pk(30), season: '2034-35', anchor_order_id: rid, evidence: 'APP_PAID',
    state: 'SENT_MANUALLY', trigger_model: 'PAST_CUSTOMER', sent_at: '2034-10-10T15:00:00.000Z', sent_by: 'OPERATOR',
    policy_json: '{}', data_mode: 'PRODUCTION', created_at: '2034-10-10T15:00:00.000Z', updated_at: '2034-10-10T15:00:00.000Z' });
  ins(raw, 'communication_events', { id: 'com_tt30a', order_id: rid, type: 'REORDER_ASK_SENT', channel: 'SMS', body_text: 'zz', actor_type: 'OPERATOR',
    actor_id: 'OPERATOR', status: 'SENT', occurred_at: '2034-10-10T15:00:00.000Z', created_at: '2034-10-10T15:00:00.000Z', idempotency_key: 'repeat:rro_tt30' });
  /* A follow-up recorded under the old 10/31 rule, before the owner's 11/3 change: it stays history, and starts nothing. */
  ins(raw, 'communication_events', { id: 'com_tt30f', order_id: rid, type: 'REORDER_FOLLOW_UP_SENT', channel: 'SMS', body_text: 'zz', actor_type: 'OPERATOR',
    actor_id: 'OPERATOR', status: 'SENT', occurred_at: '2034-10-22T15:00:00.000Z', created_at: '2034-10-22T15:00:00.000Z', idempotency_key: 'repeat:rro_tt30:follow-up' });
  await setting(db, { daily_batch: 2 });
  const msgs = () => raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE idempotency_key LIKE 'repeat:rro_tt30%'`).get().n;
  for (const d of ['2034-10-17', '2034-10-30', D, '2034-11-07', '2034-11-14', '2034-12-02']) {
    const qq = await queue(db, d);
    ok('texted once, no answer: no follow-up card and no new ask on ' + d, Array.isArray(qq.follow_ups) && qq.follow_ups.length === 0 &&
      !(qq.opportunities || []).some((o) => o.id === 'rro_tt30'), qq.follow_ups);
  }
  const q = await queue(db, D);
  const w = (q.waiting_list || []).find((x) => x.id === 'rro_tt30');
  ok('  they wait on an answer (Lyle can still record one), with no next follow-up', !!w && w.next_follow_up === null && q.waiting_on_reply === 1, w);
  eq('  the policy words say one text, then done', /^one text per customer this season, then done: no follow-up and no reminder/.test(q.policy.cadence), true);
  eq('the batch is all new asks: no follow-up takes a place', [q.batch.in_batch, q.opportunities.filter((o) => o.in_batch).length, q.batch.rest],
    [2, 2, q.opportunities.length - 2]);
  eq('  the TODAY card and the evening reminder count only new asks', await dueTodayCount(db, D), 2);
  const mq = await messageQueue(db, { identity: 'OPERATOR' }, { today: D, reorders: (d) => reorderView(db, { identity: 'OPERATOR' }, d, { withMetrics: false }) });
  eq('Customer messages carries no reorder follow-up at all', [mq.items.filter((i) => i.type === 'REORDER_FOLLOW_UP').length,
    (mq.reorders_rest || []).filter((i) => i.type === 'REORDER_FOLLOW_UP').length, mq.items.some((i) => i.reorder_id === 'rro_tt30')], [0, 0, false]);
  const r1 = await act(db, D, { id: 'rro_tt30', action: 'FOLLOW_UP_SENT' });
  eq('I SENT THE FOLLOW-UP is refused: nothing was offered, nothing is recorded', [r1.status, /One reorder text per customer this season, then done/.test((r1.data.error && r1.data.error.message) || ''), msgs()], [400, true, 2]);
  const r2 = await act(db, D, { id: 'rro_tt30', action: 'REMINDER_SENT' });
  eq('  the old REMINDER_SENT the same', [r2.status, msgs()], [400, 2]);
  eq('  NOT NOW on a texted customer has nothing to pass over', (await act(db, D, { id: 'rro_tt30', action: 'NOT_NOW' })).status, 400);
  eq('  and nothing was written by any of it', raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE idempotency_key LIKE 'repeat:rro_tt30:%'`).get().n, 1);

  /* A fresh ask, the whole way: approved, sent, and then nothing more, ever. */
  const fresh = q.opportunities.find((o) => o.in_batch);
  eq('a new ask is approved and sent once', [(await act(db, D, { id: fresh.id, action: 'APPROVE' })).status, (await act(db, D, { id: fresh.id, action: 'SENT' })).data.sent], [200, true]);
  for (const d of ['2034-11-07', '2034-11-14', '2034-11-21']) {
    const qq = await queue(db, d);
    ok('  a week, two, three later: still no follow-up for them (' + d + ')', !(qq.follow_ups || []).length && !(qq.opportunities || []).some((o) => o.id === fresh.id));
  }
  eq('  their follow-up is refused too', (await act(db, '2034-11-14', { id: fresh.id, action: 'FOLLOW_UP_SENT' })).status, 400);
  eq('  one text on record for them, the ask', raw.prepare(`SELECT idempotency_key FROM communication_events WHERE idempotency_key LIKE ?`).all('repeat:' + fresh.id + '%').map((x) => x.idempotency_key),
    ['repeat:' + fresh.id]);
  await act(db, '2034-11-07', { id: 'rro_tt30', action: 'REPLY', answer: 'OTHER', text: 'maybe in December' });
  ok('an answer is still recorded and takes them off the waiting list', !((await queue(db, '2034-11-20')).waiting_list || []).some((x) => x.id === 'rro_tt30'));
  let dup = '';
  try { raw.prepare(`INSERT INTO communication_events (id, type, channel, actor_type, actor_id, status, occurred_at, created_at, idempotency_key)
    VALUES ('com_tt30x', 'REORDER_ASK_SENT', 'SMS', 'OPERATOR', 'TEST', 'SENT', '2034-11-07', '2034-11-07', 'repeat:rro_tt30')`).run(); }
  catch (e) { dup = String(e.message); }
  ok('  the database itself refuses a second ask for the same opportunity', /UNIQUE/.test(dup), dup);
  const m = (await queue(db, D)).metrics;
  eq('the season still counts the follow-up recorded before 11/3 (history is kept)', [m.follow_ups_sent, m.funnel.followed_up], [1, 1]);
  eq('batchOf: touches first, closing soonest first (pure; reorderView passes none now)', batchOf([{ id: 'b', closes_on: '2034-11-12' }, { id: 'a', closes_on: '2034-11-09' }], [{ id: 'c' }], 2, 0)
    .touches.map((x) => [x.id, x.in_batch]), [['a', true], ['b', true]]);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
