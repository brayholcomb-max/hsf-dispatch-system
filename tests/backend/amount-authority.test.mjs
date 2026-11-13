/* Pass 5.0H.21 Part 2 — one answer to "what does this customer owe".

   THE STATE THIS PROVES FIXED. Four things independently decided the amount:
   the frozen approval snapshot, `route_stop_amendments` written when a driver
   corrects the lines at the door, `orders.amount_due_cents` rewritten by a
   driver's final CUSTOM count, and `money-by-driver`, which re-priced the
   snapshot's items from scratch and never looked at the amendment at all.

   A mixed order corrected in the driveway from "Sophomore + Junior" to "2
   Juniors" was therefore $590 on the driver's phone, $404 on the Operator's
   money screen, and $404 in the revenue ledger. Three answers, none marked as
   the real one, and the Operator reconciling against a figure the customer was
   never charged.

   THE LIFECYCLE THIS SUITE HOLDS THE SYSTEM TO:

     BOOKED      what the customer was quoted
     FINALIZED   what HSF considers due for what was actually delivered — one
                 column, written by whatever last authorised a change
     VERIFIED    money actually recognised
     OUTSTANDING finalized minus verified, derived and never stored

   Completion, MONEY and the ledger must all read FINALIZED, and nothing
   downstream may re-price anything.

   FAKE DATA ONLY. Stamped drivers, stamped customers, dates this run owns.

     npx wrangler pages dev --port 8788
     node tests/backend/amount-authority.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => DB_FILE
  ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim() : null;

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN),
               'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* DAYS THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). `5200 + n + 16 * RUN_BLOCK` kept two runs
   of this suite apart and nothing else: on the gate's shared database it could land on a day
   another suite had already filled, and that suite's drivers and customers were then planned
   into this one. Each day is now asked of the server first (tests/fixture-day.mjs). */
const OWN_DAYS = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10501, count: 6 });
const dateFor = (n) => {
  if (!OWN_DAYS[n - 1]) throw new Error('dateFor(' + n + '): this suite only proved 6 days empty');
  return OWN_DAYS[n - 1];
};

let phoneSeq = 0;
const phone = () => '(555) 8' + String(10 + (++phoneSeq)).slice(-2) + '-' + tail;

ok('the suite can read the database the server writes', !!DB_FILE, D1_ROOT);

const std = (await call('/api/operator/standards')).data.standards.inputs;
const SOPH = Math.round(Number(std.SOPHOMORE.price) * 100);
const JUN = Math.round(Number(std.JUNIOR.price) * 100);
ok('live standards read', SOPH > 0 && JUN > 0, { SOPH, JUN });

async function approvedDay(n, label, items, extra = {}) {
  const date = dateFor(n);
  const made = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Amt ' + label + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = made.data.driver_id, token = made.data.device_token;
  await giveTruck(call, driverId, { capacity_juniors: 12,
    evidence_note: 'Amount authority fixture. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const order = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'amt-' + stamp + '-' + label,
    customer_name: 'ZZ Amt ' + label + ' ' + stamp,
    phone: phone(), address: label + ' Amt Rd', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(),
    items, ...extra } });
  const orderId = order.data.order_id;
  const customerName = 'ZZ Amt ' + label + ' ' + stamp;
  await call('/api/operator/assign', { body: { order_id: orderId, driver_id: driverId, date } });

  const offered = await call('/api/operator/plan?date=' + date);
  if (!offered.data || !offered.data.plan || !offered.data.plan_fingerprint) {
    return { ok: false, date, driverId, token, orderId, customerName };
  }
  await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'amt-' + stamp + '-' + label,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const rt = await call('/api/driver/route/current?date=' + date, { token });
  const stop = (rt.data.stops || []).find((s) => s.order_id === orderId);
  return { ok: !!stop, date, driverId, token, orderId, stop, customerName };
}

