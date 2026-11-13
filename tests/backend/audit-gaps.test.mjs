/* Pass 5.0H.21 — the gaps an INDEPENDENT audit found after the pass believed
   itself finished, and the regressions that hold them closed.

   Everything here was written because an auditor read the same code the
   implementation had just tested and found it still wrong. That is worth
   recording as its own suite rather than scattering: these are the failure
   shapes this project keeps producing, and they are all the same shape —

     A NUMBER THAT MEANS ONE THING BEING USED AS IF IT MEANT ANOTHER.

   what was owed used as what was collected; what was collected used as what
   reached the barn; a cumulative total read as a per-statement one; an absent
   value and a reported zero collapsed into each other; a capped list presented
   as a complete one.

   FAKE DATA ONLY. Stamped drivers, stamped customers, dates this run owns.

     npx wrangler pages dev --port 8788
     node tests/backend/audit-gaps.test.mjs */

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
/* A write that is expected to succeed. Fixture setup, not an assertion. */
const sqlRawGap = (q) => {
  try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) { return String((e && (e.stderr || e.message)) || 'refused'); }
};
const sqlRaw = (q) => {
  try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) { return String((e && (e.stderr || e.message)) || 'refused'); }
};

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

/* P2R: A DRIVER PROPOSES, A PERSON DECIDES. A driver's correction no longer rewrites the
   order by itself — it is a proposal, and the same transaction runs when the Operator
   approves it. These cases are about what happens AFTER a correction takes effect, so each
   one approves it exactly as the Operator would, and then checks the same guarantees. */
const approveProposal = (res) => (res && res.data && res.data.proposal_id)
  ? call('/api/operator/correction-proposals', { body: {
      proposal_id: res.data.proposal_id, decision: 'APPROVE' } })
  : Promise.resolve(null);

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
/* DAYS THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). `6100 + n + 16 * RUN_BLOCK` kept two runs
   of this suite apart and nothing else: on the gate's shared database it could land on a day
   another suite had already filled, and that suite's drivers and customers were then planned
   into this one. Each day is now asked of the server first (tests/fixture-day.mjs). */
const OWN_DAYS = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10502, count: 25 });
const dateFor = (n) => {
  if (!OWN_DAYS[n - 1]) throw new Error('dateFor(' + n + '): this suite only proved 25 days empty');
  return OWN_DAYS[n - 1];
};
let phoneSeq = 0;
const phone = () => '(555) 8' + String(40 + (++phoneSeq)).slice(-2) + '-' + tail;

ok('the suite can read the database the server writes', !!DB_FILE, D1_ROOT);

const std = (await call('/api/operator/standards')).data.standards.inputs;
const JUN = Math.round(Number(std.JUNIOR.price) * 100);
ok('live standards read', JUN > 0, { JUN });

/* One measured truck is 20 junior-equivalents at most — the Operator app
   refuses more, on the grounds that nobody has a truck that big. So a day
   bigger than one driver's Saturday needs more drivers, not a bigger number. */
async function approvedDay(n, label, items, count = 1, drivers = 1) {
  const date = dateFor(n);
  const crew = [];
  for (let d = 0; d < drivers; d++) {
    const made = await call('/api/operator/drivers', { body: {
      display_name: 'ZZ Gap ' + label + ' ' + d + ' ' + stamp, phone: phone(),
      training_status: 'READY', driver_tier: 1, issue_device: true } });
    const id = made.data.driver_id;
    await giveTruck(call, id, { capacity_juniors: 20,
      evidence_note: 'Audit-gap fixture. Not a real measurement.' });
    await call('/api/operator/availability', { body: { date, driver_id: id, response: 'YES' } });
    crew.push({ driverId: id, token: made.data.device_token });
  }
  const driverId = crew[0].driverId, token = crew[0].token;

  const orderIds = [];
  for (let i = 0; i < count; i++) {
    const o = await call('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'gap-' + stamp + '-' + label + '-' + i,
      customer_name: 'ZZ Gap ' + label + ' ' + i + ' ' + stamp,
      phone: phone(), address: i + ' Gap Rd', service: 'STACKED',
      requested_date: date, source_timestamp: new Date().toISOString(), items } });
    orderIds.push(o.data.order_id);
    await call('/api/operator/assign', { body: {
      order_id: o.data.order_id, driver_id: crew[i % crew.length].driverId, date } });
  }

  const offered = await call('/api/operator/plan?date=' + date);
  if (!offered.data || !offered.data.plan || !offered.data.plan_fingerprint) {
    return { ok: false, date, driverId, token, orderIds,
             reason: JSON.stringify({ reason: offered.data && offered.data.reason,
               status: offered.status }).slice(0, 300) };
  }
  const approved = await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'gap-' + stamp + '-' + label,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  const why = approved.status >= 400
    ? JSON.stringify(approved.data).slice(0, 400)
    : 'approved ' + approved.status;

  const rt = await call('/api/driver/route/current?date=' + date, { token });
  const stops = (rt.data.stops || []).map((x) => ({
    ...x, order_revision: x.order_revision ?? (x.snapshot && x.snapshot.order_revision) }));
  return { ok: stops.length > 0, date, driverId, token, orderIds, stops,
           route: rt.data.route, crew, reason: why };
}
const cardFor = async (day) => {
  const m = await call('/api/operator/money-by-driver?date=' + day.date);
  return (m.data.drivers || []).find((d) => d.driver_id === day.driverId);
};

/* ==========================================================================
   1 — WHAT IS IN THE DRIVER'S POCKET IS WHAT THEY TOOK

   `physical_with_driver_cents` added the amount OWED. On a partly-paid
   delivery the barn was told the driver is carrying money the customer still
   has, so counting the cash comes up short and the driver gets asked about it.
   ========================================================================== */
console.log('\n== partial cash: the driver carries what they took, not what was owed ==');
{
  const day = await approvedDay(1, 'Pocket', [{ package: 'JUNIOR', quantity: 2 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;
  const finalized = JUN * 2;

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_pay_' + stamp, route_stop_id: stopId, event_type: 'PAYMENT',
    client_created_at: new Date().toISOString(),
    payload: { method: 'CASH', verified_amount_cents: 30000 } }] } });
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_done_' + stamp, route_stop_id: stopId, event_type: 'COMPLETE',
    client_created_at: new Date().toISOString(), payload: {} }] } });

  const card = await cardFor(day);
  ok('the driver has a money card', !!card);
  eq('the delivery was worth the full amount', Number(card.expected_cents), finalized);
  eq('  the customer paid part of it', Number(card.collected_cents), 30000);
  eq('  so they still owe the rest', Number(card.outstanding_cents), finalized - 30000);
  /* THE ASSERTION THIS CASE EXISTS FOR. */
  eq('the driver is carrying what the customer handed over',
    Number(card.physical_with_driver_cents), 30000);
  ok('  NOT the amount that was owed',
    Number(card.physical_with_driver_cents) !== finalized,
    { carrying: card.physical_with_driver_cents, owed: finalized });
}

/* ==========================================================================
   2 — A REPORTED ZERO IS NOT "NO FIGURE GIVEN"

   `Number(x || 0)` collapsed them, and a settled status then substituted the
   full expected amount — so recording that a customer paid nothing marked them
   as having paid in full.
   ========================================================================== */
console.log('\n== a confirmed $0 does not erase the bill ==');
{
  const day = await approvedDay(2, 'Zero', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_zero_' + stamp, route_stop_id: stopId, event_type: 'COMPLETE',
    client_created_at: new Date().toISOString(), payload: {} }] } });

  /* Somebody records a verified ZERO and marks it reconciled — a real mistake,
     and the shape the defect needed. */
  sqlRaw(`INSERT INTO payment_status
            (route_stop_id, method, verified_amount_cents, reconciliation_status, updated_at)
          VALUES ('${stopId}', 'CASH', 0, 'VERIFIED', '${new Date().toISOString()}')
          ON CONFLICT(route_stop_id) DO UPDATE SET
            method='CASH', verified_amount_cents=0, reconciliation_status='VERIFIED'`);

  const card = await cardFor(day);
  ok('the driver has a money card', !!card);
  eq('nothing was collected', Number(card.collected_cents), 0);
  eq('so the whole amount is still outstanding',
    Number(card.outstanding_cents), Number(card.expected_cents));
  ok('  and the bill was not erased', Number(card.outstanding_cents) > 0, card);
}

/* ==========================================================================
   3 — THE PHONE READS THE AUTHORITY

   The route download composed snapshot-plus-amendment and never read the
   finalized amount. This is the number the driver reads to the customer.
   ========================================================================== */
