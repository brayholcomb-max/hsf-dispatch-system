/* YESTERDAY'S DELIVERIES: THE FOLLOW-UP TEXTS, ON TOP OF TODAY (followups-card-1, owner 2026-10-17).
 *
 * Lyle, Saturday 10/17: "I still do not have a way to know who got orders yesterday so I can send a follow up text to
 * get our five star reviews." Production had 30 day-after texts owed back to 9/19, every one behind Customer messages.
 *
 * The card's data, from the one day-after queue (customer-follow-up.mjs followUpQueue through message-queue.mjs):
 *   - the NEWEST delivery day with a text owed (1 to 6 days ago) is the card: "Yesterday's deliveries: N follow-up
 *     texts" when that day was yesterday, "Saturday's deliveries: ..." on the Monday after;
 *   - each row: the customer, the driver's first name, the number, and the existing single next step (TEXT);
 *   - everything else owed is "N older follow-ups"; the ones from deliveries MORE than 7 days ago can be skipped at
 *     once (FOLLOW_UP_SKIPPED, status SKIPPED_ALL: the whole delivery's day-after is passed over, the review request
 *     does not come back in its place);
 *   - the same rows for Lyle (OPERATOR) and Bray (BRAY): only the sender's name in the words differs.
 *
 *   node tests/backend/followups-card.test.mjs
 */
