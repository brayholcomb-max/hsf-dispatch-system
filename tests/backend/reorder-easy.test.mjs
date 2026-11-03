/* REORDER TEXTS, ONE CUSTOMER AT A TIME (reorder-easy-1, Lyle 2026-10-31: "it is really hard to send reorder texts in
 * the app").
 *
 *   (a) THE HISTORY IMPORT IS NOT AN ORDER DATE. The pre-cutover import ran on the evening of 2026-08-28 Georgia time,
 *       so its stamps (2026-08-29 00:0x UTC) read as a Georgia 08-28 "order" and every history customer looked like
 *       they had ordered this season: the anniversary rule (owner 2026-10-05) never fired for them. Production
 *       10/31: 21 anniversary customers came back, 0 before.
 *   (b) GET /api/operator/messages?view=reorder-texts: only reorder rows Lyle can send now, today's batch then the
 *       rest, NEVER a customer who ordered this season; the same words and keys as Customer messages.
 *   (c) The words: Mr./Ms. + last name, a blank line between lines, the website ALONE on the last line, no em dash, no
 *       sign-off name, under 600 characters, plain quotes.
 *   (d) NOT NOW: out of today's texts (and the TODAY count, and the evening reminder), back tomorrow by itself; only a
 *       row waiting on a text can be passed over. I SENT IT (APPROVE then SENT) and DOESN'T WANT MORE (NOT_THIS_YEAR)
 *       take the customer off for both owners.
 *   (e) The Operator client: the Reorder texts path on TODAY, REORDERS_DUE no longer a card in Other things, the run
 *       buttons, the build label.
 *
 * Against the real schema in memory (every migration applied) and the real handlers. Nothing is sent: every "send"
 * here is the I SENT IT record. Made-up names, 555-01xx phones.
 *
 *   node tests/backend/reorder-easy.test.mjs
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { orderTouch, judge, draftFor, followUpDraftFor, reminderDraftFor, importStamp, notNowMark } from '../../functions/_lib/repeat-revenue.mjs';
import { reordersDue } from '../../functions/_lib/reorder-notify.mjs';
import { onRequestGet as rrGet, onRequestPost as rrPost } from '../../functions/api/operator/repeat-revenue.js';
import { onRequestGet as msgGet } from '../../functions/api/operator/messages.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== (a) the history import is not an order date (pure) ==');
{
  const hist = { id: 'ord_h1', phone: '(555) 019-0101', customer_name: 'Neal Barton', title: null, package: 'SENIOR', order_status: 'NEW',
    archived_at: '2026-08-29T00:49:59.212Z', created_at: '2026-08-29T00:07:50.836Z', ordered_at: '2026-08-29T00:07:34.064Z',
    requested_date: 'December 20', planned_date: null, address: '12 Zzh Lane, Cumming', revenue_cents: 0 };
  ok('a stamp on the import\'s UTC day is the import (its Georgia day is 08-28)', importStamp('2026-08-29T00:07:34.064Z') && importStamp('2026-08-29T03:10:00Z'));
  ok('  and so is the Georgia 08-29', importStamp('2026-08-29T18:00:00Z'));
  ok('  a real later stamp is not', !importStamp('2026-10-28T14:00:00Z') && !importStamp('2026-08-28T15:00:00Z'));
  eq('a history order stamped by the import has no order date', orderTouch(hist).ordered, null);
  eq('  a history order with a real stamp keeps it', orderTouch({ ...hist, ordered_at: '2026-10-28T14:05:00Z' }).ordered, '2026-10-28');
  eq('  an app order created that evening keeps its own date (only history rows carry the import)',
    orderTouch({ ...hist, archived_at: null, order_status: 'COMPLETED', created_at: '2026-08-29T00:07:50Z', ordered_at: '2026-08-29T00:07:34Z' }).ordered, '2026-08-28');
  /* The same customer with last season's confirmed order form (the real date) beside the history order. */
  const rows = { orders: [hist], open: [], recovery: [], owed: [], consent: [], seasonRows: [],
    linked: [{ link_id: 'pel_h1', state: 'CONFIRMED', phone_key: '5550190101', order_date: '2025-11-08', package: 'SENIOR',
      submission_key: 'ord_h1', anchor_order_id: 'ord_h1', canonical_name: 'Neal Barton', surname: 'barton', surname_missing: 0,
      ledger_date: '2025-11-08', due_cents: 39500, paid_cents: 39500, canceled: 0, free: 0, no_contact: 0 }] };
  const [j] = judge(rows, '2026-10-31');
  eq('last season\'s customer, judged on 10/31', [j.state, j.ordered_this_season, j.last_order_date], ['ELIGIBLE', false, '2025-11-08']);
  eq('  their anniversary (11/8) opened 14 days before: ANNIVERSARY, not "ordered this season"', [j.trigger_model, j.anniversary_date, j.eligible_on],
    ['ANNIVERSARY', '2026-11-08', '2026-10-25']);
}

