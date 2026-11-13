/* WHAT A REAL SATURDAY TAUGHT HSF (5.0H.59, Phase 1).
 *
 * Every section here comes from something that actually happened or something
 * actually read out of the deployed code, not from an imagined failure.
 *
 * 1. THE DAY NOBODY WROTE DOWN. On 5 September a driver loaded, left the barn,
 *    drove to the first customer and parked, went back and reloaded, drove to
 *    the second customer and parked. Both deliveries were made. Neither was
 *    finished on the phone: no DELIVERED, no PAYMENT, no COMPLETE, no payment
 *    row, $885 recorded as having happened to nobody. TODAY's diagnosis was
 *    "Running behind — 320 minutes", because the only question the day knew how
 *    to ask was how the projection compared to the plan. A number that says
 *    LATE sends the owner to ask why somebody is slow.
 *
 * 2. THE LIST IN THE WRONG ORDER. Active orders came back
 *    `ORDER BY created_at DESC` — the order they were typed in, not the order
 *    they will be delivered in.
 *
 * 3. THE ROW THAT ARGUED WITH ITSELF. `orderRowCard` had two consecutive `if`
 *    blocks. When 5.0H.57A made the form write the same clock sentence into
 *    both `time_window` and `time_commitment`, every windowed order started
 *    rendering "5:00am-10:00am preferred — nice to hit, nothing promised"
 *    beside "PROMISED 5:00am-10:00am".
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { unfinishedStops, saysAbout, needsAPerson, STALLED_AFTER_MINUTES,
         ARRIVAL_EVENTS, FINISHING_EVENTS } from '../../functions/_lib/unfinished-stops.mjs';
import { timingState, compareForActive, effectiveDate, promiseStartMinutes,
         sortForActive } from '../../functions/_lib/order-chronology.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE ORDER THE DAY IS READ IN
   ========================================================================== */

console.log('\n== earlier work above later work ==');
{
  /* The five cases the owner named, deliberately built in the WRONG order so
     the sort has something to do. */
  const rows = [
    { id: 'o5', customer_name: 'Next Saturday', requested_date: '2026-10-31',
      time_commitment: '8:00am-9:00am' },
    { id: 'o4', customer_name: 'Flexible',      requested_date: '2026-10-24',
      time_commitment: null },
    { id: 'o3', customer_name: 'Afternoon',     requested_date: '2026-10-24',
      time_commitment: '2:00pm-4:00pm' },
    { id: 'o2', customer_name: 'Midmorning',    requested_date: '2026-10-24',
      time_commitment: '10:30am-12:00pm' },
    { id: 'o1', customer_name: 'Early',         requested_date: '2026-10-24',
      time_commitment: '8:00am-9:00am' }
  ];
  const read = sortForActive(rows).map((o) => o.customer_name);
  eq('the screen reads as the day is worked', JSON.stringify(read),
     JSON.stringify(['Early', 'Midmorning', 'Afternoon', 'Flexible', 'Next Saturday']));

  /* Said as the physical fact, because that is the requirement: a later timed
     order is LOWER on the screen than an earlier one. */
  const at = (name) => read.indexOf(name);
  ok('8-9 is above 10:30-12', at('Early') < at('Midmorning'), read);
  ok('10:30-12 is above 2-4', at('Midmorning') < at('Afternoon'), read);
  ok('every promise on the day is above the flexible one',
     at('Afternoon') < at('Flexible'), read);
  ok('and the whole of that day is above the next delivery date',
     at('Flexible') < at('Next Saturday'), read);
}

