/* THE SATURDAY THE ROUTE WAS PLANNED AND NEVER SENT (acceptance rehearsal, "Sep 12 style").
 *
 * app-not-used.test.mjs rebuilds a day HSF never touched at all. The real shape
 * is worse, and it is the one this rehearses: the customers were assigned, a
 * DRAFT route existed, the plan was looked at — and nobody pressed APPROVE. The
 * drivers delivered from texts. Bray records the day on Sunday through
 * manual-day.
 *
 * What has to be true afterwards, each asserted about THIS run's orders only:
 *
 *   - every order closes exactly once, and recording again changes nothing;
 *   - Money charges exactly once per order; unknown payment stays
 *     PAYMENT_UNKNOWN and is never turned into Paid;
 *   - nothing was fabricated: no completion events, load or COUNT rows,
 *     departures, closes, checkpoints, payment reports, capacity or learning
 *     evidence, and the route stops grow no times;
 *   - the stale DRAFT stops asking anybody to APPROVE it once its day is over
 *     (expected to FAIL until the obligations.mjs fix lands);
 *   - the Revenue Track preview lists each order once, and a second preview is
 *     identical: no duplicate ADD, no NEEDS_CONFIRMATION churn.
 *
 * SYNTHETIC ONLY: "ZZ " names with this run's stamp, (555) phones, a far-future
 * Saturday proved empty.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/app-not-used-rehearsal.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const call = (p, o = {}) => req(p, o);
const rows = async (entity) => (((await req('/api/operator/export?entity=' + entity + '&format=json')).data || {}).rows) || [];

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8302, count: 1 });
const NEXT_DAY = new Date(Date.parse(DAY + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
const stamp = String(Date.now()).slice(-6);
const standardsBefore = (await rows('standards_revisions')).length;

console.log('\n== the day was planned: ' + DAY + ' (stamp ' + stamp + ') ==');
const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Offday Driver ' + stamp, phone: '(555) 320-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data && drv.data.driver_id;
const truck = await giveTruck(call, DRIVER, { capacity_juniors: 4 });
const avail = await req('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
ok('a driver with a truck said YES', !!DRIVER && truck && truck.status === 200 && avail.status === 200,
  { drv: drv.status, truck: truck && truck.status, avail: avail.status });

const ORDERS = [];
for (let i = 0; i < 3; i++) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'offday-' + stamp + '-' + i,
    customer_name: 'ZZ Offday Cust' + i + ' ' + stamp, phone: '(555) 32' + (1 + i) + '-' + stamp.slice(-4),
    address: ['110 Academy St, Canton, GA 30114', '215 Valley St, Ball Ground, GA 30107', '7735 Main St, Woodstock, GA 30188'][i],
    service: 'STACKED', requested_date: DAY, expected_home: 'YES', source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const id = o.data && o.data.order_id;
  const as = await req('/api/operator/assign', { body: { order_id: id, driver_id: DRIVER, date: DAY } });
  ok('  customer ' + i + ' booked and assigned', !!id && as.status === 200, { order: o.status, assign: as.status, data: as.data });
  if (id) ORDERS.push(id);
}
const plan = await req('/api/operator/plan?date=' + DAY);
eq('the day was planned (a plan was offered)', plan.status, 200, plan.data && (plan.data.reason || plan.data.error));
const ROUTE = (((await req('/api/operator/routes?date=' + DAY)).data || {}).routes || []).find((r) => r.driver_id === DRIVER) || null;
eq('the route was left a DRAFT, never approved', ROUTE && ROUTE.status, 'DRAFT');
const stopsOf = async () => (((await req('/api/operator/routes/' + (ROUTE && ROUTE.id))).data || {}).stops) || [];
const STOPS_BEFORE = await stopsOf();
eq('  with the three customers on it', STOPS_BEFORE.map((s) => s.order_id).sort(), ORDERS.slice().sort());
const STOP_IDS = STOPS_BEFORE.map((s) => s.id);

{
  const t = await req('/api/operator/today?date=' + DAY);
  const asks = ((t.data && t.data.obligations) || []).filter((o) => o.type === 'APPROVE_ROUTE' && o.entity_id === (ROUTE && ROUTE.id));
  eq('while its day is current, the draft asks once to be approved', asks.length, 1);
}

/* What exists before Bray records anything, so "nothing was invented" is a
   comparison rather than a guess about what the tables hold. */