console.log('\n== (c) the words (pure) ==');
{
  const LINK = /(https?:\/\/\S+|highschoolfirewood\.com\S*)/g;
  const o = { customer_name: 'Neal Barton', title: 'Mr.', trigger_model: 'PAST_CUSTOMER', last_delivered_date: '2025-11-08' };
  const texts = [['ask', draftFor(o, { identity: 'OPERATOR' })], ['anniversary ask', draftFor({ ...o, trigger_model: 'ANNIVERSARY' }, { identity: 'OPERATOR' })],
    ['follow-up', followUpDraftFor(o, { identity: 'OPERATOR' })], ['reminder', reminderDraftFor(o, { identity: 'OPERATOR' })],
    ['first-name customer', draftFor({ customer_name: 'Jordan', trigger_model: 'PAST_CUSTOMER' }, { identity: 'OPERATOR' })]];
  for (const [l, d] of texts) {
    const t = d.text || '';
    const parts = t.split('\n\n');
    const links = t.match(LINK) || [];
    ok(l + ': the website is alone on the last line, after a blank line', links.length === 1 && parts.length === 2 && parts[1] === 'highschoolfirewood.com', t);
    ok(l + ': the line above points at it', /You can order anytime on our website:$/.test(parts[0]), t);
    ok(l + ': never bunched (no lone line break), no em dash, plain quotes, under 600 characters',
      !/[^\n]\n[^\n]/.test(t) && !/—/.test(t) && !/[‘’“”]/.test(t) && t.length < 600, t);
    ok(l + ': no sign-off name at the end', !/(Lyle|Bray)\s*$/.test(parts[0]) && !/-\s*(Lyle|Bray)/.test(t), t);
  }
  ok('the greeting follows the title rule: "Hi Mr. Barton"', /^Hi Mr\. Barton, this is Lyle with High School Firewood\./.test(texts[0][1].text), texts[0][1].text);
  ok('  an unclear first name alone is the first name, never invented', /^Hi Jordan, /.test(texts[4][1].text), texts[4][1].text);
}

