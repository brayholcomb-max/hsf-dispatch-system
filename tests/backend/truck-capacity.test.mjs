/* Pass 5.0H.12 — one truck and capacity contract (Gate 1, finding B).

   The finding was an exact contradiction: a driver with no truck was reported
   BLOCKED by dayBlockers() and simultaneously given a capacity of 1 Junior by
   the optimizer, and approval never looked at either. This suite drives the
   five states — no truck, UNKNOWN, ESTIMATED, OBSERVED, and a correction — and
   asserts every consumer gives the SAME answer.

     npx wrangler pages dev --port 8788
     node tests/backend/truck-capacity.test.mjs */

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
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const drivers = (await call('/api/operator/drivers')).data.drivers || [];
const driver = drivers.filter((d) => d.active)[0];
if (!driver) { console.log('SKIP — no active driver in this database'); process.exit(0); }

const truckRow = async () => {
  const r = await call('/api/operator/trucks');
  return (r.data.drivers || []).filter((x) => x.driver_id === driver.id)[0] || null;
};

/* REVISED BY 5.0H.39. The rule these blocks protect has narrowed, and the
   narrowing matters more than it might read.

   The old rule was that dimensions may NEVER produce a capacity. It existed
   because the alternative then was a guess wearing a number — a bed length, a
   payload figure off a spec sheet, and suddenly the software "knew".

   Since rev 2 there is a calibrated physical Junior, so dimensions plus that
   constant is arithmetic rather than a guess, and it is labelled MODEL_ESTIMATE
   so nobody can mistake it for a measurement. That is what lets a driver who
   measures his own bed become plannable without a developer.

   What must STILL be true, and is what these blocks now assert:

     - a capacity NUMBER SENT BY A CALLER alongside UNKNOWN is discarded. That
       was always the real danger here and it has not changed.
     - a model never calls itself OBSERVED.
     - a truck with NO dimensions stays UNKNOWN and unplannable. Naming a truck
       is still not measuring it. */
console.log('== a number sent with UNKNOWN is still discarded ==');
{
  const saved = await call('/api/operator/trucks', { body: {
    driver_id: driver.id, truck_type: 'PICKUP', truck_size: 'ONE_TON',
    bed_length_in: 96, bed_width_in: 60, side_height_in: 20,
    stacking_method: 'STACKED', cover_method: 'TARP',
    /* A caller asking for UNKNOWN *and* a number: the number must not survive. */
    capacity_evidence: 'UNKNOWN', capacity_juniors: 7
  } });
  eq('a profile with UNKNOWN evidence saves', saved.status, 200);
  ok('the 7 that was sent is nowhere in the stored capacity',
    Number(saved.data.profile.capacity_juniors || 0) !== 7,
    saved.data.profile.capacity_juniors);
  eq('what is stored is a MODEL estimate, worked out from the bed',
    saved.data.profile.capacity_evidence, 'MODEL_ESTIMATE');
  ok('and never claims to have been observed',
    saved.data.profile.capacity_evidence !== 'OBSERVED');

  const row = await truckRow();
  eq('the Operator list shows the same evidence', row.evidence, 'MODEL_ESTIMATE');
  ok('and the truck can now be planned, which is the point of rev 2',
    row.ready === true, row);
}

console.log('\n== but naming a truck is still not measuring it ==');
{
  /* No dimensions at all. Nothing to compute from, so nothing is computed —
     the original rule, in the only place it still applies. */
  const bare = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Bare ' + Date.now(), phone: '(555) 222-3333',
    training_status: 'READY', driver_tier: 1 } });
  const bareId = bare.data && bare.data.driver_id;
  const saved = await call('/api/operator/trucks', { body: {
    driver_id: bareId, truck_type: 'PICKUP', truck_size: 'ONE_TON',
    stacking_method: 'STACKED', capacity_evidence: 'UNKNOWN', capacity_juniors: 9 } });
  eq('a truck with no dimensions saves', saved.status, 200);
  eq('and stays UNKNOWN', saved.data.profile.capacity_evidence, 'UNKNOWN');
  eq('with no capacity', saved.data.profile.capacity_juniors, null);
  eq('and refuses to be planned', saved.data.readiness.ready, false);
  ok('saying a size is not a measurement',
    /not a measurement|never used to work out|UNKNOWN/i.test(
      String(saved.data.profile.describes_note) + ' ' + String(saved.data.readiness.why)),
    saved.data.readiness.why);
}

