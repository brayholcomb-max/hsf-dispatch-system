/* SATURDAY ON A PIECE OF PAPER (5.0H.78)
 *
 * The failure this exists for: Cloudflare unreachable on a Saturday morning,
 * both apps dark, and everybody standing at a barn that has no signal on its
 * best day. Every fact needed to run the day — who is driving, whose house,
 * what wood, how much money, what was promised — lives only in a database
 * nobody can reach.
 *
 * HSF has been able to RECORD a manual day since 5.0H.54. It has never been
 * able to hand somebody the day before it goes wrong.
 *
 * The properties that make a printout worth carrying, each of which a
 * reasonable-looking implementation gets wrong:
 *
 *   IT IS THE DAY THE DRIVERS WERE SENT, not the day the planner would build
 *   now. The plan changes every time it is asked; the drivers agreed to one
 *   arrangement, and that is the one happening.
 *
 *   THE MONEY MATCHES THE PHONE. Two authorities about an amount is exactly the
 *   argument nobody wants at a customer's door.
 *
 *   A FINISHED STOP IS STILL ON IT. Dropping it leaves a person counting
 *   customers against the order Sheet and coming up short.
 *
 *   NO APPROVED ROUTE MEANS NO PACKET, said in words. Printing an unapproved
 *   proposal would put a route in a driver's hands that he never agreed to.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, routeForDriver, giveTruck } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY, EMPTY_DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 7822, count: 2 });
const stamp = String(Date.now()).slice(-6);

console.log('\n== a day with no approved route has no packet, and says why ==');
{
  const r = await req('/api/operator/fallback-packet?date=' + EMPTY_DAY);
  eq('it answers rather than erroring', r.status, 200);
  eq('  with nobody driving', (r.data.drivers || []).length, 0);
  ok('  and a sentence about approving the day first',
     typeof r.data.unavailable === 'string' && /[Aa]pprove/.test(r.data.unavailable),
     r.data.unavailable);
}

/* ---- a real approved day ---- */
let DRIVER = null, ROUTE = null;
{
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Packet ' + stamp, phone: '(555) 061-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  DRIVER = d.data && d.data.driver_id;
  await giveTruck(call, DRIVER, { capacity_juniors: 3 });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, response: 'YES',
    requested_start: '08:00', estimated_end: '17:00' } });
}

const CUSTOMER = 'ZZ Packet Customer ' + stamp;
const STREET = stamp + ' Packet Road';
const ACCESS = 'Gate code is on the mailbox post';
{
  await req('/api/operator/orders', { method: 'POST', body: {
    customer_name: CUSTOMER, phone: '(555) 062-' + stamp.slice(-4), address: STREET,
    requested_date: DAY, planned_date: DAY,
    items: [{ package: 'SOPHOMORE', quantity: 1 }], service: 'STACKED',
    placement_access: ACCESS, time_commitment: '8:00 AM to 10:00 AM',
    payment_preference: 'CASH' } });

  const a = await approveDay(call, DAY);
  ok('the day was approved and sent', a.ok,
     { status: a.status, reason: a.reason, data: a.data });
  ROUTE = await routeForDriver(call, DAY, DRIVER);
}

console.log('\n== the packet is the day the drivers were sent ==');
{
  const r = await req('/api/operator/fallback-packet?date=' + DAY);
  eq('it answers', r.status, 200);
  eq('  with nothing missing to explain', r.data.unavailable, null);
  eq('  and one driver on it', (r.data.drivers || []).length, 1);

  const d = (r.data.drivers || [])[0] || {};
  ok('the driver is named', /ZZ Packet/.test(d.driver_name || ''), d.driver_name);
  ok('  with a number to ring', !!d.driver_phone, d.driver_phone);
  eq('  and the version of the route they actually hold', d.route_version, ROUTE && ROUTE.version);

  const s = (d.stops || [])[0] || {};
  eq('the customer is on it by name', s.customer_name, CUSTOMER);
  eq('  with the address to drive to', s.address, STREET);
  ok('  and a number to ring', !!s.phone, s.phone);
  ok('  and what wood to load', !!s.wood, s.wood);
  /* 5.0H.79G: the pieces, not the category; the load; the planned clock time. */
  ok('  in pieces a person counts, not a category',
     /1× Sophomore/.test(s.wood || '') && !/MIXED/.test(s.wood || ''), s.wood);
  ok('  and whether it is stacked, in words', /STACK IT/.test(s.wood || ''), s.wood);
  eq('  and which load it goes on', s.load, 1);
  ok('  and the planned time as a clock a person reads',
     /^\d{1,2}:\d\d (AM|PM)$/.test(s.planned_arrival || ''), s.planned_arrival);
  eq('  and that money is collected at this door', s.collect, true);

  /* THE MONEY. A packet that prints a different number from the driver's phone
     is worse than a packet with no number at all. */
  ok('  and the money, formatted for a person', /^\$\d+\.\d\d$/.test(s.amount || ''), s.amount);
  const board = await req('/api/operator/routes/' + (ROUTE && ROUTE.id));
  const onPhone = ((board.data && board.data.stops) || [])[0];
  const phoneAmount = onPhone && (onPhone.amount_due_display || onPhone.amount_display);
  if (phoneAmount) {
    eq('  and it is the SAME money the driver’s phone shows',
       String(s.amount).replace('$', ''), String(phoneAmount).replace('$', ''));
  }

  /* THE PROMISE AS A SENTENCE, because a person keeping it by hand needs the
     commitment that was recorded rather than the planner's minute offsets.
     HSF normalises what was typed ("8:00 AM to 10:00 AM" is stored as
     "8:00am-10:00am"), so the assertion is on the times, not the punctuation. */
  ok('  and the promise, with both ends of it',
     /8:00/.test(s.promised || '') && /10:00/.test(s.promised || ''), s.promised);
  eq('  and how to get in', s.access, ACCESS);
  eq('  and how they mean to pay', s.pays_by, 'CASH');

  /* A PREDICTED ARRIVAL MUST NEVER READ AS A PROMISE. On a manual Saturday it
     is a starting order; printed as a time it turns every ordinary delay into
     a broken promise. */
  ok('a predicted arrival, if there is one, is not confused with the promise',
     s.planned_arrival === null || s.planned_arrival !== s.promised,
     { planned: s.planned_arrival, promised: s.promised });

  ok('somewhere to write on it — the date it is for', r.data.date === DAY, r.data.date);
  ok('  and when it was printed', typeof r.data.generated_at === 'string' && r.data.generated_at.length > 10,
     r.data.generated_at);
  ok('  and what the day is worth in total', /^\$\d+\.\d\d$/.test(r.data.money_expected || ''),
     r.data.money_expected);
  eq('  and how many customers to count against the Sheet', r.data.stops, 1);
}

console.log('\n== it is not open to the world ==');
{
  const anon = await req('/api/operator/fallback-packet?date=' + DAY, { token: null });
  ok('an unauthenticated packet request is refused',
     anon.status === 401 || anon.status === 403, { status: anon.status });
  const bad = await req('/api/operator/fallback-packet?date=whenever');
  eq('and a malformed date is refused rather than guessed at', bad.status, 400);
}

console.log('\n== printing it changes nothing ==');
{
  const before = await req('/api/operator/routes?date=' + DAY);
  await req('/api/operator/fallback-packet?date=' + DAY);
  const after = await req('/api/operator/routes?date=' + DAY);
  eq('the routes are untouched',
     JSON.stringify(after.data.routes), JSON.stringify(before.data.routes));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
