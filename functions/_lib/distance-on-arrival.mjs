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
import { feeAmountWords } from './long-distance.mjs';
import { syncAfterOrderCreate } from './operator-events.mjs';
import { checkOrderAddressQuietly } from './address-truth.mjs';

/* `request` is optional and read only for the same HSF_TEST_CONTROLS-gated road-minutes override
   `/api/operator/distance` itself honours (see there) — the planner's synthetic road matrix cannot
   produce two points more than ~41 minutes apart, and every interesting case here is past 45.
   Production never sets HSF_TEST_CONTROLS, so this is a no-op outside a test run. */
export async function quoteNewOrder(env, db, orderId, request = null, context = null) {
  if (!orderId) return null;
  /* EVERY NEW ADDRESS IS CHECKED ON A MAP (address-truth-1, 2026-10-23): the town against the ZIP, and one cached map
     lookup. Here because every intake door (website, old form, by hand, import) comes through this call, after the
     order is saved. Swallowed: a map that is off or down never touches the order. */
  await checkOrderAddressQuietly(env, db, orderId, { request });
  try {
    const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
    if (!order || !String(order.address || '').trim()) return null;
    const controls = request && testControlsEnabled(env);
    const roadHeader = controls ? request.headers.get('X-HSF-Test-Road') : null;
    const statedMinutes = controls ? request.headers.get('X-HSF-Test-Road-Minutes') : null;
    const statedMiles = controls ? request.headers.get('X-HSF-Test-Road-Miles') : null;
    const q = await quoteOrder(env, db, order, {
      syntheticRoad: roadHeader === '1',
      statedRoad: statedMinutes === null ? null : {
        minutes: Number(statedMinutes),
        miles: statedMiles === null ? null : Number(statedMiles)
      }
    });
    await raiseDistanceObligations(db);
    /* WHAT THE PERSON WHO JUST ADDED THE ORDER IS TOLD (OS1): the drive, the suggested fee if the
       policy produces one, the state, and whether there is a decision to make. */
    const summary = distanceSummary(q && q.quote);
    /* LYLE HEARS THE MOMENT THE ORDER IS KNOWN TO NEED A FEE (notify-deeplink-1, owner 2026-10-11): the
       customer must be told before the plan is sent, so this does not wait for the next screen to open or
       the next fifteen-minute pass, and it is not held back by the 15-second sync throttle that a burst of
       orders would hit. It runs after the response, the same posture as everything else here; the
       notification ledger makes it exactly one push per order and level, whoever else syncs. A drive that
       could not be measured (the map is off, or cannot find the address) is said too, not silent. */
    if (context && summary && (summary.needs_decision || summary.state === 'UNCHECKED')) {
      /* One per burst (syncAfterOrderCreate): a burst of creates used to start one full sync each. */
      const job = syncAfterOrderCreate(db, env).catch(() => null);
      if (typeof context.waitUntil === 'function') context.waitUntil(job);
    }
    return summary;
  } catch {
    /* Never lost: raiseDistanceObligations runs again on the next TODAY load, and a person can
       always open the order and press MEASURE. This call existing at all is the fix; a single
       failed attempt is not. */
    return null;
  }
}