const evidence = async () => {
  const rid = ROUTE && ROUTE.id;
  const byRoute = (r) => r.route_id === rid;
  const byStop = (r) => STOP_IDS.includes(r.route_stop_id);
  return {
    completion_events: (await rows('completion_events')).filter(byStop).length,
    payment_status: (await rows('payment_status')).filter(byStop).length,
    route_load_events: (await rows('route_load_events')).filter(byRoute).length,
    capacity_observations: (await rows('capacity_observations')).filter((r) => byRoute(r) || r.driver_id === DRIVER).length,
    learning_observations: (await rows('learning_observations')).filter((r) => byRoute(r) || r.driver_id === DRIVER).length,
    driver_progress_checkpoints: (await rows('driver_progress_checkpoints')).filter((r) => byRoute(r) || r.driver_id === DRIVER).length,
    route_departures: (await rows('route_departures')).filter((r) => byRoute(r) || r.driver_id === DRIVER).length,
    route_day_close: (await rows('route_day_close')).filter(byRoute).length
  };
};
const EVIDENCE_BEFORE = await evidence();
eq('and no field evidence exists for the day', Object.values(EVIDENCE_BEFORE).every((n) => n === 0), true, EVIDENCE_BEFORE);

console.log('\n== Bray records the day through manual-day ==');
const DELIVERIES = [
  { order_id: ORDERS[0], delivered: true, driver_id: DRIVER, payment_state: 'PAID', payment_method: 'CASH' },
  { order_id: ORDERS[1], delivered: true, driver_id: DRIVER, payment_state: 'UNKNOWN' },
  { order_id: ORDERS[2], delivered: true, driver_id: DRIVER }
];
const REASON = 'Route was planned but never approved; drivers delivered from texts. Rehearsal fixture.';
const recorded = await req('/api/operator/manual-day', { body: { date: DAY, reason: REASON, deliveries: DELIVERIES } });
eq('the day records in one call', recorded.data && [recorded.status, recorded.data.recorded_count, recorded.data.skipped_count], [200, 3, 0], recorded.data);
eq('  labelled as a day HSF did not watch', recorded.data && recorded.data.provenance, 'MANUAL_EXECUTION');

const orderList = ((await req('/api/operator/orders')).data || {}).orders || [];
const dueOf = (id) => Number((orderList.find((o) => o.id === id) || {}).amount_due_cents);
const ledgerOf = async () => {
  const rev = (await rows('revenue_entries')).filter((r) => r.status !== 'VOID');
  return ORDERS.map((id) => rev.filter((r) => r.order_id === id || r.source_key === 'HSF-ORDER-' + id)
    .map((r) => [r.id, r.source_key, Number(r.amount_cents), Number(r.received_cents), r.status]));
};

console.log('\n== each order closes exactly once ==');
{
  const ords = (await rows('orders')).filter((o) => ORDERS.includes(o.id));
  eq('all three orders are COMPLETED', ords.filter((o) => o.order_status === 'COMPLETED').length, 3);
  const past = (await rows('past_deliveries')).filter((p) => ORDERS.includes(p.order_id));
  for (const id of ORDERS) {
    eq('  ' + id.slice(0, 14) + ' one hand-confirmed delivery on the real day',
      past.filter((p) => p.order_id === id).map((p) => [p.delivered_on, p.source]), [[DAY, 'MANUAL_CONFIRMED']]);
  }
  const stops = await stopsOf();
  eq('  and the draft\'s stops close with their orders', stops.map((s) => s.status), ['COMPLETE', 'COMPLETE', 'COMPLETE']);
}

console.log('\n== Money charges exactly once, and unknown stays unknown ==');
const LEDGER = await ledgerOf();
{
  eq('  the customer Bray says paid cash: one charge, received as stated', LEDGER[0].map((r) => r.slice(1)),
    [['HSF-ORDER-' + ORDERS[0], dueOf(ORDERS[0]), dueOf(ORDERS[0]), 'RECEIVED']]);
  for (const i of [1, 2]) {
    eq('  customer ' + i + ' (payment ' + (i === 1 ? 'said UNKNOWN' : 'not mentioned') + '): one charge, nothing received, PAYMENT_UNKNOWN',
      LEDGER[i].map((r) => r.slice(1)), [['HSF-ORDER-' + ORDERS[i], dueOf(ORDERS[i]), 0, 'PAYMENT_UNKNOWN']]);
  }
  const past = (await rows('past_deliveries')).filter((p) => ORDERS.includes(p.order_id));
  eq('  and the delivery records keep PAID / UNKNOWN / UNKNOWN',
    ORDERS.map((id) => (past.find((p) => p.order_id === id) || {}).payment_state), ['PAID', 'UNKNOWN', 'UNKNOWN']);
}