console.log('\n== the driver\'s screen shows the finalized amount ==');
{
  const day = await approvedDay(3, 'Phone', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;

  /* An authorised correction that writes the authority WITHOUT an amendment —
     the exact path that left the phone and the ledger disagreeing. */
  const newAmount = JUN + 7500;
  sqlRaw(`UPDATE route_stops
             SET finalized_amount_cents=${newAmount},
                 finalized_basis='CORRECTION:test-authority',
                 finalized_at='${new Date().toISOString()}'
           WHERE id='${stopId}'`);
  eq('the authority holds the new amount', sql(
    `SELECT finalized_amount_cents FROM route_stops WHERE id='${stopId}'`), String(newAmount));

  const rt = await call('/api/driver/route/current?date=' + day.date, { token: day.token });
  const stop = (rt.data.stops || []).find((s) => s.stop_id === stopId);
  ok('the phone still has the stop', !!stop);
  eq('and it shows the finalized amount',
    Number(stop.snapshot.amount_due_cents), newAmount);
  eq('  including the dollar string the app displays',
    stop.amount_due_display, (newAmount / 100).toFixed(2));
  ok('  which is not the approved snapshot price',
    Number(stop.snapshot.amount_due_cents) !== JUN, stop.snapshot.amount_due_cents);
}

/* ==========================================================================
   4 — ONE RESPONSE, ONE PRICE

   day-economics summed the day from the finalized amount and each driver's row
   from `orders.amount_due_cents`, so one payload could disagree with itself.
   ========================================================================== */
console.log('\n== the day total and the driver row agree ==');
{
  const day = await approvedDay(4, 'Econ', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;

  /* Move the order's own amount WITHOUT re-approving — the divergence case. */
  sqlRaw(`UPDATE orders SET amount_due_cents=${JUN + 12345}
           WHERE id='${day.orderIds[0]}'`);

  const econ = await call('/api/operator/day-economics?date=' + day.date);
  const mine = (econ.data.drivers || []).find((d) => d.driver_id === day.driverId);
  ok('the day has a driver row', !!mine, (econ.data.drivers || []).map((d) => d.driver_id));
  eq('the driver row reads the finalized amount', Number(mine.revenue_cents), JUN);
  eq('  and matches the day total',
    Number(mine.revenue_cents), Number(econ.data.revenue.scheduled_cents));
  ok('  neither having followed the unapproved edit',
    Number(mine.revenue_cents) !== JUN + 12345, mine);
}

/* ==========================================================================
   5 — A COLLECTION IS JUDGED AGAINST WHAT THE DRIVER WAS SHOWN

   The mismatch alarm repriced from `orders.amount_due_cents`, which an Operator
   can edit after approval. Collecting exactly the amount on the phone therefore
   raised a money alarm about a price nobody was ever quoted.
   ========================================================================== */
console.log('\n== collecting the amount on the phone is not a mismatch ==');
{
  const day = await approvedDay(5, 'Mismatch', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;

  /* The Operator edits the price after the day went out, without re-approving. */
  sqlRaw(`UPDATE orders SET amount_due_cents=${JUN + 9900}
           WHERE id='${day.orderIds[0]}'`);

  /* The driver collects exactly what their phone said. */
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_mm_' + stamp, route_stop_id: stopId, event_type: 'PAYMENT',
    client_created_at: new Date().toISOString(),
    payload: { method: 'CASH', verified_amount_cents: JUN } }] } });

  const raised = sql(`SELECT COUNT(*) FROM exceptions
                       WHERE route_stop_id='${stopId}' AND type='PAYMENT_MISMATCH'`);
  eq('no money alarm is raised', raised, '0');
}

/* ==========================================================================
   6 — THE DATABASE REFUSES A NEGATIVE AMOUNT ON THE WAY IN TOO

   0030 guarded UPDATE only. A constraint that holds only because nobody
   INSERTs is not a constraint.
   ========================================================================== */
