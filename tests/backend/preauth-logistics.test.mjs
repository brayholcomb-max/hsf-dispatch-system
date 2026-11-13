/* Pass 5.0H.2 — pre-authorization safety, Operator phone UX, logistics truth.

   Everything here is a thing that would only be discovered in the field, and
   expensively:

     * a poller that quietly burns the day's whole D1 write budget by 10am
     * a reviewer's identity riding on their ROW NUMBER, so sorting the sheet
       hands one person's thank-you to another
     * a "SENT" recorded for somebody nobody could actually text
     * an availability button that says nothing about what it will do
     * a stop order presented as a route when nothing has seen a map

   FAKE DATA ONLY. No customer message is sent. No paid provider is called.
     npx wrangler pages dev --port 8788
     node tests/backend/preauth-logistics.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: {
      ...(opts.token === null ? {} : { Authorization: 'Bearer ' + (opts.token || ADMIN) }),
      'Content-Type': 'application/json'
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const asBridge = (p, o = {}) => call(p, { ...o, token: BRIDGE });

const stamp = Date.now();

/* 5.0H.4: the single-route approve endpoint is closed — it bypassed the
   stale-input check, the idempotency key, the protected-work check and the
   transaction. Manual arrangement is approved through the SAME whole-day
   service, with ?source=MANUAL. Tests do not get a bypass either. */
async function approveArrangedDay(call, date, token) {
  const q = (p, o) => call(p, token ? { ...(o || {}), token } : (o || {}));
  const plan = await q('/api/operator/plan?date=' + encodeURIComponent(date) + '&source=MANUAL');
  if (!plan.data || !plan.data.plan) return { status: plan.status, data: plan.data, approved: false };
  /* 5.0H.5: a driver with no recorded YES is now a hard stop — placing a stop on
     somebody is not them agreeing to work. These suites create their own
     drivers, so the honest fix is to record the answer they would have given,
     not to reach around the rule. */
  for (const a of (plan.data.plan.assignments || [])) {
    await q('/api/operator/availability', {
      method: 'POST',
      body: { date, driver_id: a.driver_id, response: 'YES',
              requested_start: '08:00', estimated_end: '15:00' }
    });
  }
  const fresh = await q('/api/operator/plan?date=' + encodeURIComponent(date) + '&source=MANUAL');
  const p2 = (fresh.data && fresh.data.plan) ? fresh : plan;
  const res = await q('/api/operator/plan', {
    method: 'POST',
    body: {
      date, action: 'APPROVE_ALL', source: 'MANUAL',
      plan_id: p2.data.plan_id,
      input_hash: p2.data.input_hash,
      plan_fingerprint: p2.data.plan_fingerprint,
      server_plan_token: p2.data.server_plan_token,
      idempotency_key: 'arranged_' + date + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      assignments: p2.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
      }))
    }
  });
  const route = (res.data && res.data.routes && res.data.routes[0]) || null;
  return { status: res.status, data: res.data, approved: res.status === 200,
           version: route && route.version };
}

const SHEET = '1PLACEHOLDERgoogleId2xxxxxxxxxxxxxxxxxxxxxxx';
const TAB = 'Reviewed Customers';
/* normalizeName() strips digits, so a timestamp makes every test name collapse
   to the same normalised string and every match read AMBIGUOUS. Letters. */
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
let rowSeq = Number(String(stamp).slice(-8));
const nextRow = () => ++rowSeq;
/* A wide per-run date offset so two runs never share a delivery date. */
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10538 });


/* 5.0H.3: the bridge now requires a poll envelope — a poll id and a manifest of
   every "name|date" in the whole sheet read. That is what lets it spot two rows
   for the same reviewer when they land in different chunks, which the old
   per-request check could never do. Building the manifest here is what the
   Apps Script does for real. */
const manifestFor = (rows) => rows
  .map((r) => {
    const n = String((r.values || {})['Google Reviewer Name'] || '')
      .trim().toLowerCase().replace(/\s+/g, ' ');
    const d = String((r.values || {})['Review Confirmed Date'] || '').trim().toLowerCase();
    return n ? n + '|' + d : null;
  })
  .filter(Boolean);
let pollSeq = 0;
const pollEnvelope = (rows) => ({
  poll_id: 'poll_' + stamp + '_' + (++pollSeq),
  chunk_index: 0, chunk_count: 1, total_rows: rows.length,
  manifest: manifestFor(rows)
});

const post = (rows, extra = {}) => asBridge('/api/reviews/bridge', {
  body: { spreadsheet_id: SHEET, sheet_name: TAB, ...pollEnvelope(rows), rows, ...extra }
});
const rowFor = (name, date, extra = {}) => ({
  'Google Reviewer Name': name,
  'Review Confirmed Date': date,
  'Related Customer / Order Name': '', 'Last Name': '', 'Phone': '',
  'Address / Household Context': '', 'Driver Credited': '',
  '5-Star Bonus Paid?': '', 'Notes': '',
  ...extra
});

/* ==========================================================================
   1. THE D1 WRITE BUDGET
   ========================================================================== */
console.log('\n== the write budget, measured rather than asserted ==');

/* D1's free tier allows 100,000 row writes a day. The poller runs every minute:
   1,440 polls. What matters is not the first poll but the 1,439 after it, when
   nothing in the sheet has changed. */
const POLLS_PER_DAY = 1440;
const budget = [];