import { isQuietHours } from '../../functions/_lib/quiet-hours.mjs';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { followUpsCard, dayAfterCard, SKIP_OLDER_THAN_DAYS, inTodayBadge } from '../../functions/_lib/day-after-card.mjs';
import { likelyReviewFor, LIKELY_REVIEW_DAYS } from '../../functions/_lib/review-match.mjs';
import { followUpFor } from '../../functions/_lib/customer-follow-up.mjs';
import { addDays, businessToday } from '../../functions/_lib/business-date.mjs';
const messagesApi = await import('../../functions/api/operator/messages.js');
const commsApi = await import('../../functions/api/operator/comms.js');
const TOKENS = { OPERATOR: 'hsfo_test_fcjohn', BRAY: 'hsfo_test_fcbray' };
const sha = (x) => createHash('sha256').update(x).digest('hex');
async function call(mod, method, db, { path = '/', who = 'BRAY', body, qs = '' } = {}) {
  const res = await mod['onRequest' + method]({
    request: new Request('https://x/api/operator' + path + qs, { method: method.toUpperCase(),
      headers: { Authorization: 'Bearer ' + TOKENS[who], 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin-secret', HSF_TEST_CONTROLS: '1' }, params: {}, waitUntil: () => {}
  });
  const j = await res.json();
  return { status: res.status, data: j.data || j };
}

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2026-09-01T12:00:00.000Z';
const SAT = '2026-10-17';                  // a Saturday delivery day
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_fc', rev: 1, active: 1, created_at: ts, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
const driver = (raw, name) => {
  const id = 'drv_fc' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  return id;
};
const order = (raw, { name, date }) => {
  const id = 'ord_fc' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'fck' + seq, customer_name: name,
    phone: '(555) 017-' + String(1000 + seq), address: (10 + seq) + ' Cardtest Rd, Cumming, GA',
    package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED', requested_date: date, planned_date: date,
    amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  return id;
};
const delivered = (raw, orderId, driverId, date) => {
  const existing = raw.prepare('SELECT id FROM routes WHERE route_date = ? AND driver_id = ?').get(date, driverId);
  let rid = existing && existing.id;
  if (!rid) { rid = 'rte_fc' + (++seq);
    ins(raw, 'routes', { id: rid, route_date: date, driver_id: driverId, status: 'APPROVED', version: 1, created_at: ts, updated_at: ts }); }
  const sid = 'stp_fc' + (++seq);
  ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: orderId, stop_sequence: seq, status: 'COMPLETE', created_at: ts, updated_at: ts });
  ins(raw, 'completion_events', { event_id: 'ev_fc' + (++seq), route_stop_id: sid, event_type: 'COMPLETE', event_payload_json: '{}',
    client_created_at: date + 'T17:30:00.000Z', server_received_at: date + 'T17:30:00.000Z' });
};
const comm = (raw, orderId, type, status, body = null) =>
  ins(raw, 'communication_events', { id: 'ce_fc' + (++seq), order_id: orderId, type, channel: 'NONE', status,
    actor_type: 'OPERATOR', actor_id: 'OPERATOR', body_text: body,
    occurred_at: '2026-10-18T13:00:00.000Z', created_at: '2026-10-18T13:00:00.000Z' });

/* Saturday 10/17: three deliveries (Silas twice, Conrad once). Wednesday 10/14: one. Saturday 10/3: two (15 days back on
   Sunday). Saturday 9/26: one (22 days back). */
function saturdayWorld() {
  const w = world();
  const silas = driver(w.raw, 'Silas Cardtest'), conrad = driver(w.raw, 'Conrad Cardtest');
  const mk = (name, date, drv) => { const o = order(w.raw, { name, date }); delivered(w.raw, o, drv, date); return o; };
  w.ids = {
    alice: mk('Alice Ashby', SAT, silas), bob: mk('Bob Barnes', SAT, silas), cara: mk('Cara Cole', SAT, conrad),
    dan: mk('Dan Dorsey', addDays(SAT, -3), conrad),
    erin: mk('Erin Ellis', addDays(SAT, -14), silas), fred: mk('Fred Frost', addDays(SAT, -14), conrad),
    gina: mk('Gina Gray', addDays(SAT, -21), silas)
  };
  return w;
}

console.log('\n== Sunday after a Saturday: "Yesterday\'s deliveries", one row per customer ==');
{
  const { db, ids } = saturdayWorld();
  const SUN = addDays(SAT, 1);
  const c = await followUpsCard(db, { identity: 'OPERATOR' }, { today: SUN });
  eq('the title counts yesterday\'s texts', c.title, 'Yesterday\'s deliveries: 3 follow-up texts');
  eq('  the day it is about', [c.latest_date, c.latest_words], [SAT, 'Yesterday\'s']);
  eq('  one row each for Alice, Bob and Cara', c.rows.map((r) => r.order_id).sort(), [ids.alice, ids.bob, ids.cara].sort());
  const alice = c.rows.find((r) => r.order_id === ids.alice);
  eq('  a row names the customer and the driver\'s first name', [alice.display_name, alice.driver_first_name], ['Alice Ashby', 'Silas']);
  eq('  Cara\'s driver is Conrad', c.rows.find((r) => r.order_id === ids.cara).driver_first_name, 'Conrad');
  ok('  and carries the number', /555/.test(String(alice.phone || '')), alice.phone);
  eq('  the step is the existing next one, the check-in, with ONE action: TEXT', [alice.type, alice.key, alice.primary && alice.primary.act, alice.primary && alice.primary.label],
    /* Quiet hours (ops-fixes-1) follow the real clock here: before 8:00 AM or after 8:30 PM it is SEND AFTER 8:00 AM. */
    isQuietHours() ? ['FOLLOW_UP', 'FOLLOW_UP:' + ids.alice, 'msgq-later', 'SEND AFTER 8:00 AM'] : ['FOLLOW_UP', 'FOLLOW_UP:' + ids.alice, 'msgq-text', 'TEXT']);
  ok('  its words are the check-in\'s own, signed Bray (owner 11/10), with no em dash',
    /^Hi Ms\. Ashby, this is Bray with High School Firewood\. I wanted to check in after your delivery yesterday\./.test(alice.draft || '') &&
    !/—/.test(alice.draft || ''), alice.draft);
  ok('  no row carries the heavy source object', c.rows.every((r) => r.source === undefined));

  eq('everything else owed is ONE older line', [c.older.count, c.older.words], [4, '4 older follow-ups']);
  eq('  newest first: Dan (Wednesday), then Erin/Fred, then Gina', c.older.rows.map((r) => r.order_id)[0], ids.dan);
  eq('  SKIP ALL OLDER THAN 7 DAYS covers the three from more than 7 days ago, never Dan (4 days)',
    c.older.skippable.map((s) => s.order_id).sort(), [ids.erin, ids.fred, ids.gina].sort());
  eq('  and the rule is 7 days', [SKIP_OLDER_THAN_DAYS, c.older.skip_days], [7, 7]);
  eq('  the total owed is all of them', c.owed, 7);
}

console.log('\n== Monday after a Saturday: "Saturday\'s deliveries" ==');
{
  const { db } = saturdayWorld();
  const MON = addDays(SAT, 2);
  const c = await followUpsCard(db, { identity: 'BRAY' }, { today: MON });
  eq('the title names the day, not "yesterday"', c.title, 'Saturday\'s deliveries: 3 follow-up texts');
  ok('  and Bray signs his own words', c.rows.every((r) => /this is Bray with High School Firewood/.test(r.draft || '')), c.rows.map((r) => r.draft));
}

console.log('\n== Lyle and Bray see the same rows and the same words (owner 11/10: both sign as Bray) ==');
{
  const { db } = saturdayWorld();
  const SUN = addDays(SAT, 1);
  const lyle = await followUpsCard(db, { identity: 'OPERATOR' }, { today: SUN });
  const bray = await followUpsCard(db, { identity: 'BRAY' }, { today: SUN });
  eq('same keys on the card', lyle.rows.map((r) => r.key), bray.rows.map((r) => r.key));
  eq('  and in the older line', lyle.older.rows.map((r) => r.key), bray.older.rows.map((r) => r.key));
  /* owner 2026-11-10 (today-truth-1): every customer text signs as Bray, whoever is signed in. */
  ok('  Lyle\'s words and Bray\'s both say Bray (owner 11/10)', /this is Bray/.test(lyle.rows[0].draft) && lyle.rows[0].draft === bray.rows[0].draft);
}

console.log('\n== a sent check-in leaves the card for both; a skip of an old delivery clears it for good ==');
{
  const { raw, db, ids } = saturdayWorld();
  const SUN = addDays(SAT, 1);
  comm(raw, ids.alice, 'FOLLOW_UP_SENT', 'SENT', 'Hi Ms. Ashby ...');
  comm(raw, ids.erin, 'FOLLOW_UP_SKIPPED', 'SKIPPED_ALL', 'Older than 7 days');
  comm(raw, ids.fred, 'FOLLOW_UP_SKIPPED', 'SKIPPED', 'one skipped by hand');
  for (const who of ['OPERATOR', 'BRAY']) {
    const c = await followUpsCard(db, { identity: who }, { today: SUN });
    const keys = c.rows.concat(c.older.rows).map((r) => r.key);
    ok(who + ': Alice\'s check-in is gone', !keys.includes('FOLLOW_UP:' + ids.alice), keys);
    ok(who + ':   and her next step, the review request, takes its place (the existing order of steps)', keys.includes('REVIEW_REQUEST:' + ids.alice), keys);
    ok(who + ': Erin (skipped with the rest of the older ones) is gone entirely, no review request in its place',
      !keys.some((k) => k.endsWith(':' + ids.erin)), keys);
    ok(who + ': a hand skip of the check-in still leads to the review request (unchanged)', keys.includes('REVIEW_REQUEST:' + ids.fred), keys);
  }
}

console.log('\n== through the endpoints, as Lyle and as Bray: GET ?view=followups, and SKIP ALL\'s skip (POST /comms { skip, whole }) ==');
{
  const w = saturdayWorld();
  for (const [identity, token] of Object.entries(TOKENS)) {
    ins(w.raw, 'operator_devices', { id: 'dev_fc_' + identity, identity, device_token_hash: sha(token), active: 1, created_at: ts });
  }
  const SUN = addDays(SAT, 1);
  const get = async (who) => (await call(messagesApi, 'Get', w.db, { path: '/messages', who, qs: '?view=followups&as_of=' + SUN })).data;
  const j0 = await get('OPERATOR'), b0 = await get('BRAY');
  eq('Lyle (OPERATOR) gets the card', [j0.title, j0.older.count], ['Yesterday\'s deliveries: 3 follow-up texts', 4]);
  eq('   and Bray gets the same rows', b0.rows.concat(b0.older.rows).map((r) => r.key), j0.rows.concat(j0.older.rows).map((r) => r.key));
  for (const sk of j0.older.skippable) {
    const r = await call(commsApi, 'Post', w.db, { path: '/comms', who: 'OPERATOR', body: { order_id: sk.order_id, skip: true, whole: true, reason: 'Older than 7 days' } });
    ok('   skip of ' + sk.order_id + ' recorded, whole delivery', r.status === 200 && r.data.whole === true, r);
  }
  const b1 = await get('BRAY');
  eq('after Lyle\'s SKIP ALL, Bray\'s card has only Dan in the older line, with nothing left to skip', [b1.older.rows.map((r) => r.order_id), b1.older.skippable.length], [[w.ids.dan], 0]);
  const rows = w.raw.prepare(`SELECT type, status, body_text, actor_id FROM communication_events WHERE order_id IN (?, ?, ?)`).all(w.ids.erin, w.ids.fred, w.ids.gina);
  ok('   each is a FOLLOW_UP_SKIPPED with its reason, by Lyle; nothing is a send', rows.length === 3 && rows.every((r) => r.type === 'FOLLOW_UP_SKIPPED' && r.status === 'SKIPPED_ALL' && r.body_text && r.actor_id === 'OPERATOR'), rows);
  const plain = await call(commsApi, 'Post', w.db, { path: '/comms', who: 'BRAY', body: { order_id: w.ids.dan, skip: true, reason: 'by hand' } });
  ok('   a skip without `whole` is the old one (status SKIPPED)', plain.status === 200 && plain.data.whole === false &&
    w.raw.prepare(`SELECT status FROM communication_events WHERE order_id = ?`).get(w.ids.dan).status === 'SKIPPED');
}

console.log('\n== a quiet week: nothing owed, no card ==');
{
  const { db } = world();
  const c = await followUpsCard(db, { identity: 'OPERATOR' }, { today: '2026-10-18' });
  eq('nothing owed means nothing to draw', [c.owed, c.rows.length, c.older.count, c.title], [0, 0, 0, null]);
}

console.log('\n== only older ones owed: the card is the older line alone ==');
{
  const items = [
    { key: 'FOLLOW_UP:o1', type: 'FOLLOW_UP', order_id: 'o1', delivery_date: '2026-10-03', display_name: 'A B', phone: '5550170001' },
    { key: 'FOLLOW_UP:o2', type: 'FOLLOW_UP', order_id: 'o2', delivery_date: '2026-10-10', display_name: 'C D', phone: '5550170002' }
  ];
  const c = dayAfterCard(items, { today: '2026-10-18' });
  eq('no newest-day rows (8 and 15 days back)', c.rows.length, 0);
  eq('  the title is the older count', c.title, '2 older follow-ups');
  eq('  both can be skipped', c.older.skippable.length, 2);
  const one = dayAfterCard([items[1], { ...items[0], key: 'THANK_YOU:o3', type: 'THANK_YOU', order_id: 'o3' }], { today: '2026-10-18' });
  ok('  a thank-you is never skipped in bulk: a review just arrived for it', one.older.skippable.every((s) => s.order_id !== 'o3'), one.older.skippable);
}

console.log('\n== step 3, one week later, is one of the card\'s follow-ups (followup-seq-2) ==');
{
  const items = [
    { key: 'REFERRAL_ASK:o4', type: 'REFERRAL_ASK', order_id: 'o4', delivery_date: '2026-10-17', display_name: 'E F', phone: '5550170004', referral_ask: true },
    { key: 'FOLLOW_UP:o5', type: 'FOLLOW_UP', order_id: 'o5', delivery_date: '2026-10-17', display_name: 'G H', phone: '5550170005' }
  ];
  const c = dayAfterCard(items, { today: '2026-10-18' });
  eq('both are owed and both are yesterday\'s', [c.owed, c.rows.length], [2, 2]);
  eq('  the step words', c.rows.map((r) => r.step_words).sort(), ['Ask them to share', 'Check-in']);
  const older = dayAfterCard([{ ...items[0], delivery_date: '2026-10-09' }, { ...items[1], delivery_date: '2026-10-09' }], { today: '2026-10-18' });
  ok('  step 3 is a week old by design, so Skip all older never takes it (followup-seq-2)',
    older.older.skippable.some((r) => r.order_id === 'o5') && !older.older.skippable.some((r) => r.order_id === 'o4'), older.older.skippable);
}

console.log('\n== at 11:55 PM Eastern (gate 1acba1d9): "yesterday" is Georgia\'s yesterday, not UTC\'s ==');
{
  /* Sunday 10/18 at 11:55 PM EDT is already Monday 10/19 in UTC. The card asked with no as_of, the way the phone asks,
     must count from the Georgia day: Saturday's deliveries are yesterday's. */
  const w = saturdayWorld();
  for (const [identity, token] of Object.entries(TOKENS)) {
    ins(w.raw, 'operator_devices', { id: 'dev_fcn_' + identity, identity, device_token_hash: sha(token), active: 1, created_at: ts });
  }
  const LATE = Date.parse('2026-10-19T03:55:00.000Z');
  eq('the instant is Monday in UTC', new Date(LATE).toISOString().slice(0, 10), '2026-10-19');
  eq('  and still Sunday in Georgia', businessToday(LATE), '2026-10-18');
  const realNow = Date.now;
  let c;
  try {
    Date.now = () => LATE;
    c = (await call(messagesApi, 'Get', w.db, { path: '/messages', who: 'OPERATOR', qs: '?view=followups' })).data;
  } finally { Date.now = realNow; }
  eq('the card is for Georgia\'s Sunday', c.today, '2026-10-18');
  eq('  so Saturday\'s deliveries are yesterday\'s', [c.latest_date, c.latest_words, c.title], ['2026-10-17', 'Yesterday\'s', 'Yesterday\'s deliveries: 3 follow-up texts']);
  eq('  and a UTC day would have said Saturday\'s (what this guards against)', dayAfterCard(c.rows, { today: '2026-10-19' }).latest_words, 'Saturday\'s');
}

console.log('\n== today-truth-1: TODAY\'s count is what came due this week; older rows stay on the path, uncounted ==');
{
  /* Production 11/10: the path said 34, and 33 of them were deliveries 10 to 23 days old. */
  const { db, ids } = saturdayWorld();
  const SUN = addDays(SAT, 1);
  const c = await followUpsCard(db, { identity: 'OPERATOR' }, { today: SUN });
  eq('every row is still owed and still on the path', [c.owed, c.rows.length + c.older.rows.length], [7, 7]);
  eq('  the badge counts yesterday\'s three and Dan (4 days), not Erin, Fred (15) or Gina (22)', [c.badge, c.badge_days, c.older.not_counted], [4, 7, 3]);
  eq('  each row says whether it counts', c.rows.concat(c.older.rows).filter((r) => !r.in_badge).map((r) => r.order_id).sort(), [ids.erin, ids.fred, ids.gina].sort());
  eq('  what does not count is exactly what SKIP ALL OLDER THAN 7 DAYS offers', c.older.skippable.map((x) => x.order_id).sort(), [ids.erin, ids.fred, ids.gina].sort());
  const T = '2026-10-18';
  eq('a share ask counts from its own due day (it is a week past the delivery by design)',
    [inTodayBadge({ type: 'REFERRAL_ASK', delivery_date: '2026-10-03', due_date: '2026-10-12' }, T),
     inTodayBadge({ type: 'REFERRAL_ASK', delivery_date: '2026-10-01', due_date: '2026-10-10' }, T)], [true, false]);
  eq('  a thank-you always counts (a review just arrived); a check-in from exactly 7 days back counts, 8 does not',
    [inTodayBadge({ type: 'THANK_YOU', delivery_date: '2026-09-01' }, T), inTodayBadge({ type: 'FOLLOW_UP', delivery_date: '2026-10-11' }, T),
     inTodayBadge({ type: 'FOLLOW_UP', delivery_date: '2026-10-10' }, T)], [true, true, false]);
  const op = readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
  ok('  the Operator draws the path\'s count from `badge` (an older server without it: every row)',
    /var fuN = typeof fu\.badge === 'number' \? fu\.badge : fu\.owed;/.test(op) && /id: 'follow', title: 'Follow-up texts', hint: fuHint\(fu\), count: fuN/.test(op));
}

console.log('\n== today-truth-1: a Google review nobody linked holds back the check-in and the review request ==');
{
  /* Production 11/10: Carlos Kingsford reviewed 11/4, the day of his delivery, and sat on Follow-up texts as a review request;
     Hope Lennox, Joost Van der Linde, Tim Dallingham and Emily Dellingham the same. None of those reviews was linked (MATCHED). */
  const w = world();
  const drv = driver(w.raw, 'Silas Cardtest');
  const mk = (name) => { const o = order(w.raw, { name, date: SAT }); delivered(w.raw, o, drv, SAT); return o; };
  const ids = { hope: mk('Hope'), tim: mk('Tim Dawes'), kyle: mk('Kyle Evers'), early: mk('Nora Quill'), late: mk('Wade'), other: mk('Lena'),
    plain: mk('Paula Reyes') };
  /* Tim already had his check-in and answered Happy: his next step would be the review request itself. */
  comm(w.raw, ids.tim, 'FOLLOW_UP_SENT', 'SENT', 'Hi Mr. Dawes ...');
  comm(w.raw, ids.tim, 'FOLLOW_UP_ALL_GOOD', 'RECORDED', 'Happy');
  let n = 0;
  const review = (who, day, matchedTo = null) => {
    const id = 'rvw_fc' + (++n);
    ins(w.raw, 'review_events', { id, source: 'GOOGLE_API', external_id: id, reviewer_name: who, normalized_name: who.toLowerCase(), rating: 5,
      review_date: day, imported_at: ts });
    if (matchedTo) ins(w.raw, 'review_matches', { id: 'rm_fc' + n, review_event_id: id, order_id: matchedTo, status: 'MATCHED', created_at: ts });
  };
  review('Hope Lennox', SAT);                       // first name only on the order, same day: likely hers
  review('Timothy Dawes', addDays(SAT, 2));        // Tim / Timothy, same surname, after the delivery
  review('Kyle Pomeroy', SAT);                      // same first name, different surname: not him
  review('Nora Quill', addDays(SAT, -3));          // before this delivery: about an earlier one
  review('Wade Baxter', addDays(SAT, 9));          // first name only, 9 days later: past the 7-day window
  review('Lena Ortiz', SAT, ids.plain);            // first name only, but already linked to another order: that customer's
  const TUE = addDays(SAT, 3);
  const c = await followUpsCard(w.db, { identity: 'OPERATOR' }, { today: TUE });
  const keys = c.rows.concat(c.older.rows).map((r) => r.key);
  ok('Hope (the order says only "Hope"; the review "Hope Lennox", same day) gets no check-in', !keys.some((k) => k.endsWith(':' + ids.hope)), keys);
  ok('  Tim Dawes (reviewed as "Timothy Dawes" two days later) gets no review request', !keys.some((k) => k.endsWith(':' + ids.tim)), keys);
  ok('  Kyle Evers keeps his check-in: "Kyle Pomeroy" is somebody else', keys.includes('FOLLOW_UP:' + ids.kyle), keys);
  ok('  Nora Quill keeps hers: her review is from before this delivery', keys.includes('FOLLOW_UP:' + ids.early), keys);
  ok('  Wade keeps his: a first name alone counts only within ' + LIKELY_REVIEW_DAYS.FIRST_NAME + ' days', keys.includes('FOLLOW_UP:' + ids.late), keys);
  ok('  Lena keeps hers: that review is already linked to another customer', keys.includes('FOLLOW_UP:' + ids.other), keys);
  const fu = await followUpFor(w.db, { id: ids.tim, customer_name: 'Tim Dawes', order_status: 'COMPLETED', planned_date: SAT, phone: '5550171234' },
    { today: TUE, actor: { identity: 'OPERATOR' } });
  eq('the order sheet says why: reviewed LIKELY, by whom, with no step and no thank-you due',
    [fu.step, fu.review.reviewed_by, fu.review.likely_review && fu.review.likely_review.reviewer_name, fu.review.likely_review && fu.review.likely_review.basis, fu.thank_you.state],
    [null, 'LIKELY', 'Timothy Dawes', 'FULL_NAME', 'NONE']);
}

console.log('\n== today-truth-1: likelyReviewFor, the rule itself ==');
{
  const D = '2026-10-31';
  const rv = (reviewer_name, review_day, matched_order_id = null) => ({ id: 'r', reviewer_name, review_day, matched_order_id });
  const basis = (name, list, orderId = 'o1') => { const r = likelyReviewFor({ customerName: name, deliveredDate: D, orderId }, list); return r ? r.basis : null; };
  eq('Doug / Douglas, Pam / Pamela: the same first name', [basis('Doug Lillingham', [rv('Douglas Lillingham', '2026-11-09')]),
    basis('Pamela Stellingham', [rv('pam stellingham', D)])], ['FULL_NAME', 'FULL_NAME']);
  eq('"Josh & Jenna Carbridge" is Josh Carbridge', basis('Josh Carbridge', [rv('Josh & Jenna Carbridge', D)]), 'FULL_NAME');
  eq('a note in brackets on the order is not a name', basis('(Customer Service Appt) Nancy Mallingham', [rv('Nancy Mallingham', D)]), 'FULL_NAME');
  eq('a spouse (same surname, other first name) within ' + LIKELY_REVIEW_DAYS.SURNAME + ' days, not after',
    [basis('Jason Rorbridge', [rv('Kristina Rorbridge', '2026-11-10')]), basis('Jason Rorbridge', [rv('Kristina Rorbridge', '2026-11-20')])], ['SURNAME', null]);
  eq('  and never when that review is already linked to another order', basis('Jason Rorbridge', [rv('Kristina Rorbridge', D, 'o2')]), null);
  eq('a full name stays likely for ' + LIKELY_REVIEW_DAYS.FULL_NAME + ' days', [basis('Tim Dallingham', [rv('Tim Dallingham', '2026-11-30')]), basis('Tim Dallingham', [rv('Tim Dallingham', '2026-12-01')])], ['FULL_NAME', null]);
  eq('different surname, the day before, undated, or no usable name: nothing',
    [basis('Kyle Evellingham', [rv('Kyle Pomeroy', D)]), basis('Tim Dallingham', [rv('Tim Dallingham', '2026-10-30')]), basis('Tim Dallingham', [rv('Tim Dallingham', null)]),
     basis('Jo', [rv('Jo Smith', D)]), basis('', [rv('Tim Dallingham', D)])], [null, null, null, null, null]);
}

console.log('\n== TODAY no longer carries the old day-after line (delete-first) ==');
{
  const src = readFileSync(new URL('../../functions/api/operator/today.js', import.meta.url), 'utf8');
  ok('the CUSTOMER_FOLLOW_UP obligation is rendered elsewhere (the card), not as a TODAY need',
    /RENDERED_ELSEWHERE = new Set\(\[[^\]]*'CUSTOMER_FOLLOW_UP'/.test(src));
  ok('  and it is no longer in NEVER_CUT', !/'OBLIGATION_CUSTOMER_FOLLOW_UP'/.test(src));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
