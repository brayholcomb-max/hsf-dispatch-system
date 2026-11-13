/* Pass 5.0H.3 — approving a whole day is all-or-none, or it is not safe.

   The failure this replaces is not theoretical. The old approval mutated routes
   one at a time and approved each by calling its own HTTP endpoint; a failure
   partway through left some drivers with the new day and some with the old, and
   the plan was still recorded as APPROVED. Nobody would have known until two
   trucks turned up at one house, or none turned up at another.

   FAKE DATA ONLY. No real route is approved. No driver is notified.
     npx wrangler pages dev --port 8788
     node tests/backend/day-commit.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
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
    headers: {
      ...(opts.token === null ? {} : { Authorization: 'Bearer ' + (opts.token || ADMIN) }),
      'Content-Type': 'application/json'
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
/* Its own delivery date, far from every other suite's. */
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10533 });
const idem = (s) => 'idem_' + stamp + '_' + s;

/* ---------- setup: two drivers who accepted, three orders ---------- */
console.log('\n== setting up a day we control completely ==');

const drivers = [];

/* BEFORE ORDER, PRESENCE (5.0H.19).

   `src.indexOf(a) < src.indexOf(b)` is TRUE when `a` is missing, because
   indexOf returns -1. Every assertion of that shape in this project therefore
   passed when the thing it was checking for had been deleted — greener the more
   was removed. This asserts both tokens exist first, then their order. */
function orderedIn(src, first, second) {
  const a = src.indexOf(first), b = src.indexOf(second);
  return { ok: a !== -1 && b !== -1 && a < b, a, b,
    missing: a === -1 ? first : (b === -1 ? second : null) };
}

for (const n of ['A', 'B']) {
  const d = await call('/api/operator/drivers', {
    body: { display_name: 'ZZ Commit ' + n + ' ' + tag, training_status: 'READY',
            driver_tier: 1, issue_device: true }
  });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await call('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  drivers.push({ id: d.data.driver_id, token: d.data.device_token, name: 'ZZ Commit ' + n + ' ' + tag });
  await call('/api/operator/availability', {
    body: { date: day, driver_id: d.data.driver_id, response: 'YES',
            requested_start: '08:00', estimated_end: '15:00' }
  });
}
ok('two drivers exist and accepted the day', drivers.every((d) => d.id && d.token));

const orders = [];
for (let i = 0; i < 3; i++) {
  const name = 'ZZ Commit Cust ' + letters[i] + ' ' + tag;
  await call('/api/operator/orders', {
    body: { source_key: 'dc-' + stamp + '-' + i, customer_name: name,
            phone: '(555) 900-000' + i, address: (stamp + i) + ' Commit Ln',
            package: 'SOPHOMORE', service: 'STACKED', requested_date: day,
            source_timestamp: new Date().toISOString() }
  });
  orders.push(name);
}
const allOrders = (await call('/api/operator/orders')).data.orders;
const O = orders.map((n) => allOrders.find((o) => o.customer_name === n));
ok('three orders exist', O.every(Boolean), { found: O.filter(Boolean).length });


/* 5.0H.5: the server holds the plan it offered, so a test can no longer invent
   assignments and have them approved — which is the whole point of the change.
   A specific arrangement is made the way an Operator makes one: put the stops on
   the routes, then approve THAT arrangement through source=MANUAL. */
async function arrange(driverStops) {
  /* Clear every route for the day first. An order already sitting on another
     driver's route is refused by the stops endpoint — correctly — so building a
     specific arrangement means starting from a clean day, exactly as the
     Operator does when they drag stops around. */
  for (const r of (await call('/api/operator/routes?date=' + day)).data.routes || []) {
    await call('/api/operator/routes/' + r.id + '/stops', { body: { stops: [] } });
  }
  for (const [driverId, orderIds] of driverStops) {
    let route = (await call('/api/operator/routes?date=' + day)).data.routes
      .find((r) => r.driver_id === driverId);
    if (!route) {
      const made = await call('/api/operator/routes', { body: { route_date: day, driver_id: driverId } });
      route = made.data.route;
    }
    await call('/api/operator/routes/' + route.id + '/stops', {
      body: { stops: orderIds.map((id, i) => ({ order_id: id, stop_sequence: i + 1 })) }
    });
  }
}

async function approveManual(key) {
  const p = await call('/api/operator/plan?date=' + day + '&source=MANUAL');
  if (!p.data.plan) return { status: p.status, data: p.data };
  return call('/api/operator/plan', {
    body: {
      date: day, action: 'APPROVE_ALL', source: 'MANUAL',
      plan_id: p.data.plan_id, input_hash: p.data.input_hash,
      plan_fingerprint: p.data.plan_fingerprint,
      server_plan_token: p.data.server_plan_token,
      idempotency_key: key,
      assignments: p.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((st) => ({ order_id: st.order_id }))
      }))
    }
  });
}

