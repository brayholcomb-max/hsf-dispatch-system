/* THE DAY AFTER A DELIVERY, ONE DELIVERY AT A TIME (P5A 2026-09-20; one system, day-after-1 2026-10-11).
 *
 * The owner asked that every completed delivery get a copy-ready text the next day, so a customer hears
 * from a person. Four things this suite holds down:
 *
 *   1. HSF NEVER SENDS. The words are prepared; a person sends them and says so afterwards.
 *   2. THE CHECK-IN IS NOT THE REVIEW REQUEST. They are two steps of one delivery, the check-in first, and
 *      a customer with an open issue gets neither (the case is the one thing to do about them).
 *   3. IT CLOSES. Whatever reason a step stops being due (sent, skipped, answered, expired, archived, an
 *      open case) it stops being offered, and the obligation closes with it.
 *   4. THE WORDS ARE THE OWNER'S, finished, with nothing invented.
 *
 * The full flow (timing, sender, driver, stacked/dumped, shared truth, ranking, the review request and the
 * thank-you) is day-after-flow.test.mjs; this suite is the per-delivery rules.
 *
 *   node tests/backend/customer-follow-up.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { followUpFor, followUpQueue, followUpsSettled, followUpText, outcomeWords, queueTitle,
         OUTCOMES, FOLLOW_UP_SENT, FOLLOW_UP_SKIPPED, WINDOW_DAYS, STEPS }
  from '../../functions/_lib/customer-follow-up.mjs';
import { REVIEW_LINK } from '../../functions/_lib/review-request.mjs';
import { addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 350) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2026-09-19T12:00:00.000Z';
const TODAY = '2026-09-20';          // a Sunday
const YESTERDAY = '2026-09-19';      // the Saturday it was delivered
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_f', rev: 1, active: 1, created_at: ts, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
const driver = (raw, name) => {
  const id = 'drv_f' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  return id;
};
const order = (raw, { status = 'COMPLETED', name = 'Gregory Jones', date = YESTERDAY, archived = null, service = 'STACKED', title = null } = {}) => {
  const id = 'ord_f' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'fk' + seq, customer_name: name, title,
    phone: '(555) 420-' + String(1000 + seq), address: (10 + seq) + ' Follow Rd, Ball Ground, GA',
    package: 'JUNIOR', service, order_status: status, requested_date: date,
    planned_date: date, archived_at: archived,
    amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  return id;
};
const rowOf = (raw, id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
/* A delivery the app actually saw, on a given date (completed at 1:30 PM Eastern). */
const delivered = (raw, orderId, driverId, date = YESTERDAY, payload = '{}') => {
  const existing = raw.prepare('SELECT id FROM routes WHERE route_date = ? AND driver_id = ?').get(date, driverId);
  let rid = existing && existing.id;
  if (!rid) {
    rid = 'rte_f' + (++seq);
    ins(raw, 'routes', { id: rid, route_date: date, driver_id: driverId, status: 'APPROVED',
      version: 1, created_at: ts, updated_at: ts });
  }
  const sid = 'stp_f' + (++seq);
  ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: orderId, stop_sequence: seq,
    status: 'COMPLETE', created_at: ts, updated_at: ts });
  ins(raw, 'completion_events', { event_id: 'ev_f' + (++seq), route_stop_id: sid,
    event_type: 'COMPLETE', event_payload_json: payload,
    client_created_at: date + 'T17:30:00.000Z', server_received_at: date + 'T17:30:00.000Z' });
  return sid;
};
const comm = (raw, orderId, type, at = TODAY + 'T09:00:00.000Z', status = 'SENT', body = null) =>
  ins(raw, 'communication_events', { id: 'ce_f' + (++seq), order_id: orderId, type,
    channel: 'SMS', status, body_text: body, actor_type: 'OPERATOR', actor_id: 'operator',
    occurred_at: at, created_at: at });
const stateOf = (db, raw, id, today = TODAY, actor = 'BRAY') => followUpFor(db, rowOf(raw, id), { today, actor });

console.log('\n== the day after a real delivery ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  const f = await stateOf(db, raw, o);
  ok('it is owed, as the check-in', f.eligible === true && f.step === STEPS.FOLLOW_UP, f);
  ok('  and the words are ready', typeof f.text === 'string' && f.text.length > 40, f.text);
  ok('  addressed by the one helper (no title recorded, an obvious first name: Mr. + last name)', f.text.startsWith('Hi Mr. Jones, '), f.text);
  ok('  naming the driver the app actually saw deliver it', /your experience with Bowman\?/.test(f.text), f.text);
  ok('  asking about the firewood, the stacking and the driver, then what could be better',
     /How did everything go with the firewood, the stacking, and your experience with Bowman\? Is there anything we could have done better\?$/.test(f.text), f.text);
  ok('  and mentioning no review and no link', !/review|g\.page/i.test(f.text), f.text);
  ok('  and it is NOT the review request', !f.text.includes(REVIEW_LINK), f.text);
  ok('  HSF sending it is stated as something it does not do', /never sent by HSF/i.test(f.policy), f.policy);
}

