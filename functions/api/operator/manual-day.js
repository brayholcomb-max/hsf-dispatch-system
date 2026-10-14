/* /api/operator/manual-day — a whole Saturday that HSF did not watch.
 *
 * MANUAL MODE IS AN OPERATING MODE, NOT AN EMERGENCY (5.0H.54).
 *
 * HSF delivered firewood for years with a phone and a notebook, and it can do
 * it again on any morning the app is unreachable: open the order Sheet, decide
 * who takes whom, text each driver their stops, deliver, collect. Nothing about
 * that is a disaster and nothing about it should be described as one.
 *
 * What manual mode DOES cost is afterwards. Recording ten deliveries through
 * `past-delivery` one at a time is ten separate flows for a day that took one
 * decision to dispatch, and that asymmetry is exactly the kind of routine work
 * this product exists to remove. So this is a batch over the same truthful
 * primitive — not a new kind of record, and emphatically not a fast path that
 * relaxes any of its rules.
 *
 * WHAT IT REFUSES TO INVENT, and why each one matters:
 *
 *   no service times      nobody pressed PARKED or COMPLETE. A pair of made-up
 *                         timestamps would land in the exact table the learning
 *                         layer reads and would teach it fiction.
 *   no route              the day was dispatched by text. It had no optimizer
 *                         stop order, and writing one would corrupt the record
 *                         of what HSF actually plans.
 *   no positions          no phone was sharing. There is no trace to store.
 *   no duplicate money    an order that already has revenue on file is MATCHED,
 *                         never added a second time.
 *
 * The distinction that makes this safe is UNKNOWN vs ZERO. A manual day knows
 * who delivered and what was collected. It does not know how long the drive
 * took, and it says so by writing nothing rather than writing a nought.
 *
 *   GET  ?date=YYYY-MM-DD   what a manual day for this date would cover
 *   POST { date, reason, deliveries: [{ order_id, delivered?, driver_id?,
 *          amount?, payment_state?, payment_method?, note? }] }
 */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit, dollarStringFromCents } from '../../_lib/db.mjs';
import { convergeLedger, economicKey } from '../../_lib/money-truth.mjs';
import { deliveredFeeSettleStatements, releaseSettledFeeObligations } from '../../_lib/delivered-fee-settle.mjs';

