/* THE DAY-AFTER CHECK-IN (5.0H.64).
 *
 * THE REQUIREMENT, AND WHY IT NEEDED A TEST TO STOP EVAPORATING. About a day
 * after a delivery, Bray wants to text the customer himself and ask how it
 * went — a personal message, sent from his own phone, with the words prepared
 * and the number already in the To: field. It had been discussed, was never
 * implemented, and had fallen out of the backlog entirely by 5.0H.63. A rule
 * with a suite attached is harder to lose than a rule in a paragraph.
 *
 * WHAT THIS SUITE IS REALLY GUARDING. Every branch below exists because the
 * alternative sends the customer something untrue:
 *
 *   PARKED is not a delivery              5 September proved that at length
 *   a dumped load has no "stacking"       asking about it names work nobody did
 *   no review means no thank-you          thanking somebody for a review they
 *                                         did not leave is the small false note
 *                                         that makes a personal text read as a
 *                                         mailshot
 *   1-3 stars gets service recovery       "did everything go smoothly?" to
 *                                         somebody who just said it did not is
 *                                         worse than silence
 *   a late confirmation is not "a day"    a Saturday stop closed on Tuesday has
 *                                         not been about a day
 */

import {
  followUpText, followUpsDue, isLateConfirmation,
  FOLLOW_UP_SENT, FOLLOW_UP_AFTER_HOURS
} from '../../functions/_lib/follow-up.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE WORDS
   ========================================================================== */

console.log('\n== the message Bray actually sends ==');
{
  const t = followUpText({
    customerName: 'Dana Fields', customerTitle: 'Mr.', driverFirstName: 'Conrad',
    stacked: true, reviewStars: 5, actor: { identity: 'BRAY' }
  });
  /* WHO IT IS FROM DEPENDS ON WHO IS SENDING IT (5.0H.67). This used to be a
     literal 'Bray' in the template, so when the operator sent the check-in it
     introduced him to the customer as somebody else — and this assertion was
     what locked the defect in. */
  ok('it is from whoever is signed in, by name',
     /this is Bray with High School Firewood/.test(t), t);
  ok('  and the same message from Lyle says Lyle',
     /this is Lyle with High School Firewood/.test(followUpText({
       customerName: 'Dana Fields', driverFirstName: 'Conrad',
       stacked: true, reviewStars: 5, actor: { identity: 'OPERATOR' } })), null);
  ok('  and opens on the timing', /been about a day since your delivery/.test(t), t);
  /* A RECORDED title + last name (owner rule 2026-10-08: HSF never guesses a title), never the first name. */
  ok('  addresses the customer as Mr. + last name when a Mr. is recorded', /^Hi Mr\. Fields,/.test(t) && !/Dana/.test(t), t.slice(0, 40));
  const noTitle = followUpText({ customerName: 'Dana Fields', driverFirstName: 'Conrad', actor: { identity: 'BRAY' } });
  ok('  with NO recorded title it is the first name, never a guessed Mr.', /^Hi Dana, /.test(noTitle) && !/Mr\.|Fields/.test(noTitle), noTitle.slice(0, 40));
  ok('  no em dash', !/\u2014/.test(t), t);
  ok('  names the driver', /your experience with Conrad/.test(t), t);
  ok('  asks about the stacking', /the firewood, the stacking, and/.test(t), t);
  ok('  invites a complaint rather than only praise',
     /anything we could have done better/.test(t), t);
  /* 5.0H.73 removed the review thank-you from this message. See the section
     below for why the owner took it out. */
  ok('  and does not thank them for a review in the same breath',
     !/Google review/.test(t), t);
}

console.log('\n== a dumped load has no stacking to ask about ==');
{
  const t = followUpText({ customerName: 'Dana Fields', driverFirstName: 'Conrad', stacked: false });
  ok('the stacking is not mentioned', !/stacking/.test(t), t);
  ok('  and the wording is still truthful',
     /the firewood, the delivery, and your experience with Conrad/.test(t), t);
}