console.log('\n== a negative finalized amount is refused, insert or update ==');
if (DB_FILE) {
  const day = await approvedDay(6, 'Negative', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;

  const onUpdate = sqlRaw(
    `UPDATE route_stops SET finalized_amount_cents=-500 WHERE id='${stopId}'`);
  ok('an UPDATE to a negative amount is refused',
    /negative|abort/i.test(onUpdate), onUpdate.slice(0, 120));

  const row = sql(`SELECT route_id, order_id, stop_sequence FROM route_stops WHERE id='${stopId}'`);
  const [routeId, orderId, seq] = String(row).split('|');
  const onInsert = sqlRaw(
    `INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status,
                              finalized_amount_cents, created_at, updated_at)
     VALUES ('rs_neg_${stamp}', '${routeId}', '${orderId}', ${Number(seq) + 90},
             'PENDING', -500, '${new Date().toISOString()}', '${new Date().toISOString()}')`);
  ok('an INSERT of a negative amount is refused too',
    /negative|abort/i.test(onInsert), onInsert.slice(0, 160));
  eq('  and no such row exists', sql(
    `SELECT COUNT(*) FROM route_stops WHERE id='rs_neg_${stamp}'`), '0');
}

/* ==========================================================================
   7 — READING BY MORE IDS THAN ONE QUERY CAN BIND

   `day-commit.mjs` and `day-economics.js` bound every order id on a day into a
   single `WHERE id IN (?,?,…)`. D1 caps bound parameters well below SQLite's
   limit, so past that count the query fails outright — the day simply cannot be
   read or approved, discovered on the Saturday it happens. Several call sites
   already sliced at 80 by hand and several did not; `selectIn` in `_lib/db.mjs`
   is now the one place, and this proves the boundary is actually crossed.

   Deliberately NOT routed through approval: the optimizer takes ~37 seconds on
   a day this size and falls over before the chunking is ever reached. That is a
   real ceiling and a separate problem — see the note in TEST_REPORT — but it
   would make this test about the optimizer instead of about the read.
   ========================================================================== */
console.log('\n== a day with more orders than fit in one bound query ==');
{
  const date = dateFor(7);
  const N = 130;   /* two full chunks and a remainder */
  const made = [];
  for (let i = 0; i < N; i++) {
    const o = await call('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'gapbig-' + stamp + '-' + i,
      customer_name: 'ZZ Gap Big ' + i + ' ' + stamp,
      phone: phone(), address: i + ' Big Rd', service: 'STACKED',
      requested_date: date, source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (o.data && o.data.order_id) made.push(o.data.order_id);
  }
  eq('the day holds more orders than one query can bind', made.length, N);
  ok('  which is past the 80-id chunk boundary', N > 80, N);

  /* day-economics reads every order's item lines by id list. Before the fix
     this threw; the endpoint answering at all is the assertion. */
  const econ = await call('/api/operator/day-economics?date=' + date);
  eq('the day economics endpoint answers', econ.status, 200);
  eq('  having read every order', Number(econ.data.revenue.order_count), N);
  eq('  and priced every one of them from its item lines',
    Number(econ.data.revenue.scheduled_cents), JUN * N);
  ok('  which it could not do if a chunk had been dropped',
    Number(econ.data.revenue.scheduled_cents) === JUN * N,
    { got: econ.data.revenue.scheduled_cents, expected: JUN * N });

  /* And the planner READ of the same day — the other unchunked list. Offering a
     plan is allowed to refuse on workload; failing to read is not. */
  const offered = await call('/api/operator/plan?date=' + date);
  eq('the planner can at least READ a day this size', offered.status, 200);
  ok('  reporting on every order rather than erroring',
    offered.data && (offered.data.plan !== undefined || offered.data.reason !== undefined),
    Object.keys(offered.data || {}));
}

/* ==========================================================================
   8 — LISTS SAY WHEN THEY ARE CAPPED

   Three operator-facing lists returned a fixed maximum and said nothing, so a
   busy season silently dropped the oldest rows off the only screen showing
   them. The caps are correct; the silence was not.
   ========================================================================== */
console.log('\n== a capped list says it is capped ==');
{
  const orders = await call('/api/operator/orders');
  ok('the orders list reports how many it is showing',
    orders.data.showing !== undefined, Object.keys(orders.data));
  ok('  and how many match', orders.data.total_matching !== null &&
    orders.data.total_matching !== undefined, orders.data.total_matching);
  ok('  and the two are consistent',
    Number(orders.data.total_matching) >= Number(orders.data.showing), orders.data);
  eq('  with truncation stated, not implied',
    orders.data.truncated,
    Number(orders.data.total_matching) > Number(orders.data.showing));
  if (orders.data.truncated) {
    ok('  in a sentence naming what to do about it',
      /narrow/i.test(String(orders.data.truncated_note)), orders.data.truncated_note);
  }

  const probs = await call('/api/operator/problems');
  ok('the problems list reports how many it is showing',
    probs.data.showing !== undefined, Object.keys(probs.data));
  ok('  and never claims fewer open problems than it lists',
    Number(probs.data.open_count) >= Number(probs.data.showing), probs.data);

  const rev = await call('/api/operator/revenue');
  ok('the money list reports its true total',
    rev.data.needs_action_total !== undefined, Object.keys(rev.data));
  ok('  and never fewer than it shows',
    Number(rev.data.needs_action_total) >= (rev.data.needs_action || []).length, rev.data);

  const revs = await call('/api/operator/reviews');
  ok('the reviews list reports how many it is showing',
    revs.data.showing !== undefined, Object.keys(revs.data));
  ok('  and never fewer than it shows',
    Number(revs.data.total_matching) >= Number(revs.data.showing), revs.data);
  eq('  with truncation stated, not implied', revs.data.truncated,
    Number(revs.data.total_matching) > Number(revs.data.showing));

  const mirror = await call('/api/operator/mirror-export');
  ok('the sheet backup states its coverage', !!mirror.data.coverage, Object.keys(mirror.data));
  ok('  saying whether the money history is complete',
    mirror.data.coverage.money_complete !== undefined, mirror.data.coverage);
  if (mirror.data.coverage.money_complete === false) {
    ok('  and saying so in the sheet itself, not only in the JSON',
      /PARTIAL/.test(JSON.stringify(mirror.data.tabs.SYNC_STATUS)),
      mirror.data.tabs.SYNC_STATUS.rows.slice(-2));
  }
}

/* ==========================================================================
   9 — THE BACKFILL THAT RESTATED CUSTOM DELIVERIES AT THE WRONG PRICE

   Before 0030 existed, a driver reporting a final CUSTOM piece count made
   `events.js` reprice the order and write the result to `orders.amount_due_cents`
   — and NOT an amendment row, because amendments are for item corrections. 0031
   looked for an amendment, found none, and backfilled the frozen approval
   snapshot: the price from BEFORE the driver counted. Those deliveries claimed
   the customer was charged something they were not.

   0032 restates them, narrowly, and records what it changed. This asserts the
   INVARIANT rather than re-running the migration: after 0032 no such row may
   remain. Delete 0032 and this fails.
   ========================================================================== */
console.log('\n== no CUSTOM delivery is left restated at the pre-count price ==');
if (DB_FILE) {
  const wrong = sql(
    `SELECT COUNT(*) FROM route_stops s
       JOIN orders o ON o.id = s.order_id
      WHERE s.status = 'COMPLETE'
        AND s.finalized_basis = 'BACKFILL:snapshot'
        AND UPPER(COALESCE(o.package, '')) = 'CUSTOM'
        AND o.amount_due_cents IS NOT NULL
        AND s.finalized_amount_cents IS NOT o.amount_due_cents
        AND EXISTS (SELECT 1 FROM completion_events e
                     WHERE e.route_stop_id = s.id
                       AND e.event_type IN ('DELIVERED','COMPLETE','CORRECTION')
                       AND e.event_payload_json IS NOT NULL
                       AND json_valid(e.event_payload_json)
                       AND json_extract(e.event_payload_json,'$.custom_pieces') IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM route_stop_amendments a
                         WHERE a.route_stop_id = s.id AND a.amount_due_cents IS NOT NULL)`);
  eq('no completed CUSTOM stop still carries the pre-count snapshot price', wrong, '0');

  /* And what the migration DID change is on the record — a money restatement
     with no trace is indistinguishable from corruption. */
  const hasTable = sql(
    `SELECT COUNT(*) FROM sqlite_master
      WHERE type='table' AND name='amount_backfill_corrections'`);
  eq('the correction keeps its own evidence table', hasTable, '1');

  const inconsistent = sql(
    `SELECT COUNT(*) FROM amount_backfill_corrections c
       JOIN route_stops s ON s.id = c.route_stop_id
      WHERE s.finalized_amount_cents IS NOT c.now_cents`);
  eq('  and every row it claims to have corrected actually holds that amount',
    inconsistent, '0');

  const unexplained = sql(
    `SELECT COUNT(*) FROM amount_backfill_corrections WHERE why IS NULL OR why = ''`);
  eq('  each with a reason recorded', unexplained, '0');

  /* The other half of the same rule: nothing NEGATIVE was written by any of it. */
  eq('no finalized amount anywhere is negative', sql(
    `SELECT COUNT(*) FROM route_stops WHERE finalized_amount_cents < 0`), '0');
}

/* ==========================================================================
   10 — A RE-APPROVAL DOES NOT OVERRULE THE DRIVER IN THE DRIVEWAY

   Found by auditing the approval path directly rather than by report. A
   correction at the door writes an amendment and a CORRECTION:driver finalized
   amount, and deliberately leaves `order_items` alone — the order is what the
   customer asked for, the amendment is what they took. A re-approval rebuilds
   the snapshot from those canonical lines, so it computed the PRE-correction
   price and stamped it over the driver's evidence. 0030's freeze only protects a
   COMPLETE stop, and a corrected-but-not-yet-delivered stop is PENDING.

   Live sequence: driver corrects, has not marked complete, Operator re-approves
   the day because something else changed, customer is billed for wood they did
   not take. Made sharper by this same pass pointing the phone at the authority:
   before, the amendment would still have won on the driver's screen.
   ========================================================================== */
console.log('\n== re-approval keeps what the driver counted ==');
{
  const day = await approvedDay(10, 'Reapprove', [
    { package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stop = day.stops[0];
  const SOPH = Math.round(Number(std.SOPHOMORE.price) * 100);

  const corrected = await call('/api/driver/order-correction', { token: day.token, body: {
    route_stop_id: stop.stop_id,
    items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'They took two Juniors, not a Sophomore and a Junior',
    write_key: 'gap_reapp_' + stamp,
    expected_revision: stop.order_revision } });
  eq('the driver corrects it at the door', corrected.status, 200);
  eq('  and the Operator approves it', ((await approveProposal(corrected)) || {}).data?.status, 'APPROVED');
  eq('  and the authority holds the corrected amount', sql(
    `SELECT finalized_amount_cents FROM route_stops WHERE id='${stop.stop_id}'`),
    String(JUN * 2));
  ok('  which is not the price it was booked at', JUN * 2 !== SOPH + JUN,
    { corrected: JUN * 2, booked: SOPH + JUN });

  /* The Operator re-approves the same day.

     A sent day is READ, not re-decided (5.0H.51). Re-approving it is a repair,
     and a repair asks for a fresh plan on purpose — `?replan=1` is that ask.
     An ordinary read here would return the commitment and no approval token,
     which is exactly the behaviour this pass added. */
  const again = await call('/api/operator/plan?date=' + day.date + '&replan=1');
  ok('the day can be re-planned', !!(again.data && again.data.plan), again.data && again.data.reason);
  const re = await call('/api/operator/plan', { method: 'POST', body: {
    date: day.date, action: 'APPROVE_ALL', plan_id: again.data.plan_id,
    server_plan_token: again.data.server_plan_token,
    input_hash: again.data.input_hash, plan_fingerprint: again.data.plan_fingerprint,
    idempotency_key: 'gap-reapp2-' + stamp,
    assignments: again.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  eq('the day re-approves', re.status, 200);

  /* THE ASSERTION THIS CASE EXISTS FOR. */
  eq('the driver\'s corrected amount survived the re-approval', sql(
    `SELECT finalized_amount_cents FROM route_stops WHERE id='${stop.stop_id}'`),
    String(JUN * 2));
  eq('  and is still marked as the driver\'s correction', sql(
    `SELECT finalized_basis FROM route_stops WHERE id='${stop.stop_id}'`),
    'CORRECTION:driver');
  ok('  NOT overwritten by the approval price',
    sql(`SELECT finalized_amount_cents FROM route_stops WHERE id='${stop.stop_id}'`)
      !== String(SOPH + JUN),
    { would_have_been: SOPH + JUN });

  /* And the phone, which now reads the authority, still shows what was counted. */
  const rt = await call('/api/driver/route/current?date=' + day.date, { token: day.token });
  const onPhone = (rt.data.stops || []).find((x) => x.order_id === day.orderIds[0]);
  ok('the phone still has the stop', !!onPhone);
  eq('  showing the corrected total, not the re-approved one',
    Number(onPhone.snapshot.amount_due_cents), JUN * 2);

  /* EVERY OPERATOR SCREEN THAT PUTS A NUMBER ON THIS DAY.

     Found by walking the readers rather than by report: the assignment board
     summed the day from the order's QUOTE while MONEY and day-economics summed
     it from the finalized amount, so the screen the Saturday is planned from
     disagreed with the screen it is reconciled from. */
  const board = await call('/api/operator/assignment-board?date=' + day.date);
  const card = (board.data.orders || board.data.cards || [])
    .find((c) => c.order_id === day.orderIds[0] || c.id === day.orderIds[0]);
  ok('the assignment board shows this order', !!card,
    (board.data.orders || board.data.cards || []).length);
  eq('  at the corrected amount', Number(card.amount_due_cents), JUN * 2);
  ok('  not the quote it was booked at',
    Number(card.amount_due_cents) !== SOPH + JUN, { booked: SOPH + JUN });

  const econ2 = await call('/api/operator/day-economics?date=' + day.date);
  eq('the board header and the day economics agree on the day',
    Number(board.data.day.scheduled_revenue_cents),
    Number(econ2.data.revenue.scheduled_cents));
  eq('  and that is the corrected figure',
    Number(board.data.day.scheduled_revenue_cents), JUN * 2);

  /* No `if` around this. A branch that quietly skips is the assertion class
     this whole suite exists to remove — the first version of this call omitted
     `date`, got a 400, and reported nothing at all. */
  const opts = await call('/api/operator/assignment-options?date=' + day.date +
    '&order_id=' + day.orderIds[0]);
  eq('the driver-choice screen answers', opts.status, 200);
  ok('  about this order', !!(opts.data && opts.data.order), opts.data);
  eq('  showing the corrected amount, not the quote',
    Number(opts.data.order.amount_due_cents), JUN * 2);
}

/* ==========================================================================
   11 — EVERY BUTTON ON THE MONEY SCREEN HAS SOMETHING TO ACT ON

   `route_stop_id` was selected by money-by-driver's query and then left off
   every list entry, so the per-driver card rendered MARK UNPAID / RESOLVE,
   I SEE THE PAYMENT and CONFIRM THE CORRECT AMOUNT with an empty `data-stop`.
   Three dead buttons on the screen Harlan reconciles money from, while the
   endpoint passed its tests the whole time.

   Found by following the wiring from endpoint to button. This builds a day that
   populates ALL FOUR lists, because an assertion that loops over an empty list
   proves nothing.
   ========================================================================== */
console.log('\n== every money-screen line carries the stop its button acts on ==');
{
  const day = await approvedDay(11, 'Buttons', [{ package: 'JUNIOR', quantity: 1 }], 4);
  ok('a four-stop day exists', day.ok && (day.stops || []).length === 4,
    { reason: day.reason, stops: (day.stops || []).length });
  const [a, b, c, d] = day.stops;
  const now = () => new Date().toISOString();

  /* UNPAID: driver reports the customer did not pay. */
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_b_unpaid_' + stamp, route_stop_id: a.stop_id, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'UNPAID' } }] } });

  /* NEEDS VERIFICATION: electronic, no amount the barn can see yet. */
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_b_venmo_' + stamp, route_stop_id: b.stop_id, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'VENMO', verified_amount_cents: JUN } }] } });

  /* SHORT PAID: part of the bill in cash. */
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_b_part_' + stamp, route_stop_id: c.stop_id, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'CASH', verified_amount_cents: 5000 } }] } });

  /* MISMATCH: a verified amount that disagrees with what was due. */
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_b_mm_' + stamp, route_stop_id: d.stop_id, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'ZELLE', verified_amount_cents: JUN - 1000 } }] } });
  await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: d.stop_id, action: 'ELECTRONIC_VERIFIED', amount_cents: JUN - 1000 } });

  for (const s of day.stops) {
    await call('/api/driver/events', { token: day.token, body: { events: [{
      event_id: 'gap_b_done_' + s.stop_id, route_stop_id: s.stop_id,
      event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });
  }

  const card = await cardFor(day);
  ok('the driver has a money card', !!card);

  const lists = ['unpaid', 'needs_verification', 'mismatches', 'short_paid'];
  let linesChecked = 0;
  for (const name of lists) {
    const rows = card[name] || [];
    ok('the ' + name + ' list has something in it', rows.length > 0,
      { list: name, card_lists: lists.map((l) => l + '=' + (card[l] || []).length) });
    for (const line of rows) {
      linesChecked++;
      ok('  a ' + name + ' line names the stop its button acts on',
        !!line.route_stop_id, line);
      eq('    and that stop is real', sql(
        `SELECT COUNT(*) FROM route_stops WHERE id='${line.route_stop_id}'`), '1');
      ok('    on this driver\'s day',
        day.stops.some((s) => s.stop_id === line.route_stop_id), line.route_stop_id);
    }
  }
  ok('every actionable line on the card was checked, and there were some',
    linesChecked >= 4, linesChecked);
}

/* ==========================================================================
   12 — "RESOLVE UNPAID" USED TO RECORD A FULL PAYMENT

     UNPAID_RESOLVED set the status to RECONCILED with no amount, and the ledger
     fallback then booked the FULL order value as received. One tap on a
     customer the driver had just reported as not paying recorded that they paid
     in full: the debt erased, the revenue overstated, nothing saying so.
   ========================================================================== */
console.log('\n== resolving an unpaid delivery has to say what happened ==');
{
  const day = await approvedDay(12, 'Resolve', [{ package: 'JUNIOR', quantity: 1 }], 3);
  ok('a three-stop day exists', day.ok && (day.stops || []).length === 3,
    { reason: day.reason, stops: (day.stops || []).length });
  const [x, y, z] = day.stops;
  const now = () => new Date().toISOString();
  for (const s of day.stops) {
    await call('/api/driver/events', { token: day.token, body: { events: [{
      event_id: 'gap_r_up_' + s.stop_id, route_stop_id: s.stop_id, event_type: 'PAYMENT',
      client_created_at: now(), payload: { method: 'UNPAID' } }] } });
    await call('/api/driver/events', { token: day.token, body: { events: [{
      event_id: 'gap_r_done_' + s.stop_id, route_stop_id: s.stop_id,
      event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });
  }

  /* A BARE RESOLUTION IS REFUSED. */
  const bare = await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: x.stop_id, action: 'UNPAID_RESOLVED' } });
  ok('resolving without saying what happened is refused', bare.status >= 400, bare.data);
  ok('  naming both real outcomes', /COLLECTED/.test(JSON.stringify(bare.data)) &&
    /WRITTEN_OFF/.test(JSON.stringify(bare.data)), bare.data);
  eq('  and nothing was recorded', sql(
    `SELECT COALESCE(reconciliation_status,'NONE') FROM payment_status
      WHERE route_stop_id='${x.stop_id}'`), 'PENDING');

  /* WRITTEN OFF RECOGNISES NOTHING. */
  const off = await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: y.stop_id, action: 'UNPAID_RESOLVED', resolution: 'WRITTEN_OFF' } });
  eq('writing it off is accepted', off.status, 200);
  eq('  and recognises zero', sql(
    `SELECT verified_amount_cents FROM payment_status WHERE route_stop_id='${y.stop_id}'`), '0');
  eq('  the ledger records nothing received', sql(
    `SELECT received_cents FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${y.stop_id}'`), '0');
  ok('  NOT the full amount, which is what it used to do',
    sql(`SELECT received_cents FROM revenue_entries
          WHERE source_type='APP_DELIVERY' AND source_ref='stop:${y.stop_id}'`) !== String(JUN),
    { would_have_been: JUN });

  /* COLLECTED RECORDS WHAT WAS ACTUALLY TAKEN. */
  const got = await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: z.stop_id, action: 'UNPAID_RESOLVED',
    resolution: 'COLLECTED', amount_cents: 10000 } });
  eq('recording a later payment is accepted', got.status, 200);
  eq('  for exactly what was collected', sql(
    `SELECT verified_amount_cents FROM payment_status WHERE route_stop_id='${z.stop_id}'`),
    '10000');
  eq('  and the ledger agrees', sql(
    `SELECT received_cents FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${z.stop_id}'`), '10000');

  /* AND NO OUTSTANDING PENNY IS LEFT WITHOUT A NAME. */
  const card = await cardFor(day);
  eq('every outstanding penny is attributable to a named customer',
    Number(card.outstanding_unattributed_cents), 0);
}

/* ==========================================================================
   13 — CASH IN THE BARN IS NOT CASH IN A POCKET

   `physical_with_driver_cents` compared the custody state against
   `HANDED_OVER`, which nothing writes — 0002 defines WITH_DRIVER | RECEIVED |
   N/A, and both other readers use RECEIVED. So the test was always true and
   cash the Operator had already counted in stayed on the card as still with the
   driver, permanently.
   ========================================================================== */
console.log('\n== cash marked received stops being "with the driver" ==');
{
  const day = await approvedDay(13, 'Custody', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;
  const now = () => new Date().toISOString();

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_cust_pay_' + stamp, route_stop_id: stopId, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'CASH', verified_amount_cents: JUN } }] } });
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_cust_done_' + stamp, route_stop_id: stopId,
    event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });

  const before = await cardFor(day);
  eq('the driver is carrying the cash', Number(before.physical_with_driver_cents), JUN);

  /* The Operator counts it in. */
  const received = await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: stopId, action: 'CASH_RECEIVED' } });
  eq('the Operator marks it received', received.status, 200);
  eq('  and the database says so', sql(
    `SELECT custody_state FROM payment_status WHERE route_stop_id='${stopId}'`), 'RECEIVED');

  const after = await cardFor(day);
  eq('the card no longer says the driver is carrying it',
    Number(after.physical_with_driver_cents), 0);
  ok('  which is the whole point of counting it in',
    Number(after.physical_with_driver_cents) < Number(before.physical_with_driver_cents),
    { before: before.physical_with_driver_cents, after: after.physical_with_driver_cents });
}

