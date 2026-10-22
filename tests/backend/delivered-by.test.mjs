/* P5A — WHO DELIVERED IT, AND WHO HSF MAY ASK FOR A REVIEW (2026-09-20).
 *
 * TWO OWNER REPORTS, one suite.
 *
 *   1. "Looking at old orders I cannot tell which driver delivered them." He was right: the order
 *      detail response selected the stop, the route id, the route date and the route version and
 *      never joined `drivers` at all. The answer was in the database and on no screen.
 *
 *   2. The review ask should be easy to reach. It must also obey rules that are not HSF's to
 *      bend: no sentiment gating, no asking for specific content about a driver, no asking for a
 *      rating.
 *
 * The attribution rules, stated once: a completion event proves who delivered it; a route stop
 * with no completion says only who was MEANT to; two drivers with completions for one order is a
 * contradiction and is reported as unknown. Nothing is ever guessed.
 *
 *   node tests/backend/delivered-by.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { deliveredBy, deliveredByMany, deliveredByWords, BASIS } from '../../functions/_lib/delivered-by.mjs';
import { reviewRequestText, REVIEW_LINK } from '../../functions/_lib/review-request.mjs';
import { followUpFor, STEPS } from '../../functions/_lib/customer-follow-up.mjs';
const TODAY = '2026-09-20';
const eligibility = async (db, row) => followUpFor(db, { archived_at: null, planned_date: '2026-09-19', ...row }, { today: TODAY, actor: 'BRAY' });

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 350) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2026-09-19T12:00:00.000Z';
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_d', rev: 1, active: 1, created_at: ts, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
const driver = (raw, name) => {
  const id = 'drv_d' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  return id;
};
const order = (raw, { status = 'COMPLETED', name = 'A Customer', title = null } = {}) => {
  const id = 'ord_d' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'dk' + seq, customer_name: name, title,
    phone: '(555) 410-' + String(1000 + seq), address: (10 + seq) + ' Attr Rd, Ball Ground, GA',
    package: 'JUNIOR', service: 'STACKED', order_status: status, requested_date: '2026-09-19',
    amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  return id;
};
const route = (raw, driverId, { status = 'APPROVED', date = '2026-09-19' } = {}) => {
  const id = 'rte_d' + (++seq);
  ins(raw, 'routes', { id, route_date: date, driver_id: driverId, status, version: 1,
    created_at: ts, updated_at: ts });
  return id;
};
const stop = (raw, routeId, orderId, { status = 'COMPLETE' } = {}) => {
  const id = 'stp_d' + (++seq);
  ins(raw, 'route_stops', { id, route_id: routeId, order_id: orderId, stop_sequence: 1,
    status, created_at: ts, updated_at: ts });
  return id;
};
const completed = (raw, stopId, { type = 'COMPLETE', at = '2026-09-19T17:42:00.000Z' } = {}) => {
  ins(raw, 'completion_events', { event_id: 'ev_d' + (++seq), route_stop_id: stopId,
    event_type: type, event_payload_json: '{}', client_created_at: at, server_received_at: at });
};

console.log('\n== a delivery the app actually saw ==');
{
  const { raw, db } = world();
  const bowman = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  completed(raw, stop(raw, route(raw, bowman), o));
  const a = await deliveredBy(db, o);
  eq('the driver is named', a.driver_name, 'Bowman Jolliffe');
  eq('  from the delivery itself, not from the plan', a.basis, BASIS.CONFIRMED);
  eq('  with the time the phone recorded', a.delivered_at, '2026-09-19T17:42:00.000Z');
  const w = deliveredByWords(a);
  eq('  and the screen says "Delivered by"', [w.label, w.value], ['Delivered by', 'Bowman Jolliffe']);
  ok('  with nothing to qualify', w.note === null, w.note);
}

console.log('\n== reassignment: the driver who DID it, not the one who was going to ==');
{
  const { raw, db } = world();
  const will = driver(raw, 'Warrick Chalmers');
  const bowman = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  /* Warrick's original route: the stop was cancelled when the day was repaired. */
  stop(raw, route(raw, will), o, { status: 'CANCELED' });
  /* Bowman's route is the one that carried it, and his phone reported the delivery. */
  completed(raw, stop(raw, route(raw, bowman), o));
  const a = await deliveredBy(db, o);
  eq('the completing driver is the historical answer', a.driver_name, 'Bowman Jolliffe');
  eq('  and it is treated as proof', a.basis, BASIS.CONFIRMED);
}

console.log('\n== on somebody’s route, but the app never saw the delivery ==');
{
  const { raw, db } = world();
  const conrad = driver(raw, 'Conrad Smith');
  const o = order(raw, {});
  stop(raw, route(raw, conrad), o, { status: 'PENDING' });   // an off-app day, closed by hand
  const a = await deliveredBy(db, o);
  eq('the driver is still named', a.driver_name, 'Conrad Smith');
  eq('  but only as who it was assigned to', a.basis, BASIS.ASSIGNED);
  const w = deliveredByWords(a);
  eq('  and the screen refuses to say "delivered by"', w.label, 'Assigned to');
  ok('  saying plainly that this is not proof', /rather than proof/i.test(w.note), w.note);
}

