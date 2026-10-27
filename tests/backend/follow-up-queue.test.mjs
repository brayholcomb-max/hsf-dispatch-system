/* P5B — ONE QUEUE, TRUTHFUL COPY, AND A BACKLOG WORKED RATHER THAN CLEARED (2026-09-20; day-after-1).
 *
 * P5A shipped one obligation per delivery. Its first production load raised TWELVE, taking
 * TODAY from about 31 items to 43 — every card legitimate, and the screen still wrong. The
 * owner's rule: routine courtesy gets ONE card; an unhappy customer is never buried under it;
 * and nothing in the historical backlog gets silently cleared.
 *
 *   node tests/backend/follow-up-queue.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { followUpQueue, followUpFor, queueTitle, queueDetail, deliveredWhen, overdueWords,
         BANDS, OUTCOMES, FOLLOW_UP_SENT, FOLLOW_UP_SKIPPED, WINDOW_DAYS, STEPS }
  from '../../functions/_lib/customer-follow-up.mjs';
import { addDays } from '../../functions/_lib/business-date.mjs';
const isoDaysBefore = (d, n) => addDays(d, -n);
const rowOf = (raw, id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
const stateOf = (db, raw, id, today = TODAY) => followUpFor(db, rowOf(raw, id), { today, actor: 'BRAY' });

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2026-09-19T12:00:00.000Z';
const TODAY = '2026-09-20';
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_q', rev: 1, active: 1, created_at: ts, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
const driver = (raw, name) => {
  const id = 'drv_q' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  return id;
};
const order = (raw, { name, date, status = 'COMPLETED', archived = null } = {}) => {
  const id = 'ord_q' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'qk' + seq, customer_name: name,
    phone: '(555) 430-' + String(1000 + seq), address: (10 + seq) + ' Queue Rd, Ball Ground, GA',
    package: 'JUNIOR', service: 'STACKED', order_status: status, requested_date: date,
    planned_date: date, archived_at: archived,
    amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  return id;
};
const delivered = (raw, orderId, driverId, date) => {
  const existing = raw.prepare('SELECT id FROM routes WHERE route_date = ? AND driver_id = ?').get(date, driverId);
  let rid = existing && existing.id;
  if (!rid) { rid = 'rte_q' + (++seq);
    ins(raw, 'routes', { id: rid, route_date: date, driver_id: driverId, status: 'APPROVED',
      version: 1, created_at: ts, updated_at: ts }); }
  const sid = 'stp_q' + (++seq);
  ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: orderId, stop_sequence: seq,
    status: 'COMPLETE', created_at: ts, updated_at: ts });
  ins(raw, 'completion_events', { event_id: 'ev_q' + (++seq), route_stop_id: sid,
    event_type: 'COMPLETE', event_payload_json: '{}',
    client_created_at: date + 'T17:30:00.000Z', server_received_at: date + 'T17:30:00.000Z' });
};
const comm = (raw, orderId, type, body = null) =>
  ins(raw, 'communication_events', { id: 'ce_q' + (++seq), order_id: orderId, type,
    channel: 'SMS', status: 'SENT', actor_type: 'OPERATOR', actor_id: 'operator',
    body_text: body, occurred_at: TODAY + 'T09:00:00.000Z', created_at: TODAY + 'T09:00:00.000Z' });
const recovery = (raw, orderId, status) =>
  ins(raw, 'service_recovery', { id: 'sr_q' + (++seq), original_order_id: orderId, status,
    reason: 'Short delivery', pricing_treatment: 'UNRESOLVED', entered_by: 'operator',
    data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });

console.log('\n== twelve waiting is ONE card, not twelve ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  for (let i = 0; i < 12; i++) {
    const d = isoDaysBefore(TODAY, 1 + i);
    const o = order(raw, { name: 'Cust ' + i + ' Q', date: d });
    delivered(raw, o, b, d);
  }
  const q = await followUpQueue(db, { today: TODAY });
  eq('every one of them is still a record', q.count, 12);
  eq('  and the card says so in words', queueTitle(q.count), 'DAY-AFTER TEXTS: 12');
  ok('  naming how far back the oldest goes', q.oldest_days_ago === 12, q.oldest_days_ago);
  ok('  and saying HSF does not send them', /you do/i.test(queueDetail(q)), queueDetail(q));
  ok('  the detail line never shows a machine word', !/CUSTOMER_FOLLOW_UP|BACKLOG|undefined|NaN/.test(queueDetail(q)), queueDetail(q));
  ok('  and counts how many are overdue', /11 overdue/.test(queueDetail(q)), queueDetail(q));
}

console.log('\n== an unhappy customer is never buried under routine check-ins ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  for (let i = 0; i < 9; i++) {
    const d = isoDaysBefore(TODAY, 1);
    const o = order(raw, { name: 'Routine ' + i + ' Q', date: d });
    delivered(raw, o, b, d);
  }
  const old = isoDaysBefore(TODAY, 9);
  const hurt = order(raw, { name: 'Jeffrey Sore', date: old });
  delivered(raw, hurt, b, old);
  recovery(raw, hurt, 'FULFILLED');   // HSF fixed it; they are still owed the check-in
  const q = await followUpQueue(db, { today: TODAY });
  eq('the customer HSF had to fix something for is FIRST', q.items[0].order_id, hurt);
  eq('  and is banded as such', q.items[0].band, BANDS.ISSUE);
  ok('  even though nine newer ones exist', q.count === 10, q.count);
  ok('  and the card says they come first', /come first/.test(queueDetail(q)), queueDetail(q));
}

console.log('\n== inside a band, the longest overdue first ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  for (const n of [8, 1, 5, 2]) {
    const d = isoDaysBefore(TODAY, n);
    delivered(raw, order(raw, { name: 'Day' + n + ' Q', date: d }), b, d);
  }
  const q = await followUpQueue(db, { today: TODAY });
  eq('the longest waiting leads, so nobody ages out of the window unasked', q.items.map((f) => f.days_ago), [8, 5, 2, 1]);
  eq('  and the bands say which is which', q.items.map((f) => f.band), [BANDS.BACKLOG, BANDS.BACKLOG, BANDS.NEW, BANDS.NEW]);
  eq('  with the overdue label on each', q.items.map((f) => f.overdue_words), ['7 DAYS OVERDUE', '4 DAYS OVERDUE', '1 DAY OVERDUE', '']);
}

console.log('\n== the message never claims a day it does not know ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const y = isoDaysBefore(TODAY, 1);
  const oY = order(raw, { name: 'Jeffrey Fresh', date: y }); delivered(raw, oY, b, y);
  const w = isoDaysBefore(TODAY, 4);
  const oW = order(raw, { name: 'Jeffrey Stale', date: w }); delivered(raw, oW, b, w);
  const far = isoDaysBefore(TODAY, 12);
  const oF = order(raw, { name: 'Jeffrey Far', date: far }); delivered(raw, oF, b, far);
  const fY = await stateOf(db, raw, oY), fW = await stateOf(db, raw, oW), fF = await stateOf(db, raw, oF);
  ok('yesterday says yesterday', /after your delivery yesterday\./.test(fY.text), fY.text);
  ok('a four-day-old delivery says the weekday, never yesterday', /after your delivery on Wednesday\./.test(fW.text) && !/yesterday/.test(fW.text), fW.text);
  ok('a twelve-day-old one says the date', /after your delivery on September 8\./.test(fF.text), fF.text);
  ok('  and still names the driver the app saw', /Bowman/.test(fW.text) && /Bowman/.test(fF.text));
  ok('  and does not grovel about being late', !/sorry|apolog|delay|should have/i.test(fW.text + fF.text));
  eq('the words for the day, pure', [deliveredWhen('2026-09-19', '2026-09-20'), deliveredWhen('2026-09-13', '2026-09-19'),
    deliveredWhen('2026-09-12', '2026-09-19'), deliveredWhen('2026-10-03', '2026-10-20')],
    ['yesterday', 'on Sunday', 'on September 12', 'on October 3']);
  eq('  and the overdue label, pure', [overdueWords(0), overdueWords(1), overdueWords(2)], ['', '1 DAY OVERDUE', '2 DAYS OVERDUE']);
}

console.log('\n== a driver is named only when the app saw them ==');
{
  const { raw, db } = world();
  const c = driver(raw, 'Conrad Smith');
  const d = isoDaysBefore(TODAY, 1);
  const o = order(raw, { name: 'Jeffrey Q', date: d });
  ins(raw, 'routes', { id: 'rte_qa', route_date: d, driver_id: c, status: 'APPROVED', version: 1, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'stp_qa', route_id: 'rte_qa', order_id: o, stop_sequence: 1, status: 'PENDING', created_at: ts, updated_at: ts });
  const f = await stateOf(db, raw, o);
  ok('an assigned-only delivery names nobody to the customer', !/Conrad/.test(f.text), f.text);
  eq('  while HSF itself keeps the distinction', f.delivered_by.basis, 'ASSIGNED_ONLY');
}

console.log('\n== skipping is a decision, not a deletion ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const d = isoDaysBefore(TODAY, 6);
  const o = order(raw, { name: 'Jeffrey Skip', date: d });
  delivered(raw, o, b, d);
  comm(raw, o, FOLLOW_UP_SKIPPED, 'Already spoke to him at the barn');
  const f = await stateOf(db, raw, o);
  eq('the check-in is skipped', f.check_in, 'SKIPPED');
  eq('  and the reason is kept, not thrown away', f.skipped_reason, 'Already spoke to him at the barn');
  ok('  it is never recorded as sent', f.sent_at === null, f);
  ok('  the next step for that delivery is the review request', f.step === STEPS.REVIEW_REQUEST, f.step);
  comm(raw, o, 'REVIEW_REQUEST_SENT');
  const q = await followUpQueue(db, { today: TODAY });
  eq('  and once that is sent the card counts nobody', q.count, 0);
  eq('  and says so plainly', queueTitle(0), 'DAY-AFTER TEXTS: 0');
}

console.log('\n== a cancelled make-good must not block somebody for ever ==');
{
  /* THE SPELLING BUG. The schema writes CANCELLED with two Ls and both P5A modules excluded
     CANCELED with one, so a called-off issue went on counting as open. */
  for (const status of ['CANCELLED', 'FULFILLED']) {
    const { raw, db } = world();
    const b = driver(raw, 'Bowman Jolliffe');
    const d = isoDaysBefore(TODAY, 1);
    const o = order(raw, { name: 'Jeffrey Clear', date: d });
    delivered(raw, o, b, d);
    recovery(raw, o, status);
    const f = await stateOf(db, raw, o);
    ok(status + ': the check-in comes back', f.eligible === true && f.step === STEPS.FOLLOW_UP, f.hold);
    comm(raw, o, FOLLOW_UP_SENT);
    const r = await stateOf(db, raw, o);
    ok('  and so does the review request', r.step === STEPS.REVIEW_REQUEST, r.hold);
  }
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const d = isoDaysBefore(TODAY, 1);
  const o = order(raw, { name: 'Jeffrey Open', date: d });
  delivered(raw, o, b, d);
  comm(raw, o, FOLLOW_UP_SENT);
  recovery(raw, o, 'OPEN');
  const r = await stateOf(db, raw, o);
  ok('while an OPEN one still pauses the review request', r.step === null && r.hold === 'OPEN_SERVICE_ISSUE', r.hold);
}