/* ==========================================================================
   14 — A CORRECTION AFTER COMPLETION MOVES THE LEDGER TOO

   A driver can correct a stop after completing it — they realise at the next
   house that they miscounted. The revenue line already exists by then, at the
   old figure, and only the finalized amount moved. Two authorities again,
   arriving through the one door nobody had checked.
   ========================================================================== */
console.log('\n== correcting a completed delivery moves the ledger with it ==');
{
  const day = await approvedDay(14, 'LateCorr', [
    { package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stop = day.stops[0];
  const SOPH = Math.round(Number(std.SOPHOMORE.price) * 100);

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_lc_done_' + stamp, route_stop_id: stop.stop_id,
    event_type: 'COMPLETE', client_created_at: new Date().toISOString(), payload: {} }] } });
  eq('the ledger recorded the delivery at the approved price', sql(
    `SELECT amount_cents FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stop.stop_id}'`),
    String(SOPH + JUN));

  /* NOW correct it, after the fact. Completing the stop moved the order's
     revision, so the phone re-reads it first — which is exactly what the app
     does, and what the compare-and-swap is there to force. */
  const fresh = await call('/api/driver/route/current?date=' + day.date, { token: day.token });
  const freshStop = (fresh.data.stops || []).find((x) => x.stop_id === stop.stop_id);
  ok('the completed stop is still downloadable', !!freshStop,
    (fresh.data.stops || []).map((x) => x.stop_id));
  const rev = freshStop.order_revision ??
    (freshStop.snapshot && freshStop.snapshot.order_revision);

  const corrected = await call('/api/driver/order-correction', { token: day.token, body: {
    route_stop_id: stop.stop_id,
    items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'Miscounted — it was two Juniors',
    write_key: 'gap_lc_' + stamp,
    expected_revision: rev } });
  eq('the late correction is accepted', corrected.status, 200);
  eq('  and the Operator approves it', ((await approveProposal(corrected)) || {}).data?.status, 'APPROVED');

  eq('the authority moved', sql(
    `SELECT finalized_amount_cents FROM route_stops WHERE id='${stop.stop_id}'`),
    String(JUN * 2));
  /* THE ASSERTION THIS CASE EXISTS FOR. */
  eq('and the ledger moved with it', sql(
    `SELECT amount_cents FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stop.stop_id}'`),
    String(JUN * 2));
  ok('  rather than being left at the pre-correction figure',
    sql(`SELECT amount_cents FROM revenue_entries
          WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stop.stop_id}'`)
      !== String(SOPH + JUN), { would_have_been: SOPH + JUN });
  eq('  and there is still exactly one ledger line for this delivery', sql(
    `SELECT COUNT(*) FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stop.stop_id}'`), '1');
}

