/* THE DAY-AFTER FLOW, END TO END (day-after-1, 2026-10-11).
 *
 * One system now: the next-calendar-day queue (customer-follow-up.mjs) decides what is owed after a
 * delivery; the check-in, the neutral review request and the thank-you are three steps of one
 * delivery, one at a time; the send is recorded only by a person saying so; the card is Bray's;
 * and Bray and Lyle read and write one shared truth.
 *
 * Against the real schema in memory and the real handlers (messages, comms, today), no server.
 *
 *   1  Saturday completion -> Sunday due            2  not exact-24h (Sat 3 PM is due Sun 8 AM)
 *   3  completion after 8 PM ET still due next ET   4  the ACTUAL driver is inserted
 *   5  unknown driver wording                        6  stacked wording
 *   7  dumped never says stacking                    8  Bray signs       9  Lyle signs
 *  10  unknown title -> first name, never Mr./Ms.   11  no placeholder, bracket or em dash anywhere
 *  12  opening/copying records nothing               13  I SENT IT records sent
 *  14  Bray's send clears Lyle's view                15  Lyle's send clears Bray's
 *  16  no duplicate task for one delivery            17  overdue wording, never "yesterday"
 *  18  an issue: exactly one case, ranked above      19  an unresolved issue pauses the request
 *  20  a resolved issue restores it (never sent)     21  ALREADY REVIEWED stops requests, one thank-you
 *  22  the link is the canonical constant, once      23  no star request   24  no incentive
 *  plus: the owner (Bray's card, not Lyle's), the line always surfaces on a busy TODAY, snooze and NOT NOW,
 *  skip needs a reason, the window is counted not dropped, and the 24-hour path is gone.
 *
 *   node tests/backend/day-after-flow.test.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { dayAfterDueDate, isDayAfterDue, completeDayOf, deliveredWhen, overdueWords, followUpQueue, followUpFor,
         STEPS, WINDOW_DAYS } from '../../functions/_lib/customer-follow-up.mjs';
import { REVIEW_LINK, reviewRequestText } from '../../functions/_lib/review-request.mjs';
import { thankYouText } from '../../functions/_lib/review-match.mjs';
import { shareAskText } from '../../functions/_lib/referral-followup.mjs';
import { resolveRecovery, RESOLUTIONS } from '../../functions/_lib/service-recovery-close.mjs';
import { ownerOf, AREAS, OWNERS } from '../../functions/_lib/task-ownership.mjs';
const messagesApi = await import('../../functions/api/operator/messages.js');
const commsApi = await import('../../functions/api/operator/comms.js');
const todayApi = await import('../../functions/api/operator/today.js');
const orderApi = await import('../../functions/api/operator/orders/[orderId].js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const SAT = '2031-05-17', SUN = '2031-05-18', MON = '2031-05-19';
const NOW = new Date().toISOString();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOKENS = { OPERATOR: 'hsfo_test_lyle', BRAY: 'hsfo_test_bray' };
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  for (const [identity, token] of Object.entries(TOKENS)) {
    ins(raw, 'operator_devices', { id: 'dev_' + identity, identity, device_token_hash: sha(token), active: 1, created_at: NOW });
  }
  return { raw, db };
}
/* A delivery the way a driver's phone leaves one behind: an order, a driver's route for the day, a COMPLETE stop
   and its completion event stamped at `completeAt` (an ISO instant: 19:00Z is 3 PM Eastern in May). */