console.log('\n== sentiment never decides who may be asked for a review ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const d = isoDaysBefore(TODAY, 1);
  const happy = order(raw, { name: 'Happy Q', date: d });   delivered(raw, happy, b, d);
  const quiet = order(raw, { name: 'Quiet Q', date: d });   delivered(raw, quiet, b, d);
  const cross = order(raw, { name: 'Cross Q', date: d });   delivered(raw, cross, b, d);
  comm(raw, happy, FOLLOW_UP_SENT); comm(raw, happy, OUTCOMES.ALL_GOOD);
  comm(raw, quiet, FOLLOW_UP_SENT); comm(raw, quiet, OUTCOMES.NO_REPLY);
  comm(raw, cross, FOLLOW_UP_SENT); comm(raw, cross, OUTCOMES.PROBLEM);
  recovery(raw, cross, 'FULFILLED');   // the cross customer's issue was raised and then RESOLVED
  for (const [label, id] of [['a happy one', happy], ['an unhappy one whose issue was fixed', cross]]) {
    const r = await stateOf(db, raw, id);
    ok(label + ' may be asked, on the same terms', r.step === STEPS.REVIEW_REQUEST, { label, hold: r.hold });
  }
  /* no-reply-1 (Lyle 2026-10-27): Did not respond is not a mood, it is silence, and it ends the day-after. */
  const rq = await stateOf(db, raw, quiet);
  ok('a silent one (Did not respond) is off the list for good', rq.step === null && rq.hold === 'NO_REPLY', { hold: rq.hold });
}

