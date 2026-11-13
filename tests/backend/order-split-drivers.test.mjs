/* ONE ORDER SPLIT ACROSS TWO OR MORE DRIVERS (split-order-1, 2026-11-05; Operator 5.0H.165.0, Driver 4.33.0 / v110,
   migration 0117).

   Owner, 11/5: "make sure the app is ready to split one order across two drivers or multiple drivers." Ryan Hyllingham ordered
   three Juniors for 8-11 AM. One driver brings them in two trips (order-split-trips-1) and the second trip lands past
   his window. Two drivers, 2 Juniors with Conrad and 1 Junior with Sawyer, both arrive inside it. One worker per order
   is still the rule: only the Operator splits, the planner never invents one.

   Part A needs no server (every migration in memory, the real loadInputs, planner, preflight, commit and day-before
   queue):
     1. the split rule (whole packages, different drivers, adds up to the order, never a custom count);
     2. without a split the planner keeps Hyllingham on ONE driver (trips), the second trip past 11;
     3. with the split each part is on the driver named, inside 8-11, the whole order once; the part that arrives last
        collects unless the Operator chose; one solve, no more (the plan-cpu budget);
     4. a split driver who is not driving: his part is left out by name, never given to someone else;
     5. approval writes one stop per part on each route, $0 + NO_PAYMENT_DUE on the part that does not collect, and
        refuses a plan that does not carry the split; MERGE plans one driver again and the commit moves the part back;
     6. the database lets a part onto a second route ONLY where the split puts it;
     7. ONE day-before text naming both drivers, the window and who is paid.
   Part B, through the real API on a local dev server:
     8. SPLIT BETWEEN DRIVERS refuses what cannot be planned, in words; a route pin on a split order is refused;
     9. the plan, the approval, both phones ("Part 1 of 2", "collected by"), the part that does not collect finishing
        first leaves the order open with no money, the collecting part books ONE ledger line; MONEY, the close-out and
        "delivered by" count the order once;
    10. merge is refused once a part is delivered; on another day MERGE puts the order back on one driver.

   FAKE DATA ONLY. Invented names and streets, days proved empty, 555-01xx numbers.

     node tests/backend/order-split-drivers.test.mjs            (Part A always; Part B with npx wrangler pages dev --port 8788) */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { splitDay, DATE as MEM_DATE } from './_split-day-shape.mjs';
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { validateSplit, numberParts, partWords, collectedByWords } from '../../functions/_lib/order-splits.mjs';
import { dayBeforeRouteText } from '../../functions/_lib/day-before.mjs';
import { preflight, buildCommit } from '../../functions/_lib/day-commit.mjs';
import { customerMessagesDue } from '../../functions/_lib/messages.mjs';
import { recommendPlan, searchMeter, clearSolveMemo } from '../../functions/_lib/optimizer/adapter.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const J = (n) => [{ package: 'JUNIOR', quantity: n }];
const HYLLINGHAM_SPLIT = [{ driver_id: 'd_conrad', items: J(2) }, { driver_id: 'd_sawyer', items: J(1) }];
const stopsOf = (plan, orderId) => (plan.assignments || []).flatMap((a) => (a.stops || [])
  .filter((s) => s.order_id === orderId).map((s) => ({ ...s, driver_id: a.driver_id })));

/* ==========================================================================
   1 — THE SPLIT RULE
   ========================================================================== */