function delivery(raw, o) {
  const n = ++seq;
  const id = o.id || 'ord_' + n;
  const day = o.day || SAT;
  ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: o.name || 'Nancy Fields', title: o.title === undefined ? null : o.title,
    phone: o.phone || '404-555-01' + String(10 + (n % 80)).padStart(2, '0'), address: n + ' Test Rd', package: 'JUNIOR',
    service: o.service || 'STACKED', order_status: o.status || 'COMPLETED', requested_date: day, planned_date: day,
    data_mode: 'PRODUCTION', pre_cutover: 0, amount_due_cents: 29500, revision: 1, created_at: NOW, updated_at: NOW });
  if (o.driver !== null) {
    const dname = o.driver || 'Silas Fixture';
    const did = 'drv_' + dname.replace(/\W/g, '');
    if (!raw.prepare('SELECT 1 FROM drivers WHERE id = ?').get(did)) {
      ins(raw, 'drivers', { id: did, display_name: dname, active: 1, training_status: 'READY', created_at: NOW });
    }
    const rid = 'rte_' + did + '_' + day;
    if (!raw.prepare('SELECT 1 FROM routes WHERE id = ?').get(rid)) {
      ins(raw, 'routes', { id: rid, route_date: day, driver_id: did, status: 'APPROVED', version: 1, approved_at: NOW, created_at: NOW, updated_at: NOW });
    }
    ins(raw, 'route_stops', { id: 'stp_' + id, route_id: rid, order_id: id, stop_sequence: n, status: 'COMPLETE', created_at: NOW, updated_at: NOW });
    if (o.completeAt !== null) {
      const at = o.completeAt || (day + 'T19:00:00.000Z');
      ins(raw, 'completion_events', { event_id: 'cev_' + id, route_stop_id: 'stp_' + id, event_type: 'COMPLETE',
        event_payload_json: JSON.stringify(o.payload || {}), client_created_at: at, server_received_at: at });
    }
    if (o.review) {
      ins(raw, 'completion_events', { event_id: 'rev_' + id, route_stop_id: 'stp_' + id, event_type: 'REVIEW_STATUS',
        event_payload_json: JSON.stringify(o.review), client_created_at: day + 'T19:01:00.000Z', server_received_at: day + 'T19:01:00.000Z' });
    }
  }
  return id;
}
async function call(mod, method, db, { path = '/', who = 'BRAY', body, qs = '', params = {} } = {}) {
  const res = await mod['onRequest' + method]({
    request: new Request('https://x/api/operator' + path + qs, { method: method.toUpperCase(),
      headers: { Authorization: 'Bearer ' + TOKENS[who], 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin-secret', HSF_TEST_CONTROLS: '1' }, params, waitUntil: () => {}
  });
  const j = await res.json();
  return { status: res.status, data: j.data || j };
}
const queue = async (db, who, asOf) => (await call(messagesApi, 'Get', db, { path: '/messages', who, qs: '?type=DAY_AFTER&as_of=' + asOf })).data;
const itemOf = (q, id) => (q.items || []).filter((i) => i.order_id === id);
const send = (db, who, orderId, type, text) => call(commsApi, 'Post', db, { path: '/comms', who, body: { order_id: orderId, type, body_text: text, confirm_sent: true, channel: 'SMS' } });
const comms = (raw, id, type) => raw.prepare('SELECT * FROM communication_events WHERE order_id = ? AND type = ?').all(id, type);
/* Anything a customer could mistake for an unfinished draft. */
const UNFINISHED = /[{}\[\]<>]|undefined|null|NaN|%s|\$\{|—|TODO|XXX|\bfoo\b/;

/* =================================================================== 1-3. WHEN */
console.log('\n== 1-3. due the next Georgia calendar day after COMPLETE (never +24 hours, never the UTC date) ==');
{
  eq('1. Saturday 1 PM ET (17:00Z) completion is due Sunday', dayAfterDueDate('2031-05-17T17:00:00.000Z'), SUN);
  eq('2. Saturday 3 PM ET (19:00Z) is due Sunday, not Sunday 3 PM', dayAfterDueDate('2031-05-17T19:00:00.000Z'), SUN);
  eq('3. Saturday 8:30 PM ET (00:30Z Sunday) is still due Sunday, not Monday', dayAfterDueDate('2031-05-18T00:30:00.000Z'), SUN);
  eq('   Saturday 11:59 PM ET (03:59Z Sunday) is still due Sunday', dayAfterDueDate('2031-05-18T03:59:00.000Z'), SUN);
  eq('   and the next business day starts at midnight Eastern: 04:00Z Sunday is Sunday, so due Monday', dayAfterDueDate('2031-05-18T04:00:00.000Z'), MON);
  eq('   the day of a completion is the Georgia day (winter: 7 PM EST, 00:30Z, is still the same day)', completeDayOf('2031-12-06T00:30:00.000Z'), '2031-12-05');
  const sat3pm = Date.parse('2031-05-17T19:00:00.000Z');
  ok('2. not exact-24h: at 11:59 PM Saturday it is not due; at 12:01 AM Sunday it is, and at 8 AM Sunday it is',
    !isDayAfterDue(sat3pm, Date.parse('2031-05-18T03:59:00.000Z')) && isDayAfterDue(sat3pm, Date.parse('2031-05-18T04:01:00.000Z')) &&
    isDayAfterDue(sat3pm, Date.parse('2031-05-18T12:00:00.000Z')));
  ok('   (an exact +24h rule would make it wait until Sunday 3 PM)', !isDayAfterDue(sat3pm, Date.parse('2031-05-18T04:01:00.000Z')) === false);

  const { raw, db } = world();
  const a = delivery(raw, { name: 'Alma Afternoon', completeAt: '2031-05-17T19:00:00.000Z' });       // Saturday 3 PM
  const e = delivery(raw, { name: 'Eve Evening', completeAt: '2031-05-18T00:30:00.000Z' });          // Saturday 8:30 PM
  const l = delivery(raw, { name: 'Lola Late', completeAt: '2031-05-18T01:30:00.000Z' });            // Saturday 9:30 PM
  const sat = await queue(db, 'BRAY', SAT);
  eq('1. on Saturday itself nobody is owed a text', sat.items.length, 0);
  const sun = await queue(db, 'BRAY', SUN);
  eq('1-3. on Sunday all three are due (the 3 PM, the 8:30 PM and the 9:30 PM completions)', sun.items.map((i) => i.order_id).sort(), [a, e, l].sort());
  ok('   none of them is overdue on Sunday', sun.items.every((i) => !i.overdue_words), sun.items.map((i) => i.overdue_words));
  const mon = await queue(db, 'BRAY', MON);
  ok('   and on Monday each is 1 DAY OVERDUE and still due', mon.items.length === 3 && mon.items.every((i) => i.overdue_words === '1 DAY OVERDUE'), mon.items.map((i) => i.overdue_words));
}

/* =================================================================== 4-10. THE WORDS */
console.log('\n== 4-10. the check-in, word for word ==');
{
  const { raw, db } = world();
  const nancy = delivery(raw, { name: 'Nancy Fields', title: 'Ms.', driver: 'Silas Fixture' });
  const sunNancy = (await queue(db, 'BRAY', SUN));
  const t = itemOf(sunNancy, nancy)[0].draft;
  eq('the finished text: stacked, a known driver, a recorded title, Bray', t,
    'Hi Ms. Fields, this is Bray with High School Firewood. I wanted to check in after your delivery yesterday. ' +
    'How did everything go with the firewood, the stacking, and your experience with Silas? Is there anything we could have done better?');
  ok('4. the ACTUAL driver is inserted (the phone that recorded COMPLETE)', /your experience with Silas\?/.test(t), t);
  ok('6. stacked: the stacking clause is there', /the firewood, the stacking, and your experience/.test(t));
  const lyle = itemOf(await queue(db, 'OPERATOR', SUN), nancy)[0].draft;
  /* owner 2026-11-10 (today-truth-1): every customer text signs as Bray, whoever is signed in. */
  ok('8-9. Bray\'s and Lyle\'s drafts are the same text, both signed Bray (owner 11/10)',
    /this is Bray with High School Firewood\./.test(t) && t === lyle, lyle.slice(0, 70));
  const admin = (await call(messagesApi, 'Get', db, { path: '/messages', who: 'BRAY', qs: '?type=DAY_AFTER&as_of=' + SUN })).data;
  ok('   with nobody signed in as a person it is the company, never a guessed name',
    /this is High School Firewood\./.test(await (async () => { const { followUpText } = await import('../../functions/_lib/customer-follow-up.mjs');
      return followUpText({ order: { customer_name: 'Nancy Fields' }, deliveredDate: SAT, today: SUN, actor: 'ADMIN' }); })()), admin.today);

  const d = delivery(raw, { name: 'Jordan Dumped', service: 'DUMPED', driver: 'Silas Fixture' });
  const dumped = itemOf(await queue(db, 'BRAY', SUN), d)[0].draft;
  eq('7. DUMPED never says stacking', dumped,
    'Hi Jordan, this is Bray with High School Firewood. I wanted to check in after your delivery yesterday. How did everything go with the firewood and your experience with Silas? Is there anything we could have done better?');
  ok('   (and no stacking word anywhere)', !/stack/i.test(dumped));
  const dumpAtDoor = delivery(raw, { name: 'Door Dump', service: 'STACKED', payload: { service: 'STACKED', at_door_dump: true } });
  ok('7. a dump at the door is a dump, whatever the order said', !/stack/i.test(itemOf(await queue(db, 'BRAY', SUN), dumpAtDoor)[0].draft));
  const recordedDump = delivery(raw, { name: 'Rec Dump', service: 'STACKED', payload: { service: 'DUMPED' } });
  ok('7. the service recorded at COMPLETE wins over the order\'s', !/stack/i.test(itemOf(await queue(db, 'BRAY', SUN), recordedDump)[0].draft));
  const recStack = delivery(raw, { name: 'Rec Stack', service: 'DUMPED', payload: { service: 'STACKED' } });
  ok('6. and the other way: recorded STACKED on a DUMPED order says stacking', /the stacking/.test(itemOf(await queue(db, 'BRAY', SUN), recStack)[0].draft));
  const unk = delivery(raw, { name: 'Unk Service', service: 'WHATEVER' });
  ok('6. an unknown service says no stacking (never guessed)', !/stack/i.test(itemOf(await queue(db, 'BRAY', SUN), unk)[0].draft));

  /* 5. unknown driver */
  const assigned = delivery(raw, { name: 'Casey Assigned', driver: 'Conrad Fixture', completeAt: null });      // on a route, no completion event
  const a2 = itemOf(await queue(db, 'BRAY', SUN), assigned)[0];
  eq('5. assigned-only (the app never saw it recorded): "your delivery", never the assigned driver', a2.draft,
    'Hi Casey, this is Bray with High School Firewood. I wanted to check in after your delivery yesterday. How did everything go with the firewood, the stacking, and your delivery? Is there anything we could have done better?');
  eq('   and the state keeps the distinction', a2.source.delivered_by.basis, 'ASSIGNED_ONLY');
  const nobody = delivery(raw, { name: 'Nobody Known', driver: null });
  eq('5. no route at all: the same fallback', itemOf(await queue(db, 'BRAY', SUN), nobody)[0].draft,
    'Hi Nobody, this is Bray with High School Firewood. I wanted to check in after your delivery yesterday. How did everything go with the firewood, the stacking, and your delivery? Is there anything we could have done better?');
  /* two drivers with completion events for one order is a contradiction: nobody is named */
  const both = delivery(raw, { name: 'Both Drivers', driver: 'Silas Fixture' });
  ins(raw, 'route_stops', { id: 'stp_other', route_id: 'rte_drv_ConradFixture_' + SAT, order_id: both, stop_sequence: 99, status: 'COMPLETE', created_at: NOW, updated_at: NOW });
  ins(raw, 'completion_events', { event_id: 'cev_other', route_stop_id: 'stp_other', event_type: 'COMPLETE', event_payload_json: '{}',
    client_created_at: SAT + 'T19:05:00.000Z', server_received_at: SAT + 'T19:05:00.000Z' });
  ok('5. two drivers holding completion events: HSF does not choose', /your delivery\? Is there/.test(itemOf(await queue(db, 'BRAY', SUN), both)[0].draft));

  /* 10. titles */
  const noTitle = delivery(raw, { name: 'Marcus Webb' });
  const withTitle = delivery(raw, { name: 'Marcus Webb', title: 'Mr.' });
  const sq = await queue(db, 'BRAY', SUN);
  ok('10. no stored title, an obvious first name: Mr. + surname (owner 2026-10-12)', /^Hi Mr\. Webb, /.test(itemOf(sq, noTitle)[0].draft));
  const unisex = delivery(raw, { name: 'Jordan Webb' });
  const sq2 = await queue(db, 'BRAY', SUN);
  ok('10. no stored title, an unisex first name: the first name, never Mr./Ms.', /^Hi Jordan, /.test(itemOf(sq2, unisex)[0].draft) && !/\b(Mr|Ms|Mrs)\./.test(itemOf(sq2, unisex)[0].draft));
  ok('    a stored title: title + surname', /^Hi Mr\. Webb, /.test(itemOf(sq, withTitle)[0].draft));
  const noName = delivery(raw, { name: 'The Smith Family' });
  const blocked = itemOf(await queue(db, 'BRAY', SUN), noName)[0];
  ok('    a household name with no title: no draft, CUSTOMER NAME REQUIRED (never a guessed greeting)', !blocked.draft && blocked.blocked_reason === 'CUSTOMER NAME REQUIRED', blocked.blocked_reason);
}

/* =================================================================== 11, 22-24. NO PLACEHOLDERS; THE LINK; NO STARS; NO INCENTIVE */
console.log('\n== 11, 22-24. every rendered text: finished, one link, no stars, no incentive ==');
{
  const { raw, db } = world();
  const a = delivery(raw, { name: 'Nancy Fields', title: 'Ms.' });
  const b = delivery(raw, { name: 'Pat Plain', service: 'DUMPED', driver: 'Conrad Fixture', completeAt: null });
  await send(db, 'BRAY', a, 'FOLLOW_UP_SENT', 'x');
  /* followup-seq-2: the review ask comes with a happy answer; Already left a review gets no text at all. */
  await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: a, outcome: 'ALL_GOOD' } });
  await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: b, review: 'ALREADY_REVIEWED' } });
  const q = await queue(db, 'BRAY', SUN);
  const texts = q.items.map((i) => i.draft).filter(Boolean);
  const review = itemOf(q, a)[0];
  eq('the steps: Happy brings the review request; Already left a review brings nothing today (no thank-you)',
    [review.type, itemOf(q, b).length], ['REVIEW_REQUEST', 0]);
  const thank = { draft: shareAskText({ customer_name: 'Pat Plain' }, 'BRAY') };
  const all = [...texts, reviewRequestText(), thank.draft];
  ok('11. no placeholder, bracket, em dash or half-written word in any of them', all.every((t) => typeof t === 'string' && !UNFINISHED.test(t)), all.filter((t) => UNFINISHED.test(t)));
  eq('22. the review text is Lyle\'s, word for word (followup-seq-2)', review.draft,
    "Thank you so much! Our goal this year is to be the top-rated firewood company in Georgia, and reviews make a huge difference for our high school crew.\n\nIf you have a minute, would you leave us a quick review? Thank you!\n\nhttps://g.page/r/CfjM3MezTkQxEBM/review");
  eq('22. the link is the one canonical constant', REVIEW_LINK, 'https://g.page/r/CfjM3MezTkQxEBM/review');
  eq('    and it appears exactly once in the request', review.draft.split(REVIEW_LINK).length - 1, 1);
  const server = [...walk(join(ROOT, 'functions')), ...walk(join(ROOT, 'operator')), ...walk(join(ROOT, 'workers'))]
    .filter((f) => /\.(m?js|html|css)$/.test(f)).filter((f) => /CfjM3MezTkQxEBM/.test(readFileSync(f, 'utf8'))).map((f) => f.replace(ROOT + '/', ''));
  eq('    and exactly one server/Operator file spells it', server, ['functions/_lib/review-request.mjs']);
  ok('23. no star or rating request in the request or the check-in',
    !/star|rating|rate us|five|5\b|great review|good review|positive/i.test(review.draft.replace(REVIEW_LINK, '') + ' ' + itemOf(await queue(db, 'BRAY', SUN), a).concat([]).map((i) => i.draft).join(' ')) &&
    !/star|rating|rate us|five|\b5\b/i.test(texts.join(' ')), review.draft);
  ok('24. no incentive wording to the customer (no discount, free, bonus, gift, credit, $, coupon, reward, enter to win)',
    !/discount|free|bonus|gift|credit|\$|coupon|reward|win\b|raffle|off your|% off/i.test(all.join(' ')), all.filter((t) => /discount|free|bonus|gift|credit|\$|coupon|reward/i.test(t)));
  ok('    nor a request for particular content (mention, driver, name)', !/mention|by name|driver/i.test(review.draft));
  ok('    step 3, the share ask, is Lyle\'s words: no incentive, nothing about the driver',
    /Thanks for supporting our students!\n\n\(404\) 698-1463\n\nhighschoolfirewood\.com$/.test(thank.draft) &&
    !/\$|free|discount|driver|Silas|Conrad/i.test(thank.draft), thank.draft);
}
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(dir + '/' + e.name) : [dir + '/' + e.name]);
}

