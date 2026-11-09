/* /api/operator/orders/:orderId
     GET   → the full order plus its live derived price and raw source history
     PATCH → edit ANY operational field before approval.

   AUTO-PRICING is the point of this endpoint. Changing package or service
   re-prices instantly from the ACTIVE standards; changing custom_pieces
   re-prices from the approved custom formula. There is no stale "$109" text,
   ever. An explicit amount override survives, and says why.

   If the order is already on an APPROVED route, the change is recorded in
   order_changes and flagged for re-approval instead of silently mutating a
   route a phone already downloaded. */

import { timeWindowsView } from '../../../_lib/time-windows.mjs';
import { quietOptions, sendWindowFor } from '../../../_lib/quiet-hours.mjs';
import { handler, ok, badRequest, notFound, fail, readJson, testControlsEnabled } from '../../../_lib/http.mjs';
import { requireOperator } from '../../../_lib/guard.mjs';
import { newId, nowIso, audit, dollarStringFromCents, centsFromDollarString, auditStatement,
         overrideCentsFromInput } from '../../../_lib/db.mjs';
import { pendingStopRefreezeStatements, customerTotalView } from '../../../_lib/price-truth.mjs';
import { pendingFeeCents, woodLabel } from '../../../_lib/customer-total.mjs';
import { getActiveStandards, getStandardsByRev, priceStop, normalizeWoodType, pricingStandardsFor, standardsRevExists }
  from '../../../_lib/standards.mjs';
import { woodContext, WOOD_LABELS } from '../../../_lib/wood-type.mjs';
import { normalizeItems, writeItemStatements, amountStatement, priceItems,
         readItems, canonicalPricing, itemsFingerprint, itemsSummary, isFillMySpace } from '../../../_lib/order-items.mjs';
import { juniorEquivalent } from '../../../_lib/optimizer/adapter.mjs';
import { validateDeliveryWindow } from '../../../_lib/delivery-window.mjs';
import { quoteOrder, raiseDistanceObligations } from '../distance.js';
import { distanceSummary } from '../../../_lib/distance-on-arrival.mjs';
import { deliveredBy, deliveredByWords } from '../../../_lib/delivered-by.mjs';
import { followUpFor } from '../../../_lib/customer-follow-up.mjs';
import { REVIEW_LINK } from '../../../_lib/review-request.mjs';
import { storableTitle, nameTruth } from '../../../_lib/customer-name.mjs';
import { businessToday } from '../../../_lib/business-date.mjs';
import { businessLocalTime } from '../../../_lib/acknowledgment.mjs';
import { hasNoPackage, NO_PACKAGE_WORDS, NO_PACKAGE_OPEN_STATUSES, fillHint } from '../../../_lib/no-package.mjs';

import { repairInBackground } from '../../../_lib/route-repair-auto.mjs';
import { checkOrderAddressQuietly, addressTruthOf } from '../../../_lib/address-truth.mjs';
import { refreshStaffingInBackground } from '../../../_lib/staffing-refresh.mjs';
import { listPhotos } from '../../../_lib/order-photos.mjs';
import { stackPhotosForOrder } from '../../../_lib/stack-photos.mjs';
import { liveExtraWork, extraWorkView, EXTRA_WORK_DEFAULT_RATE_CENTS } from '../../../_lib/extra-work.mjs';
import { liveSplits, splitMatchesOrder } from '../../../_lib/order-splits.mjs';
const EDITABLE = [
  'customer_name', 'title', 'phone', 'email', 'address', 'package', 'service',
  'custom_pieces', 'expected_home', 'review_status', 'review_on_file',
  'placement_access', 'time_window', 'time_commitment', 'notes',
  'requested_date', 'planned_date', 'payment_preference', 'burn_by_context',
  'amount_override_cents', 'amount_override_reason', 'order_status',
  /* 5.0G: the owner saying "Bowman should take Wayne" is worth recording. It is
     a preference, never an assignment — approving a route is still a separate
     deliberate act. */
  'preferred_driver_id', 'preferred_driver_note',
  /* FILL MY SPACE (0082): the CUSTOM line's count is a planning estimate and the target is the
     customer's space. `{ fill_mode: 'FILL_SPACE' }` marks an existing order; `null` clears it. */
  'fill_mode',
  /* wood-type-1: NORMAL | MEXICAN for this order; `null` = follow the day's wood again. */
  'wood_type',
  /* price-change-1: the standards revision this order is priced under (a customer who ordered before a price change
     keeps that list; a custom count is priced on its curve). `null` = today's list. */
  'standards_rev'
];

/* CANONICAL (finding B): a mixed order priced from its LINES, never from the
   'MIXED' legacy projection — which produced base_cents: null and a 0.5
   junior-equivalent from the unknown-package fallback. The canonical helper
   also returns the item lines and summary, so detail actually shows them. */
async function priceView(db, order) {
  const std = order.standards_rev ? await getStandardsByRev(db, order.standards_rev) : await getActiveStandards(db);
  /* In the order's wood (wood-type-1): its own, else its day's, else the default. */
  const wood = (await woodContext(db)).describe(order);
  return { ...(await canonicalPricing(db, order, std, wood.wood_type)), wood };
}