async function measureSteadyState(rowCount, label) {
  const base = rowSeq;
  const rows = [];
  for (let i = 0; i < rowCount; i++) {
    rows.push({
      row_number: base + i + 1,
      values: rowFor('ZZ Budget ' + label + ' ' + tag + ' ' + letters[i % 26] + letters[(i / 26 | 0) % 26], '2026-0' + (1 + (i % 9)) + '-15')
    });
  }
  rowSeq = base + rowCount + 1;

  const firstPoll = await post(rows);
  const secondPoll = await post(rows);
  const thirdPoll = await post(rows);

  const w2 = secondPoll.data.writes_this_request || {};
  const w3 = thirdPoll.data.writes_this_request || {};
  const perSteadyPoll = (w2.review_rows || 0) + (w2.review_events || 0) + (w2.matches || 0) +
    (w2.heartbeat || 0) + (w2.audit || 0);

  budget.push({
    rows: rowCount,
    first_poll_row_writes: firstPoll.data.row_writes,
    steady_state_writes_per_poll: perSteadyPoll,
    projected_per_day: perSteadyPoll * POLLS_PER_DAY
  });

  eq(rowCount + ' rows: the first poll imports them', firstPoll.data.imported, rowCount);
  eq(rowCount + ' rows: the second poll writes no review rows', w2.review_rows, 0);
  eq(rowCount + ' rows: the third poll writes no review rows either', w3.review_rows, 0);
  eq(rowCount + ' rows: no audit row for a poll where nothing happened', w2.audit, 0);
  eq(rowCount + ' rows: unchanged count matches', secondPoll.data.unchanged, rowCount);
  ok(rowCount + ' rows: a day of polling stays inside 100,000 D1 writes',
    perSteadyPoll * POLLS_PER_DAY < 100000,
    { per_poll: perSteadyPoll, per_day: perSteadyPoll * POLLS_PER_DAY });
  return perSteadyPoll;
}

/* Zero rows: the poller is alive and the sheet is empty. */
const emptyPoll = await post([]);
eq('0 rows: accepted', emptyPoll.status, 200);
eq('0 rows: nothing imported', emptyPoll.data.imported, 0);
eq('0 rows: exactly one heartbeat', emptyPoll.data.writes_this_request.heartbeat, 1);
eq('0 rows: no audit row', emptyPoll.data.writes_this_request.audit, 0);
budget.push({ rows: 0, first_poll_row_writes: 0, steady_state_writes_per_poll: 1, projected_per_day: POLLS_PER_DAY });

await measureSteadyState(1, 'one');
await measureSteadyState(100, 'hundred');
await measureSteadyState(500, 'fivehundred');

console.log('\n   WRITE BUDGET TABLE (steady state = nothing changed in the sheet)');
console.log('   rows | first poll | writes/poll | projected/day | limit');
for (const b of budget) {
  console.log('   ' + String(b.rows).padStart(4) + ' | ' + String(b.first_poll_row_writes).padStart(10) +
    ' | ' + String(b.steady_state_writes_per_poll).padStart(11) +
    ' | ' + String(b.projected_per_day).padStart(13) + ' | 100000');
}

/* Chunked polls must not multiply the heartbeat. */
const chunkA = await post([{ row_number: nextRow(), values: rowFor('ZZ Chunk A ' + tag, '2026-03-03') }],
  { poll_complete: false });
const chunkB = await post([{ row_number: nextRow(), values: rowFor('ZZ Chunk B ' + tag, '2026-03-04') }],
  { poll_complete: true });
eq('a non-final chunk writes no heartbeat', chunkA.data.writes_this_request.heartbeat, 0);
eq('the final chunk writes exactly one', chunkB.data.writes_this_request.heartbeat, 1);

/* ==========================================================================
   2. REVIEWER IDENTITY SURVIVES THE SHEET BEING TIDIED
   ========================================================================== */
console.log('\n== identity does not ride on the row number ==');

const idName = 'ZZ Identity ' + tag;
const idDate = '2026-04-04';
const startRow = nextRow();
const created = await post([{ row_number: startRow, values: rowFor(idName, idDate) }]);
eq('the reviewer imports once', created.data.imported, 1);

/* Sorting the sheet moves them to a different row. */
const sorted = await post([{ row_number: startRow + 40, values: rowFor(idName, idDate) }]);
eq('after a sort it is the same person, not a new one', sorted.data.imported, 0);
/* Better than "recognised as an update": a sort is recognised as NOTHING
   HAPPENING. The fingerprint deliberately excludes the row number, so tidying
   the sheet costs zero writes as well as zero identity confusion. */
eq('a sort is a no-op, not an update', sorted.data.unchanged, 1);
eq('and it writes nothing at all', sorted.data.writes_this_request.review_rows, 0);
eq('the row reports itself unchanged', (sorted.data.results[0] || {}).decision, 'UNCHANGED');

/* Inserting a row above pushes everyone down one. */
const pushed = await post([{ row_number: startRow + 41, values: rowFor(idName, idDate) }]);
eq('an insert above still finds the same reviewer', pushed.data.imported, 0);
eq('and costs no writes either', pushed.data.writes_this_request.review_rows, 0);

/* Deleting a row above pulls them back up. */
const pulled = await post([{ row_number: startRow + 39, values: rowFor(idName, idDate) }]);
eq('a delete above still finds the same reviewer', pulled.data.imported, 0);

/* THE SAME NAME ON TWO DATES IS NOT EVIDENCE OF ANYTHING.

   5.0H.2 read this as two reviewers (identity was name+date). 5.0H.3 read it as
   one reviewer whose date was corrected — and that was worse, because two
   different Google accounts can share a display name. Folding them together
   moves a match, a thank-you and a $5 bonus from one real person to another.

   5.0H.4 refuses to decide. The first row imports; the second, with nothing
   corroborating it, fails closed and waits for a person. */
const twinA = await post([
  { row_number: nextRow(), values: rowFor('ZZ Twin ' + tag, '2026-05-05', { 'Last Name': 'Alpha' }) },
  { row_number: nextRow(), values: rowFor('ZZ Twin ' + tag, '2026-05-06', { 'Last Name': 'Beta' }) }
]);
eq('the first row imports', twinA.data.imported, 1);
eq('and the second fails closed rather than merging',
  (twinA.data.results.find((r) => r.decision === 'LINEAGE_AMBIGUOUS') || {}).decision,
  'LINEAGE_AMBIGUOUS');