/* ==========================================================================
   15 — A REPLAYED CORRECTION ANSWERS IN FULL

   The one path built for bad signal was the one that broke on it. A correction
   that committed and whose reply was lost comes back through the phone's queue
   with the same write key. The replay used to answer 200 with a summary string,
   NO item lines and NO amount — and the phone's flush treats 200 as success and
   writes the response onto the stop. So the driver's lines and price were wiped
   off the screen by the recovery mechanism.
   ========================================================================== */
console.log('\n== a replayed correction returns what the first one returned ==');
{
  const day = await approvedDay(15, 'Replay', [
    { package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stop = day.stops[0];
  const key = 'gap_replay_' + stamp;

  const first = await call('/api/driver/order-correction', { token: day.token, body: {
    route_stop_id: stop.stop_id,
    items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'Two Juniors, not a Sophomore and a Junior',
    write_key: key, expected_revision: stop.order_revision } });
  eq('the first attempt is accepted', first.status, 200);
  eq('  as one proposal', first.data.proposed, true);
  eq('  that would cost the new total', first.data.proposed_amount_cents, JUN * 2);

  /* The same write key again — the phone flushing a queue it never got an
     answer for. */
  const replay = await call('/api/driver/order-correction', { token: day.token, body: {
    route_stop_id: stop.stop_id,
    items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'Two Juniors, not a Sophomore and a Junior',
    write_key: key, expected_revision: stop.order_revision } });
  eq('the replay is accepted', replay.status, 200);
  eq('  and says it sent nothing a second time', replay.data.already_recorded, true);
  eq('  naming the SAME proposal', replay.data.proposal_id, first.data.proposal_id);
  eq('exactly one proposal exists', sql(
    `SELECT COUNT(*) FROM order_correction_proposals WHERE route_stop_id='${stop.stop_id}'`), '1');

  /* Approved once — and approving again, the Operator's own retry, is one approval. */
  const a1 = await approveProposal(first);
  eq('the Operator approves it', a1.data.status, 'APPROVED');
  const a2 = await approveProposal(first);
  eq('  and a second approval changes nothing', a2.data.already_decided, true);

  /* And nothing was written twice. */
  eq('exactly one amendment exists', sql(
    `SELECT COUNT(*) FROM route_stop_amendments WHERE route_stop_id='${stop.stop_id}'`), '1');
  eq('  and the authority still holds one figure', sql(
    `SELECT finalized_amount_cents FROM route_stops WHERE id='${stop.stop_id}'`),
    String(JUN * 2));
}

/* ==========================================================================
   16 — RECORDING CASH CANNOT BOOK MONEY NOBODY COUNTED

   CASH_RECEIVED with no amount fell back to booking the FULL delivery value as
   received, and every NEEDS ACTION row offered exactly that button. So one
   click on a customer the driver had reported UNPAID marked them paid in full —
   the same hole the resolution sheet was added to close, still open one row
   away. And no operator-entered amount was checked for being a number.
   ========================================================================== */
console.log('\n== operator-entered money is checked before it is believed ==');
{
  const day = await approvedDay(16, 'Amounts', [{ package: 'JUNIOR', quantity: 1 }], 2);
  ok('a two-stop day exists', day.ok && (day.stops || []).length === 2,
    { reason: day.reason, stops: (day.stops || []).length });
  const [p, q] = day.stops;
  const now = () => new Date().toISOString();
  for (const st of day.stops) {
    await call('/api/driver/events', { token: day.token, body: { events: [{
      event_id: 'gap_amt_done_' + st.stop_id, route_stop_id: st.stop_id,
      event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });
  }

  /* A NEGATIVE amount is refused, not stored. */
  const neg = await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: p.stop_id, action: 'ELECTRONIC_VERIFIED', amount_cents: -5000 } });
  ok('a negative verified amount is refused', neg.status >= 400, neg.data);
  eq('  and nothing was recorded', sql(
    `SELECT COUNT(*) FROM payment_status
      WHERE route_stop_id='${p.stop_id}' AND verified_amount_cents < 0`), '0');

  /* A NON-NUMBER is refused rather than coerced. */
  const nan = await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: p.stop_id, action: 'ELECTRONIC_VERIFIED', amount_cents: 'lots' } });
  ok('a verified amount that is not a number is refused', nan.status >= 400, nan.data);

  /* CASH with an amount records THAT amount, which is what lets a part payment
     be finished off. */
  const cash = await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: q.stop_id, action: 'CASH_RECEIVED', amount_cents: 12345 } });
  eq('cash recorded with an amount is accepted', cash.status, 200);
  eq('  and stores exactly what was counted', sql(
    `SELECT verified_amount_cents FROM payment_status WHERE route_stop_id='${q.stop_id}'`),
    '12345');
  eq('  the ledger agreeing', sql(
    `SELECT received_cents FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${q.stop_id}'`), '12345');
  ok('  which is NOT the full delivery value', 12345 !== JUN, { full: JUN });
}

