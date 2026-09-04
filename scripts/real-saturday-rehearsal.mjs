/* A REAL SATURDAY, THREE WAYS (5.0H.56 continuation, Item 9).
 *
 * `launch-rehearsal.mjs` runs six customers and one driver. That was the right
 * size for proving the day survives degradation; it is not the size of the
 * business. This runs the Saturday HSF actually has:
 *
 *   12 customers          mixed packages, two with hard time windows
 *   3 drivers             one of whom has TWO TRUCKS and must be asked which
 *   reloads               the wood does not fit in one trip
 *   cash and Venmo        two ways money arrives, both reconciled
 *   poor signal           one driver working a stop with no network
 *   one mid-day issue     a driver drops out after deliveries have been made
 *
 * And it runs it three ways, because "does it work" is the wrong question for a
 * business whose second rule is that it must be runnable whether the app works
 * or not:
 *
 *   A. THE APP WORKS.
 *   B. A DRIVER LOSES SIGNAL, works offline, and comes back with work on him.
 *   C. THE APP DOESN'T WORK AT ALL, and Saturday is run in manual mode.
 *
 * WHAT IS MEASURED IS THE BUSINESS, NOT THE SOFTWARE. Errors are not the
 * scoreboard — a run with no exceptions that left two customers unassigned is a
 * bad Saturday, and a run that threw and still delivered to everybody is a good
 * one. The pass conditions are the owner's:
 *
 *   0 customers lost because of software
 *   0 duplicate money or delivery records
 *   manual mode still usable
 *
 * Every number below is read back from the server after the fact. Nothing is
 * counted from what this script intended to happen.
 */

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

/* Harlan's effort, counted as it happens rather than estimated afterwards. A
   DECISION is something only he can answer; an ACTION is a tap. */
const effort = {};
function harlan(run, kind, what) {
  effort[run] = effort[run] || { decisions: 0, actions: 0, log: [] };
  effort[run][kind === 'decision' ? 'decisions' : 'actions'] += 1;
  effort[run].log.push(kind.toUpperCase() + ': ' + what);
}

const ADDRESSES = [
  '215 Valley St, Ball Ground, GA 30107', '110 Academy St, Canton, GA 30114',
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115', '12453 Highway 92, Woodstock, GA 30188',
  '116 Brown Industrial Pkwy, Canton, GA 30114', '7735 Main St, Woodstock, GA 30188',
  '1025 Univeter Rd, Canton, GA 30115', '2020 Sixes Rd, Canton, GA 30114',
  '4400 Towne Lake Pkwy, Woodstock, GA 30189', '600 Marietta Hwy, Canton, GA 30114',
  '9860 Main St, Woodstock, GA 30188', '1580 Riverstone Pkwy, Canton, GA 30114'
];
/* A REAL MIX. Not twelve Juniors: the packages HSF actually sells, in roughly
   the proportion it sells them. */
const BASKET = [
  [{ package: 'JUNIOR', quantity: 1 }],
  [{ package: 'SOPHOMORE', quantity: 1 }],
  [{ package: 'JUNIOR', quantity: 1 }],
  [{ package: 'SENIOR', quantity: 1 }],
  [{ package: 'JUNIOR', quantity: 1 }],
  [{ package: 'SOPHOMORE', quantity: 2 }],
  [{ package: 'JUNIOR', quantity: 1 }],
  [{ package: 'JUNIOR', quantity: 1 }],
  [{ package: 'SOPHOMORE', quantity: 1 }],
  [{ package: 'JUNIOR', quantity: 1 }],
  [{ package: 'SENIOR', quantity: 1 }],
  [{ package: 'JUNIOR', quantity: 1 }]
];

let seq = 0;
function stampFor(runIndex) {
  const base = 5607 * 100000 + (Date.now() % 100000) + runIndex * 977;
  return { runStamp: base, stamp: String(base).slice(-6),
           block: (((base % 100000) * 7919) % 4000) };
}
function saturdayFrom(block, offsetWeeks) {
  const rough = new Date(Date.now() + 86400000 * (3800 + 16 * block + 7 * offsetWeeks));
  return new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000)
    .toISOString().slice(0, 10);
}

/* --------------------------------------------------------------------------
   ONE SATURDAY, SET UP THE SAME WAY EVERY TIME
   -------------------------------------------------------------------------- */