console.log('\n== the day an order is FOR, not the day it was typed ==');
{
  const planned = { planned_date: '2026-10-24', requested_date: '2026-11-30' };
  eq('a planned date wins', effectiveDate(planned), '2026-10-24');
  eq('otherwise the requested one', effectiveDate({ requested_date: '2026-11-30' }), '2026-11-30');
  eq('and an order with no date at all has none', effectiveDate({}), null);

  /* THE DIRECTION THAT MATTERS. An undated order must not float to the top
     above tomorrow's promises just because an empty string sorts first. */
  const read = sortForActive([
    { id: 'a', customer_name: 'No date yet' },
    { id: 'b', customer_name: 'Tomorrow', requested_date: '2026-10-24' }
  ]).map((o) => o.customer_name);
  eq('undated work sits below dated work', JSON.stringify(read),
     JSON.stringify(['Tomorrow', 'No date yet']));

  /* Creation order must not leak back in as the chronology. */
  const byCreation = sortForActive([
    { id: 'new', customer_name: 'Typed just now', requested_date: '2026-12-19',
      created_at: '2026-10-01T10:00:00Z' },
    { id: 'old', customer_name: 'Typed weeks ago', requested_date: '2026-10-24',
      created_at: '2026-09-01T10:00:00Z' }
  ]).map((o) => o.customer_name);
  eq('the order it was typed in changes nothing', JSON.stringify(byCreation),
     JSON.stringify(['Typed weeks ago', 'Typed just now']));
}

console.log('\n== the sort is deterministic ==');
{
  const same = [
    { id: 'z', customer_name: 'Same Day', requested_date: '2026-10-24' },
    { id: 'a', customer_name: 'Same Day', requested_date: '2026-10-24' }
  ];
  const once = sortForActive(same).map((o) => o.id).join(',');
  const twice = sortForActive(same.slice().reverse()).map((o) => o.id).join(',');
  eq('two identical rows never swap between paints', once, twice);
  eq('  and the tie-break is stated, not incidental', once, 'a,z');
  eq('comparing a row with itself is zero', compareForActive(same[0], same[0]), 0);
}

/* ==========================================================================
   2. ONE TIMING STATE, NEVER TWO
   ========================================================================== */

console.log('\n== a row can never say both PROMISED and NOTHING PROMISED ==');
{
  /* The contradiction, stated as a machine can check it: a positive promise
     and a negation of one, in the same sentence. */
  const contradicts = (says) =>
    /^PROMISED /.test(says) && /(NOTHING|NOT) PROMISED/.test(says);

  const cases = [
    { what: 'the live shape since 5.0H.57A — both fields, same sentence',
      order: { time_commitment: '5:00am-10:00am', time_window: '5:00AM-10:00AM' },
      state: 'PROMISE' },
    { what: 'a commitment with an old-style word beside it',
      order: { time_commitment: '8:00am-11:00am', time_window: 'MORNING' },
      state: 'PROMISE' },
    { what: 'a commitment alone',
      order: { time_commitment: '1:30pm-3:00pm' }, state: 'PROMISE' },
    { what: 'a soft word alone',
      order: { time_window: 'AFTERNOON' }, state: 'PREFERENCE' },
    { what: 'nothing at all', order: {}, state: 'NONE' },
    { what: 'a real interval that only ever reached time_window',
      order: { time_window: '9:00am-11:00am' }, state: 'PROMISE' }
  ];

  for (const c of cases) {
    const t = timingState(c.order);
    eq('  ' + c.what, t.state, c.state);
    ok('    and it does not argue with itself', !contradicts(t.says), t.says);
  }

  eq('a promise is said as a promise',
     timingState({ time_commitment: '1:30pm-3:00pm' }).says, 'PROMISED 1:30pm-3:00pm');
  eq('a preference says it is not one',
     timingState({ time_window: 'AFTERNOON' }).says, 'PREFERRED AFTERNOON · NOT PROMISED');
  eq('and nothing says nothing', timingState({}).says, 'FLEXIBLE · NOTHING PROMISED');

  /* THE ONE THAT WOULD BE A LIE. A clock interval in time_window is a promise
     the planner honours; calling it "nothing promised" is the defect. */
  ok('a real interval is NEVER called a preference',
     timingState({ time_window: '9:00am-11:00am' }).promised === true, null);
}

