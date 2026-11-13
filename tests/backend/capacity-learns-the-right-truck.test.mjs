/* A REAL LOAD TEACHES THE TRUCK THAT CARRIED IT — AND NO OTHER
 * (5.0H.56 continuation, Item 3).
 *
 * Capacity learning is the feature that keeps a Tacoma from being pinned
 * forever to somebody's estimate: leaving the barn proves what fits, and the
 * proof outranks the geometry model permanently. That ranking is the whole
 * point, and it is also exactly why the write has to be right.
 *
 * TWO DEFECTS LIVED IN THE SAME TWENTY LINES.
 *
 *   1. THE TRUCK WAS PICKED WITH `LIMIT 1`.
 *      `SELECT id FROM trucks WHERE driver_id = ? AND active = 1 LIMIT 1` was
 *      correct while a driver could have one truck. Now Lowell has two, and a
 *      real load would be written against whichever row the database returned
 *      first. Because observed evidence outranks the model and never expires,
 *      that would raise a floor the Frontier never earned — and one Saturday
 *      the planner loads it to the Silverado's proven capacity and the wood
 *      does not go on. Learning from a guess is worse than not learning.
 *
 *   2. `data_mode` WAS WRITTEN BUT NEVER READ.
 *      The observation was recorded with `route.data_mode || 'PRODUCTION'`,
 *      and the SELECT above it did not include the column — so it was always
 *      undefined and every observation claimed PRODUCTION. That flag is the
 *      one thing keeping rehearsals and fixtures out of the capacity model.
 *      A practice Saturday was training the real trucks, and left no trace
 *      until somebody asked why a floor moved on a day nobody delivered.
 *
 * So this suite asserts attribution and eligibility, not just that a number
 * moved: a bound that moved on the wrong truck is the failure, not the pass.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { recordObservation, refreshBounds, ineligibleReason }
  from '../../functions/_lib/capacity-learning.mjs';
import { capacityDetail } from '../../functions/_lib/trucks.mjs';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* ==========================================================================
   1. THE SOURCE ITSELF — the two lines that were wrong
   ========================================================================== */

console.log('\n== the load endpoint no longer guesses which truck ==');
{
  const src = readFileSync('functions/api/driver/load.js', 'utf8');

  /* The exact query that caused it. Asserted as absent by shape rather than by
     string, so re-introducing it in any spelling fails here. */
  const firstWins = /SELECT\s+id\s+FROM\s+trucks\s+WHERE\s+driver_id\s*=\s*\?[^`]*LIMIT\s+1/i;
  ok('no truck is chosen with LIMIT 1', !firstWins.test(src.replace(/\/\*[\s\S]*?\*\//g, '')),
     (src.match(firstWins) || [])[0]);

  ok('the route\'s approved truck is the authority', /route\.approved_truck_id/.test(src), null);
  ok('  with the day\'s choice as the fallback', /truckForDriver\(/.test(src), null);

  /* AND NOTHING IS RECORDED WHEN NEITHER ANSWERS. An unattributed load teaches
     no truck anything, and inventing an attribution is the defect above. */
  ok('  and nothing is written when neither answers',
     /truckId \? \{ id: truckId \} : null/.test(src), null);

  /* THE COLUMN THAT WAS WRITTEN AND NEVER READ. */
  /* driver-day-guard-1: the route is `let` (the day guard can swap it for the day's own route) and its
     columns live in ROUTE_COLUMNS so both reads select the same ones; the column list is followed there. */
  const postSelect = src.slice(src.search(/(const|let) routeId = String\(body\.route_id/));
  let sel = (postSelect.match(/`SELECT ([\s\S]+?)\s+FROM routes WHERE id/) || [])[1] || '';
  if (/\$\{ROUTE_COLUMNS\}/.test(sel)) sel = (src.match(/const ROUTE_COLUMNS = `([\s\S]+?)`/) || [])[1] || '';
  ok('data_mode is actually selected before it is used', /data_mode/.test(sel), sel.slice(0, 200));
  ok('  and so is the approved truck', /approved_truck_id/.test(sel), sel.slice(0, 200));
}

/* ==========================================================================
   2. WHAT MAY AND MAY NOT MOVE A TRUCK'S BOUNDS
   ========================================================================== */