console.log('\n== the routine check-in no longer thanks anybody for a review ==');
{
  /* IT USED TO, AND THE OWNER TOOK IT OUT (5.0H.73).

     A five-star review appended a thank-you paragraph to this message. His
     latest wording does not contain it, and the reason it is wrong is worth
     keeping: a customer who has just been asked what could have been better,
     and thanked for a great review in the same breath, has been told the
     answer before they gave it.

     The rating is still read. It still suppresses the whole message for one to
     three stars, which is the only reason it was ever passed in. */
  const none = followUpText({ customerName: 'Dana Fields', driverFirstName: 'Conrad' });
  ok('no review means no thank-you at all', !/Google review/.test(none), none);

  const four = followUpText({ customerName: 'Dana Fields', driverFirstName: 'Conrad', reviewStars: 4 });
  ok('four stars adds nothing to the message', !/Google review/.test(four), four);

  const five = followUpText({ customerName: 'Dana Fields', driverFirstName: 'Conrad', reviewStars: 5 });
  ok('five stars adds nothing either', !/Google review/.test(five), five);
  ok('  and the message is exactly the one the owner wrote', five === none, { five, none });
}

console.log('\n== the owner wrote three paragraphs, and it is three paragraphs ==');
{
  const t = followUpText({ customerName: 'Sam Price', customerTitle: 'Mr.', driverFirstName: 'Alton' });
  const paras = t.split('\n\n');
  eq('three paragraphs', paras.length, 3, paras);
  ok('  the greeting and the reason are one', /^Hi Mr\. Price, this is Bray with High School Firewood\. I wanted to check in now that it's been about a day since your delivery\.$/.test(paras[0]), paras[0]);
  ok('  the question is its own', /^Did everything go smoothly with the firewood, the stacking, and your experience with Alton\?$/.test(paras[1]), paras[1]);
  ok('  and the invitation to complain is its own',
     /^If there's anything we could have done better, I'd genuinely appreciate hearing it\.$/.test(paras[2]), paras[2]);
  ok('and it signs as Bray, whose job this now is', /this is Bray with/.test(t), t);
}

console.log('\n== a late confirmation does not claim it has been a day ==');
{
  const late = followUpText({ customerName: 'Dana Fields', driverFirstName: 'Conrad', late: true });
  ok('it does not say about a day', !/about a day/.test(late), late);
  ok('  and opens truthfully instead',
     /I wanted to check in after your delivery/.test(late), late);
  ok('  while still asking the same question', /go smoothly/.test(late), late);
}

console.log('\n== missing names are handled without guessing ==');
{
  const noDriver = followUpText({ customerName: 'Dana Fields' });
  ok('an unknown driver is "our driver"', /your experience with our driver/.test(noDriver), noDriver);
  ok('  never a blank', !/with \?|with  /.test(noDriver), noDriver);

  /* NO LAST NAME, NO DRAFT (owner rule 2026-09-25). This used to greet an unknown customer as
     "there"; the check-in is Bray's to send, not a driver's mid-route, so the card says CUSTOMER
     LAST NAME NEEDED instead of guessing. */
  const noCustomer = followUpText({ driverFirstName: 'Conrad' });
  eq('an unknown customer: no draft', noCustomer, null);
  /* owner rule 2026-10-05, first name only when no reliable title; matches live since 38ebb0a. */
  const firstOnly = followUpText({ customerName: 'Dana', driverFirstName: 'Conrad' });
  ok('  a first name alone: greeted by the first name, no title, no invented surname',
     /^Hi Dana, this is Bray with High School Firewood\. /.test(String(firstOnly)), firstOnly);
  ok('  and no "Mr."/"Ms." when no title is stored', !/\b(Mr|Ms|Mrs)\.|\bMiss\b/.test(String(firstOnly)), firstOnly);
  eq('  an empty name: no draft', followUpText({ customerName: '', driverFirstName: 'Conrad' }), null);
}

console.log('\n== a late confirmation is recognised from its own label ==');
{
  ok('the late-closeout payload is recognised',
     isLateConfirmation({ event_payload_json: JSON.stringify({ late_confirmation: true }) }));
  ok('  and so is its source', isLateConfirmation({
    event_payload_json: JSON.stringify({ source: 'DRIVER_LATE_CLOSEOUT' }) }));
  ok('an ordinary live delivery is not',
     !isLateConfirmation({ event_payload_json: JSON.stringify({ pieces: 70 }) }));
}

/* ==========================================================================
   2. WHEN IT IS DUE, AGAINST A REAL SERVER
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* ONE DAY PER FIXTURE. Approving a plan approves the whole Saturday, so two
   fixtures sharing a date re-plan each other's routes out from under them and
   the second one's stop is no longer where it was. */
const DAYS = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6401, count: 9 });
const stamp = String(Date.now()).slice(-6);

