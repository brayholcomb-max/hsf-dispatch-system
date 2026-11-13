/* Pass 5.0H.18, Gate 4 — the day has LOADS, and the phone is told about them.

   THE DEFECT THIS PROVES FIXED. The planner already worked out that a truck
   holding four Juniors cannot carry seven, and that the driver therefore has to
   come back to the barn and load again. It said so in `load_segments` on the
   Operator's suggestion screen — and then approval threw it away. The route
   that reached the phone was a flat list of customers with the barn trip in the
   middle invisible. A driver following that list arrives at customer five with
   an empty truck.

   So the bands are now computed at COMMIT and stored on the stops. What this
   suite has to prove is not that a number exists but that it is the RIGHT
   number, that it comes from the server, and that it survives to the phone:

     1. a day that fits in one load is banded as one load, not two;
     2. a day that does not fit is banded where the truck actually runs out,
        and the reload sits between the right two customers;
     3. the bands are derived from the EVIDENCED capacity of that driver's
        truck — a bigger truck means fewer reloads for the identical orders;
     4. the phone's own route download carries the band, the load count and the
        capacity, so the Driver app never has to divide anything itself;
     5. a band the browser sends is ignored — a load plan supplied by a client
        is a capacity claim from an untrusted source.

   FAKE DATA ONLY. No real route is approved, no driver is notified, no message
   is sent. Every driver, customer and date below is stamped to this run.

     npx wrangler pages dev --port 8788
     node tests/backend/load-bands.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { giveTruck } from './_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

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

/* A DATE THIS RUN OWNS.

   Two earlier schemes failed on a shared database. `stamp % 300` collided every
   few minutes. `n * STRIDE + (seconds % 18000)` put the scenario offset and the
   run offset on the same scale, so two runs STRIDE seconds apart aliased
   exactly. Truncating to seconds then failed for two runs inside one second —
   which happens, because these suites are run back to back.

   The run offset is now a MIXED value of the full millisecond stamp, in blocks
   of 16 days, with scenarios one day apart inside a block. Runs 717ms apart get
   offsets thousands of days apart; the scenario can never alias with the run;
   and a repeat needs two stamps congruent modulo the mixer. */
/* DAYS THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). `1100 + n + 16 * RUN_BLOCK` kept two runs
   of this suite apart and nothing else: on the gate's shared database it could land on a day
   another suite had already filled, and that suite's drivers and customers were then planned
   into this one. Each day is now asked of the server first (tests/fixture-day.mjs). */
const OWN_DAYS = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10506, count: 6 });
const dateFor = (n) => {
  if (!OWN_DAYS[n - 1]) throw new Error('dateFor(' + n + '): this suite only proved 6 days empty');
  return OWN_DAYS[n - 1];
};

/* Every stop on this driver's route must be one THIS run created. A foreign
   order means the date was not clean, and that is a fixture problem stated as
   one rather than a pile of wrong numbers. */
function assertMine(label, dl) {
  const foreign = (dl.stops || []).filter((s) =>
    JSON.stringify(s).indexOf(String(stamp)) === -1);
  ok(label + ': the route holds only this run\'s customers', foreign.length === 0,
    foreign.map((s) => s.stop_id));
  return foreign.length === 0;
}

let phoneSeq = 0;
const phone = () => '(555) 4' + String(70 + (++phoneSeq)).slice(-2) + '-' + tail;

async function makeDriver(name) {
  const made = await call('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  return { id: made.data.driver_id, token: made.data.device_token };
}

async function makeOrder(date, label, items) {
  const res = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'band-' + stamp + '-' + label,
    customer_name: 'ZZ Band ' + label + ' ' + stamp,
    phone: phone(), address: label + ' Band Rd', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(),
    items } });
  return res.data && res.data.order_id;
}

/* Approve the day the Operator's own way — the server's offer, sent back
   unchanged. Anything else is refused by the fingerprint check. */
async function approve(date, key) {
  const offered = await call('/api/operator/plan?date=' + date);
  if (!offered.data || !offered.data.plan) {
    return { ok: false, reason: (offered.data && offered.data.reason) || 'no plan', offered };
  }
  const res = await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL',
    plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'band-' + stamp + '-' + key,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  return { ok: res.status === 200, status: res.status, data: res.data, offered: offered.data };
}

/* What the phone actually receives. Read as the DRIVER, with the driver's own
   device token — the Operator's key would prove nothing about the phone. */
async function download(token) {
  const res = await call('/api/driver/route/current', { token });
  return res.data || {};
}

/* ==========================================================================
   1 — A DAY THAT FITS IS ONE LOAD
   ========================================================================== */