/* ---------------------------------------------------------------------------------- the world */
const LYLE = 'hsfo_re_lyle_token', BRAY = 'hsfo_re_bray_token';
const T = '2026-10-31', TOMORROW = '2026-11-01';
const { raw, db } = freshDb();
{
  const at = new Date().toISOString();
  ins(raw, 'operator_devices', { id: 'opd_rej', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE), active: 1, created_at: at });
  ins(raw, 'operator_devices', { id: 'opd_reb', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY), active: 1, created_at: at });
}
const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'admin-not-used', HSF_TEST_CONTROLS: '1' };
const ctx = (token, url, body) => ({
  request: new Request('https://x' + url, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
  env: ENV, params: {}, waitUntil: () => {} });
const runView = async (asOf = T, token = LYLE) => (await (await msgGet(ctx(token, '/api/operator/messages?view=reorder-texts&as_of=' + asOf))).json());
const queueRr = async (asOf = T) => (await (await msgGet(ctx(LYLE, '/api/operator/messages?type=REORDER&as_of=' + asOf))).json());
const rrQueue = async (asOf = T) => (await (await rrGet(ctx(LYLE, '/api/operator/repeat-revenue?as_of=' + asOf))).json());
const act = async (body, asOf = T, token = LYLE) => {
  const r = await rrPost(ctx(token, '/api/operator/repeat-revenue?as_of=' + asOf, body));
  return { status: r.status, data: await r.json() };
};
const phone = (n) => '(555) 019-01' + String(n).padStart(2, '0');
const pk = (n) => '55501901' + String(n).padStart(2, '0');
const sql = (q) => { const r = raw.prepare(q).get(); return r ? Object.values(r)[0] : null; };

function order(n, { name, title = 'Mr.', date, status = 'COMPLETED', paid = 29500, pkg = 'JUNIOR', street = null }) {
  const id = 'ord_re' + n + '_' + date.replace(/-/g, '');
  const created = date + 'T15:00:00.000Z';
  ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, title, phone: phone(n), address: (street || n + ' Zzre Way') + ', Cumming',
    package: pkg, service: 'STACKED', order_status: status, requested_date: date, planned_date: date,
    amount_due_cents: paid || 29500, data_mode: 'PRODUCTION', created_at: created, updated_at: created });
  if (paid) {
    ins(raw, 'revenue_entries', { id: 'rev_' + id, occurred_date: date, customer_name: name, description: 'zz', amount_cents: paid,
      received_cents: paid, status: 'RECEIVED', source_type: 'APP_DELIVERY', order_id: id, data_mode: 'PRODUCTION',
      created_at: created, updated_at: created });
  }
  return id;
}
/* 1 Mr. Holden: last season, nothing since. 2 Ms. Prewitt: last season and AGAIN this season (a Sophomore in August, burned
   through by now, so the reorder rules would ask her as ELAPSED): never on Lyle's Reorder texts. 3 Mr. Kessler: a history
   order whose only stamp is the import, nothing else. 4 Mr. Dunaway: last season. 5 Mr. Ashby: an order coming. */
order(1, { name: 'Wade Holden', date: '2025-11-10' });
order(2, { name: 'Carla Prewitt', title: 'Ms.', date: '2025-12-06' });
order(2, { name: 'Carla Prewitt', title: 'Ms.', date: '2026-08-15', pkg: 'SOPHOMORE', paid: 10900 });
{
  const id = 'ord_re3_hist';
  ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: 'Glen Kessler', title: null, phone: phone(3), address: '3 Zzre Way, Cumming',
    package: 'JUNIOR', service: 'STACKED', order_status: 'NEW', requested_date: 'Before Christmas', planned_date: null, amount_due_cents: 29500,
    data_mode: 'PRODUCTION', archived_at: '2026-08-29T00:49:59.212Z', archive_reason: 'pre-cutover history',
    created_at: '2026-08-29T00:06:34.155Z', updated_at: '2026-08-29T00:06:34.155Z' });
  ins(raw, 'raw_order_sources', { id: 'ros_re3', source_type: 'SHEET', source_key: 'zz-re-3', source_timestamp: '2026-08-29T00:06:29.921Z',
    raw_fingerprint: 'zz-re-3', imported_at: '2026-08-29T00:06:29.921Z', raw_payload_json: '{}', canonical_order_id: id });
}
order(4, { name: 'Ray Dunaway', date: '2025-12-13' });
order(5, { name: 'Tom Ashby', date: '2025-12-20' });
order(5, { name: 'Tom Ashby', date: '2026-11-07', status: 'SCHEDULED', paid: 0 });
/* 6 Ms. Hurley: ordered in October and CANCELED, no wood (audit 10/31: Laura Hullingham, the Beckers, Harrison Clellingham were
   missing). 7 Mr. Whitlock: texted 10/27, never answered in the app; he said "no thanks" on his phone. */
order(6, { name: 'Laura Hurley', title: 'Ms.', date: '2026-10-24', status: 'CANCELED', paid: 0 });
order(7, { name: 'Dale Whitlock', date: '2025-11-29' });