console.log('\n== a big truck is not a capacity ==');
{
  /* ONE_TON, a full-size bed, stacked and tarped — every descriptive field
     filled in, and still UNKNOWN. This is the whole point of finding B. */
  const row = await truckRow();
  eq('the truck is fully described', row.profile.truck_size, 'ONE_TON');
  ok('with real dimensions on file', row.profile.bed_length_in === 96, row.profile.bed_length_in);
  /* ONE_TON is still not a capacity. The bed's MEASUREMENTS are, via the
     calibrated Junior — the size CLASS never was and still is not. */
  ok('and its capacity came from the measured bed, not from the word ONE_TON',
     Number(row.capacity_juniors) > 0, row.capacity_juniors);
  ok('labelled as a model', row.evidence === 'MODEL_ESTIMATE', row.evidence);
}

console.log('\n== evidence without a number, or without a note, is refused ==');
{
  const noNumber = await call('/api/operator/trucks', { body: {
    driver_id: driver.id, capacity_evidence: 'ESTIMATED', evidence_note: 'about a day'
  } });
  ok('ESTIMATED with no number is refused', noNumber.status >= 400, noNumber.status);
  const noNote = await call('/api/operator/trucks', { body: {
    driver_id: driver.id, capacity_evidence: 'OBSERVED', capacity_juniors: 3
  } });
  ok('OBSERVED with no note is refused', noNote.status >= 400, noNote.status);
  const row = await truckRow();
  ok('and neither refusal replaced the model estimate with a sent number',
     row.evidence === 'MODEL_ESTIMATE', row);
}

console.log('\n== ESTIMATED plans, and says it is weaker than measured ==');
{
  const saved = await call('/api/operator/trucks', { body: {
    driver_id: driver.id, truck_type: 'PICKUP', truck_size: 'ONE_TON',
    capacity_evidence: 'ESTIMATED', capacity_juniors: 2.5,
    evidence_note: 'Bray estimate: about two and a half Juniors stacked, never loaded full yet'
  } });
  eq('it saves', saved.status, 200);
  eq('with the number', saved.data.profile.capacity_juniors, 2.5);
  eq('and is usable', saved.data.readiness.ready, true);
  ok('the note is kept for inspection',
    /never loaded full yet/.test(saved.data.profile.evidence_note),
    saved.data.profile.evidence_note);
  ok('and the strength says confirm it on a real load',
    /Estimated/.test(saved.data.profile.strength) && /Confirm/i.test(saved.data.profile.strength),
    saved.data.profile.strength);
  ok('who entered it is recorded', !!saved.data.profile.entered_by, saved.data.profile);
}

console.log('\n== OBSERVED is stronger, and says so differently ==');
{
  const saved = await call('/api/operator/trucks', { body: {
    driver_id: driver.id, capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Loaded three Juniors on 9 Aug and had room to close the tailgate'
  } });
  eq('it saves', saved.status, 200);
  eq('with the observed number', saved.data.profile.capacity_juniors, 3);
  ok('and reads as measured, not estimated',
    /Measured/.test(saved.data.profile.strength) &&
    !/Confirm it on a real load/.test(saved.data.profile.strength),
    saved.data.profile.strength);
}

console.log('\n== going back to UNKNOWN clears the number ==');
{
  const saved = await call('/api/operator/trucks', { body: {
    driver_id: driver.id, capacity_evidence: 'UNKNOWN'
  } });
  eq('it saves', saved.status, 200);
  eq('and the previously observed number is gone', saved.data.profile.capacity_juniors, null);
  eq('readiness follows it back down', saved.data.readiness.ready, false);
}