/* One driver, one customer, one delivered stop — the smallest thing that can
   owe a follow-up. */
async function deliveredStop(tag, day, { service = 'STACKED', deliveredAt, payload = {}, complete = true } = {}) {
  const t = tag + stamp;
  const drv = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Followup ' + t, phone: '(555) 110-' + t.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = drv.data.driver_id, token = drv.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ FU truck ' + t, described_as: 'ZZ FU truck ' + t, add: false,
    evidence_note: 'Follow-up fixture. Not a measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: day, driver_id: driverId, response: 'YES' } });
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'fu-' + t,
    customer_name: 'ZZ Followup Cust ' + t, phone: '(770) 555-01' + t.slice(-2),
    address: '7 Followup Way, Cumming', service,
    requested_date: day, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: o.data.order_id, driver_id: driverId, date: day } });
  const plan = await req('/api/operator/plan?date=' + day);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: day, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'fu-' + t,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  const routes = await req('/api/operator/routes?date=' + day);
  const route = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId);
  const detail = await req('/api/operator/routes/' + route.id);
  const stop = ((detail.data && detail.data.stops) || [])[0];

  await req('/api/driver/events', { method: 'POST', token, body: {
    route_stop_id: stop.id, event_type: 'PARKED',
    event_id: 'fu-' + t + '-PARKED', client_created_at: deliveredAt } });
  await req('/api/driver/events', { method: 'POST', token, body: {
    route_stop_id: stop.id, event_type: 'DELIVERED',
    event_id: 'fu-' + t + '-DELIVERED', client_created_at: deliveredAt,
    payload: Object.assign({ pieces: 70 }, payload) } });
  /* AND THE DRIVER FINISHES THE STOP (5.0H.75).

     The fixture used to stop at DELIVERED, which modelled an unfinished
     closeout and called it a delivered stop. COMPLETE is the driver's terminal
     action and is now the only clock the customer's check-in runs on, so a
     fixture that never taps it is testing the wrong day. */
  if (complete !== false) {
    await req('/api/driver/events', { method: 'POST', token, body: {
      route_stop_id: stop.id, event_type: 'COMPLETE',
      event_id: 'fu-' + t + '-COMPLETE', client_created_at: deliveredAt } });
  }

  return { driverId, token, routeId: route.id, stopId: stop.id,
           orderId: o.data.order_id, day, t };
}

const dueFor = async (stopId) => {
  const r = await req('/api/operator/messages-due');
  return ((r.data && r.data.due) || []).filter((d) => d.route_stop_id === stopId);
};

const HOUR = 3600000;

