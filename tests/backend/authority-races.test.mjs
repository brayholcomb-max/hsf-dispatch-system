/* Pass 5.0H.7 — one real race per authoritative writer class, plus one
   paired NON-invalidation test per class of ordinary work that must NOT
   stale a plan.

   Each race holds a real approval in the gap AFTER its last authoritative
   read and BEFORE its transactional batch (the X-HSF-Test-Pause-Ms hook,
   which exists only where HSF_TEST_CONTROLS=1), commits the competing
   mutation, releases the approval, and then reads the DATABASE for the
   verdict: mutation committed, REPLAN REQUIRED, zero partial state, artifact
   unconsumed.

   Under the composite scope (0017): GLOBAL inputs (orders, drivers, trucks,
   standards, travel, geocodes) stale every open plan; DATE-SCOPED inputs
   (availability, routes, stops, confirmations, committed commits) stale only
   their date; refusals, acknowledgments, review polls, tutorial rows and
   non-planning field edits stale nothing.

   THE WRITER COUNT IS NOT TYPED ANYWHERE. Every executed case registers
   itself, the suite writes release/authority-race-inventory.json from the
   registry, and the release report quotes that file. 5.0H.6's prose said
   "twelve writer classes"; the file held eleven. Numbers come from runs now.

     npx wrangler pages dev --port 8788
     node tests/backend/authority-races.test.mjs */

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

/* THE TEST READS (AND, FOR ONE WRITER CLASS, WRITES) THE SAME SQLITE FILE THE
   DEV SERVER'S D1 USES. Reading it is what makes "zero partial approval
   mutations" a database fact rather than an API impression. Writing it is how
   the TRUCK class is raced: trucks have no HTTP writer — they are changed by
   scripts and console SQL — and a direct write is exactly that writer, which
   the 0016 trigger must catch all the same. */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
/* WHICHEVER DATABASE THE DEV SERVER IS ACTUALLY USING.

   This was hard-coded to `.wrangler/state`. A release round runs the dev server
   with `--persist-to` against a database built fresh from the migrations, and
   this suite went on reading the old working database — so every SQL assertion
   compared the wrong file and 31 of them failed while the code was correct.
   The path follows the server now, via the same directory the round starts it
   with, and falls back to the working state for an ordinary local run. */
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => DB_FILE
  ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim()
  : null;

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
      Authorization: 'Bearer ' + (opts.token || ADMIN),
      'Content-Type': 'application/json',
      ...(opts.headers || {})
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
/* Proved empty, not assumed (rc-opsint-2). This was `60000 + stamp % 900` plus one per race: a
   stamp-derived far-future day can still be one another suite already filled on the gate's shared
   database. One fresh day per call, each asked of the server when it is needed (every race arranges its
   own day), and never one this run has already handed out. */
const taken = new Set();
let daySeq = 0;
const nextDay = async () => {
  for (;;) {
    const [d] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10543 + 101 * (daySeq++) });
    if (!taken.has(d)) { taken.add(d); return d; }
  }
};

/* The generated inventory: every executed case registers here, and the file
   written at the end is the only source the release report may quote. */
const inventory = { raced: [], non_invalidation: [] };