console.log('\n== two drivers with completions for one order is a contradiction, not an average ==');
{
  const { raw, db } = world();
  const a1 = driver(raw, 'Driver One'), a2 = driver(raw, 'Driver Two');
  const o = order(raw, {});
  completed(raw, stop(raw, route(raw, a1), o));
  completed(raw, stop(raw, route(raw, a2), o));
  const a = await deliveredBy(db, o);
  eq('HSF does not pick one', a.basis, BASIS.UNKNOWN);
  ok('  and names both for a person to settle', (a.conflict || []).length === 2, a.conflict);
  eq('  the screen says it is not recorded', deliveredByWords(a).value, 'Not recorded');
}

console.log('\n== no route at all ==');
{
  const { raw, db } = world();
  const o = order(raw, {});
  const a = await deliveredBy(db, o);
  eq('unknown, and nothing invented', [a.basis, a.driver_name], [BASIS.UNKNOWN, null]);
}

console.log('\n== many orders at once agree with one at a time ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe'), c = driver(raw, 'Conrad Smith');
  const o1 = order(raw, {}), o2 = order(raw, {}), o3 = order(raw, {});
  completed(raw, stop(raw, route(raw, b), o1));
  stop(raw, route(raw, c), o2, { status: 'PENDING' });
  const many = await deliveredByMany(db, [o1, o2, o3]);
  eq('the confirmed one', [many.get(o1).driver_name, many.get(o1).basis], ['Bowman Jolliffe', BASIS.CONFIRMED]);
  eq('the assigned one', [many.get(o2).driver_name, many.get(o2).basis], ['Conrad Smith', BASIS.ASSIGNED]);
  eq('the unknown one', many.get(o3).basis, BASIS.UNKNOWN);
  for (const id of [o1, o2, o3]) {
    const single = await deliveredBy(db, id);
    eq('  and one-at-a-time says the same for ' + id.slice(-2), single.basis, many.get(id).basis);
  }
}

/* REMOVED, AND WHY: "addressing a customer" asserted addressCustomer() and a greeting inside the old one-message review
   ask. The review request is now one finished text with no greeting (review-request.mjs), and how a customer is
   greeted is held by customer-name.test.mjs and customer-follow-up.test.mjs. */

console.log('\n== the review request obeys rules that are not HSF’s to bend ==');
{
  const text = reviewRequestText();
  ok('it contains the owner’s review link', text.includes(REVIEW_LINK), text);
  ok('  it asks for a review and nothing particular about it (Lyle\'s words, followup-seq-2)', /leave us a quick review\?/.test(text), text);
  ok('  it never asks for five stars or a good review', !/five star|5 star|good review|positive/i.test(text), text);
  ok('  it never asks the customer to mention a driver', !/mention|name of (your|the) driver|driver’s name|by name/i.test(text), text);
  ok('  and it names no driver at all', !/Bowman|Warrick|Conrad/.test(text), text);
}

console.log('\n== eligibility is about the delivery and open issues, never about sentiment ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, { name: 'Gregory Jones' });
  completed(raw, stop(raw, route(raw, b), o));
  const row = { id: o, order_status: 'COMPLETED', customer_name: 'Gregory Jones' };
  const r = await eligibility(db, row);
  ok('a delivered customer may be asked (the check-in first)', r.eligible === true && r.review_state === 'REQUEST_DUE', r);
  eq('  with nothing blocking', r.blockers.filter((x) => x !== 'TOO_SOON'), []);
  ok('  and HSF knows who delivered it, which is what the check-in names',
     r.delivered_by && r.delivered_by.driver_name === 'Bowman Jolliffe' && /your experience with Bowman\?/.test(r.text), r.delivered_by);
  ok('  the policy is stated on the object itself',
     /never sent by HSF/i.test(r.policy) && /neutral/i.test(r.policy), r.policy);
}
{
  const { raw, db } = world();
  const o = order(raw, { status: 'CANCELED' });
  const r = await eligibility(db, { id: o, order_status: 'CANCELED', customer_name: 'X' });
  ok('a cancelled order is never asked', r.eligible === false && r.blockers.includes('NOT_DELIVERED_YET'), r.blockers);
}
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  completed(raw, stop(raw, route(raw, b), o));
  ins(raw, 'service_recovery', { id: 'sr_d1', original_order_id: o, status: 'SCHEDULED',
    reason: 'Short delivery', created_at: ts, updated_at: ts });
  const r = await eligibility(db, { id: o, order_status: 'COMPLETED', customer_name: 'X Y' });
  ok('an unresolved make-good pauses the request', r.eligible === false && r.review_state === 'ISSUE_OPEN', r);
  eq('  for the issue, not for how they felt', r.hold, 'OPEN_SERVICE_ISSUE');
}
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  completed(raw, stop(raw, route(raw, b), o));
  ins(raw, 'communication_events', { id: 'ce_d0', order_id: o, type: 'FOLLOW_UP_SENT',
    channel: 'SMS', status: 'SENT', occurred_at: ts, created_at: ts });
  ins(raw, 'communication_events', { id: 'ce_d1', order_id: o, type: 'REVIEW_REQUEST_SENT',
    channel: 'SMS', status: 'SENT', occurred_at: ts, created_at: ts });
  const r = await eligibility(db, { id: o, order_status: 'COMPLETED', customer_name: 'X Y' });
  ok('nobody is asked twice', r.review_state === 'REQUEST_SENT', r.review_state);
  eq('  and the request is not offered again', r.step, null);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