console.log('\n== the same afternoon is not "the day after" ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, { date: TODAY });
  delivered(raw, o, b, TODAY);
  const f = await stateOf(db, raw, o);
  eq('too soon, and it says so', f.hold, 'TOO_SOON');
  eq('  so it is not offered', f.eligible, false);
}

console.log('\n== an old delivery stays due and says how late; past the window it is counted, not dropped ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const within = addDays(TODAY, -20);
  const oWithin = order(raw, { date: within, name: 'Wendy Within' }); delivered(raw, oWithin, b, within);
  const f = await stateOf(db, raw, oWithin);
  ok('three weeks old is still offered (production had real customers there)', f.eligible === true, f);
  eq('  and says exactly how late', f.overdue_words, '19 DAYS OVERDUE');
  ok('  with the real date in the text, never "yesterday"', /after your delivery on August 31\./.test(f.text) && !/yesterday/.test(f.text), f.text);
  const gone = addDays(TODAY, -(WINDOW_DAYS + 4));
  const oGone = order(raw, { date: gone, name: 'Gina Gone' }); delivered(raw, oGone, b, gone);
  const g = await stateOf(db, raw, oGone);
  eq('past the window it is not offered', g.eligible, false);
  eq('  and it says why', g.hold, 'EXPIRED');
  const q = await followUpQueue(db, { today: TODAY });
  eq('  the queue offers only the one still in the window', q.items.map((i) => i.order_id), [oWithin]);
  eq('  and COUNTS the one it no longer offers', q.expired_count, 1);
  ok('  without pretending it was handled', g.sent_at === null && g.skipped_at === null, g);
}

console.log('\n== the driver is named only when the app SAW them deliver it ==');
{
  const { raw, db } = world();
  const c = driver(raw, 'Conrad Smith');
  const o = order(raw, { name: 'Xavier Quinn' });
  /* On his route, no completion event: an off-app day. */
  ins(raw, 'routes', { id: 'rte_fx', route_date: YESTERDAY, driver_id: c, status: 'APPROVED', version: 1, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'stp_fx', route_id: 'rte_fx', order_id: o, stop_sequence: 1, status: 'PENDING', created_at: ts, updated_at: ts });
  const f = await stateOf(db, raw, o);
  ok('it is still owed', f.eligible === true, f);
  ok('  but the customer is never told a name HSF is not sure of', !/Conrad/.test(f.text), f.text);
  ok('  the text falls back to "your delivery"', /the stacking, and your delivery\? Is there anything/.test(f.text), f.text);
  eq('  while the app itself knows it was only an assignment', f.delivered_by.basis, 'ASSIGNED_ONLY');
}

console.log('\n== nobody is checked in with twice ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  comm(raw, o, FOLLOW_UP_SENT);
  const f = await stateOf(db, raw, o);
  eq('the check-in is sent', f.check_in, 'SENT');
  ok('  it is not offered again: the next step for the same delivery is the review request', f.step === STEPS.REVIEW_REQUEST, f.step);
  ok('  with when it went out', !!f.sent_at, f);
}

console.log('\n== somebody being fixed for is not asked anything ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  ins(raw, 'service_recovery', { id: 'sr_f1', original_order_id: o, status: 'SCHEDULED', reason: 'Short delivery', created_at: ts, updated_at: ts });
  const f = await stateOf(db, raw, o);
  eq('the open issue takes it over', f.hold, 'OPEN_SERVICE_ISSUE');
  eq('  and nothing is offered, not even the review request', f.step, null);
}

console.log('\n== what came back is recorded, and read back ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  comm(raw, o, FOLLOW_UP_SENT);
  comm(raw, o, OUTCOMES.ALL_GOOD, TODAY + 'T11:00:00.000Z');
  const f = await stateOf(db, raw, o);
  eq('the outcome is on the order', f.outcome, OUTCOMES.ALL_GOOD);
  eq('  in words a person reads', outcomeWords(f.outcome), 'They said it was fine.');
  eq('  and no reply is not a failure', outcomeWords(OUTCOMES.NO_REPLY), 'No reply, which is normal.');
  eq('  a problem is stated plainly', outcomeWords(OUTCOMES.PROBLEM), 'They reported a problem.');
}