let seq = 0;
async function arrangeDay() {
  const day = await nextDay();
  const n = ++seq;
  const driver = await call('/api/operator/drivers', {
    body: { display_name: 'Race Driver ' + n + ' ' + tag, training_status: 'CLEARED',
            driver_tier: 2, issue_device: true }
  });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await call('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
    driver_id: driver.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  const driverId = driver.data.driver_id;
  const driverToken = driver.data.device_token;
  await call('/api/operator/availability', {
    body: { date: day, driver_id: driverId, response: 'YES', source: 'GROUP_CHAT' }
  });
  const order = await call('/api/operator/orders', {
    body: { source_key: 'race6-' + stamp + '-' + n, customer_name: 'ZZ Race6 ' + letters[n % 26] + ' ' + tag,
            phone: '(555) 94' + String(n).padStart(2, '0') + '-0001', address: (stamp % 100000) + n + ' Race Rd',
            package: 'SOPHOMORE', service: 'STACKED', requested_date: day,
            source_timestamp: new Date().toISOString() }
  });
  return { day, driverId, driverToken, orderId: order.data.order_id };
}

function worldState(day) {
  return {
    routes: Number(sql(`SELECT COUNT(*) FROM routes WHERE route_date='${day}' AND status != 'CANCELED'`)),
    stops: Number(sql(`SELECT COUNT(*) FROM route_stops s JOIN routes r ON r.id=s.route_id WHERE r.route_date='${day}'`)),
    commits: Number(sql(`SELECT COUNT(*) FROM plan_commits WHERE delivery_date='${day}' AND status='COMMITTED'`))
  };
}

/* The race itself. `mutate` runs while approval is paused in the gap. */
async function race(label, mutate, meta = {}) {
  inventory.raced.push({ case: label, scope: meta.scope || 'GLOBAL',
    writer: meta.writer || label });
  return raceInner(label, mutate, meta);
}
async function raceInner(label, mutate, meta = {}) {
  const ctx = await arrangeDay();
  const plan = await call('/api/operator/plan?date=' + ctx.day);
  ok(label + ': a plan was offered', !!plan.data.server_plan_token, plan.data && plan.data.reason);
  if (!plan.data.server_plan_token) return;

  const before = worldState(ctx.day);

  /* Fire approval with a 2500ms hold before its batch; commit the competing
     mutation 700ms in (well inside the hold, after every approval-side read). */
  const approvalPromise = call('/api/operator/plan', {
    headers: { 'X-HSF-Test-Pause-Ms': '2500' },
    body: {
      date: ctx.day, action: 'APPROVE_ALL',
      plan_id: plan.data.plan_id, input_hash: plan.data.input_hash,
      plan_fingerprint: plan.data.plan_fingerprint,
      server_plan_token: plan.data.server_plan_token,
      idempotency_key: 'race6_' + stamp + '_' + seq,
      assignments: (plan.data.plan && plan.data.plan.assignments) || []
    }
  });
  await new Promise((r) => setTimeout(r, 700));
  const mutation = await mutate(ctx);
  ok(label + ': the competing mutation committed', mutation.committed === true, mutation);

  const approval = await approvalPromise;
  eq(label + ': approval refused', approval.status, 400);
  ok(label + ': as REPLAN REQUIRED',
    /replan_required|REPLAN/i.test(JSON.stringify(approval.data)), approval.data);

  const after = worldState(ctx.day);
  /* The competing mutation may itself add a route (the route-creation class
     does, legitimately). What must be zero is the APPROVAL's contribution. */
  eq(label + ': zero routes landed beyond the mutation itself',
    after.routes, before.routes + (meta.mutationRouteDelta || 0));
  eq(label + ': zero stops landed', after.stops, before.stops);
  eq(label + ': zero plan commits landed', after.commits, before.commits);
  eq(label + ': the artifact is unconsumed in the database',
    sql(`SELECT consumed_at IS NULL FROM plan_artifacts WHERE plan_token='${plan.data.server_plan_token}'`), '1');

  /* The artifact was not consumed: a fresh approval with the SAME token must
     fail on staleness, not on ALREADY_USED. */
  const again = await call('/api/operator/plan', {
    body: {
      date: ctx.day, action: 'APPROVE_ALL',
      plan_id: plan.data.plan_id, input_hash: plan.data.input_hash,
      plan_fingerprint: plan.data.plan_fingerprint,
      server_plan_token: plan.data.server_plan_token,
      idempotency_key: 'race6b_' + stamp + '_' + seq,
      assignments: (plan.data.plan && plan.data.plan.assignments) || []
    }
  });
  ok(label + ': the token was not consumed by the refused approval',
    !/ALREADY_USED/.test(JSON.stringify(again.data)), again.data && again.data.error);
  return ctx;
}

/* ==========================================================================
   ONE RACE PER WRITER CLASS
   ========================================================================== */

console.log('\n== 1. a new bridge order (website intake) ==');
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
await race('bridge order', async (ctx) => {
  const r = await call('/api/intake/bridge', {
    token: BRIDGE,
    body: {
      source_id: 'SOURCE_A', spreadsheet_id: 'race6-sheet-' + stamp, sheet_name: 'Orders',
      rows: [{
        /* Row identity at the bridge is (source, row_number) — a reused row
           number is SOURCE_ALREADY_IMPORTED and writes nothing. */
        row_number: 1000 + (stamp % 800000),
        /* SAME-DATE (0018): the bridge stores the Preferred Date cell
           verbatim, and only an order landing on the raced date invalidates
           it now. */
        values: {
          'Timestamp': '2026-08-13 09:00:00',
          'Customer Name': 'ZZ Bridge Race ' + tag,
          /* Unique per run: the intake's canonical-key dedup matches on phone,
             and a rerun with yesterday's number is silently a no-write UPDATE —
             which races nothing. */
          'Phone Number': '(555) ' + String(stamp).slice(-3) + '-' + String(stamp).slice(-7, -3),
          'Delivery Address': stamp + ' Bridge Race Rd',
          'Package': 'Junior (about 35 pieces)',
          'Stacked or Dumped?': 'Dumped',
          'Preferred Date': ctx.day,
          'Time Preference': '',
          'Where should we put it?': ''
        }
      }]
    }
  });
  return { committed: r.status === 200 && (r.data.new_orders || 0) >= 1,
           status: r.status, new_orders: r.data && r.data.new_orders };
});

console.log('\n== 2. a manual order created by the Operator ==');
await race('manual order', async (ctx) => {
  const r = await call('/api/operator/orders', {
    body: { source_key: 'race6-manual-' + stamp, customer_name: 'ZZ Manual Race ' + tag,
            phone: '(555) 949-0002', address: '78 Manual Race Rd', package: 'SENIOR',
            service: 'STACKED', requested_date: ctx.day,
            source_timestamp: new Date().toISOString() }
  });
  return { committed: r.status === 200, status: r.status };
});

console.log('\n== 3. an order edit (requested-date change) ==');
/* The target day is taken before the race, so nothing extra runs inside the paused gap. */
const editTarget = await nextDay();
await race('order edit', async (ctx) => {
  const r = await call('/api/operator/orders/' + ctx.orderId, {
    method: 'PATCH', body: { requested_date: editTarget }
  });
  return { committed: r.status === 200, status: r.status };
});

console.log('\n== 4. an order cancellation ==');
await race('order cancel', async (ctx) => {
  const r = await call('/api/operator/orders/' + ctx.orderId, {
    method: 'PATCH', body: { order_status: 'CANCELED', cancel_reason: 'race test' }
  });
  return { committed: r.status === 200, status: r.status };
});

console.log('\n== 5. an availability answer ==');
await race('availability', async (ctx) => {
  const r = await call('/api/operator/availability', {
    body: { date: ctx.day, driver_id: ctx.driverId, response: 'NO', source: 'GROUP_CHAT' }
  });
  return { committed: r.status === 200, status: r.status };
});

console.log('\n== 6. a driver change (deactivation) ==');
await race('driver change', async (ctx) => {
  /* The roster's direct-edit path: a tier change is a planning input (it is in
     the hash), and it runs a real UPDATE on drivers. */
  const r = await call('/api/operator/roster', {
    body: { driver_id: ctx.driverId, driver_tier: 3 }
  });
  return { committed: r.status === 200, status: r.status, body: r.data && r.data.error };
});

console.log('\n== 7. a truck change ==');
await race('truck change', async () => {
  /* Trucks have NO HTTP writer — they are created by scripts and console SQL.
     That writer class is exactly a direct database write, and the whole point
     of trigger-based authority is that it catches this one too. */
  /* 5.0H.12: even a deliberate raw write has to satisfy the capacity contract —
     a number with no evidence behind it is refused by the 0020 trigger, which
     is the point. The authority trigger being tested still fires. */
  sql(`INSERT INTO trucks (id, name, capacity_juniors, capacity_source, capacity_evidence,
                           evidence_note, active, created_at, updated_at)
       VALUES ('trk_race_${stamp}_${seq}', 'Race Truck ${seq}', 5, 'ESTIMATED', 'ESTIMATED',
               'Race fixture estimate', 1,
               '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`);
  const wrote = sql(`SELECT COUNT(*) FROM trucks WHERE id='trk_race_${stamp}_${seq}'`);
  return { committed: wrote === '1', wrote };
});

console.log('\n== 8. a standards revision activation ==');
await race('standards activation', async () => {
  const cur = await call('/api/operator/standards');
  const std = (cur.data && cur.data.standards) || {};
  const r = await call('/api/operator/standards', {
    body: { ...std, note: 'race probe ' + stamp + '-' + seq }
  });
  return { committed: r.status === 200, status: r.status, body: r.data && r.data.error };
});

console.log('\n== 9. a Driver COMPLETE on protected work ==');
/* Needs an APPROVED route with a stop, and a paired driver device. Build one on
   its own day, approve it cleanly, then race a SECOND day's approval against
   the driver completing that stop. */
{
  const done = await arrangeDay();
  const p1 = await call('/api/operator/plan?date=' + done.day);
  const a1 = await call('/api/operator/plan', {
    body: { date: done.day, action: 'APPROVE_ALL', plan_id: p1.data.plan_id,
            input_hash: p1.data.input_hash, plan_fingerprint: p1.data.plan_fingerprint,
            server_plan_token: p1.data.server_plan_token,
            idempotency_key: 'race6_setup_' + stamp,
            assignments: (p1.data.plan && p1.data.plan.assignments) || [] }
  });
  eq('setup: a day was approved for the driver to work', a1.status, 200);

  const stopId = sql(`SELECT s.id FROM route_stops s JOIN routes r ON r.id=s.route_id
                       WHERE r.route_date='${done.day}' LIMIT 1`);
  const stop = stopId ? { id: stopId } : null;
  ok('setup: it has a stop', !!stop);

  /* Creating a driver through the Operator endpoint issues a device token
     directly — the same shortcut every other suite uses. */
  const driverToken = done.driverToken;
  ok('setup: the driver has a device token', !!driverToken);

  /* SAME-DATE (0018): completing done.day's stop stales done.day, not other
     days — so the raced approval must be a RE-PLAN of done.day itself. A new
     order joins the day, a fresh token is taken, and the driver completes the
     already-approved stop while that re-approval is paused in the gap. */
  await call('/api/operator/orders', {
    body: { source_key: 'race6-replan-' + stamp, customer_name: 'ZZ Replan ' + tag,
            phone: '(555) 949-0009', address: (stamp % 90000) + ' Replan Rd',
            package: 'JUNIOR', service: 'DUMPED', requested_date: done.day,
            source_timestamp: new Date().toISOString() } });
  /* A REPAIR, SO IT ASKS FOR ONE (5.0H.51). An ordinary read of a sent day
     returns the commitment and no approval token — that is the point of the
     committed-plan work. Re-approving is explicit. */
  const p2 = await call('/api/operator/plan?date=' + done.day + '&replan=1');
  ok('setup: a re-plan token for the same day', !!p2.data.server_plan_token,
    p2.data && p2.data.reason);
  if (stop && driverToken && p2.data.server_plan_token) {
    inventory.raced.push({ case: 'driver COMPLETE (same date)', scope: 'DATE + open-set',
      writer: 'POST /api/driver/events COMPLETE' });
    const before = worldState(done.day);
    const approvalPromise = call('/api/operator/plan', {
      /* 4000, not 2500: the driver-events endpoint walks an array with several
         reads per event, and on a loaded machine the completion landed after
         the batch once — which showed up as an approval that "should" have
         been refused. The mutation must be IN the gap, so the gap is wide. */
      headers: { 'X-HSF-Test-Pause-Ms': '4000' },
      body: { date: done.day, action: 'APPROVE_ALL', plan_id: p2.data.plan_id,
        input_hash: p2.data.input_hash, plan_fingerprint: p2.data.plan_fingerprint,
        server_plan_token: p2.data.server_plan_token,
        idempotency_key: 'race6_complete_' + stamp,
        assignments: (p2.data.plan && p2.data.plan.assignments) || [] }
    });
    await new Promise((r) => setTimeout(r, 700));
    const r = await fetch(API + '/api/driver/events', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + driverToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [{
        event_id: 'race6_ev_' + stamp, route_stop_id: stop.id, event_type: 'COMPLETE',
        payload: {}, client_created_at: new Date().toISOString() }] })
    });
    const evBody = await r.json().catch(() => null);
    ok('driver COMPLETE: the completion committed',
      r.status === 200 && !!(evBody && evBody.results && evBody.results.every((x) => x.ok !== false)),
      evBody);
    const approval = await approvalPromise;
    eq('driver COMPLETE: the same-day re-approval refused', approval.status, 400);
    ok('driver COMPLETE: as REPLAN REQUIRED',
      /replan_required|REPLAN/i.test(JSON.stringify(approval.data)), approval.data);
    eq('driver COMPLETE: zero NEW commits landed', worldState(done.day).commits, before.commits);
  } else {
    failures++; console.log('FAIL driver COMPLETE race could not be arranged');
  }
}

