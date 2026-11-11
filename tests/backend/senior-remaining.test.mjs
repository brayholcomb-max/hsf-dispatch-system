/* WHAT IS LEFT OF A SENIOR, TOLD THE DAY AFTER EACH DELIVERY (senior-remaining-1, owner 2026-11-03).
 *
 * A Senior is ~3.1 Juniors held for the customer through the season. 24 hours after each Senior delivery (moved into the
 * customer sending hours) Lyle is handed a text that says what is LEFT, as an amount, and that it is held through
 * March 31, 2027. Nothing once nothing is left.
 *
 * Against the real schema in memory, calling the real modules and handlers, with pinned clocks:
 *
 *   1. THE WORDS      the amount words at each boundary; delivery 1 with 2.1 J left, a later one with 1.1 J, a small one
 *                     with 0.5 J; nothing at 0.1 J; never "barn", plain ASCII, a blank line between paragraphs
 *   2. WHEN           delivered + 24 h; before 8:00 AM it waits for 8:00, after 8:30 PM for 8:00 the next day (the repo's
 *                     sending hours, quiet-hours.mjs); not before
 *   3. THE FLOW       Senior delivery 1 done -> due 24 h later on Customer messages (and TODAY), I SENT IT records ONE
 *                     SENIOR_REMAINING_SENT, never due twice; delivery 2 -> "latest", one more Junior's worth; delivery 3
 *                     -> nothing; an undone delivery or a cancelled Senior owes nothing; a newer delivery supersedes an
 *                     unsent older text; a smaller delivery leaves more
 *   5. OFF (OWNER 11/9: "we don't need to text the senior people and let them know about how much is left"): the rule
 *                     above is kept as seniorRemainingWouldOwe, but nothing drafts, queues, counts or offers the text:
 *                     seniorRemainingTexts answers nothing, Customer messages has no row, messages?type=SENIOR_REMAINING
 *                     is empty, TODAY has no SENIOR_REMAINING_TEXT card. The Senior's own bookkeeping (TODAY's
 *                     SENIOR_LOADS_LEFT card) stays.
 *
 *   node tests/backend/senior-remaining.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { ensureSeniorLoads } from '../../functions/_lib/senior-loads.mjs';
import { seniorRemainingText, remainingWords, seniorRemainingDueAt, seniorRemainingTexts, seniorRemainingWouldOwe,
  SENIOR_SEASON_END, SENIOR_REMAINING_SENT, SENIOR_REMAINING_TEXT_ON } from '../../functions/_lib/senior-remaining.mjs';
import { onRequestGet as messagesGet } from '../../functions/api/operator/messages.js';
import { messageQueue } from '../../functions/_lib/message-queue.mjs';
import { ownerOf } from '../../functions/_lib/task-ownership.mjs';
import { onRequestPost as duePost } from '../../functions/api/operator/messages-due.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 900) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ status: 201 });
process.on('exit', () => { globalThis.fetch = realFetch; });

const H = 3600 * 1000;
const TS = '2026-11-01T12:00:00.000Z';
const ENV = { HSF_TEST_CONTROLS: '1', HSF_OPERATOR_TOKEN: 't' };

/* ============================================================================ 1. THE WORDS */
console.log('\n== 1. the words ==');
{
  eq('amount words at the boundaries', [2.1, 1.75, 1.74, 1.25, 1.24, 0.75, 0.74, 0.5, 0.25, 0.24, 0.1, 0].map(remainingWords), [
    'about two more Juniors\' worth', 'about two more Juniors\' worth', 'about a Junior and a half', 'about a Junior and a half',
    'about one more Junior\'s worth', 'about one more Junior\'s worth', 'a little less than a Junior\'s worth',
    'a little less than a Junior\'s worth', 'a little less than a Junior\'s worth', null, null, null]);
  const first = seniorRemainingText({ greeting: 'Mr. Ginsworth', first: true, remainingJe: 2.1 });
  eq('delivery 1, 2.1 Juniors left: the owner\'s wording', first,
    'Hi Mr. Ginsworth, thank you again for choosing our Senior package! Your first delivery is done.\n\n' +
    'The rest of your firewood, about two more Juniors\' worth, is stored for you and available through March 31, 2027. ' +
    'Just text us whenever you\'d like more. We can bring up to one Junior at a time, or a smaller load if that\'s all you need.\n\n' +
    'Thanks again for choosing High School Firewood!');
  const later = seniorRemainingText({ greeting: 'Mr. Ginsworth', first: false, remainingJe: 1.1 });
  eq('a later delivery, 1.1 Juniors left', later,
    'Hi Mr. Ginsworth, thank you again for choosing our Senior package! Your latest delivery is done.\n\n' +
    'The rest of your firewood, about one more Junior\'s worth, is stored for you and available through March 31, 2027. ' +
    'Just text us whenever you\'d like more. We can bring up to one Junior at a time, or a smaller load if that\'s all you need.\n\n' +
    'Thanks again for choosing High School Firewood!');
  const small = seniorRemainingText({ greeting: 'Mr. Ginsworth', first: false, remainingJe: 0.5 });
  ok('a small amount, 0.5 Juniors left: "a little less than a Junior\'s worth"', /The rest of your firewood, a little less than a Junior's worth, is stored/.test(small), small);
  eq('nothing left (0.1 after three Juniors): no text', seniorRemainingText({ greeting: 'Mr. Ginsworth', first: false, remainingJe: 0.1 }), null);
  eq('no usable greeting: no text', seniorRemainingText({ greeting: null, first: true, remainingJe: 2.1 }), null);
  for (const [k, t] of [['first', first], ['later', later], ['small', small]]) {
    ok(k + ': plain ASCII, never "barn", no em dash, three paragraphs', /^[\x20-\x7e\n]*$/.test(t) && !/barn/i.test(t) && t.split('\n\n').length === 3 && !/\n{3,}/.test(t), t);
  }
  eq('the season end is one constant', SENIOR_SEASON_END, '2027-03-31');
}

/* ============================================================================ 2. WHEN */
console.log('\n== 2. when it is due ==');
{
  /* Saturday 2026-11-07, EST (UTC-5). */
  eq('3:00 PM Saturday -> 3:00 PM Sunday', seniorRemainingDueAt(Date.parse('2026-11-07T20:00:00.000Z')), '2026-11-08T20:00:00.000Z');
  eq('8:30 PM Saturday -> 8:30 PM Sunday (the last minute allowed)', seniorRemainingDueAt(Date.parse('2026-11-08T01:30:00.000Z')), '2026-11-09T01:30:00.000Z');
  eq('9:00 PM Saturday -> Monday 8:00 AM (Sunday 9 PM is past 8:30 PM)', seniorRemainingDueAt(Date.parse('2026-11-08T02:00:00.000Z')), '2026-11-09T13:00:00.000Z');
  eq('11:50 PM Saturday -> Monday 8:00 AM', seniorRemainingDueAt(Date.parse('2026-11-08T04:50:00.000Z')), '2026-11-09T13:00:00.000Z');
  eq('6:30 AM Saturday -> Sunday 8:00 AM (Sunday 6:30 AM is before 8:00)', seniorRemainingDueAt(Date.parse('2026-11-07T11:30:00.000Z')), '2026-11-08T13:00:00.000Z');
  eq('8:00 AM Saturday -> 8:00 AM Sunday', seniorRemainingDueAt(Date.parse('2026-11-07T13:00:00.000Z')), '2026-11-08T13:00:00.000Z');
  /* Spring forward (2027-03-14): 24 elapsed hours, then the hours rule in the new offset. */
  eq('9:30 PM EST 3/13/2027 -> 8:00 AM EDT 3/15', seniorRemainingDueAt(Date.parse('2027-03-14T02:30:00.000Z')), '2027-03-15T12:00:00.000Z');
}

/* ============================================================================ 3. THE FLOW */
function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_t', rev: 1, packages_json: JSON.stringify({
    FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, better_value_bp: 8500, senior_sections: 3, recheck_tolerance_bp: 1500, active: 1, created_at: TS });
  ins(raw, 'drivers', { id: 'drv_s', display_name: 'Sam Driver', phone: '(555) 010-0222', active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  const env = { ...ENV, HSF_DB: db };
  const call = async (fn, method, path, body) => {
    const res = await fn({ request: new Request('https://x' + path, { method, headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }), env, params: {}, waitUntil: () => {} });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  let n = 0;
  const senior = async (id, name = 'Josh Ginsworth', title = 'Mr.') => {
    ins(raw, 'orders', { id, canonical_key: 'ck_' + id, customer_name: name, title, phone: '5550001111',
      address: '14530 Zzfixture Rd, Milton, GA 30004', package: 'SENIOR', service: 'STACKED', amount_due_cents: 119900,
      order_status: 'ACKNOWLEDGED', distance_state: 'LOCAL', data_mode: 'PRODUCTION', requested_date: '2026-11-07', created_at: TS, updated_at: TS });
    ins(raw, 'order_items', { id: 'itm_' + id, order_id: id, package: 'SENIOR', quantity: 1, seq: 1, created_at: TS, updated_at: TS });
    const r = await ensureSeniorLoads(db, id, { actorId: 'OPERATOR' });
    if (!r.ok) throw new Error('set up failed ' + JSON.stringify(r));
    return raw.prepare(`SELECT o.id FROM orders o JOIN raw_order_sources r ON r.canonical_order_id = o.id
      WHERE r.source_type = 'SENIOR_LOAD' AND r.source_key LIKE ? ORDER BY r.source_key`).all('senior-load:' + id + ':%').map((o) => o.id);
  };
  /* A delivery done at `at` (ISO): a route stop COMPLETE, the phone's COMPLETE event, the order COMPLETED. */
  const deliver = (orderId, at) => {
    const k = ++n, day = at.slice(0, 10);
    ins(raw, 'routes', { id: 'rte_' + k, route_date: day, driver_id: 'drv_s', status: 'APPROVED', version: 1, data_mode: 'PRODUCTION', created_at: TS, updated_at: at });
    ins(raw, 'route_stops', { id: 'stp_' + k, route_id: 'rte_' + k, order_id: orderId, stop_sequence: 1, status: 'COMPLETE', data_mode: 'PRODUCTION', created_at: TS, updated_at: at });
    ins(raw, 'completion_events', { event_id: 'ce_' + k, route_stop_id: 'stp_' + k, event_type: 'COMPLETE',
      event_payload_json: JSON.stringify({ completed_at: Date.parse(at) }), client_created_at: at, server_received_at: at });
    raw.prepare(`UPDATE orders SET order_status = 'COMPLETED', updated_at = ? WHERE id = ?`).run(at, orderId);
  };
  const due = (now) => seniorRemainingWouldOwe(db, { now: Date.parse(now) });
  const send = (orderId, text) => call(duePost, 'POST', '/api/operator/messages-due', { order_id: orderId, type: SENIOR_REMAINING_SENT, body_text: text });
  const sent = (orderId) => raw.prepare(`SELECT type FROM communication_events WHERE order_id = ? AND type = ?`).all(orderId, SENIOR_REMAINING_SENT).length;
  return { raw, db, call, senior, deliver, due, send, sent };
}

console.log('\n== 3. the flow, one Senior ==');
{
  const w = world();
  const [d2, d3] = await w.senior('ord_gib');
  /* Delivery 1: Saturday 11/7, 3:00 PM EST. */
  w.deliver('ord_gib', '2026-11-07T20:00:00.000Z');
  eq('23 hours after delivery 1: nothing yet', (await w.due('2026-11-08T19:00:00.000Z')).length, 0);
  const q0 = await messageQueue(w.db, { identity: 'OPERATOR' }, { quietHours: false, now: Date.parse('2026-11-08T19:59:00.000Z') });
  eq('  and nothing on Customer messages a minute before', (q0.items || []).filter((i) => i.type === 'SENIOR_REMAINING').length, 0);
  const r1 = await w.due('2026-11-08T20:00:00.000Z');
  eq('24 hours after: one text, for delivery 1, 2.1 Juniors left', r1.map((r) => [r.order_id, r.first, r.remaining_je]), [['ord_gib', true, 2.1]]);
  eq('  the words', r1[0] && r1[0].draft, seniorRemainingText({ greeting: 'Mr. Ginsworth', first: true, remainingJe: 2.1 }));
  const q1 = await messageQueue(w.db, { identity: 'OPERATOR' }, { quietHours: false, now: Date.parse('2026-11-08T20:00:00.000Z') });
  eq('OFF (owner 11/9): Customer messages has no Senior "what is left" row even when it would be owed',
    (q1.items || []).filter((i) => i.type === 'SENIOR_REMAINING').length, 0);
  eq('  seniorRemainingTexts (what every drafting path reads) answers nothing', (await seniorRemainingTexts(w.db, { now: Date.parse('2026-11-08T20:00:00.000Z') })).length, 0);
  eq('  the switch is off', SENIOR_REMAINING_TEXT_ON, false);
  eq('  the card is Lyle\'s', ownerOf('SENIOR_REMAINING_TEXT').owner, 'OPERATOR');

  const s1 = await w.send('ord_gib', r1[0].draft);
  eq('I SENT IT records it', [s1.status, s1.data.recorded, s1.data.type], [200, true, SENIOR_REMAINING_SENT]);
  const s2 = await w.send('ord_gib', r1[0].draft);
  eq('  a second tap changes nothing', [s2.status, s2.data.already, w.sent('ord_gib')], [200, true, 1]);
  eq('  and it is never due again', (await w.due('2026-11-12T15:00:00.000Z')).length, 0);

  /* Delivery 2 (a later Senior delivery): Saturday 11/14, 7:00 PM EST; 24 h later is 7 PM Sunday. */
  w.deliver(d2, '2026-11-15T00:00:00.000Z');
  eq('delivery 2: nothing 23 h 59 min later', (await w.due('2026-11-15T23:59:00.000Z')).length, 0);
  const r2 = await w.due('2026-11-16T00:00:00.000Z');
  eq('  24 h later: "latest", 1.1 Juniors left', r2.map((r) => [r.order_id, r.first, r.remaining_je, r.remaining_words]), [[d2, false, 1.1, 'about one more Junior\'s worth']]);
  ok('  the words say "Your latest delivery is done." and one more Junior', /Your latest delivery is done\.\n\nThe rest of your firewood, about one more Junior's worth, is stored/.test(r2[0] && r2[0].draft), r2[0] && r2[0].draft);

  /* Undone before the text went: the delivery is not COMPLETED any more. */
  w.raw.prepare(`UPDATE orders SET order_status = 'SCHEDULED' WHERE id = ?`).run(d2);
  eq('an undone delivery 2: nothing owed for it (and delivery 1 was already sent)', (await w.due('2026-11-16T15:00:00.000Z')).length, 0);
  w.raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ?`).run(d2);
  await w.send(d2, r2[0].draft);

  /* Delivery 3: 3.1 - 3 = 0.1 left. Nothing. */
  w.deliver(d3, '2026-11-21T20:00:00.000Z');
  eq('delivery 3: nothing is left, nothing is ever due', [(await w.due('2026-11-22T20:00:00.000Z')).length, (await w.due('2026-12-01T15:00:00.000Z')).length], [0, 0]);
}

console.log('\n== 4. the edges ==');
{
  const w = world();
  /* A cancelled Senior owes nothing. */
  await w.senior('ord_can', 'Carl Cancel');
  w.deliver('ord_can', '2026-11-07T20:00:00.000Z');
  ok('  (before it is cancelled the text is due)', (await w.due('2026-11-08T20:00:00.000Z')).length === 1);
  w.raw.prepare(`UPDATE orders SET order_status = 'CANCELED' WHERE id = 'ord_can'`).run();
  eq('a cancelled Senior: nothing', (await w.due('2026-11-08T20:00:00.000Z')).length, 0);
}
{
  const w = world();
  /* A newer delivery before the older text went: only the newest is owed, with what is left now. */
  const [d2] = await w.senior('ord_two', 'Tina Twice', 'Ms.');
  w.deliver('ord_two', '2026-11-07T20:00:00.000Z');
  w.deliver(d2, '2026-11-08T18:00:00.000Z');
  const r = await w.due('2026-11-09T18:00:00.000Z');
  eq('two deliveries, nothing sent: ONE text, for the newest, 1.1 left', r.map((x) => [x.order_id, x.first, x.remaining_je]), [[d2, false, 1.1]]);
  ok('  greeted Ms. Twice', /^Hi Ms\. Twice, thank you again/.test(r[0] && r[0].draft), r[0] && r[0].draft);
}
{
  const w = world();
  /* A smaller delivery (a Sophomore, a third of a Junior) leaves more. */
  const [d2] = await w.senior('ord_sm', 'Sid Small');
  w.raw.prepare(`UPDATE order_items SET package = 'SOPHOMORE' WHERE order_id = ?`).run(d2);
  w.deliver('ord_sm', '2026-11-07T20:00:00.000Z');
  await w.send('ord_sm', 'sent');
  w.deliver(d2, '2026-11-14T20:00:00.000Z');
  const r = await w.due('2026-11-15T20:00:00.000Z');
  eq('a Sophomore-size delivery 2: 3.1 - 1 - 1/3 = 1.77 left, "about two more Juniors\' worth"', r.map((x) => [x.remaining_je, x.remaining_words]), [[1.77, 'about two more Juniors\' worth']]);
}
{
  const w = world();
  /* After the season end nothing is raised. */
  await w.senior('ord_late', 'Lou Late');
  w.deliver('ord_late', '2027-04-02T16:00:00.000Z');
  eq('a delivery after ' + SENIOR_SEASON_END + ': nothing', (await w.due('2027-04-04T16:00:00.000Z')).length, 0);
}
{
  /* TODAY (the real clock): a delivery two days ago is due now whatever the hour, on Lyle's TODAY, with a way in. */
  const w = world();
  await w.senior('ord_now', 'Nate Now');
  w.deliver('ord_now', new Date(Date.now() - 48 * H).toISOString());
  const t = (await w.call(todayGet, 'GET', '/api/operator/today')).data;
  const card = (t.needs_you || []).find((n) => n.type === 'SENIOR_REMAINING_TEXT');
  ok('  (the rule would owe Mr. Now a text now)', (await seniorRemainingWouldOwe(w.db)).some((r) => r.order_id === 'ord_now' && r.due_now), null);
  eq('OFF: TODAY has no "Text Mr. Now what is left of the Senior" card', card || null, null);
  const kept = (t.needs_you || []).find((n) => n.type === 'SENIOR_LOADS_LEFT');
  ok('  the Senior\'s own bookkeeping stays: TODAY\'s SENIOR_LOADS_LEFT card (what is left, SCHEDULE NEXT)', !!kept && kept.remaining_loads === 2, kept || (t.needs_you || []).map((n) => n.type));
  const m = (await w.call(messagesGet, 'GET', '/api/operator/messages?type=SENIOR_REMAINING')).data;
  eq('  Customer messages filtered to SENIOR_REMAINING: answers, and has nothing to send', [!!m && Array.isArray(m.items), m && m.filtered_to, m && m.items && m.items.length], [true, 'SENIOR_REMAINING', 0]);
  const all = (await w.call(messagesGet, 'GET', '/api/operator/messages')).data;
  eq('  and nothing of that type anywhere on Customer messages', [!!all && Array.isArray(all.items), ((all && all.items) || []).filter((i) => i.type === 'SENIOR_REMAINING').length], [true, 0]);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