export const onRequestGet = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(context.params.orderId).first();
  if (!order) return notFound('No such order');

  const { results: sources = [] } = await db.prepare(
    `SELECT id, source_type, source_key, source_timestamp, imported_at, review_flag, review_reason, raw_payload_json
       FROM raw_order_sources WHERE canonical_order_id = ? ORDER BY imported_at`
  ).bind(order.id).all();

  const { results: changes = [] } = await db.prepare(
    `SELECT * FROM order_changes WHERE order_id = ? ORDER BY created_at DESC LIMIT 50`
  ).bind(order.id).all();

  const stop = await db.prepare(
    `SELECT s.id AS route_stop_id, s.status, s.standards_rev, r.id AS route_id, r.route_date, r.status AS route_status, r.version,
            s.version AS stop_version, s.door_outcome, r.driver_id
       FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ?
      ORDER BY CASE s.status WHEN 'PENDING' THEN 0 ELSE 1 END, r.route_date DESC`
  ).bind(order.id).first();

  const pricingView = await priceView(db, order);
  /* AN ORDER WITH NO LINES STILL SAYS WHAT IT IS (custom-order hotfix, 2026-09-16).
     A website custom order whose stick count intake could not read was stored with no item
     lines and package CUSTOM. The order sheet builds its editor from `items`, so it opened with
     an empty "Choose a package" line: the Operator could type the sticks and SAVE would refuse
     before anything was sent, because the line had no package. The order's own package is shown
     as its one line instead — CUSTOM selected, the piece count empty and asked for beside it. */
  const LEGACY = ['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR', 'CUSTOM'];
  const legacyPkg = String(order.package || '').toUpperCase();
  const sheetItems = pricingView.items && pricingView.items.length ? pricingView.items
    : (LEGACY.includes(legacyPkg)
      ? [{ package: legacyPkg, quantity: 1,
           custom_pieces: legacyPkg === 'CUSTOM' && Number(order.custom_pieces) > 0 ? Number(order.custom_pieces) : null }]
      : []);
  /* WHO DELIVERED IT (P5A, 2026-09-20). The owner opened old orders and could not tell. He was
     right: this response carried the stop, the route id, the route date and the route version,
     and never joined `drivers` at all. The answer was in the database and on no screen.
     `deliveredBy` reads the immutable chain and says which of three things it knows — see
     _lib/delivered-by.mjs; nothing is guessed and no new column was needed. */
  const attribution = await deliveredBy(db, order.id).catch(() => null);

  /* IS THE DELIVERY ACTUALLY RECORDED? (Revenue Truth 2). COMPLETED on the status field is only
     a word; the sale exists when a completed stop, a hand-recorded delivery or money says so. */
  const rec = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM past_deliveries WHERE order_id = ?1) AS past_delivery,
            (SELECT COUNT(*) FROM route_stops WHERE order_id = ?1 AND status = 'COMPLETE') AS completed_stop,
            (SELECT COUNT(*) FROM revenue_entries WHERE status != 'VOID' AND (order_id = ?1
               OR (covers_order_ids_json IS NOT NULL AND instr(covers_order_ids_json, '"' || ?1 || '"') > 0))) AS revenue`
  ).bind(order.id).first().catch(() => null);
  const deliveryRecord = rec ? {
    recorded: Number(rec.past_delivery) + Number(rec.completed_stop) + Number(rec.revenue) > 0,
    past_delivery: Number(rec.past_delivery) > 0, completed_stop: Number(rec.completed_stop) > 0,
    revenue: Number(rec.revenue) > 0
  } : null;

  /* THREE TRUTHS, NEVER ONE NUMBER (FILL MY SPACE, 0082). The CUSTOM line's count is the
     PLANNING ESTIMATE; the ACTUAL count is what a driver recorded at the door; the FINAL price is
     what that count made the stop. Each is TBD until it exists — the estimate is never shown as
     the quantity or the price. */
  let fillTruth = null;
  const customLine = sheetItems.find((i) => String(i.package || '').toUpperCase() === 'CUSTOM');
  if (customLine) {
    const counted = await db.prepare(
      `SELECT e.event_payload_json AS p, s.id AS stop_id, s.status, s.finalized_amount_cents, s.finalized_basis
         FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id
        WHERE s.order_id = ? AND e.event_type IN ('DELIVERED', 'COMPLETE', 'CORRECTION')
          AND json_extract(e.event_payload_json, '$.custom_pieces') IS NOT NULL
        ORDER BY e.server_received_at DESC LIMIT 1`
    ).bind(order.id).first().catch(() => null);
    let payload = {};
    try { payload = counted && counted.p ? JSON.parse(counted.p) : {}; } catch { payload = {}; }
    const actual = Number(payload.custom_pieces) > 0 ? Math.round(Number(payload.custom_pieces)) : null;
    const finalCents = actual !== null && counted && counted.finalized_amount_cents !== null &&
      counted.finalized_amount_cents !== undefined ? Number(counted.finalized_amount_cents) : null;
    fillTruth = {
      fill_mode: isFillMySpace(order, sheetItems) ? 'FILL_SPACE' : null,
      planning_estimate_pieces: Number(customLine.custom_pieces) > 0 ? Number(customLine.custom_pieces) : null,
      actual_count: actual,
      count_basis: actual !== null ? (payload.count_basis || null) : null,
      final_price_cents: finalCents,
      final_price_display: finalCents === null ? null : dollarStringFromCents(finalCents)
    };
  }

  /* NO PACKAGE CHOSEN (intake-no-package-1): the order sheet opens with this banner, and fixing it is the
     ordinary package/custom edit below. The fill hint only SUGGESTS; nothing is ever set from it. */
  const noPackage = hasNoPackage(order) && !sheetItems.length &&
    NO_PACKAGE_OPEN_STATUSES.includes(String(order.order_status || '').toUpperCase());

  /* EVERY TEXT THAT HAS GONE OUT FOR THIS ORDER (orders-condensed-1). The ORDERS list no longer prints
     sent texts (they stopped mattering once sent); the order sheet keeps the whole history, oldest first,
     collapsed. Read-only: the same communication_events rows the acknowledgment and day-before records
     already write. A failed read is an empty history, never a failed sheet. */
  const sentTexts = await db.prepare(
    `SELECT id, type, channel, body_text, actor_id, occurred_at
       FROM communication_events
      WHERE order_id = ? AND status = 'SENT' AND type <> 'WAIT_RESOLVED'
        AND NOT (type = 'REFERRAL_ASK_SENT' AND channel = 'NONE')
      ORDER BY occurred_at, created_at LIMIT 50`
  ).bind(order.id).all().then((r) => (r.results || []).map((c) => ({
    id: c.id, type: c.type, channel: c.channel || 'SMS', body_text: c.body_text || null,
    sent_by: c.actor_id || null, sent_at: c.occurred_at,
    sent_display: businessLocalTime(c.occurred_at) + ' BY ' + (c.actor_id || 'operator')
  }))).catch(() => []);

  /* HOW THEY PAID, for the customer card (follow-up-card-1): what the driver recorded at the door, else the money record.
     Words only; nothing is inferred when neither says. */
  const paidRow = await db.prepare(
    `SELECT COALESCE(
        (SELECT p.method FROM payment_status p JOIN route_stops s ON s.id = p.route_stop_id
          WHERE s.order_id = ?1 AND p.method IS NOT NULL ORDER BY p.updated_at DESC LIMIT 1),
        (SELECT payment_method FROM revenue_entries WHERE order_id = ?1 AND status != 'VOID' AND payment_method IS NOT NULL
          ORDER BY rowid DESC LIMIT 1)) AS how`).bind(order.id).first().catch(() => null);
  const paidHow = paidRow && paidRow.how ? String(paidRow.how).toUpperCase() : null;
  /* WHAT THE CUSTOMER PAYS (fee-total-display-1, Lyle 2026-10-22). The sheet's header printed `pricing` (the
     wood) and a customer who had said yes to a $25 long-distance fee read $109 instead of $134. The total and
     its breakdown come from price-truth's one rule; the wood figure is the same one `pricing` shows. */
  const customerTotal = customerTotalView(order, {
    product: pricingView.amount_due_cents === null || pricingView.amount_due_cents === undefined
      ? undefined : pricingView.amount_due_cents,
    pendingFeeCents: await pendingFeeCents(db, order),
    label: woodLabel(sheetItems, order.package) });
  /* THE WOOD THE DRIVER SAID (wood-at-barn-1): at the barn for this stop's load, or at the door. Null until he says. */
  const saidRow = await db.prepare(
    `SELECT s.wood_type, s.wood_source, s.wood_said_at, s.load_index, r.route_date
       FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.order_id = ? AND s.wood_source IS NOT NULL AND s.status != 'CANCELED'
      ORDER BY s.wood_said_at DESC LIMIT 1`).bind(order.id).first().catch(() => null);
  const driverWood = saidRow && WOOD_LABELS[saidRow.wood_type] ? { wood_type: saidRow.wood_type,
    label: WOOD_LABELS[saidRow.wood_type], source: saidRow.wood_source, said_at: saidRow.wood_said_at || null,
    load_index: saidRow.load_index == null ? null : Number(saidRow.load_index), route_date: saidRow.route_date } : null;
  /* QUIET HOURS (ops-fixes-1): the window the customer card re-judges its follow-up Text button with (null = off). */
  /* PHOTOS ON THE ORDER (order-photos-1): what the driver will see on the stop, oldest first. A database without the
     table yet is no photos, never a failed sheet. */
  const photos = await listPhotos(db, order.id).catch(() => []);
  /* price-photo-1: the drivers' stack photos of this order's deliveries, saved by the phone itself. */
  const stackPhotos = await stackPhotosForOrder(db, order.id).catch(() => []);
  /* EXTRA WORK BY THE HOUR (extra-work-hourly-1): the order's live line, or null. Saved on its own endpoint
     (.../extra-work), like the photos. */
  const extraWork = extraWorkView(await liveExtraWork(db, order.id));
  /* SPLIT BETWEEN DRIVERS (split-order-1): the order's live split on its day, or null. Changed on its own endpoint
     (.../split), like the photos and the extra work. */
  const splitOn = order.planned_date || order.requested_date || null;
  const liveSplit = splitOn ? ((await liveSplits(db, splitOn, [order.id]).catch(() => new Map())).get(order.id) || null) : null;
  /* TWO WINDOWS, NEVER CONFUSED (no-idle-1): what the customer asked for (form or their words, with source and
     quote), what HSF told them (the day-before or update text), and what the planner holds, hard or flexible. Saved on
     its own endpoint (.../time-windows). A database without 0119 yet is no windows, never a failed sheet. */
  const timeWindows = await timeWindowsView(db, order, { sources }).catch(() => null);
  return ok({ order, pricing: pricingView, delivery_record: deliveryRecord, sent_texts: sentTexts,
    time_windows: timeWindows,
    photos, photo_storage_bound: !!context.env.HSF_PHOTOS, stack_photos: stackPhotos,
    extra_work: extraWork, extra_work_default_rate_cents: EXTRA_WORK_DEFAULT_RATE_CENTS,
    split: liveSplit ? { collects: liveSplit.collects, parts: liveSplit.parts.map((p) => ({ part: p.key, driver_id: p.driver_id,
      driver_name: p.driver_name, items: p.items })), adds_up: splitMatchesOrder(liveSplit, sheetItems) } : null,
    send_window: sendWindowFor(quietOptions(context.env, context.request)),
    driver_wood: driverWood,
    customer_total: customerTotal, customer_amount_cents: customerTotal.customer_amount_cents,
    paid_how: paidHow, reviews_page: REVIEW_LINK.replace(/\/review$/, ''),
    no_package: noPackage, no_package_words: NO_PACKAGE_WORDS,
    no_package_fill_hint: noPackage && fillHint(order),
    /* WHERE THE ADDRESS STANDS ON THE MAP (address-truth-1): VERIFIED / NEEDS_LOOK (with the card's words and the
       suggested correction) / NOT_CHECKED / KEPT / NEVER_CHECKED. */
    address_check: addressTruthOf(order),
    items: sheetItems, items_summary: pricingView.items_summary,
    custom_truth: fillTruth,
    /* NAME TRUTH (customer-messaging-1): first / last / title as HSF reads them and the greeting
       every customer draft will use, so the title picker can show it before SAVE. */
    name_truth: nameTruth(order),
    sources, changes, assignment: stop || null,
    delivered_by: attribution,
    delivered_by_words: attribution ? deliveredByWords(attribution) : null,
    /* THE DAY AFTER FOR THIS DELIVERY (day-after-1): the check-in, the review request and the thank-you as
       one state with its single next step, from the same module the queue reads. Never sent by HSF. */
    follow_up: await followUpFor(db, order, { today: businessToday(),
      actor: actor && actor.identity }).catch(() => null) });
});

/* Which edits would bring a canceled order back to life. Anything else — a
   corrected name, a fixed reason, a note — is left alone. */
function fieldsRequestReactivation(body) {
  if (body.order_status === undefined) return false;
  const next = String(body.order_status || '').toUpperCase();
  return next !== 'CANCELED' && next !== '';
}

export const onRequestPatch = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const orderId = context.params.orderId;
  const before = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  const itemsBeforeFingerprint = itemsFingerprint(await readItems(db, orderId));
  if (!before) return notFound('No such order');

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  /* ITEMS ARE VALIDATED HERE AND WRITTEN LATER, IN ONE BATCH (finding D).

     The 5.0H.8 shape wrote item rows and the new amount immediately, then
     validated the rest of the request — so `{items, correction_reason}` changed
     the packages and THEN returned 400 "Nothing to update", and an invalid
     scalar could reject a request that had already mutated the order. Nothing
     is written until every field in the request is known to be acceptable. */
  let pendingItems = null;
  if (Array.isArray(body.items)) {
    const orderRow = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
    if (!orderRow) return notFound('No such order');
    const finishedNow = ['COMPLETED', 'CANCELED', 'VOID'].includes(orderRow.order_status);
    if (finishedNow && !body.correction_reason) {
      return badRequest('This order is finished. Use CORRECT RECORD and give a reason.');
    }
    /* FILL MY SPACE SAVES (sat-casey). A CUSTOM line with no count is quantity TBD, so moving
       the date or fixing a phone number on an unmeasured order goes through; readiness holds the
       delivery for its planning quantity. A COMPLETED order whose custom load was counted keeps
       the strict rule: a correction may change that count, never erase it. */
    const uncountedBefore = (await readItems(db, orderId)).some((i) =>
      String(i.package || '').toUpperCase() === 'CUSTOM' && !(Number(i.custom_pieces) > 0));
    const countIsRequired = orderRow.order_status === 'COMPLETED' && !uncountedBefore;
    const n = normalizeItems(body.items, { unmeasuredCustom: !countIsRequired });
    if (n.error) return badRequest(n.error);
    pendingItems = n.items;
  }

  /* Once an order has item rows, the legacy package field is a projection the
     database refuses to edit directly (0018 guard). Say so before SQLite does.

     ONE LINE OF ONE IS STILL A SINGLE-PACKAGE ORDER (intake-hardening-1): see the block below. Only an order with
     several lines, or a quantity above one, is refused, because `package` cannot say which line or how many. */
  const linesNow = await readItems(db, orderId);
  const singleLine = linesNow.length === 0 || (linesNow.length === 1 && Number(linesNow[0].quantity) === 1);
  if ((body.package !== undefined || body.custom_pieces !== undefined) &&
      (Array.isArray(body.items) ? linesNow.length > 0 : !singleLine)) {
    return badRequest('This order uses package LINES. Edit items[] — the single ' +
      'package field is a read-only projection of them.');
  }

  /* A PACKAGE CHOSEN ON A SINGLE-PACKAGE ORDER IS A ONE-LINE ITEMS EDIT (intake-hardening-1, 2026-10-17).

     `{ package: 'JUNIOR' }` on an order with no lines (a NO PACKAGE CHOSEN order, an old phone order) wrote the
     package column and stopped. Nothing priced it, so amount_due_cents stayed NULL: the screens showed a derived
     price, and everything that reads the column (the day's money, the books, the mirror) counted the customer as
     worth nothing. It is now exactly the edit the order sheet sends: one line, quantity 1, the custom count riding
     along for CUSTOM, priced and written by the items path below in the same batch. The same holds for an order
     whose one line is quantity 1 (so `package`, then `custom_pieces`, keep working as the single-package edits they
     always were), and the projection is written by the items path, never by a direct UPDATE the 0018 guard would
     refuse. An unknown package is refused with the items path's own sentence instead of being stored. */
  let legacyAfter = null;
  if (!pendingItems && singleLine && (body.package !== undefined || body.custom_pieces !== undefined)) {
    const named = body.package !== undefined && body.package !== null && String(body.package).trim() !== '';
    const pkg = named ? String(body.package).toUpperCase().trim()
      : String((linesNow[0] && linesNow[0].package) || before.package || '').toUpperCase().trim();
    const piecesNow = linesNow[0] && linesNow[0].package === 'CUSTOM' ? linesNow[0].custom_pieces : before.custom_pieces;
    const piecesIn = body.custom_pieces !== undefined ? body.custom_pieces : piecesNow;
    const pieces = pkg === 'CUSTOM' && piecesIn !== null && piecesIn !== '' && Number(piecesIn) > 0 ? Math.round(Number(piecesIn)) : null;
    /* Only a real change: a named package, or a new count on a custom order. A `custom_pieces: null` riding along
       with some other edit must not turn a legacy order into lines and reprice it at today's standards. */
    const countChanged = pkg === 'CUSTOM' && body.custom_pieces !== undefined && String(pieces ?? '') !== String(piecesNow ?? '');
    if (pkg && (named || countChanged)) {
      /* The same rule as an items edit: a counted custom load on a finished order keeps its count. */
      const countIsRequired = before.order_status === 'COMPLETED' && Number(before.custom_pieces) > 0;
      const n = normalizeItems([{ package: pkg, quantity: 1, custom_pieces: pieces }], { unmeasuredCustom: !countIsRequired });
      if (n.error) return badRequest(n.error, { field: 'package' });
      pendingItems = n.items;
      legacyAfter = { package: pkg, custom_pieces: pieces };
    }
  }
  /* Anything else naming the legacy fields on an order that HAS a line is refused as before: those columns are the
     projection, and a direct write would be refused by the database inside the batch. */
  if (!legacyAfter && !Array.isArray(body.items) && linesNow.length &&
      (body.package !== undefined || body.custom_pieces !== undefined)) {
    return badRequest('This order uses package LINES. Edit items[] — the single ' +
      'package field is a read-only projection of them.');
  }

  /* 5.0G — correcting a finished job.

     A completed delivery is history: its route snapshot is what the driver
     actually saw and what the customer was actually charged, and rewriting that
     invisibly would make the record useless. So a correction needs a reason, is
     appended to the audit trail, and leaves the frozen snapshot alone. Money
     corrections become their own adjustment entry rather than editing what was
     already recorded. */
  const wasStatus = String(before.order_status || '').toUpperCase();
  const isFinished = ['COMPLETED', 'CANCELED'].indexOf(wasStatus) !== -1;
  if (isFinished && !body.correction_reason) {
    return badRequest(wasStatus === 'CANCELED'
      ? 'This order was canceled. Use CORRECT RECORD and give a reason — the ' +
        'cancellation is kept either way.'
      : 'This order is already completed. Use CORRECT RECORD and give a reason — ' +
        'the original delivery record is kept either way.');
  }

  /* A CANCELLATION IS NOT A DRAFT STATE (5.0H.21, Part 1).

     Correcting a canceled record is fine — a wrong reason, a misspelled name.
     Un-canceling it is not, and the difference matters at the barn: the stop was
     already removed from the driver's day, the customer was told it was off, and
     a route that has since been re-planned around the gap will not quietly open
     it back up. A revived order would be an order nobody is scheduled to
     deliver, showing as live.

     The database refuses this too (0031, trg_orders_canceled_is_final). This
     refusal exists so the Operator reads a sentence naming what to do instead,
     rather than a constraint failure. */
  if (wasStatus === 'CANCELED' && fieldsRequestReactivation(body)) {
    return badRequest('That order was canceled and cannot be reopened. If the ' +
      'customer wants the wood after all, book it as a new order — that way it ' +
      'gets a place in a real Saturday instead of reappearing in one that has ' +
      'already been planned without it.',
      { reactivated: false, book_new_order: true });
  }

  const fields = {};
  for (const key of EDITABLE) {
    if (body[key] === undefined) continue;
    let v = body[key];
    if (key === 'custom_pieces') {
      v = (v === null || v === '') ? null : Math.round(Number(v));
      if (v !== null && (!isFinite(v) || v < 0)) return badRequest('custom_pieces must be a whole number');
    }
    if (key === 'amount_override_cents') {
      /* A STRING IS DOLLARS, A NUMBER IS CENTS (livefix-2). The form sends what was typed; "327" used
         to be stored as 327 CENTS and frozen on the driver's stop as $3.27. See overrideCentsFromInput. */
      const parsed = overrideCentsFromInput(v);
      if (parsed.error) {
        return badRequest(parsed.message, { field: 'amount_override_cents', reason: parsed.error, entered: String(v) });
      }
      v = parsed.cents;
    }
    /* NAME TRUTH (owner rule 2026-10-06): a stored title is Mr., Ms. or nothing (NOT KNOWN). Nothing
       else is stored, so no screen can echo a guessed or junk honorific into a customer's text. */
    if (key === 'title') {
      const t = storableTitle(v);
      if (!t.ok) return badRequest('title is Mr., Ms. or empty (not known)', { field: 'title' });
      v = t.value;
    }
    if (key === 'wood_type') {
      const t = v === null || v === undefined ? '' : String(v).toUpperCase().trim();
      if (t === '' || t === 'DAY' || t === 'DEFAULT') v = null;
      else if (normalizeWoodType(t)) v = normalizeWoodType(t);
      else return badRequest('wood_type is NORMAL or MEXICAN, or null to follow the day', { field: 'wood_type' });
    }
    if (key === 'standards_rev') {
      if (v === null || v === undefined || v === '') v = null;
      else if (!(await standardsRevExists(db, v))) {
        return badRequest('standards_rev must be an existing standards revision, or null for today\'s list', { field: 'standards_rev' });
      } else v = Math.round(Number(v));
    }
    if (key === 'fill_mode') {
      const t = v === null || v === undefined ? '' : String(v).toUpperCase().trim();
      if (t === 'FILL_SPACE') v = 'FILL_SPACE';
      else if (t === '') v = null;
      else return badRequest('fill_mode is FILL_SPACE, or null to clear it', { field: 'fill_mode' });
    }
    if (['package', 'service', 'expected_home', 'review_status', 'payment_preference', 'time_window', 'order_status'].indexOf(key) !== -1 && typeof v === 'string') {
      v = v.toUpperCase().trim() || null;
    }
    fields[key] = v;
  }
  /* A translated single-package edit (above) writes package and custom_pieces through the items path. */
  if (legacyAfter) { delete fields.package; delete fields.custom_pieces; }
  /* THE DELIVERY WINDOW, CHECKED AGAINST WHAT THE ORDER WILL BE (5.0H.58, Phase 2).

     Checked after the field loop so it sees the values this edit is actually
     writing, and merged with what is already on file so "make it 2 to 2:10"
     is judged against the packages the order really has — not against nothing
     because the edit did not mention them.

     A refusal writes nothing. The revision does not move, the plan built on
     the old window stays valid, and the typed text comes back so the form can
     put the sentence beside the box. */
  const windowOpts = {
    items: pendingItems || undefined,
    package: fields.package !== undefined ? fields.package : before.package,
    service: fields.service !== undefined ? fields.service : before.service
  };
  for (const key of ['time_commitment', 'time_window']) {
    if (fields[key] === undefined) continue;
    const raw = fields[key];
    if (raw === null || String(raw).trim() === '') continue;
    const v = validateDeliveryWindow(raw, windowOpts);
    if (!v.ok) {
      return badRequest(v.says,
        { field: v.field, on: key, reason: v.code, entered: v.text });
    }
    /* Stored in the one shape the planner reads exactly as written. */
    if (v.canonical) fields[key] = v.canonical;
  }

  /* FILL MY SPACE NEEDS A CUSTOM LINE TO APPLY TO (0082). Judged against the lines this edit
     leaves on the order. Removing the CUSTOM line takes the marker with it, so it can never
     linger on a Junior and resurface if a custom line is added later. */
  {
    const linesAfter = pendingItems || (await readItems(db, orderId));
    const pkgAfter = fields.package !== undefined ? fields.package : before.package;
    const hasCustom = (linesAfter && linesAfter.length ? linesAfter : [{ package: pkgAfter }])
      .some((i) => String(i.package || '').toUpperCase() === 'CUSTOM');
    if (fields.fill_mode === 'FILL_SPACE' && !hasCustom) {
      return badRequest('FILL MY SPACE goes on a CUSTOM line. This order has no CUSTOM line.',
        { field: 'fill_mode' });
    }
    if (!hasCustom && before.fill_mode && fields.fill_mode === undefined) {
      fields.fill_mode = null;
    }
  }

  /* An override needs a reason, so a mystery number never appears later. */
  if (fields.amount_override_cents !== undefined && fields.amount_override_cents !== null) {
    const reason = fields.amount_override_reason || before.amount_override_reason;
    if (!reason) return badRequest('An amount override needs a reason (e.g. "submitted website total")');
  }
  if (!Object.keys(fields).length && !pendingItems) return badRequest('Nothing to update');

  const ts = nowIso();

  /* ONE TRANSACTION for the whole edit: scalar fields, item lines, the legacy
     projection, the additive amount and the item audit. A rejected request has
     already returned above, so nothing here is conditional on validation. */
  const editStatements = [];

  /* COMPARE-AND-SWAP, FIRST STATEMENT IN THE BATCH (5.0H.11, finding 11).

     Atomicity was never the missing piece here — 5.0H.10 already made this
     edit all-or-nothing. What was missing is that TWO all-or-nothing edits can
     both read the same `before` row and both commit. The second one silently
     destroys the first one's decision, and worse, writes an `order_changes`
     row whose before_value was already stale when it was read: the audit trail
     then claims a transition that never happened.

     The token is `orders.revision`. Inserting into `order_cas` asserts the
     revision this edit was computed from; migration 0019's BEFORE INSERT
     trigger turns a stale assertion into RAISE(ABORT), which rolls the entire
     batch back. The loser mutates nothing at all and is told to reload.

     `expected_revision` from the client covers the long window — the Operator
     had the form open while someone else saved. Falling back to the revision
     we just read covers the short one — another writer commits between our
     SELECT and our batch. Both are real; the short one is the case whose
     false audit row makes it worst. */
  const expectedRevision = (body.expected_revision !== undefined && body.expected_revision !== null &&
                            body.expected_revision !== '')
    ? Math.round(Number(body.expected_revision))
    : Number(before.revision);
  if (!Number.isFinite(expectedRevision)) {
    return badRequest('expected_revision must be the revision number this edit was based on');
  }
  editStatements.push(db.prepare(
    `INSERT INTO order_cas (id, order_id, expected_revision, actor, intent, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(newId('ocas'), orderId, expectedRevision, actor.identity, 'ORDER_EDIT', ts));

  if (Object.keys(fields).length) {
    const sets = Object.keys(fields).map((k) => k + ' = ?').join(', ');
    editStatements.push(db.prepare(
      `UPDATE orders SET ${sets}, revision = revision + 1, updated_at = ? WHERE id = ?`)
      .bind(...Object.values(fields), ts, orderId));
  } else {
    /* An items-only edit changes the order just as much as a scalar one, so it
       moves the revision too — otherwise two concurrent item edits would both
       pass their CAS. */
    editStatements.push(db.prepare(
      `UPDATE orders SET revision = revision + 1, updated_at = ? WHERE id = ?`).bind(ts, orderId));
  }
  let itemPricing = null;
  if (pendingItems) {
    /* price-change-1: an order pinned to the list it was placed under keeps that list when its sheet is saved. */
    const stdNow = await pricingStandardsFor(db, { ...before, ...fields }, await getActiveStandards(db));
    itemPricing = priceItems(stdNow, pendingItems, {
      service: fields.service !== undefined ? fields.service : before.service,
      amountOverrideCents: fields.amount_override_cents !== undefined
        ? fields.amount_override_cents : before.amount_override_cents,
      atDoorDump: false,
      woodType: (await woodContext(db)).of({ ...before, ...fields })
    });
    const built = writeItemStatements(db, { orderId, items: pendingItems,
      actorId: actor.identity, standardsRev: stdNow.rev });
    editStatements.push(...built.statements);
    editStatements.push(amountStatement(db, orderId, itemPricing.amount_due_cents));
  }

  /* ROUTE-SAFETY EVIDENCE JOINS THE SAME BATCH (5.0H.10, finding 6).

     5.0H.9 committed the edit, then wrote order_changes + the re-approval
     exception + audit in a SECOND batch, and reported evidence_recorded:false
     when that failed. Truthful, but it meant a route-affecting package change
     could land with no re-approval exception — the route would look approved
     and current while the load had changed. Everything that makes the edit
     SAFE now commits with the edit or not at all.

     All of it is computed from state read BEFORE the batch: the stop, the
     change set, and whether re-approval is required. */
  /* ONE CURRENT STOP IS AUTHORITATIVE (5.0H.11, finding 11).

     This used to be `WHERE s.order_id = ?` with `.first()`, so an order that
     had ever been routed could hand back a stop from a canceled route or a
     finished week — and the re-approval exception would be attached to that
     dead stop, where no one would ever see it, while the live route stayed
     unflagged. Only a PENDING stop on a live route is a route someone is
     actually going to drive; the newest one wins if somehow there are two. */
  const stopBefore = await db.prepare(
    `SELECT s.id, r.id AS route_id, r.status, r.version, r.route_date FROM route_stops s
       JOIN routes r ON r.id = s.route_id
      WHERE s.order_id = ? AND s.status = 'PENDING' AND r.status != 'CANCELED'
      ORDER BY r.route_date DESC, s.created_at DESC LIMIT 1`
  ).bind(orderId).first();

  /* wood_type: an approved stop was stamped with the wood, so changing it asks for re-approval (wood-type-1). */
  const LOGISTICS_FIELDS = ['package', 'service', 'custom_pieces', 'address', 'time_commitment',
                            'time_window', 'planned_date', 'items', 'wood_type', 'standards_rev'];
  const preChanged = Object.keys(fields).filter(
    (k) => String(before[k] ?? '') !== String(fields[k] ?? ''));
  if (pendingItems && itemsBeforeFingerprint !== itemsFingerprint(pendingItems)) {
    preChanged.push('items');
  }
  /* The legacy fields a translated edit changed are still recorded under their own names. */
  if (legacyAfter) {
    for (const k of ['package', 'custom_pieces']) {
      if (body[k] !== undefined && String(before[k] ?? '') !== String(legacyAfter[k] ?? '')) preChanged.push(k);
    }
  }
  const preAffectsRoute = preChanged.some((k) => LOGISTICS_FIELDS.indexOf(k) !== -1);
  const preNeedsReapproval = !!(stopBefore && stopBefore.status === 'APPROVED' && preAffectsRoute);

  for (const k of preChanged) {
    const beforeVal = k === 'items' ? itemsBeforeFingerprint : before[k];
    const afterVal = k === 'items' ? itemsFingerprint(pendingItems)
      : (legacyAfter && (k === 'package' || k === 'custom_pieces') ? legacyAfter[k] : fields[k]);
    editStatements.push(db.prepare(
      `INSERT INTO order_changes (id, order_id, route_stop_id, field, before_value, after_value,
                                  affects_route, needs_reapproval, actor_type, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPERATOR', ?, ?)`
    ).bind(newId('chg'), orderId, stopBefore ? stopBefore.id : null, k,
      beforeVal === null || beforeVal === undefined ? null : String(beforeVal),
      afterVal === null || afterVal === undefined ? null : String(afterVal),
      LOGISTICS_FIELDS.indexOf(k) !== -1 ? 1 : 0, preNeedsReapproval ? 1 : 0, actor.identity, ts));
  }

  /* A CHANGED PRICE REACHES THE STOP THE DRIVER IS ALREADY HOLDING (livefix-2, 2026-10-11).

     The amount is not a LOGISTICS field, so an override edit on an approved day changed the order and
     nothing else: the stop kept the figure frozen at approval. Order dca677 was approved at $3.27 (the
     slip above), the owner corrected the override to $327.00 fifteen minutes later, and the stop, the
     Driver's payment page, the PAYMENT check and the revenue line all stayed on $3.27.

     The stop follows the order in this same batch. A driver's own count at the door
     (CORRECTION:) is evidence and is left alone, and a stop already COMPLETE is history: correcting
     one is the audited CORRECT RECORD path, not this. */
  const overrideChanged = fields.amount_override_cents !== undefined &&
    String(before.amount_override_cents ?? '') !== String(fields.amount_override_cents ?? '');
  /* An override that is SENT AGAIN unchanged also checks the stop (it only writes when they disagree), so
     saving dca677 once more repairs the stop that was frozen at $3.27 without anyone touching the database.
     It is not done for a blank override: that would reprice an approved stop at today's standards. */
  const overrideSent = fields.amount_override_cents !== undefined && fields.amount_override_cents !== null;
  let stopsRefrozen = [];
  if (overrideChanged || overrideSent) {
    const priceOrder = { ...before, ...fields };
    let wood;
    if (itemPricing) {
      wood = itemPricing.amount_due_cents;
    } else {
      const stdFor = before.standards_rev ? await getStandardsByRev(db, before.standards_rev) : await getActiveStandards(db);
      wood = (await canonicalPricing(db, priceOrder, stdFor, (await woodContext(db)).of(priceOrder))).amount_due_cents;
      /* Clearing an override restores the standard price on the order too, so the order and its stop agree. */
      if (fields.amount_override_cents === null && wood !== null && wood !== undefined) {
        editStatements.push(amountStatement(db, orderId, wood));
      }
    }
    priceOrder.amount_due_cents = wood;
    const refreeze = await pendingStopRefreezeStatements(db, {
      orderId, order: priceOrder, actor: actor.identity, reason: 'ORDER_OVERRIDE_EDIT', ts });
    editStatements.push(...refreeze.statements);
    stopsRefrozen = refreeze.stops;
  }

  if (preNeedsReapproval) {
    /* AT MOST ONE OPEN EXCEPTION PER STOP, DECIDED IN SQL (finding 11).

       A read followed by a conditional insert is one writer's logic. Two
       concurrent edits both read "no open exception" and both inserted, and
       then resolving one left the stop still flagged by the other — the
       Operator could not clear a route they had genuinely re-checked. The
       uniqueness is now in the statement AND in the schema (0019's partial
       unique index), so the second writer's whole batch aborts rather than
       leaving a second copy behind. */
    editStatements.push(db.prepare(
      `INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message, resolved, created_at)
       SELECT ?, ?, ?, 'WARN', 'ORDER_CHANGED_AFTER_APPROVAL', ?, 0, ?
        WHERE NOT EXISTS (
          SELECT 1 FROM exceptions
           WHERE route_stop_id = ? AND type = 'ORDER_CHANGED_AFTER_APPROVAL' AND resolved = 0)`
    ).bind(newId('exc'), stopBefore.id, orderId,
      'Changed after approval: ' + preChanged.join(', ') + ' — re-approve the route', ts,
      stopBefore.id));
  }

  if (isFinished) {
    editStatements.push(db.prepare(
      `INSERT INTO order_changes (id, order_id, route_stop_id, field, before_value, after_value,
                                  affects_route, needs_reapproval, actor_type, actor_id, created_at)
       VALUES (?, ?, ?, 'CORRECT_RECORD', NULL, ?, 0, 0, 'OPERATOR', ?, ?)`
    ).bind(newId('chg'), orderId, stopBefore ? stopBefore.id : null,
      String(body.correction_reason), actor.identity, ts));
  }

  editStatements.push(auditStatement(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'ORDER_EDITED',
    entityType: 'order', entityId: orderId,
    after: { changed: preChanged, needs_reapproval: preNeedsReapproval }
  }));

  /* CANCELLING AN ORDER CANCELS ITS WORK (5.0H.21, Part 1).

     This wrote `orders.order_status` and stopped. The route stop stayed PENDING
     on an approved route, so the driver's phone still listed the customer, the
     truck still carried their junior-equivalents in every capacity and reload
     calculation, and — proved by experiment before this change — the driver
     could COMPLETE them: a delivery recorded and a revenue line created for
     somebody who had cancelled.

     The stop is marked CANCELED in the SAME batch as the order, so the two can
     never disagree. It is not deleted: what was booked, and that it was called
     off, is part of the day's history and the Operator has to be able to see it.

     Work that has already happened is not cancelled by this. A COMPLETE stop
     keeps its status — a delivery that occurred is not undone by a later status
     change on the order, and unwinding one is an explicit, audited adjustment
     rather than a side effect of an edit. */
  const cancellingNow = fields.order_status !== undefined &&
    String(fields.order_status).toUpperCase() === 'CANCELED' &&
    String(before.order_status || '').toUpperCase() !== 'CANCELED';
  if (cancellingNow) {
    const reason = String(body.correction_reason || body.cancel_reason || '').trim() ||
      'Order cancelled';
    editStatements.push(db.prepare(
      `UPDATE route_stops
          SET status = 'CANCELED', canceled_at = ?, canceled_reason = ?, updated_at = ?
        WHERE order_id = ? AND status = 'PENDING'`
    ).bind(nowIso(), reason, nowIso(), orderId));
  }

  const failAt = testControlsEnabled(context.env)
    ? context.request.headers.get('X-HSF-Test-Fail-At') : null;
  if (failAt !== null && Number.isFinite(Number(failAt))) {
    editStatements.splice(Math.min(Number(failAt), editStatements.length), 0, db.prepare(
      `INSERT INTO order_items (id, order_id, package, quantity, seq, created_at, updated_at)
       VALUES (NULL, NULL, NULL, NULL, NULL, NULL, NULL)`));
  }

  try {
    if (editStatements.length) await db.batch(editStatements);
  } catch (err) {
    const msg = String((err && err.message) || err);
    /* The CAS trigger fired: someone else's edit landed first. This is not a
       server fault and not a partial write — the batch rolled back, so this
       order is exactly as the other Operator left it. */
    if (/RELOAD REQUIRED/i.test(msg)) {
      const now = await db.prepare(
        `SELECT revision, updated_at FROM orders WHERE id = ?`).bind(orderId).first();
      return fail(409, 'ORDER_REVISION_CONFLICT',
        'RELOAD REQUIRED — someone else changed this order while you had it open. ' +
        'Nothing you typed was saved. Reopen it to see their version, then redo your change.',
        { changed: false, expected_revision: expectedRevision,
          current_revision: now ? now.revision : null,
          their_edit_at: now ? now.updated_at : null });
    }
    return fail(500, 'EDIT_NOT_APPLIED',
      'Nothing was changed — the whole edit is applied together or not at all. ' + msg,
      { changed: false });
  }

  /* PAST THIS LINE THE EDIT IS COMMITTED. A failure while READING the result
     back must never be reported as a 500 — that tells the caller nothing
     happened when the packages have already changed, which is the same lie
     finding D described, one step later. Everything below is wrapped: on
     failure the response is a truthful 200 saying the edit landed and the
     detail could not be rebuilt. (Codex audit, 5.0H.9.) */
  let after;
  try {
    after = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(orderId).first();
  } catch (err) {
    return ok({ order_id: orderId, committed: true, detail_unavailable: true,
      changed: Object.keys(fields).concat(pendingItems ? ['items'] : []),
      note: 'The edit was saved. Reading it back failed, so this response cannot show ' +
        'the new detail — reopen the order. ' + String((err && err.message) || err) });
  }
  let pricing;
  try { pricing = await priceView(db, after); }
  catch (err) {
    return ok({ order: after, committed: true, pricing_unavailable: true,
      changed: Object.keys(fields).concat(pendingItems ? ['items'] : []),
      note: 'The edit was saved. The price view could not be rebuilt — reopen the order. ' +
        String((err && err.message) || err) });
  }

  /* The change history, the re-approval exception and the audit all landed in
     the SAME batch as the edit (finding 6) — see the note where they are built.
     `evidence_recorded` is gone from the response because required evidence is
     now part of the transaction and cannot be missing from a success. */
  const changedKeys = preChanged;
  const affectsRoute = preAffectsRoute;
  const needsReapproval = preNeedsReapproval;
  const stop = stopBefore;

  /* An edited or cancelled order changes what the day contains. Any date it is
     scheduled for — and any date it WAS scheduled for — needs a fresh plan. */
  {
    const { results: dates = [] } = await (async () => { try { return await db.prepare(
      `SELECT DISTINCT r.route_date, COALESCE(r.data_mode, 'PRODUCTION') AS dm
         FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE s.order_id = ?`
    ).bind(orderId).all(); } catch { return { results: [] }; } })();
    const touched = new Set(dates.map((d) => d.route_date + '|' + d.dm));
    for (const key of [before.requested_date, before.planned_date, fields.requested_date]) {
      if (key) touched.add(key + '|PRODUCTION');
    }
  }

  /* WHAT THE CANCELLATION ACTUALLY DID TO THE DAY (5.0H.21, Part 1).

     Setting a dropdown to CANCELED and getting a green tick tells the Operator
     the record changed. It does not tell them the thing they actually need to
     know: whether a driver is at this moment driving toward that address with
     the wood on the truck. The app can answer that — it knows whether the day
     was approved and whether the driver has started — and answering it is the
     difference between a cancellation being handled and a cancellation being
     recorded.

     Read after the commit, so it describes what is true rather than what was
     intended. A failure here cannot un-cancel anything, so it degrades to
     silence rather than turning a successful cancellation into an error. */
  let cancellation = null;
  if (cancellingNow) {
    try {
      const { results: affected = [] } = await db.prepare(
        `SELECT s.id, r.route_date, r.status AS route_status, d.display_name, d.phone,
                (SELECT COUNT(*) FROM completion_events e
                  WHERE e.route_stop_id IN (SELECT id FROM route_stops WHERE route_id = r.id)
                    AND e.event_type = 'COMPLETE') AS delivered_today
           FROM route_stops s
           JOIN routes r ON r.id = s.route_id
           LEFT JOIN drivers d ON d.id = r.driver_id
          WHERE s.order_id = ? AND s.status = 'CANCELED'`
      ).bind(orderId).all();

      const live = affected.filter((a) => String(a.route_status).toUpperCase() === 'APPROVED');
      const underway = live.find((a) => Number(a.delivered_today || 0) > 0);
      const who = live.length ? (live[0].display_name || 'the driver') : null;

      cancellation = {
        stops_canceled: affected.length,
        driver_name: who,
        /* The phone drops the stop on its next sync. Whether that has happened
           yet is the whole question, so it is stated rather than assumed. */
        driver_already_out: !!underway,
        what_to_do: !live.length
          ? 'Nobody was scheduled to deliver this, so there is nothing to undo.'
          : (underway
            ? who + ' has already started deliveries today. The stop will drop ' +
              'off their phone when it next syncs, but call them — do not assume ' +
              'the phone gets there first.'
            : who + ' has this day approved but has not started. The stop comes ' +
              'off their phone on their next sync.')
      };
    } catch { cancellation = null; }
  }

  /* THE ADDRESS MOVED, SO THE DRIVE HAS TO BE MEASURED AGAIN (5.0H.58, Phase 6).
   *
   * A quote is about ONE address. Editing the address and keeping the old
   * figure would be charging somebody for a drive nobody has made, or — the
   * expensive direction — treating a new address forty minutes further out as
   * though it were the one that was measured last week.
   *
   * Deliberately after the commit and deliberately swallowed: this is a
   * network call to Google, and a slow or failing map must not turn a saved
   * edit into a 500. The obligation is re-derived on every TODAY load anyway,
   * so a missed recompute here surfaces there rather than being lost. */
  let distance = null;
  if (changedKeys.indexOf('address') !== -1 && String(after.address || '').trim()) {
    try {
      const q = await quoteOrder(context.env, db, after, { force: true });
      distance = { state: q.quote.state, quote_version: q.version,
        minutes: q.quote.minutes, fee_cents: q.quote.surcharge_cents,
        why: q.quote.why,
        /* OS1: the same one-decision words the new-order response carries. */
        ...(distanceSummary(q.quote) || {}) };
      await raiseDistanceObligations(db);
    } catch { distance = { state: 'NEEDS_REVIEW', why: 'The new address could not be measured.',
      says: 'The new address could not be measured. Check it before Saturday.', needs_decision: true }; }
  }

  /* THE NEW ADDRESS IS CHECKED ON A MAP (address-truth-1). After the commit and swallowed, like the distance above:
     the town against the ZIP and one cached lookup. The old pin is dropped unless the new text is verified. */
  let addressCheck = null;
  if (changedKeys.indexOf('address') !== -1) {
    addressCheck = await checkOrderAddressQuietly(context.env, db, orderId,
      { request: context.request, addressChanged: true, force: true });
  }

  /* A CHANGE THAT TOUCHES A SENT ROUTE (P2R). A moved window, a cancellation,
     a package change: the repair is worked out now in the background. If it only
     reorders one driver's stops and keeps every promise, it applies itself;
     otherwise it waits for Lyle, already computed. */
  if (affectsRoute || cancellingNow) {
    const routeDate = after.planned_date || after.requested_date || before.planned_date || before.requested_date;
    await repairInBackground(context, routeDate,
      cancellingNow ? 'ORDER_CANCELLED' : (changedKeys.some((k) => /time_|window/.test(k)) ? 'WINDOW_CHANGED' : 'ORDER_CHANGED'),
      orderId);
  }
  /* STAFFING FOLLOWS THE DAY (CR1): recomputed in the background only if what it
     depends on changed. See staffing-refresh.mjs. */
  /* Staffing only: this request may start a route repair, and an event sync beside that solve
     takes the local runtime down (OCP1 gate). The feed catches up on the next TODAY load. */
  refreshStaffingInBackground(context, db);

  return ok({
    order: after, pricing, changed: changedKeys, distance,
    /* What the map said about a changed address (address-truth-1): VERIFIED, NEEDS_LOOK with the card's words, or
       NOT_CHECKED when the map could not be asked. Null when the address did not change. */
    address_check: addressCheck,
    affects_route: affectsRoute, needs_reapproval: needsReapproval,
    corrected_record: isFinished || false,
    correction_reason: isFinished ? String(body.correction_reason) : null,
    canceled: cancellingNow || false,
    cancellation,
    /* The approved stops whose frozen amount followed an override edit (livefix-2). */
    stops_amount_updated: stopsRefrozen.map((x) => ({ stop_id: x.stop_id, amount_cents: x.amount_cents })),
    amount_due_display: dollarStringFromCents(pricing.amount_due_cents)
  });
});