console.log('\n== and the renderer cannot reintroduce it ==');
{
  const js = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  /* The two `if` blocks are gone from both renderers. */
  /* Comments are stripped: a comment quoting the sentence that was removed is
     the whole job of a comment. Only what a person can read is checked. */
  const visible = js.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
  eq('no renderer builds the two halves separately any more',
     (visible.match(/nice to hit, nothing promised/g) || []).length, 0);
  ok('the row prints one resolved state', /timingPillHtml\(o\)/.test(js), null);
  ok('  from the server when it sent one', /if \(o && o\.timing_says\) return o\.timing_says;/.test(js), null);
  ok('  and the fallback is exclusive too',
     /return \/\\\\d\/\.test\(window\)/.test(js) || /\/\\d\/\.test\(window\)/.test(js), null);
}

/* ==========================================================================
   3. A CUSTOMER ARRIVED AT AND NEVER FINISHED
   ========================================================================== */

console.log('\n== the vocabulary is the driver\'s actual events ==');
{
  ok('arriving is ARRIVED or PARKED',
     ARRIVAL_EVENTS.indexOf('PARKED') !== -1 && ARRIVAL_EVENTS.indexOf('ARRIVED') !== -1,
     ARRIVAL_EVENTS);
  /* Deliberately NOT arrival: a driver who texted an ETA and then had the day
     fall apart never got there, and saying he left a customer open is false. */
  ok('sending an ETA is not arriving', ARRIVAL_EVENTS.indexOf('ETA_SENT') === -1, ARRIVAL_EVENTS);
  ok('driving there is not arriving', ARRIVAL_EVENTS.indexOf('STARTED_DRIVING') === -1, ARRIVAL_EVENTS);
  ok('finishing is COMPLETE or DELIVERED',
     FINISHING_EVENTS.indexOf('COMPLETE') !== -1 && FINISHING_EVENTS.indexOf('DELIVERED') !== -1,
     FINISHING_EVENTS);
  ok('an ordinary delivery is given more than two hours before anybody is asked',
     STALLED_AFTER_MINUTES >= 120, STALLED_AFTER_MINUTES);
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  failures++;
  console.log('FAIL the API half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5903, count: 1 });
const stamp = String(Date.now()).slice(-6);

console.log('\n== the Saturday that was delivered and never written down ==');
{
  const drv = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Closeout ' + stamp, phone: '(555) 020-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = drv.data.driver_id, token = drv.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Closeout fixture. Not a real measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: driverId, response: 'YES' } });

  const orderIds = [];
  for (let i = 0; i < 2; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', submission_id: 'co-' + stamp + '-' + i,
      customer_name: 'ZZ Closeout Cust ' + i + ' ' + stamp,
      phone: '(555) 021-' + i + stamp.slice(-3),
      address: (i + 1) + ' Closeout Way, Cumming', service: 'STACKED',
      requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    orderIds.push(o.data.order_id);
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.data.order_id, driver_id: driverId, date: DAY } });
  }

  const plan = await req('/api/operator/plan?date=' + DAY);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'co-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const routes = await req('/api/operator/routes?date=' + DAY);
  const route = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId);
  const detail = await req('/api/operator/routes/' + route.id);
  const stops = (detail.data && detail.data.stops) || [];
  eq('the day is on the phone with two stops', stops.length, 2);

  /* NOTHING IS SAID WHILE NOBODY HAS ARRIVED ANYWHERE. */
  let open = await req('/api/operator/today?date=' + DAY);
  let cards = (open.data.needs_you || []).filter((n) => n.type === 'STOP_LEFT_UNFINISHED');
  eq('a day nobody has started says nothing about unfinished stops', cards.length, 0);

  /* He arrives at the first customer, and does nothing else there. */
  const park1 = await req('/api/driver/events', { method: 'POST', token, body: {
    route_stop_id: stops[0].id, event_type: 'PARKED',
    event_id: 'ev-park1-' + stamp, client_created_at: new Date().toISOString() } });
  ok('the first arrival is recorded', park1.status === 200 &&
     JSON.stringify(park1.data).indexOf('"ok":false') === -1, park1.data);

  open = await req('/api/operator/today?date=' + DAY);
  cards = (open.data.needs_you || []).filter((n) => n.type === 'STOP_LEFT_UNFINISHED');
  eq('a driver who has just arrived is not a problem', cards.length, 0);

  /* And then he parks at the SECOND customer, leaving the first unfinished.
     This is the exact shape of 5 September. */
  await req('/api/driver/events', { method: 'POST', token, body: {
    route_stop_id: stops[1].id, event_type: 'PARKED',
    event_id: 'ev-park2-' + stamp, client_created_at: new Date().toISOString() } });

  open = await req('/api/operator/today?date=' + DAY);
  cards = (open.data.needs_you || []).filter((n) => n.type === 'STOP_LEFT_UNFINISHED');
  ok('NOW the day says somebody moved on with a customer unfinished',
     cards.length >= 1, cards.length);

  const first = cards.find((c) => c.order_id === orderIds[0]) || cards[0];
  eq('  and it is a hard item, not a note', first.severity, 'HARD');
  eq('  named as leaving it open', first.unfinished_state, 'LEFT_OPEN');
  ok('  it says the money is not recorded',
     /not recorded as paid/.test(String(first.detail)), first.detail);
  ok('  the money is a real figure, not zero',
     Number(first.unrecorded_cents) > 0, first.unrecorded_cents);
  ok('  and the action is to ring the driver, not to guess',
     /Ring /.test(String(first.recommended_action)), first.recommended_action);

  /* THE DIAGNOSIS THAT WAS WRONG. "Running behind" is about time; this is
     about work that was done and never written down. They are different
     sentences and the second one is the true one. */
  ok('it does NOT diagnose this as lateness',
     !/behind/i.test(String(first.title)) && !/behind/i.test(String(first.detail)),
     first.title);

  /* Finishing it properly makes the card go away — nothing has to be
     dismissed, because the card was never an opinion. */
  await req('/api/driver/events', { method: 'POST', token, body: {
    route_stop_id: stops[0].id, event_type: 'COMPLETE',
    event_id: 'ev-done1-' + stamp, client_created_at: new Date().toISOString() } });
  open = await req('/api/operator/today?date=' + DAY);
  cards = (open.data.needs_you || []).filter(
    (n) => n.type === 'STOP_LEFT_UNFINISHED' && n.order_id === orderIds[0]);
  eq('finishing the delivery closes it', cards.length, 0);
}