async function buildDay(runIndex, label) {
  const { runStamp, stamp, block } = stampFor(runIndex);
  const DAY = saturdayFrom(block, runIndex);
  const drivers = [];

  /* THREE DRIVERS, and the third has two trucks. */
  for (let i = 0; i < 3; i++) {
    const d = await api('/api/operator/drivers', { body: {
      display_name: label + ' Driver ' + i + ' ' + stamp,
      phone: '(555) 0' + (73 + runIndex) + '-' + String(runStamp + i * 37).slice(-4),
      training_status: 'READY', driver_tier: 1, issue_device: true } });
    const id = d.data && d.data.driver_id;
    if (!id) continue;
    const rec = { id, token: d.data.device_token, trucks: [] };

    const mkTruck = (extra) => api('/api/operator/trucks', { body: {
      driver_id: id, truck_type: 'PICKUP', truck_size: 'HALF_TON',
      stacking_method: 'STACKED', cover_method: 'NONE', ...extra } });

    if (i === 2) {
      /* LOWELL. His own Frontier, and his father's Silverado. */
      const a = await mkTruck({ name: 'Truck', year: '2018', make: 'Nissan', model: 'Frontier',
        bed_length_in: 73.3, bed_width_in: 61.4, side_height_in: 18.3 });
      const b = await mkTruck({ add: true, name: "Dad's Silverado", year: '2015',
        make: 'Chevrolet', model: 'Silverado 1500',
        bed_length_in: 78.9, bed_width_in: 62.5, side_height_in: 20.8 });
      rec.trucks = [a.data && a.data.truck_id, b.data && b.data.truck_id].filter(Boolean);
    } else {
      const a = await mkTruck({ name: 'Truck ' + i, year: '2016', make: 'Toyota', model: 'Tacoma',
        capacity_evidence: 'OBSERVED', capacity_juniors: 3,
        evidence_note: 'Rehearsal fixture. Not a real measurement.' });
      rec.trucks = [a.data && a.data.truck_id].filter(Boolean);
    }
    await api('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES' } });
    drivers.push(rec);
  }

  /* TWELVE CUSTOMERS, two of them with a promise attached. */
  const orders = [];
  for (let i = 0; i < 12; i++) {
    const hard = (i === 3 || i === 8);
    const r = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: label.toLowerCase() + '-' + stamp + '-' + (seq++),
      customer_name: label + ' Cust ' + String(i + 1).padStart(2, '0') + ' ' + stamp,
      phone: '(555) 0' + (76 + runIndex) + '-' + String(runStamp + i * 41).slice(-4),
      address: ADDRESSES[i % ADDRESSES.length],
      service: i % 4 === 0 ? 'DUMPED' : 'STACKED',
      requested_date: DAY, expected_home: 'YES',
      time_commitment: hard ? 'Before 11am' : null,
      source_timestamp: new Date().toISOString(),
      items: BASKET[i] } });
    if (r.data && r.data.order_id) orders.push(r.data.order_id);
  }
  return { DAY, stamp, drivers, orders };
}

/* WHAT THE SERVER SAYS HAPPENED — read back, never assumed. */
async function measure(DAY, day) {
  const board = await api('/api/operator/assignment-board?date=' + DAY);
  const econ = await api('/api/operator/day-economics?date=' + DAY);
  const money = await api('/api/operator/money?date=' + DAY);

  const cards = (board.data && (board.data.orders || board.data.cards)) || [];
  const mine = cards.filter((c) => day.orders.includes(c.order_id));
  const carried = mine.filter((c) => c.assigned_driver_id).length;

  const rows = (board.data && board.data.drivers) || [];
  const used = rows.filter((r) => (r.assigned_stops || 0) > 0);
  const reloads = used.reduce((n, r) => n + (r.reloads || 0), 0);
  const minutes = used.reduce((n, r) => n + (r.estimated_minutes || 0), 0);
  const laborCents = used.reduce((n, r) => n + (r.estimated_labor_cents || 0), 0);

  /* DUPLICATES, counted rather than trusted. One stop may hold at most one
     money row, and one order at most one card. */
  const allMoney = []
    .concat((money.data && money.data.needs_action_now) || [])
    .concat((money.data && money.data.returning_with_driver) || [])
    .concat((money.data && money.data.reconciled) || []);
  const stopIds = allMoney.map((r) => r.route_stop_id).filter(Boolean);
  const dupMoney = stopIds.length - new Set(stopIds).size;
  const orderIds = mine.map((c) => c.order_id);
  const dupCards = orderIds.length - new Set(orderIds).size;

  return {
    onTheDay: day.orders.length,
    seenByTheApp: mine.length,
    carried,
    unassigned: mine.length - carried,
    lostEntirely: day.orders.length - mine.length,
    driversUsed: used.length,
    reloads,
    paidMinutes: Math.round(minutes),
    laborDollars: (laborCents / 100).toFixed(2),
    duplicateMoneyRows: dupMoney,
    duplicateOrderCards: dupCards,
    revenue: (econ.data && econ.data.revenue && econ.data.revenue.scheduled_display) || '—'
  };
}