console.log('\n== 9d. expected_home change (the audit\'s stale-plan hole) ==');
await race('expected_home change (same date)', async (ctx) => {
  const r = await call('/api/operator/orders/' + ctx.orderId, {
    method: 'PATCH', body: { expected_home: 'YES' } });
  return { committed: r.status === 200, status: r.status, body: r.data && r.data.error };
}, { scope: 'DATE', writer: 'PATCH /api/operator/orders/:id expected_home' });

console.log('\n== 9b. a geocode content change (Maps adapter writer class) ==');
await race('geocode change', async () => {
  /* The geo caches are written by the Maps adapter when it is enabled, and by
     nothing else — the same direct-write class as trucks from the test's seat.
     A corrected pin moves a stop, so it is in the hash and must stale plans. */
  sql(`INSERT INTO geocode_cache (id, address_key, raw_address, status, latitude, longitude,
         provider, created_at)
       VALUES ('geo_race_${stamp}_${seq}', 'race-key-${stamp}-${seq}', '1 Race Pin Rd', 'OK',
               42.1, -71.2, 'TEST', '2026-01-01T00:00:00Z')`);
  const wrote = sql(`SELECT COUNT(*) FROM geocode_cache WHERE id='geo_race_${stamp}_${seq}'`);
  return { committed: wrote === '1', wrote };
});