eq('neither row is treated as a duplicate identity', twinA.data.identity_conflicts, 1);

/* With a matching phone, it IS the same person — and is treated as one. */
const corroborated = await post([
  { row_number: nextRow(), values: rowFor('ZZ Corrob ' + tag, '2026-05-05', { 'Phone': '(555) 811-2200' }) }
]);
eq('a first sighting imports', corroborated.data.imported, 1);
const corrob2 = await post([
  { row_number: nextRow(), values: rowFor('ZZ Corrob ' + tag, '2026-05-09', { 'Phone': '(555) 811-2200' }) }
]);
eq('the same phone on a corrected date is the same reviewer', corrob2.data.imported, 0);
eq('and it is recognised as a corrected date',
  (corrob2.data.results[0] || {}).lineage, 'MATCHED_DATE_CORRECTED');

/* Two rows that genuinely look like the same person: refuse both. */
const collide = await post([
  { row_number: nextRow(), values: rowFor('ZZ Collide ' + tag, '2026-06-06', { 'Phone': '(555) 700-0001' }) },
  { row_number: nextRow(), values: rowFor('ZZ Collide ' + tag, '2026-06-06', { 'Phone': '(555) 700-0002' }) }
]);
eq('two rows claiming one identity are both refused', collide.data.identity_conflicts, 2);
eq('and neither is merged into a review', collide.data.imported, 0);
ok('the refusal explains what to do',
  /tell them apart|match them by hand/i.test((collide.data.results[0] || {}).why || ''));

/* Two reviewers in one household — same address, different names. */
const house = stamp + ' Household Way';
const hh = await post([
  { row_number: nextRow(), values: rowFor('ZZ House One ' + tag, '2026-07-07', { 'Address / Household Context': house }) },
  { row_number: nextRow(), values: rowFor('ZZ House Two ' + tag, '2026-07-07', { 'Address / Household Context': house }) }
]);
eq('two people at one address are two reviewers', hh.data.imported, 2);
eq('and neither collides', hh.data.identity_conflicts, 0);

/* ==========================================================================
   3. A REAL DELIVERY TO MATCH AGAINST
   ========================================================================== */
console.log('\n== evidence: added, corrected, and taken away ==');

const dv = await call('/api/operator/drivers', {
  body: { display_name: 'ZZ H2 Driver ' + tag, training_status: 'READY', driver_tier: 1, issue_device: true }
});
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await call('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
  driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
ok('a test driver exists', !!driverId && !!driverToken);

const custName = 'ZZ H2 Customer ' + tag;
const custPhone = '(555) 402-' + String(stamp).slice(-4);
const createdH2 = await call('/api/operator/orders', {
  body: {
    source_key: 'h2-' + stamp, customer_name: custName, phone: custPhone,
    address: stamp + ' Evidence Rd', package: 'SOPHOMORE', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString()
  }
});
/* The order the POST says it made (live-dispatch-1 gate): the ACTIVE list is capped and sorted by day, and in a crowded
   gate database a far-future fixture order can fall past the cap, so the list alone is not proof it was not made. */
const myOrder = (await call('/api/operator/orders')).data.orders
  .filter((o) => o.customer_name === custName)[0] ||
  (createdH2 && createdH2.data && createdH2.data.order_id ? { id: createdH2.data.order_id, customer_name: custName } : null);
ok('the order was created', !!myOrder, { custName });
const orderId = myOrder && myOrder.id;

const route = await call('/api/operator/routes', { body: { route_date: day, driver_id: driverId } });
const routeId = route.data.route && route.data.route.id;
ok('a route exists for the test driver', !!routeId);
await call('/api/operator/routes/' + routeId + '/stops', { body: { order_id: orderId, stop_sequence: 1 } });
await approveArrangedDay(call, day);

const detail = await call('/api/operator/routes/' + routeId);
const myStop = (detail.data.stops || []).find((x) => x.customer_name === custName);
ok('the stop is on the route', !!myStop);
const stopId = myStop && myStop.id;

if (stopId) {
  await fetch(API + '/api/driver/events', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + driverToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ events: [
      { event_id: crypto.randomUUID(), route_stop_id: stopId, event_type: 'PAYMENT', payload: { method: 'CASH' }, occurred_at: new Date().toISOString() },
      { event_id: crypto.randomUUID(), route_stop_id: stopId, event_type: 'COMPLETE', payload: {}, occurred_at: new Date().toISOString() }
    ] })
  });
}
/* Prove the completion landed. Assuming it did turned an earlier failure into
   an unexplained NO_CANDIDATE three hundred lines later. */
let completed = false;
if (stopId) {
  const money = await call('/api/operator/money?date=' + day);
  const all = [].concat(money.data.needs_action_now || [], money.data.reconciled || [],
    money.data.returning_with_driver || []);
  completed = all.some((r) => r.route_stop_id === stopId);
}
ok('the delivery actually completed', completed, { stopId });

/* --- evidence added --- */
const evName = 'ZZ Evidence ' + tag;
const evRow = nextRow();
await post([{ row_number: evRow, values: rowFor(evName, '2026-08-08') }]);
/* Only the phone. Naming the customer as well would supply RELATED_CUSTOMER,
   which sits ABOVE the phone in the evidence hierarchy and would hide whether
   the phone did anything at all. */
const withPhone = await post([{
  row_number: evRow,
  values: rowFor(evName, '2026-08-08', { 'Phone': custPhone })
}]);
eq('adding a phone updates rather than duplicating', withPhone.data.imported, 0);
eq('and the phone alone is enough to match', (withPhone.data.results[0] || {}).confidence, 'PHONE_EXACT');