console.log('\n== (b) the Reorder texts view ==');
const v0 = await runView();
const names0 = v0.items.map((i) => i.display_name);
ok('Lyle\'s Reorder texts list last season\'s customers he can text now', names0.includes('Wade Holden') && names0.includes('Ray Dunaway'), names0);
ok('  a history customer whose only date is the import is among them (the import is not "this season")', names0.includes('Glen Kessler'), names0);
const all0 = v0.items.concat(v0.rest).map((i) => i.display_name);
ok('NEVER a customer who ordered this season, even one the reorder rules would ask again (Ms. Prewitt, ELAPSED)', !all0.includes('Carla Prewitt'), all0);
const q0 = await queueRr();
const prewittQ = (q0.items || []).concat(q0.reorders_rest || []).find((i) => i.customer_name === 'Carla Prewitt');
ok('  (Customer messages still carries her, as release T allows, marked ordered this season)', !!prewittQ && prewittQ.ordered_this_season === true, prewittQ);
eq('  and the view counts who it left out', v0.left_out.ordered_this_season >= 1, true);
ok('never a customer with an order coming (Mr. Ashby)', !all0.includes('Tom Ashby'), all0);
const holden = v0.items.find((i) => i.display_name === 'Wade Holden');
ok('each row: the greeting name, the number, when they last ordered and what', !!holden && holden.customer === 'Mr. Holden' &&
  holden.phone === phone(1) && holden.last_order_date === '2025-11-10' && holden.last_package_words === 'Junior', holden);
ok('  the same key and words as Customer messages', !!holden && (q0.items || []).some((i) => i.key === holden.key && i.draft === holden.draft), holden && holden.key);
ok('  ready to send: words with the link alone on the last line, ANNIVERSARY timing (11/10 is within 14 days)', !!holden &&
  /^Hi Mr\. Holden, this is Lyle with High School Firewood\. You ordered firewood from us around this time before/.test(holden.draft) &&
  /\n\nhighschoolfirewood\.com$/.test(holden.draft) && holden.trigger_model === 'ANNIVERSARY', holden && holden.draft);
const kessler = v0.items.find((i) => i.display_name === 'Glen Kessler');
eq('  a history row with no real date says so (no invented date), package Junior', [kessler && kessler.last_order_date, kessler && kessler.last_package_words], [null, 'Junior']);
const bray0 = await runView(T, BRAY);
eq('Bray reads the same list', bray0.items.map((i) => i.key), v0.items.map((i) => i.key));

