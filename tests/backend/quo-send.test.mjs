/* SEND WITH QUO, REPLIES IN (quo-send-1, Operator 5.0H.152.0).
 *
 *   PART W (pure)  the rules: plain characters, 600 characters, the split, the sign-off follows who is signed in, a
 *                  phone Quo can text, STOP / wrong number, the webhook signature (good, wrong, stale, unsigned).
 *   PART S (db)    one send: not connected sends nothing; the exact words go out once and are recorded as sent through
 *                  the I SENT IT path with the Quo id; a replay, a second tap and a second phone never send twice;
 *                  refusals (curly, long, wrong sender, hours, facts changed, suppressed); Quo refusing leaves it owed;
 *                  a broken-off call blocks until a person says what happened.
 *   PART A (db)    SEND ALL: one at a time, one failure does not stop the rest, the failed one stays owed with a reason.
 *   PART H (db)    the webhook: signed replies stored and matched; STOP and wrong number recorded and then honoured;
 *                  Quo's retries answered once; undelivered sends listed, sent again once, put away.
 *   PART T (db)    TODAY: CHECK CUSTOMER TEXTS until Quo is connected; then NEW REPLIES / TEXTS DID NOT ARRIVE.
 *
 * No test here reaches Quo: HSF_TEST_CONTROLS makes the client the stub (quo.mjs).
 *
 *   node tests/backend/quo-send.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { lintText, splitText, plainText, toE164, consentFromReply, verifyWebhook, signWebhook, TEST_WEBHOOK_SECRET, MAX_CHARS,
  quoStatus } from '../../functions/_lib/quo.mjs';
import { onRequestGet as quoGet, onRequestPost as quoPost } from '../../functions/api/operator/quo.js';
import { onRequestPost as hookPost } from '../../functions/api/quo/webhook.js';
import { onRequestGet as queueGet } from '../../functions/api/operator/messages.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + (got !== undefined ? '  got=' + JSON.stringify(got).slice(0, 900) : '')); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });
const LYLE_ACTOR = { identity: 'OPERATOR' }, BRAY_ACTOR = { identity: 'BRAY' };

/* ===================================================================================== PART W */
console.log('\n== PART W: the rules ==');
{
  ok('a plain short text passes', lintText('Hi Mr. Jones, this is Bray with High School Firewood. Thank you!', LYLE_ACTOR).ok);
  const c = lintText('You’re all set — thanks!', LYLE_ACTOR);
  ok('curly quotes and a long dash are refused, with the plain version offered', !c.ok && c.problems[0].code === 'CURLY' &&
    c.plain === "You're all set, thanks!", c);
  const long = ('This is a sentence about firewood. ').repeat(30).trim();
  const l = lintText(long, LYLE_ACTOR);
  ok('over ' + MAX_CHARS + ' characters is refused, with a split offered', !l.ok && l.problems.some((p) => p.code === 'TOO_LONG') &&
    Array.isArray(l.split) && l.split.length >= 2 && l.split.every((p) => p.length <= MAX_CHARS), l.split && l.split.map((p) => p.length));
  eq('  the split keeps every word', (l.split || []).join(' ').replace(/\s+/g, ' '), long.replace(/\s+/g, ' '));
  const paras = ['A'.repeat(400), 'B'.repeat(400), 'C'.repeat(100)].join('\n\n');
  eq('  a split cuts at blank lines first', (splitText(paras) || []).map((p) => p.length), [400, 502]);
  ok('  nothing past three texts', splitText('x'.repeat(2500)) === null || splitText('x'.repeat(2500)).length <= 3);
  const w = lintText('Hi Ms. Rimm, this is Lyle with High School Firewood.', BRAY_ACTOR);
  ok('Bray sending a text signed "this is Lyle" is refused, and the fix says Bray', !w.ok && w.problems.some((p) => p.code === 'WRONG_SENDER') &&
    w.plain === 'Hi Ms. Rimm, this is Bray with High School Firewood.', w);
  /* owner 2026-11-10 (today-truth-1): every customer text signs as Bray, whoever is signed in, so Lyle sends Bray's words. */
  ok('  Lyle sending a text signed Bray is fine (owner 11/10)', lintText('Hi Ms. Rimm, this is Bray with High School Firewood.', LYLE_ACTOR).ok);
  const wj = lintText('Hi Ms. Rimm, this is Lyle with High School Firewood.', LYLE_ACTOR);
  ok('  Lyle sending one signed "this is Lyle" is refused, and the fix says Bray', !wj.ok && wj.problems.some((p) => p.code === 'WRONG_SENDER') &&
    wj.plain === 'Hi Ms. Rimm, this is Bray with High School Firewood.', wj);
  eq('plainText', plainText('“Hi” … it’s 8–10'), '"Hi" ... it\'s 8-10');
  eq('phones Quo can text', [toE164('(404) 555-0101'), toE164('14045550101'), toE164('555-0101'), toE164(''), toE164('1234567890')],
    ['+14045550101', '+14045550101', null, null, null]);
  eq('STOP, wrong number, START, and an ordinary reply', ['STOP', 'stop.', 'Unsubscribe', 'You have the wrong number', 'START', 'Stop by anytime!', 'Yes 10am works']
    .map((t) => (consentFromReply(t) || {}).action || null), ['OPT_OUT', 'OPT_OUT', 'OPT_OUT', 'WRONG_NUMBER', 'OPT_IN_WRITTEN', null, null]);
  const body = '{"type":"message.received"}';
  const now = Date.now(), ts = String(Math.floor(now / 1000));
  const sig = await signWebhook(TEST_WEBHOOK_SECRET, 'msg_1', ts, body);
  const H = (o) => new Headers(o);
  ok('a signed webhook verifies', (await verifyWebhook(TEST_WEBHOOK_SECRET, H({ 'webhook-id': 'msg_1', 'webhook-timestamp': ts, 'webhook-signature': sig }), body, now)).ok);
  eq('  a changed body, a wrong key, an old timestamp and no signature do not',
    [(await verifyWebhook(TEST_WEBHOOK_SECRET, H({ 'webhook-id': 'msg_1', 'webhook-timestamp': ts, 'webhook-signature': sig }), body + ' ', now)).why,
      (await verifyWebhook('whsec_' + btoa('another key'), H({ 'webhook-id': 'msg_1', 'webhook-timestamp': ts, 'webhook-signature': sig }), body, now)).why,
      (await verifyWebhook(TEST_WEBHOOK_SECRET, H({ 'webhook-id': 'msg_1', 'webhook-timestamp': ts, 'webhook-signature': sig }), body, now + 10 * 60000)).why,
      (await verifyWebhook(TEST_WEBHOOK_SECRET, H({}), body, now)).why],
    ['BAD_SIGNATURE', 'BAD_SIGNATURE', 'STALE', 'UNSIGNED']);
  ok('  production with no secret set refuses everything', (await verifyWebhook(null, H({}), body, now)).why === 'NO_SECRET');
}