/* --- evidence corrected: a different, wrong phone --- */
const wrongPhone = await post([{
  row_number: evRow,
  values: rowFor(evName, '2026-08-08', { 'Phone': '(555) 999-0000' })
}]);
ok('replacing the phone with a wrong one drops the match',
  (wrongPhone.data.results[0] || {}).confidence !== 'PHONE_EXACT',
  { got: (wrongPhone.data.results[0] || {}).confidence });

/* --- and the owner naming the customer outranks a phone, because a person
       typed it deliberately --- */
const named = await post([{
  row_number: evRow,
  values: rowFor(evName, '2026-08-08', { 'Related Customer / Order Name': custName })
}]);
eq('naming the customer is the stronger evidence',
  (named.data.results[0] || {}).confidence, 'RELATED_CUSTOMER');

/* --- evidence removed entirely --- */
const cleared = await post([{ row_number: evRow, values: rowFor(evName, '2026-08-08') }]);
ok('clearing every field removes the match evidence too',
  ['NO_CANDIDATE', 'AMBIGUOUS'].indexOf((cleared.data.results[0] || {}).confidence) !== -1,
  { got: (cleared.data.results[0] || {}).confidence });

const clearedThank = await call('/api/operator/thank-reviewer');
const stillOffered = (clearedThank.data.due || []).some((d) => d.reviewer_name === evName);
ok('and a thank-you is no longer offered for evidence that was withdrawn', !stillOffered);

/* --- A HUMAN'S DECISION SURVIVES THE NEXT AUTOMATED POLL ---

   Proved against the live endpoint, not against the source text. The owner
   resolves an ambiguous reviewer by naming the real delivery; the poller then
   re-posts the same row with evidence that points somewhere else. The owner's
   answer must still be there afterwards, and the disagreement must be visible
   rather than swallowed. */
console.log('\n== a person\'s decision outranks the next poll ==');

const humanName = 'ZZ Human Decides ' + tag;
const humanRow = nextRow();
await post([{ row_number: humanRow, values: rowFor(humanName, '2026-10-10') }]);

const allMatches = await call('/api/operator/reviews?status=ALL');
const humanMatch = (allMatches.data.matches || []).find((m) => m.reviewer_name === humanName);
ok('the unresolved reviewer is listed for a human', !!humanMatch);

if (humanMatch && stopId) {
  const resolved = await call('/api/operator/reviews', {
    body: { review_match_id: humanMatch.review_match_id || humanMatch.id, route_stop_id: stopId }
  });
  eq('the owner can name the real delivery', resolved.status, 200);
  eq('and it is recorded as matched', resolved.data.status, 'MATCHED');

  /* The poller now re-posts the row with a phone that points at nobody. */
  const rePoll = await post([{
    row_number: humanRow,
    values: rowFor(humanName, '2026-10-10', { 'Phone': '(555) 888-1234' })
  }]);
  eq('the re-poll is accepted', rePoll.status, 200);

  const after = await call('/api/operator/reviews?status=ALL');
  const stillThere = (after.data.matches || []).find((m) => m.reviewer_name === humanName);
  ok('the reviewer is still one record', !!stillThere);
  eq('and still points at the delivery the owner named', stillThere && stillThere.route_stop_id, stopId);
  ok('the owner\'s confidence was not downgraded by a guess',
    stillThere && stillThere.confidence === 'OPERATOR_CONFIRMED',
    { got: stillThere && stillThere.confidence });
} else {
  ok('there was a resolvable match and a completed stop to point it at', false,
    { humanMatch: !!humanMatch, stopId });
}

/* ==========================================================================
   4. THE THANK-YOU GUARD IS ON THE SERVER
   ========================================================================== */
console.log('\n== a thank-you cannot be recorded for someone nobody can reach ==');

/* Unmatched reviewer. */
const unmatchedName = 'ZZ Unmatched ' + tag;
await post([{ row_number: nextRow(), values: rowFor(unmatchedName, '2026-09-09') }]);
const list1 = await call('/api/operator/thank-reviewer');
const unmatched = (list1.data.needs_match || []).find((r) => r.reviewer_name === unmatchedName);
ok('an unmatched reviewer appears under needs-match, not due', !!unmatched);

const sendUnmatched = await call('/api/operator/thank-reviewer', {
  body: { review_event_id: unmatched && unmatched.review_event_id, action: 'SENT' }
});
eq('the server refuses SENT for an unmatched reviewer', sendUnmatched.status, 400);
ok('and says to use ALREADY HANDLED instead',
  /already handled/i.test(JSON.stringify(sendUnmatched.data)));

const handled = await call('/api/operator/thank-reviewer', {
  body: { review_event_id: unmatched && unmatched.review_event_id, action: 'ALREADY_HANDLED' }
});
eq('ALREADY HANDLED is accepted, because it fabricates nothing', handled.status, 200);

/* MATCHED, BUT NOBODY HAS A NUMBER FOR THEM.

   The earlier version of this test named a customer whose order carried a
   phone, so the reviewer was in fact perfectly reachable and the endpoint was
   right to allow SENT. Proving the guard needs a customer who genuinely has no
   number anywhere — which is a real case: one real order was created
   with contact details pending rather than an invented phone. */
const quietName = 'ZZ Quiet Customer ' + tag;
await call('/api/operator/orders', {
  body: {
    source_key: 'h2q-' + stamp, customer_name: quietName, phone: '',
    address: stamp + ' Quiet Ct', package: 'SOPHOMORE', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString()
  }
});
const quietOrder = (await call('/api/operator/orders')).data.orders
  .filter((o) => o.customer_name === quietName)[0];
ok('an order with no phone can exist at all', !!quietOrder);