console.log('\n== no reply is normal and is never a service failure ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const d = isoDaysBefore(TODAY, 1);
  const o = order(raw, { name: 'Quiet Q', date: d });
  delivered(raw, o, b, d);
  comm(raw, o, FOLLOW_UP_SENT); comm(raw, o, OUTCOMES.NO_REPLY); comm(raw, o, 'REVIEW_REQUEST_SENT');
  eq('it creates nothing to fix', raw.prepare('SELECT COUNT(*) AS n FROM service_recovery WHERE original_order_id = ?').get(o).n, 0);
  eq('  and no problem card either', raw.prepare('SELECT COUNT(*) AS n FROM exceptions WHERE order_id = ?').get(o).n, 0);
  const q = await followUpQueue(db, { today: TODAY });
  eq('  and it leaves the queue', q.count, 0);
}

console.log('\n== nothing is asked of a customer past the window ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const d = isoDaysBefore(TODAY, WINDOW_DAYS + 4);
  const o = order(raw, { name: 'Jeffrey Ancient', date: d });
  delivered(raw, o, b, d);
  const q = await followUpQueue(db, { today: TODAY });
  eq('it is not in the queue', q.count, 0);
  const f = await stateOf(db, raw, o);
  ok('  and it says why', f.hold === 'EXPIRED', f.hold);
  ok('  without pretending it was handled', f.sent_at === null && f.skipped_at === null, f);
  eq('  and it is counted, not dropped silently', q.expired_count, 1);
}

console.log('\n== a big backlog does not become a big screen ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  for (let i = 0; i < 40; i++) {
    const d = isoDaysBefore(TODAY, 1 + (i % 10));
    delivered(raw, order(raw, { name: 'Bulk ' + i + ' Q', date: d }), b, d);
  }
  const q = await followUpQueue(db, { today: TODAY });
  eq('forty people are waiting', q.count, 40);
  ok('  and it is still one sentence', queueTitle(q.count).length < 60, queueTitle(q.count));
  ok('  carrying the counts rather than forty cards', q.new_count + q.backlog_count + q.issue_count === 40, q);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