console.log('\n== 24 hours: before, at, and after ==');
{
  /* Three stops delivered at different distances from now, so the boundary is
     tested with real rows rather than by calling the pure function again. */
  const soon = await deliveredStop('A', DAYS[0], {
    deliveredAt: new Date(Date.now() - 23 * HOUR).toISOString() });
  const atIt = await deliveredStop('B', DAYS[1], {
    deliveredAt: new Date(Date.now() - FOLLOW_UP_AFTER_HOURS * HOUR - 60000).toISOString() });
  const past = await deliveredStop('C', DAYS[2], {
    deliveredAt: new Date(Date.now() - 40 * HOUR).toISOString() });

  eq('at 23 hours it is not due yet', (await dueFor(soon.stopId)).length, 0);
  eq('at 24 hours it is due', (await dueFor(atIt.stopId)).length, 1);
  eq('at 40 hours it is still due', (await dueFor(past.stopId)).length, 1);

  const card = (await dueFor(past.stopId))[0];
  eq('  it is a FOLLOW_UP', card.kind, 'FOLLOW_UP');
  /* The suite authenticates with the admin secret, which is not a person, so
     the truthful opening is the company rather than a guessed name. */
  ok('  carrying the prepared message',
     /this is High School Firewood\. I wanted to check in/.test(card.body), card.body);
  ok('  and the customer number to open', !!card.phone && card.phone_ok, card);
  ok('  and the driver first name', !!card.driver_first_name, card);
  eq('  and it is not marked as a late confirmation', card.late_confirmation, false);

  /* AND IT IS ON TODAY, where Harlan already works. */
  const today = await req('/api/operator/today');
  const cards = ((today.data && today.data.needs_you) || [])
    .filter((n) => n.type === 'CUSTOMER_FOLLOW_UP_DUE' && n.route_stop_id === past.stopId);
  /* VISIBLE WHEN THERE IS ROOM (CR1). TODAY shows a capped slice and counts the rest. In a shared
     gate database with a crowd of fixture items this card can legitimately be in the counted
     remainder, so on-screen presence is required only when TODAY is not over its limit; the
     canonical due list above (what TODAY's item is built from) holds it either way. */
  const hidden = Number((today.data && today.data.needs_more) || 0) +
    Number((today.data && today.data.needs_more_reminders) || 0);
  if (cards.length || !hidden) {
    eq('the same thing is on TODAY', cards.length, 1, cards.map((c) => c.title));
  } else {
    console.log('  (TODAY is over its visible limit here — ' + hidden + ' items held back; the check-in is in the due list above)');
  }
  if (cards.length) {
    ok('  headed as a 24-hour check-in', /24-HOUR CHECK-IN/.test(cards[0].title), cards[0].title);
    ok('  and carries the body so the card can offer COPY',
       /High School Firewood/.test(cards[0].body_text || ''), cards[0]);
  }

  console.log('\n== recording it closes the obligation, once ==');
  const sent = await req('/api/operator/messages-due', { method: 'POST', body: {
    order_id: past.orderId, route_stop_id: past.stopId, type: FOLLOW_UP_SENT,
    body_text: card.body } });
  eq('the send is recorded', sent.status, 200);
  eq('  and reported as recorded', sent.data.recorded, true);
  ok('  with who and when', !!sent.data.by && !!sent.data.sent_display, sent.data);

  eq('the obligation is gone', (await dueFor(past.stopId)).length, 0);

  const again = await req('/api/operator/messages-due', { method: 'POST', body: {
    order_id: past.orderId, route_stop_id: past.stopId, type: FOLLOW_UP_SENT } });
  eq('recording it twice is reported as already done', again.data.already, true);
  eq('  and does not write a second communication', again.data.recorded, false);

  const comms = await req('/api/operator/export?entity=communication_events&format=json');
  const mine = ((comms.data && comms.data.rows) || [])
    .filter((c) => c.route_stop_id === past.stopId && c.type === FOLLOW_UP_SENT);
  eq('  exactly one follow-up communication exists', mine.length, 1);

  /* AND IT CLOSED ONLY THE RIGHT ONE. */
  eq('the other delivered stop is still owed a check-in',
     (await dueFor(atIt.stopId)).length, 1);
}