/* What every downstream reader says this customer owes. */
async function everyAnswer(day) {
  /* WHAT THE MONEY SCREEN SAYS THIS CUSTOMER OWES.

     `money-by-driver` reports per-driver CARDS, not a flat stop list: a card's
     `expected_cents` is the day's total for that driver, and the individual
     customers appear in the sub-lists it needs a person to act on (`unpaid`,
     `needs_verification`, `mismatches`). The card only counts a stop once it is
     COMPLETE — a delivery that has not happened is not money.

     Read from wherever this customer actually appears, and fall back to the
     card total when they are the only delivery on it. */
  const money = await call('/api/operator/money-by-driver?date=' + day.date);
  let moneyCents = null;
  for (const d of (money.data.drivers || [])) {
    if (d.driver_id !== day.driverId) continue;
    for (const list of [d.unpaid || [], d.needs_verification || [], d.mismatches || []]) {
      for (const s of list) {
        if (s.order_id === day.orderId) moneyCents = Number(s.expected_cents);
      }
    }
    if (moneyCents === null && d.deliveries === 1) moneyCents = Number(d.expected_cents);
  }
  const ledger = sql(
    `SELECT amount_cents FROM revenue_entries WHERE source_ref='stop:${day.stop.stop_id}'`);
  const finalized = sql(
    `SELECT finalized_amount_cents FROM route_stops WHERE id='${day.stop.stop_id}'`);
  const rt = await call('/api/driver/route/current?date=' + day.date, { token: day.token });
  const onPhone = (rt.data.stops || []).find((s) => s.order_id === day.orderId);
  return {
    finalized: finalized === '' ? null : Number(finalized),
    money: moneyCents,
    ledger: ledger === '' ? null : Number(ledger),
    phone: onPhone && onPhone.snapshot
      ? Number(onPhone.snapshot.amount_due_cents) : null
  };
}

/* ==========================================================================
   1 — A STANDARD ORDER: ONE NUMBER, EVERYWHERE
   ========================================================================== */
console.log('\n== 1 Junior: booked, finalized, completed, money, ledger ==');
{
  const day = await approvedDay(1, 'Std', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('the day is approved and downloaded', day.ok, day);

  const before = await everyAnswer(day);
  eq('approval froze the finalized amount', before.finalized, JUN);
  eq('  the phone shows the same', before.phone, JUN);
  /* MONEY deliberately counts only COMPLETE stops — an undelivered order is not
     money, and counting it would make every Saturday afternoon look like a
     shortfall. So it is checked after the delivery, below. */
  eq('  and MONEY does not count it before it is delivered', before.money, null);

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'amt_std_' + stamp, route_stop_id: day.stop.stop_id,
    event_type: 'COMPLETE', client_created_at: new Date().toISOString(), payload: {} }] } });

  const after = await everyAnswer(day);
  eq('after completion the ledger records the same amount', after.ledger, JUN);
  eq('  and MONEY still agrees', after.money, JUN);
  eq('  and the finalized amount did not move', after.finalized, JUN);
}

/* ==========================================================================
   2 — A MIXED ORDER: ADDITIVE, AND THE SAME EVERYWHERE
   ========================================================================== */
console.log('\n== Sophomore + Junior priced additively, once ==');
let mixed = null;
{
  mixed = await approvedDay(2, 'Mixed',
    [{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }]);
  ok('the mixed day is approved', mixed.ok, mixed);

  const a = await everyAnswer(mixed);
  eq('the finalized amount is the two lines added up', a.finalized, SOPH + JUN);
  eq('  the phone agrees', a.phone, SOPH + JUN);
}

/* ==========================================================================
   3 — THE CORRECTION CASE. THIS IS THE ONE THAT WAS BROKEN.
   ========================================================================== */