/* One decision, in words, for the response of whatever added or moved the order. */
export function distanceSummary(q) {
  if (!q || !q.state) return null;
  const decide = TO_PRICE_STATES.includes(q.state);
  const minutes = q.minutes === null || q.minutes === undefined ? null : Math.round(Number(q.minutes));
  const fee = q.surcharge_cents === null || q.surcharge_cents === undefined ? null : Number(q.surcharge_cents);
  const says = q.state === 'AWAITING_DISTANCE_FEE_APPROVAL'
    ? minutes + ' minutes from the barn. ' +
      (fee === null ? 'LONG-DISTANCE FEE: not decided'
        : 'LONG-DISTANCE FEE: ' + feeAmountWords(fee) + ' (suggested, not agreed yet)') +
      '. The customer has not been told. Price it from TODAY.'
    : q.state === 'MANUAL_QUOTE_REQUIRED'
      ? minutes + ' minutes from the barn: too far for an automatic price. The customer has not been told. Price it from TODAY.'
      : q.state === 'NEEDS_REVIEW'
        ? 'The map could not find this address. Check it before Saturday.'
        : q.state === 'UNCHECKED'
          ? 'Not measured for distance: the map is not answering. Nothing is blocked.'
          : null;
  /* Nothing is charged by this: the fee reaches what the customer owes only when a person records
     their answer (distance.js POST). Until then the customer has not been told, and it says so. */
  return { state: q.state, minutes, proposed_fee_cents: fee, needs_decision: decide,
    customer_told: false, says };
}

/* NEVER MEASURED IS NOT LOCAL (OS1 field lane, plan E R8 gap 1-2).
 *
 * `distance_state IS NULL` means nobody has measured the drive: a quote that threw on arrival (the
 * error is swallowed above, by design) or an order older than S11. It used to read as LOCAL at
 * day-commit, which is the one failure this feature exists to prevent. Two changes close it:
 *
 *   measureUnmeasured   measures the day's NULL orders, from the Saturday preflight days before
 *                       Review & Send, and again at approval. The map being off gives UNCHECKED,
 *                       which never blocks a Saturday (memory rule); a long drive with the map on
 *                       gives a fee decision, which does.
 *   distanceForDay      what the preflight says: orders still to PRICE (a blocker, with the one
 *                       decision) and orders NOT MEASURED (a concern, never a block).
 *
 * Capped per call so a backlog cannot turn a screen load into dozens of map calls; the rest are
 * measured on the next load. */
const DAY_ORDERS = `COALESCE(o.planned_date, o.requested_date) = ?
        AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
        AND o.order_status NOT IN ('CANCELED', 'VOID', 'COMPLETED')`;

export async function measureUnmeasured(env, db, date, { request = null, limit = 12 } = {}) {
  try {
    const { results = [] } = await db.prepare(
      `SELECT o.id FROM orders o
        WHERE ${DAY_ORDERS} AND o.distance_state IS NULL
          AND TRIM(COALESCE(o.address, '')) != ''
        ORDER BY o.created_at LIMIT ?`).bind(date, limit).all();
    for (const r of results) await quoteNewOrder(env, db, r.id, request);
    return results.length;
  } catch { return 0; }
}

export const TO_PRICE_STATES = ['AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED', 'NEEDS_REVIEW'];

export async function distanceForDay(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT o.id AS order_id, o.customer_name, o.distance_state,
            q.road_minutes, q.proposed_fee_cents
       FROM orders o
       LEFT JOIN order_distance_quotes q
         ON q.id = (SELECT id FROM order_distance_quotes q2
                     WHERE q2.order_id = o.id ORDER BY q2.quote_version DESC LIMIT 1)
      WHERE ${DAY_ORDERS}
        AND (o.distance_state IS NULL OR o.distance_state IN
             ('AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED', 'NEEDS_REVIEW', 'UNCHECKED'))
      ORDER BY o.created_at`).bind(date).all();
  const toPrice = [], notMeasured = [];
  for (const r of results) {
    const row = { order_id: r.order_id, customer_name: r.customer_name || null,
      state: r.distance_state || 'NOT_MEASURED',
      road_minutes: r.road_minutes === null || r.road_minutes === undefined ? null : Math.round(Number(r.road_minutes)),
      proposed_fee_cents: r.proposed_fee_cents === null || r.proposed_fee_cents === undefined
        ? null : Number(r.proposed_fee_cents) };
    if (TO_PRICE_STATES.includes(r.distance_state)) toPrice.push(row);
    else notMeasured.push(row);
  }
  return { to_price: toPrice, not_measured: notMeasured };
}
