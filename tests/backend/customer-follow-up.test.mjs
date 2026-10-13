/* P5A — THE DAY AFTER A DELIVERY (2026-09-20).
 *
 * The owner asked that every completed delivery get a copy-ready follow-up the next day, so a
 * customer hears from a person. Three things this suite exists to hold down:
 *
 *   1. HSF NEVER SENDS. The words are prepared; a person sends them and says so afterwards.
 *   2. IT IS NOT THE REVIEW ASK. A customer who had a problem is asked about the problem. The
 *      review link lives somewhere else and is separately gated.
 *   3. IT CLOSES. P1's report was stale customer-message tasks that sat for ever. Whatever
 *      reason a follow-up stops being due — sent, expired, archived, taken over by a service
 *      issue — the obligation closes.
 *
 *   node tests/backend/customer-follow-up.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { followUpFor, followUpsDue, followUpsSettled, followUpText, followUpTitle,
         outcomeWords, isoDaysBefore, OUTCOMES, FOLLOW_UP_SENT, WINDOW_DAYS }
  from '../../functions/_lib/customer-follow-up.mjs';
import { REVIEW_LINK } from '../../functions/_lib/review-request.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 350) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2026-09-19T12:00:00.000Z';
const TODAY = '2026-09-20';
const YESTERDAY = '2026-09-19';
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
const order = (raw, { status = 'COMPLETED', name = 'Gregory Jones', date = YESTERDAY, archived = null } = {}) => {
  const id = 'ord_f' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'fk' + seq, customer_name: name,
    phone: '(555) 420-' + String(1000 + seq), address: (10 + seq) + ' Follow Rd, Ball Ground, GA',
    package: 'JUNIOR', service: 'STACKED', order_status: status, requested_date: date,
    planned_date: date, archived_at: archived,
    amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  return id;
};
/* A delivery the app actually saw, on a given date. */
const delivered = (raw, orderId, driverId, date = YESTERDAY) => {
  /* One route per driver per day is a real constraint, so a second delivery for the same driver
     on the same date joins the route that already exists rather than inventing a second one. */
  const existing = raw.prepare('SELECT id FROM routes WHERE route_date = ? AND driver_id = ?')
    .get(date, driverId);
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
    event_type: 'COMPLETE', event_payload_json: '{}',
    client_created_at: date + 'T17:30:00.000Z', server_received_at: date + 'T17:30:00.000Z' });
};
const comm = (raw, orderId, type, at = TODAY + 'T09:00:00.000Z') =>
  ins(raw, 'communication_events', { id: 'ce_f' + (++seq), order_id: orderId, type,
    channel: 'SMS', status: 'SENT', actor_type: 'OPERATOR', actor_id: 'operator',
    occurred_at: at, created_at: at });

console.log('\n== the day after a real delivery ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  const f = await followUpFor(db, { id: o, order_status: 'COMPLETED', customer_name: 'Gregory Jones', title: 'Mr.',
    archived_at: null, planned_date: YESTERDAY }, { today: TODAY });
  ok('it is owed', f.eligible === true, f);
  eq('  with nothing blocking', f.blockers, []);
  ok('  and the words are ready', typeof f.text === 'string' && f.text.length > 40, f.text);
  /* A RECORDED title + last name (owner rule 2026-10-08), never the first name. */
  ok('  addressed to them as Mr. + last name when a Mr. is recorded', f.text.startsWith('Hi Mr. Jones, ') && !f.text.includes('Jeffrey'), f.text);
  ok('  naming the driver the app actually saw deliver it', /Bowman/.test(f.text), f.text);
  /* CL1.1: the question is open and about the delivery. It used to ask whether everything was
     "alright with it and ended up where you wanted it", which is two questions and a shape that
     invites yes. */
  ok('  asking one open question, about the delivery',
     /how everything went/i.test(f.text), f.text);
  ok('  and mentioning no review and no link', !/review|g\.page/i.test(f.text), f.text);
  ok('  offering to fix it', /come fix it/i.test(f.text), f.text);

  /* THE LINE THAT MATTERS MOST. */
  ok('  and it is NOT the review ask', !f.text.includes(REVIEW_LINK), f.text);
  ok('  it never mentions a review at all', !/review/i.test(f.text), f.text);
  ok('  and HSF sending it is stated as something it does not do',
     /never sent by HSF/i.test(f.policy), f.policy);
}