console.log('\n== (d) NOT NOW, I SENT IT, DOESN\'T WANT MORE ==');
const dueBefore = (await reordersDue(db, T)).length;
const nn = await act({ id: holden.reorder_id, action: 'NOT_NOW' });
ok('NOT NOW is recorded and sends nothing', nn.status === 200 && nn.data.not_now === true && Number(sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key LIKE 'repeat:%'`)) === 0, nn);
eq('  the mark names the day', sql(`SELECT blocker FROM reorder_opportunities WHERE id = '${holden.reorder_id}'`), notNowMark(T));
const v1 = await runView();
ok('  Mr. Holden is out of today\'s Reorder texts', !v1.items.concat(v1.rest).some((i) => i.key === holden.key), v1.items.map((i) => i.display_name));
ok('  and out of Customer messages today', !((await queueRr()).items || []).some((i) => i.key === holden.key));
eq('  and out of the TODAY count and the evening reminder', (await reordersDue(db, T)).length, dueBefore - 1);
eq('  a second NOT NOW says so and changes nothing', (await act({ id: holden.reorder_id, action: 'NOT_NOW' })).data.already, true);
const v2 = await runView(TOMORROW);
ok('  tomorrow he is back by himself', v2.items.concat(v2.rest).some((i) => i.key === holden.key), v2.items.map((i) => i.display_name));
eq('  the state never changed', sql(`SELECT state FROM reorder_opportunities WHERE id = '${holden.reorder_id}'`), 'ELIGIBLE');

/* I SENT IT from the run: APPROVE (sending is the approval) then SENT with the words on the screen. */
const ap = await act({ id: kessler.reorder_id, action: 'APPROVE' });
const sent = await act({ id: kessler.reorder_id, action: 'SENT', text: kessler.draft });
ok('I SENT IT records the text once, with the words Lyle sent', ap.status === 200 && sent.status === 200 && sent.data.sent === true &&
  sql(`SELECT body_text FROM communication_events WHERE idempotency_key = 'repeat:${kessler.reorder_id}'`) === kessler.draft, sent);
const v3 = await runView();
ok('  and Mr. Kessler leaves the list for both owners', !v3.items.concat(v3.rest).some((i) => i.key === kessler.key) &&
  !(await runView(T, BRAY)).items.some((i) => i.key === kessler.key));
eq('  NOT NOW on a row with nothing due is refused', (await act({ id: kessler.reorder_id, action: 'NOT_NOW' })).status, 400);

const dunaway = v0.items.find((i) => i.display_name === 'Ray Dunaway');
const no = await act({ id: dunaway.reorder_id, action: 'NOT_THIS_YEAR', reason: 'Does not want more (Lyle, Reorder texts)' });
ok('DOESN\'T WANT MORE takes him off for the season, nothing sent', no.status === 200 && no.data.skipped === true &&
  sql(`SELECT state FROM reorder_opportunities WHERE id = '${dunaway.reorder_id}'`) === 'SKIPPED');
ok('  gone today and tomorrow', !(await runView()).items.some((i) => i.key === dunaway.key) && !(await runView(TOMORROW)).items.concat((await runView(TOMORROW)).rest).some((i) => i.key === dunaway.key));
ok('  with the reason on the record', /Does not want more/.test(sql(`SELECT after_json FROM audit_log WHERE entity_id = '${dunaway.reorder_id}' AND action = 'REORDER_SKIPPED'`) || ''));
eq('the repeat-revenue view agrees (NOT NOW counted apart, not as texted)', (await rrQueue(TOMORROW)).not_asked.NOT_NOW_TODAY || 0, 0);

console.log('\n== (f) a canceled order this season, and the answers nobody recorded ==');
const hurley = v0.items.concat(v0.rest).find((i) => i.display_name === 'Laura Hurley');
ok('a customer whose only order this season was CANCELED is on Reorder texts (she got no wood)', !!hurley && hurley.canceled_this_season === true, v0.left_out);
ok('  with words that are true for her: no "a little while", no "around this time before"', !!hurley &&
  /^Hi Ms\. Hurley, this is Lyle with High School Firewood\. I saw your firewood order with us this season didn't go through\./.test(hurley.draft) &&
  !/little while|around this time/.test(hurley.draft) && /\n\nhighschoolfirewood\.com$/.test(hurley.draft), hurley && hurley.draft);
ok('  and her canceled order is not an anniversary', !!hurley && hurley.trigger_model === 'PAST_CUSTOMER', hurley && hurley.trigger_model);
const whit = v0.items.find((i) => i.display_name === 'Dale Whitlock');
await act({ id: whit.reorder_id, action: 'APPROVE' });
raw.prepare(`UPDATE reorder_opportunities SET state = 'SENT_MANUALLY', sent_at = '2026-10-27T16:00:00.000Z', sent_by = 'OPERATOR' WHERE id = ?`).run(whit.reorder_id);
raw.prepare(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at, idempotency_key)
  VALUES ('com_re_whit', NULL, 'REORDER_ASK_SENT', 'SMS', 'zz', 'OPERATOR', 'OPERATOR', 'SENT', '2026-10-27T16:00:00.000Z', '2026-10-27T16:00:00.000Z', ?)`).run('repeat:' + whit.reorder_id);
const va = await runView();
const wAns = (va.answers || []).find((w) => w.id === whit.reorder_id);
ok('a customer texted with no answer recorded is on the answers list, with his name and number', !!wAns && wAns.display_name === 'Dale Whitlock' && wAns.phone === phone(7), va.answers);
eq('  with his next follow-up (a week after 10/27, at a good time)', wAns && wAns.next_follow_up && wAns.next_follow_up.words, 'Tuesday, Nov 3, 5 to 7 PM');
ok('  and nothing to send him today (4 days after the text)', !va.items.concat(va.rest).some((i) => i.reorder_id === whit.reorder_id));
const said = await act({ id: whit.reorder_id, action: 'REPLY', answer: 'NOT_NOW', text: '' });
ok('DOESN\'T WANT MORE on the answers list records it', said.status === 200 && said.data.response === 'NOT_NOW' &&
  sql(`SELECT state || '|' || response FROM reorder_opportunities WHERE id = '${whit.reorder_id}'`) === 'SKIPPED|NOT_NOW', said);
for (const d of [T, '2026-11-10', '2026-11-20', '2026-12-15']) {
  const vv = await runView(d);
  const q = await queueRr(d);
  ok('  ' + d + ': he never comes back this season (no ask, no follow-up, not on the answers list, not in Customer messages)',
    !vv.items.concat(vv.rest).some((i) => i.reorder_id === whit.reorder_id) && !(vv.answers || []).some((w) => w.id === whit.reorder_id) &&
    !(q.items || []).concat(q.reorders_rest || []).some((i) => i.reorder_id === whit.reorder_id));
}
for (const d of ['2026-11-10', '2026-12-15']) {
  const vv = await runView(d);
  ok('  ' + d + ': Mr. Dunaway (Doesn\'t want more before any text) never comes back either', !vv.items.concat(vv.rest).some((i) => i.key === dunaway.key));
}
console.log('\n== (g) one follow-up a week until they answer (owner 2026-10-31) ==');
{
  /* Mr. Kessler was texted on 10/31 (above). The record carries the real clock; it is placed on its day. */
  raw.prepare(`UPDATE communication_events SET occurred_at = '2026-10-31T16:00:00.000Z' WHERE idempotency_key = ?`).run('repeat:' + kessler.reorder_id);
  raw.prepare(`UPDATE reorder_opportunities SET sent_at = '2026-10-31T16:00:00.000Z' WHERE id = ?`).run(kessler.reorder_id);
  const has = (v) => v.items.concat(v.rest).find((i) => i.reorder_id === kessler.reorder_id) || null;
  for (const d of ['2026-11-01', '2026-11-04', '2026-11-06']) ok('  ' + d + ': nothing inside the week', !has(await runView(d)));
  const f1 = has(await runView('2026-11-07'));
  ok('Saturday 11/7 (seven days, the best time): follow-up 1, the follow-up words, the good time said', !!f1 && f1.type === 'REORDER_FOLLOW_UP' &&
    f1.follow_up_number === 1 && f1.key === 'REORDER_FOLLOW_UP:' + kessler.reorder_id && f1.best_words === 'Saturday, Nov 7, 9 to 11 AM' &&
    /Just following up on my earlier text/.test(f1.draft) && /\n\nhighschoolfirewood\.com$/.test(f1.draft), f1);
  const s1 = await act({ id: kessler.reorder_id, action: 'FOLLOW_UP_SENT', text: f1.draft }, '2026-11-07');
  ok('  I sent it records follow-up 1', s1.status === 200 && s1.data.follow_up_sent === true && s1.data.number === 1, s1);
  raw.prepare(`UPDATE communication_events SET occurred_at = '2026-11-07T15:00:00.000Z' WHERE idempotency_key = ?`).run('repeat:' + kessler.reorder_id + ':follow-up');
  const s1b = await act({ id: kessler.reorder_id, action: 'FOLLOW_UP_SENT', text: f1.draft }, '2026-11-07');
  ok('  a second tap records nothing', s1b.status === 200 && s1b.data.already === true &&
    Number(sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key LIKE 'repeat:${kessler.reorder_id}%'`)) === 2, s1b);
  for (const d of ['2026-11-08', '2026-11-13']) ok('  ' + d + ': nothing inside the week', !has(await runView(d)));
  const f2 = has(await runView('2026-11-14'));
  ok('Saturday 11/14: follow-up 2, the friendly reminder words, its own key', !!f2 && f2.follow_up_number === 2 &&
    f2.key === 'REORDER_FOLLOW_UP:' + kessler.reorder_id + ':2' && /Just a friendly reminder/.test(f2.draft), f2);
  const nn = await act({ id: kessler.reorder_id, action: 'NOT_NOW' }, '2026-11-14');
  ok('  Not now on a follow-up: recorded, nothing sent', nn.status === 200 && nn.data.not_now === true);
  ok('  gone for 11/14, and not back on Sunday or Monday', !has(await runView('2026-11-14')) && !has(await runView('2026-11-15')) && !has(await runView('2026-11-16')));
  const f2b = has(await runView('2026-11-17'));
  ok('  back at the next good time, Tuesday 11/17 5 to 7 PM, still follow-up 2', !!f2b && f2b.follow_up_number === 2 && f2b.best_words === 'Tuesday, Nov 17, 5 to 7 PM', f2b);
  const early = await act({ id: kessler.reorder_id, action: 'FOLLOW_UP_SENT' }, '2026-11-12');
  ok('  never two reorder texts inside 7 days: a tap before the week is up records nothing', early.data.already === true &&
    Number(sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key LIKE 'repeat:${kessler.reorder_id}%'`)) === 2, early);
  await act({ id: kessler.reorder_id, action: 'REPLY', answer: 'NOT_NOW', text: 'no thanks' }, '2026-11-17');
  for (const d of ['2026-11-21', '2026-12-19']) ok('  "no thanks" ends them: nothing on ' + d, !has(await runView(d)));
}
ok('the screen carries when to send', /^Best times: Saturday 9 to 11 AM, or Tuesday and Thursday 5 to 7 PM\.$/.test((va.timing || {}).best || ''), va.timing);