console.log('\n== a day that fits in the truck is one load ==');
{
  const date = dateFor(1);
  const drv = await makeDriver('ZZ Fits');
  ok('a driver with a phone exists', !!drv.id && !!drv.token);
  /* Four Juniors of evidenced capacity, and two Juniors of work. */
  const truck = await giveTruck(call, drv.id, { capacity_juniors: 4,
    evidence_note: 'Test fixture: four Juniors observed. Not a real measurement.' });
  eq('with an evidenced truck', truck.status, 200);
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  const a = await makeOrder(date, 'FitsA', [{ package: 'JUNIOR', quantity: 1 }]);
  const b = await makeOrder(date, 'FitsB', [{ package: 'JUNIOR', quantity: 1 }]);
  ok('two Junior orders exist', !!a && !!b);

  const app = await approve(date, 'fits');
  ok('the day approves', app.ok, app.reason || app.data);

  const dl = await download(drv.token);
  assertMine('one-load day', dl);
  eq('the phone gets both stops', (dl.stops || []).length, 2);
  eq('the day is ONE load', dl.route && dl.route.load_count, 1);
  ok('every stop is on load 1', (dl.stops || []).every((s) => s.load_index === 1),
    (dl.stops || []).map((s) => s.load_index));
  eq('and the phone is told the truck capacity it was banded against',
    dl.route && dl.route.capacity_je, 4);

  /* The band is not a guess about the day — it is a measurement of the wood. */
  ok('each stop carries how much of the truck it takes',
    (dl.stops || []).every((s) => typeof s.load_je === 'number' && s.load_je > 0),
    (dl.stops || []).map((s) => s.load_je));
}

/* ==========================================================================
   2 — A DAY THAT DOES NOT FIT IS BANDED WHERE THE TRUCK RUNS OUT
   ========================================================================== */
console.log('\n== a day bigger than the truck becomes LOAD 1, reload, LOAD 2 ==');
let bigDayJe = null;
{
  const date = dateFor(2);
  const drv = await makeDriver('ZZ Reload');
  const truck = await giveTruck(call, drv.id, { capacity_juniors: 2,
    evidence_note: 'Test fixture: two Juniors observed. Not a real measurement.' });
  eq('an evidenced two-Junior truck', truck.status, 200);
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  /* Three Juniors of work in a truck that holds two. There is no arrangement
     of three into one load of two, so the day needs a barn reload. */
  for (const label of ['RelA', 'RelB', 'RelC']) {
    const id = await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
    ok('order ' + label + ' exists', !!id);
  }

  const app = await approve(date, 'reload');
  ok('the day approves', app.ok, app.reason || app.data);

  const dl = await download(drv.token);
  assertMine('two-load day', dl);
  const stops = (dl.stops || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
  eq('the phone gets three stops', stops.length, 3);
  eq('and is told the day takes TWO loads', dl.route && dl.route.load_count, 2);
  eq('  banded against the two-Junior capacity', dl.route && dl.route.capacity_je, 2);

  eq('stop 1 is on load 1', stops[0] && stops[0].load_index, 1);
  eq('stop 2 is on load 1', stops[1] && stops[1].load_index, 1);
  eq('stop 3 is on load 2 — the reload is between customer 2 and 3',
    stops[2] && stops[2].load_index, 2);

  /* THE REAL CLAIM: no load exceeds what the truck holds. This is the
     assertion that would have caught the old flat list, and it is stated in
     terms of the truck rather than in terms of the numbers this code produced. */
  const perLoad = new Map();
  for (const s of stops) {
    perLoad.set(s.load_index, (perLoad.get(s.load_index) || 0) + Number(s.load_je || 0));
  }
  ok('no load is bigger than the truck',
    [...perLoad.values()].every((v) => v <= Number(dl.route.capacity_je) + 0.0001),
    [...perLoad.entries()]);
  ok('and no load is empty', [...perLoad.values()].every((v) => v > 0),
    [...perLoad.entries()]);

  bigDayJe = stops.reduce((n, s) => n + Number(s.load_je || 0), 0);
  ok('the day totals three Juniors of wood', Math.abs(bigDayJe - 3) < 0.0001, bigDayJe);
}

/* ==========================================================================
   3 — THE BANDS COME FROM THE EVIDENCE, NOT FROM A CONSTANT
   ========================================================================== */
console.log('\n== a bigger evidenced truck carries the same day in one load ==');
{
  const date = dateFor(3);
  const drv = await makeDriver('ZZ Big Truck');
  /* Same three Juniors as scenario 2. The ONLY difference is the evidence. */
  const truck = await giveTruck(call, drv.id, { capacity_juniors: 6,
    evidence_note: 'Test fixture: six Juniors observed. Not a real measurement.' });
  eq('an evidenced six-Junior truck', truck.status, 200);
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  for (const label of ['BigA', 'BigB', 'BigC']) {
    await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
  }

  const app = await approve(date, 'big');
  ok('the day approves', app.ok, app.reason || app.data);

  const dl = await download(drv.token);
  assertMine('big-truck day', dl);
  eq('the same three stops', (dl.stops || []).length, 3);
  eq('now fit in ONE load', dl.route && dl.route.load_count, 1);
  eq('  because the evidence says six', dl.route && dl.route.capacity_je, 6);
  ok('so there is no reload anywhere in the day',
    (dl.stops || []).every((s) => s.load_index === 1),
    (dl.stops || []).map((s) => s.load_index));

  /* Not a tautology: the wood is identical, so the band changed for exactly
     one reason. */
  const je = (dl.stops || []).reduce((n, s) => n + Number(s.load_je || 0), 0);
  ok('with the identical amount of wood as the two-load day',
    bigDayJe !== null && Math.abs(je - bigDayJe) < 0.0001, { je, bigDayJe });
}

/* ==========================================================================
   4 — A MIXED ORDER IS BANDED BY ITS LINES, NOT BY ONE PACKAGE NAME
   ========================================================================== */
console.log('\n== mixed and multi-quantity orders are measured by their lines ==');
{
  const date = dateFor(4);
  const drv = await makeDriver('ZZ Mixed Band');
  const truck = await giveTruck(call, drv.id, { capacity_juniors: 3,
    evidence_note: 'Test fixture: three Juniors observed. Not a real measurement.' });
  eq('an evidenced three-Junior truck', truck.status, 200);
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });

  /* Two Juniors on ONE order. The old single-package reading would have
     counted this customer as one Junior and overloaded the truck. */
  await makeOrder(date, 'MixA', [{ package: 'JUNIOR', quantity: 2 }]);
  await makeOrder(date, 'MixB', [{ package: 'JUNIOR', quantity: 1 },
                                 { package: 'SOPHOMORE', quantity: 1 }]);

  const app = await approve(date, 'mixed');
  ok('the day approves', app.ok, app.reason || app.data);

  const dl = await download(drv.token);
  assertMine('mixed day', dl);
  const stops = (dl.stops || []).slice().sort((x, y) => x.stop_sequence - y.stop_sequence);
  eq('two customers', stops.length, 2);

  const twoJuniors = stops.find((s) => /MixA/.test(JSON.stringify(s)));
  ok('the two-Junior order is on the day', !!twoJuniors);
  ok('and is measured as two Juniors of wood, not one',
    twoJuniors && Math.abs(Number(twoJuniors.load_je) - 2) < 0.0001,
    twoJuniors && twoJuniors.load_je);

  const mixed = stops.find((s) => /MixB/.test(JSON.stringify(s)));
  ok('the mixed order is measured as more than a single Junior',
    mixed && Number(mixed.load_je) > 1, mixed && mixed.load_je);

  ok('and no load exceeds the truck',
    (() => {
      const per = new Map();
      for (const s of stops) per.set(s.load_index, (per.get(s.load_index) || 0) + Number(s.load_je || 0));
      return [...per.values()].every((v) => v <= Number(dl.route.capacity_je) + 0.0001);
    })(),
    stops.map((s) => [s.load_index, s.load_je]));
}