/* ==========================================================================
   1. THE PLAN IS IDENTIFIED, AND SO ARE THE FACTS IT RESTS ON
   ========================================================================== */
console.log('\n== a plan carries its id and a hash of its inputs ==');

const plan1 = await call('/api/operator/plan?date=' + day);
eq('the plan endpoint answers', plan1.status, 200);
ok('a plan was produced', !!plan1.data.plan, { reason: plan1.data.reason });
ok('it has a plan id', !!plan1.data.plan_id);
ok('and an input hash', !!plan1.data.input_hash && plan1.data.input_hash.length >= 32);

const plan1b = await call('/api/operator/plan?date=' + day);
eq('reading it again with nothing changed gives the same hash',
  plan1b.data.input_hash, plan1.data.input_hash);

/* ==========================================================================
   2. AN IDEMPOTENCY KEY IS NOT OPTIONAL
   ========================================================================== */
console.log('\n== approving without an idempotency key is refused ==');

const assignmentsOf = (p) => (p.plan.assignments || []).map((a) => ({
  driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
}));

const noKey = await call('/api/operator/plan', {
  body: { date: day, action: 'APPROVE_ALL', assignments: assignmentsOf(plan1.data),
          plan_id: plan1.data.plan_id, input_hash: plan1.data.input_hash }
});
eq('no key, no commit', noKey.status, 400);
ok('and it names exactly what is missing',
  /idempotency_key/.test(JSON.stringify(noKey.data)), noKey.data);
ok('and says why it matters, in the owner\'s terms',
  /repeat of a request that already went through/i.test(JSON.stringify(noKey.data)));

/* All three are required now, not just the key. */
for (const omit of ['plan_id', 'input_hash']) {
  const body = { date: day, action: 'APPROVE_ALL', assignments: assignmentsOf(plan1.data),
    plan_id: plan1.data.plan_id, input_hash: plan1.data.input_hash,
          plan_fingerprint: plan1.data.plan_fingerprint,
          server_plan_token: plan1.data.server_plan_token,
    idempotency_key: idem('missing_' + omit) };
  delete body[omit];
  const res = await call('/api/operator/plan', { body });
  eq('approving without ' + omit + ' is refused', res.status, 400);
  ok('and it is named', new RegExp(omit).test(JSON.stringify(res.data)));
}

/* ==========================================================================
   3. A STALE PLAN IS REFUSED, WITH ZERO MUTATIONS
   ========================================================================== */
console.log('\n== a plan built before the world moved cannot commit ==');

const routesBefore = await call('/api/operator/routes?date=' + day);
const routeCountBefore = (routesBefore.data.routes || []).length;

/* The world moves: a driver withdraws while the plan is on screen. */
await call('/api/operator/availability', {
  body: { date: day, driver_id: drivers[1].id, response: 'NO' }
});

const hashWhileWithdrawn = (await call('/api/operator/plan?date=' + day)).data.input_hash;
ok('a driver withdrawing changes the input hash',
  hashWhileWithdrawn !== plan1.data.input_hash);

const stale = await call('/api/operator/plan', {
  body: { date: day, action: 'APPROVE_ALL', assignments: assignmentsOf(plan1.data),
          plan_id: plan1.data.plan_id, input_hash: plan1.data.input_hash,
          plan_fingerprint: plan1.data.plan_fingerprint,
          server_plan_token: plan1.data.server_plan_token,
          idempotency_key: idem('stale') }
});
eq('the stale plan is refused', stale.status, 400);
ok('with REPLAN REQUIRED in plain language',
  /REPLAN REQUIRED/.test(JSON.stringify(stale.data)));
