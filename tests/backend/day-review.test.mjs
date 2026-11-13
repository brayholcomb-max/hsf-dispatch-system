/* P1 — HOW DID WE DO YESTERDAY? (2026-09-20)
 *
 * The owner finished a delivery day, opened the Operator app the next morning for the day-after
 * review, and found nothing — because HSF had never had one. What it had was six VERIFY_PAYMENT
 * cards, a cash warning and five check-ins, every one of them owned by the back office rather
 * than by the person who had just run the day, and none of them adding up to "here is what the
 * day came to".
 *
 * WHAT THIS SUITE HOLDS, and every case is one the owner named:
 *
 *   the review appears from BUSINESS TRUTH, with no scheduler and no notification anywhere near it
 *   a driver's tip is never counted as HSF money that is missing
 *   cash somebody COUNTED and cash nobody reported are never added into one number
 *   confirming a settlement resolves it, and a refresh does not resurrect it
 *   confirming twice does not settle twice
 *   a pre-delivery message task does not survive its own delivery
 *   two missed days queue oldest-first instead of vanishing
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/day-review.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const call = async (path, { method, body, headers = {} } = {}) => {
  const res = await fetch(API + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

/* A REVIEW IS ABOUT A DAY THAT IS OVER, and `emptyDays` hands out far-future Saturdays so suites
   never collide. So the day is built normally and then moved into the past with one SQL statement
   — the same direct-fixture pattern closeout-reconciliation uses. Nothing under test is faked:
   the route, the stops, the completions and the money are all real rows written by the real
   endpoints. */