/* =================================================================== 12-16. RECORDING AND THE SHARED TRUTH */
console.log('\n== 12-16. opening and copying record nothing; I SENT IT records; one truth for Bray and Lyle ==');
{
  const { raw, db } = world();
  const o = delivery(raw, { name: 'Nancy Fields' });
  await queue(db, 'BRAY', SUN); await queue(db, 'OPERATOR', SUN); await queue(db, 'BRAY', SUN);
  await call(orderApi, 'Get', db, { path: '/orders/' + o, who: 'BRAY', params: { orderId: o } }).catch(() => null);
  eq('12. reading the queue (what opening the sheet and copying do) writes no communication at all', raw.prepare('SELECT COUNT(*) n FROM communication_events').get().n, 0);
  const noConfirm = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: o, type: 'FOLLOW_UP_SENT' } });
  eq('12. and the server refuses to record a send nobody confirmed', noConfirm.status, 400);
  eq('   (still nothing recorded)', raw.prepare('SELECT COUNT(*) n FROM communication_events').get().n, 0);

  const text = itemOf(await queue(db, 'BRAY', SUN), o)[0].draft;
  const r = await send(db, 'BRAY', o, 'FOLLOW_UP_SENT', text);
  eq('13. I SENT IT records it', r.status, 200);
  const row = comms(raw, o, 'FOLLOW_UP_SENT');
  eq('    once, by Bray, with the words exactly as sent', [row.length, row[0].actor_id, row[0].body_text, row[0].status], [1, 'BRAY', text, 'SENT']);
  const lyle = await queue(db, 'OPERATOR', SUN);
  eq('14. Bray\'s send cleared the check-in for Lyle: his view now shows only the NEXT step for that delivery', itemOf(lyle, o).map((i) => i.type), ['REVIEW_REQUEST']);
  const again = await send(db, 'OPERATOR', o, 'FOLLOW_UP_SENT', text);
  ok('   and Lyle tapping I SENT IT for it too is told who sent it, recorded once', again.data.already === true && again.data.by === 'BRAY' && comms(raw, o, 'FOLLOW_UP_SENT').length === 1, again.data);

  const p = delivery(raw, { name: 'Pete Second' });
  await send(db, 'OPERATOR', p, 'FOLLOW_UP_SENT', itemOf(await queue(db, 'OPERATOR', SUN), p)[0].draft);
  eq('15. Lyle\'s send cleared it for Bray', itemOf(await queue(db, 'BRAY', SUN), p).map((i) => i.type), ['REVIEW_REQUEST']);
  eq('    recorded as Lyle', comms(raw, p, 'FOLLOW_UP_SENT')[0].actor_id, 'OPERATOR');
  await send(db, 'BRAY', o, 'REVIEW_REQUEST_SENT', REVIEW_LINK);
  const done = await queue(db, 'OPERATOR', SUN);
  eq('   a sent review request leaves both lists', itemOf(done, o).length + itemOf(await queue(db, 'BRAY', SUN), o).length, 0);
  const twice = await send(db, 'BRAY', o, 'REVIEW_REQUEST_SENT', REVIEW_LINK);
  ok('   and it is never recorded twice', twice.data.already === true && comms(raw, o, 'REVIEW_REQUEST_SENT').length === 1);

  /* 16. never two tasks for one delivery */
  const { raw: raw2, db: db2 } = world();
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(delivery(raw2, { name: 'Cust' + i + ' Test' }));
  await send(db2, 'BRAY', ids[0], 'FOLLOW_UP_SENT', 'x');                       // review step next
  await call(commsApi, 'Post', db2, { who: 'BRAY', body: { order_id: ids[1], review: 'ALREADY_REVIEWED' } });   // nothing until day 8
  await call(commsApi, 'Post', db2, { who: 'BRAY', body: { order_id: ids[2], outcome: 'PROBLEM' } });            // issue
  const q2 = await queue(db2, 'BRAY', SUN);
  const per = new Map();
  for (const it of q2.items) per.set(it.order_id, (per.get(it.order_id) || 0) + 1);
  ok('16. exactly one item per delivery across all three steps', [...per.values()].every((n) => n === 1) && per.size === q2.items.length, [...per.entries()]);
  eq('    a check-in done (waiting for their answer), already reviewed (nothing until day 8), and an issue each show their one step (or none)',
    [itemOf(q2, ids[0])[0].type, itemOf(q2, ids[0])[0].awaiting_answer, itemOf(q2, ids[1]).length, itemOf(q2, ids[2]).length],
    ['REVIEW_REQUEST', true, 0, 0]);
}