console.log('\n== the queue: only what is really owed ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const older = addDays(TODAY, -5);
  const o1 = order(raw, { name: 'Alice Adams', date: older }); delivered(raw, o1, b, older);
  const o2 = order(raw, { name: 'Bob Brown', date: YESTERDAY }); delivered(raw, o2, b, YESTERDAY);
  const o3 = order(raw, { name: 'Carl Cleland', date: YESTERDAY }); delivered(raw, o3, b, YESTERDAY);
  comm(raw, o3, FOLLOW_UP_SENT); comm(raw, o3, 'REVIEW_REQUEST_SENT');   // both steps done
  const o4 = order(raw, { name: 'Dan Davis', status: 'CANCELED', date: YESTERDAY });
  const o5 = order(raw, { name: 'Eve Ellis', date: YESTERDAY, archived: ts }); delivered(raw, o5, b, YESTERDAY);
  const q = await followUpQueue(db, { today: TODAY });
  eq('only the two that are owed, the longest overdue first', q.items.map((f) => f.customer_name), ['Alice Adams', 'Bob Brown']);
  ok('  a cancelled order is never followed up on', !q.items.some((f) => f.customer_name === 'Dan Davis'));
  ok('  nor an archived one', !q.items.some((f) => f.customer_name === 'Eve Ellis'));
  ok('  and the phone is carried so somebody can actually text them', q.items.every((f) => !!f.phone), q.items.map((f) => f.phone));
}

console.log('\n== an open obligation closes for EVERY reason it stops being due ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const stillDue = order(raw, { name: 'Alice Adams' }); delivered(raw, stillDue, b);
  const nowDone = order(raw, { name: 'Bob Brown' });    delivered(raw, nowDone, b);
  const tooOld = order(raw, { name: 'Carl Cleland', date: addDays(TODAY, -(WINDOW_DAYS + 5)) });
  delivered(raw, tooOld, b, addDays(TODAY, -(WINDOW_DAYS + 5)));
  const archived = order(raw, { name: 'Eve Ellis', archived: ts });
  comm(raw, nowDone, FOLLOW_UP_SENT); comm(raw, nowDone, 'REVIEW_REQUEST_SENT');
  for (const id of [stillDue, nowDone, tooOld, archived]) {
    ins(raw, 'operator_obligations', { id: 'obl_f_' + id, type: 'CUSTOMER_FOLLOW_UP', entity_type: 'order', entity_id: id,
      urgency: 'NORMAL', summary: 'x', created_at: ts, data_mode: 'PRODUCTION' });
  }
  const q = await followUpQueue(db, { today: TODAY });
  const settled = await followUpsSettled(db, { dueOrderIds: q.items.map((f) => f.order_id) });
  ok('the one still worth doing stays open', !settled.includes(stillDue), settled);
  ok('  the one with nothing left to do closes', settled.includes(nowDone), settled);
  ok('  the one past the window closes', settled.includes(tooOld), settled);
  ok('  and the archived one closes', settled.includes(archived), settled);
  const dueIds = new Set(q.items.map((f) => f.order_id));
  eq('nothing open is both due and closing', settled.filter((id) => dueIds.has(id)), []);
}

console.log('\n== the card says a count a person can act on ==');
{
  eq('named', queueTitle(5), 'DAY-AFTER TEXTS: 5');
  eq('  and none reads as none', queueTitle(0), 'DAY-AFTER TEXTS: 0');
  ok('  never the machine name', !/CUSTOMER_FOLLOW_UP/.test(queueTitle(3)));
}

console.log('\n== the words, with nothing to go on ==');
{
  const base = { deliveredDate: YESTERDAY, today: TODAY };
  eq('no name: no draft', followUpText({ order: {}, ...base }), null);
  const firstOnly = followUpText({ order: { customer_name: 'Jeffrey' }, ...base });
  ok('  a first name alone: greeted by the first name, no title, no invented surname', /^Hi Jeffrey, this is High School Firewood\. /.test(String(firstOnly)), firstOnly);
  ok('  and no "Mr."/"Ms." when no title is stored', !/\b(Mr|Ms|Mrs)\.|\bMiss\b/.test(String(firstOnly)), firstOnly);
  eq('  an empty name: no draft', followUpText({ order: { customer_name: '' }, ...base }), null);
  const t = followUpText({ order: { customer_name: 'Gregory Jones' }, actor: 'OPERATOR', ...base });
  ok('  with a last name and no title, an obvious first name is Mr. + last name (owner 2026-10-12)', /^Hi Mr\. Jones, /.test(t), t);
  ok('  an ambiguous first name stays the first name', /^Hi Jordan, /.test(followUpText({ order: { customer_name: 'Jordan Jones' }, ...base })), null);
  ok('  with a recorded Mr. it is Mr. + last name',
     /^Hi Mr\. Jones, /.test(followUpText({ order: { customer_name: 'Gregory Jones', title: 'Mr.' }, ...base })));
  ok('  signed in as a person, the introduction names them and no one else',
     /this is Lyle with High School Firewood\./.test(t) && !/Bray/.test(t), t);
  ok('  with no em dash anywhere in it', !/—/.test(t), t);
  const b = followUpText({ order: { customer_name: 'Gregory Jones' }, ...base });
  ok('  with nobody signed in as a person it is the company, never a guessed person',
     /this is High School Firewood\./.test(b) && !/Bray|Lyle/.test(b), b);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