/* One place, so a batch and a single record cannot drift apart. */
function centsFrom(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/* ==========================================================================
   WHAT A MANUAL DAY WOULD COVER
   ========================================================================== */

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const url = new URL(context.request.url);
  const date = String(url.searchParams.get('date') || '').trim();
  if (!DATE.test(date)) return badRequest('Which day was delivered by hand?');

  /* THE ORDERS THAT DAY WAS FOR — from the canonical order book, which is the
     same thing the Google Sheet fed. A manual day does not mean HSF forgot the
     customers; it means HSF did not watch the deliveries. */
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.address, o.phone, o.package,
            o.service, o.amount_due_cents, o.order_status, o.time_window,
            o.time_commitment, o.placement_access, o.payment_preference,
            p.id AS already_recorded, p.delivered_on AS already_on,
            r.id AS revenue_id, r.received_cents
       FROM orders o
       LEFT JOIN past_deliveries p ON p.order_id = o.id
       LEFT JOIN revenue_entries  r ON r.order_id = o.id
      WHERE o.requested_date = ?
        AND o.archived_at IS NULL
        AND COALESCE(o.data_mode,'PRODUCTION') = 'PRODUCTION'
        AND o.pre_cutover = 0
      ORDER BY o.customer_name`
  /* NO catch HERE, DELIBERATELY. Swallowing a query error into an empty list
     would tell Harlan "there is nothing to record" about a day full of
     deliveries — the worst possible lie for this screen to tell. If the read
     fails, it fails out loud. */
  ).bind(date).all();

  /* Who could have driven it. Manual mode still knows the roster. */
  const { results: drivers = [] } = await db.prepare(
    `SELECT id, display_name FROM drivers WHERE active = 1 ORDER BY display_name`
  ).all().catch(() => ({ results: [] }));

  /* A day the app DID watch must not be re-recorded by hand. Saying so here is
     cheaper than refusing each delivery one at a time afterwards. */
  const watched = (await db.prepare(
    `SELECT COUNT(*) AS n FROM routes WHERE route_date = ? AND status = 'APPROVED'`
  ).bind(date).first().catch(() => null)) || { n: 0 };

  return ok({
    date,
    app_ran_this_day: Number(watched.n || 0) > 0,
    note: Number(watched.n || 0) > 0
      ? 'HSF sent routes for this day. Anything the drivers recorded is already ' +
        'here — record by hand only what the app genuinely missed.'
      : 'HSF has no routes for this day, which is what a manual Saturday looks like.',
    drivers: drivers.map((d) => ({ id: d.id, name: d.display_name })),
    orders: orders.map((o) => ({
      order_id: o.id,
      customer_name: o.customer_name,
      address: o.address,
      phone: o.phone,
      package: o.package,
      service: o.service,
      amount_due_cents: o.amount_due_cents,
      amount_due_display: o.amount_due_cents === null || o.amount_due_cents === undefined
        ? null : dollarStringFromCents(o.amount_due_cents),
      time_window: o.time_window,
      time_commitment: o.time_commitment,
      placement_access: o.placement_access,
      payment_preference: o.payment_preference,
      order_status: o.order_status,
      /* Already recorded once — offered greyed rather than hidden, so the count
         a person sees matches the day they remember. */
      already_recorded: !!o.already_recorded,
      already_on: o.already_on || null,
      money_on_file: o.revenue_id ? true : false
    }))
  });
});

/* ==========================================================================
   RECORD THE DAY
   ========================================================================== */

export const onRequestPost = handler(async (context) => {
  const { denied, actorId } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const body = await readJson(context.request);
  const date = String(body.date || '').trim();
  const reason = String(body.reason || '').trim();
  const list = Array.isArray(body.deliveries) ? body.deliveries : [];

  if (!DATE.test(date)) return badRequest('Which day is being recorded?');
  if (!reason) {
    return badRequest('Say in a few words why this day was run by hand. It is the ' +
      'only explanation anybody reading this later will have.');
  }
  if (!list.length) return badRequest('Nothing was marked as delivered.');

  const ts = nowIso();
  const batchId = newId('mday');
  const recorded = [];
  const skipped = [];

  for (const entry of list) {
    const orderId = String((entry && entry.order_id) || '').trim();
    if (!orderId) continue;
    /* Not delivered is a real answer: the customer was out, the wood ran short.
       Those orders stay open rather than being closed with a shrug. */
    if (entry.delivered === false) { skipped.push({ order_id: orderId, why: 'NOT_DELIVERED' }); continue; }

    const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
    if (!order) { skipped.push({ order_id: orderId, why: 'NO_SUCH_ORDER' }); continue; }

    const already = await db.prepare(
      `SELECT id FROM past_deliveries WHERE order_id = ?`).bind(orderId).first();
    if (already) { skipped.push({ order_id: orderId, why: 'ALREADY_RECORDED' }); continue; }
    /* THE APP ALREADY KNOWS (5.0H.81E). A delivery a driver completed in HSF is
       not recorded again by hand; its evidence is stronger than a confirmation. */
    const inApp = await db.prepare(
      `SELECT 1 AS yes FROM route_stops s JOIN completion_events e ON e.route_stop_id = s.id
        WHERE s.order_id = ? AND e.event_type = 'COMPLETE' LIMIT 1`).bind(orderId).first();
    if (inApp) { skipped.push({ order_id: orderId, why: 'COMPLETED_IN_APP' }); continue; }

    /* THE AMOUNT. What was actually collected if somebody knows it, otherwise
       what the order says is due. Never a guess dressed as a measurement. */
    const amount = centsFrom(entry.amount) !== null
      ? centsFrom(entry.amount)
      : (order.amount_due_cents === null || order.amount_due_cents === undefined
          ? null : Number(order.amount_due_cents));

    /* THE STATES THE LEDGER ALLOWS, and no others. `past_deliveries` constrains
       this to PAID / UNPAID / UNKNOWN, and UNKNOWN is a real answer for a day
       nobody wrote the money down on — it is not the same as UNPAID. */
    /* DELIVERED IS NOT PAID (5.0H.82). A known amount used to default to PAID,
       so confirming that a delivery happened also recorded the customer's money
       as received. Nobody said that. Unless a person states the payment, it is
       UNKNOWN and Bray verifies it later. */
    const asked = String(entry.payment_state || '').toUpperCase();
    const paymentState = ['PAID', 'UNPAID', 'UNKNOWN'].indexOf(asked) >= 0 ? asked : 'UNKNOWN';

    /* MONEY IS MATCHED, NEVER DOUBLED. An order that already carries revenue —
       because somebody marked it paid during the day, or recorded one lump for
       several orders — keeps the entry it has (5.0H.82: by order, by economic
       key, or named by a covering lump). */
    const existing = await db.prepare(
      `SELECT id FROM revenue_entries
        WHERE status <> 'VOID'
          AND (order_id = ? OR source_key = ?
               OR (covers_order_ids_json IS NOT NULL AND instr(covers_order_ids_json, ?) > 0))
        LIMIT 1`).bind(orderId, economicKey(orderId), '"' + orderId + '"').first();
    let revenueEntryId = existing ? existing.id : null;
    const matched = !!existing;
    /* ONE DELIVERY, ONE ATOMIC RECORD (5.0H.81E). These were separate writes,
       so a failure half-way could leave revenue with no delivery record, or an
       order COMPLETED with its stop still PENDING. */
    const statements = [];

    if (!existing && amount !== null && paymentState === 'PAID') {
      revenueEntryId = newId('rev');
      statements.push(db.prepare(
        `INSERT INTO revenue_entries
           (id, occurred_date, amount_cents, received_cents, status, payment_method,
            source_type, order_id, customer_name, description, created_by,
            created_at, updated_at, note, source_key, charge_kind, payment_verification_source)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'CHARGED','MANUAL_STATEMENT')`
      ).bind(revenueEntryId, date, amount, amount, 'RECEIVED',
        String(entry.payment_method || '').toUpperCase() || null,
        /* The source_type is the provenance: this money came from a day HSF did
           not watch, and anything reading the ledger can tell. */
        'MANUAL_EXECUTION', orderId, order.customer_name || null,
        'Delivered on a manual Saturday, ' + date,
        actorId || 'OPERATOR', ts, ts,
        'Recorded by hand: ' + reason, economicKey(orderId)));
    }

    statements.push(db.prepare(
      `INSERT INTO past_deliveries
         (id, order_id, delivered_on, driver_id, amount_cents, payment_state, payment_method,
          reason, revenue_entry_id, matched_existing, recorded_by, recorded_at, note, source)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(newId('pd'), orderId, date,
      String(entry.driver_id || '').trim() || null,
      amount, paymentState,
      String(entry.payment_method || '').toUpperCase() || null,
      /* The batch reason travels onto every row, so a single delivery read on
         its own still explains itself. */
      'MANUAL DAY (' + batchId + '): ' + reason,
      revenueEntryId, matched ? 1 : 0,
      actorId || 'OPERATOR', ts,
      String(entry.note || '').trim() || null,
      /* A person confirmed it. It closes business truth and teaches no timing. */
      'MANUAL_CONFIRMED'));

    statements.push(db.prepare(
      `UPDATE orders SET order_status = 'COMPLETED', updated_at = ? WHERE id = ?`
    ).bind(ts, orderId));
    /* The day's deliveries are not "waiting on" a long-distance fee nobody asked for: settled in this same batch (5.0H.120.6). */
    for (const st of deliveredFeeSettleStatements(db, orderId, { ts })) statements.push(st);
    /* THE STOP CLOSES WITH THE ORDER (5.0H.81E). On a day the app sent, this left
       the order COMPLETED and its stop PENDING, so the day read as unfinished
       forever. No completion EVENT is written: the learner needs none, and no
       time is invented. */
    statements.push(db.prepare(
      `UPDATE route_stops SET status = 'COMPLETE', updated_at = ?
        WHERE order_id = ? AND UPPER(status) = 'PENDING'`
    ).bind(ts, orderId));
    await db.batch(statements);
    await releaseSettledFeeObligations(db, [orderId]);

    recorded.push({
      order_id: orderId, customer_name: order.customer_name,
      amount_display: amount === null ? null : dollarStringFromCents(amount),
      payment_state: paymentState, matched_existing_revenue: matched
    });
  }

  /* EVERY CONFIRMED DELIVERY IS CHARGED EXACTLY ONCE (5.0H.82). A delivery
     confirmed without a stated payment still happened and is still owed: the one
     reconciliation path books its charge as PAYMENT_UNKNOWN (or $0 for a
     make-good), keyed so a retry books nothing new. */
  if (recorded.length) {
    try { await convergeLedger(db, { actor: 'SYSTEM:manual-day' }); }
    catch (e) { /* TODAY and MONEY converge it on their next load */ }
  }

  await audit(db, { actorType: 'OPERATOR', actorId, action: 'MANUAL_DAY_RECORDED',
    entityType: 'day', entityId: date,
    after: { batch: batchId, reason, recorded: recorded.length, skipped: skipped.length } });

  return ok({
    date, batch: batchId,
    recorded_count: recorded.length,
    skipped_count: skipped.length,
    recorded, skipped,
    /* SAID PLAINLY, so nobody later mistakes this for a day HSF watched. */
    provenance: 'MANUAL_EXECUTION',
    what_was_not_recorded:
      'No service times, no route order, no driver positions and no arrival ' +
      'estimates were written for this day, because nobody measured them. ' +
      'Those stay unknown rather than becoming zeroes.'
  });
});