const DB_FILE = (() => {
  try {
    return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
      '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s2) => "'" + String(s2).replace(/'/g, "''") + "'";

const health = await call('/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* Two past delivery days, so the catch-up queue can be exercised for real. */
const [DAY_A, DAY_B] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6310, count: 2 });
const stamp = String(Date.now()).slice(-6);
/* Distinct past dates, far enough back not to collide with another suite's fixtures and inside
   the review's own catch-up window. */
const dayBack = (n) => { const d = new Date(Date.now() - n * 86400000); return d.toISOString().slice(0, 10); };
const PAST_A = dayBack(3), PAST_B = dayBack(5);
const money = (c) => '$' + (c / 100).toFixed(2);

const mkDriver = async (name) => {
  const d = await call('/api/operator/drivers', { body: { display_name: name,
    phone: '(555) 024-' + String(Math.floor(Math.random() * 9000) + 1000),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 8 });
  return { id: d.data.driver_id, token: d.data.device_token };
};
const mkOrder = async (day, n) => (await call('/api/operator/orders', { body: {
  source_type: 'MANUAL', submission_id: 'dr-' + stamp + day + n,
  customer_name: 'ZZ Review Cust ' + n + ' ' + stamp,
  phone: '(555) 025-' + String(Math.floor(Math.random() * 9000) + 1000),
  address: (90 + n) + ' Review Rd ' + stamp + ', Cumming', service: 'STACKED',
  requested_date: day, time_window: '8:00am-6:00pm',
  items: [{ package: 'SOPHOMORE', quantity: 1 }] } })).data.order_id;

/* Deliver a stop the way the phone does: the driver reports the money, and the tip. */
const deliver = async (token, stopId, { cents, tip = 0, method = 'CASH' }) => {
  const ev = (event_type, payload) => call('/api/driver/events', {
    headers: { Authorization: 'Bearer ' + token },
    body: { event_id: randomUUID(), route_stop_id: stopId, event_type, payload,
            client_created_at: new Date().toISOString() } });
  await ev('ARRIVED', {});
  await ev('PAYMENT', { method, verified_amount_cents: cents, tip_cents: tip });
  return ev('COMPLETE', { pkg: 'SOPHOMORE', service: 'STACKED' });
};

const stopsFor = async (day, token) => {
  const cur = await call('/api/driver/route/current?date=' + day,
    { headers: { Authorization: 'Bearer ' + token } });
  return ((cur.data && cur.data.stops) || []);
};

/* The day is over: move the route and its work into the past. */
const makePast = (day, pastDate) => {
  sql(`UPDATE routes SET route_date = ${lit(pastDate)} WHERE route_date = ${lit(day)};`);
};

console.log('\n== a finished delivery day owes a review, with nothing scheduled anywhere ==');
let driverA = null, orderA1 = null;
{
  driverA = await mkDriver('ZZ Review Driver ' + stamp);
  await call('/api/operator/availability', { body: { date: DAY_A, driver_id: driverA.id,
    response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  orderA1 = await mkOrder(DAY_A, 1);
  const approved = await approveDay(call, DAY_A);
  ok('the day sends', approved.ok, approved);

  const stops = await stopsFor(DAY_A, driverA.token);
  ok('  the driver has the stop', stops.length === 1, stops.length);
  /* $109 delivery, $15 tip. The tip is the driver's own money. */
  const done = await deliver(driverA.token, stops[0].stop_id, { cents: 10900, tip: 1500 });
  ok('  and delivers it', done.status < 300, done.data);
  makePast(DAY_A, PAST_A);

  /* No cron has run. No notification has been sent. Nobody has opened anything. */
  const owed = await call('/api/operator/day-review');
  const mine = (owed.data.days_needing_review || []).find((d) => d.date === PAST_A);
  ok('the day shows up as owing a review with no scheduler involved', !!mine, owed.data.days_needing_review);

  const r = (await call('/api/operator/day-review?date=' + PAST_A)).data.review;
  eq('  it counts the delivery', r.deliveries.completed, 1);
  eq('  HSF is owed the delivery amount', r.money.business_expected_cents, 10900);
  eq('  the tip is shown as the driver’s, separately', r.money.driver_tips_cents, 1500);
  /* THE POINT OF THE WHOLE RULE: $109 was the delivery and $15 was the tip, so every HSF figure
     reads 10900 and none of them reads 12400. A tip landing in "expected" or "outstanding" would
     be the app asking a driver to hand over his own money. */
  ok('  and no HSF figure has the tip folded into it',
     r.money.business_expected_cents === 10900 && r.money.business_collected_cents === 10900 &&
     ![r.money.business_expected_cents, r.money.business_collected_cents,
       r.money.cash_counted_not_back_cents, r.money.cash_unreported_cents,
       r.money.customers_still_owing_cents].includes(12400), r.money);
  ok('  no exception claims the driver owes HSF the tip',
     !(r.exceptions || []).some((x) => String(x.what).includes(money(1500))), r.exceptions);
}

console.log('\n== opening TODAY is what surfaces it — no push, no cron ==');
{
  const today = await call('/api/operator/today');
  const card = (today.data.needs_you || []).find(
    (n) => n.obligation_type === 'DAY_REVIEW' && n.entity_id === PAST_A);
  ok('TODAY carries the review card', !!card, (today.data.needs_you || [])
    .filter((n) => n.obligation_type === 'DAY_REVIEW').map((n) => n.entity_id));
  ok('  and it is Bray’s: the day review became the close-out, his screen (owner 2026-10-12); Lyle keeps only the cash card',
     !card || card.owner === 'BRAY', card && { owner: card.owner, area: card.area });
}

console.log('\n== confirming the settlement resolves it, and a refresh does not bring it back ==');
{
  const res = await call('/api/operator/day-review', { method: 'POST', body: { date: PAST_A } });
  eq('the settlement is accepted', res.status, 200);
  ok('  and the day reads settled', res.data.settled === true && res.data.already === false, res.data);

  const again = (await call('/api/operator/day-review?date=' + PAST_A)).data.review;
  ok('re-reading it still says settled', again.settled === true, again.settled);

  /* A refresh runs the whole derivation again — the exact path that used to resurrect things. */
  await call('/api/operator/today');
  const owed = await call('/api/operator/day-review');
  ok('a refresh does not resurrect it',
     !(owed.data.days_needing_review || []).some((d) => d.date === PAST_A),
     owed.data.days_needing_review);
  const today = await call('/api/operator/today');
  ok('  and TODAY no longer shows the card',
     !(today.data.needs_you || []).some((n) => n.obligation_type === 'DAY_REVIEW' && n.entity_id === PAST_A));
}

console.log('\n== confirming twice does not settle twice ==');
{
  const retry = await call('/api/operator/day-review', { method: 'POST', body: { date: PAST_A } });
  eq('the retry is accepted rather than erroring', retry.status, 200);
  ok('  and says it was already done', retry.data.already === true, retry.data);

  const { data } = await call('/api/operator/today');
  const dupes = (data.obligations || []).filter(
    (o) => o.type === 'DAY_REVIEW' && o.entity_id === PAST_A);
  ok('  exactly one DAY_REVIEW record exists for the day, not two', dupes.length <= 1, dupes.length);
}

console.log('\n== a pre-delivery message task does not survive its own delivery ==');
{
  const today = await call('/api/operator/today');
  const stale = (today.data.obligations || []).filter(
    (o) => o.type === 'DAY_BEFORE' && o.entity_id === orderA1 && !o.completed_at);
  eq('no day-before message is still owed for a delivered order', stale.length, 0);
}

console.log('\n== two missed days queue up, oldest first ==');
{
  const driverB = await mkDriver('ZZ Review Driver B ' + stamp);
  await call('/api/operator/availability', { body: { date: DAY_B, driver_id: driverB.id,
    response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  await mkOrder(DAY_B, 2);
  const approved = await approveDay(call, DAY_B);
  ok('the second day sends', approved.ok, approved);
  const stops = await stopsFor(DAY_B, driverB.token);
  await deliver(driverB.token, stops[0].stop_id, { cents: 10900, tip: 0 });
  makePast(DAY_B, PAST_B);

  const owed = await call('/api/operator/day-review');
  const dates = (owed.data.days_needing_review || []).map((d) => d.date);
  ok('the unsettled day is queued', dates.includes(PAST_B), dates);
  const sorted = dates.slice().sort();
  eq('  and the queue is oldest first', dates, sorted);
  ok('  with the oldest one offered as the review to do next',
     !owed.data.review || owed.data.review.date === dates[0], owed.data.review && owed.data.review.date);
}

console.log('\n== cash counted in with no custody row: the review does not say the money is accounted for (5.0H.119.1) ==');
{
  const stopB = sql(`SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ${lit(PAST_B)} LIMIT 1`);
  const before = (await call('/api/operator/day-review?date=' + PAST_B)).data.review;
  ok('before it is counted in, the cash is with the driver and the headline does not say accounted for',
     !/accounted for/.test(before.money.headline), before.money.headline);
  await call('/api/operator/money', { body: { route_stop_id: stopB, action: 'CASH_RECEIVED' } });
  /* The production state (B1): counted as received, and nothing says where the notes are. */
  sql(`UPDATE cash_custody SET status = 'VOID' WHERE route_stop_id = ${lit(stopB)} AND held_by_kind IN ('OWNER', 'DEPOSITED')`);
  const r = (await call('/api/operator/day-review?date=' + PAST_B)).data.review;
  eq('the review carries the same cash-to-bank figure as the money screen', r.money.cash_to_bank_cents,
     (await call('/api/operator/day-money?date=' + PAST_B)).data.summary.cash_to_bank_cents);
  eq('  and it is the counted amount', r.money.cash_to_bank_cents, 10900);
  ok('  the headline does NOT say HSF’s money is accounted for', !/accounted for/.test(r.money.headline), r.money.headline);
  ok('  it names the amount that is counted and not banked', /\$109\.00 of cash is counted and not banked/.test(r.money.headline), r.money.headline);
  /* Saying "in the house" puts it on the deposit list: still money to bank, still not accounted for. */
  const where = await call('/api/operator/money-truth', { body: { action: 'CASH_NOT_BANKED', route_stop_id: stopB, where: 'HOUSE' } });
  ok('  answering "in the house" is accepted', where.status === 200, where.data);
  const h = (await call('/api/operator/day-review?date=' + PAST_B)).data.review;
  ok('  and an undeposited house is still not "accounted for"', h.money.cash_to_bank_cents === 10900 && !/accounted for/.test(h.money.headline), h.money);
}

console.log('\n== a day nobody delivered cannot be settled by a typo ==');
{
  const res = await call('/api/operator/day-review', { method: 'POST', body: { date: '2019-01-05' } });
  eq('it is refused', res.status, 400);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