console.log('\n== corrected at the door: every screen follows ==');
{
  const rt = await call('/api/driver/route/current?date=' + mixed.date, { token: mixed.token });
  const stop = (rt.data.stops || []).find((s) => s.order_id === mixed.orderId);
  ok('the driver has the stop with its revision', !!(stop && stop.order_revision !== undefined),
    stop && stop.order_revision);

  const corrected = await call('/api/driver/order-correction', { token: mixed.token, body: {
    route_stop_id: stop.stop_id,
    items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'They took two Juniors, not a Sophomore and a Junior',
    write_key: 'amt_corr_' + stamp,
    expected_revision: stop.order_revision } });
  eq('the correction is accepted', corrected.status, 200);
  /* P2R: the driver PROPOSES; nothing moves until the Operator approves. */
  eq('  as a proposal the Operator decides on', corrected.data.proposed, true);
  eq('  showing what it would cost', corrected.data.proposed_amount_cents, JUN * 2);
  {
    const pre = await everyAnswer(mixed);
    eq('  and until then the finalized amount has NOT moved', pre.finalized === JUN * 2, false);
  }
  const approved = await call('/api/operator/correction-proposals', { body: {
    proposal_id: corrected.data.proposal_id, decision: 'APPROVE' } });
  eq('the Operator approves it', approved.data && approved.data.status, 'APPROVED');
  eq('  at the new total', approved.data && approved.data.amount_due_cents, JUN * 2);

  const a = await everyAnswer(mixed);
  eq('the finalized amount followed the correction', a.finalized, JUN * 2);
  eq('  the phone shows the corrected total', a.phone, JUN * 2);
  ok('  which is NOT what the snapshot alone would have said',
    JUN * 2 !== SOPH + JUN, { corrected: JUN * 2, snapshot: SOPH + JUN });

  /* And the amendment history is still there — the correction is recorded, not
     a silent replacement. */
  eq('the amendment is on file', sql(
    `SELECT COUNT(*) FROM route_stop_amendments WHERE route_stop_id='${stop.stop_id}'`), '1');
  ok('  with the driver\'s reason', /two Juniors/.test(sql(
    `SELECT reason FROM route_stop_amendments WHERE route_stop_id='${stop.stop_id}'`)));

  /* NOW COMPLETE IT. The ledger must record the corrected amount. */
  await call('/api/driver/events', { token: mixed.token, body: { events: [{
    event_id: 'amt_mix_' + stamp, route_stop_id: stop.stop_id,
    event_type: 'COMPLETE', client_created_at: new Date().toISOString(), payload: {} }] } });

  const b = await everyAnswer(mixed);
  eq('the LEDGER records the corrected amount', b.ledger, JUN * 2);
  /* THE ASSERTION THIS WHOLE SUITE EXISTS FOR: before this pass MONEY said
     $404 here — the pre-correction snapshot price — while the phone and the
     customer said $590. */
  eq('  and MONEY shows the corrected total, not the pre-correction one',
    b.money, JUN * 2);
  eq('  and the finalized amount is unchanged by completing it', b.finalized, JUN * 2);
  ok('every downstream answer is the same number',
    b.ledger === b.money && b.money === b.finalized, b);

  /* AND THE OTHER SCREENS, which each used to price this themselves: the route
     detail the Operator opens, TODAY's chase-the-money alerts, and the day's
     economics. Codex found that pointing completion and one money endpoint at
     the authority was not the same as pointing everything at it. */
  const routes = await call('/api/operator/routes?date=' + mixed.date);
  const myRoute = (routes.data.routes || []).find((r) => r.driver_id === mixed.driverId);
  if (myRoute) {
    const detail = await call('/api/operator/routes/' + myRoute.id);
    const row = (detail.data.stops || []).find((x) => x.order_id === mixed.orderId);
    ok('the route detail shows the corrected amount', !!row, detail.data.stops &&
      detail.data.stops.length);
    eq('  not the pre-correction one',
      Number(row.amount_due_cents ?? row.amount_cents), JUN * 2);
  }

  const econ = await call('/api/operator/day-economics?date=' + mixed.date);
  eq('the day economics count the corrected amount',
    Number(econ.data.revenue.scheduled_cents), JUN * 2);
  ok('  which is not the booked price', Number(econ.data.revenue.scheduled_cents) !== SOPH + JUN,
    { scheduled: econ.data.revenue.scheduled_cents, booked: SOPH + JUN });

  /* THE LOAD MANIFEST. The driver reads this at the barn while loading, and it
     totals the money for the load. It composed its own amount from snapshot
     plus amendment — right by accident, and a fifth place that could drift. */
  const manifest = await call('/api/driver/load?date=' + mixed.date + '&load=1',
    { token: mixed.token });
  const line = ((manifest.data.loads || [])[0] || {}).stops || [];
  const mineOnLoad = line.find((x) => x.order_id === mixed.orderId);
  ok('the load manifest lists this stop', !!mineOnLoad, line.map((x) => x.order_id));
  eq('  showing the corrected amount', Number(mineOnLoad.amount_due_cents), JUN * 2);

  /* THE SHEET BACKUP. Nothing reads it back, which is exactly why a wrong
     number here would go unnoticed until someone checked the app against it. */
  const mirror = await call('/api/operator/mirror-export');
  const flat = JSON.stringify(mirror.data);
  ok('the sheet backup is produced', mirror.status === 200, mirror.status);
  /* Find this order's own row rather than searching the whole payload: another
     fixture in the same database could carry the same figure and make a
     substring match pass for the wrong reason. */
  const tabs = mirror.data.tabs || {};
  const rows = [].concat(
    (tabs.ACTIVE_ORDERS && tabs.ACTIVE_ORDERS.rows) || [],
    (tabs.COMPLETED_ORDERS && tabs.COMPLETED_ORDERS.rows) || []);
  const myRow = rows.find(
    (r) => Array.isArray(r) && r.some((c) => String(c).includes(mixed.customerName)));
  ok('  containing this order', !!myRow, { name: mixed.customerName,
    row_count: Array.isArray(rows) ? rows.length : typeof rows });
  const dollars = (c) => Math.floor(c / 100) + '.' + String(c % 100).padStart(2, '0');
  ok('  with the corrected amount, not the booked one',
    myRow.includes(dollars(JUN * 2)) && !myRow.includes(dollars(SOPH + JUN)),
    { row: myRow, expected: dollars(JUN * 2) });
}