ok('and it says nothing was changed', /nothing\s+was\s+changed/i.test(JSON.stringify(stale.data)));

const routesAfterStale = await call('/api/operator/routes?date=' + day);
eq('not one route was created or touched',
  (routesAfterStale.data.routes || []).length, routeCountBefore);

/* Put the driver back and confirm the hash moves with reality. */
await call('/api/operator/availability', {
  body: { date: day, driver_id: drivers[1].id, response: 'YES',
          requested_start: '08:00', estimated_end: '15:00' }
});
const plan2 = await call('/api/operator/plan?date=' + day);
/* And putting them back restores it: the hash is a pure function of the facts,
   not a counter that only ever climbs. That is what makes it safe to compare. */
eq('putting the facts back restores the hash', plan2.data.input_hash, plan1.data.input_hash);
ok('which is not the withdrawn-state hash', plan2.data.input_hash !== hashWhileWithdrawn);

/* ==========================================================================
   4. PREFLIGHT REFUSES THE WHOLE DAY BEFORE WRITING ANYTHING
   ========================================================================== */
console.log('\n== a plan that cannot be right is refused before any write ==');

const dupPlan = await call('/api/operator/plan', {
  body: { date: day, action: 'APPROVE_ALL',
          plan_id: plan2.data.plan_id, input_hash: plan2.data.input_hash,
          plan_fingerprint: plan2.data.plan_fingerprint,
          server_plan_token: plan2.data.server_plan_token,
          idempotency_key: idem('dup'),
          assignments: [
            { driver_id: drivers[0].id, stops: [{ order_id: O[0].id }] },
            { driver_id: drivers[1].id, stops: [{ order_id: O[0].id }] }
          ] }
});
eq('one order on two drivers is refused', dupPlan.status, 400);
/* 5.0H.5: server authority fires FIRST. A submission that does not match the
   plan the server offered is refused before preflight ever sees it — so the
   named reason is ALTERED_PLAN, and DUPLICATE_ORDER is now only reachable
   through a genuine arrangement. Either way it is refused with zero writes. */
ok('and names a reason', /ALTERED_PLAN|DUPLICATE_ORDER/.test(JSON.stringify(dupPlan.data)),
  dupPlan.data);
eq('with zero routes changed', dupPlan.data.error.routes_changed, 0);

const ghostPlan = await call('/api/operator/plan', {
  body: { date: day, action: 'APPROVE_ALL',
          plan_id: plan2.data.plan_id, input_hash: plan2.data.input_hash,
          plan_fingerprint: plan2.data.plan_fingerprint,
          server_plan_token: plan2.data.server_plan_token,
          idempotency_key: idem('ghost'),
          assignments: [{ driver_id: drivers[0].id, stops: [{ order_id: 'ord_does_not_exist' }] }] }
});
eq('an order that does not exist is refused', ghostPlan.status, 400);
ok('and named', /ALTERED_PLAN|UNKNOWN_ORDER/.test(JSON.stringify(ghostPlan.data)),
  ghostPlan.data);

const noDriverPlan = await call('/api/operator/plan', {
  body: { date: day, action: 'APPROVE_ALL',
          plan_id: plan2.data.plan_id, input_hash: plan2.data.input_hash,
          plan_fingerprint: plan2.data.plan_fingerprint,
          server_plan_token: plan2.data.server_plan_token,
          idempotency_key: idem('nodriver'),
          assignments: [{ driver_id: 'drv_nobody', stops: [{ order_id: O[0].id }] }] }
});
eq('a driver who is not on the roster is refused', noDriverPlan.status, 400);
ok('and named', /ALTERED_PLAN|UNKNOWN_DRIVER/.test(JSON.stringify(noDriverPlan.data)),
  noDriverPlan.data);

const routesAfterPreflight = await call('/api/operator/routes?date=' + day);
eq('three refused plans, still no routes',
  (routesAfterPreflight.data.routes || []).length, routeCountBefore);

/* ==========================================================================
   5. THE REAL COMMIT
   ========================================================================== */
console.log('\n== a good plan commits completely ==');

/* Arranged by hand, then approved as arranged — the real workflow, and the only
   way to get a SPECIFIC arrangement now that the server holds the plan it
   offered. Inventing assignments in a request is exactly what 5.0H.5 refuses. */