/* =================================================================== 17. OVERDUE WORDING */
console.log('\n== 17. an old delivery says when it really was, never "yesterday" ==');
{
  const { raw, db } = world();
  const o = delivery(raw, { name: 'Nancy Fields', day: SAT });
  const days = { [addDays(SAT, 1)]: ['yesterday', ''], [addDays(SAT, 2)]: ['on Saturday', '1 DAY OVERDUE'], [addDays(SAT, 6)]: ['on Saturday', '5 DAYS OVERDUE'],
    [addDays(SAT, 7)]: ['on May 17', '6 DAYS OVERDUE'], [addDays(SAT, 12)]: ['on May 17', '11 DAYS OVERDUE'] };
  for (const [today, [when, label]] of Object.entries(days)) {
    const it = itemOf(await queue(db, 'BRAY', today), o)[0];
    ok(today + ': "after your delivery ' + when + '." and ' + (label || 'no overdue label'), it && it.draft.includes('after your delivery ' + when + '.') && it.overdue_words === label &&
      (when === 'yesterday' || !/yesterday/.test(it.draft)), it && [it.draft.slice(60, 140), it.overdue_words]);
  }
  eq('   the pure words', [deliveredWhen('2031-05-17', '2031-05-22'), deliveredWhen('2031-05-17', '2031-05-24'), overdueWords(1), overdueWords(2)],
    ['on Saturday', 'on May 17', '1 DAY OVERDUE', '2 DAYS OVERDUE']);
  const window = await queue(db, 'BRAY', addDays(SAT, WINDOW_DAYS + 1));
  eq('   past the window it is no longer offered, and counted instead of vanishing', [window.items.length, window.expired_count], [0, 1]);
}

/* =================================================================== 18-20. THE ISSUE */
console.log('\n== 18-20. CUSTOMER HAS AN ISSUE: one case, ranked first; it pauses the request; resolving restores it ==');
{
  const T = businessToday(), Y = addDays(T, -1), D2 = addDays(T, -2);
  const { raw, db } = world();
  const hurt = delivery(raw, { name: 'Harriet Hurt', day: D2, completeAt: D2 + 'T18:00:00.000Z' });
  const calm = delivery(raw, { name: 'Calvin Calm', day: D2, completeAt: D2 + 'T18:05:00.000Z' });
  const y1 = delivery(raw, { name: 'Yolanda Y', day: Y, completeAt: Y + 'T18:00:00.000Z' });
  await send(db, 'BRAY', hurt, 'FOLLOW_UP_SENT', 'x');
  const first = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: hurt, outcome: 'PROBLEM' } });
  const second = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: hurt, outcome: 'PROBLEM' } });
  eq('18. exactly one service-recovery case, however many times it is tapped', [first.data.created, second.data.created, raw.prepare('SELECT COUNT(*) n FROM service_recovery WHERE original_order_id = ?').get(hurt).n], [true, false, 1]);
  const sr = raw.prepare('SELECT * FROM service_recovery WHERE original_order_id = ?').get(hurt);
  eq('    OPEN, with the money deliberately unresolved', [sr.status, sr.pricing_treatment], ['OPEN', 'UNRESOLVED']);

  const todayOf = async (who) => (await call(todayApi, 'Get', db, { path: '/today', who })).data;
  const bray = await todayOf('BRAY'), lyle = await todayOf('OPERATOR');
  const idx = (t, f) => (t.needs_you || []).findIndex(f);
  const iIssue = idx(bray, (n) => n.type === 'SERVICE_RECOVERY_DUE'), iDay = idx(bray, (n) => n.obligation_type === 'CUSTOMER_FOLLOW_UP');
  /* followups-card-1: the routine day-after texts are no longer a card in this list; they are the separate top card,
     and a customer with an open issue is not on it (the issue card is the one thing to do about them). */
  ok('18. on Bray\'s TODAY the issue card exists and says so; the day-after texts are not a list card any more', iIssue >= 0 && iDay === -1 &&
    /CUSTOMER HAS AN ISSUE/i.test(bray.needs_you[iIssue].title), [iIssue, iDay, bray.needs_you.map((n) => n.title)]);
  const fuCard = (await call(messagesApi, 'Get', db, { path: '/messages', who: 'BRAY', qs: '?view=followups' })).data;
  const fuIds = (fuCard.rows || []).concat((fuCard.older || {}).rows || []).map((r) => r.order_id);
  ok('    and the follow-ups card leaves Harriet out while her issue is open, and carries the others', !fuIds.includes(hurt) && fuIds.includes(calm) && fuIds.includes(y1), fuIds);
  ok('    and names who, and what to do', /Harriet/.test(bray.needs_you[iIssue].detail) && /Call them/.test(bray.needs_you[iIssue].recommended_action), bray.needs_you[iIssue]);
  const jIssue = idx(lyle, (n) => n.type === 'SERVICE_RECOVERY_DUE'), jDay = idx(lyle, (n) => n.obligation_type === 'CUSTOMER_FOLLOW_UP');
  ok('    Lyle sees the issue too (he plans the make-good), and no day-after list card either', jIssue >= 0 && jDay === -1, [jIssue, jDay]);

  const q = await queue(db, 'BRAY', todayDate());
  eq('19. while it is open nobody is asked about a review: the delivery has NO item', itemOf(q, hurt).length, 0);
  const st = (await call(orderApi, 'Get', db, { path: '/orders/' + hurt, who: 'BRAY', params: { orderId: hurt } })).data.follow_up;
  eq('    and the order says why', [st.review_state, st.hold], ['ISSUE_OPEN', 'OPEN_SERVICE_ISSUE']);
  ok('    the others are untouched', itemOf(q, calm).length === 1 && itemOf(q, y1).length === 1);

  const res = await resolveRecovery(db, { id: sr.id, resolution: RESOLUTIONS.RESOLVED_WITH_CUSTOMER, actor: 'BRAY', now: NOW });
  ok('20. resolved by a person', res.ok === true, res);
  const after = await queue(db, 'BRAY', todayDate());
  eq('    the request is eligible again', itemOf(after, hurt).map((i) => i.type), ['REVIEW_REQUEST']);
  eq('    and it was NOT sent by itself', comms(raw, hurt, 'REVIEW_REQUEST_SENT').length, 0);
  ok('    first in line: HSF fixed something for them', after.items[0].order_id === hurt && after.items[0].urgent === true, after.items.map((i) => [i.order_id, i.urgent]));
}
function todayDate() { return businessToday(); }

