/* P2R — THE TRUCK IS FULL, AND TODAY'S ROUTE KNOWS AT ONCE (2026-09-21).
 *
 * THE DEFECT. A driver could already say LOAD_DID_NOT_FIT. It recorded the
 * WHOLE planned load as "did not fit" — throwing away what DID go on — and then
 * `capacityDetail` planned that truck below that number for every future day,
 * permanently, from one report. And it never touched TODAY: the driver kept a
 * route built for a truck that does not exist until somebody at a desk happened
 * to open the day.
 *
 * WHAT THIS PROVES, end to end against the real endpoints:
 *   1. the driver says which customers' wood is still at the barn — no maths;
 *   2. HSF works out what DID fit and records the evidence as strong;
 *   3. today's route is repaired at once, through the ONE approval path: same
 *      driver, same customers, the reload moved to where the real truck runs out;
 *   4. that repair needed nobody to press anything;
 *   5. tomorrow is planned exactly as before — one report changes no truck.
 *
 *   node tests/backend/capacity-miss-repair.test.mjs      (needs the dev server)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* A day nobody else has booked (P2R-FINAL): a hand-rolled far-future date collided with
   another suite's fixture in a gate round and the plan came back empty. */
const DAYS = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9105, count: 6 });
const dateFor = (n) => DAYS[n];
let phoneSeq = 0;
const phone = () => '(555) 5' + String(10 + (++phoneSeq)).slice(-2) + '-' + tail;

async function makeDriver(name) {
  const made = await call('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  return { id: made.data.driver_id, token: made.data.device_token };
}
async function makeOrder(date, label, items) {
  const res = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'miss-' + stamp + '-' + label,
    customer_name: 'ZZ Miss ' + label + ' ' + stamp, phone: phone(),
    address: label + ' Miss Rd', service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(), items } });
  return res.data && res.data.order_id;
}
async function approve(date, key) {
  const offered = await call('/api/operator/plan?date=' + date);
  if (!offered.data || !offered.data.plan) return { ok: false, offered: offered.data };
  const res = await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'miss-' + stamp + '-' + key,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  return { ok: res.status === 200, data: res.data };
}
const download = async (token, date) =>
  ((await call('/api/driver/route/current?date=' + date, { token })).data) || {};

/* FOUR, not three: the last load of a day is COUNTED, and its 5% spare is wood that takes
   room. Three Juniors need 3.15 of truck, so a three-Junior truck is already two loads. */
console.log('\n== a four-Junior truck carrying three Juniors in one load ==');
const DATE = dateFor(1);
const drv = await makeDriver('ZZ Miss');
const truck = await giveTruck(call, drv.id, { capacity_juniors: 4,
  evidence_note: 'Test fixture: four Juniors stated. Not a real measurement.' });
eq('an evidenced four-Junior truck', truck.status, 200);
await call('/api/operator/availability', { body: { date: DATE, driver_id: drv.id, response: 'YES' } });
const ids = [];
for (const label of ['A', 'B', 'C']) ids.push(await makeOrder(DATE, label, [{ package: 'JUNIOR', quantity: 1 }]));
ok('three Junior orders exist', ids.every(Boolean), ids);
const app = await approve(DATE, 'day');
ok('the day is sent', app.ok, app.data);

