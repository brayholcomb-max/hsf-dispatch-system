/* A NEW ORDER IS MEASURED FOR DISTANCE THE MOMENT IT EXISTS (S11, 2026-09-18).
 *
 * THE GAP THIS CLOSES. `functions/_lib/long-distance.mjs` and `/api/operator/distance` already
 * price a drive past 45 minutes, block Review & Send on it (day-commit.mjs), and raise the
 * deduplicated LONG_DISTANCE_PRICE_REQUIRED obligation — but only for an order somebody has
 * already opened and pressed MEASURE on. An order that arrives and nobody happens to click into
 * has `distance_state IS NULL`, and NULL reads as LOCAL everywhere that matters: day-commit's own
 * gate (`String(o.distance_state || 'LOCAL')`) and the obligation sweep's "settled" query both
 * treat "never measured" the same as "measured and close". A customer an hour from the barn could
 * ride a route to Review & Send having never been looked at — which is the exact failure the
 * whole feature exists to prevent, just moved one step earlier than anyone was checking for it.
 *
 * THE FIX IS NOT A NEW POLICY. It is calling the same `quoteOrder` + `raiseDistanceObligations`
 * that an address edit already triggers (orders/[orderId].js), at the other two moments a
 * customer's address enters HSF: a brand new canonical order, from any intake path. Same posture
 * as that call site — after the write has committed, and swallowed: a slow or unreachable map must
 * never turn a saved order into a failed request, and a missed measurement here is caught the next
 * time TODAY loads (today.js already calls raiseDistanceObligations on every load; what was
 * missing was ever calling quoteOrder for an order nobody had measured).
 *
 * Deliberately NOT called for a duplicate raw row attaching to an order that already exists —
 * that order was already measured when it was first created (or will be, once this ships), and
 * re-measuring on every duplicate website post would spend Maps calls for no new fact. */
import { quoteOrder, raiseDistanceObligations } from '../api/operator/distance.js';
import { testControlsEnabled } from './http.mjs';

/* `request` is optional and read only for the same HSF_TEST_CONTROLS-gated road-minutes override
   `/api/operator/distance` itself honours (see there) — the planner's synthetic road matrix cannot
   produce two points more than ~41 minutes apart, and every interesting case here is past 45.
   Production never sets HSF_TEST_CONTROLS, so this is a no-op outside a test run. */
export async function quoteNewOrder(env, db, orderId, request = null) {
  if (!orderId) return;
  try {
    const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
    if (!order || !String(order.address || '').trim()) return;
    const controls = request && testControlsEnabled(env);
    const roadHeader = controls ? request.headers.get('X-HSF-Test-Road') : null;
    const statedMinutes = controls ? request.headers.get('X-HSF-Test-Road-Minutes') : null;
    const statedMiles = controls ? request.headers.get('X-HSF-Test-Road-Miles') : null;
    await quoteOrder(env, db, order, {
      syntheticRoad: roadHeader === '1',
      statedRoad: statedMinutes === null ? null : {
        minutes: Number(statedMinutes),
        miles: statedMiles === null ? null : Number(statedMiles)
      }
    });
    await raiseDistanceObligations(db);
  } catch {
    /* Never lost: raiseDistanceObligations runs again on the next TODAY load, and a person can
       always open the order and press MEASURE. This call existing at all is the fix; a single
       failed attempt is not. */
  }
}