/* ==========================================================================
   5 — A BAND FROM THE BROWSER IS NOT A BAND
   ========================================================================== */
console.log('\n== the client cannot choose the loads ==');
{
  const date = dateFor(5);
  const drv = await makeDriver('ZZ Client Band');
  await giveTruck(call, drv.id, { capacity_juniors: 2,
    evidence_note: 'Test fixture: two Juniors observed. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });
  for (const label of ['CliA', 'CliB', 'CliC']) {
    await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
  }

  /* An approval that CLAIMS the whole day is one load. The three Juniors still
     do not fit in a two-Junior truck, and the server is the only thing that
     gets to say so. */
  const offered = await call('/api/operator/plan?date=' + date);
  ok('the server offers a plan', !!(offered.data && offered.data.plan), offered.data && offered.data.reason);
  const res = await call('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL',
    plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'band-' + stamp + '-client',
    load_count: 1,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, load_count: 1,
      stops: a.stops.map((s) => ({ order_id: s.order_id, load_index: 1 })) })) } });
  eq('the approval itself is accepted', res.status, 200);

  const dl = await download(drv.token);
  assertMine('client-band day', dl);
  eq('but the load count is the server\'s, not the browser\'s',
    dl.route && dl.route.load_count, 2);
  ok('and the third stop is still on load 2',
    (dl.stops || []).some((s) => s.load_index === 2),
    (dl.stops || []).map((s) => s.load_index));
}

/* ==========================================================================
   6 — THE BAND IS ON THE STOP ROW, NOT RECOMPUTED PER REQUEST
   ========================================================================== */
console.log('\n== the band is stored, so two downloads agree ==');
{
  const date = dateFor(6);
  const drv = await makeDriver('ZZ Stable Band');
  await giveTruck(call, drv.id, { capacity_juniors: 2,
    evidence_note: 'Test fixture: two Juniors observed. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: drv.id, response: 'YES' } });
  for (const label of ['StaA', 'StaB', 'StaC']) {
    await makeOrder(date, label, [{ package: 'JUNIOR', quantity: 1 }]);
  }
  const app = await approve(date, 'stable');
  ok('the day approves', app.ok, app.reason || app.data);

  const first = await download(drv.token);
  assertMine('stable-band day', first);
  const second = await download(drv.token);
  const shape = (d) => JSON.stringify({
    count: d.route && d.route.load_count,
    cap: d.route && d.route.capacity_je,
    bands: (d.stops || []).slice()
      .sort((x, y) => x.stop_sequence - y.stop_sequence)
      .map((s) => [s.stop_sequence, s.load_index]) });
  eq('two downloads report the identical load plan', shape(first), shape(second));
  eq('  and it is the two-load plan', first.route && first.route.load_count, 2);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