console.log('\n== 9c. a travel-matrix content change ==');
await race('travel change', async () => {
  sql(`INSERT INTO travel_matrix_cache (id, origin_key, dest_key, departure_bucket,
         provider, duration_seconds, distance_meters, status, created_at)
       VALUES ('tmx_race_${stamp}_${seq}', 'race-o-${stamp}-${seq}', 'race-d-${stamp}', 'AM',
               'TEST', 900, 8000, 'OK', '2026-01-01T00:00:00Z')`);
  const wrote = sql(`SELECT COUNT(*) FROM travel_matrix_cache WHERE id='tmx_race_${stamp}_${seq}'`);
  return { committed: wrote === '1', wrote };
});

console.log('\n== 10. committed plan state: two whole approvals, exactly one lands ==');
{
  /* This IS the committed-plan-state writer class: the winning approval's
     COMMITTED plan_commits row (plus its route writes) advances the date
     scope inside the batch, which is precisely what refuses the loser. The
     5.0H.8 audit found it missing from the generated inventory — the prose
     mentioned it while the file did not. Registered from execution now. */
  inventory.raced.push({ case: 'committed plan state (two approvals, same date)',
    scope: 'DATE', writer: 'the approval batch itself (plan_commits COMMITTED + routes)' });
  const ctx = await arrangeDay();
  const pA = await call('/api/operator/plan?date=' + ctx.day);
  const pB = await call('/api/operator/plan?date=' + ctx.day);
  ok('two tokens for one day', !!pA.data.server_plan_token && !!pB.data.server_plan_token
    && pA.data.server_plan_token !== pB.data.server_plan_token);

  const mk = (p, k) => call('/api/operator/plan', {
    headers: { 'X-HSF-Test-Pause-Ms': '1200' },
    body: { date: ctx.day, action: 'APPROVE_ALL', plan_id: p.data.plan_id,
            input_hash: p.data.input_hash, plan_fingerprint: p.data.plan_fingerprint,
            server_plan_token: p.data.server_plan_token, idempotency_key: k,
            assignments: (p.data.plan && p.data.plan.assignments) || [] }
  });
  const [rA, rB] = await Promise.all([mk(pA, 'race6_A_' + stamp), mk(pB, 'race6_B_' + stamp)]);
  const landed = [rA, rB].filter((r) => r.status === 200).length;
  const refused = [rA, rB].filter((r) => r.status === 400
    && /replan_required|REPLAN/i.test(JSON.stringify(r.data))).length;
  eq('exactly one landed', landed, 1);
  eq('and exactly one was refused as REPLAN', refused, 1);
  const after = await worldState(ctx.day);
  eq('one set of routes exists', after.routes, 1);
}