/* ==========================================================================
   17 — ONE STOP, ONE LINE ON THE MONEY CARD

   A settled short payment landed in BOTH `mismatches` and `short_paid`, and
   both shortfalls were summed into `outstanding_named_cents` — so $245
   outstanding was reported as $490 named, and two controls were rendered for
   the same stop.
   ========================================================================== */
console.log('\n== a settled short payment appears once, not twice ==');
{
  const day = await approvedDay(17, 'Once', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;
  const now = () => new Date().toISOString();

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_once_pay_' + stamp, route_stop_id: stopId, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'CASH', verified_amount_cents: 5000 } }] } });
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_once_done_' + stamp, route_stop_id: stopId,
    event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });

  /* Unsettled: it is a part payment awaiting the rest. */
  const pending = await cardFor(day);
  eq('before settling, it is one short payment', (pending.short_paid || []).length, 1);
  eq('  and not also a mismatch', (pending.mismatches || []).length, 0);

  /* The Operator settles it at the short figure. */
  await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: stopId, action: 'CASH_RECEIVED', amount_cents: 5000 } });

  const settled = await cardFor(day);
  const appearances = (settled.short_paid || []).length + (settled.mismatches || []).length;
  eq('after settling, the stop is on exactly one list', appearances, 1);
  eq('  outstanding is the real shortfall', Number(settled.outstanding_cents), JUN - 5000);
  eq('  named exactly once, not doubled',
    Number(settled.outstanding_named_cents), JUN - 5000);
  eq('  with nothing unattributed', Number(settled.outstanding_unattributed_cents), 0);

  /* And the control offered for CASH is a cash control, not an electronic one —
     confirming a cash discrepancy with ELECTRONIC_VERIFIED set custody to N/A
     and erased the record of who was holding the notes. */
  for (const m of (settled.mismatches || [])) {
    ok('a cash mismatch is marked as physical so the UI offers the right action',
      m.is_physical === true, m);
  }
}

/* ==========================================================================
   18 — SETTLING AN UNPAID DELIVERY ACTUALLY SETTLES IT

   Resolving left the payment method as 'UNPAID' and left the CRITICAL UNPAID
   exception open, so the customer stayed in NEEDS ACTION and on the problems
   screen after the Operator had explicitly dealt with them. The app kept asking
   about a decision that had been made.
   ========================================================================== */
console.log('\n== a settled unpaid delivery stops being asked about ==');
{
  const day = await approvedDay(18, 'Settled', [{ package: 'JUNIOR', quantity: 1 }], 2);
  ok('a two-stop day exists', day.ok && (day.stops || []).length === 2,
    { reason: day.reason, stops: (day.stops || []).length });
  const [u, w] = day.stops;
  const now = () => new Date().toISOString();
  for (const st of day.stops) {
    await call('/api/driver/events', { token: day.token, body: { events: [{
      event_id: 'gap_st_up_' + st.stop_id, route_stop_id: st.stop_id, event_type: 'PAYMENT',
      client_created_at: now(), payload: { method: 'UNPAID' } }] } });
    await call('/api/driver/events', { token: day.token, body: { events: [{
      event_id: 'gap_st_done_' + st.stop_id, route_stop_id: st.stop_id,
      event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });
  }
  eq('the driver report opened a problem', sql(
    `SELECT COUNT(*) FROM exceptions
      WHERE route_stop_id='${u.stop_id}' AND type='UNPAID' AND resolved=0`), '1');

  /* They pay later. */
  await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: u.stop_id, action: 'UNPAID_RESOLVED',
    resolution: 'COLLECTED', amount_cents: JUN } });
  ok('the method no longer says UNPAID', sql(
    `SELECT method FROM payment_status WHERE route_stop_id='${u.stop_id}'`) !== 'UNPAID',
    sql(`SELECT method FROM payment_status WHERE route_stop_id='${u.stop_id}'`));
  eq('  and the problem is closed', sql(
    `SELECT COUNT(*) FROM exceptions
      WHERE route_stop_id='${u.stop_id}' AND type='UNPAID' AND resolved=0`), '0');

  /* The other one is written off. */
  await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: w.stop_id, action: 'UNPAID_RESOLVED', resolution: 'WRITTEN_OFF' } });
  eq('a write-off records itself as one', sql(
    `SELECT method FROM payment_status WHERE route_stop_id='${w.stop_id}'`), 'WRITTEN_OFF');
  eq('  and closes its problem too', sql(
    `SELECT COUNT(*) FROM exceptions
      WHERE route_stop_id='${w.stop_id}' AND type='UNPAID' AND resolved=0`), '0');

  /* Neither is still being chased on the money screen. */
  const money = await call('/api/operator/money?date=' + day.date);
  const chasing = JSON.stringify(money.data.needs_action_now || []);
  ok('the collected one is not in NEEDS ACTION', chasing.indexOf(u.stop_id) === -1, chasing.slice(0, 200));
  ok('the written-off one is not either', chasing.indexOf(w.stop_id) === -1, chasing.slice(0, 200));
}

/* ==========================================================================
   19 — A PHONE CANNOT REPORT NEGATIVE MONEY

   `money.js` refuses these; the DRIVER path did not, and it is the one a phone
   uses. "-50" typed into the amount field produced -5000 cents, which makes
   collected revenue negative and outstanding larger than the day is worth.
   ========================================================================== */
console.log('\n== a negative amount from a phone is not stored ==');
{
  const day = await approvedDay(19, 'NegPay', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_neg_' + stamp, route_stop_id: stopId, event_type: 'PAYMENT',
    client_created_at: new Date().toISOString(),
    payload: { method: 'CASH', verified_amount_cents: -5000, tip_cents: -2000 } }] } });

  const stored = sql(
    `SELECT COALESCE(verified_amount_cents, -1) || '|' || COALESCE(tip_cents, -1)
       FROM payment_status WHERE route_stop_id='${stopId}'`);
  const [amt, tip] = String(stored).split('|');
  ok('no negative amount was stored', Number(amt) >= -1 && Number(amt) !== -5000, stored);
  eq('  and no negative tip', tip, '0');
  eq('nothing on the card is negative', sql(
    `SELECT COUNT(*) FROM payment_status WHERE verified_amount_cents < 0 OR tip_cents < 0`), '0');
}

/* ==========================================================================
   20 — A PRACTICE DELIVERY CANNOT EARN A REAL BONUS

   Review matching considered every COMPLETE stop, including the ones training
   mode and the Operator's practice sandbox create. A five-star review whose
   name matched a SIMULATED delivery credited a REAL $5 against a real driver —
   money out of the business, generated by the feature built so that nobody
   could break anything by practising.
   ========================================================================== */
console.log('\n== a simulated delivery cannot earn a real $5 ==');
if (DB_FILE) {
  const beforeBonuses = sql(`SELECT COUNT(*) FROM driver_bonuses`);
  const fakeName = 'ZZ Practice Reviewer ' + stamp;

  /* A completed delivery that is explicitly NOT production. */
  const day = await approvedDay(20, 'Practice', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_pr_done_' + stamp, route_stop_id: stopId,
    event_type: 'COMPLETE', client_created_at: new Date().toISOString(), payload: {} }] } });
  sqlRawGap(`UPDATE orders SET customer_name='${fakeName}', data_mode='TRAINING'
              WHERE id='${day.orderIds[0]}'`);
  eq('the delivery is marked as not real', sql(
    `SELECT data_mode FROM orders WHERE id='${day.orderIds[0]}'`), 'TRAINING');

  const imported = await call('/api/operator/reviews', { method: 'POST', body: {
    reviews: [{ reviewer_name: fakeName, rating: 5,
                review_date: day.date, source: 'MANUAL' }] } });
  eq('the review imports', imported.status, 200);

  eq('no bonus was created against a simulated delivery', sql(
    `SELECT COUNT(*) FROM driver_bonuses`), beforeBonuses);
  const matched = sql(
    `SELECT COUNT(*) FROM review_matches m JOIN review_events e ON e.id = m.review_event_id
      WHERE e.reviewer_name='${fakeName}' AND m.status='MATCHED'`);
  eq('  and it was not auto-matched to one', matched, '0');
}