console.log('\n== (e) the Operator client ==');
{
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('the build says 5.0H.162.0 (order-photos-1 and rc-1103 follow), driver-scorecard-1, lyle-texts-1, new-order-push-1, senior-3-1', /OPERATOR_BUILD = 'Operator 5\.0H\.162\.0'/.test(op));
  ok('TODAY has a Reorder texts path, read from ?view=reorder-texts', /id: 'reorder', title: 'Reorder texts'/.test(op) && /\/operator\/messages\?view=reorder-texts/.test(op));
  ok('  REORDERS_DUE is that path, not a card in Other things as well', /REORDERS_DUE: 'reorder'/.test(op));
  ok('  the reorder page shows the last order date, never the package (owner 10/31)', /function rrLastWords/.test(op) &&
    !/last_package_words\) bits\.push/.test(op.slice(op.indexOf('function rrLastWords'), op.indexOf('function rrLastWords') + 900)));
  ok('  one customer per page: Text <them>, Copy text, Not now, Doesn\'t want more, Asked us to stop texting',
    /data-act="run-text" id="rrText">Text /.test(op) && /data-act="run-rr-notnow">Not now/.test(op) &&
    /data-act="run-rr-nomore">Doesn\\u2019t want more/.test(op) && /data-act="run-rr-stop">Asked us to stop texting/.test(op));
  ok('  I sent it approves first when nobody has, then records the text', /it\.type === 'REORDER' && it\.reorder_state === 'ELIGIBLE'\s*\n\s*\? api\('\/operator\/repeat-revenue', \{ method: 'POST', body: \{ id: it\.reorder_id, action: 'APPROVE' \} \}\)/.test(op));
  ok('  KEEP GOING after today\'s batch, and Customer messages opens the same run', /data-act="run-rr-more"/.test(op) && /data-act="msgq-rr-run"/.test(op));
  ok('  quiet hours hold the Text button on this path too', /\(r\.kind === 'follow' \|\| r\.kind === 'reorder'\) && msgqQuietNow\(it\)/.test(op));
  const css = readFileSync(join(ROOT, 'operator/operator.css'), 'utf8');
  ok('no px font size added (large text keeps working)', !/font-size:\s*\d+px/.test(css));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
if (failures) process.exit(1);