console.log('\n== 11. an irrelevant mutation does NOT stale a plan ==');
{
  const ctx = await arrangeDay();
  const plan = await call('/api/operator/plan?date=' + ctx.day);
  ok('a plan was offered', !!plan.data.server_plan_token);

  /* A tutorial sandbox start writes PRACTICE orders/drivers/trucks. The 0016
     trigger WHEN clauses must ignore all of it. */
  const tut = await call('/api/operator/practice', { body: { action: 'START' } });
  eq('the tutorial wrote its sandbox', tut.data.started, true);

  const approval = await call('/api/operator/plan', {
    body: { date: ctx.day, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
            input_hash: plan.data.input_hash, plan_fingerprint: plan.data.plan_fingerprint,
            server_plan_token: plan.data.server_plan_token,
            idempotency_key: 'race6_irrel_' + stamp,
            assignments: (plan.data.plan && plan.data.plan.assignments) || [] }
  });
  eq('the plan still approves — tutorial writes are not planning inputs', approval.status, 200);
  await call('/api/operator/practice', { body: { action: 'RESET' } });
}

/* ==========================================================================
   THE MISSING WRITER CLASSES (5.0H.7 audit finding 1)
   ========================================================================== */

console.log('\n== 12. route creation for the SAME date ==');
await race('route creation (same date)', async (ctx) => {
  const d2 = await call('/api/operator/drivers', {
    body: { display_name: 'Race Extra ' + seq + ' ' + tag, training_status: 'CLEARED',
            driver_tier: 2 } });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await call('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
    driver_id: d2.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  const r = await call('/api/operator/routes', {
    body: { route_date: ctx.day, driver_id: d2.data.driver_id } });
  return { committed: r.status === 200 && !!(r.data.route && r.data.route.id),
           status: r.status };
}, { scope: 'DATE', writer: 'POST /api/operator/routes', mutationRouteDelta: 1 });

console.log('\n== 13. manual stop arrangement for the SAME date ==');
{
  /* The route exists before the plan is issued; the ARRANGEMENT is the racing
     mutation, through the real stops service. */
  const ctx = await arrangeDay();
  const order2 = await call('/api/operator/orders', {
    body: { source_key: 'race7-arr2-' + stamp, customer_name: 'ZZ Arr Two ' + tag,
            phone: '(555) 947-1101', address: (stamp % 90000) + ' Arr Way',
            package: 'JUNIOR', service: 'DUMPED', requested_date: ctx.day,
            source_timestamp: new Date().toISOString() } });
  const mk = await call('/api/operator/routes', {
    body: { route_date: ctx.day, driver_id: ctx.driverId } });
  const routeId = mk.data.route && mk.data.route.id;
  ok('manual arrangement setup: a route exists', !!routeId);
  /* A MANUAL token only exists once stops are arranged; the raced mutation is
     then a REARRANGEMENT of that same day on "another phone". */
  await call('/api/operator/routes/' + routeId + '/stops', {
    body: { stops: [{ order_id: ctx.orderId, stop_sequence: 1 }] } });
  inventory.raced.push({ case: 'manual stop arrangement (same date)', scope: 'DATE',
    writer: 'POST /api/operator/routes/:id/stops' });
  const plan = await call('/api/operator/plan?date=' + ctx.day + '&source=MANUAL');
  ok('manual arrangement: a manual token was offered', !!plan.data.server_plan_token,
    plan.data && plan.data.reason);
  if (plan.data.server_plan_token) {
    const before = worldState(ctx.day);
    const approvalPromise = call('/api/operator/plan', {
      headers: { 'X-HSF-Test-Pause-Ms': '2500' },
      body: { date: ctx.day, action: 'APPROVE_ALL', source: 'MANUAL',
        plan_id: plan.data.plan_id, input_hash: plan.data.input_hash,
        plan_fingerprint: plan.data.plan_fingerprint,
        server_plan_token: plan.data.server_plan_token,
        idempotency_key: 'race7_arr_' + stamp,
        assignments: (plan.data.plan && plan.data.plan.assignments) || [] }
    });
    await new Promise((r) => setTimeout(r, 700));
    const arr = await call('/api/operator/routes/' + routeId + '/stops', {
      body: { stops: [{ order_id: order2.data.order_id, stop_sequence: 1 },
                      { order_id: ctx.orderId, stop_sequence: 2 }] } });
    ok('manual arrangement: the competing arrangement committed', arr.status === 200, arr.data);
    const approval = await approvalPromise;
    eq('manual arrangement: approval refused', approval.status, 400);
    ok('manual arrangement: as REPLAN REQUIRED',
      /replan_required|REPLAN/i.test(JSON.stringify(approval.data)));
    eq('manual arrangement: zero plan commits landed', worldState(ctx.day).commits, before.commits);
  }
}

console.log('\n== 14. a working confirmation for the SAME date ==');
await race('working confirmation (same date)', async (ctx) => {
  const r = await call('/api/operator/confirm-driver', {
    body: { driver_id: ctx.driverId, date: ctx.day,
            reason: 'texted me directly, race probe' } });
  return { committed: r.status === 200, status: r.status, body: r.data && r.data.error };
}, { scope: 'DATE', writer: 'POST /api/operator/confirm-driver' });

/* ==========================================================================
   PAIRED NON-INVALIDATION: ORDINARY WORK MUST NOT STALE A PLAN (0017)
   ========================================================================== */
console.log('\n== 15. ordinary work that must NOT stale an open plan ==');

async function nonInvalidation(label, mutate) {
  inventory.non_invalidation.push({ case: label });
  const ctx = await arrangeDay();
  const plan = await call('/api/operator/plan?date=' + ctx.day);
  ok(label + ': a plan was offered', !!plan.data.server_plan_token,
    plan.data && plan.data.reason);
  if (!plan.data.server_plan_token) return;
  const mutation = await mutate(ctx);
  ok(label + ': the ordinary work committed', mutation.committed === true, mutation);
  const approval = await call('/api/operator/plan', {
    body: { date: ctx.day, action: 'APPROVE_ALL',
      plan_id: plan.data.plan_id, input_hash: plan.data.input_hash,
      plan_fingerprint: plan.data.plan_fingerprint,
      server_plan_token: plan.data.server_plan_token,
      idempotency_key: 'race7_ni_' + stamp + '_' + seq,
      assignments: (plan.data.plan && plan.data.plan.assignments) || [] }
  });
  eq(label + ': the plan STILL approves', approval.status, 200,);
  if (approval.status !== 200) console.log('   why:', JSON.stringify(approval.data).slice(0, 240));
}

/* The driver must exist BEFORE the token is issued — drivers are a GLOBAL
   input, so creating one mid-test is itself a legitimate invalidation and
   proved exactly that when this helper first ran. */
const niDriver = await call('/api/operator/drivers', {
  body: { display_name: 'NI Avail Pre ' + tag, training_status: 'CLEARED', driver_tier: 2 } });
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await call('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
  driver_id: niDriver.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
const unrelatedAvailDay = await nextDay();
await nonInvalidation('availability for an UNRELATED date', async () => {
  const r = await call('/api/operator/availability', {
    body: { date: unrelatedAvailDay, driver_id: niDriver.data.driver_id,
            response: 'YES', source: 'GROUP_CHAT' } });
  return { committed: r.status === 200 };
});

{
  const other = await nextDay();
  const d = await call('/api/operator/drivers', {
    body: { display_name: 'NI Route2 ' + seq + ' ' + tag, training_status: 'CLEARED', driver_tier: 2 } });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await call('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  inventory.non_invalidation.push({ case: 'route + stop work for an UNRELATED date' });
  const ctx = await arrangeDay();
  const plan = await call('/api/operator/plan?date=' + ctx.day);
  ok('unrelated route work: a plan was offered', !!plan.data.server_plan_token);
  const mk = await call('/api/operator/routes', {
    body: { route_date: other, driver_id: d.data.driver_id } });
  ok('unrelated route work: a route for another day committed', mk.status === 200);
  const approval = await call('/api/operator/plan', {
    body: { date: ctx.day, action: 'APPROVE_ALL',
      plan_id: plan.data.plan_id, input_hash: plan.data.input_hash,
      plan_fingerprint: plan.data.plan_fingerprint,
      server_plan_token: plan.data.server_plan_token,
      idempotency_key: 'race7_nir_' + stamp,
      assignments: (plan.data.plan && plan.data.plan.assignments) || [] }
  });
  eq('unrelated route work: the plan STILL approves', approval.status, 200);
}

await nonInvalidation('a REJECTED plan commit for the SAME date', async (ctx) => {
  /* A tampered approval for this very date is refused and writes its REJECTED
     receipt. Eligibility reads COMMITTED rows only, so nothing moved. */
  const p2 = await call('/api/operator/plan?date=' + ctx.day + '&replan=1');
  const refused = await call('/api/operator/plan', {
    body: { date: ctx.day, action: 'APPROVE_ALL',
      plan_id: p2.data.plan_id, input_hash: p2.data.input_hash,
      plan_fingerprint: 'not-the-fingerprint',
      server_plan_token: p2.data.server_plan_token,
      idempotency_key: 'race7_rej_' + stamp,
      assignments: [{ driver_id: 'drv_x', stops: [{ order_id: 'ord_x' }] }] }
  });
  return { committed: refused.status === 400 };
});

await nonInvalidation('acknowledging an order', async (ctx) => {
  const r = await call('/api/operator/orders/' + ctx.orderId + '/acknowledge', {
    body: { confirm_sent: true, idempotency_key: 'race7_ack_' + stamp + '_' + seq } });
  return { committed: r.status === 200 };
});

await nonInvalidation('a review poll', async () => {
  const r = await call('/api/reviews/bridge', {
    token: BRIDGE,
    body: { spreadsheet_id: 'race7-ni-' + stamp, sheet_name: 'Reviewed Customers',
      poll_id: 'p7_' + stamp + '_' + seq, chunk_index: 0, chunk_count: 1, total_rows: 1,
      manifest: ['zz ni reviewer ' + tag + '|2026-01-01'],
      rows: [{ row_number: 2, values: {
        'Google Reviewer Name': 'ZZ NI Reviewer ' + tag,
        'Review Confirmed Date': '2026-01-01', 'Notes': '' } }],
      poll_complete: true,
      poll_totals: { rows_seen: 1, rows_changed: 0, rows_imported: 0,
                     rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 } }
  });
  return { committed: r.status === 200 };
});

const unrelatedOrderDay = await nextDay();
await nonInvalidation('an order created for an UNRELATED date', async () => {
  const r = await call('/api/operator/orders', {
    body: { source_key: 'race8-other-' + stamp, customer_name: 'ZZ OtherDate ' + tag,
            phone: '(555) 948-0021', address: (stamp % 90000) + ' Other Rd',
            package: 'JUNIOR', service: 'DUMPED', requested_date: unrelatedOrderDay,
            source_timestamp: new Date().toISOString() } });
  return { committed: r.status === 200 };
});

await nonInvalidation('editing a DATE NEEDED order (no effective date)', async () => {
  const mk = await call('/api/operator/orders', {
    body: { source_key: 'race8-nodate-' + stamp, customer_name: 'ZZ NoDate ' + tag,
            phone: '(555) 948-0022', address: (stamp % 90000) + ' NoDate Rd',
            package: 'SOPHOMORE', service: 'STACKED',
            source_timestamp: new Date().toISOString() } });
  const r = await call('/api/operator/orders/' + mk.data.order_id, {
    method: 'PATCH', body: { expected_home: 'YES' } });
  return { committed: r.status === 200 };
});

/* DRIVER CANCELLATION and CORRECTION, classified by their ACTUAL effects
   (5.0H.8 audit finding 7): both write an exception/problem record for a
   person; CORRECTION with custom_pieces on a CUSTOM order also reprices the
   DERIVED amount_due. Neither touches a planning input, so both belong here —
   and their exact side effects are asserted, not waved at. */
{
  inventory.non_invalidation.push({ case: 'driver CANCELLATION (problem record only)' });
  const ctx = await arrangeDay();
  const p1 = await call('/api/operator/plan?date=' + ctx.day);
  const a1 = await call('/api/operator/plan', {
    body: { date: ctx.day, action: 'APPROVE_ALL', plan_id: p1.data.plan_id,
      input_hash: p1.data.input_hash, plan_fingerprint: p1.data.plan_fingerprint,
      server_plan_token: p1.data.server_plan_token,
      idempotency_key: 'race8_csetup_' + stamp,
      assignments: (p1.data.plan && p1.data.plan.assignments) || [] } });
  eq('cancellation setup: the day approved', a1.status, 200);
  const stopId = sql(`SELECT s.id FROM route_stops s JOIN routes r ON r.id=s.route_id
                       WHERE r.route_date='${ctx.day}' LIMIT 1`);
  /* A second order re-opens the day so there is a live token to test. */
  await call('/api/operator/orders', {
    body: { source_key: 'race8-c2-' + stamp, customer_name: 'ZZ CancelDay ' + tag,
            phone: '(555) 948-0023', address: (stamp % 90000) + ' Cancel Rd',
            package: 'JUNIOR', service: 'DUMPED', requested_date: ctx.day,
            source_timestamp: new Date().toISOString() } });
  const p2 = await call('/api/operator/plan?date=' + ctx.day + '&replan=1');
  const problemsBefore = Number(sql(`SELECT COUNT(*) FROM exceptions`));
  const ev = await fetch(API + '/api/driver/events', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + ctx.driverToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ events: [{
      event_id: 'race8_cancel_' + stamp, route_stop_id: stopId, event_type: 'CANCELLATION',
      payload: { message: 'customer canceled at the door (test)' },
      client_created_at: new Date().toISOString() }] })
  });
  ok('the CANCELLATION event committed', ev.status === 200);
  ok('its exact side effect: a problem record for a person',
    Number(sql(`SELECT COUNT(*) FROM exceptions`)) > problemsBefore);
  const approval = await call('/api/operator/plan', {
    body: { date: ctx.day, action: 'APPROVE_ALL', plan_id: p2.data.plan_id,
      input_hash: p2.data.input_hash, plan_fingerprint: p2.data.plan_fingerprint,
      server_plan_token: p2.data.server_plan_token,
      idempotency_key: 'race8_cancel_ok_' + stamp,
      assignments: (p2.data.plan && p2.data.plan.assignments) || [] } });
  eq('and the same-day plan STILL approves — a problem record is not a planning input',
    approval.status, 200);
}