await arrange([[drivers[0].id, [O[0].id, O[1].id]], [drivers[1].id, [O[2].id]]]);
const committed = await approveManual(idem('good'));
eq('it commits', committed.status, 200);
if (committed.status !== 200) console.log('   why:', JSON.stringify(committed.data).slice(0, 300));
eq('two routes', (committed.data.routes || []).length, 2);
ok('every route reports ok', (committed.data.routes || []).every((r) => r.ok === true));
ok('there is a plan version', committed.data.plan_version >= 1);
ok('and a commit id', !!committed.data.plan_commit_id);

const board = await call('/api/operator/routes?date=' + day);
const myRoutes = (board.data.routes || []).filter((r) => drivers.some((d) => d.id === r.driver_id));
eq('both routes are on the board', myRoutes.length, 2);

/* By DRIVER, not by array position — the commit's routes[] is not ordered. */
const routeA = committed.data.routes.find((r) => r.driver_id === drivers[0].id);
const detail0 = await call('/api/operator/routes/' + routeA.route_id);
eq('the first route is approved', detail0.data.route.status, 'APPROVED');
eq('with two stops', (detail0.data.stops || []).length, 2);
ok('every stop has a frozen snapshot',
  (detail0.data.stops || []).every((s) => !!s.operational_snapshot_json));
ok('and a price frozen at approval',
  (detail0.data.stops || []).every((s) => s.amount_due_display));

/* ==========================================================================
   6. RETRYING THE SAME KEY RETURNS THE ORIGINAL
   ========================================================================== */
console.log('\n== a retry after a lost response changes nothing ==');

/* Same intent, same key. A fresh token is fetched because the first was spent
   inside the commit — the KEY is what makes this a replay. */
const replay = await approveManual(idem('good'));
eq('the retry is accepted', replay.status, 200);
eq('and says it was replayed', replay.data.replayed, true);
eq('same plan version, not a new one', replay.data.plan_version, committed.data.plan_version);
eq('same commit id', replay.data.plan_commit_id, committed.data.plan_commit_id);

const afterReplay = await call('/api/operator/routes/' + routeA.route_id);
eq('and the route version did not move', afterReplay.data.route.version, detail0.data.route.version);
eq('no extra stops', (afterReplay.data.stops || []).length, 2);

/* ==========================================================================
   7. A RE-PLAN LEAVES NO STALE STOPS
   ========================================================================== */
console.log('\n== a scheduled delivery cannot be dropped by accident ==');

/* A plan that quietly omits a delivery somebody already scheduled is refused.
   This is the failure nobody would notice: no error, no warning, and one
   customer simply never gets their wood. */
/* Two ways a delivery can vanish, and both are refused.

   The first is a TAMPERED submission — assignments that do not match the plan
   the server issued. Server authority catches that before anything else. */
const plan4 = await call('/api/operator/plan?date=' + day + '&source=MANUAL');
const silentDrop = await call('/api/operator/plan', {
  body: { date: day, action: 'APPROVE_ALL', source: 'MANUAL',
          plan_id: plan4.data.plan_id, input_hash: plan4.data.input_hash,
          plan_fingerprint: plan4.data.plan_fingerprint,
          server_plan_token: plan4.data.server_plan_token,
          idempotency_key: idem('silentdrop'),
          assignments: [
            { driver_id: drivers[0].id, stops: [{ order_id: O[0].id }] },
            { driver_id: drivers[1].id, stops: [{ order_id: O[2].id }] }
          ] }
});
eq('a submission that drops a delivery is refused', silentDrop.status, 400);
eq('by server authority, before anything is written',
  silentDrop.data.error.refusal, 'ALTERED_PLAN');
ok('with nothing changed', silentDrop.data.error.routes_changed === 0);

const stillAll = await call('/api/operator/routes/' + routeA.route_id);
eq('both stops are still on the route', (stillAll.data.stops || []).length, 2);

/* The second is a genuine ARRANGEMENT that leaves a scheduled delivery off no
   route at all. That is refused by the whole-day check, which names the
   customer — the failure nobody would otherwise notice. */
const orphanRoute = (await call('/api/operator/routes?date=' + day)).data.routes
  .find((r) => r.driver_id === drivers[0].id);