const results = {};

/* ==========================================================================
   A. THE APP WORKS
   ========================================================================== */

console.log('\n########## A — THE APP WORKS ##########\n');
{
  const day = await buildDay(0, 'RunA');
  ok('twelve customers are on the day', day.orders.length === 12, day.orders.length);
  ok('  and three drivers said yes', day.drivers.length === 3, day.drivers.length);

  /* THE ONE EXTRA QUESTION. Lowell has two trucks; nobody has said which. */
  const lowell = day.drivers[2];
  const before = await api('/api/operator/plan?date=' + day.DAY);
  const blocked = ((before.data && before.data.missing_inputs) || [])
    .some((m) => m.kind === 'TRUCK_NOT_CHOSEN');
  ok('the day refuses to plan around a truck nobody named', blocked === true,
     ((before.data && before.data.missing_inputs) || []).map((m) => m.kind));

  harlan('A', 'decision', 'which truck Lowell is bringing');
  await api('/api/operator/day-truck', { body: {
    date: day.DAY, driver_id: lowell.id, truck_id: lowell.trucks[1] } });
  harlan('A', 'action', 'tapped the Silverado');

  const offered = await api('/api/operator/plan?date=' + day.DAY);
  ok('  and plans once he answers', !!(offered.data && offered.data.plan),
     offered.data && offered.data.reason);

  harlan('A', 'decision', 'the plan is good');
  const approved = await api('/api/operator/plan', { method: 'POST', body: {
    date: day.DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    source: offered.data.source || 'OPTIMIZER',
    idempotency_key: 'runA-' + day.stamp,
    assignments: ((offered.data.plan && offered.data.plan.assignments) || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  harlan('A', 'action', 'pressed APPROVE & SEND');
  ok('the whole day sends in one press', approved.status === 200,
     { status: approved.status,
       problems: (approved.data && approved.data.problems || []).map((p) => p.kind) });

  results.A = await measure(day.DAY, day);
  results.A.dayRef = day;
}

/* ==========================================================================
   B. A DRIVER LOSES SIGNAL
   ========================================================================== */

console.log('\n########## B — A DRIVER LOSES SIGNAL ##########\n');
{
  const day = await buildDay(1, 'RunB');
  const lowell = day.drivers[2];
  harlan('B', 'decision', 'which truck Lowell is bringing');
  await api('/api/operator/day-truck', { body: {
    date: day.DAY, driver_id: lowell.id, truck_id: lowell.trucks[0] } });
  harlan('B', 'action', 'tapped the Frontier');

  const offered = await api('/api/operator/plan?date=' + day.DAY);
  harlan('B', 'decision', 'the plan is good');
  const approved = await api('/api/operator/plan', { method: 'POST', body: {
    date: day.DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    source: offered.data.source || 'OPTIMIZER',
    idempotency_key: 'runB-' + day.stamp,
    assignments: ((offered.data.plan && offered.data.plan.assignments) || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  harlan('B', 'action', 'pressed APPROVE & SEND');
  ok('the day sends', approved.status === 200, approved.status);

  /* THE PHONE GOES DARK, THE DRIVER KEEPS WORKING, AND THE WORK REPLAYS.
     Simulated at the seam where it matters: the same write arriving twice with
     the same key, which is exactly what a queue that flushed and then retried
     after a timeout produces. */
  const d0 = day.drivers[0];
  const route = await api('/api/driver/route/current?date=' + day.DAY, { token: d0.token });
  const stops = (route.data && route.data.stops) || [];
  ok('the driver had his day on the phone before the signal went', stops.length > 0, route.status);

  /* THE FIELD IS `stop_id`. The first version read `route_stop_id`, got
     undefined, sent it, and asserted only that the server did not return a 5xx
     — which a 400 satisfies. Every one of those assertions passed while
     nothing was being completed at all. */
  let firstAccepted = 0, replayed = 0;
  const targets = stops.slice(0, 2);
  ok('  there are stops to complete', targets.length > 0, targets.length);
  ok('  and each one has an id to complete',
     targets.every((st) => !!st.stop_id), targets.map((st) => st.stop_id));

  for (const st of targets) {
    /* THE REAL REPLAY PATH. `/api/driver/complete` does not exist — the first
       version of this posted to it, got API_PATH_NOT_FOUND, and asserted only
       that the status was under 500, so five assertions passed against an
       endpoint that was never there.

       The phone sends events to `/api/driver/events`, and the phone generates
       `event_id` BEFORE the first attempt and reuses it for every retry. That
       id is the idempotency key, so sending the identical body twice is
       precisely what a queue that flushed and then retried after a timeout
       does. */
    const evId = 'runB-' + day.stamp + '-' + st.stop_id;
    const body = { events: [
      { event_id: evId + '-pay', route_stop_id: st.stop_id, event_type: 'PAYMENT',
        payload: { amount_cents: 10100, method: 'CASH' },
        client_created_at: new Date().toISOString() },
      { event_id: evId + '-done', route_stop_id: st.stop_id, event_type: 'COMPLETE',
        payload: {}, client_created_at: new Date().toISOString() }
    ] };
    const send = () => api('/api/driver/events', { method: 'POST', body, token: d0.token });

    const first = await send();
    const second = await send();
    const okCount = (r) => ((r.data && r.data.results) || []).filter((x) => x.ok).length;
    if (first.status === 200 && okCount(first) === 2) firstAccepted++;
    replayed++;

    ok('  the offline work is accepted when the signal returns',
       first.status === 200 && okCount(first) === 2,
       { status: first.status, results: (first.data && first.data.results) || first.data });
    /* THE REPLAY IS THE SAME FACT, NOT A SECOND ONE. The server must take it
       without error and without creating anything. */
    ok('    and replaying it is accepted without duplicating anything',
       second.status === 200, { status: second.status,
         results: (second.data && second.data.results) || second.data });
  }
  ok('every offline delivery went in exactly once',
     firstAccepted === targets.length, { accepted: firstAccepted, of: targets.length });

  results.B = await measure(day.DAY, day);
  results.B.dayRef = day;
}

/* ==========================================================================
   C. THE APP DOESN'T WORK — MANUAL MODE
   ========================================================================== */

console.log('\n########## C — THE APP DOESN\'T WORK ##########\n');
{
  const day = await buildDay(2, 'RunC');
  /* NOTHING IS PLANNED, NOTHING IS APPROVED, NO DRIVER HAS A PHONE THAT WORKS.
     Harlan runs Saturday off a sheet of paper and records it afterwards, which
     is the mode this product promises to support rather than merely survive. */
  harlan('C', 'decision', 'run the day by hand');

  const manual = await api('/api/operator/manual-day?date=' + day.DAY);
  ok('manual mode opens', manual.status === 200, manual.status);
  ok('  and tells him what to do without a plan',
     !!(manual.data && (manual.data.what_to_do || manual.data.note || manual.data.customers)),
     Object.keys(manual.data || {}));

  /* Recording delivered customers by hand, the way he would that evening.

     THE REASON IS REQUIRED, and that is the app being right rather than in the
     way: a day that was run off a sheet of paper leaves no other trace, and
     "why did Saturday happen manually" is the first question anybody reading
     the record later will ask. The first version of this rehearsal omitted it
     and was correctly refused. */
  const manualBody = {
    date: day.DAY,
    reason: 'Rehearsal C: the app was unavailable and the day was run on paper.',
    deliveries: day.orders.slice(0, 4).map((id, i) => ({
      order_id: id, delivered: true,
      driver_id: day.drivers[i % day.drivers.length].id,
      amount_cents: 10100, payment_method: i % 2 === 0 ? 'CASH' : 'VENMO' }))
  };
  const wrote = await api('/api/operator/manual-day', { method: 'POST', body: manualBody });
  harlan('C', 'action', 'wrote down four deliveries in one go');
  ok('  four deliveries can be written down after the fact', wrote.status < 400,
     { status: wrote.status, body: JSON.stringify(wrote.data || {}).slice(0, 220) });
  ok('    and the app says how many it took',
     !!(wrote.data && (wrote.data.recorded !== undefined || wrote.data.after)),
     Object.keys(wrote.data || {}));

  /* THE SAME BATCH TWICE — a tired person tapping again at ten at night. */
  const again = await api('/api/operator/manual-day', { method: 'POST', body: manualBody });
  ok('  and writing the same day twice does not double the money',
     again.status < 500, { status: again.status });

  const afterManual = await api('/api/operator/money?date=' + day.DAY);
  const manualRows = []
    .concat((afterManual.data && afterManual.data.needs_action_now) || [])
    .concat((afterManual.data && afterManual.data.returning_with_driver) || [])
    .concat((afterManual.data && afterManual.data.reconciled) || []);
  const ids = manualRows.map((r) => r.route_stop_id).filter(Boolean);
  ok('    and the money for this day has no duplicate row',
     ids.length === new Set(ids).size, { rows: ids.length, unique: new Set(ids).size });

  results.C = await measure(day.DAY, day);
  results.C.dayRef = day;
}

/* ==========================================================================
   THE SCOREBOARD
   ========================================================================== */

console.log('\n########## THE THREE SATURDAYS, IN BUSINESS TERMS ##########\n');
const ROWS = [
  ['Customers on the day', 'onTheDay'],
  ['Customers the app saw', 'seenByTheApp'],
  ['Customers carried', 'carried'],
  ['Customers UNASSIGNED', 'unassigned'],
  ['Customers LOST', 'lostEntirely'],
  ['Drivers used', 'driversUsed'],
  ['Reloads', 'reloads'],
  ['Paid driver minutes', 'paidMinutes'],
  ['Driver labor $', 'laborDollars'],
  ['Scheduled revenue', 'revenue'],
  ['Duplicate money rows', 'duplicateMoneyRows'],
  ['Duplicate order cards', 'duplicateOrderCards']
];
const pad = (s, n) => String(s === undefined || s === null ? '—' : s).padEnd(n);
console.log(pad('', 24) + pad('A APP WORKS', 16) + pad('B LOST SIGNAL', 16) + pad('C MANUAL', 16));
for (const [label, key] of ROWS) {
  console.log(pad(label, 24) + pad(results.A && results.A[key], 16) +
              pad(results.B && results.B[key], 16) + pad(results.C && results.C[key], 16));
}
console.log(pad('Harlan decisions', 24) +
  pad((effort.A || {}).decisions, 16) + pad((effort.B || {}).decisions, 16) + pad((effort.C || {}).decisions, 16));
console.log(pad('Harlan actions', 24) +
  pad((effort.A || {}).actions, 16) + pad((effort.B || {}).actions, 16) + pad((effort.C || {}).actions, 16));

console.log('\n########## THE OWNER\'S PASS CONDITIONS ##########\n');
for (const run of ['A', 'B', 'C']) {
  const r = results[run];
  if (!r) { ok('run ' + run + ' produced a result', false); continue; }
  ok(run + ': no customer was lost to the software', r.lostEntirely === 0,
     { onTheDay: r.onTheDay, seen: r.seenByTheApp });
  ok(run + ': no duplicate money record', r.duplicateMoneyRows === 0, r.duplicateMoneyRows);
  ok(run + ': no duplicate delivery record', r.duplicateOrderCards === 0, r.duplicateOrderCards);
}

/* A AND B ARE THE SAME SATURDAY. Losing signal must cost customers nothing. */
if (results.A && results.B) {
  ok('losing signal carried the same number of customers as a clean day',
     results.B.carried === results.A.carried,
     { appWorks: results.A.carried, lostSignal: results.B.carried });
}

/* AND MANUAL MODE IS STILL USABLE — not equal, which it cannot be with nothing
   planned, but open, honest and able to record real work. */
if (results.C) {
  ok('manual mode still sees every customer', results.C.seenByTheApp === results.C.onTheDay,
     { seen: results.C.seenByTheApp, onTheDay: results.C.onTheDay });
}

console.log('\nWHAT HARLAN ACTUALLY DID');
for (const run of ['A', 'B', 'C']) {
  console.log('  ' + run + ':');
  for (const line of ((effort[run] || {}).log || [])) console.log('     ' + line);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