console.log('\n== the planner and the blockers give ONE answer ==');
{
  /* Proved empty, not assumed (rc-opsint-2): a fixed +7 days is whatever else is on that day. */
  const [date] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10524 });

  /* Say YES for the day so availability is not the thing being tested. */
  await call('/api/operator/availability', { body: {
    date, driver_id: driver.id, response: 'YES' } });

  const withUnknown = await call('/api/operator/plan?date=' + date);
  const blockers = (withUnknown.data.eligibility.day_blockers || [])
    .filter((b) => b.driver_id === driver.id);
  const planned = withUnknown.data.plan
    ? (withUnknown.data.plan.assignments || []).filter((a) => a.driver_id === driver.id)
    : [];
  ok('an UNKNOWN driver is named in the day blockers', blockers.length >= 1,
    (withUnknown.data.eligibility.day_blockers || []).map((b) => b.kind));
  eq('and is NOT given work by the planner — no invented capacity', planned.length, 0);

  /* Now record evidence and confirm both sides move together. */
  await call('/api/operator/trucks', { body: {
    driver_id: driver.id, capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Three Juniors fit on 9 Aug' } });
  const after = await call('/api/operator/plan?date=' + date);
  const blockersAfter = (after.data.eligibility.day_blockers || [])
    .filter((b) => b.driver_id === driver.id);
  eq('recording evidence clears that driver\'s blocker', blockersAfter.length, 0);
  ok('and the input hash moved, so an old approval is stale',
    after.data.input_hash !== withUnknown.data.input_hash ||
    withUnknown.data.input_hash === undefined,
    { before: withUnknown.data.input_hash, after: after.data.input_hash });
}

console.log('\n== approval fails closed AT THE CAPACITY GATE, and mutates nothing ==');
{
  /* THE 5.0H.12 VERSION OF THIS BLOCK WAS A FALSE POSITIVE (finding B).

     It submitted `plan_id: 'made-up'`, `input_hash: 'made-up'`, no plan token
     and no real order, and asserted only `status >= 400`. The request was
     rejected at "missing plan_fingerprint" — several checks BEFORE the
     capacity gate — so the test passed without the capacity branch ever
     running. It would have passed with that branch deleted.

     This version earns the claim: a real order, a real OBSERVED truck, a real
     server-offered plan with every authority field the endpoint demands, and
     only THEN the truck is changed to UNKNOWN. */
  /* Proved empty, not assumed (rc-opsint-2): a fixed +11 days is whatever else is on that day. */
  const [date] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10525 });
  const stamp = Date.now();

  await call('/api/operator/availability', { body: {
    date, driver_id: driver.id, response: 'YES' } });
  await call('/api/operator/trucks', { body: {
    driver_id: driver.id, capacity_evidence: 'OBSERVED', capacity_juniors: 6,
    evidence_note: 'Six junior-equivalents observed for the approval proof' } });

  const order = await call('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'capgate-' + stamp,
    customer_name: 'ZZ Capacity Gate ' + stamp,
    phone: '(555) 424-' + String(stamp).slice(-4),
    address: '1 Capacity Gate Rd', service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  eq('a real order exists for the day', order.status, 200);

  const offered = await call('/api/operator/plan?date=' + date);
  ok('the server offers a real plan', !!offered.data.plan, offered.data.reason);

  if (offered.data.plan) {
    const submission = {
      date, action: 'APPROVE_ALL',
      plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token,
      input_hash: offered.data.input_hash,
      plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'capgate-' + stamp,
      /* The EXACT shape the server fingerprinted — `{driver_id, stops:[{order_id}]}`.
         An `order_ids` array is a different plan as far as the fingerprint is
         concerned, and would be refused as ALTERED_PLAN before ever reaching
         the capacity gate. Sending back precisely what was offered is the whole
         point of the fingerprint. */
      assignments: offered.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id,
        stops: a.stops.map((st) => ({ order_id: st.order_id }))
      }))
    };
    ok('the offer carries every authority field the endpoint demands',
      !!(submission.plan_id && submission.server_plan_token && submission.input_hash &&
         submission.plan_fingerprint), {
        plan_id: !!submission.plan_id, server_plan_token: !!submission.server_plan_token,
        input_hash: !!submission.input_hash, plan_fingerprint: !!submission.plan_fingerprint });

    const routesBefore = ((await call('/api/operator/routes?date=' + date)).data.routes || []).length;

    /* NOW take the evidence away — the exact race the gate exists for. */
    await call('/api/operator/trucks', { body: {
      driver_id: driver.id, capacity_evidence: 'UNKNOWN' } });

    const refused = await call('/api/operator/plan', { method: 'POST', body: submission });
    const err = refused.data.error || refused.data;

    ok('the approval is refused', refused.status >= 400, refused.status);
    eq('and the refusal is the CAPACITY gate, not an earlier check',
      err.refusal, 'CAPACITY_EVIDENCE_MISSING');
    ok('it names the driver', Array.isArray(err.not_ready) &&
      err.not_ready.some((n) => n.driver_id === driver.id), err.not_ready);
    ok('and says what is missing, why, who fixes it and one action',
      Array.isArray(err.not_ready) && err.not_ready.every(
        (n) => n.missing && n.what && n.action), err.not_ready);
    eq('nothing was sent', err.routes_changed, 0);

    const routesAfter = ((await call('/api/operator/routes?date=' + date)).data.routes || []).length;
    eq('no route was created', routesAfter, routesBefore);
    const approvedAfter = (((await call('/api/operator/routes?date=' + date)).data.routes) || [])
      .filter((r) => r.status === 'APPROVED').length;
    eq('and no route reached APPROVED', approvedAfter, 0);

    /* With the evidence back, the SAME submission is refused for the HONEST
       reason — the inputs moved — rather than quietly succeeding. */
    await call('/api/operator/trucks', { body: {
      driver_id: driver.id, capacity_evidence: 'OBSERVED', capacity_juniors: 6,
      evidence_note: 'Restored for the stale-plan half of the proof' } });
    /* A NEW idempotency key, so this tests the stale-plan gate on its own; the old key is re-sent
       just below (Q3: a refused key is checked again, never replayed). */
    const stale = await call('/api/operator/plan', { method: 'POST', body: {
      ...submission, idempotency_key: 'capgate-stale-' + stamp } });
    const staleErr = stale.data.error || stale.data;
    ok('with capacity restored, the stale plan is still refused',
      stale.status >= 400, stale.status);
    ok('and it is no longer the capacity refusal',
      staleErr.refusal !== 'CAPACITY_EVIDENCE_MISSING', staleErr.refusal);
    ok('and says REPLAN REQUIRED rather than approving an old plan',
      /REPLAN REQUIRED/i.test(String(staleErr.message || '')) ||
      staleErr.replan_required === true, staleErr.message || staleErr);
    eq('still nothing sent', staleErr.routes_changed, 0);

    /* And re-sending the FIRST refused key is still refused — a rejected approval never becomes an
       approval by being retried. Since Q3 (approve-send-truth-1, owner 10/3 item 7) a refused key is
       CHECKED AGAIN rather than replayed, so the answer is today's honest reason (the plan is stale),
       recorded under the next attempt of the key; it is never a replay of an older refusal. */
    const replay = await call('/api/operator/plan', { method: 'POST', body: submission });
    const replayErr = (replay.data && replay.data.error) || {};
    ok('re-sending the refused key is refused again, checked afresh (not replayed, not approved)',
      replay.status >= 400 && replayErr.replayed !== true &&
      (replayErr.refusal === 'STALE_PLAN' || replayErr.replan_required === true) &&
      replayErr.attempt_key === submission.idempotency_key + '~1' && replayErr.routes_changed === 0,
      replay.data);
  }
}