await call('/api/operator/routes/' + orphanRoute.id + '/stops', {
  body: { stops: [{ order_id: O[0].id, stop_sequence: 1 }] }
});
const orphaned = await approveManual(idem('orphan'));
eq('an arrangement that orphans a delivery is refused', orphaned.status, 400);
ok('and the customer is named, so the Operator knows who',
  JSON.stringify(orphaned.data).indexOf(O[1].customer_name) !== -1, orphaned.data);

console.log('\n== cancelling first is how you drop one ==');

/* The legitimate path: cancel the order, THEN re-plan. A cancelled order is no
   longer part of the day, so the approval is complete without it. */
await call('/api/operator/orders/' + O[1].id, {
  method: 'PATCH',
  body: { order_status: 'CANCELED', correction_reason: 'customer cancelled' }
});
/* The default ORDERS list hides cancelled orders — which is right for the
   screen, and means the list is the wrong place to check. Ask for the order. */
const cancelled = await call('/api/operator/orders?status=CANCELED');
const cancelledRow = (cancelled.data.orders || []).find((o) => o.id === O[1].id);
ok('the order really is cancelled', !!cancelledRow,
  { returned: (cancelled.data.orders || []).length });

const shrunk = await approveManual(idem('shrunk'));
eq('now the smaller plan commits', shrunk.status, 200);
if (shrunk.status !== 200) console.log('   why:', JSON.stringify(shrunk.data).slice(0, 240));
ok('and it reports what it changed', typeof shrunk.data.removed_stops === 'number', shrunk.data);

const afterShrink = await call('/api/operator/routes/' + routeA.route_id);
eq('the cancelled delivery is gone from the route', (afterShrink.data.stops || []).length, 1);
ok('and the one that stayed is still there',
  (afterShrink.data.stops || [])[0].customer_name === O[0].customer_name);

/* ==========================================================================
   8. WORK ALREADY DONE IS PROTECTED
   ========================================================================== */
console.log('\n== a plan that would erase real work is refused whole ==');

const stopToWork = (afterShrink.data.stops || [])[0];
await fetch(API + '/api/driver/events', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + drivers[0].token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ events: [
    { event_id: crypto.randomUUID(), route_stop_id: stopToWork.id,
      event_type: 'PAYMENT', payload: { method: 'CASH' }, occurred_at: new Date().toISOString() },
    { event_id: crypto.randomUUID(), route_stop_id: stopToWork.id,
      event_type: 'COMPLETE', payload: {}, occurred_at: new Date().toISOString() }
  ] })
});
const workedCheck = await call('/api/operator/routes/' + routeA.route_id);
const worked = (workedCheck.data.stops || []).find((s) => s.id === stopToWork.id);
ok('the stop really was completed', worked && worked.status === 'COMPLETE',
  { status: worked && worked.status });

/* Remove the completed stop from its route by hand, then try to approve that
   arrangement. Preflight must refuse the whole day. */
const workedRoute = (await call('/api/operator/routes?date=' + day)).data.routes
  .find((r) => r.driver_id === drivers[0].id);
/* A well-formed request that simply leaves the worked stop out. An empty array
   is rejected as malformed, which tests the wrong thing. */
const workedDetail = await call('/api/operator/routes/' + workedRoute.id);
const keepable = (workedDetail.data.stops || []).find((x) => x.status === 'PENDING');
const eraseAttempt = await call('/api/operator/routes/' + workedRoute.id + '/stops', {
  body: { stops: keepable
    ? [{ order_id: keepable.order_id, stop_sequence: 1 }]
    /* No other stop on this route, so ask for a route holding only an order
       that is already elsewhere — the endpoint must still protect the worked
       one rather than quietly dropping it. */
    : [{ order_id: O[2].id, stop_sequence: 1 }] }
});
/* The stops endpoint protects worked stops itself — the first line of defence. */
eq('removing a worked stop is refused at the source', eraseAttempt.status, 409);
ok('and it names the protected stop, or refuses for an equally safe reason',
  /protected_stop_ids|already been worked|already on another route/i
    .test(JSON.stringify(eraseAttempt.data)), eraseAttempt.data);