/* =================================================================== 21. ALREADY REVIEWED: no text, then day 8 */
console.log('\n== 21. ALREADY REVIEWED stops the request; NO text (Lyle thanks them in Google); the share ask a week after the check-in ==');
{
  const { raw, db } = world();
  const o = delivery(raw, { name: 'Nancy Fields', title: 'Ms.' });
  await send(db, 'BRAY', o, 'FOLLOW_UP_SENT', 'x');
  /* The send is stamped with the real clock; these fixtures live in 2031, so the check-in is put on the fixture Sunday. */
  raw.prepare("UPDATE communication_events SET occurred_at = ? WHERE order_id = ? AND type = 'FOLLOW_UP_SENT'").run(SUN + 'T14:00:00.000Z', o);
  const before = itemOf(await queue(db, 'BRAY', SUN), o)[0];
  eq('before: waiting for their answer, no words yet', [before.type, before.awaiting_answer, before.draft], ['REVIEW_REQUEST', true, null]);
  const mark = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: o, review: 'ALREADY_REVIEWED' } });
  eq('Already left a review (not a send, so no confirm needed)', mark.status, 200);
  eq('   nothing to send today: no review ask, no thank-you', [itemOf(await queue(db, 'BRAY', SUN), o).length, itemOf(await queue(db, 'OPERATOR', SUN), o).length], [0, 0]);
  const m2 = await call(commsApi, 'Post', db, { who: 'OPERATOR', body: { order_id: o, review: 'ALREADY_REVIEWED' } });
  ok('   marking it twice records one mark', m2.data.already === true && comms(raw, o, 'REVIEW_ALREADY_REVIEWED').length === 1);
  const st = (await call(orderApi, 'Get', db, { path: '/orders/' + o, params: { orderId: o } })).data.follow_up;
  eq('   the order says the share ask comes a week after the check-in', [st.hold, st.referral.share_due], ['SHARE_LATER', addDays(SUN, 7)]);
  eq('   six days after the check-in: still nothing', itemOf(await queue(db, 'BRAY', addDays(SUN, 6)), o).length, 0);
  const it = itemOf(await queue(db, 'BRAY', addDays(SUN, 7)), o);
  eq('   seven days after it (day 8): step 3, the share ask', it.map((i) => i.type), ['REFERRAL_ASK']);
  eq('   in Lyle\'s words, signed by Bray', it[0].draft, shareAskText({ customer_name: 'Nancy Fields', title: 'Ms.' }, 'BRAY'));
  ok('   "it\'s Bray"', /^Hi Ms\. Fields, it's Bray with High School Firewood\. Hope you've been enjoying your firewood this past week!/.test(it[0].draft), it[0].draft);
  eq('   and Lyle sees it signed by Lyle', itemOf(await queue(db, 'OPERATOR', addDays(SUN, 7)), o)[0].draft, shareAskText({ customer_name: 'Nancy Fields', title: 'Ms.' }, 'OPERATOR'));
  const sent = await send(db, 'BRAY', o, 'REFERRAL_ASK_SENT', it[0].draft);
  eq('sending it records it', sent.status, 200);
  eq('   and then nothing is owed for that delivery', itemOf(await queue(db, 'BRAY', addDays(SUN, 7)), o).length, 0);
  eq('   a second share ask is refused as already sent', (await send(db, 'OPERATOR', o, 'REFERRAL_ASK_SENT', 'x')).data.already, true);
  eq('   no review request and no thank-you was ever recorded for them', comms(raw, o, 'REVIEW_REQUEST_SENT').length + comms(raw, o, 'THANK_YOU_SENT').length, 0);

  /* a MATCHED review does the same without anybody marking it (no check-in: day 8 counts from the delivery) */
  const m = delivery(raw, { name: 'Mara Matched' });
  ins(raw, 'review_events', { id: 'rev_m', source: 'GOOGLE', rating: 5, imported_at: NOW });
  ins(raw, 'review_matches', { id: 'mat_m', review_event_id: 'rev_m', order_id: m, status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: NOW });
  eq('a review MATCHED to a delivery: no thank-you text, the share ask on day 8', [itemOf(await queue(db, 'BRAY', SUN), m).length,
    itemOf(await queue(db, 'BRAY', addDays(SAT, 8)), m).map((i) => i.type)], [0, ['REFERRAL_ASK']]);
  const poor = delivery(raw, { name: 'Pia Poor' });
  ins(raw, 'review_events', { id: 'rev_p', source: 'GOOGLE', rating: 2, imported_at: NOW });
  ins(raw, 'review_matches', { id: 'mat_p', review_event_id: 'rev_p', order_id: poor, status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: NOW });
  ok('   a poor review never gets a cheerful text (it has its own real-reply card), and no share ask',
    !itemOf(await queue(db, 'BRAY', addDays(SAT, 8)), poor).some((i) => i.type === 'THANK_YOU' || i.type === 'REFERRAL_ASK'));
  const driverSaid = delivery(raw, { name: 'Dora Door', review: { outcome: 'ALREADY REVIEWED', detail: '' } });
  ok('   a customer who told the driver they had reviewed is not asked, and gets no text that day', !itemOf(await queue(db, 'BRAY', SUN), driverSaid).length);
}

/* =================================================================== the driver at the door */
console.log('\n== the driver asking in person is context, never a block ==');
{
  const { raw, db } = world();
  const asked = delivery(raw, { name: 'Alice Asked', review: { outcome: 'ASKED', detail: 'SCANNED' } });
  const declined = delivery(raw, { name: 'Dec Lined', review: { outcome: 'ASKED', detail: 'NO_COMMIT' } });
  for (const id of [asked, declined]) await send(db, 'BRAY', id, 'FOLLOW_UP_SENT', 'x');
  const q = await queue(db, 'BRAY', SUN);
  const it = itemOf(q, asked)[0];
  ok('asked in person: the request is still offered', it && it.type === 'REVIEW_REQUEST', it && it.type);
  ok('   with the context shown', /Silas asked in person yesterday, and they opened the review page\./.test(it.in_person_says), it.in_person_says);
  const dec = itemOf(q, declined)[0];
  ok('declined at the door: no review words, only How did they answer? (it decides step 3)', dec && dec.awaiting_answer && !dec.draft, dec);
}