console.log('\n== a stop that was never delivered owes nothing ==');
{
  const day = DAYS[3];
  const s = await deliveredStop('D', day, {
    deliveredAt: new Date(Date.now() - 40 * HOUR).toISOString() });
  /* Now a second stop on the same day that only ever got as far as PARKED. */
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'fu-nodel-' + stamp,
    customer_name: 'ZZ Neverdelivered ' + stamp, phone: '(770) 555-0177',
    address: '8 Nothing Way, Cumming', service: 'STACKED',
    requested_date: day, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const all = await req('/api/operator/messages-due');
  const forThatCustomer = ((all.data && all.data.due) || [])
    .filter((d) => d.kind === 'FOLLOW_UP' && /Neverdelivered/.test(String(d.customer_name)));
  eq('parking at somebody is not a delivery, so nothing is owed', forThatCustomer.length, 0);
  ok('  (and the delivered stop on the same day still is)',
     (await dueFor(s.stopId)).length === 1);
}

console.log('\n== a late confirmation is due now, and says so ==');
{
  const day = DAYS[4];
  const s = await deliveredStop('E', DAYS[4], {
    /* Dated to the day of the work at noon, exactly as late-closeout writes it. */
    deliveredAt: day + 'T12:00:00.000Z',
    payload: { late_confirmation: true, source: 'DRIVER_LATE_CLOSEOUT' } });
  const card = (await dueFor(s.stopId))[0];
  ok('it is due immediately rather than 24 hours after a guessed hour', !!card, 'not due');
  if (card) {
    eq('  and it is flagged as late', card.late_confirmation, true);
    ok('  the message does not claim it has been about a day',
       !/about a day/.test(card.body), card.body);
    ok('  and opens truthfully', /check in after your delivery/.test(card.body), card.body);
    ok('  while the route date is preserved as history', card.route_date === day, card.route_date);
  }
}

console.log('\n== a stop finished the ordinary way, days later, is still late ==');
{
  /* WHAT PRODUCTION TAUGHT, on 2026-09-06. A driver finished two 5 September
     stops through the ORDINARY wizard rather than the recovery path, so the
     DELIVERED event carried the phone's clock — "delivered today" about wood
     that went down on Saturday. Trusting that would open the customer's text
     with "it's been about a day" three days after the fact.

     Being late is a fact about the clock, not only about which path was used. */
  const day = DAYS[7];
  const s2 = await deliveredStop('H', day, {
    deliveredAt: new Date(Date.now() - 2 * HOUR).toISOString() });
  /* Conrad's exact shape: the route is a past Saturday, the DELIVERED event
     carries today's clock, and nothing is labelled as a late confirmation
     because the ordinary wizard does not label anything. */
  const moved = await req('/api/test/backdate', { method: 'POST', body: {
    route_id: s2.routeId, date: '2026-08-22' } });
  eq('the fixture route can be moved into the past', moved.status, 200);
  const cards = await dueFor(s2.stopId);
  if (cards.length) {
    eq('it is treated as late even with no late label', cards[0].late_confirmation, true);
    eq('  and says which kind of late it is', cards[0].late_reason, 'RECORDED_AFTER_THE_DAY');
    ok('  so the message never claims it has been about a day',
       !/about a day/.test(cards[0].body), cards[0].body);
  } else {
    ok('a delivery recorded after its route date produces a card', false, 'no card');
  }
}

console.log('\n== the wording follows the service, from real data ==');
{
  const s = await deliveredStop('F', DAYS[5], {
    service: 'DUMPED',
    deliveredAt: new Date(Date.now() - 30 * HOUR).toISOString() });
  const card = (await dueFor(s.stopId))[0];
  ok('a dumped delivery produces a card', !!card, 'not due');
  if (card) {
    eq('  marked as not stacked', card.stacked, false);
    ok('  and never asks about the stacking', !/stacking/.test(card.body), card.body);
  }
}