console.log('\n== 1. the split rule ==');
{
  const order = J(3);
  const good = validateSplit(order, [{ driver_id: 'a', items: J(2) }, { driver_id: 'b', items: J(1) }]);
  ok('3 Juniors = 2 with one driver + 1 with another', good.ok && good.parts.length === 2 && good.collects === null, good);
  eq('the same driver twice is trips, not a split', validateSplit(order, [{ driver_id: 'a', items: J(2) }, { driver_id: 'a', items: J(1) }]).code, 'SAME_DRIVER_TWICE');
  eq('the parts must add up to the order', validateSplit(order, [{ driver_id: 'a', items: J(2) }, { driver_id: 'b', items: J(2) }]).code, 'PARTS_DO_NOT_ADD_UP');
  eq('every driver carries something', validateSplit(order, [{ driver_id: 'a', items: J(3) }, { driver_id: 'b', items: [] }]).code, 'EMPTY_PART');
  eq('one driver is not a split', validateSplit(order, [{ driver_id: 'a', items: J(3) }]).code, 'NEED_TWO_PARTS');
  eq('a custom order is counted at the door, never split',
    validateSplit([{ package: 'CUSTOM', quantity: 1, custom_pieces: 700 }], [{ driver_id: 'a', items: [] }, { driver_id: 'b', items: [] }]).code,
    'CUSTOM_COUNTED_AT_DOOR');
  eq('the part that collects must be a part', validateSplit(order, [{ driver_id: 'a', items: J(2) }, { driver_id: 'b', items: J(1) }], 3).code, 'COLLECTS_NOT_A_PART');
  const three = validateSplit(J(3), [{ driver_id: 'a', items: J(1) }, { driver_id: 'b', items: J(1) }, { driver_id: 'c', items: J(1) }], 2);
  ok('three drivers, the second collects', three.ok && three.parts.length === 3 && three.collects === 2, three);
  const parts = [{ visit: { key: 1 }, planned_arrival_min: 540 }, { visit: { key: 2 }, planned_arrival_min: 515 }];
  numberParts(parts);
  ok('parts are numbered by who gets there first, and the last to arrive collects by default',
    parts[1].visit.index === 1 && parts[0].visit.index === 2 && parts[0].visit.final && !parts[1].visit.final, parts);
  numberParts(parts, 2);
  ok('  unless the Operator chose the part that collects', parts[1].visit.final && !parts[0].visit.final, parts);
  eq('the words', partWords({ index: 1, count: 2 }), 'Part 1 of 2');
  eq('a part that does not collect says who does', collectedByWords('Sawyer'), 'No payment at this stop, collected by Sawyer.');
}

/* ==========================================================================
   2-7 — THE HYLLINGHAM SATURDAY, IN MEMORY
   ========================================================================== */
console.log('\n== 2. no split: one driver, trips ==');
{
  clearSolveMemo();
  const D = await splitDay();
  const { plan } = await D.plan();
  const h = stopsOf(plan, D.ids.HYLLINGHAM);
  ok('Hyllingham is on ONE driver (one worker per order unless the Operator splits)', h.length >= 1 && new Set(h.map((s) => s.driver_id)).size === 1, h);
  ok('  in trips, the second past his 11:00', h.length === 2 && h.some((s) => s.planned_arrival_min > 660),
    h.map((s) => [s.driver_id, s.package_label, s.planned_arrival]));
}