/* ==========================================================================
   4 — PARTIAL PAYMENT: OUTSTANDING IS DERIVED, NOT STORED
   ========================================================================== */
console.log('\n== $590 finalized, $300 collected, $290 outstanding ==');
{
  const day = await approvedDay(4, 'Partial', [{ package: 'JUNIOR', quantity: 2 }]);
  ok('the day is approved', day.ok, day);
  const finalized = JUN * 2;

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'amt_pay_' + stamp, route_stop_id: day.stop.stop_id,
    event_type: 'PAYMENT', client_created_at: new Date().toISOString(),
    payload: { method: 'CASH', verified_amount_cents: 30000 } }] } });
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'amt_pay_done_' + stamp, route_stop_id: day.stop.stop_id,
    event_type: 'COMPLETE', client_created_at: new Date().toISOString(), payload: {} }] } });

  const money = await call('/api/operator/money-by-driver?date=' + day.date);
  const card = (money.data.drivers || []).find((d) => d.driver_id === day.driverId);
  ok('the driver has a money card', !!card,
    (money.data.drivers || []).map((d) => d.driver_name));
  eq('  expecting the two Juniors', Number(card.expected_cents), finalized);
  /* A short payment must be visible somewhere a person will act on it —
     whichever list the reconciliation rules put it in. */
  const surfaced = [...(card.mismatches || []), ...(card.unpaid || []),
                    ...(card.needs_verification || [])]
    .find((x) => x.order_id === day.orderId);
  ok('a $300 payment against $590 is surfaced for the Operator, not silently accepted',
    !!surfaced || Number(card.outstanding_cents) > 0,
    { mismatches: card.mismatches, unpaid: card.unpaid,
      needs_verification: card.needs_verification,
      outstanding: card.outstanding_cents });
  if (surfaced && surfaced.expected_cents !== undefined) {
    eq('  and the expected figure is the FINALIZED amount',
      Number(surfaced.expected_cents), finalized);
  }
  /* THE ENDPOINT'S OWN ARITHMETIC, NOT THE TEST'S.

     The first version compared `card.expected_cents - 30000` against
     `finalized - 30000` — two expressions this test constructed from the same
     numbers. It could not have caught a wrong outstanding balance, which is the
     one thing it was there to check. Asserted against the figure the endpoint
     actually reports. */
  ok('the endpoint reports an outstanding balance', card.outstanding_cents !== undefined,
    Object.keys(card));
  eq('  and it is the finalized amount minus what was collected',
    Number(card.outstanding_cents), finalized - 30000);

  /* AND IT SAYS WHOSE MONEY IT IS.

     A part payment fell into none of the card's three lists — not unpaid (a
     method was recorded), not needing verification (cash is physical), not a
     mismatch (that branch only fires once a payment is verified). So the card
     reported outstanding money and named nobody, on the screen whose entire
     purpose is working out who to call. Making the total honest is only half
     the job. */
  ok('the part payment is listed against the customer',
    (card.short_paid || []).length === 1, card.short_paid);
  eq('  naming what is still owed',
    Number(card.short_paid[0].short_cents), finalized - 30000);
  ok('  and who took the part payment',
    /took the part payment/.test(String(card.short_paid[0].who)), card.short_paid[0]);
  eq('every outstanding penny is attributable to a named customer',
    Number(card.outstanding_unattributed_cents), 0);
  ok('  so the card is not settled', card.settled === false, card.settled);

  /* EVERY ACTIONABLE LINE CARRIES THE ID ITS BUTTON NEEDS.

     `route_stop_id` was selected by the query and then left off every entry, so
     the MONEY screen rendered three action buttons with an empty `data-stop`.
     The endpoint passed its tests the whole time; the buttons could not work.
     Asserted here for every list, not just the new one. */
  for (const listName of ['unpaid', 'needs_verification', 'mismatches', 'short_paid']) {
    for (const line of (card[listName] || [])) {
      ok('a ' + listName + ' line carries the stop its button acts on',
        !!line.route_stop_id, { list: listName, line });
    }
  }
  /* And the id is real — a present-but-wrong id would pass the check above. */
  eq('  and that stop exists', sql(
    `SELECT COUNT(*) FROM route_stops WHERE id='${card.short_paid[0].route_stop_id}'`), '1');
  eq('  which is not zero, because the customer still owes money',
    Number(card.outstanding_cents) > 0, true);
}