console.log('\n== nothing was fabricated ==');
{
  const after = await evidence();
  for (const k of Object.keys(after)) eq('  no ' + k + ' invented for the day', after[k], EVIDENCE_BEFORE[k]);
  /* The route stops themselves: only their status may move. No arrival,
     service, completion or position field may appear. */
  const volatile = new Set(['status', 'updated_at', 'version']);
  const strip = (s) => Object.fromEntries(Object.entries(s).filter(([k]) => !volatile.has(k)));
  const before = Object.fromEntries(STOPS_BEFORE.map((s) => [s.id, strip(s)]));
  const now = await stopsOf();
  eq('  the draft stops grew no times, positions or evidence', now.map((s) => JSON.stringify(strip(s)) === JSON.stringify(before[s.id])), [true, true, true],
    now.map((s) => Object.keys(strip(s)).filter((k) => JSON.stringify(strip(s)[k]) !== JSON.stringify((before[s.id] || {})[k]))));
  eq('  the route is still the unapproved draft it was', ((((await req('/api/operator/routes?date=' + DAY)).data || {}).routes || []).find((r) => r.id === (ROUTE && ROUTE.id)) || {}).status, 'DRAFT');
  eq('  no learning evidence names the driver, and no standard moved', [
    (await rows('learning_observations')).filter((o) => o.driver_id === DRIVER).length, (await rows('standards_revisions')).length],
    [0, standardsBefore]);
}

console.log('\n== the stale draft stops asking to be approved ==');
{
  const t = await req('/api/operator/today?date=' + NEXT_DAY);
  eq('TODAY for the day after answers', t.status, 200);
  const asks = ((t.data && t.data.obligations) || []).filter((o) => o.type === 'APPROVE_ROUTE' && o.entity_id === (ROUTE && ROUTE.id));
  /* EXPECTED TO FAIL until functions/_lib/obligations.mjs discharges an
     APPROVE_ROUTE whose route date has passed (or whose orders are closed). */
  eq('a past DRAFT route no longer asks to be approved', asks.length, 0, asks.map((a) => [a.summary, a.created_at]));
}

console.log('\n== Revenue Track preview: once, and the same twice ==');
const previewMine = async () => {
  const r = await req('/api/operator/money-truth', { body: { action: 'TRACKER_PREVIEW', from: DAY, rows: [] } });
  const mine = ((r.data && r.data.plan) || []).filter((p) => ORDERS.includes(p.order_id))
    .sort((a, b) => String(a.order_id).localeCompare(String(b.order_id)));
  return { r, mine };
};
const P1 = await previewMine();
{
  eq('the preview is a dry run that writes nothing external', P1.r.data && [P1.r.status, P1.r.data.dry_run, P1.r.data.wrote_external], [200, true, false]);
  for (const id of ORDERS) {
    const i = ORDERS.indexOf(id);
    eq('  ' + id.slice(0, 14) + ' listed once as ADD, Due from the order, Paid ' + (i === 0 ? 'as stated' : 'blank'),
      P1.mine.filter((p) => p.order_id === id).map((p) => [p.action, p.would_write && p.would_write.Due, p.would_write && p.would_write.Paid, p.would_write && Object.keys(p.would_write).join(',')]),
      [['ADD', String(dueOf(id) / 100), i === 0 ? String(dueOf(id) / 100) : '', 'Name,Date,Order,Due,Paid']]);
  }
}
const P2 = await previewMine();
eq('a second preview is identical for these orders', JSON.stringify(P2.mine), JSON.stringify(P1.mine));
eq('  no ASK appeared', P2.mine.filter((p) => p.action === 'ASK').length, 0);
{
  /* Revenue Track is the owner's informal sheet (5.0H.84): previewing records nothing. */
  const sync = (await rows('external_sync_state')).filter((s) => s.external_system === 'REVENUE_TRACK_V2' &&
    ORDERS.some((id) => s.source_key === 'HSF-ORDER-' + id));
  eq('  two previews recorded no sync state for these orders', sync.length, 0);
}

console.log('\n== recording the day again changes nothing ==');
{
  const again = await req('/api/operator/manual-day', { body: { date: DAY, reason: REASON, deliveries: DELIVERIES } });
  eq('the replay is accepted and records nothing', again.data && [again.status, again.data.recorded_count], [200, 0], again.data);
  eq('  every order is skipped as already recorded', ((again.data && again.data.skipped) || []).map((s) => s.why), ['ALREADY_RECORDED', 'ALREADY_RECORDED', 'ALREADY_RECORDED']);
  eq('  the ledger is exactly as it was', JSON.stringify(await ledgerOf()), JSON.stringify(LEDGER));
  eq('  still one delivery record per order', (await rows('past_deliveries')).filter((p) => ORDERS.includes(p.order_id)).length, 3);
  const P3 = await previewMine();
  eq('  and the tracker preview is still identical', JSON.stringify(P3.mine), JSON.stringify(P1.mine));
  const after = await evidence();
  eq('  and still nothing fabricated', JSON.stringify(after), JSON.stringify(EVIDENCE_BEFORE));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