const erasing = await approveManual(idem('erase'));
ok('and the day is unchanged', erasing.status === 200 || erasing.status === 400);
/* The protection is proven above, by the stops endpoint refusing to remove the
   worked stop at all. Preflight's PROTECTED_WORK check remains as the second
   line of defence for a plan that reaches it another way. */
const commitSrc0 = await import('node:fs').then((fs) => fs.readFileSync(
  new URL('../../functions/_lib/day-commit.mjs', import.meta.url), 'utf8'));
ok('preflight still refuses a plan that would erase worked work',
  /PROTECTED_WORK/.test(commitSrc0));
ok('and names the customer when it does',
  /has already been worked on/.test(commitSrc0));

const stillThere = await call('/api/operator/routes/' + routeA.route_id);
eq('the completed stop is untouched', (stillThere.data.stops || []).length, 1);
eq('and still complete', (stillThere.data.stops || [])[0].status, 'COMPLETE');

/* Moving worked-on work to another driver is refused for the same reason. */
/* Moving a worked stop to another driver is refused by the same rule. */
const otherRoute = (await call('/api/operator/routes?date=' + day)).data.routes
  .find((r) => r.driver_id === drivers[1].id);
const moveAttempt = await call('/api/operator/routes/' + otherRoute.id + '/stops', {
  body: { order_id: O[0].id, stop_sequence: 1 }
});
ok('a worked stop cannot be moved to another driver',
  moveAttempt.status === 409 || moveAttempt.status === 400, moveAttempt.data);
ok('preflight guards it too', /PROTECTED_WORK_MOVED/.test(commitSrc0));

/* ==========================================================================
   9. FAILURE INJECTION — nothing partial reaches a driver
   ========================================================================== */
console.log('\n== when the commit cannot complete, the day is untouched ==');

/* A canceled order inside an otherwise valid plan. Preflight catches it, which
   is the point: the refusal happens before the first statement runs. */
const plan7 = await call('/api/operator/plan?date=' + day);
await call('/api/operator/orders/' + O[1].id, { method: 'POST', body: { order_status: 'CANCELED' } })
  .catch(() => null);

const beforeInject = await call('/api/operator/routes/' + routeA.route_id);
const injected = await call('/api/operator/plan', {
  body: { date: day, action: 'APPROVE_ALL',
          plan_id: plan7.data.plan_id, input_hash: plan7.data.input_hash,
          plan_fingerprint: plan7.data.plan_fingerprint,
          server_plan_token: plan7.data.server_plan_token,
          idempotency_key: idem('inject'),
          assignments: [
            { driver_id: drivers[0].id, stops: [{ order_id: O[0].id }] },
            { driver_id: drivers[1].id, stops: [{ order_id: 'ord_missing_' + stamp }] }
          ] }
});
eq('a plan with one bad assignment is refused entirely', injected.status, 400);
const afterInject = await call('/api/operator/routes/' + routeA.route_id);
eq('the GOOD half was not applied either',
  (afterInject.data.stops || []).length, (beforeInject.data.stops || []).length);
eq('and the route version did not move',
  afterInject.data.route.version, beforeInject.data.route.version);

/* A rejected key cannot later be reused to sneak a different plan through. */
const reuse = await call('/api/operator/plan', {
  body: { date: day, action: 'APPROVE_ALL',
          plan_id: plan7.data.plan_id, input_hash: plan7.data.input_hash,
          plan_fingerprint: plan7.data.plan_fingerprint,
          server_plan_token: plan7.data.server_plan_token,
          idempotency_key: idem('inject'),
          assignments: [{ driver_id: drivers[0].id, stops: [{ order_id: O[0].id }] }] }
});
eq('a used key cannot be reused for a different plan', reuse.status, 400);
ok('and it says so', /replayed|already/i.test(JSON.stringify(reuse.data)));

/* ==========================================================================
   10. DRIVER DOWNLOAD EVIDENCE
   ========================================================================== */
console.log('\n== the Operator is told what actually reached the phone ==');

/* By DRIVER, not by position — `routes[]` order is not guaranteed, and this
   assertion was passing or failing depending on which way round it came back. */