console.log('\n== a rehearsal never trains a real truck ==');
{
  /* The flag that was always undefined. Each of these is a day that did not
     sell any wood, and none of them is evidence about a bed. */
  eq('a practice day is refused',
     ineligibleReason({ dataMode: 'PRACTICE' }), 'PRACTICE — a rehearsal is not a delivery');
  eq('a test fixture is refused',
     ineligibleReason({ dataMode: 'TEST' }), 'TEST — fixture data never trains the model');
  eq('a cancelled day is refused',
     ineligibleReason({ dataMode: 'PRODUCTION', routeStatus: 'CANCELED' }),
     'CANCELED — a day that did not happen proves nothing');
  eq('work from before the cutover is refused',
     ineligibleReason({ dataMode: 'PRODUCTION', preCutover: true }),
     'PRE_CUTOVER — the app did not measure this work');

  /* AND A REAL SATURDAY IS NOT. */
  eq('a real delivery day is allowed',
     ineligibleReason({ dataMode: 'PRODUCTION', routeStatus: 'APPROVED' }), null);

  /* THE DEFECT'S SHAPE: an undefined mode used to arrive here as PRODUCTION.
     It still does — that default is correct for legacy rows — which is exactly
     why the SELECT above has to carry the column. */
  eq('an undefined mode still defaults to PRODUCTION',
     ineligibleReason({ dataMode: undefined }), null);
}

/* ==========================================================================
   3. THE BOUNDS THEMSELVES, ON A REAL DATABASE
   ========================================================================== */

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the database half of this suite needs one)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(failures ? 1 : 0);
}
async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

console.log('\n== two trucks, one driver, and one real load ==');
/* A SATURDAY PROVED EMPTY, not one assumed empty. Two suites computing a far
   future date from the same clock can land on the same day; when that happened
   in the release gate, a correct suite failed because another suite's customers
   were already on its Saturday. `emptyDays` asks the server instead of
   reasoning about anybody else's date scheme. */
const runStamp = 5641 * 100000 + (Date.now() % 100000);
const stamp = String(runStamp).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5641, count: 1 });
/* The phone comes with the driver: a device token is issued at creation and
   never again, so it has to be asked for here. LEFT BARN is a driver's own
   action and the endpoint reads who is driving from the token. */