let quietStopId = null;
if (quietOrder) {
  await call('/api/operator/routes/' + routeId + '/stops',
    { body: { order_id: quietOrder.id, stop_sequence: 2 } });
  await approveArrangedDay(call, day);
  const d2 = await call('/api/operator/routes/' + routeId);
  const qs = (d2.data.stops || []).find((x) => x.customer_name === quietName);
  quietStopId = qs && qs.id;
  if (quietStopId) {
    await fetch(API + '/api/driver/events', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + driverToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [
        { event_id: crypto.randomUUID(), route_stop_id: quietStopId, event_type: 'PAYMENT', payload: { method: 'CASH' }, occurred_at: new Date().toISOString() },
        { event_id: crypto.randomUUID(), route_stop_id: quietStopId, event_type: 'COMPLETE', payload: {}, occurred_at: new Date().toISOString() }
      ] })
    });
  }
}
ok('the phoneless customer has a completed delivery', !!quietStopId);

const noPhoneName = 'ZZ NoPhone ' + tag;
await post([{
  row_number: nextRow(),
  values: rowFor(noPhoneName, '2026-09-10', { 'Related Customer / Order Name': quietName })
}]);
const list2 = await call('/api/operator/thank-reviewer');
const offeredNoPhone = (list2.data.due || []).some((d) => d.reviewer_name === noPhoneName);
ok('a reviewer with no number is never offered a thank-you', !offeredNoPhone);

const noPhoneEntry = [].concat(list2.data.due || [], list2.data.needs_match || [])
  .find((r) => r.reviewer_name === noPhoneName);
ok('but they are still visible to the owner', !!noPhoneEntry);
if (noPhoneEntry) {
  const res = await call('/api/operator/thank-reviewer', {
    body: { review_event_id: noPhoneEntry.review_event_id, action: 'SENT' }
  });
  eq('and the server refuses SENT even if the button is bypassed', res.status, 400);
  ok('saying there is nothing to send it to',
    /no usable phone|nothing a thank-you could have been sent to/i.test(JSON.stringify(res.data)));
}

/* Matched with a real phone: allowed once, and only once. */
const goodName = 'ZZ Thankable ' + tag;
await post([{
  row_number: nextRow(),
  values: rowFor(goodName, '2026-09-11', { 'Phone': custPhone, 'Related Customer / Order Name': custName })
}]);
const list3 = await call('/api/operator/thank-reviewer');
const good = (list3.data.due || []).find((r) => r.reviewer_name === goodName);
ok('a matched reviewer with a phone is due a thank-you', !!good);
/* `|| true` MAKES AN ASSERTION UNFALSIFIABLE (5.0H.20).

   It passes whatever the server does, so the thing it names has never actually
   been checked — and it reads in the output exactly like a real pass. Replaced
   with what the property actually is. */
ok('and the draft text does not send itself',
  !/\bsent\b|\bsending\b|automatically/i.test(JSON.stringify(list3.data.note || '')),
  list3.data.note);

if (good) {
  const sent = await call('/api/operator/thank-reviewer', {
    body: { review_event_id: good.review_event_id, action: 'SENT' }
  });
  eq('recording SENT is accepted', sent.status, 200);
  const twice = await call('/api/operator/thank-reviewer', {
    body: { review_event_id: good.review_event_id, action: 'SENT' }
  });
  eq('a second tap does not thank them twice', twice.data.recorded, false);
  eq('and says so plainly', twice.data.already, true);
}

/* A review id that does not exist. */
const bogus = await call('/api/operator/thank-reviewer', {
  body: { review_event_id: 'rev_does_not_exist_' + stamp, action: 'SENT' }
});
eq('an unknown review is a 404, not a silent success', bogus.status, 404);

/* ==========================================================================
   5. AVAILABILITY: STAGED, AND IT SENDS NOTHING
   ========================================================================== */
console.log('\n== availability records who was asked; it never sends ==');

/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [availDate] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10539 });

/* THE PREFERRED GROUP THIS SECTION ASKS IS ITS OWN (release-d-1, 2026-10-19). It used to be whatever preferred
   drivers earlier suites left behind: in gate order accepted-hours-bind and others leave some, so it passed; run
   alone (a fresh seed has none) a PREFERRED round asked nobody and the day stayed NOT_STARTED. That showed up as
   "fails after 8 PM" only because the evening runs were the ones run alone; it failed alone at 17:55 too, and on
   base 6de094f4. No date or clock is involved. Put back to not preferred at the end of the section. */
const prefDrv = await call('/api/operator/drivers', {
  body: { display_name: 'ZZ Preferred Avail ' + tag, training_status: 'READY', driver_tier: 1, issue_device: false }
});
const prefId = prefDrv.data && prefDrv.data.driver_id;
const prefSet = await call('/api/operator/roster', { body: { driver_id: prefId, preferred_group: true } });
ok('setup: a driver in the preferred group', !!prefId && prefSet.status === 200, [prefDrv.status, prefSet.status, prefSet.data]);

const before = await call('/api/operator/availability?date=' + availDate);
eq('a fresh day has not started', before.data.stage, 'NOT_STARTED');
eq('and the payload states that it sends nothing', before.data.sends_message, false);
ok('waiting-for-reply is the plain label, not PENDING',
  before.data.response_labels.PENDING === 'WAITING FOR REPLY');

const startRound = await call('/api/operator/availability', {
  body: { confirm_unusual_day: true, /* LC1.1: a fixture Saturday is years out on purpose. */  date: availDate, scope: 'PREFERRED', requested_start: '08:00', estimated_end: '15:00' }
});
eq('starting the round is accepted', startRound.status, 200);
eq('and reports that no message was sent', startRound.data.message_sent, false);
ok('the note says the owner sends it themselves',
  /copy the message and send it yourself/i.test(startRound.data.note || ''));
eq('the scope is the preferred group', startRound.data.scope, 'PREFERRED');

