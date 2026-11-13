/* MONEY TRUTH (5.0H.82) — completion, charge, payment and the tracker bridge.
 *
 * Against a real server and database, fake data only:
 *
 *   23  a delivery commits but its ledger write is lost → reconciliation books
 *       exactly one charge, no duplicate completion, no false Paid
 *   24  a delivery that happened entirely outside HSF, confirmed later → order
 *       completed on the real date, one charge, payment unknown, no timing, no
 *       completion event, no learning evidence
 *   25  $295 due, $200 verified → Due 295, received 200, outstanding 95
 *   26  $320 handed over on $295 with a $20 tip → received 295, tip 20,
 *       unexplained 5 kept apart and not counted as revenue
 *   27  complimentary make-good → completes, $0 charge, NO_PAYMENT_DUE, no receivable
 *   28  COMPLETE twice, payment verification twice, manual catch-up twice,
 *       reconciliation twice, tracker preview twice → one of each
 *   29  the tracker already has the row → matched by name and date, never
 *       duplicated; only a date or a blank Paid is CORRECTED, a different order is
 *       ASKED, never overwritten; no hidden HSF key is ever proposed (5.0H.84)
 *   30  no tracker rows → HSF money unchanged and nothing recorded anywhere
 *   and a lump recorded for two orders is linked, so confirming them books nothing twice.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/money-truth.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';
import { areaOf } from '../../functions/_lib/task-ownership.mjs';
import { planTracker } from '../../functions/_lib/money-truth.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined && d.ok !== undefined ? d.data : d };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — ' + (health !== 200 ? 'no dev server on ' + API : 'no local D1 file under ' + D1_ROOT));
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* Two days: the approved route day, and a different requested day for the orders
   that must never be planned onto that route (the off-app delivery and the two a
   lump paid for). Sharing the route day let the planner route them. */
const [DAY, OTHER_DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8210, count: 2 });
const stamp = String(Date.now()).slice(-6);
const key = (o) => 'HSF-ORDER-' + o;
/* Revenue totals are one calendar year. The fixture day is in a far-future year,
   so the totals that can move are that year's; the default year never would. */
const yearTotals = async () => (await req('/api/operator/revenue?year=' + DAY.slice(0, 4))).data.totals;
const ledger = (o) => sql(`SELECT COUNT(*) || '|' || COALESCE(MAX(amount_cents),'') || '|' || COALESCE(MAX(received_cents),'') || '|' ||
  COALESCE(MAX(status),'') || '|' || COALESCE(MAX(source_key = 'HSF-ORDER-' || ${lit(o)}),'') || '|' || COALESCE(MAX(charge_kind),'')
  FROM revenue_entries WHERE status <> 'VOID' AND (order_id = ${lit(o)} OR source_key = ${lit(key(o))})`);
const complete = (stopId, headers, eventId) => req('/api/driver/events', { token: TOKEN, headers, body: {
  event_id: eventId || randomUUID(), route_stop_id: stopId, event_type: 'COMPLETE', payload: {},
  client_created_at: new Date().toISOString() } });

console.log('== fixture: one approved day, four deliveries, one of them a make-good ==');
const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Money Driver ' + stamp, phone: '(555) 082-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data && drv.data.driver_id, TOKEN = drv.data && drv.data.device_token;
await req('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 6,
  evidence_note: 'Money truth fixture. Not a real measurement.' } });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const mkOrder = async (i, assign) => {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', submission_id: 'money-' + stamp + '-' + i,
    customer_name: 'ZZ Money Cust' + i + ' ' + stamp, phone: '(555) 083-' + i + stamp.slice(-3),
    address: (i + 1) + ' Ledger Way, Cumming', service: 'STACKED', requested_date: assign ? DAY : OTHER_DAY,
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const id = o.data && o.data.order_id;
  if (assign) await req('/api/operator/assign', { body: { order_id: id, driver_id: DRIVER, date: DAY } });
  return id;
};
const A = await mkOrder(1, true), B = await mkOrder(2, true), C = await mkOrder(3, true), D = await mkOrder(4, true);
const E = await mkOrder(5, false), F = await mkOrder(6, false), G = await mkOrder(7, false);
ok('the driver and seven orders exist', !!TOKEN && [A, B, C, D, E, F, G].every(Boolean));

/* The make-good, set up the way HSF records one: a service recovery for a
   complimentary delivery, and the order's total decided at $0. */
