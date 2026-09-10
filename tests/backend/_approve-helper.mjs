/* Approving a route in a test, through the ONE safe service.

   Six suites used to call `POST /api/operator/routes/:id/approve` to set up a
   completed delivery. That endpoint is closed in 5.0H.4 because it bypassed the
   stale-input check, the idempotency key, the protected-work check and the
   transaction — and the pass instruction was explicit that tests do not get a
   bypass either. A test helper that reached around the guard would be a hole
   with a friendly name on it.

   So this does what the Operator's own APPROVE & SEND does: read the plan
   envelope, send back exactly what the server offered, with all three required
   fields. If the whole-day contract ever tightens again, every suite that uses
   this helper moves with it — which is the point.

   `approveDay(call, date, opts)` where `call` is the suite's own request
   function returning `{ status, data }`. */

let seq = 0;

export async function approveDay(call, date, opts = {}) {
  const plan = await call('/api/operator/plan?date=' + encodeURIComponent(date));
  if (!plan.data || !plan.data.plan) {
    return { ok: false, status: plan.status, reason: (plan.data && plan.data.reason) || 'no plan',
      plan };
  }

  /* Exactly the assignments the server offered — anything else is refused by
     the plan-fingerprint check, and rightly so. */
  const assignments = plan.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id,
    stops: a.stops.map((s) => ({ order_id: s.order_id }))
  }));

  const res = await call('/api/operator/plan', {
    body: {
      date,
      action: 'APPROVE_ALL',
      plan_id: plan.data.plan_id,
      /* THE TOKEN THE SERVER MINTED FOR THIS EXACT OFFER (5.0H.78).

         The approval contract grew `server_plan_token` and this helper did
         not, so every call through it has been refused with a 400 ever since —
         silently, because the helper returns `{ ok: false }` rather than
         throwing, and the suites that needed a real approval had already
         written their own inline version. A shared helper that cannot do the
         one thing it exists for is worse than no helper: the next suite to
         reach for it inherits a fixture that quietly sets nothing up. */
      server_plan_token: plan.data.server_plan_token,
      input_hash: plan.data.input_hash,
      plan_fingerprint: plan.data.plan_fingerprint,
      idempotency_key: opts.idempotency_key || ('helper_' + date + '_' + Date.now() + '_' + (++seq)),
      assignments,
      objective: plan.data.plan.objective,
      engine: plan.data.plan.engine
    },
    ...(opts.headers ? { headers: opts.headers } : {})
  });

  return {
    ok: res.status === 200,
    status: res.status,
    data: res.data,
    plan_id: plan.data.plan_id,
    input_hash: plan.data.input_hash,
    routes: (res.data && res.data.routes) || []
  };
}

/* The route a given driver ended up with, after an approval. */
export async function routeForDriver(call, date, driverId) {
  const board = await call('/api/operator/routes?date=' + encodeURIComponent(date));
  return (board.data.routes || []).find((r) => r.driver_id === driverId) || null;
}

/* GIVE A TEST DRIVER A TRUCK (5.0H.12).

   From 5.0H.12 a driver with no evidenced truck capacity cannot be planned or
   approved: UNKNOWN means unknown, everywhere, and approval fails closed. That
   is the point of Gate 1 — and it means a suite that creates a driver and then
   expects to approve a day has to give them a truck, exactly as a real
   Saturday does.

   Ten suites needed this. Putting it here rather than copying eight lines into
   each of them means the next change to the capacity contract moves them all
   together, which is the same reason approveDay() lives here.

   Deliberately OBSERVED with a note that says it is fixture data: a test must
   not be able to pass by accident on evidence weaker than a real day needs,
   and nobody reading the row later should mistake it for a measurement. */
export async function giveTruck(call, driverId, opts = {}) {
  if (!driverId) return null;
  const res = await call('/api/operator/trucks', {
    method: 'POST',
    body: {
      driver_id: driverId,
      truck_type: opts.truck_type || 'PICKUP',
      truck_size: opts.truck_size || 'THREE_QUARTER',
      stacking_method: 'STACKED',
      capacity_evidence: opts.capacity_evidence || 'OBSERVED',
      capacity_juniors: opts.capacity_juniors === undefined ? 8 : opts.capacity_juniors,
      evidence_note: opts.evidence_note ||
        'Test fixture capacity. Not a real measurement.'
    }
  });
  return res;
}