const afterStart = await call('/api/operator/availability?date=' + availDate);
ok('the day is now in progress', afterStart.data.stage !== 'NOT_STARTED', { stage: afterStart.data.stage });
ok('and it knows when to widen', !!afterStart.data.widen_after || afterStart.data.widen_would_ask === 0);

/* Idempotent: tapping start twice must not double anything. */
const startAgain = await call('/api/operator/availability', {
  body: { confirm_unusual_day: true, /* LC1.1: a fixture Saturday is years out on purpose. */  date: availDate, scope: 'PREFERRED', requested_start: '08:00', estimated_end: '15:00' }
});
const afterAgain = await call('/api/operator/availability?date=' + availDate);
eq('tapping start twice leaves the same number waiting',
  afterAgain.data.counts.waiting_for_reply, afterStart.data.counts.waiting_for_reply);
eq('and still sends nothing', startAgain.data.message_sent, false);

/* Record one answer, then widen. The answer must survive. */
const someone = (afterStart.data.drivers || []).find((d) => d.response === 'PENDING');
if (someone) {
  await call('/api/operator/availability', {
    body: { date: availDate, driver_id: someone.driver_id, response: 'YES' }
  });
  const widen = await call('/api/operator/availability', {
    body: { confirm_unusual_day: true, /* LC1.1: a fixture Saturday is years out on purpose. */  date: availDate, scope: 'ALL', requested_start: '08:00', estimated_end: '15:00' }
  });
  eq('widening is accepted', widen.status, 200);
  eq('and it too sends nothing', widen.data.message_sent, false);
  ok('an answer already given is left alone', widen.data.already_answered_left_alone >= 1,
    { left_alone: widen.data.already_answered_left_alone });

  const afterWiden = await call('/api/operator/availability?date=' + availDate);
  const stillYes = (afterWiden.data.drivers || []).find((d) => d.driver_id === someone.driver_id);
  eq('their YES survived the widening', stillYes && stillYes.response, 'YES');
} else {
  ok('at least one driver was recorded as waiting', false, { counts: afterStart.data.counts });
}

const badScope = await call('/api/operator/availability', {
  body: { date: availDate, scope: 'EVERYONE_EVERYWHERE' }
});
eq('an unknown scope is refused', badScope.status, 400);
if (prefId) await call('/api/operator/roster', { body: { driver_id: prefId, preferred_group: false } });

/* ==========================================================================
   6. THE PLAN SAYS WHAT IT IS
   ========================================================================== */
console.log('\n== a capacity draft is not called a route ==');

const planDate = day;

/* THE PLAN HAS TO ACTUALLY EXIST FOR ANY OF THIS TO MEAN ANYTHING.

   The first version of this block just read the endpoint and fell through to
   "a missing plan comes with a reason" — which passed, every time, while the
   CAPACITY DRAFT contract underneath it had never once been evaluated. A green
   test that silently skips its own subject is worse than no test. The planner
   only works with drivers who said YES, so this suite records its own driver's
   answer rather than hoping somebody else's setup left one lying around. */
await call('/api/operator/availability', {
  body: { date: planDate, driver_id: driverId, response: 'YES',
          requested_start: '08:00', estimated_end: '15:00' }
});

/* And something left to plan. Both earlier orders were deliberately driven all
   the way to COMPLETE, and a completed stop is correctly excluded from the
   day's planning inputs — which is why the first attempt at this reported "No
   orders to plan for that date" rather than exercising anything. */
await call('/api/operator/orders', {
  body: {
    source_key: 'h2plan-' + stamp, customer_name: 'ZZ H2 Unplanned ' + tag,
    phone: '(555) 403-' + String(stamp).slice(-4),
    address: stamp + ' Unplanned Way', package: 'SOPHOMORE', service: 'STACKED',
    requested_date: planDate, source_timestamp: new Date().toISOString()
  }
});

const plan = await call('/api/operator/plan?date=' + planDate);
eq('the plan endpoint answers', plan.status, 200);
ok('and a plan was actually produced — this block is not skipping itself',
  !!plan.data.plan, { reason: plan.data.reason });

if (plan.data.plan) {
  const pl = plan.data.plan;
  eq('travel times are honestly labelled ESTIMATED', pl.travel_basis, 'ESTIMATED');
  eq('so the plan is a capacity draft', pl.plan_kind, 'CAPACITY_DRAFT');
  eq('and says so in words', pl.plan_kind_label, 'CAPACITY DRAFT — MANUAL STOP ORDER REQUIRED');
  eq('the stop order is not claimed to be road-aware', pl.stop_order_is_road_aware, false);
  ok('the note explains what has not been checked',
    (pl.notes || []).some((n) => n && /has not been checked against a map/i.test(n)));
  ok('missing inputs are reported', Array.isArray(plan.data.missing_inputs));
  ok('including that no address has been verified on a map',
    (plan.data.missing_inputs || []).some((m) => m.kind === 'UNVERIFIED_LOCATION'));
} else {
  /* Reached only if the assertion above already failed. Kept so the reason is
     printed rather than left to be guessed at. */
  console.log('   (NO PLAN for ' + planDate + ': ' + plan.data.reason + ')');
}

/* The Operator screen must not offer approval as if the order were checked. */
const opJs = read('operator/operator.js');
ok('the approve button is gated on an acknowledgement',
  /orderChecked[\s\S]{0,400}Read the stop order first/.test(opJs));
ok('the acknowledgement only exists for a draft',
  /plan_kind === 'CAPACITY_DRAFT'[\s\S]{0,200}I have read the stop order/.test(opJs));
/* 5.0H.81D: A REORDER IS A DECISION THE PLANNER KEEPS.

   EARLIER and LATER used to swap rows on a DRAFT route, which approval then
   rewrote from a fresh solve — the edit was undone by the button that sent it,
   and the arrangement had no times, loads or promise check. They now record the
   Operator's order through /operator/route-pins, where the day is planned with
   it before anything is stored. Proven behaviourally in
   tests/backend/route-decisions*.test.mjs and the review browser suite; these
   are the source guarantees nothing at runtime can show. */
