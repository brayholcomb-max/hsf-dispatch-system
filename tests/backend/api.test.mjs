/* End-to-end API tests against a locally running `wrangler pages dev` with a
   LOCAL D1 database. FAKE DATA ONLY.

   Start the server first (see LOCAL_BACKEND_TESTING.md):
     npx wrangler pages dev --port 8788
   Then:
     node tests/backend/api.test.mjs

   Proves the whole point of Pass 5.0A: an operator can import an order, assign
   it to a driver at a position, approve the route, and that exact driver's
   phone receives it — with no manual Add Stop, and with another driver denied. */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://localhost:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else console.log('PASS ' + label);
}
function eq(label, actual, expected) { ok(label + '  got=' + JSON.stringify(actual), actual === expected, { expected }); }

async function req(path, { method = 'GET', body, token, raw = false } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => null);
  return raw ? { res, data } : { status: res.status, data };
}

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

const uniq = (s) => s + '-' + stamp;

console.log('== health / configuration ==');
{
  const { status, data } = await req('/api/health');
  eq('health responds', status, 200);
  eq('D1 is bound', data.d1_bound, true);
  eq('schema is migrated', data.schema_ready, true);
  eq('operator token is configured', data.operator_token_configured, true);
}

console.log('\n== operator authentication is required ==');
{
  const noToken = await req('/api/operator/orders');
  eq('no token → 401', noToken.status, 401);
  const badToken = await req('/api/operator/orders', { token: 'not-the-token' });
  eq('wrong token → 401', badToken.status, 401);
  const good = await req('/api/operator/orders', { token: OP });
  eq('correct token → 200', good.status, 200);

  const write = await req('/api/operator/orders', {
    method: 'POST', token: 'nope',
    body: { customer_name: 'Should Not Exist', phone: '5550009999' }
  });
  eq('unauthenticated write → 401', write.status, 401);
}