/* ==========================================================================
   5 — HISTORY IS NOT REPRICED BY TODAY'S STANDARDS
   ========================================================================== */
console.log('\n== a finished delivery keeps what it was worth ==');
{
  const day = await approvedDay(5, 'Hist', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('the day is approved', day.ok, day);
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'amt_hist_' + stamp, route_stop_id: day.stop.stop_id,
    event_type: 'COMPLETE', client_created_at: new Date().toISOString(), payload: {} }] } });

  const before = await everyAnswer(day);
  eq('the delivery is recorded at the Junior price', before.ledger, JUN);

  /* THE STANDARDS MOVE. A finished delivery must not follow them. */
  const bumped = Math.round(Number(std.JUNIOR.price) * 100) + 5000;
  const change = await call('/api/operator/standards', { method: 'POST', body: {
    inputs: { ...std, JUNIOR: { ...std.JUNIOR, price: bumped / 100 } },
    note: 'Amount authority test — raise the Junior price' } });
  ok('the price change is accepted', change.status === 200, change.status);

  const after = await everyAnswer(day);
  eq('the finished delivery still says what it was worth', after.finalized, JUN);
  eq('  the ledger did not move', after.ledger, JUN);
  eq('  and MONEY did not move', after.money, JUN);
  ok('  which is NOT the new price', JUN !== bumped, { was: JUN, now: bumped });

  /* Put it back, so the rest of the suite and every other suite sees the
     standards they expect. */
  const restore = await call('/api/operator/standards', { method: 'POST', body: {
    inputs: std, note: 'Amount authority test — restore shipped defaults' } });
  eq('the standards are restored', restore.status, 200);
}

/* ==========================================================================
   6 — A TIP IS NOT HSF REVENUE
   ========================================================================== */
console.log('\n== a driver tip stays out of every HSF figure ==');
{
  const day = await approvedDay(6, 'Tip', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('the day is approved', day.ok, day);
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'amt_tip_' + stamp, route_stop_id: day.stop.stop_id,
    event_type: 'PAYMENT', client_created_at: new Date().toISOString(),
    payload: { method: 'CASH', verified_amount_cents: JUN, tip_cents: 2000 } }] } });
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'amt_tip_done_' + stamp, route_stop_id: day.stop.stop_id,
    event_type: 'COMPLETE', client_created_at: new Date().toISOString(), payload: {} }] } });

  const a = await everyAnswer(day);
  eq('the finalized amount is the wood, not the wood plus the tip', a.finalized, JUN);
  eq('  and the ledger records the wood only', a.ledger, JUN);
  ok('  the tip is nowhere in the HSF amount', a.ledger !== JUN + 2000, a);

  /* THE OTHER HALF, WHICH THIS TEST USED TO SKIP ENTIRELY.

     Asserting only that the tip is ABSENT from HSF's figures passes just as
     happily when the tip is thrown away — which is exactly what was happening:
     `payment_status.tip_cents` existed and nothing wrote it. A test that cannot
     tell "correctly excluded" from "silently lost" is not testing the tip.
     (Codex audit, 5.0H.21.) */
  eq('the tip is STORED against the stop', sql(
    `SELECT tip_cents FROM payment_status WHERE route_stop_id='${day.stop.stop_id}'`), '2000');

  const tipCard = await call('/api/operator/money-by-driver?date=' + day.date);
  const mine = (tipCard.data.drivers || []).find((d) => d.driver_id === day.driverId);
  ok('  and the Operator can see it', !!mine, (tipCard.data.drivers || []).length);
  eq('  as the driver\'s money, counted separately', Number(mine.tips_cents), 2000);
  eq('  while what the customer owed stays the wood alone',
    Number(mine.expected_cents), JUN);
  eq('  and the tip does not pay down the bill', Number(mine.outstanding_cents), 0);

  /* A RETRY MUST NOT ERASE A BANKED TIP. The phone flushes its outbox more than
     once; an event replayed without the tip field previously overwrote it. */
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'amt_tip_retry_' + stamp, route_stop_id: day.stop.stop_id,
    event_type: 'PAYMENT', client_created_at: new Date().toISOString(),
    payload: { method: 'CASH', verified_amount_cents: JUN } }] } });
  eq('a replay without the tip does not erase it', sql(
    `SELECT tip_cents FROM payment_status WHERE route_stop_id='${day.stop.stop_id}'`), '2000');
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