/* ==========================================================================
   21 — A WRITE-OFF IS RESPECTED BY EVERY SCREEN

   The global money screen was taught that a write-off is settled; the
   per-driver card was not. So writing off a delivery left THAT card showing it
   as outstanding with CHECK THIS ONE — and the driver who ran the route being
   asked about money the Operator had decided to stop chasing. One decision, two
   screens, one of them told.
   ========================================================================== */
console.log('\n== a write-off is settled on the driver card too ==');
{
  const day = await approvedDay(21, 'WrittenOff', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;
  const now = () => new Date().toISOString();

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_wo_up_' + stamp, route_stop_id: stopId, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'UNPAID' } }] } });
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_wo_done_' + stamp, route_stop_id: stopId,
    event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });

  const before = await cardFor(day);
  eq('before the decision, the money is outstanding', Number(before.outstanding_cents), JUN);

  await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: stopId, action: 'UNPAID_RESOLVED', resolution: 'WRITTEN_OFF' } });

  const after = await cardFor(day);
  eq('after it, nothing is outstanding', Number(after.outstanding_cents), 0);
  eq('  and it is not a mismatch to confirm', (after.mismatches || []).length, 0);
  eq('  nor a part payment to chase', (after.short_paid || []).length, 0);
  eq('  the write-off is stated on its own line', (after.written_off || []).length, 1);
  eq('    for what was given up', Number(after.written_off_cents), JUN);
  ok('    naming the customer', /written off/i.test(String(after.written_off[0].what)),
    after.written_off[0]);
  ok('  and the card reads as settled', after.settled === true, after.summary);

  /* And the global screen agrees — the point of the case. */
  const money = await call('/api/operator/money?date=' + day.date);
  const chasing = JSON.stringify(money.data.needs_action_now || []);
  ok('the global money screen is not chasing it either',
    chasing.indexOf(stopId) === -1, chasing.slice(0, 200));
}

/* ==========================================================================
   22 — A REPORTED TRANSFER IS NOT A CONFIRMED ONE

   The ledger counted ANY driver-reported amount as received — so a driver
   typing a Venmo figure marked the money arrived before anyone had looked at
   the account. The season's received total counted money that might never come,
   and `awaiting_confirmation` read zero: the one number that says "somebody
   still has to check this" said there was nothing to check.
   ========================================================================== */
console.log('\n== a Venmo the driver reported is not money that arrived ==');
{
  const day = await approvedDay(22, 'Venmo', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;
  const now = () => new Date().toISOString();

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_vn_pay_' + stamp, route_stop_id: stopId, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'VENMO', verified_amount_cents: JUN } }] } });
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_vn_done_' + stamp, route_stop_id: stopId,
    event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });

  eq('the ledger does NOT count it as received yet', sql(
    `SELECT received_cents FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stopId}'`), '0');
  ok('  and the line is not marked RECEIVED', sql(
    `SELECT status FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stopId}'`) !== 'RECEIVED',
    sql(`SELECT status FROM revenue_entries
          WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stopId}'`));
  ok('  the Operator is asked to check the account',
    (await call('/api/operator/money?date=' + day.date)).data.needs_action_now
      .some((r) => r.route_stop_id === stopId), 'not in needs action');

  /* Once the Operator has actually looked, it IS received. */
  await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: stopId, action: 'ELECTRONIC_VERIFIED', amount_cents: JUN } });
  eq('once verified, the ledger records it', sql(
    `SELECT received_cents FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stopId}'`), String(JUN));
}

/* ==========================================================================
   23 — MONEY THAT ARRIVED AND WAS NOT EXPECTED IS EXPLAINED

   A customer handing over more than the delivery was worth produced a RECEIVED
   row with the extra in it, the difference recorded nowhere, and no prompt to
   say what it was — a tip the driver should have, HSF revenue, or a mistake.
   ========================================================================== */
console.log('\n== an overpayment is recorded as a difference to explain ==');
{
  const day = await approvedDay(23, 'Over', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;
  const now = () => new Date().toISOString();
  const over = JUN + 1000;

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_ov_pay_' + stamp, route_stop_id: stopId, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'CASH', verified_amount_cents: over } }] } });
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_ov_done_' + stamp, route_stop_id: stopId,
    event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });
  await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: stopId, action: 'CASH_RECEIVED', amount_cents: over } });

  const row = sql(
    `SELECT COALESCE(difference_cents, -99999) || '|' || COALESCE(difference_class,'NONE')
       FROM revenue_entries WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stopId}'`);
  const [diff, cls] = String(row).split('|');
  eq('the extra is recorded as a difference', Number(diff), 1000);
  eq('  and flagged for somebody to say what it was', cls, 'UNCLASSIFIED');
  ok('  so it shows on the money screen as needing a decision',
    (await call('/api/operator/revenue')).data.needs_action
      .some((r) => Number(r.difference_cents) === 1000) ||
    Number((await call('/api/operator/revenue')).data.needs_action_total) > 0,
    'not surfaced');
}

/* ==========================================================================
   24 — EXPLAINING AN OVERPAYMENT DOES NOT COUNT IT TWICE

   `difference_cents` means two different things depending on where the row came
   from. On a LEGACY imported row it is money ON TOP of `received_cents`. On an
   APP_DELIVERY row — which this pass started writing — it is DERIVED from
   `received_cents`, which already includes it.

   The classification path added it to both figures unconditionally, so
   classifying a $10 overpayment as HSF revenue counted that $10 twice, on
   exactly the rows somebody had just taken the trouble to explain.
   ========================================================================== */