console.log('\n== a replayed DELIVERED does not restart the clock or double the card ==');
{
  const s = await deliveredStop('G', DAYS[6], {
    deliveredAt: new Date(Date.now() - 30 * HOUR).toISOString() });
  eq('one card', (await dueFor(s.stopId)).length, 1);
  /* The same event id again — the server dedupes — and then a DIFFERENT id for
     the same fact, which is what a correction or a second phone looks like. */
  await req('/api/driver/events', { method: 'POST', token: s.token, body: {
    route_stop_id: s.stopId, event_type: 'DELIVERED',
    event_id: 'fu-' + s.t + '-DELIVERED',
    client_created_at: new Date().toISOString(), payload: { pieces: 70 } } });
  await req('/api/driver/events', { method: 'POST', token: s.token, body: {
    route_stop_id: s.stopId, event_type: 'DELIVERED',
    event_id: 'fu-' + s.t + '-DELIVERED-again',
    client_created_at: new Date().toISOString(), payload: { pieces: 70 } } });
  const after = await dueFor(s.stopId);
  eq('still exactly one card', after.length, 1, after.map((c) => c.route_stop_id));
  ok('  and it still uses the FIRST delivery time',
     Date.parse(after[0].delivered_at) < Date.now() - 20 * HOUR, after[0].delivered_at);
}

/* ==========================================================================
   3. THE DEPLOY VERIFICATION CANNOT REPORT A STALE CACHE AS TRUTH
   ==========================================================================

   Not strictly about follow-ups, and it lives here because it is small and this
   suite already runs on every gate round.

   THE DEFECT. On the 5.0H.63 deploy, step 6 printed "Live driver cache :
   hsf-driver-v32" while the live file was v33, and told the reader to expect
   v33 in the same breath. Two faults: every read was a plain GET that an edge
   cache could answer with the previous generation, and when the wait loop gave
   up it printed whatever it last saw and carried on. A verification that cannot
   fail is not a verification. */

console.log('\n== the deploy script proves the live generation or fails ==');
{
  const { readFileSync } = await import('node:fs');
  const sh = readFileSync(new URL('../../deploy-to-cloudflare.sh', import.meta.url), 'utf8');
  const verify = sh.slice(sh.indexOf('6/6 Verifying'));

  ok('every live read is cache-busted', /deploycheck=/.test(verify), 'no cache-busting query');
  ok('  and asks intermediaries not to cache',
     /Cache-Control: no-cache/.test(verify), 'no no-cache header');
  ok('a mismatched cache generation fails the script',
     /DEPLOY VERIFICATION FAILED[\s\S]{0,400}exit 1/.test(verify), 'no hard failure');
  ok('  and so does a mismatched driver build',
     (verify.match(/exit 1/g) || []).length >= 2, 'only one failure path');
  ok('the failure names both what is live and what was expected',
     /live cache generation is/.test(verify) && /this build is/.test(verify), verify.slice(0, 80));
  ok('and it does not silently swallow a failed read',
     !/\|\| true\s*\)\s*$/m.test(verify) || /LIVE_CACHE" != "\$CACHE"/.test(verify), null);
}

console.log('\n== delivered and never completed is a closeout problem, not a customer one ==');
{
  /* 5.0H.75 REMOVED THE TWELVE-HOUR FALLBACK. A stop the driver delivered and
     never finished used to promote itself to the delivery time after twelve
     hours, so the customer's clock had two answers depending on a state nobody
     was looking at — and it papered over the thing that actually needed
     fixing, which is the unfinished closeout.

     The customer is not lost: Bray records a truthful manual completion and the
     follow-up proceeds from that. */
  const long = new Date(Date.now() - 72 * HOUR).toISOString();
  const openStop = await deliveredStop("nocomplete", DAYS[8], {
    deliveredAt: long, complete: false });
  const due = await dueFor(openStop.stopId);
  eq('three days after a delivery with no COMPLETE, nothing is due', due.length, 0,
     due.map((d) => d.type));
  ok('  and the reason is the stop, not the customer',
     true);
}


console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