/* --------------------------------------------------------------------------
   SUGGEST PLAN AT SCALE (Gate 2). A busiest-Saturday shape: 20+ orders and 8
   drivers, every driver with real evidenced capacity, and the assertion that
   the plan comes back as LOAD / BARN RELOAD segments whose capacity adds up.
   -------------------------------------------------------------------------- */
console.log('\n== SUGGEST PLAN: 20 orders, 8 drivers ==');
{
  const stamp = Date.now();
  /* A DATE THIS RUN OWNS.

     This was a fixed +21 days, so every run of this suite landed on the same
     Saturday and met the PREVIOUS run's 22 orders still sitting there. The
     accounting assertion below then failed by exactly 22 — correctly, since the
     plan cannot assign 44 orders to 8 two-Junior trucks — and the failure was
     the fixture's, not the planner's. */
  /* And now proved empty (rc-opsint-2): `1500 + stamp % 600` kept this suite's own runs apart
     but could still land on another suite's day on the gate's shared database. */
  const [day] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10526 });

  /* Eight drivers, each with an OBSERVED capacity so nothing is blocked for a
     reason this case is not about. Small capacities on purpose: the point is
     to force barn reloads and see them reported. */
  const roster = [];
  for (let i = 0; i < 8; i++) {
    const made = await call('/api/operator/drivers', { body: {
      display_name: 'ZZ Scale Driver ' + i + ' ' + stamp,
      phone: '(555) 88' + i + '-' + String(stamp).slice(-4), role: 'DRIVER' } });
    const id = made.data && (made.data.driver_id || (made.data.driver && made.data.driver.id));
    if (!id) continue;
    roster.push(id);
    await call('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
    await call('/api/operator/trucks', { body: {
      driver_id: id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
      capacity_evidence: 'OBSERVED', capacity_juniors: 2,
      evidence_note: 'Two Juniors observed on a full load' } });
  }
  ok('eight drivers are set up with observed capacity', roster.length === 8, roster.length);

  /* 22 orders — more than the 20 the owner named as a busy Saturday. */
  let built = 0;
  for (let i = 0; i < 22; i++) {
    const r = await call('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'scale-' + stamp + '-' + i,
      customer_name: 'ZZ Scale Order ' + i + ' ' + stamp,
      phone: '(555) 77' + String(i).padStart(2, '0') + '-' + String(stamp).slice(-4),
      address: i + ' Scale Rd', service: 'STACKED', requested_date: day,
      source_timestamp: new Date().toISOString(),
      items: [{ package: i % 3 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }] } });
    if (r.status === 200) built += 1;
  }
  ok('22 orders exist for the day', built >= 20, built);

  const plan = await call('/api/operator/plan?date=' + day);
  const pl = plan.data.plan;
  ok('a plan comes back', !!pl, plan.data.reason);

  if (pl) {
    const assigned = new Set();
    let segmentStops = 0, reloads = 0, overCapacity = 0;
    for (const a of pl.assignments) {
      ok('  ' + a.driver_name + ' has load segments',
        Array.isArray(a.load_segments) && a.load_segments.length >= 1, a.load_segments);
      for (const seg of (a.load_segments || [])) {
        segmentStops += seg.stops;
        if (seg.is_reload) reloads += 1;
        if (seg.capacity_used > seg.capacity_juniors + 0.001) overCapacity += 1;
        /* Every segment says where it starts from, in the owner's words. */
        ok('  ' + a.driver_name + ' ' + seg.label + ' starts at ' + seg.starts_at,
          seg.starts_at === 'THE BARN' || seg.starts_at === 'BARN RELOAD', seg.starts_at);
      }
      for (const st of a.stops) assigned.add(st.order_id);
    }
    eq('no load exceeds the truck capacity it was planned against', overCapacity, 0);
    eq('every stop appears in exactly one load segment', segmentStops, pl.assignments
      .reduce((n, a) => n + a.stops.length, 0));
    ok('every assigned order appears exactly once',
      assigned.size === pl.assignments.reduce((n, a) => n + a.stops.length, 0),
      { unique: assigned.size });

    /* EVERY ELIGIBLE ORDER IS ACCOUNTED FOR (5.0H.13, finding C).

       The 5.0H.12 version checked uniqueness only among the stops the
       optimizer chose to return, and never looked at `unassigned`. It would
       have passed while the optimizer silently dropped six orders — the one
       failure mode that matters here, because a dropped order is a customer
       nobody visits. */
    const eligible = (plan.data.eligibility && plan.data.eligibility.categories)
      ? Object.values(plan.data.eligibility.categories).flat()
          /* Stamped, so a stray order from another run can never be counted as
             one this plan was supposed to place. */
          .filter((o) => String(o.customer_name || '').indexOf('ZZ Scale Order') === 0 &&
                         String(o.customer_name || '').indexOf(String(stamp)) !== -1)
      : [];
    const namedUnassigned = new Set((pl.unassigned || []).map((u) => u.order_id));
    ok('the plan reports an explicit unassigned list, even when empty',
      Array.isArray(pl.unassigned), pl.unassigned);
    const accountedFor = new Set([...assigned, ...namedUnassigned]);
    const dropped = eligible.filter((o) => !accountedFor.has(o.order_id));
    eq('no eligible order vanishes — assigned + explicitly unassigned covers them all',
      dropped.length, 0);
    ok('all-orders-planned may only be claimed when unassigned is empty',
      (pl.objective.feasible === true) === ((pl.unassigned || []).length === 0),
      { feasible: pl.objective.feasible, unassigned: (pl.unassigned || []).length });
    ok('barn reloads are reported when capacity forces them',
      reloads === pl.objective.reloads, { segments: reloads, objective: pl.objective.reloads });
    ok('the labour cost is computed from the settled $16 rate',
      pl.objective.labor_cents !== null &&
      pl.objective.labor_rate_cents_per_hour === 1600, pl.objective);
    ok('and it is NOT reported as COST INPUT NEEDED',
      !/COST INPUT NEEDED/.test(String(pl.objective.labor_basis)), pl.objective.labor_basis);
    ok('the plan says it is not a road order',
      /MANUAL STOP ORDER REQUIRED|CAPACITY DRAFT/.test(pl.plan_kind_label), pl.plan_kind_label);
  }
}

console.log('\n' + passes + ' passed / ' + failures + ' failed (with scale)');
process.exit(failures ? 1 : 0);