const SR = 'sr_money_' + stamp;
sql(`INSERT INTO service_recovery (id, original_order_id, reason, custom_description, custom_quantity, custom_unit,
       charge_cents, pricing_treatment, requested_date, fulfilled_order_id, status, data_mode, entered_by, created_at, updated_at)
     VALUES (${lit(SR)}, ${lit(A)}, 'Money truth fixture', '100 large sticks', 100, 'LARGE_STICK',
       0, 'COMPLIMENTARY', ${lit(DAY)}, ${lit(D)}, 'SCHEDULED', 'PRODUCTION', 'TEST', datetime('now'), datetime('now'));
     UPDATE orders SET service_recovery_id = ${lit(SR)}, amount_override_cents = 0,
       amount_override_reason = 'Complimentary make-good' WHERE id = ${lit(D)};`);
eq('the make-good is priced at $0 by a person', sql(`SELECT amount_override_cents FROM orders WHERE id = ${lit(D)}`), '0');

const plan = await req('/api/operator/plan?date=' + DAY);
const ap = await req('/api/operator/plan', { body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
  server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
  plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'money-' + stamp,
  assignments: plan.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved', ap.status, 200);
const cur = await req('/api/driver/route/current?date=' + DAY, { token: TOKEN });
const stopOf = new Map(((cur.data && cur.data.stops) || []).map((s) => [s.order_id, s.stop_id]));
ok('the phone has all four stops', [A, B, C, D].every((o) => stopOf.get(o)), [...stopOf.keys()].length);

console.log('\n== 23: the delivery commits and its ledger write is lost ==');
const lostEvent = randomUUID();
const lost = await complete(stopOf.get(A), { 'X-HSF-Test-Fail-At': 'LEDGER' }, lostEvent);
ok('the driver completes the delivery', lost.status < 300 &&
  !!(lost.data && lost.data.results && lost.data.results[0] && lost.data.results[0].ok === true), lost.data);
eq('  the delivery is recorded', sql(`SELECT s.status || '/' || o.order_status FROM route_stops s JOIN orders o ON o.id = s.order_id WHERE s.order_id = ${lit(A)}`), 'COMPLETE/COMPLETED');
eq('  and the ledger has no line for it', ledger(A).split('|')[0], '0');
/* ops-fixes-1: the GET only reads; the Operator sends POST CONVERGE before it, and that is what books the line. */
const g0 = await req('/api/operator/money-truth');
eq('  reading it alone books nothing', ledger(A).split('|')[0], '0');
await req('/api/operator/money-truth', { body: { action: 'CONVERGE' } });
const g1 = await req('/api/operator/money-truth');
eq('reconciliation runs', [g0.status, g1.status], [200, 200]);
eq('  and books exactly one charge, keyed to the order, $295 due, nothing received, nothing assumed paid',
  ledger(A), '1|29500|0|UNPAID|1|CHARGED');
const g2 = await req('/api/operator/money-truth', { body: { action: 'CONVERGE' } });
eq('running it again books nothing', ledger(A), '1|29500|0|UNPAID|1|CHARGED');
eq('  and says it created nothing', (g2.data && g2.data.created || []).filter((c) => c.order_id === A).length, 0);
const replay = await complete(stopOf.get(A), {}, lostEvent);
eq('the phone replaying the same completion is ignored', (replay.data && replay.data.results || [])[0] && replay.data.results[0].status, 'DUPLICATE_IGNORED');
eq('  one completion event, one charge', sql(`SELECT COUNT(*) FROM completion_events WHERE route_stop_id = ${lit(stopOf.get(A))} AND event_type = 'COMPLETE'`) + '/' + ledger(A).split('|')[0], '1/1');

console.log('\n== 25: a partial payment ==');
await complete(stopOf.get(B));
eq('the delivery is charged $295 and unpaid', ledger(B), '1|29500|0|UNPAID|1|CHARGED');
const partial = await req('/api/operator/money-truth', { body: { action: 'VERIFY_PAYMENT', order_id: B,
  paid_cents: 20000, method: 'CASH', source: 'CASH_COUNTED', payment_date: DAY, reason: 'Counted at the barn' } });
eq('Bray records $200 actually received', partial.status, 200);
eq('  Due stays 295, received 200, outstanding 95, PARTIAL',
  partial.data && [partial.data.due_cents, partial.data.received_cents, partial.data.outstanding_cents, partial.data.status],
  [29500, 20000, 9500, 'PARTIAL']);
const corrB = sql(`SELECT COUNT(*) FROM economic_corrections WHERE source_key = ${lit(key(B))}`);
ok('  and every changed money field keeps its old and new value', Number(corrB) >= 3, corrB);
eq('  with the old received value recorded', sql(`SELECT old_value || '>' || new_value FROM economic_corrections WHERE source_key = ${lit(key(B))} AND field = 'received_cents'`), '0>20000');
const partialAgain = await req('/api/operator/money-truth', { body: { action: 'VERIFY_PAYMENT', order_id: B,
  paid_cents: 20000, method: 'CASH', source: 'CASH_COUNTED', payment_date: DAY, reason: 'Counted at the barn' } });
eq('28: the same verification again changes nothing', partialAgain.data && partialAgain.data.changed, false);
eq('  and writes no second history', sql(`SELECT COUNT(*) FROM economic_corrections WHERE source_key = ${lit(key(B))}`), corrB);
await complete(stopOf.get(B));
eq('28: a second COMPLETE for the same delivery never lowers verified money', ledger(B), '1|29500|20000|PARTIAL|1|CHARGED');

console.log('\n== 26: an overpayment with a tip ==');
await complete(stopOf.get(C));
const before26 = await yearTotals();
const over = await req('/api/operator/money-truth', { body: { action: 'VERIFY_PAYMENT', order_id: C,
  paid_cents: 32000, tip_cents: 2000, method: 'VENMO', source: 'VENMO_ACCOUNT', reason: 'Seen in the account' } });
eq('Bray records $320 handed over with a $20 tip',
  over.data && [over.data.due_cents, over.data.received_cents, over.data.tip_cents, over.data.unexplained_overpayment_cents, over.data.status],
  [29500, 29500, 2000, 500, 'RECEIVED']);
eq('  the ledger keeps Due, received, money handed over, tip and the unexplained $5 apart',
  sql(`SELECT amount_cents || '|' || received_cents || '|' || paid_raw_cents || '|' || tip_cents || '|' || difference_cents || '|' || difference_class FROM revenue_entries WHERE source_key = ${lit(key(C))}`),
  '29500|29500|32000|2000|500|UNCLASSIFIED');
const after26 = await yearTotals();
eq('  and only the $295 charge counts as received revenue', after26.received_cents - before26.received_cents, 29500);
await complete(stopOf.get(C));
eq('28: a COMPLETE replay after Bray verified the payment changes nothing he recorded',
  sql(`SELECT amount_cents || '|' || received_cents || '|' || paid_raw_cents || '|' || tip_cents || '|' || difference_cents || '|' || difference_class FROM revenue_entries WHERE source_key = ${lit(key(C))}`),
  '29500|29500|32000|2000|500|UNCLASSIFIED');

console.log('\n== 27: a complimentary make-good ==');
const capturedBefore = (await yearTotals()).captured_cents;
const mg = await complete(stopOf.get(D));
ok('the make-good delivery completes', mg.status < 300, mg.data);
eq('  its stop is complete (the work happened)', sql(`SELECT status FROM route_stops WHERE id = ${lit(stopOf.get(D))}`), 'COMPLETE');
eq('  charged $0, nothing to chase, complimentary', ledger(D), '1|0|0|NO_PAYMENT_DUE|1|COMPLIMENTARY');
eq('  it adds nothing to revenue', (await yearTotals()).captured_cents, capturedBefore);
const needs27 = (await req('/api/operator/money-truth')).data;
eq('  and is not a payment to verify', (needs27.payments || []).filter((p) => p.order_id === D).length, 0);

console.log('\n== 24: a delivery that happened entirely outside HSF ==');
const learnBefore = sql(`SELECT (SELECT COUNT(*) FROM learning_observations) || '/' || (SELECT COUNT(*) FROM capacity_observations) || '/' || (SELECT COUNT(*) FROM completion_events)`);
const offApp = await req('/api/operator/manual-day', { body: { date: DAY, reason: 'Money truth fixture',
  deliveries: [{ order_id: E, delivered: true }] } });
eq('Bray records it later', offApp.status, 200);
eq('  the order is completed', sql(`SELECT order_status FROM orders WHERE id = ${lit(E)}`), 'COMPLETED');
eq('  on the day it actually happened, as a confirmation',
  sql(`SELECT delivered_on || '/' || source || '/' || payment_state FROM past_deliveries WHERE order_id = ${lit(E)}`), DAY + '/MANUAL_CONFIRMED/UNKNOWN');
eq('  charged exactly once, payment unknown, nothing received', ledger(E), '1|29500|0|PAYMENT_UNKNOWN|1|CHARGED');
eq('  with no completion event, no learning evidence and no capacity evidence invented',
  sql(`SELECT (SELECT COUNT(*) FROM learning_observations) || '/' || (SELECT COUNT(*) FROM capacity_observations) || '/' || (SELECT COUNT(*) FROM completion_events)`), learnBefore);
const offAppAgain = await req('/api/operator/manual-day', { body: { date: DAY, reason: 'Money truth fixture',
  deliveries: [{ order_id: E, delivered: true }] } });
eq('28: recording it again is refused as already recorded', ((offAppAgain.data && offAppAgain.data.skipped) || []).map((s) => s.why), ['ALREADY_RECORDED']);
eq('  still one charge', ledger(E).split('|')[0], '1');
const conv1 = await req('/api/operator/money-truth', { body: { action: 'CONVERGE' } });
const conv2 = await req('/api/operator/money-truth', { body: { action: 'CONVERGE' } });
eq('28: reconciliation twice books nothing new', [(conv1.data.created || []).length, (conv2.data.created || []).length], [0, 0]);

console.log('\n== one lump recorded for two orders ==');
const LUMP = 'rev_lump_' + stamp;
sql(`INSERT INTO revenue_entries (id, occurred_date, amount_cents, received_cents, status, payment_method, source_type,
       customer_name, description, data_mode, created_by, created_at, updated_at)
     VALUES (${lit(LUMP)}, ${lit(DAY)}, 59000, 59000, 'RECEIVED', 'CASH', 'MANUAL', 'ZZ lump ${stamp}', 'Two deliveries, one cash payment',
       'PRODUCTION', 'TEST', datetime('now'), datetime('now'));`);
const link = await req('/api/operator/money-truth', { body: { action: 'LINK_ENTRY', entry_id: LUMP, order_ids: [F, G],
  reason: 'The cash covered both deliveries' } });
eq('Bray says the $590 covers both orders', link.data && link.data.changed, true);
const linkAgain = await req('/api/operator/money-truth', { body: { action: 'LINK_ENTRY', entry_id: LUMP, order_ids: [G, F],
  reason: 'The cash covered both deliveries' } });
eq('  saying it again changes nothing', linkAgain.data && linkAgain.data.changed, false);
const lumpDay = await req('/api/operator/manual-day', { body: { date: DAY, reason: 'Money truth fixture',
  deliveries: [{ order_id: F, delivered: true, payment_state: 'PAID' }, { order_id: G, delivered: true, payment_state: 'PAID' }] } });
eq('confirming both deliveries as paid', lumpDay.status, 200);
eq('  matches the lump instead of booking the money again',
  ((lumpDay.data && lumpDay.data.recorded) || []).map((r) => r.matched_existing_revenue), [true, true]);
eq('  no new line for either order, and the lump is untouched',
  sql(`SELECT (SELECT COUNT(*) FROM revenue_entries WHERE order_id IN (${lit(F)}, ${lit(G)}) OR source_key IN (${lit(key(F))}, ${lit(key(G))})) || '/' ||
       (SELECT amount_cents || ':' || received_cents FROM revenue_entries WHERE id = ${lit(LUMP)})`), '0/59000:59000');

console.log('\n== 29: the tracker already has rows ==');
/* Revenue Track v2 is the owner's informal sheet (5.0H.84): rows carry no HSF key,
   figures are the owner's own, and HSF only offers lines to add or correct. */
const trackerRows = [
  { row_ordinal: 1, name: 'ZZ Money Cust3 ' + stamp, date: DAY, order: 'Junior', due: '295', paid: '320' },
  { row_ordinal: 2, name: 'ZZ Money Cust2 ' + stamp, date: DAY, order: 'Junior', due: '295', paid: '' },
  { row_ordinal: 3, name: 'ZZ Money Cust1 ' + stamp, date: DAY, order: '3 x Jr', due: '295', paid: '295' },
  { row_ordinal: 4, name: 'ZZ Somebody Else ' + stamp, date: DAY, order: 'Junior', due: '295', paid: '295' }
];
const syncBefore = sql(`SELECT COUNT(*) FROM external_sync_state`);
const prev = await req('/api/operator/money-truth', { body: { action: 'TRACKER_PREVIEW', from: DAY, rows: trackerRows } });
eq('the preview runs and writes nothing external', prev.data && [prev.status, prev.data.dry_run, prev.data.wrote_external], [200, true, false]);
const act = (o) => {
  const p = (prev.data && prev.data.plan || []).find((x) => x.order_id === o) ||
    { action: null, matched_by: null, existing_tracker_row: null, would_write: null };
  /* An older answer without these lists is a FAIL line, never a crash that hides the rest. */
  return { ...p, corrections: Array.isArray(p.corrections) ? p.corrections : [], asks: Array.isArray(p.asks) ? p.asks : [] };
};
eq('  a matching row with the owner\'s own Paid (a tip included) is left alone',
  [act(C).action, act(C).existing_tracker_row, act(C).corrections.length], ['NO_CHANGE', 1, 0]);
eq('  a blank Paid is corrected to what HSF verified, and nothing else',
  [act(B).action, JSON.stringify(act(B).corrections)], ['CORRECT', JSON.stringify([{ field: 'Paid', current: '', next: '200' }])]);
eq('  a row describing a different order is a question, never changed',
  [act(A).action, act(A).corrections.length, act(A).asks.some((s) => /3 Juniors, HSF says 1/.test(s))], ['ASK', 0, true]);
eq('  a delivery missing from the tracker is one ADD line in the sheet\'s own columns',
  [act(E).action, act(E).would_write], ['ADD', { Name: 'ZZ Money Cust5 ' + stamp, Date: DAY, Order: 'Junior', Due: '295', Paid: '' }]);
eq('  the make-good is added as 0 / 0', [act(D).action, act(D).would_write && act(D).would_write.Due, act(D).would_write && act(D).would_write.Paid], ['ADD', '0', '0']);
eq('  a tracker row HSF cannot match is left alone', (prev.data.tracker_only || []).map((t) => t.tracker_row), [4]);
const LINES = (prev.data && prev.data.lines) || null;
ok('  the answer carries plain lines', !!LINES && Array.isArray(LINES.add), prev.data && Object.keys(prev.data));
ok('  no HSF key, source key or sync word anywhere in the lines', !!LINES && !/HSF-ORDER|HSF_KEY|SYNC/i.test(JSON.stringify(LINES)), LINES);
eq('  the lines are exactly Name | Date | Order | Due | Paid', !!LINES && (LINES.add || []).length > 0 && LINES.add.every((l) => l.split(' | ').length === 5), true);
await req('/api/operator/money-truth', { body: { action: 'TRACKER_PREVIEW', from: DAY, rows: trackerRows } });
eq('28: previewing twice records nothing at all', sql(`SELECT COUNT(*) FROM external_sync_state`), syncBefore);

console.log('\n== 30: no tracker rows given ==');
const moneyBefore = sql(`SELECT GROUP_CONCAT(id || ':' || amount_cents || ':' || received_cents || ':' || status, ',') FROM revenue_entries
  WHERE source_key IN (${[A, B, C, D, E].map((o) => lit(key(o))).join(',')}) ORDER BY id`);
const down = await req('/api/operator/money-truth', { body: { action: 'TRACKER_PREVIEW', from: DAY, unavailable: true } });
eq('the preview says nothing was compared', down.data && [down.status, down.data.available, down.data.wrote_external], [200, false, false]);
eq('  HSF money is exactly as it was', sql(`SELECT GROUP_CONCAT(id || ':' || amount_cents || ':' || received_cents || ':' || status, ',') FROM revenue_entries
  WHERE source_key IN (${[A, B, C, D, E].map((o) => lit(key(o))).join(',')}) ORDER BY id`), moneyBefore);
eq('  and nothing was recorded', sql(`SELECT COUNT(*) FROM external_sync_state`), syncBefore);
eq('  the day still loads for the Operator', (await req('/api/operator/today')).status, 200);

console.log('\n== 28: money marked paid on the revenue screen survives a replayed COMPLETE ==');
const entryA = sql(`SELECT id FROM revenue_entries WHERE source_key = ${lit(key(A))}`);
const paidA = await req('/api/operator/revenue', { body: { id: entryA, mark_paid: { amount: '295', method: 'VENMO', date: DAY } } });
eq('Bray marks the $295 paid on the revenue screen', paidA.status, 200);
eq('  the ledger shows it received', ledger(A), '1|29500|29500|RECEIVED|1|CHARGED');
await complete(stopOf.get(A));
eq('  a new COMPLETE from a phone that never saw that payment does not lower it', ledger(A), '1|29500|29500|RECEIVED|1|CHARGED');

console.log('\n== the tracker matcher never guesses (pure, no server) ==');
{
  const intent = (id, name, due, confirmed = true) => ({ source_key: 'HSF-ORDER-' + id, order_id: id,
    business_date: '2031-03-01', name, order_text: '1x JUNIOR', due_cents: due, paid_cents: null,
    payment_status: 'UNKNOWN', complimentary: false, confirmed });
  const tie = planTracker([intent('o1', 'Pat Fake Rivers', 29500)], [
    { row_ordinal: 7, name: 'Pat Fake Rivers', date: '2031-03-01', order: 'Junior', due: '295', paid: '' },
    { row_ordinal: 8, name: 'Pat Fake Rivers', date: '2031-03-01', order: 'Junior', due: '295', paid: '' }
  ]);
  eq('two tracker rows that fit one delivery equally: a question, no row claimed, nothing added',
    [tie.plan[0].action, tie.plan[0].existing_tracker_row, tie.plan[0].would_write,
      tie.plan[0].asks.some((s) => /more than one row/.test(s)), tie.tracker_only.map((t) => t.tracker_row)],
    ['ASK', null, null, true, [7, 8]]);
  const due = planTracker([intent('o2', 'Pat Fake Rivers', 29500)], [
    { row_ordinal: 1, name: 'Pat Fake Rivers', date: '2031-03-01', order: 'Soph', due: '109', paid: '' },
    { row_ordinal: 2, name: 'Pat Fake Rivers', date: '2031-03-01', order: 'Junior', due: '295', paid: '' }
  ]);
  eq('  when only one of them has this charge as its Due, that one is the match', due.plan[0].existing_tracker_row, 2);
  const numberOnly = planTracker([intent('o3', 'Lee Fake 4412', 29500)], [
    { row_ordinal: 3, name: 'Kim Other 4412', date: '2031-03-01', order: 'Junior', due: '295', paid: '295' }
  ]);
  eq('  a shared number alone never makes two names one person', [numberOnly.plan[0].action, numberOnly.plan[0].existing_tracker_row], ['ADD', null]);
  /* 5.0H.84 field case: one customer, a paid order and a later $0 make-good; the
     paid order's row spells the first name differently. Neither row may be
     claimed by the other delivery, and no correct date may be "corrected". */
  const sameCustomer = planTracker([
    { ...intent('p1', 'Pat Fake Rivers', 59000), business_date: '2031-03-01', order_text: '2x JUNIOR', paid_cents: 59000 },
    { ...intent('p2', 'Pat Fake Rivers', 0), business_date: '2031-03-08', order_text: '1x CUSTOM@220', paid_cents: null, complimentary: true }
  ], [
    { row_ordinal: 1, name: 'Patt Fake Rivers', date: '2031-03-01', order: '2 x Jr', due: '590', paid: '590' },
    { row_ordinal: 2, name: 'Pat Fake Rivers', date: '2031-03-08', order: 'Custom make-good - 220 pieces', due: '0', paid: '0' }
  ]);
  eq('  one customer\'s paid order and make-good each keep their own row (Due and date before spelling)',
    sameCustomer.plan.map((p) => [p.order_id, p.existing_tracker_row, p.action, p.corrections.length]),
    [['p1', 1, 'NO_CHANGE', 0], ['p2', 2, 'NO_CHANGE', 0]]);
}

console.log('\n== ownership: none of this is Lyle\'s ==');
eq('payment, historical and data questions are the back office\'s',
  ['PAYMENT_NEEDS_VERIFICATION', 'HISTORICAL_DELIVERY_NEEDS_CONFIRMATION', 'MONEY_DATA_QUESTION', 'HISTORICAL_CLOSEOUT_NEEDED'].map(areaOf),
  Array(4).fill('FINANCIAL_BACK_OFFICE'));

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
