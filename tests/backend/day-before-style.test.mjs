/* THE DAY-BEFORE TEXT IN LYLE'S STYLE (day-before-style-1, owner 2026-10-16).
 *
 * Lyle: "hi Mr. Ashcroft this is {sender} with High School Firewood very much looking forward to making your delivery
 * tomorrow for three juniors which will be a total of $900. Your driver will be Jed and Jed will text you tomorrow with
 * an updated ETA once he leaves with your order... This tells them what they're getting and it tells them again
 * what they owe." Bray: make it sound better and keep it that way.
 *
 * Against the real schema in memory and the real modules and handlers, no server:
 *   1. the words, exactly: one Junior; 3 Juniors; a Junior and a Sophomore with a $35 fee (the total includes it);
 *      custom 30 pieces; Fill My Space; a title that is not obvious (first name); Bray as the sender
 *   2. the total is the DRIVER'S figure (the stop's frozen amount), never a $0 split visit's
 *   3. a two-trip order (two orders naming each other, one at $0) is ONE text with the single total, and recording it
 *      records both trips with the window in the words; a half that cannot be told with its partner is held for a person
 *   4. every draft passes the copy guards and its window reads back as exactly one
 *
 *   node tests/backend/day-before-style.test.mjs
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday } from '../../functions/_lib/business-date.mjs';
import { dayBeforeDeliveryDate, dayBeforeWhat } from '../../functions/_lib/day-before.mjs';
import { customerMessagesDue } from '../../functions/_lib/messages.mjs';
import { parseSentWindow } from '../../functions/_lib/sent-window.mjs';
import { arePartners, mentionedOrderIds } from '../../functions/_lib/split-trips.mjs';

const messagesDueApi = await import('../../functions/api/operator/messages-due.js');
const messagesApi = await import('../../functions/api/operator/messages.js');

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
/* pay-wood-1 (owner 2026-10-25): a text that says what they pay says we prefer cash (cash-first-1, 2026-10-27), on its own line before the final
   thanks. The owner's wording checks below compare the words around it (noZ); zelle-check.test.mjs holds the line itself. */
/* cash-first-1 (owner 2026-10-27): the payment line every confirmation and day-before text carries is cash first. */
const ZELLE_LINE_T = 'We prefer cash, paid to your driver once it\'s delivered.';
const noZ = (t) => typeof t === 'string' ? t.split('\n\n' + ZELLE_LINE_T + '\n\n').join(' ').split('\n\n' + ZELLE_LINE_T).join('') : t;
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(noZ(a)) === JSON.stringify(noZ(b)), { expected: b });

const TODAY = businessToday();
const TOMORROW = dayBeforeDeliveryDate(TODAY);
const NOW = new Date().toISOString();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOKENS = { OPERATOR: 'hsfo_test_lyle', BRAY: 'hsfo_test_bray' };
const LINE = 'This could change, and we\'ll let you know if it does.';
/* Copy guards every customer text is held to (customer-copy-integrity.test.mjs, acknowledgment rules). */
const NEVER = [/—/, /–/, /\bstack(ed|ing)?\b/i, /\bdump(ed|ing)?\b/i, /\bstars?\b/i, /\breview\b/i, /\bvenmo|zelle|cash\b/i, /\$0\b/];