const before = await download(drv.token, DATE);
const stops0 = (before.stops || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
eq('the driver has three stops', stops0.length, 3);
eq('all on ONE load', stops0.map((s) => s.load_index), [1, 1, 1]);
const routeId = before.route && before.route.route_id;
const versionBefore = before.route && before.route.version;
ok('on a known route version', !!routeId && versionBefore !== undefined, before.route);


/* P3's staffing engine, BEFORE anything is learned — to prove below that it reads
   the same truth the repair does, with no second capacity calculation. */
const staffBefore = ((await call('/api/operator/staffing-decision?date=' + DATE)).data || {}).staffing || {};

console.log('\n== at the barn: the third Junior will not go on ==');
await call('/api/driver/load', { token: drv.token, body: {
  route_id: routeId, load_index: 1, event: 'LOAD_STARTED', write_key: 'miss-start-' + stamp } });
const last = stops0[2];
const miss = await call('/api/driver/load', { token: drv.token, body: {
  route_id: routeId, load_index: 1, event: 'LOAD_DID_NOT_FIT',
  /* THE DRIVER DOES NO ARITHMETIC. He says whose wood is still at the barn. */
  left_behind_stop_ids: [last.stop_id], cause: 'SPACE_LIMITED',
  write_key: 'miss-full-' + stamp, wait_for_repair: true } });
ok('the report is accepted', miss.status === 200, miss.data);
/* Two Juniors went on, and because this was the day's counted load, their 5% spare did too. */
/* Two Juniors went on and, because this was the day's counted load, so did their spare:
   ceil(420 x 1.05) = 441 pieces = 2.1 of truck. */
eq('  HSF worked out what DID fit, counted spare included', miss.data.fit_je, 2.1);
eq('  and knows why', miss.data.cause, 'SPACE_LIMITED');
ok('  and tells the phone a new route is coming', miss.data.route_update_expected === true, miss.data);

console.log('\n== today’s route is repaired at once, by nobody ==');
ok('the repair applied on its own', miss.data.repair && miss.data.repair.verdict === 'AUTO_APPLIED',
   miss.data.repair);
ok('  because only the reload moved', (miss.data.repair.reasons || []).some((r) =>
   r.kind === 'RELOAD_MOVED' || r.kind === 'SAME_DRIVER_REORDER'), miss.data.repair);

const after = await download(drv.token, DATE);
const stops1 = (after.stops || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
ok('the phone has a NEWER route version', Number(after.route && after.route.version) > Number(versionBefore),
   { before: versionBefore, after: after.route && after.route.version });
eq('  with the same three customers', stops1.map((s) => s.order_id).sort(), ids.slice().sort());
eq('  for the same driver', after.route && after.route.driver_id, drv.id);
ok('  now over TWO loads', after.route && after.route.load_count === 2, after.route);
ok('  with the reload before the wood that would not go on',
   stops1.filter((s) => s.load_index === 2).length === 1, stops1.map((s) => s.load_index));
eq('  planned against the truck as it actually is today', after.route && after.route.capacity_je, 2.1);

console.log('\n== P3 staffing sees today\u2019s truth too ==');
{
  const staffAfter = ((await call('/api/operator/staffing-decision?date=' + DATE)).data || {}).staffing || {};
  const b = staffBefore.base || {}, a = staffAfter.base || {};
  ok('staffing answered before and after', !!staffBefore.state && !!staffAfter.state,
     { before: staffBefore.state, after: staffAfter.state });
  /* The same one driver now needs a reload the morning did not, so the same day
     costs more paid time — read from the same date-scoped trucks the repair used. */
  ok('  and the same roster now costs more paid time, because the truck is smaller today',
     Number(a.labor_cents) > Number(b.labor_cents),
     { before: b.labor_cents, after: a.labor_cents, finish_before: b.finish_at, finish_after: a.finish_at });
}

console.log('\n== tomorrow is planned exactly as before ==');
{
  /* Read the truck row itself — the first version of this compared two empty lists from an
     endpoint that returns nothing for this query, and passed. */
  const trucks = ((await call('/api/operator/export?entity=trucks')).data.rows || [])
    .filter((t) => t.driver_id === drv.id);
  ok('the truck row is found', trucks.length === 1, trucks.length);
  const t = trucks[0] || {};
  eq('one report leaves the owner\u2019s stated capacity alone', Number(t.capacity_juniors), 4);
  eq('  promotes no working estimate', t.working_capacity_je ?? null, null);
  eq('  and raises no concern — one is stored, not flagged', t.capacity_concern ?? null, null);
  /* The day after, the same driver, the same truck. */
  const next = dateFor(2);
  await call('/api/operator/availability', { body: { date: next, driver_id: drv.id, response: 'YES' } });
  for (const label of ['D', 'E', 'F']) await makeOrder(next, label, [{ package: 'JUNIOR', quantity: 1 }]);
  const app2 = await approve(next, 'next');
  ok('tomorrow approves', app2.ok, app2.data);
  const dl2 = await download(drv.token, next);
  eq('tomorrow is planned at the full four Juniors again', dl2.route && dl2.route.capacity_je, 4);
  eq('  so three Juniors are ONE load again', dl2.route && dl2.route.load_count, 1);
}

console.log('\n== the same report twice is one report ==');
{
  const loadsOf = async () => {
    const t = ((await call('/api/operator/trucks')).data.drivers || []).find((r) => r.driver_id === drv.id);
    return t && t.learning ? t.learning.loads_recorded : 0;
  };
  const obsBefore = await loadsOf();
  const again = await call('/api/driver/load', { token: drv.token, body: {
    route_id: routeId, load_index: 1, event: 'LOAD_DID_NOT_FIT',
    left_behind_stop_ids: [last.stop_id], cause: 'SPACE_LIMITED',
    write_key: 'miss-full-' + stamp, wait_for_repair: true } });
  ok('a replay is recognised', again.data && again.data.already_recorded === true, again.data);
  /* A second observation from one report would count as a second load under the
     1/2/3 rule and raise TRUCK CAPACITY MAY BE OFF from a single event. */
  eq('  and the truck has still heard it once', await loadsOf(), obsBefore);
}

console.log('\n== a miss on a LATER load never rewrites what was already delivered ==');
{
  /* 2.1 of truck: loads [A,B] then [C,D] — the counted final load is exactly 2.1. */
  const date = dateFor(3);
  const d2 = await makeDriver('ZZ Later');
  await giveTruck(call, d2.id, { capacity_juniors: 2.1,
    evidence_note: 'Test fixture: 2.1 Juniors stated. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: d2.id, response: 'YES' } });
  const ord = [];
  for (const label of ['L1', 'L2', 'L3', 'L4']) ord.push(await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]));
  const a2 = await approve(date, 'later');
  ok('a two-load day is sent', a2.ok, a2.data);
  const dl = await download(d2.token, date);
  const st = (dl.stops || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
  eq('banded [1,1,2,2]', st.map((x) => x.load_index), [1, 1, 2, 2]);
  const rid = dl.route.route_id;

  /* Load 1 goes out and both deliveries are made. */
  await call('/api/driver/load', { token: d2.token, body: { route_id: rid, load_index: 1,
    event: 'LOAD_STARTED', write_key: 'later-s1-' + stamp } });
  const { randomUUID } = await import('node:crypto');
  for (const x of st.slice(0, 2)) {
    for (const [t, p] of [['ARRIVED', {}], ['PAYMENT', { method: 'CASH', verified_amount_cents: 29500, tip_cents: 0 }],
                          ['COMPLETE', { pkg: 'JUNIOR', service: 'STACKED' }]]) {
      await call('/api/driver/events', { token: d2.token, body: { event_id: randomUUID(),
        route_stop_id: x.stop_id, event_type: t, payload: p, client_created_at: new Date().toISOString() } });
    }
  }
  await call('/api/driver/load', { token: d2.token, body: { route_id: rid, load_index: 1,
    event: 'RETURNED_TO_BARN', write_key: 'later-r1-' + stamp } });

  /* Load 2: the fourth Junior will not go on. */
  await call('/api/driver/load', { token: d2.token, body: { route_id: rid, load_index: 2,
    event: 'LOAD_STARTED', write_key: 'later-s2-' + stamp } });
  const m2 = await call('/api/driver/load', { token: d2.token, body: { route_id: rid, load_index: 2,
    event: 'LOAD_DID_NOT_FIT', left_behind_stop_ids: [st[3].stop_id], cause: 'SPACE_LIMITED',
    write_key: 'later-full-' + stamp, wait_for_repair: true } });
  ok('the second-load miss is accepted', m2.status === 200, m2.data);
  ok('  and today\u2019s route is repaired', m2.data.repair && m2.data.repair.verdict === 'AUTO_APPLIED',
     m2.data.repair);

  const after2 = await download(d2.token, date);
  const byOrder = new Map((after2.stops || []).map((x) => [x.order_id, x]));
  /* THE HISTORY GUARANTEE. A delivered stop's load is a fact about the past. */
  eq('the two delivered customers are still on load 1',
     [byOrder.get(st[0].order_id), byOrder.get(st[1].order_id)].map((x) => x && x.load_index), [1, 1]);
  ok('  and still delivered', [st[0], st[1]].every((x) => {
    const y = byOrder.get(x.order_id); return y && String(y.status).toUpperCase() === 'COMPLETE'; }),
     [st[0], st[1]].map((x) => byOrder.get(x.order_id) && byOrder.get(x.order_id).status));
  ok('the wood that would not go on now has its own reload',
     byOrder.get(st[3].order_id).load_index > byOrder.get(st[2].order_id).load_index,
     (after2.stops || []).map((x) => x.load_index));
}

console.log('\n== the FIRST customer\u2019s wood stays behind: deliver what is aboard first ==');
{
  /* The case the first version got wrong by luck. Re-banding the same sequence
     would have put the customer whose wood is still at the barn first on the new
     load — sending the driver to a house with somebody else's wood in the bed. */
  const date = dateFor(4);
  const d3 = await makeDriver('ZZ First');
  await giveTruck(call, d3.id, { capacity_juniors: 4,
    evidence_note: 'Test fixture: four Juniors stated. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: d3.id, response: 'YES' } });
  for (const label of ['F1', 'F2', 'F3']) await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
  const a3 = await approve(date, 'first');
  ok('a one-load day is sent', a3.ok, a3.data);
  const dl = await download(d3.token, date);
  const st = (dl.stops || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
  eq('three stops on one load', st.map((x) => x.load_index), [1, 1, 1]);
  const first = st[0];
  await call('/api/driver/load', { token: d3.token, body: { route_id: dl.route.route_id, load_index: 1,
    event: 'LOAD_STARTED', write_key: 'first-s-' + stamp } });
  const m3 = await call('/api/driver/load', { token: d3.token, body: { route_id: dl.route.route_id,
    load_index: 1, event: 'LOAD_DID_NOT_FIT', left_behind_stop_ids: [first.stop_id], cause: 'SPACE_LIMITED',
    write_key: 'first-full-' + stamp, wait_for_repair: true } });
  ok('the report repairs the day on its own', m3.data.repair && m3.data.repair.verdict === 'AUTO_APPLIED',
     m3.data.repair);
  const after3 = await download(d3.token, date);
  const s3 = (after3.stops || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
  const firstNow = s3.find((x) => x.order_id === first.order_id);
  const aboard = s3.filter((x) => x.order_id !== first.order_id);
  ok('the customers whose wood is aboard come first', aboard.every((x) => x.stop_sequence < firstNow.stop_sequence),
     s3.map((x) => [x.order_id === first.order_id ? 'BARN' : 'ABOARD', x.stop_sequence, x.load_index]));
  ok('  and are all on the load that is on the truck', aboard.every((x) => x.load_index === 1),
     aboard.map((x) => x.load_index));
  ok('  the customer whose wood stayed behind comes after a reload', firstNow.load_index === 2,
     firstNow.load_index);
}

console.log('\n== a repair that would break a promise is NEVER applied by itself ==');
{
  /* The customer promised 8 to 10 has to be first — a Junior is 55 minutes of
     work. When their wood is the wood left at the barn, the only way to reach
     them is after a reload, long past 10. Re-sequencing on its own would keep
     every customer and every driver and still break a promise HSF made, so it
     must wait for Lyle, and the driver's route must stay as it was. */
  const date = dateFor(5);
  const d4 = await makeDriver('ZZ Promise');
  await giveTruck(call, d4.id, { capacity_juniors: 4,
    evidence_note: 'Test fixture: four Juniors stated. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: d4.id, response: 'YES' } });
  const early = await makeOrder(date, 'P1', [{ package: 'JUNIOR', quantity: 1 }]);
  await call('/api/operator/orders/' + early, { method: 'PATCH', body: { time_commitment: '8:00-10:00' } });
  for (const label of ['P2', 'P3']) await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
  const a4 = await approve(date, 'promise');
  ok('a one-load day with an 8-to-10 promise is sent', a4.ok, a4.data);
  const dl = await download(d4.token, date);
  const st = (dl.stops || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
  const promised = st.find((x) => x.order_id === early);
  ok('  the promised customer is first', promised && promised.stop_sequence === st[0].stop_sequence,
     st.map((x) => [x.order_id === early ? 'PROMISED' : 'OTHER', x.stop_sequence]));
  const versionBefore = dl.route.version;
  await call('/api/driver/load', { token: d4.token, body: { route_id: dl.route.route_id, load_index: 1,
    event: 'LOAD_STARTED', write_key: 'promise-s-' + stamp } });
  const m4 = await call('/api/driver/load', { token: d4.token, body: { route_id: dl.route.route_id,
    load_index: 1, event: 'LOAD_DID_NOT_FIT', left_behind_stop_ids: [promised.stop_id], cause: 'SPACE_LIMITED',
    write_key: 'promise-full-' + stamp, wait_for_repair: true } });
  ok('the report is recorded', m4.status === 200, m4.data);
  ok('  the repair is NOT applied on its own', m4.data.repair && m4.data.repair.verdict === 'NEEDS_APPROVAL',
     m4.data.repair);
  console.log('  (why: ' + JSON.stringify((m4.data.repair && m4.data.repair.reasons) || null).slice(0, 400) + ')');
  const after4 = await download(d4.token, date);
  eq('  the driver\u2019s route is untouched', after4.route.version, versionBefore);
  const today = await call('/api/operator/today?date=' + date);
  const card = (today.data.needs_you || []).find((n) => n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' &&
    n.entity_id === date);
  ok('  and Lyle has a card for it', !!card, (today.data.needs_you || []).map((n) => n.obligation_type));
  ok('  naming the promise it would break', card && /promised 8:00am-10:00am/.test(card.detail), card && card.detail);
  ok('  and what it does to the driver\u2019s day: one more reload', card &&
     /Driver impact: ZZ Promise \d+ 1 more reload \(1 load → 2\)\./.test(card.detail), card && card.detail);
  ok('  in clean sentences', card && !/\.\./.test(card.detail), card && card.detail);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