ok('the owner can reorder stops by hand', /data-act="stop-up"/.test(opJs) && /data-drag-handle/.test(opJs));
ok('and a reorder is a recorded decision, not a rewrite of draft rows',
  /action: 'MOVE', order_id: orderId, driver_id: driverId, after_order_id/.test(opJs) &&
  !/\/operator\/reorder/.test(opJs) && !/stop_sequence: i \+ 1/.test(opJs));
ok('  named absolutely, so a resent move cannot move a stop twice',
  /after_order_id/.test(opJs) && /sameKeyRetry: true/.test(opJs));

/* ==========================================================================
   6b. THE PHONE LAYOUT — the two defects that measuring found
   ========================================================================== */
console.log('\n== the Operator screen stays usable on a phone ==');

/* Measured geometry lives in OPERATOR_MOBILE_AUDIT.md, because a bounding
   rectangle needs a browser. What CAN be pinned here is the two rules whose
   absence caused the defects, so neither can quietly come back. */

const opCss = read('operator/operator.css');

/* Defect 1: a 904,953-point TODAY screen, because approvals were exempt from
   the cap rather than capped with an exception. */
const todayJs = read('functions/api/operator/today.js');
ok('every band of NEEDS YOU has a ceiling',
  /APPROVAL_LIMIT/.test(todayJs) && /REMINDER_LIMIT/.test(todayJs));
/* Including the one that exists to defeat a ceiling. */
ok('and so does the rescue that adds cards back',
  /RESCUE_LIMIT/.test(todayJs) && /slice\(0, RESCUE_LIMIT\)/.test(todayJs));
ok('approvals are sliced, not passed through whole',
  /approvals\.slice\(0, APPROVAL_LIMIT\)/.test(todayJs));
ok('and each band reports what it is holding back',
  /needs_more_approvals/.test(todayJs) && /needs_more_reminders/.test(todayJs));
ok('the screen tells the owner rather than silently dropping',
  /more waiting on you/.test(read('operator/operator.js')));

const today = await call('/api/operator/today?date=' + new Date().toISOString().slice(0, 10));
eq('the endpoint answers', today.status, 200);
/* The bound is per-band: approvals 25 + actionable 40 + standing + reminders 10,
   plus the rescue ceiling of 8.

   THE RESCUE IS PART OF THE BOUND, NOT AN EXEMPTION FROM IT (5.0H.73). A small
   set of card types is added back after the actionable cap because losing them
   is worse than a longer page: a phone that will not work tomorrow, somebody
   owed wages, cash in a pocket, a customer owed a make-up delivery. Each is
   bounded by something real — drivers scheduled, or a total per kind — and the
   RESCUE_LIMIT is the backstop for when that belief is wrong. This assertion is
   what caught the first version, which had no ceiling at all and made the
   response unbounded again, so it is widened to the true ceiling rather than
   removed. */
ok('the returned list is bounded', (today.data.needs_you || []).length <= 88,
  { returned: (today.data.needs_you || []).length,
    totals: today.data.needs_totals });
ok('and the totals are still reported in full',
  today.data.needs_totals && typeof today.data.needs_totals.approvals === 'number');
if (today.data.needs_more_approvals) {
  ok('an overflow is counted, not hidden', today.data.needs_more_approvals > 0);
}

/* THE CAP MUST NOT EAT THE STANDING REMINDER.

   The first attempt at this capped all INFO items as one band, and with 7,070
   per-review obligations on the local database CHECK CUSTOMER TEXTS — a fixed
   daily reminder that deliberately sorts last — fell off the screen. That is
   the same failure the original no-cap exemption existed to prevent, arriving
   from the opposite direction. Standing reminders are now a band of their own
   and are never sliced. */
ok('standing reminders are a separate band', /const STANDING = new Set/.test(todayJs));
ok('and they are never sliced', /\.concat\(standing\)/.test(todayJs));
const infoShown = (today.data.needs_you || []).filter((n) => n.severity === 'INFO');
ok('CHECK CUSTOMER TEXTS survives a huge reminder backlog',
  infoShown.some((n) => n.type === 'CHECK_TEXTS'),
  { reminders_total: today.data.needs_totals && today.data.needs_totals.reminders,
    info_shown: infoShown.length });

/* Defect 2: seven controls below the 44pt thumb minimum, including the two
   buttons the owner taps most. */
ok('small buttons meet the 44pt minimum', /\.btn--sm \{ min-height: 44px; \}/.test(opCss));
/* 5.0H.7: the exception is OVER. The arrows sit side by side at 48×44, so
   this now asserts the opposite of what it used to — no control on the route
   list is under the thumb minimum, footnotes included. */
ok('the reorder arrows meet 44pt too — the written-down exception is closed',
  /\.movebtns \.btn \{ min-height: 44px; \}/.test(opCss) &&
  !/min-height: 30px/.test(opCss));

/* Safe areas: the arithmetic the audit verified by forcing iPhone insets. */
ok('the header adds the top inset', /padding-top: calc\(14px \+ var\(--safe-top\)\)/.test(opCss));
ok('the page clears the fixed nav plus the home indicator',
  /padding-bottom: calc\(var\(--nav-height\) \+ var\(--safe-bottom\) \+ 24px\)/.test(opCss));
ok('landscape shortens the nav rather than overlapping content',
  /@media \(orientation: landscape\)[\s\S]{0,200}--nav-height: 46px/.test(opCss));