function world() {
  const { raw, db } = freshDb();
  for (const [identity, token] of Object.entries(TOKENS)) {
    ins(raw, 'operator_devices', { id: 'dev_' + identity, identity, device_token_hash: sha(token), active: 1, created_at: NOW });
  }
  ins(raw, 'drivers', { id: 'drv_t', display_name: 'Tobin Test', active: 1, training_status: 'READY', created_at: NOW });
  ins(raw, 'drivers', { id: 'drv_l', display_name: 'Lowell Test', active: 1, training_status: 'READY', created_at: NOW });
  ins(raw, 'routes', { id: 'rte_t', route_date: TOMORROW, driver_id: 'drv_t', status: 'APPROVED', version: 1, approved_at: NOW, created_at: NOW, updated_at: NOW });
  ins(raw, 'routes', { id: 'rte_l', route_date: TOMORROW, driver_id: 'drv_l', status: 'APPROVED', version: 1, approved_at: NOW, created_at: NOW, updated_at: NOW });
  return { raw, db };
}
let seq = 0;
function order(raw, o) {
  const id = o.id || 'ord_t' + (++seq);
  ins(raw, 'orders', { id, customer_name: o.name, title: o.title === undefined ? null : o.title,
    phone: o.phone || '404-555-01' + String(10 + (seq % 80)).padStart(2, '0'), address: seq + ' Zz Test Rd',
    package: o.package || 'JUNIOR', custom_pieces: o.custom_pieces || null, service: 'STACKED', order_status: 'SCHEDULED',
    requested_date: TOMORROW, planned_date: TOMORROW, canonical_key: 'k_' + id, data_mode: 'PRODUCTION', pre_cutover: 0,
    amount_due_cents: o.amount === undefined ? 29500 : o.amount,
    amount_override_cents: o.override === undefined ? null : o.override, amount_override_reason: o.reason || null,
    distance_state: o.distance_state || null, distance_fee_cents: o.fee || null, fill_mode: o.fill || null,
    time_commitment: o.commitment || null, notes: o.notes || null,
    revision: 1, created_at: NOW, updated_at: NOW });
  (o.items || []).forEach((it, i) => ins(raw, 'order_items', { id: 'itm_' + id + '_' + i, order_id: id, package: it.package,
    quantity: it.quantity || 1, custom_pieces: it.custom_pieces || null, seq: i + 1, created_at: NOW, updated_at: NOW }));
  return id;
}
function stop(raw, { id, route = 'rte_t', order: o, n = 1, arrival = 600, finalized = null }) {
  ins(raw, 'route_stops', { id, route_id: route, order_id: o, stop_sequence: n, status: 'PENDING', planned_arrival_min: arrival,
    planned_departure_min: arrival + 30, finalized_amount_cents: finalized, created_at: NOW, updated_at: NOW });
}
async function call(mod, method, db, { path = '/', who = 'OPERATOR', body } = {}) {
  const res = await mod['onRequest' + method]({
    request: new Request('https://x/api/operator' + path, { method: method.toUpperCase(),
      headers: { Authorization: 'Bearer ' + TOKENS[who], 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin-secret' }, params: {}, waitUntil: () => {}
  });
  const j = await res.json();
  return { status: res.status, data: j.data || j, raw: j };
}
const firsts = async (db, who = 'OPERATOR') =>
  (await customerMessagesDue(db, { identity: who }, { today: TODAY })).filter((m) => m.kind === 'DAY_BEFORE');
const cardFor = (cards, id) => cards.find((c) => c.order_id === id) || null;
function guarded(label, text) {
  ok(label + ': drafted', typeof text === 'string' && text.length > 0, text);
  if (typeof text !== 'string') return;
  for (const re of NEVER) ok(label + ': never ' + re.source, !re.test(noZ(text)), text);
  ok(label + ': says we prefer cash (cash-first-1, 2026-10-27), on its own line, before the thanks', text.endsWith('\n\n' + ZELLE_LINE_T + '\n\nThank you!'), text);
  const w = parseSentWindow(text);
  ok(label + ': exactly one window the send can read back', !!w && !w.ambiguous, w);
  ok(label + ': ends with the change line and the thanks', noZ(text).endsWith(LINE + ' Thank you!'), text);
}

console.log('\n== 1. the words, exactly ==');
{
  const { raw, db } = world();
  /* Times inside the customer's own window: 8 AM to 2 PM, promised whole (promiseWindow, six hours or less). */
  const W = '8:00am-2:00pm';
  const one = order(raw, { name: 'Silas Willingham', items: [{ package: 'JUNIOR' }], commitment: W });
  const three = order(raw, { name: 'Silas Willingham', phone: '404-555-0177', amount: 88500, items: [{ package: 'JUNIOR', quantity: 3 }], commitment: W });
  const fee = order(raw, { name: 'Mary Lyllingham', amount: 49000, distance_state: 'FEE_ACCEPTED', fee: 3500,
    items: [{ package: 'JUNIOR' }, { package: 'SOPHOMORE' }], commitment: W });
  const custom = order(raw, { name: 'Silas Willingham', phone: '404-555-0178', package: 'CUSTOM', custom_pieces: 30, amount: 9000,
    items: [{ package: 'CUSTOM', custom_pieces: 30 }], commitment: W });
  const fill = order(raw, { name: 'Silas Willingham', phone: '404-555-0179', package: 'CUSTOM', custom_pieces: 220, amount: 60000, fill: 'FILL_SPACE',
    items: [{ package: 'CUSTOM', custom_pieces: 220 }], commitment: W });
  const pat = order(raw, { name: 'Pat Smith', amount: 88500, items: [{ package: 'JUNIOR', quantity: 3 }], commitment: W });
  stop(raw, { id: 'stp_one', order: one, n: 1, arrival: 540 });
  stop(raw, { id: 'stp_three', order: three, n: 2, arrival: 600 });
  stop(raw, { id: 'stp_fee', order: fee, n: 3, arrival: 660 });
  stop(raw, { id: 'stp_custom', route: 'rte_l', order: custom, n: 1, arrival: 540 });
  stop(raw, { id: 'stp_fill', route: 'rte_l', order: fill, n: 2, arrival: 600 });
  stop(raw, { id: 'stp_pat', route: 'rte_l', order: pat, n: 3, arrival: 660 });
  const cards = await firsts(db);
  const say = (id) => (cardFor(cards, id) || {}).suggested_text || null;
  const HI = 'Hi Mr. Willingham, this is Lyle with High School Firewood. ';
  const TOBIN = 'Tobin will be your driver, arriving between 8:00 AM and 2:00 PM, and he\'ll text you an updated arrival time when he leaves with your order. ';
  const LOWELL = TOBIN.replace('Tobin', 'Lowell');
  eq('one Junior', say(one), HI + 'We\'re looking forward to delivering your Junior tomorrow, for a total of $295. ' + TOBIN + LINE + ' Thank you!');
  eq('3 Juniors (the owner\'s example)', say(three), HI + 'We\'re looking forward to delivering your 3 Juniors tomorrow, for a total of $885. ' + TOBIN + LINE + ' Thank you!');
  eq('a Junior and a Sophomore with an accepted $35 fee: the total includes the fee', say(fee),
    'Hi Ms. Lyllingham, this is Lyle with High School Firewood. We\'re looking forward to delivering your Junior and Sophomore tomorrow, for a total of $525. ' + TOBIN + LINE + ' Thank you!');
  eq('  and the card carries the same figure', (cardFor(cards, fee) || {}).total_cents, 52500);
  eq('custom 30 pieces', say(custom), HI + 'We\'re looking forward to delivering your 30 pieces of firewood tomorrow, for a total of $90. ' + LOWELL + LINE + ' Thank you!');
  eq('Fill My Space: "filling your space" and no total (what fits is counted at the door)', say(fill),
    HI + 'We\'re looking forward to filling your space tomorrow. ' + LOWELL + LINE + ' Thank you!');
  eq('  its card says Fill My Space and carries no total', [(cardFor(cards, fill) || {}).package_words, (cardFor(cards, fill) || {}).total_cents], ['Fill My Space', null]);
  eq('a title that is not obvious: the first name', say(pat),
    'Hi Pat, this is Lyle with High School Firewood. We\'re looking forward to delivering your 3 Juniors tomorrow, for a total of $885. ' + LOWELL + LINE + ' Thank you!');
  for (const [l, id] of [['one Junior', one], ['3 Juniors', three], ['fee', fee], ['custom', custom], ['fill', fill], ['first name', pat]]) guarded(l, say(id));

  const bray = await firsts(db, 'BRAY');
  eq('Bray as the sender: the same text, signed Bray', (cardFor(bray, three) || {}).suggested_text, say(three).replace('this is Lyle with', 'this is Bray with'));
  const company = await firsts(db, 'ADMIN');
  ok('the admin secret is the company, never a guessed person', /^Hi Mr\. Willingham, this is High School Firewood\. We're looking forward/.test((cardFor(company, three) || {}).suggested_text || ''),
     (cardFor(company, three) || {}).suggested_text);

  /* The shared queue shows the same words for each card. */
  const q = (await call(messagesApi, 'Get', db, { path: '/messages' })).data;
  const row = (q.items || []).find((i) => i.order_id === three && i.type === 'DAY_BEFORE');
  eq('the shared message queue carries the same draft', row && row.draft, say(three));
}

console.log('\n== 2. the total is the figure the driver collects ==');
{
  const { raw, db } = world();
  /* The order says $295 of wood + a $35 accepted fee; the stop was frozen at $330 when the fee was accepted. */
  const a = order(raw, { name: 'Silas Willingham', distance_state: 'FEE_ACCEPTED', fee: 3500, items: [{ package: 'JUNIOR' }] });
  stop(raw, { id: 'stp_a', order: a, finalized: 33000 });
  /* A person's total wins over the priced wood. */
  const b = order(raw, { name: 'Mary Lyllingham', amount: 29500, override: 27500, reason: 'Repeat customer price', items: [{ package: 'JUNIOR' }] });
  stop(raw, { id: 'stp_b', order: b, n: 2, arrival: 700 });
  /* The driver's frozen figure is what the text says, even if the order row disagrees. */
  const c = order(raw, { name: 'Silas Willingham', phone: '404-555-0190', amount: 29500, items: [{ package: 'JUNIOR' }] });
  stop(raw, { id: 'stp_c', order: c, n: 3, arrival: 800, finalized: 31000 });
  /* A make-good is never "a total of $0". */
  const d = order(raw, { name: 'Silas Willingham', phone: '404-555-0191', amount: 29500, override: 0, reason: 'Complimentary make-up delivery. No charge.', items: [{ package: 'JUNIOR' }] });
  stop(raw, { id: 'stp_d', order: d, n: 4, arrival: 900 });
  const cards = await firsts(db);
  ok('fee accepted, stop frozen with it: $330', /for a total of \$330\./.test((cardFor(cards, a) || {}).suggested_text || ''), cardFor(cards, a));
  ok('a person\'s total: $275', /for a total of \$275\./.test((cardFor(cards, b) || {}).suggested_text || ''), cardFor(cards, b));
  ok('the stop\'s frozen figure wins: $310', /for a total of \$310\./.test((cardFor(cards, c) || {}).suggested_text || ''), cardFor(cards, c));
  const free = (cardFor(cards, d) || {}).suggested_text || '';
  ok('a $0 make-good: no total, and it is still a normal text (not a two-trip half)', !/total|\$/.test(free) && /delivering your Junior tomorrow\. Tobin/.test(free), free);
}

console.log('\n== 3. one order in two trucks: one text, both recorded ==');
{
  eq('ids are read from the reason', mentionedOrderIds({ id: 'ord_b', amount_override_reason: 'First truckload of order ord_a1 (3 Juniors, $885).' }), ['ord_a1']);
  ok('two orders naming each other, one at $0, are partners',
     arePartners({ id: 'ord_a', amount_override_cents: 88500, amount_override_reason: 'First trip: ord_b ($0).' },
                 { id: 'ord_b', amount_override_cents: 0, amount_override_reason: 'First truckload of order ord_a.' }));
  ok('one-way mention is not a pair',
     !arePartners({ id: 'ord_a', amount_override_cents: 88500, amount_override_reason: 'see ord_b' },
                  { id: 'ord_b', amount_override_cents: 0, amount_override_reason: 'no reference' }));
  ok('two paid orders naming each other are not a split', !arePartners({ id: 'ord_a', amount_override_cents: 500, amount_override_reason: 'ord_b' },
     { id: 'ord_b', amount_override_cents: 600, amount_override_reason: 'ord_a' }));
  eq('two halves add up to one package list', dayBeforeWhat([{ package: 'JUNIOR', quantity: 2 }, { package: 'JUNIOR', quantity: 1 }]).words, '3 Juniors');

  const { raw, db } = world();
  /* The production shape (2026-10-17), names changed. */
  const PAY = 'ord_pay1', FIRST = 'ord_first1';
  order(raw, { id: PAY, name: 'Silas Willingham', amount: 88500, override: 88500, items: [{ package: 'JUNIOR', quantity: 1 }],
    reason: 'Whole order: 3 Juniors $885 in 2 trips. This last trip collects the full $885. First trip: ' + FIRST + ' ($0).' });
  order(raw, { id: FIRST, name: 'Silas Willingham', amount: 0, override: 0, items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'First truckload of order ' + PAY + ' (3 Juniors, $885). Paid on the last trip, not here.' });
  stop(raw, { id: 'stp_first', order: FIRST, n: 1, arrival: 480, finalized: 0 });
  stop(raw, { id: 'stp_pay', order: PAY, n: 3, arrival: 675, finalized: 88500 });
  let cards = await firsts(db);
  eq('ONE card for the customer, on the paying trip', cards.map((c) => c.order_id), [PAY]);
  const card = cardFor(cards, PAY);
  const text = card && card.suggested_text;
  eq('the text: what, two trips, the single total paid on the last trip, one window for both loads', text,
    'Hi Mr. Willingham, this is Lyle with High School Firewood. We\'re looking forward to delivering your 3 Juniors tomorrow in two trips, ' +
    'for a total of $885 paid on the last trip. Tobin will be your driver for both trips, arriving between 7:30 AM and 1:10 PM, ' +
    'and he\'ll text you an updated arrival time each time he leaves with your order. ' + LINE + ' Thank you!');
  ok('  never the $0 visit\'s amount', !/\$0\b/.test(text || ''), text);
  eq('  the card knows its other trip', [card && card.trips, card && card.companion_order_id, card && card.companion_route_stop_id], [2, FIRST, 'stp_first']);
  guarded('two trips', text);

  const r = await call(messagesDueApi, 'Post', db, { path: '/messages-due', body: {
    order_id: PAY, type: 'DAY_BEFORE_SENT', route_stop_id: card.route_stop_id, body_text: text,
    range_start_min: card.range_start_min, range_end_min: card.range_end_min } });
  eq('recording the one text succeeds', r.status, 200);
  eq('  and it names the other trip it recorded', r.data.companion && r.data.companion.order_id, FIRST);
  const ev = raw.prepare(`SELECT order_id, route_stop_id, body_text FROM communication_events WHERE type = 'DAY_BEFORE_SENT' ORDER BY order_id`).all();
  eq('both trips are recorded as told, each on its own stop', ev.map((e) => e.order_id + '@' + e.route_stop_id), [FIRST + '@stp_first', PAY + '@stp_pay']);
  ok('  with the same words', ev.length === 2 && ev[0].body_text === ev[1].body_text, ev);
  const snaps = raw.prepare(`SELECT order_id, range_start_min, range_end_min FROM customer_message_snapshots ORDER BY order_id`).all();
  eq('both trips hold the window in the words', snaps.map((s) => [s.order_id, s.range_start_min, s.range_end_min]),
    [[FIRST, 450, 790], [PAY, 450, 790]]);
  cards = await firsts(db);
  eq('nothing is left to tell this customer', cards.length, 0);
  const upd = (await customerMessagesDue(db, { identity: 'OPERATOR' }, { today: TODAY })).filter((m) => m.kind === 'DAY_BEFORE_UPDATE');
  eq('  and no change card follows from it', upd.length, 0);
  const again = await call(messagesDueApi, 'Post', db, { path: '/messages-due', body: {
    order_id: PAY, type: 'DAY_BEFORE_SENT', route_stop_id: card.route_stop_id, body_text: text } });
  eq('a double tap records nothing more', [again.data.already, raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE type = 'DAY_BEFORE_SENT'`).get().n], [true, 2]);
}

console.log('\n== 3b. a two-trip half that cannot be told with its partner is a person\'s job ==');
{
  const { raw, db } = world();
  const PAY = 'ord_pay2', FIRST = 'ord_first2';
  order(raw, { id: PAY, name: 'Silas Willingham', amount: 88500, override: 88500, items: [{ package: 'JUNIOR', quantity: 1 }],
    reason: 'Whole order: 3 Juniors $885 in 2 trips. First trip: ' + FIRST + ' ($0).' });
  order(raw, { id: FIRST, name: 'Silas Willingham', amount: 0, override: 0, items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'First truckload of order ' + PAY + ' (3 Juniors, $885). Paid on the last trip, not here.' });
  /* Two different drivers: HSF does not write one text for two trucks. */
  stop(raw, { id: 'stp_f2', route: 'rte_l', order: FIRST, arrival: 480, finalized: 0 });
  stop(raw, { id: 'stp_p2', order: PAY, arrival: 675, finalized: 88500 });
  let cards = await firsts(db);
  eq('two cards, one per trip', cards.map((c) => c.order_id).sort(), [FIRST, PAY].sort());
  for (const c of cards) {
    ok('  ' + c.order_id + ': no draft, held for a person', c.suggested_text === null && c.needs_review && c.split_alone &&
       c.blocked_reason === 'TWO TRIPS: WRITE THIS TEXT BY HAND' && !c.action_label, c);
  }

  /* Only the paying trip tomorrow (the first trip is another day): still held, never a partial total. */
  const { raw: raw2, db: db2 } = world();
  order(raw2, { id: PAY, name: 'Silas Willingham', amount: 88500, override: 88500, items: [{ package: 'JUNIOR', quantity: 1 }],
    reason: 'Whole order: 3 Juniors $885 in 2 trips. First trip: ' + FIRST + ' ($0).' });
  order(raw2, { id: FIRST, name: 'Silas Willingham', amount: 0, override: 0, items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'First truckload of order ' + PAY + ' (3 Juniors, $885). Paid on the last trip, not here.' });
  stop(raw2, { id: 'stp_p3', order: PAY, arrival: 675, finalized: 88500 });
  cards = await firsts(db2);
  eq('the paying trip alone: one card, held', cards.map((c) => [c.order_id, c.split_alone, c.suggested_text]), [[PAY, true, null]]);
}

console.log('\n== 4. the change follow-up says what they are getting ==');
{
  const { raw, db } = world();
  const a = order(raw, { name: 'Silas Willingham', amount: 88500, items: [{ package: 'JUNIOR', quantity: 3 }] });
  stop(raw, { id: 'stp_u', order: a, arrival: 600 });
  const [c] = await firsts(db);
  const r = await call(messagesDueApi, 'Post', db, { path: '/messages-due', body: {
    order_id: a, type: 'DAY_BEFORE_SENT', route_stop_id: c.route_stop_id, body_text: c.suggested_text } });
  eq('sent', r.status, 200);
  raw.prepare(`UPDATE route_stops SET planned_arrival_min = 900, planned_departure_min = 930 WHERE id = 'stp_u'`).run();
  const u = (await customerMessagesDue(db, { identity: 'OPERATOR' }, { today: TODAY })).filter((m) => m.kind === 'DAY_BEFORE_UPDATE');
  eq('one update', u.length, 1);
  ok('  "Quick update on your 3 Juniors tomorrow", the new window, and the barn line', u[0] &&
     /^Hi Mr\. Willingham, this is Lyle with High School Firewood\. Quick update on your 3 Juniors tomorrow: Tobin is now expected between \d{1,2}:\d{2} (AM|PM) and \d{1,2}:\d{2} (AM|PM), and he'll text you an updated arrival time when he leaves with your order\. Sorry for the change\./.test(u[0].suggested_text),
     u[0] && u[0].suggested_text);
  ok('  no em dash', u[0] && !/—/.test(u[0].suggested_text));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