console.log('\n== the same afternoon is not "the day after" ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, { date: TODAY });
  delivered(raw, o, b, TODAY);
  const f = await followUpFor(db, { id: o, order_status: 'COMPLETED', customer_name: 'X',
    archived_at: null, planned_date: TODAY }, { today: TODAY });
  eq('too soon, and it says so', f.blockers, ['TOO_SOON']);
  eq('  so it is not offered', f.eligible, false);
}

console.log('\n== a delivery nobody followed up on for three weeks ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const old = isoDaysBefore(TODAY, WINDOW_DAYS + 7);
  const o = order(raw, { date: old });
  delivered(raw, o, b, old);
  const f = await followUpFor(db, { id: o, order_status: 'COMPLETED', customer_name: 'X',
    archived_at: null, planned_date: old }, { today: TODAY });
  eq('the moment has passed', f.blockers, ['TOO_LATE']);
  ok('  and it is not dressed up as still doable', f.eligible === false, f);
}

console.log('\n== the driver is named only when the app SAW them deliver it ==');
{
  const { raw, db } = world();
  const c = driver(raw, 'Conrad Smith');
  const o = order(raw, {});
  /* On his route, no completion event: an off-app day. */
  const rid = 'rte_fx';
  ins(raw, 'routes', { id: rid, route_date: YESTERDAY, driver_id: c, status: 'APPROVED',
    version: 1, created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 'stp_fx', route_id: rid, order_id: o, stop_sequence: 1,
    status: 'PENDING', created_at: ts, updated_at: ts });
  const f = await followUpFor(db, { id: o, order_status: 'COMPLETED', customer_name: 'Xavier Quinn',
    archived_at: null, planned_date: YESTERDAY }, { today: TODAY });
  ok('it is still owed', f.eligible === true, f);
  ok('  but the customer is never told a name HSF is not sure of',
     !/Conrad/.test(f.text), f.text);
  ok('  the message still works without one', /we delivered your firewood/i.test(f.text), f.text);
  eq('  while the app itself knows it was only an assignment', f.delivered_by.basis, 'ASSIGNED_ONLY');
}

console.log('\n== nobody is checked in with twice ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  comm(raw, o, FOLLOW_UP_SENT);
  const f = await followUpFor(db, { id: o, order_status: 'COMPLETED', customer_name: 'Xavier Quinn',
    archived_at: null, planned_date: YESTERDAY }, { today: TODAY });
  ok('already sent', f.blockers.includes('ALREADY_SENT'), f.blockers);
  eq('  and not offered again', f.eligible, false);
  ok('  with when it went out', !!f.sent_at, f);
}

console.log('\n== somebody already fixing something is not asked if everything is fine ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  ins(raw, 'service_recovery', { id: 'sr_f1', original_order_id: o, status: 'SCHEDULED',
    reason: 'Short delivery', created_at: ts, updated_at: ts });
  const f = await followUpFor(db, { id: o, order_status: 'COMPLETED', customer_name: 'Xavier Quinn',
    archived_at: null, planned_date: YESTERDAY }, { today: TODAY });
  eq('the open issue takes it over', f.blockers, ['OPEN_SERVICE_ISSUE']);
}