/* =================================================================== the review link the driver already sent */
console.log('\n== the driver already texted the review link: no second ask, only ALREADY REVIEWED / NOT NOW (S-12) ==');
{
  const { raw, db } = world();
  const TUE = '2031-05-20';
  const qr = delivery(raw, { name: 'Quinn Readyqr', review: { outcome: 'ASKED', detail: '' } });                 // THEY'RE READY, QR shown
  const scanned = delivery(raw, { name: 'Sam Scanned', review: { outcome: 'ASKED', detail: 'SCANNED' } });
  const nophone = delivery(raw, { name: 'Nora Nophone', review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });  // DIDN'T HAVE THEIR PHONE: link texted
  const absent = delivery(raw, { name: 'Abe Absent', review: { outcome: 'ASKED', detail: '', link_sent_at: SAT + 'T20:30:00.000Z' } });   // the absent thank-you carried the link
  const unsent = delivery(raw, { name: 'Una Unsent', review: { outcome: 'ASKED', detail: 'NEEDS_LINK', link_sent: false } });             // the driver says it did not go
  const declined = delivery(raw, { name: 'Dee Declined', review: { outcome: 'ASKED', detail: 'NO_COMMIT' } });
  const unknownDriver = delivery(raw, { name: 'Ula Unknown', completeAt: null, review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });

  /* The check-in comes first, for everybody; the link only changes the review step after it. */
  const q0 = await queue(db, 'BRAY', MON);
  eq('the check-in is still due for the customer the driver sent the link to (the link changes only the review step)',
    [itemOf(q0, nophone).map((i) => i.type), itemOf(q0, nophone).map((i) => !!i.draft)], [['FOLLOW_UP'], [true]]);
  for (const id of [qr, scanned, nophone, absent, unsent, declined, unknownDriver]) await send(db, 'BRAY', id, 'FOLLOW_UP_SENT', 'x');
  const q = await queue(db, 'BRAY', TUE);

  for (const [label, id] of [['ready, QR shown', qr], ['scanned on the spot', scanned], ['the driver said they would, then un-sent it', unsent]]) {
    const it = itemOf(q, id)[0];
    ok(label + ': NOT a sent link; waiting for their answer, no words until Happy', it && it.type === 'REVIEW_REQUEST' && !it.link_already_sent && it.awaiting_answer && !it.draft, it);
  }
  ok('asked but declined at the door: no review words', itemOf(q, declined).every((i) => !i.draft));
  await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: qr, outcome: 'ALL_GOOD' } });
  ok('   QR shown, then Happy: the review ask with its words', !!(itemOf(await queue(db, 'BRAY', TUE), qr)[0] || {}).draft);

  const nop = itemOf(q, nophone)[0];
  ok('did not have their phone, link texted: the review request is not due again, no words are prepared', nop && nop.type === 'REVIEW_REQUEST' && nop.link_already_sent === true && !nop.draft && !nop.auto_draft, nop);
  eq('   the context says who sent it and when', nop.in_person_says, 'Review link already sent by Silas on Saturday.');
  ok('   and it is not blocked, has no text button and no phone-or-name fix', !nop.blocked_reason && !nop.primary, { b: nop.blocked_reason, p: nop.primary });
  eq('   the order sheet says the same', (await call(orderApi, 'Get', db, { path: '/orders/' + nophone, params: { orderId: nophone } })).data.follow_up.review_state, 'LINK_ALREADY_SENT');

  const abs = itemOf(q, absent)[0];
  ok('an absent-customer thank-you that carried the link (the driver stamped it): a sent link', abs && abs.link_already_sent === true && !abs.draft, abs);
  eq('   said on the day the driver stamped', abs.in_person_says, 'Review link already sent by Silas on Saturday.');

  const unk = itemOf(q, unknownDriver)[0];
  ok('a delivery the app never saw: the driver is not named', unk && unk.link_already_sent === true && /^Review link already sent by the driver /.test(unk.in_person_says), unk && unk.in_person_says);

  /* The yesterday wording. */
  {
    const { raw: r2, db: d2 } = world();
    const y = delivery(r2, { name: 'Yves Yesterday', review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });
    await send(d2, 'BRAY', y, 'FOLLOW_UP_SENT', 'x');
    eq('   (check-in done) the review step on Sunday', itemOf(await queue(d2, 'BRAY', SUN), y).map((i) => i.in_person_says), ['Review link already sent by Silas yesterday.']);
  }

  /* The two things that are left: ALREADY REVIEWED stops it and makes one thank-you due; NOT NOW holds it until tomorrow. */
  await call(commsApi, 'Post', db, { path: '/comms', who: 'BRAY', body: { order_id: nophone, review: 'NOT_NOW', as_of: TUE } });
  eq('NOT NOW holds it for today', itemOf(await queue(db, 'BRAY', TUE), nophone).length, 0);
  const back = itemOf(await queue(db, 'BRAY', '2031-05-21'), nophone)[0];
  ok('   and it comes back tomorrow, still with nothing to send', back && back.link_already_sent && !back.draft, back);
  await call(commsApi, 'Post', db, { path: '/comms', who: 'BRAY', body: { order_id: nophone, review: 'ALREADY_REVIEWED' } });
  const afterReviewed = itemOf(await queue(db, 'BRAY', '2031-05-21'), nophone);
  ok('ALREADY REVIEWED: the request is gone, and no thank-you is owed (followup-seq-2)', !afterReviewed.some((i) => i.type === 'THANK_YOU' || i.type === 'REVIEW_REQUEST'), afterReviewed.map((i) => i.type));

  /* A person who already recorded the request as sent keeps the older stage (REQUEST_SENT outranks the driver's link). */
  const both = delivery(raw, { name: 'Bo Both', review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });
  await send(db, 'BRAY', both, 'FOLLOW_UP_SENT', 'x');
  await send(db, 'BRAY', both, 'REVIEW_REQUEST_SENT', 'x');
  eq('a request HSF already recorded as sent is simply done', itemOf(await queue(db, 'BRAY', TUE), both).length, 0);
}

/* =================================================================== states: skip, snooze, not now */
console.log('\n== states: SKIPPED, SNOOZED (until tomorrow), NOT NOW, and the window ==');
{
  const { raw, db } = world();
  const o = delivery(raw, { name: 'Nancy Fields' });
  const noReason = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: o, skip: true } });
  eq('a skip with no reason is refused', noReason.status, 400);
  const sn = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: o, snooze: true, as_of: SUN } });
  eq('SNOOZE holds the whole delivery until the next business day', [sn.data.snoozed, sn.data.until], [true, MON]);
  eq('   gone from Sunday for both', [itemOf(await queue(db, 'BRAY', SUN), o).length, itemOf(await queue(db, 'OPERATOR', SUN), o).length], [0, 0]);
  eq('   back on Monday as the check-in, 1 DAY OVERDUE', itemOf(await queue(db, 'BRAY', MON), o).map((i) => [i.type, i.overdue_words]), [['FOLLOW_UP', '1 DAY OVERDUE']]);
  const skip = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: o, skip: true, reason: 'Spoke to her at the barn' } });
  eq('SKIP with a reason is a decision, kept', [skip.status, comms(raw, o, 'FOLLOW_UP_SKIPPED')[0].body_text], [200, 'Spoke to her at the barn']);
  eq('   the check-in is done, the review request is next, and nothing is "sent"', [itemOf(await queue(db, 'BRAY', MON), o).map((i) => i.type), comms(raw, o, 'FOLLOW_UP_SENT').length], [['REVIEW_REQUEST'], 0]);
  const nn = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: o, review: 'NOT_NOW', as_of: MON } });
  eq('NOT NOW holds the review request until tomorrow', [nn.data.until, itemOf(await queue(db, 'BRAY', MON), o).length], [addDays(MON, 1), 0]);
  eq('   and it comes back', itemOf(await queue(db, 'BRAY', addDays(MON, 1)), o).map((i) => i.type), ['REVIEW_REQUEST']);
  const bad = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: o, review: 'MAYBE' } });
  eq('an unknown review answer is refused', bad.status, 400);
}

