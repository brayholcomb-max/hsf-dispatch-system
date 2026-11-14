/* /api/operator/orders
     POST — import one raw order row (website form, sheet row, phone call).
            Canonicalizes: a duplicate attaches to the existing order instead
            of creating a second delivery.
     GET  — list canonical orders, optionally ?status=NEW|ACKNOWLEDGED|ASSIGNED
            plus ?unassigned=1 for the SATURDAY board's left column. */

import { handler, ok, badRequest, notFound, unauthorized, fail, readJson, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { refreshStaffingInBackground } from '../../_lib/staffing-refresh.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { businessLocalTime } from '../../_lib/acknowledgment.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { normalizeItems, writeItemStatements, amountStatement, priceItems,
         itemsSummary, canonicalPricing, readItems, itemsFingerprint, isFillMySpace } from '../../_lib/order-items.mjs';
import { operatorGuard, OPERATOR_ACTOR } from '../../_lib/auth.mjs';
import { importRawOrder, validateOrderPayload, windowVerdictFor } from '../../_lib/orders.mjs';
import { raise, raiseStatement } from '../../_lib/obligations.mjs';
import { quoteNewOrder } from '../../_lib/distance-on-arrival.mjs';
import { repairForNewOrders } from '../../_lib/route-repair-auto.mjs';
import { dollarStringFromCents } from '../../_lib/db.mjs';
import { customerTotalView } from '../../_lib/price-truth.mjs';
import { pendingFeeCents, woodLabel } from '../../_lib/customer-total.mjs';
import { recoveryPlanning } from '../../_lib/back-office.mjs';
import { hasNoPackage, NO_PACKAGE_WORDS, NO_PACKAGE_OPEN_STATUSES, fillHint } from '../../_lib/no-package.mjs';

/* Dollars as a person types them, in cents, or null when it cannot be read. Deliberately strict:
   a price nobody can read is a price nobody agreed. */
function centsFromText(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const t = String(raw).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
}
import { getActiveStandards, getStandardsByRev, priceStop } from '../../_lib/standards.mjs';
import { woodContext } from '../../_lib/wood-type.mjs';
import { effectiveDate, timingState, promiseStartMinutes, sortForActive }
  from '../../_lib/order-chronology.mjs';
import { priorReviewsFor, priorReviewWords } from '../../_lib/prior-review.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  /* ---- A MAKE-UP DELIVERY BECOMES A REAL ORDER (5.0H.74) -----------------
   *
   * The owner settled the business rule: a custom piece count is converted to
   * a planning load by dividing by the ACTIVE Junior piece standard, and he
   * should never have to do that arithmetic. `juniorEquivalent('CUSTOM', …)`
   * has always done exactly that, so the whole answer is to stop treating a
   * make-good as a special kind of thing and let it become an ordinary CUSTOM
   * order on the ordinary path.
   *
   * Everything then follows for free: the planner sizes it against the live
   * standard, the truck capacity check sees it, the route carries it, the
   * driver gets it, the Friday message covers it, and the day-after follow-up
   * asks about it. No second pipeline, no second formula, no manual load field.
   *
   * The customer's details come from the ORIGINAL delivery rather than being
   * retyped, because HSF already holds them and a make-good that went to a
   * different address than the delivery it is making good would be a new bug.
   */
  let recovery = null;
  if (body.service_recovery_id) {
    recovery = await db.prepare(
      `SELECT * FROM service_recovery WHERE id = ?`).bind(String(body.service_recovery_id)).first();
    if (!recovery) return notFound('No such make-up delivery');
    if (recovery.status === 'FULFILLED') {
      return badRequest('That make-up has already been delivered.');
    }
    /* ONE RECOVERY, AT MOST ONE LIVE FULFILMENT. Two orders for one promise is
       two deliveries of wood HSF only owes once. */
    if (recovery.fulfilled_order_id) {
      const live = await db.prepare(
        `SELECT id, order_status FROM orders WHERE id = ?`)
        .bind(recovery.fulfilled_order_id).first();
      if (live && String(live.order_status || '').toUpperCase() !== 'CANCELED') {
        return badRequest('That make-up is already scheduled as an order.',
          { order_id: live.id });
      }
    }
    if (recovery.original_order_id) {
      const orig = await db.prepare(
        `SELECT customer_name, phone, email, address, service, placement_access
           FROM orders WHERE id = ?`).bind(recovery.original_order_id).first();
      if (orig) {
        body.customer_name = body.customer_name || orig.customer_name;
        body.phone = body.phone || orig.phone;
        body.email = body.email || orig.email;
        body.address = body.address || orig.address;
        body.service = body.service || orig.service;
        if (!body.placement_access) body.placement_access = orig.placement_access;
      }
    }
    /* THE PROMISE, AS THE CUSTOMER HEARD IT, becomes the order's line.

       The order's own package columns are set too, not only the item line. The
       canonical key is built from the order's content, so a make-up that left
       them blank hashed to the same key as the original delivery and the insert
       resolved straight back into it — the make-good vanishing into the order
       it was making good, which is precisely the failure this pass exists to
       end. */
    if (!Array.isArray(body.items) && Number(recovery.custom_quantity) > 0) {
      body.items = [{ package: 'CUSTOM', quantity: 1,
        custom_pieces: Number(recovery.custom_quantity) }];
    }
    if (Number(recovery.custom_quantity) > 0) {
      body.package = body.package || 'CUSTOM';
      body.custom_pieces = body.custom_pieces || Number(recovery.custom_quantity);
    } else if (recovery.package && !body.package) {
      body.package = recovery.package;
    }
    if (!body.requested_date && recovery.requested_date) {
      body.requested_date = recovery.requested_date;
    }
    /* SCHEDULING A MAKE-GOOD IS ONE DECISION, SO IT IS ONE COMMAND (CL1.1).
     *
     * The sheet used to ask twice: a date behind SCHEDULE, and a price behind its own SAVE THE
     * PRICE button. Nothing made a person do them in the right order, and the order mattered —
     * the created order reads the price off this row, so saving the price afterwards left the
     * delivery already priced the old way. Half-saved truth, produced by a button.
     *
     * The price now arrives with the date and is written to the promise BEFORE the delivery is
     * created from it, so the two can never disagree. An unreadable amount refuses the whole
     * thing rather than scheduling a delivery at a price nobody chose. */
    if (body.pricing_treatment !== undefined) {
      const t = String(body.pricing_treatment).toUpperCase();
      const ALLOWED = ['STANDARD', 'CUSTOM_PRICE', 'COMPLIMENTARY'];
      if (ALLOWED.indexOf(t) === -1) return badRequest('Say what the customer pays: free, the standard price, or an amount.');
      let charge = t === 'COMPLIMENTARY' ? 0 : null;
      if (t === 'CUSTOM_PRICE') {
        charge = centsFromText(body.charge);
        if (charge === null || charge < 0) {
          return badRequest('That amount cannot be read. Give the amount the customer pays, or choose free.');
        }
      }
      await db.prepare(
        `UPDATE service_recovery
            SET pricing_treatment = ?, charge_cents = COALESCE(?, charge_cents),
                pricing_set_by = ?, pricing_set_at = ?, updated_at = ?
          WHERE id = ?`
      ).bind(t, charge, (actor && actor.identity) || 'operator',
        new Date().toISOString(), new Date().toISOString(), recovery.id).run();
      recovery.pricing_treatment = t;
      if (charge !== null) recovery.charge_cents = charge;
    }
    /* A COMPLIMENTARY MAKE-GOOD IS $0, AND THE OVERRIDE SAYS WHY. The canonical
       pricing still calculates what it would ordinarily have cost, which stays
       on the order as the reference — useful for knowing what a make-good cost
       the business, and never counted as revenue. */
    if (String(recovery.pricing_treatment || '').toUpperCase() === 'COMPLIMENTARY') {
      body.amount_override_cents = 0;
      body.amount_override_reason = body.amount_override_reason ||
        'Complimentary make-up delivery. No charge.';
    }
    body.source_type = body.source_type || 'SERVICE_RECOVERY';
    /* THE KEY IDENTIFIES THE FULFILMENT, NOT THE PROMISE (5.0H.76).
     *
     * It was `recovery:<id>`, which is the same string every time the promise
     * is scheduled. That made a SECOND scheduling — after the first was taken
     * off the day or cancelled — look like a replay of the first import, so it
     * returned the old cancelled order and the make-good silently failed to
     * come back onto a Saturday.
     *
     * Counting the orders already linked to this promise gives an episode
     * number that is stable within one attempt, so a double tap still produces
     * one order, and different between attempts, so re-scheduling works. The
     * live-fulfilment check above remains the real guard against two active
     * deliveries; this only stops a legitimate second attempt being mistaken
     * for a retry of the first. */
    if (!body.source_key) {
      const prior = await db.prepare(
        `SELECT COUNT(*) AS n FROM orders WHERE service_recovery_id = ?`)
        .bind(recovery.id).first();
      const episode = Number((prior && prior.n) || 0);
      body.source_key = 'recovery:' + recovery.id + (episode ? ':' + episode : '');
    }
    body.source_timestamp = body.source_timestamp || new Date().toISOString();
  }

  const invalid = validateOrderPayload(body);
  if (invalid) return badRequest(invalid);

  /* A DELIVERY WINDOW THAT CONTRADICTS ITSELF IS NEVER SAVED (5.0H.58, Phase 2).

     Before this, "not before 9 PM, not after 1 PM" was stored happily and then
     dropped by the parser, so the card showed a promise the route knew nothing
     about. The refusal names the field so the form can put the sentence beside
     the box the person has to change, and carries the typed text back so
     nothing they entered is lost. */
  const badWindow = windowVerdictFor(body);
  if (badWindow) {
    return badRequest(badWindow.says,
      { field: badWindow.field, on: badWindow.on, reason: badWindow.code, entered: badWindow.text });
  }

  /* MIXED ITEMS (0018): a request may carry items[] — the canonical package
     lines. They are validated BEFORE the order is created, written through the
     one legal item path after, and the additive price becomes the order's due
     unless an explicit override was given. */
  let normalized = null;
  if (Array.isArray(body.items)) {
    /* A phone order for "fill my space" is booked with its count TBD, exactly as the website's
       is; readiness asks for the planning quantity before the day can be sent (sat-casey). */
    const n = normalizeItems(body.items, { unmeasuredCustom: true });
    if (n.error) return badRequest(n.error);
    normalized = n.items;
  }

  /* ONE TRANSACTION FOR THE WHOLE CREATE (5.0H.10, finding 5). The item lines
     and the additive amount are built as statements and handed to the import
     service, which commits them in the SAME batch as the canonical order, the
     raw source row and the audit. There is no longer an ITEMS_NOT_WRITTEN
     state, because there is no longer a moment when the order exists without
     its packages. */
  const std = normalized ? await getActiveStandards(db) : null;
  /* In the order's wood (wood-type-1): the sheet's choice, else its day's wood. */
  const priced = normalized ? priceItems(std, normalized, {
    service: body.service,
    amountOverrideCents: body.amount_override_cents ?? null,
    atDoorDump: false,
    woodType: (await woodContext(db)).of({ wood_type: body.wood_type,
      planned_date: body.planned_date, requested_date: body.requested_date })
  }) : null;

  const failAt = testControlsEnabled(context.env)
    ? context.request.headers.get('X-HSF-Test-Fail-At') : null;

  /* Carried out of the extras builder so the response can describe what the
     transaction actually contained, without re-reading it afterwards. */
  let conflict = null;
  let keptItems = null;

  const result = await importRawOrder(db, body,
    { type: OPERATOR_ACTOR, id: (actor && actor.identity) || 'operator' },
    async ({ orderId, decision }) => {
      const extra = [];
      /* Items are written by intake ONLY for an order this import created —
         a replay must never overwrite a human's correction (finding G, 5.0H.9). */
      if (normalized && decision === 'NEW' && orderId) {
        const built = writeItemStatements(db, { orderId, items: normalized,
          actorId: (actor && actor.identity) || 'operator', standardsRev: std.rev });
        extra.push(...built.statements, amountStatement(db, orderId, priced.amount_due_cents));
        /* FILL MY SPACE on a phone order (0082), only onto a CUSTOM line. */
        if (String(body.fill_mode || '').toUpperCase() === 'FILL_SPACE' &&
            normalized.some((i) => i.package === 'CUSTOM')) {
          extra.push(db.prepare(`UPDATE orders SET fill_mode = 'FILL_SPACE' WHERE id = ?`).bind(orderId));
        }
      }

      /* THE REPLAY CONFLICT, IN THE SAME TRANSACTION (finding 10).

         This used to run after the import returned: the raw source and the
         audit were already committed, and only then was the review obligation
         raised. If that raise failed, the source attached to the order with
         nothing telling anyone the packages disagreed — a silent divergence
         between what the provider believes and what HSF will deliver.

         Now the check reads the lines on file BEFORE the batch is sent, and
         the obligation is a statement inside it. Either the source row, the
         audit and the review obligation all land, or none of them do. */
      if (normalized && decision !== 'NEW' && orderId) {
        const existing = await readItems(db, orderId);
        const incoming = itemsFingerprint(normalized);
        const onFile = itemsFingerprint(existing);
        keptItems = existing;
        if (incoming !== onFile) {
          conflict = { kept: onFile, incoming, review_raised: true };
          extra.push(raiseStatement(db, {
            type: 'SOURCE_ITEM_CONFLICT', entityType: 'order', entityId: orderId,
            urgency: 'NORMAL',
            summary: 'The source sent different packages than the ones on file for ' +
              (body.customer_name || 'this order'),
            detail: 'On file (kept): ' + (existing.length ? itemsSummary(existing) : 'no package lines') +
              '. The source now says: ' + itemsSummary(normalized) +
              '. Nothing was changed — decide which is right.'
          }));
        }
      }

      if (failAt !== null && Number.isFinite(Number(failAt))) {
        extra.splice(Math.min(Number(failAt), extra.length), 0, db.prepare(
          `INSERT INTO order_items (id, order_id, package, quantity, seq, created_at, updated_at)
           VALUES (NULL, NULL, NULL, NULL, NULL, NULL, NULL)`));
      }
      return extra;
    });

  if (normalized && result && result.decision !== 'NEW') {
    if (conflict) result.item_conflict = conflict;
    result.items = (keptItems && keptItems.length) ? keptItems : null;
  } else if (normalized) {
    result.items = normalized;
    result.pricing = priced;
  }

  /* A NEW order is measured for distance now, not whenever somebody next opens it (S11). */
  if (result && result.decision === 'NEW') {
    const distance = await quoteNewOrder(context.env, db, result.order_id, context.request, context);
    /* Said to the person who added it (OS1): the drive, a fee proposal, the one decision. */
    if (distance) result.distance = distance;
  }
  /* OS1: an order added to a day that was already sent gets its repair worked out now, for a
     person to review (REVIEW REPAIR). Never applied by itself; see repairForNewOrders. */
  if (result && result.decision === 'NEW') await repairForNewOrders(context, [result.order_id]);

  /* ---- AND THE PROMISE POINTS AT THE WORK (5.0H.74) ----------------------
   *
   * The recovery stays the business obligation — what HSF owes and why. The
   * order is the operational work. Linking them both ways is what makes "one
   * recovery, at most one live fulfilment" checkable rather than hoped for,
   * and what lets completing the delivery close the promise.
   *
   * `SCHEDULED`, not `FULFILLED`. Nothing has been delivered yet; a date on a
   * plan is not wood in a driveway. */
  if (recovery && result && result.order_id) {
    const now = new Date().toISOString();
    await db.prepare(
      `UPDATE service_recovery
          SET fulfilled_order_id = ?, status = 'SCHEDULED',
              requested_date = COALESCE(requested_date, ?), updated_at = ?
        WHERE id = ?`
    ).bind(result.order_id, body.requested_date || null, now, recovery.id).run();
    await db.prepare(
      `UPDATE orders SET service_recovery_id = ?,
              pricing_treatment = COALESCE(pricing_treatment, ?), updated_at = ?
        WHERE id = ?`
    ).bind(recovery.id, recovery.pricing_treatment || null, now, result.order_id).run();
    result.service_recovery_id = recovery.id;
    result.is_service_recovery = true;
    result.customer_charge_display = String(recovery.pricing_treatment || '')
      .toUpperCase() === 'COMPLIMENTARY' ? '0.00' : null;
  }

  /* STAFFING FOLLOWS THE DAY (CR1): recomputed in the background only if what it
     depends on changed. See staffing-refresh.mjs. */
  eventsInBackground(context, db, { after: refreshStaffingInBackground(context, db) });
  return ok(result);
});

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const status = url.searchParams.get('status');
  const unassignedOnly = url.searchParams.get('unassigned') === '1';
  /* Preserved source history is hidden by default and reachable on request —
     the same bargain as cancelled orders above. `?archived=1` returns only the
     archive, so nothing that was imported is unreachable from the app. */
  const archivedView = url.searchParams.get('archived') === '1';

  /* LEFT JOIN route_stops so the board can show what is already placed on a
     route without a second round trip.

     THE JOIN IS SCOPED TO LIVE STOPS (5.0H.8 audit finding 2). It used to join
     EVERY route_stops row, so with ?unassigned=1 any historical stop — a
     canceled route's, another date's, a completed day's — made `rs.id IS NULL`
     false for ever and the order vanished from every selected date. "Assigned"
     now means: a PENDING stop on a route that is not canceled — optionally on
     one specific date via ?date=. */
  const joinDate = url.searchParams.get('date');
  /* The FROM and WHERE are built ONCE and shared by the page query and the
     count below it. Deriving one from the other by string surgery is how a
     "total" ends up counting a different set than the list it labels. */
  let where =
    `  FROM orders o
       LEFT JOIN (route_stops rs JOIN routes rr ON rr.id = rs.route_id
                    AND rr.status != 'CANCELED'` +
      (joinDate ? ` AND rr.route_date = ?` : ``) +
      `) ON rs.order_id = o.id AND rs.status = 'PENDING'
      WHERE 1 = 1`;
  const binds = [];
  if (joinDate) binds.push(joinDate);
  if (status) {
    /* An EXPLICIT status wins. The default hides cancelled orders, which is
       right for the screen — but combined with `?status=CANCELED` the two
       conditions contradicted each other and the endpoint returned an empty
       list rather than saying it could not do that. Asking for cancelled
       orders should return cancelled orders. */
    where += ` AND o.order_status = ?`;
    binds.push(String(status).toUpperCase());
  } else {
    where += ` AND o.order_status != 'CANCELED'`;
  }
  where += archivedView ? ` AND o.archived_at IS NOT NULL` : ` AND o.archived_at IS NULL AND o.pre_cutover = 0`;
  if (unassignedOnly) where += ` AND rs.id IS NULL`;
  /* HOW MANY THERE ACTUALLY ARE, before the cap is applied.

     This list has always returned at most 200 and said nothing about it, so a
     season with more than that quietly loses the oldest customers off the only
     screen that lists them — and the response looks complete either way. The
     cap stays (an unbounded list is what took the Worker down in 5.0H.19); what
     changes is that the screen can now tell the truth about it. */
  let matchTotal = null;
  try {
    const c = await db.prepare('SELECT COUNT(*) AS n ' + where).bind(...binds).first();
    matchTotal = c ? Number(c.n) : null;
  } catch { matchTotal = null; }

  /* WHAT "ACTIVE" MEANS, DECIDED HERE (owner 2026-10-06: "the option with the active orders only shows
     active orders"). Active = still to be delivered: not COMPLETED, CANCELED/CANCELLED or VOID, not
     archived, not a pre-cutover historical import, and with no recorded delivery (a COMPLETE stop or a
     hand-recorded past delivery) even when its status word lagged behind. Reorder opportunities and
     legacy ledger history are not orders and never reach this list. The SQL is one expression used for
     the count, for the per-row flag and for keeping active rows inside the 200-row page. */
  const ACTIVE_SQL = `(UPPER(COALESCE(o.order_status, '')) NOT IN ('COMPLETED', 'CANCELED', 'CANCELLED', 'VOID')
      AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
      AND NOT EXISTS (SELECT 1 FROM route_stops ds WHERE ds.order_id = o.id AND ds.status = 'COMPLETE')
      AND NOT EXISTS (SELECT 1 FROM past_deliveries pd WHERE pd.order_id = o.id))`;
  let activeCount = null;
  try {
    const c = await db.prepare(`SELECT COUNT(DISTINCT o.id) AS n ` + where + ` AND ` + ACTIVE_SQL).bind(...binds).first();
    activeCount = c ? Number(c.n) : null;
  } catch { activeCount = null; }

  const sql =
    `SELECT o.*,
            rs.route_id AS assigned_route_id,
            rs.stop_sequence AS assigned_sequence,
            (SELECT COUNT(*) FROM raw_order_sources r
              WHERE r.canonical_order_id = o.id) AS source_count,
            (SELECT COUNT(*) FROM raw_order_sources r
              WHERE r.canonical_order_id = o.id AND r.review_flag = 1) AS review_count,
            CASE WHEN ` + ACTIVE_SQL + ` THEN 1 ELSE 0 END AS is_active
     ` + where + ` ORDER BY is_active DESC, o.created_at DESC LIMIT 200`;

  const { results = [] } = await db.prepare(sql).bind(...binds).all();

  /* ITEM LINES FOR THE PAGE — AND ONLY THE PAGE (5.0H.19).

     This said "for the page, one query" and then read the ENTIRE order_items
     table, for every order that has ever existed, to decorate at most two
     hundred rows. It is bounded by nothing and grows forever; on a database
     with a few thousand orders it took the Worker down, which is how it was
     found. Scoped to the ids actually on the page, chunked because D1 caps
     bound parameters per statement well below SQLite's own limit. */
  const pageIds = results.map((r) => r.id);
  const itemsByOrder = new Map();
  for (let i = 0; i < pageIds.length; i += 80) {
    const slice = pageIds.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    const { results: itemRows = [] } = await db.prepare(
      `SELECT order_id, package, quantity, custom_pieces, seq
         FROM order_items WHERE order_id IN (${q}) ORDER BY order_id, seq`
    ).bind(...slice).all();
    for (const r of itemRows) {
      if (!itemsByOrder.has(r.order_id)) itemsByOrder.set(r.order_id, []);
      itemsByOrder.get(r.order_id).push(r);
    }
  }
  for (const o of results) {
    o.items = itemsByOrder.get(o.id) || null;
    o.items_summary = o.items ? itemsSummary(o.items, { fillMySpace: isFillMySpace(o, o.items) }) : null;
  }

  /* ACKNOWLEDGMENT EVIDENCE, IN ONE QUERY.

     ORDERS rendered a bare "Acknowledged ✓" because this endpoint returned
     nothing about the send — no time, no operator, no wording — so the screen
     had nothing to show even though TODAY did. One bounded query for the page,
     rather than one per order. */
  const ackByOrder = new Map();
  if (results.length) {
    /* SCOPED TO THE PAGE, IN CHUNKS (5.0H.19).

       The previous version read every ACK_SENT event ever recorded and then
       filtered in memory, to decorate at most two hundred rows. The reason
       given was that two hundred ids exceed the variable limit — true, and the
       answer is to chunk, not to read the whole table. Unbounded reads that
       grow with history are the same defect wherever they appear. */
    const acks = [];
    for (let i = 0; i < pageIds.length; i += 80) {
      const slice = pageIds.slice(i, i + 80);
      const q = slice.map(() => '?').join(',');
      const { results: chunk = [] } = await db.prepare(
        `SELECT c.order_id, c.occurred_at, c.actor_id, c.channel, c.body_text
           FROM communication_events c
          WHERE c.type = 'ACK_SENT' AND c.status = 'SENT'
            AND c.order_id IN (${q})
          ORDER BY c.occurred_at`
      ).bind(...slice).all();
      acks.push(...chunk);
    }
    const wanted = new Set(pageIds);
    for (const a of acks) {
      if (wanted.has(a.order_id) && !ackByOrder.has(a.order_id)) ackByOrder.set(a.order_id, a);
    }
  }

  /* The list shows the SAME derived price the detail screen and the route
     snapshot use — never a raw column that can be blank when the amount comes
     from the standards or from an explicit override. */
  const active = await getActiveStandards(db);
  /* EACH ORDER SAYS ITS WOOD (wood-type-1): { wood_type, label, source } — source ORDER when someone set
     this order, DAY / DEFAULT / FALLBACK when it follows its day. Priced in that wood. */
  const wood = await woodContext(db);
  /* ALREADY REVIEWED (review-ref-1): "Already reviewed (Google, Oct 12)" on the card when HSF is sure. One read for the
     page (prior-review.mjs); a failure is "nothing known". LOW answers travel too, for the record, and are never shown. */
  const today = businessToday();
  const priorOf = await priorReviewsFor(db, results, { asOf: today }).catch(() => new Map());
  const out = [];
  for (const o of results) {
    const std = o.standards_rev ? await getStandardsByRev(db, o.standards_rev) : active;
    const woodNow = wood.describe(o);
    /* CANONICAL (finding C): items price additively; the stored total is NEVER
       passed as an override, which used to report ORDER_TOTAL_OVERRIDE for
       orders nobody had overridden. */
    const priced = await canonicalPricing(db, o, std, woodNow.wood_type);
    const ack = ackByOrder.get(o.id) || null;
    const digits = String(o.phone || '').replace(/\D/g, '');
    /* WHAT THE CUSTOMER PAYS (fee-total-display-1): the row prints the customer total (wood + an accepted
       long-distance fee) and one small line, from price-truth's one rule. `amount_due_*` keeps meaning the wood. */
    const total = customerTotalView(o, {
      product: priced.amount_due_cents === null || priced.amount_due_cents === undefined ? undefined : priced.amount_due_cents,
      pendingFeeCents: await pendingFeeCents(db, o), label: woodLabel(o.items, o.package) });
    out.push({
      ...o,
      amount_due_cents: priced.amount_due_cents,
      amount_due_display: priced.amount_due_display,
      amount_basis: priced.basis,
      customer_amount_cents: total.customer_amount_cents,
      customer_amount_display: priced.amount_due_display === '' || priced.amount_due_display === undefined
        ? priced.amount_due_display : total.customer_amount_display,
      fee_state: total.fee_state,
      fee_line: total.fee_line,
      prior_review: (() => {
        const p = priorOf.get(o.id);
        return p && p.confidence ? { ...p, words: priorReviewWords(p, today) } : null;
      })(),
      wood: woodNow,
      needs_review: !!o.review_count,
      /* The ACTIVE tab reads this, never its own idea of a status word. */
      is_active: Number(o.is_active) === 1,
      phone_ok: digits.length >= 10,
      /* AN ORDER WITH NO PACKAGE SAYS SO (intake-no-package-1): it is not a normal order and no screen
         may draw it as one. Only while the order is still open; a finished one is history. */
      no_package: hasNoPackage(o) && NO_PACKAGE_OPEN_STATUSES.includes(String(o.order_status || '').toUpperCase()),
      no_package_words: NO_PACKAGE_WORDS,
      no_package_fill_hint: hasNoPackage(o) && fillHint(o),
      /* THE DAY THIS IS FOR, as a field rather than a convention. Migration
         0018 wrote `COALESCE(planned_date, requested_date)` down as a comment
         and every screen re-implemented it inline. */
      effective_date: effectiveDate(o),
      /* ONE TIMING STATE, RESOLVED ON THE SERVER (5.0H.59, Phase 1).

         The card used to build this itself out of two consecutive `if` blocks,
         and since 5.0H.57A writes the same clock sentence into both
         `time_window` and `time_commitment`, every windowed order rendered
         "5:00am-10:00am preferred — nice to hit, nothing promised" beside
         "PROMISED 5:00am-10:00am". A screen arguing with itself about the same
         six words. Resolved once, here, so it is mutually exclusive by
         construction instead of by everyone remembering to write `else`. */
      timing_state: timingState(o).state,
      timing_says: timingState(o).says,
      promised: timingState(o).promised,
      promise_start_minutes: promiseStartMinutes(o),
      /* The SAME shape TODAY uses, built by the SAME rule, so the two screens
         cannot drift into showing different facts about one send. */
      acknowledgment: ack ? {
        sent: true,
        sent_at: ack.occurred_at,
        sent_by: ack.actor_id,
        channel: ack.channel,
        already_handled: ack.channel !== 'SMS',
        sent_body: ack.body_text,
        sent_display: 'SENT ' + businessLocalTime(ack.occurred_at) + ' BY ' +
          (ack.actor_id || 'operator') +
          (ack.channel !== 'SMS' ? ' (' + ack.channel + ', not a text)' : '')
      } : { sent: false }
    });
  }
  const truncated = matchTotal !== null && matchTotal > out.length;
  /* EARLIER WORK ABOVE LATER WORK (5.0H.59, Phase 1).

     `ORDER BY o.created_at DESC` is the order a database hands rows back in,
     not the order a person plans a Saturday in. A delivery promised for
     tomorrow morning sat below an order typed five minutes ago for three
     weeks' time. The SQL still selects newest-first so the LIMIT keeps the
     most recent 200 records, and the LIST is then put into the order the day
     is actually worked. The COMPLETED tab reverses this on the client, because
     history reads backwards from now and that was never the defect. */
  /* ---- WHAT HSF STILL OWES IN WOOD, ON THE SCREEN WHERE ORDERS LIVE -------
   *
   * The owner texted: "Manual order for [a customer] still NOT showing."
   *
   * 5.0H.72 recorded the make-up delivery he was asking about as a
   * `service_recovery` row, which was the right shape — a make-good is work
   * with no revenue and is not a sale — and then rendered it precisely nowhere
   * that he looks. A business obligation that exists only in a table is an
   * obligation nobody will act on, and from his side it was indistinguishable
   * from the order never having saved.
   *
   * So open recoveries ride along with the orders. They are marked as what they
   * are, they carry the reason and the customer, and an unsized one says so
   * rather than being quietly left out because the planner cannot use it yet. */
  /* ---- ONE BUSINESS OBLIGATION, ONE ACTIVE CARD (5.0H.76) ----------------
   *
   * The owner texted: "Odd… [a customer] is on the order page twice."
   *
   * He was right, and there was only ever one delivery. 5.0H.74 made a
   * make-good become an ordinary order so the planner could size it, and left
   * the recovery in this list as well — so the same physical job arrived as a
   * recovery card AND as the order that fulfils it. One promise, two cards.
   *
   * THE RULE, DECIDED HERE RATHER THAN IN THE BROWSER. A promise with no live
   * fulfilment is its own card, because a promise nobody has scheduled is
   * exactly the thing that gets forgotten — that is what 5.0H.73 fixed. A
   * promise that HAS a live fulfilment is already on the screen as the
   * delivery, so it is not shown twice; the order carries the make-good
   * wording instead.
   *
   * CANCEL THE FULFILMENT AND THE PROMISE COMES BACK. `liveFulfilment` is
   * false for a cancelled order, so HSF returns to owing the customer wood and
   * says so, which is the state that must never silently vanish.
   *
   * Hiding the card in CSS would have left every counter — the badge, the
   * search, TODAY — still counting two. */
  let recoveries = [];
  try {
    const { results = [] } = await db.prepare(
      `SELECT r.id, r.reason, r.custom_description, r.custom_quantity, r.custom_unit,
              r.package, r.quantity, r.requested_date, r.due_by, r.status,
              r.pricing_treatment, r.charge_cents, r.load_equivalent_juniors,
              r.original_order_id, r.original_date, r.created_at,
              r.fulfilled_order_id,
              f.order_status AS fulfilment_status,
              f.planned_date AS fulfilment_planned_date,
              f.requested_date AS fulfilment_requested_date,
              o.customer_name, o.address, o.phone
         FROM service_recovery r
         LEFT JOIN orders o ON o.id = r.original_order_id
         LEFT JOIN orders f ON f.id = r.fulfilled_order_id
        WHERE r.status IN ('OPEN','SCHEDULED') AND r.data_mode = 'PRODUCTION'
        ORDER BY COALESCE(r.due_by, r.requested_date, r.created_at)`).all();
    const DEAD = ['CANCELED', 'VOID'];
    recoveries = results.map((r) => ({
      service_recovery_id: r.id,
      kind: 'SERVICE_RECOVERY',
      /* The one fact that decides whether this is its own card. */
      live_fulfilment: !!(r.fulfilled_order_id && r.fulfilment_status &&
        DEAD.indexOf(String(r.fulfilment_status).toUpperCase()) === -1),
      fulfilment_status: r.fulfilment_status || null,
      fulfilment_date: r.fulfilment_planned_date || r.fulfilment_requested_date || null,
      /* NOT WORKED OUT YET IS A SENTENCE, NOT A SYMBOL (CL1). A case opened from a customer
         saying something was wrong has no package and no quantity — nobody has decided what HSF
         owes them. This printed a bare "×" on the card and in the sheet. */
      what: r.custom_description ||
        ((r.quantity && r.package) ? (r.quantity + ' × ' + r.package) : 'Not worked out yet'),
      reason: r.reason,
      customer_name: r.customer_name || null,
      address: r.address || null,
      original_order_id: r.original_order_id || null,
      original_date: r.original_date || null,
      requested_date: r.requested_date || null,
      status: r.status,
      pricing_treatment: r.pricing_treatment,
      charge_display: r.charge_cents === null || r.charge_cents === undefined
        ? null : dollarStringFromCents(r.charge_cents),
      /* Said plainly, in the list, so nobody has to open it to find out why it
         is not on a Saturday yet. Since 5.0H.74 a recorded piece count IS
         enough: HSF converts it against the live Junior standard at planning
         time rather than asking a person for the division. */
      ...recoveryPlanning(r),
      fulfilled_order_id: r.fulfilled_order_id || null,
      scheduled: !!r.fulfilled_order_id,
      needs_customer: !r.original_order_id
    }));
  } catch { recoveries = []; }

  /* The active list gets only the promises that are NOT already on it as a
     delivery. The full set stays available for a recovery-management view. */
  const unscheduledRecoveries = recoveries.filter((r) => !r.live_fulfilment);

  /* AND THE DELIVERY THAT IS A MAKE-GOOD SAYS SO. Without this the fourth
     Saturday card would read as an ordinary order that happens to cost
     nothing, which is how a free delivery gets mistaken for a pricing bug. */
  const byFulfilment = new Map();
  for (const r of recoveries) {
    if (r.live_fulfilment) byFulfilment.set(r.fulfilled_order_id, r);
  }
  const decorated = sortForActive(out).map((o) => {
    const r = byFulfilment.get(o.id);
    if (!r) return o;
    return { ...o,
      is_service_recovery_fulfilment: true,
      service_recovery_id: r.service_recovery_id,
      recovery_status: r.status,
      recovery_what: r.what,
      recovery_reason: r.reason,
      recovery_pricing_treatment: r.pricing_treatment };
  });

  return ok({
    orders: decorated,
    service_recovery: unscheduledRecoveries,
    service_recovery_count: unscheduledRecoveries.length,
    /* Everything, including the scheduled ones, for a view that manages
       promises rather than deliveries. Never rendered in the active list. */
    service_recovery_all: recoveries,
    ordering: 'Active work in delivery order: the day it is for, then promised ' +
      'times in the order they fall due, then the flexible ones.',
    showing: out.length,
    total_matching: matchTotal,
    /* How many active orders exist (not capped): the ACTIVE tab's count says this number. */
    active_count: activeCount,
    truncated,
    truncated_note: truncated
      ? 'Showing the ' + out.length + ' most recent of ' + matchTotal +
        '. Narrow the search — by date, driver or status — to reach the rest.'
      : null
  });
});