console.log('\n== classifying an overpayment counts it once ==');
{
  const day = await approvedDay(24, 'Classify', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('an approved day exists', day.ok, day.reason);
  const stopId = day.stops[0].stop_id;
  const now = () => new Date().toISOString();
  const paid = JUN + 1000;

  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_cl_pay_' + stamp, route_stop_id: stopId, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'CASH', verified_amount_cents: paid } }] } });
  await call('/api/driver/events', { token: day.token, body: { events: [{
    event_id: 'gap_cl_done_' + stamp, route_stop_id: stopId,
    event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });
  await call('/api/operator/money', { method: 'POST', body: {
    route_stop_id: stopId, action: 'CASH_RECEIVED', amount_cents: paid } });

  const entryId = sql(
    `SELECT id FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${stopId}'`);
  ok('the delivery has a ledger line', !!entryId, { stopId });
  eq('the customer handed over more than it was worth', sql(
    `SELECT received_cents FROM revenue_entries WHERE id='${entryId}'`), String(paid));
  eq('  and the extra is flagged for a decision', sql(
    `SELECT difference_class FROM revenue_entries WHERE id='${entryId}'`), 'UNCLASSIFIED');

  /* The Operator decides the extra was HSF's, not a tip. */
  const classified = await call('/api/operator/revenue', { method: 'POST', body: {
    id: entryId, classify: 'HSF_REVENUE', note: 'They rounded up and told us to keep it' } });
  eq('the decision is accepted', classified.status, 200);

  /* THE ASSERTION THIS CASE EXISTS FOR. */
  eq('the money received is still the money received', sql(
    `SELECT received_cents FROM revenue_entries WHERE id='${entryId}'`), String(paid));
  ok('  NOT counted twice', sql(
    `SELECT received_cents FROM revenue_entries WHERE id='${entryId}'`) !== String(paid + 1000),
    { would_have_been: paid + 1000 });
  eq('  and the delivery is now worth what came in', sql(
    `SELECT amount_cents FROM revenue_entries WHERE id='${entryId}'`), String(paid));
  eq('  so it reads as fully received', sql(
    `SELECT status FROM revenue_entries WHERE id='${entryId}'`), 'RECEIVED');
  ok('  and is no longer waiting to be explained', sql(
    `SELECT difference_class FROM revenue_entries WHERE id='${entryId}'`) !== 'UNCLASSIFIED');
}

/* ==========================================================================
   25 — A PREFERENCE CANNOT MAKE A SATURDAY IMPOSSIBLE (5.0H.22, Part 6)

   The commitment parser turned a bare "morning" into a hard 8-12 window, shaped
   exactly like a genuinely promised "5:00 to 6:00 PM". Everything downstream
   then enforced it: the solver got an interval it had to satisfy, and the
   approval preflight raised TIME_COMMITMENT_CONFLICT when the route reached the
   customer outside it — which fails the whole day's approval with a 400.

   So a customer who said they would RATHER have it in the morning could make an
   entire Saturday unsendable because the route got to them at one o'clock.

   A genuine promise must still block. That is the other half of this case.
   ========================================================================== */
console.log('\n== a stated preference never blocks the day; a promise still does ==');
{
  /* Enough customers that the route cannot possibly serve them all in a
     four-hour morning — so if a preference were enforced, this day would fail. */
  const day = await approvedDay(25, 'Prefer', [{ package: 'JUNIOR', quantity: 1 }], 5);
  ok('a five-stop day exists', day.ok && (day.stops || []).length === 5,
    { reason: day.reason, stops: (day.stops || []).length });

  /* Every one of them would rather have the morning. */
  for (const id of day.orderIds) {
    sqlRawGap(`UPDATE orders SET time_commitment='morning' WHERE id='${id}'`);
  }
  eq('every customer asked for the morning', sql(
    `SELECT COUNT(*) FROM orders WHERE id IN ('${day.orderIds.join("','")}')
       AND time_commitment='morning'`), String(day.orderIds.length));

  const board = await call('/api/operator/assignment-board?date=' + day.date);
  eq('the board answers', board.status, 200);
  const timeBlockers = (board.data.day.blocker_list || [])
    .filter((b) => b.kind === 'TIME_CONFLICT');
  eq('no time conflict blocks the day', timeBlockers.length, 0);
  ok('  and the day can still be sent', board.data.day.can_approve === true,
    { can_approve: board.data.day.can_approve,
      blockers: (board.data.day.blocker_list || []).map((b) => b.kind) });

  /* NOW A REAL PROMISE, which must behave completely differently. */
  sqlRawGap(`UPDATE orders SET time_commitment='before 7:00 AM'
              WHERE id='${day.orderIds[4]}'`);
  const promised = await call('/api/operator/assignment-board?date=' + day.date);
  const realConflicts = (promised.data.day.blocker_list || [])
    .filter((b) => b.kind === 'TIME_CONFLICT');
  ok('an impossible PROMISE does block the day', realConflicts.length > 0,
    (promised.data.day.blocker_list || []).map((b) => b.kind));
  ok('  and the day cannot be sent', promised.data.day.can_approve === false,
    promised.data.day.can_approve);
  ok('  naming the customer and what was promised',
    /before 7|promised/i.test(JSON.stringify(realConflicts)),
    JSON.stringify(realConflicts).slice(0, 300));
}

/* ==========================================================================
   26 — SOURCE HEALTH IS LOUD WHEN BROKEN AND QUIET WHEN FINE
   (5.0H.24, Part 7)

   Production has never had a healthy intake source, so the healthy path has
   never actually run anywhere. That is exactly the state where a bug hides:
   the day the owner finally authorises Google, the warning must GO AWAY on its
   own, or Harlan is left staring at an alarm about something that is working.

   Both directions are forced here by moving the heartbeat directly.
   ========================================================================== */
console.log('\n== intake health: loud when broken, silent when fine ==');
if (DB_FILE) {
  /* Scoped to the WEBSITE source by its own label. The backup form and the
     review sheet are also never-connected in a fresh database, so an unscoped
     filter reported their warnings as this one's and the healthy check could
     never pass in a full run. */
  const LABEL = 'CURRENT WEBSITE';
  const intakeNeeds = async () => {
    const t = await call('/api/operator/today');
    return (t.data.needs_you || []).filter(
      (n) => String(String(n.title || '') + ' ' + String(n.summary || '') + ' ' +
        String(n.detail || '')).indexOf(LABEL) !== -1);
  };

  /* ONE FEED BROKEN, THE OTHER HEALTHY (5.0H.51, Part 3).

     Intake now raises ONE exception however many feeds are affected, and names
     the feeds only when naming them adds something — that is, when some are
     working and some are not. This block scopes itself to CURRENT WEBSITE, so
     it makes CURRENT WEBSITE the broken one and the backup form healthy, which
     is both the informative case and the one the label filter can find. */
  const healthyNow = new Date().toISOString();
  sqlRawGap(`UPDATE order_sources SET last_poll_at = '${healthyNow}',
                                      last_success_at = '${healthyNow}'
              WHERE id = 'SOURCE_B'`);
  sqlRawGap(`UPDATE order_sources SET last_poll_at = NULL, last_success_at = NULL
              WHERE id = 'SOURCE_A'`);
  const broken = await intakeNeeds();
  ok('a source that has never run is raised on TODAY', broken.length > 0,
    (await call('/api/operator/today')).data.needs_you
      .map((n) => n.title).slice(0, 6));
  ok('  as something critical, not a footnote',
    broken.some((n) => n.severity === 'CRITICAL'), broken.map((n) => n.severity));
  /* ONE EXCEPTION FOR THE WHOLE OF INTAKE (5.0H.51, Part 3). This used to raise
     one obligation per feed, each with the same paragraph, so a real outage
     filled a Saturday morning with two near-identical essays about a Google
     bridge. It is now one item that names the feeds — and it still carries the
     one distinction that changes what Harlan does: a bridge that has never run
     needs switching on, a bridge that stopped needs a retry. */
  ok('  worded as setup rather than breakage',
    broken.some((n) => /switched on|never been/i.test(
      String(n.detail || '') + String(n.title || ''))),
    broken.map((n) => n.detail).slice(0, 2));
  ok('  and intake raises ONE item, not one per feed',
    (await call('/api/operator/today')).data.needs_you
      .filter((n) => /ORDER SYNC IS OFF/i.test(String(n.title || n.summary || ''))).length <= 1,
    (await call('/api/operator/today')).data.needs_you
      .map((n) => n.title).filter((x) => /ORDER SYNC/i.test(String(x))));
  ok('  and says the orders are still safe',
    broken.some((n) => /safe in Google Sheets|still safe|still in the/i.test(String(n.detail || ''))),
    broken.map((n) => n.detail).slice(0, 2));
  /* An internal code has UNDERSCORES. Matching any run of capitals flagged
     "CURRENT WEBSITE" — the source's own label — and the deliberate emphasis
     in "orders are NOT reaching this app", both of which are ordinary English
     a person would write. */
  ok('  with no internal code in what Harlan reads',
    !/[A-Z]{2,}_[A-Z_]+/.test(broken.map((n) => n.title + ' ' + n.detail).join(' ')),
    broken.map((n) => n.title));

  /* HEALTHY — the state nobody has ever seen. */
  const justNow = new Date().toISOString();
  sqlRawGap(`UPDATE order_sources SET last_poll_at = '${justNow}',
                                      last_success_at = '${justNow}'
              WHERE id = 'SOURCE_A'`);
  const healthy = await intakeNeeds();
  eq('once it is working, TODAY says nothing about intake', healthy.length, 0);

  /* But it is still visible where somebody would go looking. */
  const sources = await call('/api/operator/sources');
  const websiteRow = (sources.data.sources || []).find((x) => x.id === 'SOURCE_A');
  ok('the source screen still reports it', !!websiteRow);
  eq('  as healthy', websiteRow.state, 'HEALTHY');
  ok('  and not as something blocking', websiteRow.blocking === false, websiteRow);

  /* STALLED — working, then stopped. Different words from never-connected. */
  const longAgo = new Date(Date.now() - 9 * 3600 * 1000).toISOString();
  sqlRawGap(`UPDATE order_sources SET last_poll_at = '${longAgo}',
                                      last_success_at = '${longAgo}'
              WHERE id = 'SOURCE_A'`);
  sqlRawGap(`UPDATE order_sources SET last_poll_at = '${healthyNow}',
                                      last_success_at = '${healthyNow}'
              WHERE id = 'SOURCE_B'`);
  const stalled = await intakeNeeds();
  ok('a source that stops is raised again', stalled.length > 0,
    stalled.map((n) => n.title));
  /* A FEED THAT STOPPED IS TOLD APART FROM ONE THAT NEVER STARTED by what it
     says to do, not by a different headline. The headline is the same four
     words in both cases because the urgent fact is the same: orders are not
     arriving, and they are safe. */
  ok('  saying when orders last arrived, so it reads as a stoppage',
    stalled.some((n) => /Last arrived/i.test(String(n.detail || ''))),
    stalled.map((n) => n.detail).slice(0, 2));
  ok('  and not telling Harlan to switch on a bridge that is already on',
    !stalled.some((n) => /has never run/i.test(String(n.detail || ''))),
    stalled.map((n) => n.detail).slice(0, 2));
  ok('  and points at the manual fallback',
    stalled.some((n) => /SYNC SOURCES NOW/i.test(String(n.detail || ''))),
    stalled.map((n) => n.detail).slice(0, 2));

  /* Leave it as production has it, so nothing later reads a fake heartbeat. */
  sqlRawGap(`UPDATE order_sources SET last_poll_at = NULL, last_success_at = NULL
              WHERE id = 'SOURCE_A'`);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