console.log('\n== what came back is recorded, and read back ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const o = order(raw, {});
  delivered(raw, o, b);
  comm(raw, o, FOLLOW_UP_SENT);
  comm(raw, o, OUTCOMES.ALL_GOOD, TODAY + 'T11:00:00.000Z');
  const f = await followUpFor(db, { id: o, order_status: 'COMPLETED', customer_name: 'Xavier Quinn',
    archived_at: null, planned_date: YESTERDAY }, { today: TODAY });
  eq('the outcome is on the order', f.outcome, OUTCOMES.ALL_GOOD);
  eq('  in words a person reads', outcomeWords(f.outcome), 'They said it was fine.');
  eq('  and no reply is not a failure',
     outcomeWords(OUTCOMES.NO_REPLY), 'No reply — which is normal.');
  eq('  a problem is stated plainly', outcomeWords(OUTCOMES.PROBLEM), 'They reported a problem.');
}

console.log('\n== the queue: oldest first, and only what is really owed ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const older = isoDaysBefore(TODAY, 5);
  const o1 = order(raw, { name: 'Alice Adams', date: older });   delivered(raw, o1, b, older);
  const o2 = order(raw, { name: 'Bob Brown', date: YESTERDAY });  delivered(raw, o2, b, YESTERDAY);
  const o3 = order(raw, { name: 'Carl Cleland', date: YESTERDAY }); delivered(raw, o3, b, YESTERDAY);
  comm(raw, o3, FOLLOW_UP_SENT);
  const o4 = order(raw, { name: 'Dan Davis', status: 'CANCELED', date: YESTERDAY });
  const o5 = order(raw, { name: 'Eve Ellis', date: YESTERDAY, archived: ts });
  delivered(raw, o5, b, YESTERDAY);

  const due = await followUpsDue(db, { today: TODAY });
  eq('only the two that are owed', due.map((f) => f.customer_name), ['Alice Adams', 'Bob Brown']);
  ok('  oldest first, because it is closest to being too late',
     due[0].delivered_date < due[1].delivered_date, due.map((f) => f.delivered_date));
  ok('  a cancelled order is never followed up on',
     !due.some((f) => f.customer_name === 'Dan Davis'), due.map((f) => f.customer_name));
  ok('  nor an archived one', !due.some((f) => f.customer_name === 'Eve Ellis'), due.map((f) => f.customer_name));
  ok('  and the phone is carried so somebody can actually text them',
     due.every((f) => !!f.phone), due.map((f) => f.phone));
}

console.log('\n== an open follow-up closes for EVERY reason it stops being due ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman Jolliffe');
  const stillDue = order(raw, { name: 'Alice Adams' }); delivered(raw, stillDue, b);
  const nowSent = order(raw, { name: 'Bob Brown' });    delivered(raw, nowSent, b);
  const tooOld = order(raw, { name: 'Carl Cleland', date: isoDaysBefore(TODAY, WINDOW_DAYS + 5) });
  const archived = order(raw, { name: 'Eve Ellis', archived: ts });
  comm(raw, nowSent, FOLLOW_UP_SENT);
  for (const id of [stillDue, nowSent, tooOld, archived]) {
    ins(raw, 'operator_obligations', { id: 'obl_f_' + id, type: 'CUSTOMER_FOLLOW_UP',
      entity_type: 'order', entity_id: id, urgency: 'NORMAL', summary: 'x',
      created_at: ts, data_mode: 'PRODUCTION' });
  }
  const due = await followUpsDue(db, { today: TODAY });
  const settled = await followUpsSettled(db, { today: TODAY, dueOrderIds: due.map((f) => f.order_id) });
  ok('the one still worth doing stays open', !settled.includes(stillDue), settled);
  ok('  the one that was sent closes', settled.includes(nowSent), settled);
  ok('  the one past the window closes', settled.includes(tooOld), settled);
  ok('  and the archived one closes', settled.includes(archived), settled);
  /* THE INVARIANT ITSELF, stated once: open minus due is exactly what closes. Anything narrower
     is how a task gets stuck in the list for ever. */
  const dueIds = new Set(due.map((f) => f.order_id));
  eq('nothing open is both due and closing',
     settled.filter((id) => dueIds.has(id)), []);
}