/* =================================================================== the owner and the ranking */
console.log('\n== the owner: one follow-ups card for Bray AND Lyle, on top, never cut (followups-card-1) ==');
{
  eq('the day-after obligation (the morning push) is Lyle\'s (lyle-texts-1: he texts customers)', ownerOf({ type: 'OBLIGATION_CUSTOMER_FOLLOW_UP' }).owner, OWNERS.LYLE);
  eq('   and so are thanking a reviewer and answering a poor review; matching a reviewer stays Bray\'s', ['OBLIGATION_THANK_REVIEWER', 'OBLIGATION_MATCH_REVIEWER', 'OBLIGATION_REVIEW_SERVICE_FOLLOW_UP']
    .map((t) => ownerOf({ type: t }).owner), [OWNERS.LYLE, OWNERS.BRAY, OWNERS.LYLE]);
  const T = businessToday(), Y = addDays(T, -1);
  const { raw, db } = world();
  delivery(raw, { name: 'Nancy Fields', day: Y, completeAt: Y + 'T18:00:00.000Z' });
  delivery(raw, { name: 'Oscar Older', day: addDays(T, -3), completeAt: addDays(T, -3) + 'T18:00:00.000Z' });
  const bray = (await call(todayApi, 'Get', db, { path: '/today', who: 'BRAY' })).data;
  const lyle = (await call(todayApi, 'Get', db, { path: '/today', who: 'OPERATOR' })).data;
  ok('neither TODAY carries the old DAY-AFTER TEXTS line (it was Bray\'s only)', ![bray, lyle].some((t) => (t.needs_you || []).some((n) => n.obligation_type === 'CUSTOMER_FOLLOW_UP')));
  const cardOf = async (who) => (await call(messagesApi, 'Get', db, { path: '/messages', who, qs: '?view=followups' })).data;
  const cb = await cardOf('BRAY'), cj = await cardOf('OPERATOR');
  eq('Bray\'s card: yesterday\'s one text, and one older line', [cb.title, cb.older.words], ['Yesterday\'s deliveries: 1 follow-up text', '1 older follow-up']);
  eq('   Lyle\'s card is the same rows', cj.rows.concat(cj.older.rows).map((r) => r.key), cb.rows.concat(cb.older.rows).map((r) => r.key));
  ok('   signed Bray for whoever is looking (owner 11/10)', /this is Bray/.test(cj.rows[0].draft) && /this is Bray/.test(cb.rows[0].draft) && !/Lyle/.test(cj.rows[0].draft), [cj.rows[0].draft, cb.rows[0].draft]);

  /* a busy TODAY: more than the forty-card cap of routine WARN cards; the card is not in that list, so nothing can cut it */
  for (let i = 0; i < 48; i++) {
    ins(raw, 'operator_obligations', { id: 'obl_busy_' + i, type: 'GET_TRUCK_INFO', entity_type: 'truck', entity_id: 'trk_busy_' + i,
      urgency: 'NORMAL', summary: 'Measure truck ' + i, detail: 'x', created_at: NOW, data_mode: 'PRODUCTION' });
  }
  const busy = (await call(todayApi, 'Get', db, { path: '/today', who: 'BRAY' })).data;
  const busyTrucks = (busy.needs_you || []).filter((n) => n.obligation_type === 'GET_TRUCK_INFO').length;
  const busyCard = await cardOf('BRAY');
  ok('on a busy TODAY (' + busyTrucks + ' other cards) the follow-ups card still lists both', busyCard.owed === 2 && busyCard.rows.length === 1, busyCard.title);
  ok('   (and the cap really was in play)', busyTrucks >= 40 || (busy.needs_more || busy.more || 0) > 0 || (busy.needs_you || []).length >= 40, (busy.needs_you || []).length);
}