console.log('\n== drivers + device tokens ==');
let driverA, driverB, tokenA, tokenB;
{
  const a = await req('/api/operator/drivers', {
    method: 'POST', token: OP,
    body: { display_name: uniq('Testdriver A'), phone: '(555) 010-9001', training_status: 'READY', driver_tier: 1, issue_device: true }
  });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await req('/api/operator/trucks', { method: 'POST', token: OP, body: {
    driver_id: a.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  eq('driver A created', a.status, 200);
  driverA = a.data.driver_id; tokenA = a.data.device_token;
  ok('device token returned once, opaque', typeof tokenA === 'string' && tokenA.startsWith('hsfd_'));

  const b = await req('/api/operator/drivers', {
    method: 'POST', token: OP,
    body: { display_name: uniq('Testdriver B'), issue_device: true }
  });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await req('/api/operator/trucks', { method: 'POST', token: OP, body: {
    driver_id: b.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  driverB = b.data.driver_id; tokenB = b.data.device_token;
  ok('driver B created with its own token', !!driverB && tokenB !== tokenA);
}

console.log('\n== duplicate-order canonicalization through the API ==');
let orderOne, orderTwo, orderThree;
{
  const payload = {
    source_type: 'WEBSITE', source_key: uniq('web-1'),
    customer_name: 'Fake Alpha', phone: '(555) 010-0001', address: uniq('100 Fake Ridge Ln'),
    package: 'SOPHOMORE', service: 'STACKED', expected_home: 'YES', review_status: 'ASK',
    time_window: 'MORNING', placement_access: 'Left of the garage',
    source_timestamp: new Date().toISOString()
  };
  const first = await req('/api/operator/orders', { method: 'POST', token: OP, body: payload });
  eq('first import → NEW', first.data.decision, 'NEW');
  orderOne = first.data.order_id;

  /* Same provider row again — must not import twice. */
  const same = await req('/api/operator/orders', { method: 'POST', token: OP, body: payload });
  eq('same source_key re-import → SOURCE_ALREADY_IMPORTED', same.data.decision, 'SOURCE_ALREADY_IMPORTED');
  eq('and points at the same canonical order', same.data.order_id, orderOne);

  /* Customer submits the form again, different submission id, minutes later. */
  const resubmit = await req('/api/operator/orders', {
    method: 'POST', token: OP,
    body: { ...payload, source_key: uniq('web-1-again'), source_timestamp: new Date().toISOString() }
  });
  eq('resubmission → DUPLICATE', resubmit.data.decision, 'DUPLICATE');
  eq('duplicate attaches to the first order', resubmit.data.order_id, orderOne);

  /* A genuinely different customer. */
  const other = await req('/api/operator/orders', {
    method: 'POST', token: OP,
    body: {
      source_type: 'PHONE', customer_name: 'Fake Bravo', phone: '(555) 010-0002',
      address: uniq('200 Pretend Ct'), package: 'JUNIOR', service: 'DUMPED',
      expected_home: 'NO', review_status: 'ASK', placement_access: 'Gravel drive, gate unlocked',
      source_timestamp: new Date().toISOString()
    }
  });
  eq('different customer → NEW', other.data.decision, 'NEW');
  orderTwo = other.data.order_id;
  ok('two distinct canonical orders', orderOne !== orderTwo);

  const third = await req('/api/operator/orders', {
    method: 'POST', token: OP,
    body: {
      source_type: 'MANUAL', customer_name: 'Fake Chester', phone: '(555) 010-0003',
      address: uniq('300 Imaginary Trl'), package: 'FRESHMAN', service: 'STACKED',
      expected_home: 'YES', review_status: 'ALREADY', source_timestamp: new Date().toISOString()
    }
  });
  orderThree = third.data.order_id;

  const list = await req('/api/operator/orders?unassigned=1', { token: OP });
  ok('unassigned list includes the new orders',
    [orderOne, orderTwo, orderThree].every((id) => list.data.orders.some((o) => o.id === id)));
  const dup = list.data.orders.find((o) => o.id === orderOne);
  ok('the deduped order shows more than one source row', dup && dup.source_count >= 2, { source_count: dup && dup.source_count });
}

console.log('\n== operator assigns a route ==');
const routeDate = '2026-08-15';
let routeId, stopIds = [];
{
  const created = await req('/api/operator/routes', {
    method: 'POST', token: OP, body: { route_date: routeDate, driver_id: driverA }
  });
  eq('route created', created.status, 200);
  routeId = created.data.route.id;
  eq('starts as DRAFT', created.data.route.status, 'DRAFT');

  const again = await req('/api/operator/routes', {
    method: 'POST', token: OP, body: { route_date: routeDate, driver_id: driverA }
  });
  eq('creating the same route twice reuses it', again.data.created, false);
  eq('and returns the same id', again.data.route.id, routeId);

  const assigned = await req('/api/operator/routes/' + routeId + '/stops', {
    method: 'POST', token: OP,
    body: { stops: [{ order_id: orderTwo, stop_sequence: 1 }, { order_id: orderOne, stop_sequence: 2 }] }
  });
  eq('two stops assigned in sequence', assigned.data.applied.length, 2);

  /* Double-tap the same assignment: a move, never a duplicate stop. */
  const doubleTap = await req('/api/operator/routes/' + routeId + '/stops', {
    method: 'POST', token: OP, body: { order_id: orderOne, stop_sequence: 2 }
  });
  eq('re-assigning an order moves it instead of duplicating', doubleTap.data.applied[0].created, false);

  const detail = await req('/api/operator/routes/' + routeId, { token: OP });
  eq('route has exactly 2 stops', detail.data.stops.length, 2);
  eq('stop 1 is the order the operator put first', detail.data.stops[0].order_id, orderTwo);
  ok('absent-with-no-placement is NOT flagged when placement exists',
    !detail.data.stops.some((s) => s.flags.includes('ABSENT_NO_PLACEMENT')));
}

console.log('\n== the same order cannot go to two drivers ==');
{
  const routeB = await req('/api/operator/routes', {
    method: 'POST', token: OP, body: { route_date: routeDate, driver_id: driverB }
  });
  const clash = await req('/api/operator/routes/' + routeB.data.route.id + '/stops', {
    method: 'POST', token: OP, body: { order_id: orderOne, stop_sequence: 1 }
  });
  eq('assigning an already-assigned order → 409', clash.status, 409);
  eq('and names the conflicting route', clash.data.error.other_route_id, routeId);
}

console.log('\n== driver cannot see an unapproved route ==');
{
  const early = await req('/api/driver/route/current?date=' + routeDate, { token: tokenA });
  eq('DRAFT route is invisible to the driver → 404', early.status, 404);
  /* "NOT SENT YET" IS A DIFFERENT FACT FROM "NO ROUTE" (5.0H.81). On
     2026-09-12 the phone was told nothing existed while a draft sat on the
     Operator's screen all morning. Still a 404: nothing here may be acted on. */
  eq('  and the phone is told a route is being planned', early.data.error.draft_pending, true);
  eq('    for which day', early.data.error.draft_date, routeDate);
  /* Driver B has a draft on this day too; what matters is that the answer is
     a fact, never missing. */
  const other = await req('/api/driver/route/current?date=' + routeDate, { token: tokenB });
  ok('every 404 carries the fact as a boolean', typeof other.data.error.draft_pending === 'boolean',
     other.data.error);
}

console.log('\n== approve → the driver’s phone receives the route ==');
let driverStops = [];
{
  const approved = await approveArrangedDay(req, routeDate, OP);
  eq('approve succeeds', approved.status, 200);
  /* A fixed route date means re-runs reuse the same route, so the version is
     whatever this database has reached. What matters is that approving bumps
     it and that the driver receives THAT version — not a magic number. */
  ok('a version is issued', Number(approved.version) >= 1, { version: approved.version });
  var firstVersion = Number(approved.version);

  const mine = await req('/api/driver/route/current?date=' + routeDate, { token: tokenA });
  eq('driver A gets the route', mine.status, 200);
  eq('route version matches', mine.data.route.version, 1);
  eq('driver receives 2 stops', mine.data.stops.length, 2);
  driverStops = mine.data.stops;

  const s1 = driverStops[0];
  eq('stop 1 is in the operator’s order', s1.stop_sequence, 1);
  eq('customer name arrives (no retyping)', s1.snapshot.name, 'Fake Bravo');
  eq('package arrives', s1.snapshot.pkg, 'JUNIOR');
  eq('service arrives', s1.snapshot.service, 'DUMPED');
  eq('placement/access arrives', s1.snapshot.placement_access, 'Gravel drive, gate unlocked');
  eq('expected-home arrives', s1.snapshot.expected_home, 'NO');
  ok('snapshot is frozen at the approved version', s1.snapshot.route_version === 1);
}

console.log('\n== a driver only ever sees their own route ==');
{
  const notMine = await req('/api/driver/route/current?date=' + routeDate, { token: tokenB });
  eq('driver B has no approved route → 404', notMine.status, 404);

  const noToken = await req('/api/driver/route/current');
  eq('no device token → 401', noToken.status, 401);
  const badToken = await req('/api/driver/route/current', { token: 'hsfd_madeup' });
  eq('unknown device token → 401', badToken.status, 401);

  /* Driver B tries to post an event against driver A's stop. */
  const steal = await req('/api/driver/events', {
    method: 'POST', token: tokenB,
    body: { event_id: 'ev-steal-' + stamp, route_stop_id: driverStops[0].stop_id, event_type: 'COMPLETE' }
  });
  eq('cross-driver event is rejected', steal.data.results[0].code, 'NOT_YOURS');
  eq('and nothing is accepted', steal.data.accepted, 0);
}

console.log('\n== driver events are idempotent ==');
{
  const eventId = 'ev-complete-' + stamp;
  const payload = {
    event_id: eventId, route_stop_id: driverStops[0].stop_id, event_type: 'COMPLETE',
    client_created_at: new Date().toISOString(),
    payload: { pkg: 'JUNIOR', review: 'ASKED' }
  };
  const first = await req('/api/driver/events', { method: 'POST', token: tokenA, body: payload });
  eq('first post records', first.data.results[0].status, 'RECORDED');

  const retry = await req('/api/driver/events', { method: 'POST', token: tokenA, body: payload });
  eq('retry is accepted but ignored', retry.data.results[0].status, 'DUPLICATE_IGNORED');
  eq('retry still reports ok (safe to retry)', retry.data.results[0].ok, true);

  const third = await req('/api/driver/events', { method: 'POST', token: tokenA, body: payload });
  eq('third attempt also deduped', third.data.results[0].status, 'DUPLICATE_IGNORED');

  /* PAYMENT twice must not create two payment facts. */
  const payId = 'ev-pay-' + stamp;
  const payBody = {
    event_id: payId, route_stop_id: driverStops[0].stop_id, event_type: 'PAYMENT',
    payload: { method: 'VENMO', verified_amount_cents: null }
  };
  await req('/api/driver/events', { method: 'POST', token: tokenA, body: payBody });
  await req('/api/driver/events', { method: 'POST', token: tokenA, body: payBody });

  const detail = await req('/api/operator/routes/' + routeId, { token: OP });
  const stop = detail.data.stops.find((s) => s.id === driverStops[0].stop_id);
  eq('stop shows COMPLETE once', stop.status, 'COMPLETE');
  eq('payment method recorded', stop.payment_method, 'VENMO');
  eq('unverified electronic amount stays NULL', stop.verified_amount_cents, null);
  eq('and is FLAGGED for the operator, not counted', stop.reconciliation_status, 'FLAGGED');

  /* Batch flush including a duplicate and a new event. */
  const batch = await req('/api/driver/events', {
    method: 'POST', token: tokenA,
    body: {
      events: [
        payBody,
        { event_id: 'ev-exc-' + stamp, route_stop_id: driverStops[1].stop_id, event_type: 'EXCEPTION',
          payload: { severity: 'WARN', type: 'ACCESS', message: 'Gate locked (fake test)' } }
      ]
    }
  });
  eq('batch accepts both', batch.data.accepted, 2);
  const afterExc = await req('/api/operator/routes/' + routeId, { token: OP });
  const excStop = afterExc.data.stops.find((s) => s.id === driverStops[1].stop_id);
  eq('exception surfaces on the operator’s board', excStop.open_exceptions, 1);
  ok('and shows as a flag', excStop.flags.includes('OPEN_EXCEPTION'));
}

console.log('\n== route versioning: an edit needs a new approval ==');
{
  await req('/api/operator/routes/' + routeId + '/stops', {
    method: 'POST', token: OP, body: { order_id: orderThree, stop_sequence: 3 }
  });
  const stillV1 = await req('/api/driver/route/current?date=' + routeDate, { token: tokenA });
  eq('driver still sees the approved version until re-approval', stillV1.data.route.version, 1);
  eq('and still only the approved 2 stops carry snapshots',
    stillV1.data.stops.filter((s) => s.snapshot && s.snapshot.route_version === 1).length, 2);

  const reapproved = await approveArrangedDay(req, routeDate, OP);
  ok('re-approve bumps the version', reapproved.version > firstVersion,
    { before: firstVersion, after: reapproved.version });

  const v2 = await req('/api/driver/route/current?date=' + routeDate, { token: tokenA });
  eq('driver now sees version 2', v2.data.route.version, 2);
  eq('with 3 stops', v2.data.stops.length, 3);

  /* A worked stop cannot be removed by a "set the whole route" call. */
  const strip = await req('/api/operator/routes/' + routeId + '/stops', {
    method: 'POST', token: OP, body: { stops: [{ order_id: orderThree, stop_sequence: 1 }] }
  });
  eq('removing a worked stop is refused → 409', strip.status, 409);
  ok('and it says which stops it protected', (strip.data.error.protected_stop_ids || []).length >= 1);
}

console.log('\n' + (failures ? 'API FAILURES: ' + failures : 'ALL API TESTS PASS'));
process.exit(failures ? 1 : 0);