const drv = await req('/api/operator/drivers', { body: {
  display_name: 'Learn Lowell ' + stamp, phone: '(555) 067-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DID = drv.data && drv.data.driver_id;
const DTOKEN = drv.data && drv.data.device_token;
const mk = (extra) => req('/api/operator/trucks', { body: {
  driver_id: DID, truck_type: 'PICKUP', truck_size: 'HALF_TON',
  stacking_method: 'STACKED', cover_method: 'NONE', ...extra } });
const a = await mk({ name: 'Truck', year: '2018', make: 'Nissan', model: 'Frontier',
  bed_length_in: 73.3, bed_width_in: 61.4, side_height_in: 18.3 });
const b = await mk({ add: true, name: "Dad's Silverado", year: '2015',
  make: 'Chevrolet', model: 'Silverado 1500',
  bed_length_in: 78.9, bed_width_in: 62.5, side_height_in: 20.8 });
const FRONTIER = a.data && a.data.truck_id, SILVERADO = b.data && b.data.truck_id;
ok('both trucks exist', !!FRONTIER && !!SILVERADO && FRONTIER !== SILVERADO,
   { FRONTIER, SILVERADO });

const truckRow = async (id) => {
  const r = await req('/api/operator/trucks');
  const all = [];
  for (const d of (r.data && r.data.drivers) || []) for (const t of d.trucks || []) all.push(t);
  return all.find((t) => t.truck_id === id || t.id === id) || null;
};

console.log('\n== a whole approved Saturday, driven, teaching one truck ==');
{
  /* THE REAL PATH, NOT A SHORTCUT. Capacity observations have exactly one
     writer — a driver tapping LEFT BARN — so attribution can only honestly be
     tested by approving a day and driving it. That also exercises the chain
     this depends on: the day's truck choice is frozen onto the route at
     approval, and the route is what the load event reads back. */
  await req('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });
  await req('/api/operator/day-truck', { body: { date: DAY, driver_id: DID, truck_id: FRONTIER } });
  for (let i = 0; i < 2; i++) {
    await req('/api/operator/orders', { body: {
      customer_name: 'Learn Cust ' + i + ' ' + stamp,
      phone: '(555) 068-' + String(Date.now() + i * 13).slice(-4),
      address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
      requested_date: DAY, expected_home: 'YES',
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
  }

  const plan = await req('/api/operator/plan?date=' + DAY);
  const env = plan.data || {};
  const approve = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: env.plan_id,
    server_plan_token: env.server_plan_token, input_hash: env.input_hash,
    plan_fingerprint: env.plan_fingerprint, source: env.source || 'OPTIMIZER',
    idempotency_key: 'learn_' + DAY + '_' + stamp,
    assignments: (env.plan && env.plan.assignments) || [] } });

  if (approve.status >= 300) {
    console.log('   (the day would not approve: ' +
      JSON.stringify((approve.data && (approve.data.problems || approve.data.error)) || approve.status).slice(0, 300) + ')');
    ok('the day approved so a load could be driven', false, approve.status);
  } else {
    ok('the day approved', approve.status < 300, approve.status);

    /* THE FREEZE. A day approved against the Frontier must say so on the
       route, in an id AND in words — an id alone leaves anybody reading the
       history unable to tell which truck Saturday was built for. */
    const board = await req('/api/operator/assignment-board?date=' + DAY);
    /* The route id rides on the ORDER cards, not the driver rows — a driver row
       is about a person and a route is about a day's work. */
    const cards = (board.data && (board.data.orders || board.data.cards)) || [];
    const routeId = cards
      .filter((c) => c.assigned_driver_id === DID && c.route_id)
      .map((c) => c.route_id)[0] || null;
    ok('the approved route exists to drive', !!routeId,
       { cards: cards.length, mine: cards.filter((c) => c.assigned_driver_id === DID).length });

    if (routeId) {
      const before = {
        frontier: (await truckRow(FRONTIER)) || {},
        silverado: (await truckRow(SILVERADO)) || {}
      };
      ok('both trucks are readable before the load',
         before.frontier.truck_id === FRONTIER && before.silverado.truck_id === SILVERADO,
         { f: before.frontier.truck_id, s: before.silverado.truck_id });

      /* A DRIVER'S OWN PHONE, because the endpoint reads the driver from the
         token and refuses somebody else's route. */
      const token = DTOKEN;
      if (!token) {
        ok('the driver has a phone to tap LEFT BARN on', false, 'no device token');
      } else {
        const drive = (body) => fetch(API + '/api/driver/load', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const left = await drive({ route_id: routeId, load_index: 1, event: 'LEFT_BARN' });
        ok('the driver left the barn', left.status < 300, left.status);

        /* 5.0H.81E: LEAVING IS NOT CARRYING. Departure used to file the planned
           load as proof; on a NO COUNT load nobody measured it, so it proves
           nothing yet. The evidence is what a returning truck delivered. */
        const early = await req('/api/operator/export?entity=capacity_observations&format=json');
        const earlyRows = (early.data && (early.data.rows || early.data.capacity_observations ||
                           early.data.records)) || [];
        eq('leaving the barn files no capacity evidence',
           earlyRows.filter((r) => r.route_id === routeId).length, 0);

        const cur = await fetch(API + '/api/driver/route/current?date=' + DAY, {
          headers: { Authorization: 'Bearer ' + token } }).then((r) => r.json()).catch(() => null);
        const curStops = (cur && ((cur.data && cur.data.stops) || cur.stops)) || [];
        const loadOne = curStops.filter((s) => Number(s.load_index) === 1);
        ok('load 1 has deliveries to make', loadOne.length > 0, curStops.length);
        for (const s of loadOne) {
          const done = await fetch(API + '/api/driver/events', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ event_id: randomUUID(),
              route_stop_id: s.route_stop_id || s.stop_id || s.id, event_type: 'COMPLETE',
              payload: {}, client_created_at: new Date().toISOString() })
          });
          ok('  a delivery on load 1 is completed', done.status < 300, done.status);
        }
        const back = await drive({ route_id: routeId, load_index: 1, event: 'RETURNED_TO_BARN' });
        ok('and the truck came back having delivered them', back.status < 300, back.status);

        /* WHAT TO ASSERT, AND WHAT NOT TO.

           The obvious check — "the truck's planning number went up" — is the
           WRONG one, and writing it first is how this nearly shipped as a test
           that could not fail. A load smaller than the model must not move the
           number at all: a driver taking a light load on a quiet Saturday may
           never shrink his own truck, which is a rule this product holds on
           purpose. So a correct system and a broken one both leave the
           planning figure alone here.

           The thing that actually distinguishes them is WHICH TRUCK THE
           EVIDENCE WAS FILED AGAINST, so that is what is read — the raw
           observation rows, not the number derived from them. */
        const dump = await req('/api/operator/export?entity=capacity_observations&format=json');
        const rows = (dump.data && (dump.data.rows || dump.data.capacity_observations ||
                      dump.data.records)) || [];
        const mine = rows.filter((r) => r.route_id === routeId);
        ok('the load was recorded as evidence', mine.length > 0,
           { rowsSeen: rows.length, forThisRoute: mine.length });

        ok('  filed against the Frontier, which is what he drove',
           mine.every((r) => r.truck_id === FRONTIER), mine.map((r) => r.truck_id));
        ok('  and NOT against the Silverado, which never left the yard',
           mine.every((r) => r.truck_id !== SILVERADO), mine.map((r) => r.truck_id));
        ok('  as a load that fitted', mine.every((r) => r.kind === 'LOAD_FIT'),
           mine.map((r) => r.kind));

        /* THE FLAG THAT WAS ALWAYS UNDEFINED. A real Saturday must be recorded
           as PRODUCTION and be allowed to count; the same write on a rehearsal
           must be kept out, and it could not be while the column went
           unselected. */
        ok('  on a real day, so it is allowed to count',
           mine.every((r) => String(r.data_mode).toUpperCase() === 'PRODUCTION'),
           mine.map((r) => r.data_mode));
        ok('  and marked eligible', mine.every((r) => r.eligible === 1 || r.eligible === true),
           mine.map((r) => ({ e: r.eligible, why: r.ineligible_why })));

        /* AND THE RULE THE NUMBER MUST OBEY: a load lighter than the model
           leaves the truck exactly where it was. */
        const after = (await truckRow(FRONTIER)) || {};
        const beforeCap = before.frontier.capacity_juniors;
        ok('a light load did not shrink the truck',
           after.capacity_juniors === beforeCap,
           { before: beforeCap, after: after.capacity_juniors,
             carried: mine.map((r) => r.je) });
      }
    }
  }
}

/* ==========================================================================
   4. A TRUCK IS NEVER PINNED TO AN ESTIMATE
   ========================================================================== */

console.log('\n== no estimate is permanent ==');
{
  /* The owner's rule, stated as arithmetic: whatever the model says, a real
     load outranks it, and nothing anywhere hard-codes a favourite number. */
  const model = { id: 't', capacity_evidence: 'MODEL_ESTIMATE', model_planning_je: 0.95,
                  observed_lower_je: null, observed_upper_je: null, planning_quantum_je: 0.05 };
  eq('with no evidence, the model is only a starting point',
     capacityDetail(model).basis, 'MODEL_ESTIMATE');
  /* P2R: real loads still outrank the model — by the owner's 1 / 2 / 3 rule. One
     load is stored; three consistent ones promote a working estimate. And the
     right-truck guarantee this suite exists for matters MORE under that rule:
     three loads written against the wrong truck would now move it. */
  eq('ONE real load is stored and does not move the plan yet',
     capacityDetail({ ...model, observed_lower_je: 1.2 }).planning_je, 0.95);
  eq('THREE consistent loads promote a working estimate, which is planned',
     capacityDetail({ ...model, working_capacity_je: 1.2 }).planning_je, 1.2);
  eq('  named as learned, not measured',
     capacityDetail({ ...model, working_capacity_je: 1.2 }).basis, 'WORKING_ESTIMATE');

  for (const pinned of [0.95, 1.0, 1.55]) {
    const d = capacityDetail({ ...model, working_capacity_je: 1.25 });
    ok('  a promoted 1.25 is not pulled back to ' + pinned, d.planning_je !== pinned, d.planning_je);
  }

  /* AND A CONTRADICTION IS NEVER AVERAGED INTO A NUMBER. */
  const conflict = capacityDetail({ ...model, observed_lower_je: 1.4, observed_upper_je: 1.2 });
  eq('two events that cannot both be true fail closed', conflict.basis, 'EVIDENCE_CONFLICT');
  eq('  with nothing to plan against', conflict.planning_je, null);
  ok('  and no split difference anywhere near it',
     conflict.planning_je !== 1.3, conflict.planning_je);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