/* =================================================================== the sequence: wait, Happy, review ask; a week later, share */
console.log('\n== followup-seq-2: waiting for the answer, Happy then the review text (found later), day 8 the share ask, once a season; the door; the names ==');
{
  const { raw, db } = world();
  const leadsApi = await import('../../functions/api/operator/referral-leads.js');
  const doorNote = (id, payload, at = SAT + 'T19:02:00.000Z') => ins(raw, 'completion_events', { event_id: 'note_' + id,
    route_stop_id: 'stp_' + id, event_type: 'NOTE', event_payload_json: JSON.stringify({ kind: 'REFERRAL_ASK', at, ...payload }),
    client_created_at: at, server_received_at: at });
  const mark = (id) => call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: id, review: 'ALREADY_REVIEWED' } });
  /* Sends are stamped with the real clock; these fixtures live in 2031, so each is put on its fixture day. */
  const pin = (id, type, at) => raw.prepare('UPDATE communication_events SET occurred_at = ? WHERE order_id = ? AND type = ?').run(at, id, type);
  const TUE = addDays(SUN, 2), DAY8 = addDays(SUN, 7);

  /* One customer, the whole way. */
  const first = delivery(raw, { name: 'Rhea Repeat', phone: '404-555-7001', day: SAT });
  await send(db, 'BRAY', first, 'FOLLOW_UP_SENT', 'x'); pin(first, 'FOLLOW_UP_SENT', SUN + 'T14:00:00.000Z');
  const waiting = itemOf(await queue(db, 'BRAY', MON), first)[0];
  ok('after the check-in she stays on Follow-up texts, WAITING FOR THEIR ANSWER, with no words to send',
    waiting && waiting.type === 'REVIEW_REQUEST' && waiting.awaiting_answer === true && !waiting.draft && !waiting.blocked_reason && /^Waiting for their answer/.test(waiting.why_due), waiting);
  ok('   still there two days later, when her reply comes', (itemOf(await queue(db, 'BRAY', TUE), first)[0] || {}).awaiting_answer === true);
  const happy = await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: first, outcome: 'ALL_GOOD' } });
  eq('Happy is recorded (not a send)', happy.status, 200);
  const ask = itemOf(await queue(db, 'BRAY', TUE), first)[0];
  eq('   and the review text is right there', [ask.type, ask.awaiting_answer, ask.draft], ['REVIEW_REQUEST', false, reviewRequestText()]);
  eq('   Lyle finds the same text', itemOf(await queue(db, 'OPERATOR', TUE), first)[0].draft, reviewRequestText());
  await send(db, 'BRAY', first, 'REVIEW_REQUEST_SENT', ask.draft);
  eq('the review ask sent: nothing owed until a week after the check-in', [itemOf(await queue(db, 'BRAY', TUE), first).length,
    itemOf(await queue(db, 'BRAY', addDays(SUN, 6)), first).length], [0, 0]);
  const share = itemOf(await queue(db, 'BRAY', DAY8), first);
  eq('   exactly seven days after the check-in: the share ask', share.map((i) => [i.type, i.draft]), [['REFERRAL_ASK', shareAskText({ customer_name: 'Rhea Repeat' }, 'BRAY')]]);
  await send(db, 'BRAY', first, 'REFERRAL_ASK_SENT', share[0].draft); pin(first, 'REFERRAL_ASK_SENT', DAY8 + 'T15:00:00.000Z');
  eq('   sent once', comms(raw, first, 'REFERRAL_ASK_SENT').length, 1);
  const second = delivery(raw, { name: 'Rhea Repeat', phone: '(404) 555-7001', day: MON });
  await mark(second);
  ok('a second delivery the same season: never asked twice',
    !itemOf(await queue(db, 'BRAY', addDays(MON, 9)), second).some((i) => i.type === 'REFERRAL_ASK') &&
    (await followUpFor(db, raw.prepare('SELECT * FROM orders WHERE id = ?').get(second), { today: addDays(MON, 9) })).referral.stage === 'ASKED_THIS_SEASON');

  /* A problem never gets day 8. */
  const sore = delivery(raw, { name: 'Sol Sore', phone: '404-555-7009' });
  await send(db, 'BRAY', sore, 'FOLLOW_UP_SENT', 'x'); pin(sore, 'FOLLOW_UP_SENT', SUN + 'T14:00:00.000Z');
  await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: sore, outcome: 'PROBLEM' } });
  raw.prepare("UPDATE service_recovery SET status = 'FULFILLED' WHERE original_order_id = ?").run(sore);
  await call(commsApi, 'Post', db, { who: 'BRAY', body: { order_id: sore, outcome: 'ALL_GOOD' } });
  for (const d of [DAY8, addDays(SUN, 10), addDays(SUN, 20)]) {
    ok('a problem case never gets the share ask, even after a later Happy (' + d + ')', !itemOf(await queue(db, 'BRAY', d), sore).some((i) => i.type === 'REFERRAL_ASK'));
  }

  /* The driver asked at the door. */
  const yes = delivery(raw, { name: 'Yara Yes', phone: '404-555-7002' });
  doorNote(yes, { answer: 'YES', sent: true });
  const no = delivery(raw, { name: 'Noel No', phone: '404-555-7003' });
  doorNote(no, { answer: 'NO', sent: false });
  await mark(yes); await mark(no);
  const fy = (await call(orderApi, 'Get', db, { path: '/orders/' + yes, params: { orderId: yes } })).data.follow_up;
  eq('door yes: "Asked at the door: said yes", the names question open at once, no text today',
    [fy.referral.door_words, fy.referral.names_open, fy.text], ['Asked at the door: said yes.', true, null]);
  eq('   and the day-8 card still comes', itemOf(await queue(db, 'BRAY', addDays(SAT, 8)), yes).map((i) => i.type), ['REFERRAL_ASK']);
  const fn = (await call(orderApi, 'Get', db, { path: '/orders/' + no, params: { orderId: no } })).data.follow_up;
  eq('door no: "Asked at the door: said no", no names question', [fn.referral.door_words, fn.referral.names_open], ['Asked at the door: said no.', false]);
  eq('   and no day-8 card', itemOf(await queue(db, 'BRAY', addDays(SAT, 8)), no).length, 0);

  /* They gave us names. */
  const add = await call(commsApi, 'Post', db, { who: 'OPERATOR', body: { order_id: yes, referral_leads: [
    { name: 'Sarah Jones', phone: '404-555-8801' }, { name: 'Tom Hill', phone: '(770) 555-8802' }, { name: 'No Number', phone: '12' }] } });
  eq('two leads saved, the one without a real number refused', [add.status, add.data.referral_leads.added.length, add.data.referral_leads.refused.length], [200, 2, 1]);
  const again = await call(commsApi, 'Post', db, { who: 'OPERATOR', body: { order_id: yes, referral_leads: [{ name: 'Sarah J', phone: '4045558801' }] } });
  eq('the same number again is not a second lead', [again.data.referral_leads.added.length, again.data.referral_leads.already.length], [0, 1]);
  const rows = raw.prepare("SELECT * FROM communication_events WHERE type = 'REFERRAL_LEAD' ORDER BY occurred_at").all();
  ok('each lead is a REFERRAL_LEAD on the referring order, OPEN, sent by nobody', rows.length === 2 && rows.every((r) => r.order_id === yes && r.status === 'OPEN' && r.channel === 'NONE'), rows);
  const list = (who) => call(leadsApi, 'Get', db, { path: '/referral-leads', who });
  const lj = (await list('OPERATOR')).data, lb = (await list('BRAY')).data;
  eq('Referral leads lists both, with who referred them', lj.leads.map((l) => [l.name, l.referred_by]), [['Sarah Jones', 'Yara Yes'], ['Tom Hill', 'Yara Yes']]);
  eq('the first text, signed by Lyle', lj.leads[0].draft, 'Hi Sarah, this is Bray with High School Firewood. Yara Yes thought you might be interested in firewood.\n\n' +
    'We are a local high school crew that delivers and stacks firewood. Call or text (404) 698-1463, or order online:\n\nhighschoolfirewood.com');
  ok('   and by Bray for Bray', /^Hi Sarah, this is Bray with High School Firewood\./.test(lb.leads[0].draft), lb.leads[0].draft);
  ok('   no discount, nothing about a driver, nothing unfinished', lj.leads.every((l) => !/discount|free|\$|driver/i.test(l.draft) && !UNFINISHED.test(l.draft)));
  const fy2 = (await call(orderApi, 'Get', db, { path: '/orders/' + yes, params: { orderId: yes } })).data.follow_up;
  eq('the customer\'s card lists the names they gave', fy2.referral.leads.map((l) => [l.name, l.status]), [['Sarah Jones', 'OPEN'], ['Tom Hill', 'OPEN']]);

  const close = (who, body) => call(leadsApi, 'Post', db, { path: '/referral-leads', who, body });
  eq('I sent it needs confirm_sent', (await close('OPERATOR', { lead_id: lj.leads[0].id, action: 'SENT', body_text: lj.leads[0].draft })).status, 400);
  const sent = await close('OPERATOR', { lead_id: lj.leads[0].id, action: 'SENT', body_text: lj.leads[0].draft, confirm_sent: true });
  eq('I sent it closes the lead for both', [sent.status, sent.data.status], [200, 'TEXTED']);
  eq('   a second tap (Bray) is told it is done', (await close('BRAY', { lead_id: lj.leads[0].id, action: 'SENT', body_text: 'x', confirm_sent: true })).data.already, true);
  await close('BRAY', { lead_id: lj.leads[1].id, action: 'SKIP' });
  eq('Skip closes the other; nothing is left to text', (await list('BRAY')).data.count, 0);
  const kept = JSON.parse(raw.prepare('SELECT body_text FROM communication_events WHERE id = ?').get(lj.leads[0].id).body_text);
  ok('the words Lyle sent are kept on the lead, with who and when', kept.text === lj.leads[0].draft && kept.texted_by === 'OPERATOR' && !!kept.texted_at, kept);
  eq('no SENT row is written on the referrer\'s order for a friend\'s text', raw.prepare(
    "SELECT COUNT(*) n FROM communication_events WHERE order_id = ? AND status = 'SENT' AND type LIKE 'REFERRAL%'").get(yes).n, 0);
}

/* =================================================================== the 24-hour path is gone */
console.log('\n== the 24-hour path is deleted, not switched off ==');
{
  ok('follow-up.mjs (COMPLETE + 24 hours) does not exist', !existsSync(join(ROOT, 'functions/_lib/follow-up.mjs')));
  const read = (f) => readFileSync(join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('messages-due.js no longer feeds follow-ups', !/follow/i.test(read('functions/api/operator/messages-due.js')));
  ok('today.js no longer reads a per-stop follow-up list', !/followUpsDue|saysAboutFollowUp|CUSTOMER_FOLLOW_UP_DUE/.test(read('functions/api/operator/today.js')));
  ok('the 24-hour obligation type is gone from ownership and the concern map', !/CUSTOMER_FOLLOW_UP_DUE/.test(read('functions/_lib/task-ownership.mjs') + read('functions/_lib/customer-concern.mjs')));
  ok('the notifier keeps no follow-up flag', !/PUSH_FOLLOW_UPS|followUpsDue/.test(read('workers/notifier/index.mjs')));
  ok('the legacy one-message review ask and its eligibility function are gone', !/reviewRequestFor|addressCustomer/.test(read('functions/_lib/review-request.mjs')));
  ok('no Operator code or server file mentions the three-step consent (permission/link)', !/PERMISSION_YES|REVIEW_PERMISSION|REVIEW_LINK_SENT|review_answer|review-step/.test(
    [read('functions/api/operator/comms.js'), read('functions/_lib/review-consent.mjs'), read('operator/operator.js')].join('\n')));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