console.log('\n== 3. split: 2 Juniors with Conrad, 1 with Sawyer ==');
let committed = null;
{
  clearSolveMemo();
  const D = await splitDay();
  D.split(HYLLINGHAM_SPLIT);
  const { plan, input } = await D.plan();
  const h = stopsOf(plan, D.ids.HYLLINGHAM);
  eq('two stops for Hyllingham', h.length, 2);
  const c = h.find((s) => s.driver_id === 'd_conrad'), su = h.find((s) => s.driver_id === 'd_sawyer');
  ok('Conrad carries 2 Juniors and Sawyer 1', c && su && c.junior_equivalent === 2 && su.junior_equivalent === 1, h);
  ok('both arrive inside 8-11 and finish by 11:00',
    h.every((s) => s.planned_arrival_min >= 480 && s.planned_departure_min <= 660), h.map((s) => [s.planned_arrival, s.planned_departure_min]));
  const first = h.slice().sort((a, b) => a.planned_arrival_min - b.planned_arrival_min);
  ok('"Part 1 of 2" is the one that gets there first', /^Part 1 of 2 · /.test(first[0].package_label) && /^Part 2 of 2 · /.test(first[1].package_label),
    first.map((s) => s.package_label));
  ok('the part that arrives last collects the whole order, the other $0',
    first[1].amount_due_cents === 88500 && first[0].amount_due_cents === 0 && first[1].visit.final && !first[0].visit.final, first);
  ok('  and every part says who collects', h.every((s) => s.visit.split && s.visit.collector_driver_id === first[1].driver_id), h.map((s) => s.visit));
  eq('nothing is unassigned', plan.unassigned.length, 0);
  const meter = searchMeter();
  clearSolveMemo();
  recommendPlan(input, { meter });
  eq('a split day is ONE solve (no keep-together re-solve, no extra cost)', meter.solves, 1);

  console.log('\n== 3b. the Operator chooses who collects ==');
  D.raw.prepare(`UPDATE order_split_parts SET collects = CASE part_key WHEN 2 THEN 1 ELSE 0 END`).run();
  const chosen = stopsOf((await D.plan()).plan, D.ids.HYLLINGHAM);
  ok('Sawyer (part 2) collects because the Operator said so',
    chosen.find((s) => s.driver_id === 'd_sawyer').amount_due_cents === 88500 && chosen.find((s) => s.driver_id === 'd_conrad').amount_due_cents === 0,
    chosen.map((s) => [s.driver_id, s.amount_due_cents]));
  D.raw.prepare(`UPDATE order_split_parts SET collects = 0`).run();

  console.log('\n== 5. approval: one stop per part ==');
  const p2 = (await D.plan()).plan;
  const pf = await preflight(D.db, { date: MEM_DATE, assignments: p2.assignments });
  ok('preflight accepts the split', pf.ok, pf.problems);
  const commit = await buildCommit(D.db, { date: MEM_DATE, assignments: p2.assignments, actorId: 'test' });
  await D.db.batch(commit.statements);
  const rows = D.raw.prepare(`SELECT r.driver_id, s.visit_key, s.visit_index, s.visit_count, s.finalized_amount_cents AS cents,
      json_extract(s.operational_snapshot_json, '$.payment_obligation') AS po, s.operational_snapshot_json AS snap
      FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ? ORDER BY s.visit_index`).all(D.ids.HYLLINGHAM);
  eq('two stops on two routes', rows.map((r) => r.driver_id).sort(), ['d_conrad', 'd_sawyer']);
  ok('numbered 1 and 2 of 2', rows.map((r) => r.visit_index + '/' + r.visit_count).join(',') === '1/2,2/2', rows);
  ok('$0 + NO_PAYMENT_DUE on part 1, the whole $885 on part 2',
    rows[0].cents === 0 && rows[0].po === 'NO_PAYMENT_DUE' && rows[1].cents === 88500 && rows[1].po === 'PAYMENT_DUE', rows.map((r) => [r.cents, r.po]));
  const snap0 = JSON.parse(rows[0].snap);
  ok('the part that does not collect names who does', snap0.visit.split && /Conrad|Sawyer/.test(snap0.visit.collector_name || ''), snap0.visit);
  committed = D;

  const refused = await preflight(D.db, { date: MEM_DATE, assignments: [{ driver_id: 'd_conrad', stops: [{ order_id: D.ids.HYLLINGHAM }] }] });
  ok('a plan that has the split order as one stop is refused by name (SPLIT_NOT_IN_PLAN)',
    refused.problems.some((p) => p.kind === 'SPLIT_NOT_IN_PLAN' && /split between Conrad and Sawyer/.test(p.what)), refused.problems);
  const moved = p2.assignments.map((a) => ({ ...a, stops: a.stops.map((s) => (s.order_id === D.ids.HYLLINGHAM && a.driver_id === 'd_sawyer'
    ? { ...s, visit: { ...s.visit, key: 1 } } : s)) }));
  ok('a plan whose parts are not where the split puts them is refused (ORDER_SPLIT_CHANGED)',
    (await preflight(D.db, { date: MEM_DATE, assignments: moved })).problems.some((p) => p.kind === 'ORDER_SPLIT_CHANGED'));

  console.log('\n== 6. the database: a part on a second route only where the split puts it ==');
  const routeOf = (d) => D.raw.prepare(`SELECT id FROM routes WHERE driver_id = ? AND route_date = ?`).get(d, MEM_DATE).id;
  let third = null;
  D.raw.prepare(`INSERT INTO drivers (id, display_name, active, training_status, driver_tier, preferred_group, role, created_at, updated_at)
    VALUES ('d_third', 'Third Shape', 1, 'READY', 1, 1, 'DRIVER', 'x', 'x')`).run();
  D.raw.prepare(`INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at) VALUES ('rte_third', ?, 'd_third', 'DRAFT', 0, 'x', 'x')`).run(MEM_DATE);
  try {
    D.raw.prepare(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, version, visit_key, created_at, updated_at)
      VALUES ('stp_third', 'rte_third', ?, 1, 'PENDING', 1, 3, 'x', 'x')`).run(D.ids.HYLLINGHAM);
    third = false;
  } catch (e) { third = /ONE_WORKER_PER_ORDER/.test(String(e.message)); }
  ok('a third driver\'s stop for the split order is refused (ONE_WORKER_PER_ORDER)', third === true, third);
  ok('  while both split routes hold their own part', !!routeOf('d_conrad') && !!routeOf('d_sawyer'));

  console.log('\n== 7. ONE day-before text, both drivers ==');
  const due = await customerMessagesDue(D.db, null, { today: '2031-11-07' });
  const cards = (Array.isArray(due) ? due : []).filter((x) => x.kind === 'DAY_BEFORE' && x.order_id === D.ids.HYLLINGHAM);
  eq('one card for Hyllingham, not one per driver', cards.length, 1);
  const t = (cards[0] && cards[0].suggested_text) || '';
  ok('it names both drivers', /Conrad and Sawyer|Sawyer and Conrad/.test(t) && /will be your drivers/.test(t), t);
  ok('  one window, his 8 to 11', (t.match(/between /g) || []).length === 1 && /between 8:00 AM and 11:00 AM/.test(t), t);
  ok('  the one total, paid once to the driver who collects', /a total of \$885 paid once, to (Conrad|Sawyer)/.test(t), t);
  ok('  and each driver texts his own arrival', /they'll each text you an updated arrival time/.test(t), t);
  ok('  no "trips", no "barn", no driver last name', !/trip/i.test(t) && !/barn/i.test(t) && !/Shape/.test(t), t);

  console.log('\n== 5b. MERGE: one driver again ==');
  D.raw.prepare(`DELETE FROM routes WHERE id = 'rte_third'`).run();
  D.raw.prepare(`UPDATE order_split_parts SET merged_at = '2031-11-07T20:00:00Z', merged_by = 'test'`).run();
  const p3 = (await D.plan()).plan;
  const merged = stopsOf(p3, D.ids.HYLLINGHAM);
  ok('the merged order is planned on ONE driver', merged.length >= 1 && new Set(merged.map((s) => s.driver_id)).size === 1, merged);
  ok('  with no "Part" words', merged.every((s) => !/^Part /.test(s.package_label)), merged.map((s) => s.package_label));
  const pf3 = await preflight(D.db, { date: MEM_DATE, assignments: p3.assignments });
  ok('and approves', pf3.ok, pf3.problems);
  const c3 = await buildCommit(D.db, { date: MEM_DATE, assignments: p3.assignments, actorId: 'test' });
  let threw = null;
  try { await D.db.batch(c3.statements); threw = false; } catch (e) { threw = String(e.message); }
  ok('the commit moves the other part off its route in the same batch', threw === false, threw);
  const live = D.raw.prepare(`SELECT DISTINCT r.driver_id FROM route_stops s JOIN routes r ON r.id = s.route_id
    WHERE s.order_id = ? AND s.status = 'PENDING'`).all(D.ids.HYLLINGHAM).map((r) => r.driver_id);
  eq('  one driver holds every live stop of Hyllingham', live.length, 1);
}

console.log('\n== 4. a split driver who is not driving ==');
{
  clearSolveMemo();
  const D = await splitDay({ withSawyer: false });
  D.split(HYLLINGHAM_SPLIT);
  const { plan } = await D.plan();
  const h = stopsOf(plan, D.ids.HYLLINGHAM);
  ok('Conrad still carries his 2 Juniors', h.length === 1 && h[0].driver_id === 'd_conrad' && h[0].junior_equivalent === 2, h);
  const out = plan.unassigned.find((u) => u.order_id === D.ids.HYLLINGHAM);
  ok('Sawyer\'s part is left out, never given to Conrad, and says why',
    out && out.why_not_placed && out.why_not_placed.code === 'SPLIT_DRIVER_NOT_DRIVING', out);
  const pf = await preflight(D.db, { date: MEM_DATE, assignments: plan.assignments });
  ok('approval refuses the half-placed order by name', pf.problems.some((p) => p.kind === 'ORDER_SPLIT_CHANGED' && /Sawyer/.test(p.what)), pf.problems);
}

console.log('\n== 4b. the order changed after it was split ==');
{
  clearSolveMemo();
  const D = await splitDay();
  D.split(HYLLINGHAM_SPLIT);
  D.raw.prepare(`UPDATE order_items SET quantity = 4 WHERE order_id = ?`).run(D.ids.HYLLINGHAM);
  const { plan } = await D.plan();
  const h = stopsOf(plan, D.ids.HYLLINGHAM);
  ok('a split that no longer adds up is not planned from (the order plans as one, on one driver)',
    h.length >= 1 && new Set(h.map((s) => s.driver_id)).size === 1 && h.every((s) => !(s.visit && s.visit.split)), h.map((s) => [s.driver_id, s.package_label]));
  const pf = await preflight(D.db, { date: MEM_DATE, assignments: plan.assignments });
  ok('  and approval says why (SPLIT_NO_LONGER_ADDS_UP)', pf.problems.some((p) => p.kind === 'SPLIT_NO_LONGER_ADDS_UP'), pf.problems.map((p) => p.kind));
}

/* ==========================================================================
   PART B — THROUGH THE API
   ========================================================================== */
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const up = await fetch(API + '/api/health').then((r) => r.status === 200).catch(() => false);
if (!up) {
  failures++;
  console.log('FAIL Part B needs a dev server on ' + API + ' (npx wrangler pages dev --port 8788)');
  console.log('\nPASSED ' + passes + ' FAILED ' + failures);
  process.exit(1);
}
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => {
  if (!DB_FILE) return null;
  try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch { return null; }
};
const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const stamp = Date.now();
const tail = String(stamp).slice(-4);
let phoneSeq = 0;
const phone = () => '(555) 01' + String(20 + (++phoneSeq)).slice(-2) + '-' + tail;
const DAYS = await emptyDays((path) => call(path).then((r) => r.data), { seed: 11105, count: 2 });

async function driver(label, cap, date, start = '07:00') {
  const made = await call('/api/operator/drivers', { body: { display_name: label + ' Splitdrive' + tail, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = made.data.driver_id;
  await giveTruck(call, id, { capacity_juniors: cap, evidence_note: 'Split-drivers fixture. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: id, response: 'YES', requested_start: start } });
  return { id, token: made.data.device_token, first: label };
}
async function order(date, label) {
  const res = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'splitdrv-' + stamp + '-' + label,
    customer_name: label + ' Splitdrive' + tail, title: 'Mr.', phone: phone(), address: label + ' Splitdrive Rd, Cumming', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(), time_window: '8:00am-11:00am', time_commitment: '8:00am-11:00am',
    payment_preference: 'CASH', items: J(3) } });
  return res.data && res.data.order_id;
}
const STD = (await call('/api/operator/standards')).data.standards.inputs;
const WHOLE = 3 * Math.round(Number(STD.JUNIOR.price) * 100);
/* A day not yet sent is approved from its plan; a SENT day that changed is sent again through REVIEW REPAIR
   (GET ?replan=1, source REPAIR), exactly as the Operator does after splitting or merging on a sent day. */
const approveAll = async (date, key, { sent = false } = {}) => {
  const offered = await call('/api/operator/plan?date=' + date + (sent ? '&replan=1' : ''));
  const plan = offered.data && offered.data.plan;
  if (!plan) return { status: 0, data: offered.data, plan: null };
  const r = await call('/api/operator/plan', { body: { date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    ...(sent ? { source: offered.data.source || 'REPAIR' } : {}), idempotency_key: key,
    assignments: sent ? plan.assignments : plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  return { ...r, plan, source: offered.data.source || null, repair_kind: offered.data.repair_kind || null };
};

console.log('\n== 8. SPLIT BETWEEN DRIVERS refuses what cannot be planned ==');
const date = DAYS[0];
const conrad = await driver('Conrad', 2.45, date);
const sawyer = await driver('Sawyer', 1.9, date);
const absent = await driver('Absent', 2.45, DAYS[1]);
const H = await order(date, 'Hyllingham');
ok('the order exists', !!H);
const put = (id, parts, collects = null) => call('/api/operator/orders/' + id + '/split', { method: 'PUT', body: { parts, collects } });
const sheet = await call('/api/operator/orders/' + H + '/split');
ok('the split sheet lists who is driving that day, with each truck', sheet.status === 200 &&
  [conrad.id, sawyer.id].every((d) => (sheet.data.drivers || []).some((x) => x.driver_id === d && x.capacity_juniors > 0)) &&
  !(sheet.data.drivers || []).some((x) => x.driver_id === absent.id), sheet.data);
eq('the same driver twice', (await put(H, [{ driver_id: conrad.id, items: J(2) }, { driver_id: conrad.id, items: J(1) }])).data.error.code, 'SAME_DRIVER_TWICE');
eq('parts that do not add up', (await put(H, [{ driver_id: conrad.id, items: J(2) }, { driver_id: sawyer.id, items: J(2) }])).data.error.code, 'PARTS_DO_NOT_ADD_UP');
eq('a driver not driving that day', (await put(H, [{ driver_id: conrad.id, items: J(2) }, { driver_id: absent.id, items: J(1) }])).data.error.code, 'DRIVER_NOT_DRIVING');
const tooBig = await put(H, [{ driver_id: sawyer.id, items: J(2) }, { driver_id: conrad.id, items: J(1) }]);
ok('a part bigger than that truck, said in words', tooBig.data.error.code === 'PART_BIGGER_THAN_TRUCK' && /Sawyer’s truck carries 1\.9/.test(tooBig.data.error.message), tooBig.data);
eq('nothing was written by a refusal', sql(`SELECT COUNT(*) FROM order_split_parts WHERE order_id = '${H}'`), '0');
const saved = await put(H, [{ driver_id: conrad.id, items: J(2) }, { driver_id: sawyer.id, items: J(1) }]);
ok('2 Juniors with Conrad, 1 with Sawyer: saved', saved.status === 200 && saved.data.split && saved.data.split.parts.length === 2 &&
  /Split between Conrad and Sawyer/.test(saved.data.says), saved.data);
const sheetOrder = await call('/api/operator/orders/' + H);
ok('the order sheet carries the split', sheetOrder.data.split && sheetOrder.data.split.parts.length === 2, sheetOrder.data.split);
const pin = await call('/api/operator/route-pins', { body: { date, order_id: H, action: 'ASSIGN', driver_id: conrad.id } });
eq('a route pin on a split order is refused (change the split instead)', pin.data && pin.data.error && pin.data.error.code, 'ORDER_IS_SPLIT');

console.log('\n== 9. the plan, the approval, both phones, the money ==');
const sent = await approveAll(date, 'splitdrv-' + stamp);
const hs = sent.plan ? stopsOf(sent.plan, H) : [];
ok('the plan has a part on each driver', hs.length === 2 && hs.some((s) => s.driver_id === conrad.id && s.junior_equivalent === 2) &&
  hs.some((s) => s.driver_id === sawyer.id && s.junior_equivalent === 1), hs.map((s) => [s.driver_id, s.junior_equivalent]));
ok('  both inside 8-11', hs.every((s) => s.planned_arrival_min >= 480 && s.planned_departure_min <= 660), hs.map((s) => [s.planned_arrival, s.planned_departure_min]));
eq('the day is approved', sent.status, 200);
if (sent.status !== 200) console.log(JSON.stringify(sent.data).slice(0, 1500));
const payerDriver = (hs.find((s) => s.visit && s.visit.final) || {}).driver_id;
const payer = payerDriver === conrad.id ? conrad : sawyer;
const other = payer === conrad ? sawyer : conrad;
const phoneOf = async (d) => ((await call('/api/driver/route/current?date=' + date + '&view=full', { token: d.token })).data || {}).stops || [];
const pPay = (await phoneOf(payer)).filter((s) => s.order_id === H);
const pOther = (await phoneOf(other)).filter((s) => s.order_id === H);
eq('each phone has only its own part', [pPay.length, pOther.length], [1, 1]);
ok('the part that does not collect: "Part x of 2", NO_PAYMENT_DUE, collected by ' + payer.first,
  pOther[0] && pOther[0].visit && pOther[0].visit.split && /^Part [12] of 2$/.test(pOther[0].visit.label) &&
  pOther[0].payment_obligation === 'NO_PAYMENT_DUE' && pOther[0].visit.collector_first_name === payer.first, pOther[0] && pOther[0].visit);
ok('  and the review is asked on the other part', pOther[0] && pOther[0].later_trip_follows === true, pOther[0]);
ok('the part that collects asks for the whole order', pPay[0] && pPay[0].payment_obligation === 'PAYMENT_DUE' &&
  pPay[0].amount_due_display === (WHOLE / 100).toFixed(2) && pPay[0].visit.collects_here === true, pPay[0]);
ok('  and carries only its own wood', pPay[0] && pOther[0] &&
  [pPay[0].snapshot.items_summary, pOther[0].snapshot.items_summary].sort().join('|') === '1× Junior|2× Junior',
  [pPay[0] && pPay[0].snapshot.items_summary, pOther[0] && pOther[0].snapshot.items_summary]);

const ev = (d, stopId, type, payload = {}) => call('/api/driver/events', { token: d.token, body: { events: [{
  event_id: 'splitdrv_' + type + '_' + stopId + '_' + stamp, route_stop_id: stopId, event_type: type,
  client_created_at: new Date().toISOString(), payload }] } });
if (pOther[0]) await ev(other, pOther[0].stop_id, 'COMPLETE');
eq('the part that does not collect finishes: the order is still open', sql(`SELECT order_status FROM orders WHERE id='${H}'`), 'ASSIGNED');
eq('  and no money is booked', sql(`SELECT COUNT(*) FROM revenue_entries WHERE source_key='HSF-ORDER-${H}'`), '0');

console.log('\n== 10a. merge is refused once a part is delivered ==');
const lateMerge = await call('/api/operator/orders/' + H + '/split', { method: 'DELETE' });
eq('MERGE after a delivery is refused', lateMerge.data && lateMerge.data.error && lateMerge.data.error.code, 'ALREADY_STARTED');

if (pPay[0]) {
  await ev(payer, pPay[0].stop_id, 'PAYMENT', { method: 'CASH', verified_amount_cents: WHOLE });
  await ev(payer, pPay[0].stop_id, 'COMPLETE');
}
eq('the collecting part finishes: the order is COMPLETED', sql(`SELECT order_status FROM orders WHERE id='${H}'`), 'COMPLETED');
eq('  ONE ledger line', sql(`SELECT COUNT(*) FROM revenue_entries WHERE source_key='HSF-ORDER-${H}'`), '1');
eq('  of the whole order', sql(`SELECT amount_cents FROM revenue_entries WHERE source_key='HSF-ORDER-${H}'`), String(WHOLE));
eq('  on the stop that collected', sql(`SELECT source_ref FROM revenue_entries WHERE source_key='HSF-ORDER-${H}'`), 'stop:' + (pPay[0] && pPay[0].stop_id));
const money = await call('/api/operator/money-by-driver?date=' + date);
const card = (d) => ((money.data && money.data.drivers) || []).find((x) => x.driver_id === d.id) || {};
const stopCents = (d) => ((card(d).stops || []).find((s) => s.order_id === H) || {}).expected_cents;
eq('MONEY: the whole order from ' + payer.first + ', $0 from ' + other.first, [stopCents(payer), stopCents(other)], [WHOLE, 0]);
const co = await call('/api/operator/day-closeout?date=' + date);
const close = (co.data && co.data.closeout) || {};
const rows = ((close.customers || {}).rows || []).filter((r) => r.order_id === H);
ok('close-out: one row PAID and one NO_PAYMENT_DUE ("collected by ' + payer.first + '")',
  rows.length === 2 && rows.some((r) => r.state === 'PAID') && rows.some((r) => r.state === 'NO_PAYMENT_DUE' &&
    (r.how || []).some((h) => h.words === 'collected by ' + payer.first)), rows.map((r) => [r.state, r.how]));
eq('  the order counted once in the day\'s revenue', rows.reduce((n, r) => n + Math.min(r.received_cents, r.due_cents), 0), WHOLE);
ok('  and neither row is a check to clear', !(close.checks || []).some((c) => c.order_id === H && c.blocking), close.checks);
const after = await call('/api/operator/orders/' + H);
ok('"Delivered by" names both drivers, the credit with the one who collected',
  after.data.delivered_by && after.data.delivered_by.split && after.data.delivered_by.driver_id === payer.id &&
  /Conrad.*and.*Sawyer|Sawyer.*and.*Conrad/.test(after.data.delivered_by_words.value), [after.data.delivered_by, after.data.delivered_by_words]);

console.log('\n== 10b. MERGE puts the order back on one driver ==');
{
  const d2 = DAYS[1];
  const c2 = await driver('Cole', 2.45, d2);
  const s2 = await driver('Sam', 1.9, d2);
  const M = await order(d2, 'Merge');
  const before = await call('/api/operator/plan?date=' + d2);
  const unsplit = stopsOf((before.data && before.data.plan) || {}, M);
  ok('before any split, the planner keeps the order on ONE driver (it never invents a split)',
    unsplit.length >= 1 && new Set(unsplit.map((s) => s.driver_id)).size === 1, unsplit.map((s) => s.driver_id));
  const sp = await put(M, [{ driver_id: c2.id, items: J(2) }, { driver_id: s2.id, items: J(1) }], 1);
  eq('split, with Cole (part 1) chosen to collect', sp.status, 200);
  const a1 = await approveAll(d2, 'splitdrv-m1-' + stamp);
  eq('the split day is approved', a1.status, 200);
  const chosen = stopsOf(a1.plan || {}, M);
  ok('  Cole collects because the Operator said so', chosen.some((s) => s.driver_id === c2.id && s.amount_due_cents === WHOLE) &&
    chosen.some((s) => s.driver_id === s2.id && s.amount_due_cents === 0), chosen.map((s) => [s.driver_id, s.amount_due_cents]));
  eq('two live routes hold Merge', sql(`SELECT COUNT(DISTINCT s.route_id) FROM route_stops s WHERE s.order_id='${M}' AND s.status='PENDING'`), '2');
  const m = await call('/api/operator/orders/' + M + '/split', { method: 'DELETE' });
  ok('MERGE BACK INTO ONE', m.status === 200 && m.data.split === null, m.data);
  eq('  the parts are kept, marked merged', sql(`SELECT COUNT(*) FROM order_split_parts WHERE order_id='${M}' AND merged_at IS NOT NULL`), '2');
  const a2 = await approveAll(d2, 'splitdrv-m2-' + stamp, { sent: true });
  eq('the merged day is sent again through REVIEW REPAIR', a2.status, 200);
  if (a2.status === 200) console.log('   (repair source ' + a2.source + ', kind ' + a2.repair_kind + ')');
  if (a2.status !== 200) console.log(JSON.stringify(a2.data).slice(0, 1200));
  eq('  one route holds every live stop of Merge', sql(`SELECT COUNT(DISTINCT s.route_id) FROM route_stops s WHERE s.order_id='${M}' AND s.status='PENDING'`), '1');
  eq('  and no stop says it is a part', sql(`SELECT COUNT(*) FROM route_stops WHERE order_id='${M}' AND status='PENDING'
    AND json_extract(operational_snapshot_json, '$.visit.split') = 1`), '0');

  console.log('\n== 10c. split AFTER the day was sent (Friday night, Saturday not started) ==');
  const again = await put(M, [{ driver_id: c2.id, items: J(2) }, { driver_id: s2.id, items: J(1) }]);
  eq('split on a sent day', again.status, 200);
  const a3 = await approveAll(d2, 'splitdrv-m3-' + stamp, { sent: true });
  eq('REVIEW REPAIR carries the split and sends', a3.status, 200);
  if (a3.status !== 200) console.log(JSON.stringify(a3.data).slice(0, 1200));
  eq('  a part on each driver\'s route', sql(`SELECT GROUP_CONCAT(r.driver_id || ':' || s.visit_key, ',') FROM (SELECT * FROM route_stops
    WHERE order_id='${M}' AND status='PENDING' ORDER BY visit_key) s JOIN routes r ON r.id = s.route_id`), c2.id + ':1,' + s2.id + ':2');
}

console.log('\nPASSED ' + passes + ' FAILED ' + failures);
process.exit(failures ? 1 : 0);