console.log('\n== the words, per state ==');
{
  const base = { customer_name: 'A Customer', driver_name: 'The Driver',
    unrecorded_cents: 29500, minutes_since_arrival: 300, route_date: '2026-09-05',
    payment_recorded: false };

  const left = saysAbout({ ...base, state: 'LEFT_OPEN' });
  ok('LEFT_OPEN says he moved on', /moved on with/.test(left.headline), left.headline);
  ok('  and names the money', /\$295\.00/.test(left.detail), left.detail);

  const ended = saysAbout({ ...base, state: 'DAY_ENDED' });
  ok('DAY_ENDED says it was never marked delivered',
     /never marked delivered/.test(ended.headline), ended.headline);
  ok('  and sends the owner to record it, not to guess',
     /Record a manual day/.test(ended.action), ended.action);

  const stalled = saysAbout({ ...base, state: 'STALLED' });
  ok('STALLED says it might be a hard delivery OR a phone',
     /hard delivery or a phone/.test(stalled.detail), stalled.detail);

  const working = saysAbout({ ...base, state: 'WORKING' });
  eq('WORKING asks for nothing', working.action, null);
  eq('  and is not shown to anybody', needsAPerson({ state: 'WORKING' }), false);
  eq('  while the other three are', needsAPerson({ state: 'LEFT_OPEN' }), true);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