console.log('\n== the card says something a person can do ==');
{
  eq('named', followUpTitle('Gregory Jones'), 'Check in with Jeffrey about yesterday');
  ok('  and it still reads without a name',
     /yesterday/.test(followUpTitle('')), followUpTitle(''));
  ok('  never showing the machine name', !/CUSTOMER_FOLLOW_UP/.test(followUpTitle('Gregory Jones')));
}

console.log('\n== the words, with nothing to go on ==');
{
  /* NO LAST NAME, NO DRAFT (owner rule 2026-09-25). This used to greet an unnamed customer with
     "Hi, "; HSF now drafts nothing and the card says CUSTOMER LAST NAME NEEDED. */
  eq('no name: no draft', followUpText({ order: {}, senderName: 'Lyle' }), null);
  /* owner rule 2026-10-05, first name only when no reliable title; matches live since 38ebb0a. */
  const firstOnly = followUpText({ order: { customer_name: 'Jeffrey' }, senderName: 'Lyle' });
  ok('  a first name alone: greeted by the first name, no title, no invented surname',
     /^Hi Jeffrey, this is High School Firewood\. /.test(String(firstOnly)), firstOnly);
  ok('  and no "Mr."/"Ms." when no title is stored', !/\b(Mr|Ms|Mrs)\.|\bMiss\b/.test(String(firstOnly)), firstOnly);
  eq('  an empty name: no draft (CUSTOMER LAST NAME NEEDED)', followUpText({ order: { customer_name: '' }, senderName: 'Lyle' }), null);
  const t = followUpText({ order: { customer_name: 'Gregory Jones', title: 'Mr.' }, senderName: 'Lyle' });
  ok('  with a last name and a RECORDED Mr. it greets them as Mr. + last name', /^Hi Mr\. Jones, /.test(t), t);
  const tNo = followUpText({ order: { customer_name: 'Gregory Jones' }, senderName: 'Lyle' });
  ok('  with a last name and NO recorded title, an OBVIOUS first name is Mr. + last name (owner 2026-10-12)', /^Hi Mr\. Jones, /.test(tNo) && !/Jeffrey/.test(tNo), tNo);
  const tAmb = followUpText({ order: { customer_name: 'Jordan Jones' }, senderName: 'Lyle' });
  ok('  with a last name, NO recorded title and an ambiguous first name it is the first name, never a guessed Mr.', /^Hi Jordan, /.test(tAmb) && !/Mr\.|Jones/.test(tAmb), tAmb);
  /* CL1.1 (owner rule): no em dash in a customer draft, sign-off included. */
  ok('  and it is signed by whoever is sending it', /\nThanks,\nLyle$/.test(t), t.slice(-30));
  ok('  with no em dash anywhere in it', !/—/.test(t), t);
  ok('  never a hard-coded name', !/Bray/.test(t), t);
  /* WITH NOBODY NAMED, THE TRUTHFUL SIGNATURE IS THE COMPANY (CL1).
     This asserted that a message with no stated sender signs "Bray" — which is how every
     follow-up the order sheet produced came out signed Bray whoever was signed in, because that
     screen passed no sender at all. A name nobody supplied is a guess, and HSF does not guess
     who is writing to a customer. */
  const b = followUpText({ order: { customer_name: 'Gregory Jones' } });
  ok('  with nobody named it signs as the company, never a guessed person',
     /\nThanks,\nHigh School Firewood$/.test(b) && !/Bray/.test(b), b.slice(-40));
  ok('  and the same identity opens the message', /this is High School Firewood\./.test(b), b.slice(0, 70));
  const j = followUpText({ order: { customer_name: 'Gregory Jones' }, actor: 'OPERATOR' });
  ok('  with a person signed in, both ends are that person',
     /this is Lyle with High School Firewood\./.test(j) && /\nThanks,\nLyle$/.test(j), j.slice(0, 70));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