ok('sheets are sized in dvh so the keyboard cannot bury Save',
  /max-height: calc\(100dvh/.test(opCss));
ok('the sheet action row is sticky', /\.sheet-actions \{[\s\S]{0,80}position: sticky/.test(opCss));
ok('nothing may push the page sideways', /overflow-x: hidden/.test(opCss));
ok('script-positioned panels get the inset too', /\.float-panel \{/.test(opCss));
/* The old panels set `box.style.top = '12%'`, which on a notched iPhone put the
   panel under the status bar. Only a real assignment counts — the comment that
   records the fix is allowed to name the value it replaced. */
ok('and no panel is still positioned by a raw percentage',
  !/style\.top\s*=\s*['"][0-9]+%/.test(read('operator/operator.js')));

/* ==========================================================================
   7. THE PROVIDER SEAM MAKES NO NETWORK CALLS
   ========================================================================== */
console.log('\n== the map provider is wired but switched off ==');

const geoSrc = read('functions/_lib/geo-provider.mjs');
ok('there is no fetch in the provider seam', !/\bfetch\s*\(/.test(geoSrc));
ok('and no API key is embedded', !/AIza[0-9A-Za-z_-]{20,}/.test(geoSrc));
ok('the key is documented as server-side only', /THE KEY NEVER REACHES A BROWSER/.test(geoSrc));

const geo = await import('../../functions/_lib/geo-provider.mjs');

eq('an unconfigured provider reports itself', geo.providerConfigured({}), false);
eq('and its state says so', geo.providerState({}), 'NOT_CONFIGURED');

/* Two spellings of one address must share a cache key; two real addresses
   must not. */
eq('spacing and punctuation do not fork the cache',
  geo.addressKey('123 Main Street,  Apt 4'), geo.addressKey('123 main st Apt  4'));
ok('two different houses do not collide',
  geo.addressKey('123 Main St') !== geo.addressKey('124 Main St'));

/* Traffic at 8am is not traffic at 2pm. */
ok('matrix results are bucketed by departure hour',
  geo.departureBucket('2026-08-13T08:15:00Z') !== geo.departureBucket('2026-08-13T14:15:00Z'));
eq('and two times in the same hour share a bucket',
  geo.departureBucket('2026-08-13T08:05:00Z'), geo.departureBucket('2026-08-13T08:55:00Z'));

/* Fixture responses — no network, no billing. */
const zero = geo.interpretGeocodeResponse({ status: 'ZERO_RESULTS', results: [] });
eq('no match is NOT_FOUND, never a guess', zero.status, 'NOT_FOUND');

const twoResults = geo.interpretGeocodeResponse({
  status: 'OK',
  results: [
    { formatted_address: '1 Elm St, Springfield', place_id: 'a', geometry: { location: { lat: 1, lng: 2 }, location_type: 'ROOFTOP' } },
    { formatted_address: '1 Elm St, Shelbyville', place_id: 'b', geometry: { location: { lat: 3, lng: 4 }, location_type: 'ROOFTOP' } }
  ]
});
eq('two plausible answers are AMBIGUOUS', twoResults.status, 'AMBIGUOUS');
ok('and a person is asked to choose', /a person should choose/i.test(twoResults.reason));

const approx = geo.interpretGeocodeResponse({
  status: 'OK',
  results: [{ formatted_address: 'Somewhere', place_id: 'c', geometry: { location: { lat: 1, lng: 2 }, location_type: 'APPROXIMATE' } }]
});
eq('a neighbourhood-level result is not good enough to route to', approx.status, 'AMBIGUOUS');
eq('and its confidence is recorded as LOW', approx.confidence, 'LOW');

const rooftop = geo.interpretGeocodeResponse({
  status: 'OK',
  results: [{ formatted_address: '7 Oak Ln', place_id: 'd', geometry: { location: { lat: 40.1, lng: -75.2 }, location_type: 'ROOFTOP' } }]
});
eq('a rooftop match is usable', rooftop.status, 'OK');
eq('with high confidence', rooftop.confidence, 'HIGH');

eq('an unroutable leg is refused, not zeroed',
  geo.interpretMatrixElement({ condition: 'ROUTE_NOT_FOUND' }).status, 'UNROUTABLE');
eq('a good leg yields seconds',
  geo.interpretMatrixElement({ condition: 'ROUTE_EXISTS', duration: '600s', distanceMeters: 4000 }).duration_seconds, 600);

/* Half-real, half-guessed is the most misleading option of all. */
const partial = geo.buildRealMatrix(
  [{ from: 0, to: 1, status: 'OK', duration_seconds: 300 }], { count: 3 });
eq('a partly-real matrix is refused', partial.ok, false);
ok('and says what is missing', /Not every leg has real road data/i.test(partial.reason));

const full = geo.buildRealMatrix([
  { from: 0, to: 1, status: 'OK', duration_seconds: 300 },
  { from: 1, to: 0, status: 'OK', duration_seconds: 360 }
], { count: 2 });
eq('a complete matrix is accepted', full.ok, true);
eq('and reads back in minutes', full.matrix.minutes(0, 1), 5);
eq('with zero for a stop to itself', full.matrix.minutes(1, 1), 0);

/* ==========================================================================
   8. THE POLLER STILL NEVER WRITES TO A SHEET
   ========================================================================== */
console.log('\n== the Apps Script reads, and only reads ==');
const gs = read('apps-script/Code.gs').replace(/\/\*\*[\s\S]*?\*\//g, '');
ok('no setValue', !/setValue/.test(gs));
ok('no appendRow', !/appendRow/.test(gs));
ok('no deleteRow', !/deleteRow/.test(gs));
const manifest = JSON.parse(read('apps-script/appsscript.json'));
const scopes = manifest.oauthScopes || [];
ok('the sheet scope is read-only',
  scopes.some((x) => /spreadsheets\.readonly$/.test(x)) &&
  !scopes.some((x) => /auth\/spreadsheets$/.test(x)),
  scopes);

/* ===================== RESULT ===================== */
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