/* ===================================================================================== THE FIXTURE */
const TODAY = businessToday();
const SAT = addDays(TODAY, -1);
const TS = addDays(TODAY, -20) + 'T12:00:00.000Z';
const { raw, db } = freshDb();
ins(raw, 'standards_revisions', { id: 'std_q', rev: 1, active: 1, created_at: TS, created_by: 't', note: 'fixture',
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
ins(raw, 'drivers', { id: 'drv_warrick', display_name: 'Warrick Cleland', phone: '4045550190', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
const BRAY = 'hsfo_qs_bray_00', LYLE = 'hsfo_qs_lyle_00';
ins(raw, 'operator_devices', { id: 'opd_qb', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY), active: 1, created_at: TS });
ins(raw, 'operator_devices', { id: 'opd_qj', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE), active: 1, created_at: TS });
ins(raw, 'routes', { id: 'rte_sat', route_date: SAT, driver_id: 'drv_warrick', status: 'APPROVED', version: 1, load_count: 1, approved_at: TS, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
ins(raw, 'route_day_close', { route_id: 'rte_sat', driver_id: 'drv_warrick', delivery_date: SAT, return_kind: 'BARN', return_at: SAT + 'T22:00:00.000Z',
  closed_at: SAT + 'T22:00:00.000Z', received_at: SAT + 'T22:00:00.000Z', closed_by: 'drv_warrick', recorded_late: 0, stops_total: 1, stops_settled: 1, money_handoff: 'DONE', created_at: TS });
const PHONES = {};
let seq = 0;
function unpaid(key, name, phone) {
  seq += 1;
  const oid = 'ord_' + key, sid = 'stp_' + key;
  PHONES[key] = phone;
  ins(raw, 'orders', { id: oid, customer_name: name, canonical_key: oid, package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED',
    amount_due_cents: 29500, phone, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION', pre_cutover: 0, planned_date: SAT });
  ins(raw, 'order_items', { id: 'oi_' + key, order_id: oid, package: 'JUNIOR', quantity: 1, seq: 1, created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: sid, route_id: 'rte_sat', order_id: oid, stop_sequence: seq, status: 'COMPLETE', finalized_amount_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(raw, 'completion_events', { event_id: 'ce_' + key, route_stop_id: sid, event_type: 'COMPLETE', event_payload_json: JSON.stringify({ service: 'STACKED' }),
    client_created_at: SAT + 'T18:00:00.000Z', server_received_at: SAT + 'T18:00:00.000Z' });
  ins(raw, 'payment_status', { route_stop_id: sid, method: 'UNPAID', verified_amount_cents: null, tip_cents: 0, reconciliation_status: 'PENDING', custody_state: null, updated_at: TS });
  ins(raw, 'revenue_entries', { id: 'rev_' + key, occurred_date: SAT, amount_cents: 29500, received_cents: 0, status: 'UNPAID', payment_method: 'UNPAID', order_id: oid,
    route_stop_id: sid, driver_id: 'drv_warrick', source_type: 'APP_DELIVERY', source_ref: 'stop:' + sid, source_key: 'HSF-ORDER-' + oid, data_mode: 'PRODUCTION',
    created_by: 'SYSTEM', created_at: TS, updated_at: TS });
}
unpaid('jones', 'David Jones', '4045550101');
unpaid('rick', 'Karen Rick', '4045550102');
unpaid('hall', 'Thomas Hall', '4045550103');
unpaid('pike', 'Gordon Pike', '4045550104');
unpaid('nash', 'Owen Nash', '4045550105');
unpaid('bell', 'Sandra Bell', '4045550106');
unpaid('lowe', 'Dana Lowe', '4045550120');
const KEY = (k) => 'UNPAID_AFTER_DELIVERY:rev_' + k;

let headerNow = null;
const call = async (fn, token, url, body) => {
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  if (headerNow) headers['X-HSF-Test-Now'] = headerNow;
  const res = await fn({ request: new Request('https://x' + url, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined }),
    env: { HSF_DB: db, HSF_TEST_CONTROLS: '1' }, params: {}, waitUntil: () => {} });
  const j = await res.json();
  return { status: res.status, body: j, err: j.error || null };
};
const queue = async (token = LYLE) => (await call(queueGet, token, '/api/operator/messages')).body;
const itemOf = async (key, token = LYLE) => {
  const q = await queue(token);
  return (q.items || []).find((i) => i.key === key) || null;
};
const outbox = () => { const r = raw.prepare(`SELECT value_json FROM operator_settings WHERE key = 'quo_test'`).get(); return r ? (JSON.parse(r.value_json).outbox || []) : []; };
const sendsFor = (key) => raw.prepare(`SELECT * FROM quo_sends WHERE message_key = ? ORDER BY created_at, part_index`).all(key);
let cid = 0;
const newCid = () => 'cid_test_' + (++cid) + '_' + Date.now();
const send = (token, it, extra = {}) => call(quoPost, token, '/api/operator/quo', { action: 'send', key: it.key, text: it.draft,
  draft_version: it.draft_version, client_send_id: newCid(), ...extra });

/* ===================================================================================== PART S */
console.log('\n== PART S: one send ==');
{
  const st = await call(quoGet, LYLE, '/api/operator/quo');
  ok('a. before the owner connects Quo: "Quo not connected yet", no number, nothing secret', st.status === 200 && st.body.status.connected === false &&
    st.body.status.why_not === 'Quo not connected yet' && !JSON.stringify(st.body).includes('QUO_API_KEY'), st.body);
  const j0 = await itemOf(KEY('jones'));
  ok('  the Jones money text is owed', j0 && j0.status === 'READY' && j0.draft, j0);
  const nc = await send(LYLE, j0);
  ok('  SEND WITH QUO is refused, and nothing reaches Quo', nc.status === 409 && nc.err.code === 'NOT_CONNECTED' && outbox().length === 0, nc.body);

  await call(quoPost, LYLE, '/api/operator/quo', { action: 'test_setup', connected: true });
  const st2 = (await call(quoGet, LYLE, '/api/operator/quo')).body.status;
  ok('b. connected (the stub): the HSF inbox is named, replies are on', st2.connected && st2.from === '+14045550100' && st2.replies, st2);

  const j = await itemOf(KEY('jones'));
  const id1 = newCid();
  const s1 = await call(quoPost, LYLE, '/api/operator/quo', { action: 'send', key: j.key, text: j.draft, draft_version: j.draft_version, client_send_id: id1 });
  ok('c. SEND WITH QUO: sent and recorded', s1.status === 200 && s1.body.sent && s1.body.recorded && s1.body.quo_ids.length === 1, s1.body);
  const ob = outbox();
  ok('  Quo got exactly the previewed words, from the HSF inbox, to Jones', ob.length === 1 && ob[0].content === j.draft &&
    ob[0].from === '+14045550100' && JSON.stringify(ob[0].to) === '["+14045550101"]', ob);
  const comm = raw.prepare(`SELECT * FROM communication_events WHERE order_id = 'ord_jones' AND type = 'UNPAID_AFTER_DELIVERY_SENT'`).all();
  ok('  recorded once, as I SENT IT records it, by Lyle, with the Quo id', comm.length === 1 && comm[0].actor_id === 'OPERATOR' &&
    comm[0].body_text === j.draft && comm[0].external_id === ob[0].id, comm);
  ok('  the write key row is SENT and points at that record', sendsFor(j.key).length === 1 && sendsFor(j.key)[0].state === 'SENT' &&
    sendsFor(j.key)[0].comm_event_id === comm[0].id, sendsFor(j.key));
  ok('  gone from the list for Lyle and Bray both', !(await itemOf(KEY('jones'))) && !(await itemOf(KEY('jones'), BRAY)));

  const replay = await call(quoPost, LYLE, '/api/operator/quo', { action: 'send', key: j.key, text: j.draft, draft_version: j.draft_version, client_send_id: id1 });
  ok('d. the same request again (a retry after a lost reply): "already", nothing sent', replay.status === 200 && replay.body.already && outbox().length === 1, replay.body);
  const second = await send(BRAY, j);
  ok('  Bray tapping the same message on his phone: refused as already sent, nothing sent', second.status === 409 && second.body.error.already &&
    outbox().length === 1, second.body);

  /* a double tap: two requests at once, different keys */
  const r0 = await itemOf(KEY('rick'));
  const [a, b] = await Promise.all([send(LYLE, r0), send(LYLE, r0)]);
  const won = [a, b].filter((x) => x.status === 200 && x.body.sent);
  ok('e. a double tap sends once: one goes, the other is refused', won.length === 1 && [a, b].some((x) => x.status === 409) &&
    outbox().filter((o) => o.to[0] === '+14045550102').length === 1, [a.body, b.body]);

  /* The gate caught this one (d6b5bb2): the second tap arrived after Quo took the first and before it was recorded,
     found SENT_UNRECORDED and finished the record itself, so both taps said "sent". The text went once; the answer was
     wrong. Planted here so it never depends on timing. */
  const l0 = await itemOf(KEY('lowe'));
  const plant = (id, extra) => ins(raw, 'quo_sends', { id, client_send_id: 'cid_plant_' + id, guard_key: l0.key + '|' + l0.draft_version + '|' + businessToday(),
    message_key: l0.key, type: l0.type, order_id: 'ord_lowe', part_index: 0, parts_total: 1, to_json: '["+14045550120"]', from_number: '+14045550100',
    body_text: l0.draft, state: 'SENT_UNRECORDED', quo_message_id: 'AC_plant_' + id, actor_id: 'OPERATOR', created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(), ...extra });
  plant('qs_lowe1', {});
  const mid = await send(BRAY, l0);
  ok('  a tap while the first is still recording: refused IN_PROGRESS, nothing sent, nothing recorded', mid.status === 409 && mid.err.code === 'IN_PROGRESS' &&
    !outbox().some((o) => o.to[0] === '+14045550120') &&
    raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE order_id = 'ord_lowe' AND type LIKE '%_SENT'`).get().n === 0, mid.body);
  raw.prepare(`UPDATE quo_sends SET error_code = 'NOT_RECORDED' WHERE id = 'qs_lowe1'`).run();
  const rec2 = await send(BRAY, l0);
  ok('  once that request gave up (record failed): the next tap only records, never sends', rec2.status === 200 && rec2.body.recorded &&
    rec2.body.quo_ids[0] === 'AC_plant_qs_lowe1' && !outbox().some((o) => o.to[0] === '+14045550120') && sendsFor(l0.key)[0].state === 'SENT', [rec2.body, sendsFor(l0.key)]);

  const h0 = await itemOf(KEY('hall'));
  const curly = await send(LYLE, h0, { text: h0.draft.replace("won't", 'won’t') });
  ok('f. curly quotes refused, the plain version offered, nothing sent', curly.status === 409 && curly.err.code === 'CURLY' && curly.err.plain === h0.draft &&
    !outbox().some((o) => o.to[0] === '+14045550103'), curly.body);
  const longText = h0.draft + '\n\n' + 'We really appreciate your business and hope the wood keeps you warm all winter long. '.repeat(7).trim();
  const lg = await send(LYLE, h0, { text: longText });
  ok('  a long text refused with the split offered', lg.status === 409 && lg.err.code === 'TOO_LONG' && Array.isArray(lg.err.split) && lg.err.split.length === 2, lg.body);
  /* owner 2026-11-10: the draft says Bray for Lyle too; a text edited to say "this is Lyle" is the wrong sender for anyone. */
  const wrong = await send(BRAY, h0, { text: h0.draft.replace('this is Bray', 'this is Lyle') });
  ok('  a text signed "this is Lyle" refused (every customer text signs as Bray, owner 11/10)', wrong.status === 409 && wrong.err.code === 'WRONG_SENDER', wrong.body);
  const moved = await send(LYLE, h0, { draft_version: 'v00000000' });
  ok('  a phone holding old facts is refused and shown the new words', moved.status === 409 && moved.err.code === 'FACTS_CHANGED' && moved.err.draft === h0.draft, moved.body);
  headerNow = TODAY + 'T10:30:00.000Z'; /* 6:30 AM in Georgia in summer, 5:30 AM in winter: early either way */
  const early = await send(LYLE, h0);
  ok('  6:30 AM: outside 8 AM to 9 PM, refused, override offered', early.status === 409 && early.err.code === 'OUTSIDE_HOURS' && early.err.can_override, early.body);
  headerNow = TODAY + 'T03:00:00.000Z'; /* the night before: 11 PM in summer, 10 PM in winter (02:00Z is 9 PM EST, inside the hours) */
  ok('  10 PM: refused too', (await send(LYLE, h0)).err.code === 'OUTSIDE_HOURS');
  const over = await send(LYLE, h0, { override_hours: true });
  ok('  the owner overrides: sent, and the override is on the record', over.status === 200 && over.body.sent &&
    sendsFor(h0.key)[0].hours_override === 1, [over.body, sendsFor(h0.key)]);
  headerNow = null;

  /* split: two texts, recorded once */
  const p0 = await itemOf(KEY('pike'));
  const parts = [p0.draft, 'We also stack and deliver kindling bundles if you ever need some. Just reply here.'];
  const sp = await send(LYLE, p0, { parts });
  const pikeOut = outbox().filter((o) => o.to[0] === '+14045550104');
  ok('g. sent as two texts, in order, recorded once with both', sp.status === 200 && sp.body.parts === 2 && pikeOut.length === 2 &&
    pikeOut[0].content === parts[0] && pikeOut[1].content === parts[1] &&
    raw.prepare(`SELECT body_text FROM communication_events WHERE order_id = 'ord_pike' AND type = 'UNPAID_AFTER_DELIVERY_SENT'`).all().map((r) => r.body_text).join() === parts.join('\n\n'),
    [sp.body, pikeOut]);

  /* Quo refuses */
  await call(quoPost, LYLE, '/api/operator/quo', { action: 'test_setup', connected: true, fail: ['4045550105'], keep_outbox: true });
  const n0 = await itemOf(KEY('nash'));
  const refused = await send(LYLE, n0);
  const n1 = await itemOf(KEY('nash'));
  ok('h. Quo refuses: the reason is said, the row is FAILED, the message is still owed and READY', refused.status === 409 && refused.err.code === 'QUO_REFUSED' &&
    sendsFor(n0.key)[0].state === 'FAILED' && n1 && n1.status === 'READY', [refused.body, sendsFor(n0.key), n1 && n1.status]);
  ok('  nothing recorded as sent', raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE order_id = 'ord_nash' AND type LIKE '%_SENT'`).get().n === 0);

  /* broken off: may or may not have gone */
  await call(quoPost, LYLE, '/api/operator/quo', { action: 'test_setup', connected: true, unknown: ['4045550105'], keep_outbox: true });
  const u1 = await send(LYLE, n1);
  ok('i. a call that broke off is UNKNOWN, and says look in Quo', u1.status === 409 && u1.err.code === 'SEND_UNKNOWN', u1.body);
  await call(quoPost, LYLE, '/api/operator/quo', { action: 'test_setup', connected: true, keep_outbox: true });
  const u2 = await send(LYLE, n1);
  ok('  tapping again does NOT send: a person must say what happened', u2.status === 409 && u2.err.code === 'SEND_UNKNOWN' &&
    !outbox().some((o) => o.to[0] === '+14045550105'), u2.body);
  const u3 = await send(LYLE, n1, { resolve_unknown: 'NOT_SENT' });
  ok('  "it did not go": now it sends, once', u3.status === 200 && u3.body.sent && outbox().filter((o) => o.to[0] === '+14045550105').length === 1, u3.body);

  /* suppressed */
  ins(raw, 'contact_consent_events', { id: 'cns_bell', phone_key: '4045550106', scope: 'ALL_TEXT', action: 'OPT_OUT', method: 'TEST', recorded_by: 'TEST',
    occurred_at: TS, recorded_at: TS });
  const bellKey = KEY('bell');
  const sup = await call(quoPost, LYLE, '/api/operator/quo', { action: 'send', key: bellKey, text: 'Hi', client_send_id: newCid() });
  ok('j. a customer who said STOP is refused', sup.status === 409 && sup.err.code === 'SUPPRESSED', sup.body);
  raw.prepare(`DELETE FROM contact_consent_events WHERE id = 'cns_bell'`).run();
  const gone = await call(quoPost, LYLE, '/api/operator/quo', { action: 'send', key: 'ACK:ord_nobody', text: 'Hi', client_send_id: newCid() });
  ok('  a message that is not owed is refused', gone.status === 409 && gone.err.code === 'GONE', gone.body);
}

/* ===================================================================================== PART A */
console.log('\n== PART A: SEND ALL ==');
{
  /* Three new unpaid deliveries; the middle one Quo refuses. The phone sends one at a time and keeps going. */
  unpaid('ortiz', 'Luis Ortiz', '4045550107');
  unpaid('ellis', 'Mark Ellis', '4045550108');
  unpaid('fields', 'Rachel Fields', '4045550109');
  await call(quoPost, LYLE, '/api/operator/quo', { action: 'test_setup', connected: true, fail: ['4045550108'], keep_outbox: true });
  const keys = ['ortiz', 'ellis', 'fields'].map(KEY);
  const results = [];
  for (const k of keys) {
    const it = await itemOf(k);
    const r = await send(LYLE, it);
    results.push({ key: k, ok: r.status === 200 && r.body.sent, code: r.err && r.err.code, words: r.err && r.err.message });
  }
  eq('a. one result per message: sent, refused, sent', results.map((r) => r.ok ? 'SENT' : r.code), ['SENT', 'QUO_REFUSED', 'SENT']);
  ok('  the refusal says why', /Quo did not send it/.test(results[1].words || ''), results[1]);
  const left = await itemOf(KEY('ellis'));
  ok('  the failed one stays owed, READY, with its words', left && left.status === 'READY' && left.draft, left);
  ok('  the other two are gone from the list', !(await itemOf(KEY('ortiz'))) && !(await itemOf(KEY('fields'))));
  await call(quoPost, LYLE, '/api/operator/quo', { action: 'test_setup', connected: true, keep_outbox: true });
}

/* ===================================================================================== PART H */
console.log('\n== PART H: the webhook ==');
const hook = async (payload, { id = 'wh_' + Math.random().toString(16).slice(2), secret = TEST_WEBHOOK_SECRET, tsOff = 0, sign = true } = {}) => {
  const rawBody = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000) + tsOff);
  const headers = { 'Content-Type': 'application/json' };
  if (sign) Object.assign(headers, { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': await signWebhook(secret, id, ts, rawBody) });
  const res = await hookPost({ request: new Request('https://x/api/quo/webhook', { method: 'POST', headers, body: rawBody }),
    env: { HSF_DB: db, HSF_TEST_CONTROLS: '1' }, params: {}, waitUntil: () => {} });
  return { status: res.status, body: await res.json() };
};
const received = (from, text, id) => ({ id: 'evt_' + id, apiVersion: '2026-03-30', type: 'message.received', createdAt: new Date().toISOString(),
  data: { resource: { id: 'AC' + id, direction: 'incoming', text, status: 'received', createdAt: new Date().toISOString() },
    context: { senderIdentifier: from, recipientIdentifiers: ['+14045550100'], phoneNumberId: 'PNtest' } } });
{
  ok('a. unsigned: 401, nothing stored', (await hook(received('+14045550102', 'hi', 'x0'), { sign: false })).status === 401 &&
    raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE type = 'TEXT_RECEIVED'`).get().n === 0);
  ok('  signed with another key: 401', (await hook(received('+14045550102', 'hi', 'x1'), { secret: 'whsec_' + btoa('nope') })).status === 401);
  ok('  ten minutes old: 401', (await hook(received('+14045550102', 'hi', 'x2'), { tsOff: -600 })).status === 401);

  const r1 = await hook(received('+14045550102', 'Thanks! I will Zelle tonight.', 'r1'), { id: 'wh_r1' });
  const row = raw.prepare(`SELECT * FROM communication_events WHERE type = 'TEXT_RECEIVED' AND external_id = 'ACr1'`).get();
  ok('b. a customer reply is stored, matched to her order, unread', r1.status === 200 && row && row.order_id === 'ord_rick' &&
    row.status === 'RECEIVED' && row.actor_type === 'CUSTOMER' && row.read_at === null && row.body_text === 'Thanks! I will Zelle tonight.', [r1.body, row]);
  const dup = await hook(received('+14045550102', 'Thanks! I will Zelle tonight.', 'r1'), { id: 'wh_r1' });
  ok('  Quo retrying the same delivery is answered once', dup.status === 200 && dup.body.duplicate &&
    raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE external_id = 'ACr1'`).get().n === 1, dup.body);
  await hook(received('+14045550190', 'I can drive Saturday all day', 'd1'));
  ok('  a driver’s text is matched to the driver', raw.prepare(`SELECT driver_id, actor_type FROM communication_events WHERE external_id = 'ACd1'`).get().driver_id === 'drv_warrick');

  const inbox = (await call(quoGet, BRAY, '/api/operator/quo?view=inbox')).body;
  ok('c. the inbox lists both replies, named, newest first', inbox.replies.length === 2 && inbox.replies.some((r) => r.who === 'Karen Rick') &&
    inbox.replies.some((r) => r.who === 'Warrick Cleland (driver)'), inbox.replies);

  /* STOP */
  const e0 = await itemOf(KEY('ellis'));
  ok('d. before STOP, Mark Ellis is owed a text', e0 && e0.status === 'READY');
  const st = await hook(received('+14045550108', 'STOP', 's1'));
  const cns = raw.prepare(`SELECT * FROM contact_consent_events WHERE phone_key = '4045550108'`).all();
  ok('  STOP is recorded as an opt-out from every text, with its evidence', st.body.outcome === 'RECEIVED_OPT_OUT' && cns.length === 1 &&
    cns[0].scope === 'ALL_TEXT' && cns[0].action === 'OPT_OUT' && cns[0].method === 'QUO_REPLY', cns);
  ok('  and honoured: he is off the list, and SEND WITH QUO refuses him', !(await itemOf(KEY('ellis'))) &&
    (await call(quoPost, LYLE, '/api/operator/quo', { action: 'send', key: KEY('ellis'), text: e0.draft, client_send_id: newCid() })).err.code === 'SUPPRESSED');
  const wn = await hook(received('+14045550109', 'Sorry, you have the wrong number', 'w1'));
  ok('  "wrong number" is recorded as WRONG_NUMBER', wn.body.outcome === 'RECEIVED_WRONG_NUMBER' &&
    raw.prepare(`SELECT action FROM contact_consent_events WHERE phone_key = '4045550109'`).get().action === 'WRONG_NUMBER');
  const inbox2 = (await call(quoGet, LYLE, '/api/operator/quo?view=inbox')).body;
  ok('  the STOP reply on TODAY says what it did', inbox2.replies.some((r) => r.consent === 'OPT_OUT' && /will not text them again/.test(r.consent_words)), inbox2.replies);

  const marked = await call(quoPost, LYLE, '/api/operator/quo', { action: 'read', ids: inbox2.replies.map((r) => r.id) });
  ok('e. READ clears them for both owners', marked.body.read === inbox2.replies.length && (await call(quoGet, BRAY, '/api/operator/quo?view=inbox')).body.replies.length === 0, marked.body);

  /* delivery */
  const jonesSend = sendsFor(KEY('jones'))[0];
  const dl = await hook({ id: 'evt_dl', type: 'message.delivered', data: { resource: { id: jonesSend.quo_message_id, status: 'delivered' }, context: {} } });
  ok('f. delivered is recorded on the send', dl.body.outcome === 'DELIVERY_DELIVERED' && sendsFor(KEY('jones'))[0].delivery_status === 'delivered');
  const hallSend = sendsFor(KEY('hall'))[0];
  await hook({ id: 'evt_un', type: 'message.undelivered', data: { resource: { id: hallSend.quo_message_id, status: 'undelivered', errorCode: '30007' }, context: {} } });
  const und = (await call(quoGet, LYLE, '/api/operator/quo?view=inbox')).body.undelivered;
  ok('  undelivered is listed to send again, with the words and who', und.length === 1 && und[0].id === hallSend.id && und[0].who === 'Thomas Hall' &&
    und[0].text === hallSend.body_text, und);
  const before = outbox().length;
  const rt = await call(quoPost, LYLE, '/api/operator/quo', { action: 'retry', retry_of: hallSend.id, client_send_id: newCid() });
  ok('  SEND AGAIN: the same words go once more, and it leaves the list', rt.status === 200 && rt.body.retried && outbox().length === before + 1 &&
    outbox()[outbox().length - 1].content === hallSend.body_text && (await call(quoGet, LYLE, '/api/operator/quo?view=inbox')).body.undelivered.length === 0, rt.body);
  const rt2 = await call(quoPost, LYLE, '/api/operator/quo', { action: 'retry', retry_of: hallSend.id, client_send_id: newCid() });
  ok('  a second SEND AGAIN does not send twice', rt2.status === 409 && outbox().length === before + 1, rt2.body);
  ok('  the original message is still recorded once', raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE order_id = 'ord_hall' AND type = 'UNPAID_AFTER_DELIVERY_SENT'`).get().n === 1);
}

/* ===================================================================================== PART T */
console.log('\n== PART T: TODAY ==');
{
  const types = async (token) => {
    const t = await call(todayGet, token, '/api/operator/today');
    const b = t.body.data || t.body;
    return (b.needs_you || []).concat(b.needs || [], b.other || []).map((n) => n.type);
  };
  await call(quoPost, LYLE, '/api/operator/quo', { action: 'test_setup', connected: false });
  const off = await types(LYLE);
  ok('a. not connected: CHECK CUSTOMER TEXTS, no Quo cards', off.includes('CHECK_TEXTS') && !off.includes('QUO_REPLIES'), off);
  await call(quoPost, LYLE, '/api/operator/quo', { action: 'test_setup', connected: true, keep_outbox: true });
  await hook(received('+14045550101', 'Got it, thanks', 't1'));
  const on = await types(LYLE);
  const onB = await types(BRAY);
  ok('b. connected: NEW REPLIES replaces CHECK CUSTOMER TEXTS, on Lyle’s and Bray’s TODAY', on.includes('QUO_REPLIES') && !on.includes('CHECK_TEXTS') &&
    onB.includes('QUO_REPLIES'), [on, onB]);
  const s = await quoStatus({ HSF_DB: db }, db);
  ok('c. production with no key: not connected, whatever the database says', s.connected === false && s.why_not === 'Quo not connected yet', s);
  const s2 = await quoStatus({ HSF_DB: db, QUO_API_KEY: 'k', QUO_FROM_NUMBER: '+14045550199' }, db);
  ok('  with the key and the inbox set: connected, the number shown, replies off until the webhook secret is set', s2.connected && s2.from_words === '(404) 555-0199' &&
    !s2.replies && !JSON.stringify(s2).includes('"k"'), s2);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