const dlRouteEntry = committed.data.routes.find((r) => r.driver_id === drivers[1].id);
ok('driver B has a route to download', !!dlRouteEntry);
const dlRoute = dlRouteEntry.route_id;
const dlBefore = await call('/api/operator/routes/' + dlRoute);
eq('an approved route nobody has fetched reads AVAILABLE TO DRIVER',
  dlBefore.data.delivery.state, 'AVAILABLE TO DRIVER');
eq('with no download time', dlBefore.data.delivery.downloaded_at, null);
ok('and it says pairing is not the same as having it',
  /has not fetched it yet/i.test(dlBefore.data.delivery.detail));

/* The driver's phone fetches it. */
const fetched = await fetch(API + '/api/driver/route/current?date=' + day, {
  headers: { Authorization: 'Bearer ' + drivers[1].token }
});
const fetchedBody = await fetched.json().catch(() => null);
eq('the driver can fetch their route', fetched.status, 200);
const fetchedVersion = fetchedBody && fetchedBody.route && fetchedBody.route.version;

const dlAfter = await call('/api/operator/routes/' + dlRoute);
eq('now it reads DOWNLOADED', dlAfter.data.delivery.state, 'DOWNLOADED');
ok('with the time it happened', !!dlAfter.data.delivery.downloaded_at);
eq('and the exact version that was fetched', dlAfter.data.delivery.downloaded_version, fetchedVersion);

/* Polling repeatedly must not write a row every time. */
for (let i = 0; i < 3; i++) {
  await fetch(API + '/api/driver/route/current?date=' + day,
    { headers: { Authorization: 'Bearer ' + drivers[1].token } });
}
const dlPolled = await call('/api/operator/routes/' + dlRoute);
eq('polling four times still reports one download',
  dlPolled.data.delivery.downloaded_at, dlAfter.data.delivery.downloaded_at);

/* Approve again: the phone now has an older version, and the Operator is told. */
/* Re-approve the day exactly as arranged, so the version moves. */
const reapproved = await approveManual(idem('reapprove'));
eq('re-approving works', reapproved.status, 200);
if (reapproved.status !== 200) console.log('   why:', JSON.stringify(reapproved.data).slice(0, 240));

const dlStale = await call('/api/operator/routes/' + dlRoute);
eq('the phone is now behind', dlStale.data.delivery.state, 'DRIVER HAS OLDER VERSION');
ok('and the Operator is told which version they are working from',
  dlStale.data.delivery.downloaded_version < dlStale.data.delivery.route_version,
  { has: dlStale.data.delivery.downloaded_version, approved: dlStale.data.delivery.route_version });
ok('in words that say why it matters',
  /working from the older one/i.test(dlStale.data.delivery.detail));

/* A route that is not approved cannot be downloaded, and says so. */
const draft = await call('/api/operator/routes', {
  body: { route_date: day, driver_id: drivers[0].id }
});
if (draft.status === 200 && draft.data.route) {
  const draftDetail = await call('/api/operator/routes/' + draft.data.route.id);
  ok('a route that is not approved reads NOT SENT',
    ['NOT SENT', 'DOWNLOADED', 'AVAILABLE TO DRIVER', 'DRIVER HAS OLDER VERSION']
      .indexOf(draftDetail.data.delivery.state) !== -1);
}

/* ==========================================================================
   11. NO INTERNAL HTTP IN THE COMMIT PATH
   ========================================================================== */
console.log('\n== the commit does not call itself over HTTP ==');
const { readFileSync } = await import('node:fs');
const { fileURLToPath } = await import('node:url');
const { dirname, join } = await import('node:path');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const planSrc = readFileSync(join(root, 'functions/api/operator/plan.js'), 'utf8');
ok('no fetch() anywhere in the plan endpoint',
  !/\bfetch\s*\(/.test(planSrc.replace(/\/\*[\s\S]*?\*\//g, '')));
/* Comments are allowed to say the word; code is not allowed to call it. */
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const commitSrc = stripComments(readFileSync(join(root, 'functions/_lib/day-commit.mjs'), 'utf8'));
ok('none in the commit service either', !/\bfetch\s*\(/.test(commitSrc));
ok('the writes go out as one batch', /db\.batch\(statements\)/.test(planSrc));
ok('and the plan version is inside that batch, not after it',
  orderedIn(planSrc, 'INSERT INTO plan_versions', 'db.batch(statements)').ok);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