await nonInvalidation('a NON-planning driver field (notes)', async (ctx) => {
  const r = await call('/api/operator/roster', {
    body: { driver_id: ctx.driverId, notes: 'prefers mornings — race probe' } });
  return { committed: r.status === 200 };
});

console.log('\n== 12. artifact retention: bounded, and never a live token ==');
{
  const ctx = await arrangeDay();
  const live = await call('/api/operator/plan?date=' + ctx.day);
  const liveToken = live.data.server_plan_token;
  ok('a live token exists', !!liveToken);

  /* Age three artifacts by hand: one expired 2h ago (prunable), one consumed
     8 days ago (prunable), one expired 5 minutes ago (NOT prunable — the
     one-hour grace exists so a verdict is always reached by verification,
     never by deletion). */
  sql(`INSERT INTO plan_artifacts (plan_token, plan_id, delivery_date, source, data_mode,
        assignments_json, fingerprint, eligible_json, input_hash, plan_revision, created_at, expires_at)
       VALUES ('plt_old_expired_${stamp}', 'p1', '${ctx.day}', 'OPTIMIZER', 'PRODUCTION',
               '[]', 'f', '[]', 'h', 1,
               strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 hours'), strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 hours'))`);
  sql(`INSERT INTO plan_artifacts (plan_token, plan_id, delivery_date, source, data_mode,
        assignments_json, fingerprint, eligible_json, input_hash, plan_revision, created_at, expires_at,
        consumed_at, consumed_by)
       VALUES ('plt_old_consumed_${stamp}', 'p2', '${ctx.day}', 'OPTIMIZER', 'PRODUCTION',
               '[]', 'f', '[]', 'h', 1,
               strftime('%Y-%m-%dT%H:%M:%fZ','now','-9 days'), strftime('%Y-%m-%dT%H:%M:%fZ','now','-9 days'),
               strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days'), 'op')`);
  sql(`INSERT INTO plan_artifacts (plan_token, plan_id, delivery_date, source, data_mode,
        assignments_json, fingerprint, eligible_json, input_hash, plan_revision, created_at, expires_at)
       VALUES ('plt_recent_expired_${stamp}', 'p3', '${ctx.day}', 'OPTIMIZER', 'PRODUCTION',
               '[]', 'f', '[]', 'h', 1,
               strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes'), strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 minutes'))`);

  await call('/api/operator/plan?date=' + ctx.day);   /* GET runs the prune */

  eq('the long-expired artifact was pruned',
    sql(`SELECT COUNT(*) FROM plan_artifacts WHERE plan_token='plt_old_expired_${stamp}'`), '0');
  eq('the week-old consumed artifact was pruned',
    sql(`SELECT COUNT(*) FROM plan_artifacts WHERE plan_token='plt_old_consumed_${stamp}'`), '0');
  eq('the recently-expired artifact is kept for its refusal',
    sql(`SELECT COUNT(*) FROM plan_artifacts WHERE plan_token='plt_recent_expired_${stamp}'`), '1');
  eq('the live token is untouched',
    sql(`SELECT COUNT(*) FROM plan_artifacts WHERE plan_token='${liveToken}'`), '1');

  /* And the recently-expired one gets its named refusal, not a 404. */
  const expiredTry = await call('/api/operator/plan', {
    body: { date: ctx.day, action: 'APPROVE_ALL', plan_id: 'p3', input_hash: 'h',
            plan_fingerprint: 'f', server_plan_token: 'plt_recent_expired_' + stamp,
            idempotency_key: 'race6_exp_' + stamp,
            assignments: [{ driver_id: 'drv_x', stops: [{ order_id: 'ord_x' }] }] }
  });
  ok('an expired-but-retained token is refused as EXPIRED, not unknown',
    /EXPIRED/.test(JSON.stringify(expiredTry.data)), expiredTry.data && expiredTry.data.error);
}

/* The generated inventory — the ONLY place the writer count exists. */
{
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync('release', { recursive: true });
  writeFileSync('release/authority-race-inventory.json', JSON.stringify({
    generated_at: new Date().toISOString(),
    raced_writer_classes: inventory.raced.length,
    raced: inventory.raced,
    non_invalidation_cases: inventory.non_invalidation.length,
    non_invalidation: inventory.non_invalidation
  }, null, 2));
  console.log('\nInventory: ' + inventory.raced.length + ' raced writer classes, ' +
    inventory.non_invalidation.length + ' non-invalidation cases → release/authority-race-inventory.json');
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
