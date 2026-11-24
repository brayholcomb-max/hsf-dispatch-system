/* POST /api/driver/events

   The driver's phone reports facts. Everything here is built around one rule:
   RETRYING MUST NEVER DUPLICATE A FACT. The phone generates event_id (a UUID)
   before the first attempt and reuses it for every retry; event_id is the
   primary key, so the second insert is ignored and the side effects are
   skipped entirely.

   Accepts one event or a batch (the offline queue flushes in batches):
     { event_id, route_stop_id, event_type, payload, client_created_at }
     { events: [ …same shape… ] }

   Every route_stop_id is verified to belong to the calling driver. A stop that
   is not theirs is reported as NOT_YOURS, never as "does not exist" — the
   response must not become a way to probe other drivers' routes. */

import { handler, ok, badRequest, unauthorized, forbidden, readJson, requireDb,
         testControlsEnabled }
  from '../../_lib/http.mjs';
import { driverGuard, DRIVER_ACTOR } from '../../_lib/auth.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { getStandardsByRev, priceStop, normalizeWoodType } from '../../_lib/standards.mjs';
import { AGREED_ORDER_COLUMNS, countedProductAtDoor, agreedPriceStatements, countedAsCustom, countRow } from '../../_lib/agreed-price.mjs';
import { customerAmountFor } from '../../_lib/price-truth.mjs';
import { deviationStatements } from '../../_lib/custom-count-review.mjs';
import { deliveryRevenueStatement, existingDeliveryRevenueId }
  from '../../_lib/revenue.mjs';

import { repairInBackground, deviationFromPlan, REPAIR_POLICY } from '../../_lib/route-repair-auto.mjs';
import { driverPaymentCustodyStatements } from '../../_lib/cash-custody.mjs';
import { isSplit, readSplitPayload, splitPartStatements, partsForStops, receivedFromParts } from '../../_lib/split-pay.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { routeIsBehind, writeInstant, quarantineDriverWrite, etClock } from '../../_lib/driver-day-guard.mjs';
import { businessDate } from '../../_lib/business-date.mjs';
import { deliveredFeeSettleStatements, releaseSettledFeeObligations } from '../../_lib/delivered-fee-settle.mjs';
import { recordExtraWorkStatements, liveExtraWork, parseMinutes } from '../../_lib/extra-work.mjs';
import { readDoorOutcome, closeAtDoorStatements } from '../../_lib/door-outcome.mjs';
import { doorLeadStatement } from '../../_lib/referral-followup.mjs';
import { readUndo, undoTooLate } from '../../_lib/step-undo.mjs';
/* Open a problem at most once per stop per type. A replayed event, or three
   payment corrections in a row, must not stack three identical alerts. */
/* ONE OPEN EXCEPTION PER STOP AND TYPE, AS A STATEMENT (5.0H.20, Part 1B).

   This used to read, then write, then return. Inside the event handler that is
   now a problem: the event receipt and every side effect commit as ONE
   transaction, and a write that ran on its own could land while the transaction
   around it aborted — or fail while the receipt stood. The duplicate check is a
   `WHERE NOT EXISTS` inside the insert, so the statement is self-contained and
   the database, not a prior read, decides whether it is the first one. */
function openProblemStatement(db, { stopId, orderId = null, type, severity, message }) {
  return db.prepare(
    `INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message,
                             resolved, created_at)
     SELECT ?, ?, ?, ?, ?, ?, 0, ?
      WHERE NOT EXISTS (SELECT 1 FROM exceptions
                         WHERE route_stop_id = ? AND type = ? AND resolved = 0)`
  ).bind(newId('exc'), stopId, orderId, severity, type, message || null, nowIso(),
    stopId, type);
}

/* Must stay in step with the types app.js actually mirrors — a type missing
   here is silently rejected as BAD_EVENT_TYPE and the fact never arrives. */
const EVENT_TYPES = new Set([
  'ARRIVED', 'PARKED', 'DELIVERED', 'PHOTO', 'PAYMENT', 'REVIEW', 'COMPLETE', 'EXCEPTION', 'NOTE',
  /* 5.0H.57: the driver has set off toward this customer. The phone has always
     known; the server never did, so a repair could reassign a customer
     somebody was already driving to. Recorded, with no side effects — it
     changes no status and moves no money; it exists so that EN_ROUTE work can
     be protected the way STARTED work is. */
  'STARTED_DRIVING',
  /* 5.0B: explicit exception-ish events the driver can report. */
  'RELOAD', 'CANCELLATION', 'COMPLAINT', 'DAMAGE', 'ORDER_CHANGE', 'CORRECTION',
  /* 5.0C: the rest of the connected Driver release's real actions. */
  'ETA_SENT', 'REVIEW_STATUS', 'HELP_RELOAD', 'ROUTE_COMPLETE',
  /* 5.0F: the optional barn load count. Raw observation only — it is what a
     driver counted onto the truck, never what was delivered, and it never
     rewrites a truck's recorded capacity on its own. */
  'LOAD_CHECK',
  /* live-dispatch-1: "Customer canceled / refused at the door" closes the stop with $0 and a reason
     (door-outcome.mjs); START UNLOAD and STACKED are coaching taps the speed report splits the stop with (no side
     effects: they change no status and move no money). */
  'DOOR_CANCELED', 'UNLOAD_STARTED', 'STACKED',
  /* driver-undo-1 (owner 2026-11-22, Ansel at the Sutherlands'): the driver took back a one-way tap ("I sent it",
     "I'm parked", "Start unloading"). Recorded beside the tap it names, never instead of it; no side effects; refused
     once the wood is delivered (_lib/step-undo.mjs). */
  'UNDO'
]);

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const batch = Array.isArray(body.events) ? body.events : [body];
  if (!batch.length) return badRequest('No events supplied');
  if (batch.length > 100) return badRequest('Send at most 100 events per request');

  const results = [];

  const materialDates = new Map();
  /* A report Lyle must hear about now (notify-lyle-1): a complaint, damage, or a payment that does
     not match. See the sync note at the end of this handler. */
  let raisedUrgentProblem = false;
  for (const ev of batch) {
    const eventId = String(ev.event_id || '').trim();
    const stopId = String(ev.route_stop_id || '').trim();
    const type = String(ev.event_type || '').toUpperCase().trim();

    if (!eventId) { results.push({ ok: false, code: 'MISSING_EVENT_ID' }); continue; }
    if (!EVENT_TYPES.has(type)) { results.push({ event_id: eventId, ok: false, code: 'BAD_EVENT_TYPE' }); continue; }

    /* Ownership check: the stop must be on a route belonging to this driver. */
    const stop = await db.prepare(
      `SELECT s.id, s.order_id, s.status, s.standards_rev, s.operational_snapshot_json, s.wood_type, s.door_outcome,
              COALESCE(s.data_mode, 'PRODUCTION') AS data_mode,
              r.driver_id, r.route_date, r.practice_session_id AS route_practice_session_id,
              s.finalized_amount_cents,
              o.customer_name, o.package, o.service, o.amount_due_cents,
              o.amount_override_cents, o.distance_state, o.distance_fee_cents, o.pricing_treatment, o.service_recovery_id,
              o.extra_work_cents
         FROM route_stops s
         JOIN routes r ON r.id = s.route_id
         JOIN orders o ON o.id = s.order_id
        WHERE s.id = ?`
    ).bind(stopId).first();

    /* A CANCELLED CUSTOMER CANNOT BE WORKED (5.0H.21, Part 1).

       The phone works offline and replays what it queued. A customer cancelled
       while the driver was in a dead spot must not be deliverable when it
       reconnects — before this, the replay was accepted, the stop was marked
       COMPLETE and a revenue line was written for somebody who had called off.

       The answer is a REFUSAL the phone can act on, not silence: the driver is
       told the customer cancelled so they know why the stop vanished, and the
       0029 triggers enforce the same thing at the database in case this read
       and the cancellation cross. */
    if (stop && String(stop.status).toUpperCase() === 'CANCELED' && type === 'DOOR_CANCELED' &&
        stop.driver_id === who.driverId) {
      /* HSF canceled it first (the Operator, as on 11/7); the driver's door outcome and reason are still the record of
         what happened at the door, so they are added to the closed stop. Nothing else moves. */
      const said = readDoorOutcome(ev.payload || {});
      if (!said.error) {
        const ts = nowIso();
        await db.batch(closeAtDoorStatements(db, { stop, outcome: said.outcome, reason: said.reason, by: 'DRIVER', ts,
          name: stop.customer_name })).catch(() => null);
      }
      results.push({ event_id: eventId, ok: true, status: 'ALREADY_CANCELED' });
      continue;
    }
    if (stop && String(stop.status).toUpperCase() === 'CANCELED') {
      results.push({ event_id: eventId, ok: false, code: 'STOP_CANCELED',
        retry: false,
        message: String(stop.door_outcome || '') === 'MOVED'
          ? (stop.customer_name || 'That customer') + ' was moved to another day. This stop is no longer on your route today.'
          /* day-recovery-1: the stop went to another driver (or waits for one) because this driver is out. */
          : String(stop.door_outcome || '') === 'DRIVER_OUT'
          ? (stop.customer_name || 'That customer') + ' is going to another driver. This stop is no longer on your route today.'
          : (stop.customer_name || 'That customer') + ' cancelled. This stop ' +
          'is no longer on your route — do not deliver to them.' });
      continue;
    }

    /* A STOP A RE-PLAN REMOVED (P2R). The tombstone says whose it was and which
       order; if that order was cancelled, the phone gets the precise terminal
       answer it would have had before the re-plan. Otherwise it is told the stop
       left its route — also terminal, also with a reason. */
    if (!stop) {
      const tomb = await db.prepare(
        `SELECT t.driver_id, t.order_id, o.order_status, o.customer_name
           FROM route_stop_tombstones t LEFT JOIN orders o ON o.id = t.order_id
          WHERE t.stop_id = ?`).bind(stopId).first().catch(() => null);
      if (tomb && tomb.driver_id === who.driverId) {
        const cancelled = String(tomb.order_status || '').toUpperCase() === 'CANCELED';
        /* move-stop-1: the office moved it to another driver (MOVE A STOP), said as that. */
        const moved = !cancelled && await db.prepare(`SELECT 1 AS x FROM stop_moves WHERE from_stop_id = ? LIMIT 1`)
          .bind(stopId).first().catch(() => null);
        results.push({ event_id: eventId, ok: false,
          code: cancelled ? 'STOP_CANCELED' : 'STOP_REMOVED', retry: false,
          message: cancelled
            ? (tomb.customer_name || 'That customer') + ' cancelled. This stop is no longer on ' +
              'your route — do not deliver to them.'
            : moved
            ? (tomb.customer_name || 'That customer') + ' is going to another driver. This stop is no longer on your route today.'
            : 'This stop was moved off your route when the day was re-planned. Check your ' +
              'updated route before going there.' });
        continue;
      }
    }

    if (!stop || stop.driver_id !== who.driverId) {
      results.push({ event_id: eventId, ok: false, code: 'NOT_YOURS' });
      continue;
    }

    const payloadJson = ev.payload === undefined ? null : JSON.stringify(ev.payload);
    const received = nowIso();

    /* RECEIPT AND SIDE EFFECTS COMMIT TOGETHER, OR NOT AT ALL (5.0H.20, Part 1B).

       This used to INSERT OR IGNORE the event, check the changes count, and
       then run the side effects one statement at a time. If any of those failed
       — a payment row, a completion, a ledger line — the event row remained,
       and the phone's retry was answered DUPLICATE_IGNORED. The system said
       "already processed" about a delivery that had not been recorded, and no
       amount of retrying could ever recover it. That is the worst kind of bug
       this app can have: money and a customer, lost silently, by a mechanism
       designed to be safe.

       The event row is now written in the SAME batch as everything it causes.
       Because `db.batch` is transactional in D1, the row exists if and only if
       the side effects committed — so its presence is now a truthful answer to
       "has this been processed", which it never was before.

       Two phones replaying the same event both build a batch; the event_id
       primary key means the second aborts entirely rather than applying
       anything twice. */
    const already = await db.prepare(
      `SELECT event_id FROM completion_events WHERE event_id = ?`).bind(eventId).first();
    if (already) {
      results.push({ event_id: eventId, ok: true, status: 'DUPLICATE_IGNORED' });
      continue;   // the row only exists if its side effects committed
    }

    /* A TAP FOR A DELIVERY THAT IS ALREADY DONE, ON A DAY THAT IS OVER (livefix-2, 2026-10-11).

       On 10/11 at 2:04 PM Warrick's phone wrote ETA_SENT and STARTED_DRIVING against his SATURDAY first stop
       (route 10/10, all four stops COMPLETE and day-closed). driver-day-guard-1 covers load events, departures
       and day closes; this endpoint, which takes every other tap, was never asked the question. The stop
       belongs to the driver, so the write was accepted, a finished delivery grew a second ETA text and a
       second "driving" tap, and TODAY read it as a driver already on the road to somebody he had delivered.

       A COMPLETE stop whose route's day is before the day the phone says this happened on takes no more
       taps. The answer is a REFUSAL the phone can act on (retry:false, fetch_route:true: its route is a
       day behind, so it asks for today's), and the write is NOT thrown away: it is kept whole as a
       quarantined driver event, an owner card on PROBLEMS plus an audit row with everything the phone sent,
       exactly as the load-event guard keeps its own. The day a tap belongs to is the phone's own clock in
       Georgia (a clock claiming the future is not believed), so a Saturday tap that reaches the server on
       Monday still belongs to Saturday and goes through. */
    if (String(stop.status).toUpperCase() === 'COMPLETE' && Number.isFinite(Date.parse(String(ev.client_created_at || '')))) {
      /* Only a tap that CARRIES its own time is judged: the phone queue stamps every event, and a write with no
         time says nothing about which day it belongs to (a receipt a day later is not evidence of a day later). */
      const happened = writeInstant(ev.client_created_at, received);
      const writeDayIs = businessDate(Date.parse(happened.at));
      if (routeIsBehind({ route_date: stop.route_date, data_mode: stop.data_mode,
                          practice_session_id: stop.route_practice_session_id }, writeDayIs)) {
        const nameRow = await db.prepare(`SELECT display_name FROM drivers WHERE id = ?`)
          .bind(who.driverId).first().catch(() => null);
        const first = String((nameRow && nameRow.display_name) || 'A driver').trim().split(/\s+/)[0];
        const q = await quarantineDriverWrite(db, {
          kind: 'STOP_EVENT', driverId: who.driverId,
          route: { id: null, route_date: stop.route_date }, day: writeDayIs,
          at: happened.at, basis: happened.basis, reason: 'STOP_ALREADY_COMPLETE_ON_A_PAST_ROUTE',
          writeKey: eventId,
          payload: { event_id: eventId, route_stop_id: stopId, event_type: type, payload: ev.payload === undefined ? null : ev.payload,
            client_created_at: ev.client_created_at || null, received_at: received },
          message: first + '\u2019s phone sent ' + type.replace(/_/g, ' ') + ' at ' + etClock(happened.at) +
            ' for a stop on the ' + stop.route_date + ' route that was already finished. ' +
            'Nothing was changed. The phone was probably still holding that day\u2019s route; it has been told to ' +
            'fetch today\u2019s. If ' + first + ' worked on ' + writeDayIs + ', check that day\u2019s deliveries and hours.'
        });
        results.push({ event_id: eventId, ok: false, code: 'STOP_DAY_OVER', retry: false, fetch_route: true,
          route_date: stop.route_date, quarantine_id: q.id,
          message: 'That stop was finished on ' + stop.route_date + ', and this is ' + writeDayIs +
            '. Nothing was recorded. Open your route again to get today\u2019s stops.' });
        continue;
      }
    }

    /* A TAKE-BACK, ONLY BEFORE THE DELIVERY (driver-undo-1). A tap that cannot be undone, or a stop whose wood is
       already delivered, is a terminal refusal in words: nothing is written and the phone stops sending it. */
    if (type === 'UNDO') {
      const u = readUndo(ev.payload);
      if (u.error) {
        results.push({ event_id: eventId, ok: false, code: u.error, retry: false, message: u.message });
        continue;
      }
      if (await undoTooLate(db, stopId, stop.status)) {
        results.push({ event_id: eventId, ok: false, code: 'UNDO_TOO_LATE', retry: false,
          message: 'The wood for ' + (stop.customer_name || 'this customer') + ' is already recorded as delivered, so ' +
            'that step stands. Nothing was changed. Call the office if something is wrong.' });
        continue;
      }
    }

    /* Every write this event causes, collected and committed as one. A plain
       INSERT, not OR IGNORE: a concurrent duplicate must abort the batch. */
    const fx = [db.prepare(
      `INSERT INTO completion_events
         (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(eventId, stopId, type, payloadJson, ev.client_created_at || null, received)];

    const p = ev.payload || {};
    /* Set when a driver's final custom piece count reprices the order, so the
       ledger and the payment check use the same figure the customer owes. */
    let repricedCents = null;

    /* EXTRA WORK BY THE HOUR, TIMED AT THE DOOR (extra-work-hourly-1, migration 0116). The phone sends the minutes with
       the payment and again with the completion (`extra_work_minutes`, `extra_work_source` TIMER | TYPED). They are
       recorded through the one writer (_lib/extra-work.mjs) in THIS event's batch: the line's minutes and charge, the
       order's charge, the order's other collecting stops and (on a PAYMENT) a revenue line that already exists. This
       stop's own amount moves here, by the same difference, unguarded, so a custom count repriced earlier in this batch
       keeps its count AND gains the work; the COMPLETE below books its ledger line with the same difference. A replay
       of the same minutes is unchanged and writes nothing. */
    let extraDelta = 0;
    if ((type === 'PAYMENT' || type === 'COMPLETE') && p.extra_work_minutes !== undefined && p.extra_work_minutes !== null &&
        p.extra_work_minutes !== '' && parseMinutes(p.extra_work_minutes) !== null) {
      const xw = await recordExtraWorkStatements(db, { orderId: stop.order_id, minutes: p.extra_work_minutes,
        source: String(p.extra_work_source || '').toUpperCase() === 'TYPED' ? 'TYPED' : 'TIMER',
        actorType: DRIVER_ACTOR, actorId: who.driverId, stopId, ts: received,
        skipStopId: stopId, skipLedger: type === 'COMPLETE' });
      if (xw.statements && xw.statements.length) {
        fx.push(...xw.statements);
        extraDelta = xw.delta_cents || 0;
        if (extraDelta !== 0) {
          fx.push(db.prepare(
            `UPDATE route_stops
                SET finalized_amount_cents = finalized_amount_cents + ?,
                    finalized_basis = CASE WHEN status = 'COMPLETE' OR COALESCE(finalized_basis, '') LIKE 'CORRECTION:%'
                                           THEN 'CORRECTION:extra-work' ELSE 'EXTRA_WORK:' || ? END,
                    finalized_at = ?, updated_at = ?
              WHERE id = ? AND finalized_amount_cents IS NOT NULL AND finalized_amount_cents + ? >= 0`
          ).bind(extraDelta, String(p.extra_work_source || 'TIMER').toUpperCase() === 'TYPED' ? 'TYPED' : 'TIMER',
            received, received, stopId, extraDelta));
        }
      }
    }

    if (type === 'PAYMENT') {
      /* ONE DELIVERY PAID TWO WAYS (split-pay-1, Ansel Dalvane 11/24, Barbridge: cash and Venmo). The phone sends
         method SPLIT with its lines and the tip once; pricing.js splitPayment (the phone ran the same call) says HSF's
         part of each. The stop's payment row then holds HSF's total and the tip as always, the parts go to
         payment_parts, and only the physical part goes into the driver's cash. A split the rule cannot read is refused
         by name (retry: false), never booked as something else. */
      const split = isSplit(p.method) ? readSplitPayload(p) : null;
      if (split && !split.ok) {
        results.push({ event_id: eventId, ok: false, code: 'SPLIT_NOT_VALID', retry: false,
          message: 'That split payment could not be read (' + split.problem + '). Nothing was recorded. ' +
            'Open the payment again and say each way they paid, or call the office.' });
        continue;
      }
      if (split) {
        p.verified_amount_cents = split.amount_cents;
        p.tip_cents = split.tip_cents;
        fx.push(...splitPartStatements(db, { stopId, orderId: stop.order_id, split, eventId, ts: received, newId }));
      } else if (((await partsForStops(db, [stopId])).get(stopId) || []).length) {
        /* Split first, then one way after all: the parts he said before stand down (a part the office checked stays). */
        fx.push(db.prepare(
          `UPDATE payment_parts SET status = 'SUPERSEDED', updated_at = ?
            WHERE route_stop_id = ? AND status = 'LIVE' AND reconciliation_status <> 'RECONCILED'
              AND COALESCE(custody_state, '') <> 'RECEIVED'`).bind(received, stopId));
      }
      /* A NEGATIVE COLLECTION IS NOT A COLLECTION.

         `money.js` refuses these; this path did not, and it is the one a phone
         uses. A driver typing "-50" into the amount field produced
         verified_amount_cents = -5000, which makes collected revenue negative,
         inflates outstanding, and leaves a balance nothing can attribute. The
         value is dropped rather than stored, and the payment is treated as
         having no figure — which is the honest reading of an impossible one,
         and which the FLAGGED status below already handles.
         (Codex audit round 4, 5.0H.21.) */
      const rawCents = (p.verified_amount_cents === null || p.verified_amount_cents === undefined || p.verified_amount_cents === '')
        ? null : Math.round(Number(p.verified_amount_cents));
      const cents = (rawCents !== null && (!Number.isFinite(rawCents) || rawCents < 0))
        ? null : rawCents;
      const method = p.method ? String(p.method).toUpperCase() : '';
      fx.push(db.prepare(
        /* THE TIP IS THE DRIVER'S AND WAS BEING THROWN AWAY.

           `payment_status.tip_cents` has existed since 0021 and nothing ever
           wrote it, so a tip a driver typed into the phone reached the server
           and vanished. The money screen has a tips line; it read zero forever.
           These are kids doing this for money — dropping the tip is the one
           error here that costs a person directly. (Codex audit, 5.0H.21.) */
        `INSERT INTO payment_status (route_stop_id, method, verified_amount_cents,
                                     tip_cents, reconciliation_status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(route_stop_id) DO UPDATE SET
           method = excluded.method,
           verified_amount_cents = excluded.verified_amount_cents,
           /* A retry that omits the tip must not erase a tip already banked. */
           tip_cents = MAX(payment_status.tip_cents, excluded.tip_cents),
           reconciliation_status = excluded.reconciliation_status,
           updated_at = excluded.updated_at`
      ).bind(
        stopId,
        p.method ? String(p.method).toUpperCase() : null,
        (cents === null || isNaN(cents)) ? null : cents,
        /* Same rule for the tip: a negative one is not a tip. */
        (() => { const t = Math.round(Number(p.tip_cents) || 0);
                 return Number.isFinite(t) && t > 0 ? t : 0; })(),
        /* An unverified electronic amount is flagged, never quietly counted. */
        (p.method && String(p.method).toUpperCase() !== 'UNPAID' && (cents === null || isNaN(cents)))
          ? 'FLAGGED' : 'PENDING',
        received
      ));

      /* HSF CASH THE DRIVER NOW CARRIES (CR1): recorded in the custody ledger the
         moment it is reported, in this same batch — not only at FINISH DAY. */
      /* split-pay-1: only the cash (or check) part of a split is in his hand; a split with none voids what he said before. */
      const physSplit = split ? split.parts.filter((x) => x.method === 'CASH' || x.method === 'CHECK') : null;
      const physCents = physSplit ? physSplit.reduce((n, x) => n + x.amount_cents, 0) : null;
      fx.push(...driverPaymentCustodyStatements(db, split
        ? { stopId, method: physCents > 0 ? (physSplit.some((x) => x.method === 'CASH') ? 'CASH' : 'CHECK') : 'SPLIT',
            cents: physCents > 0 ? physCents : null, newId, ts: received }
        : { stopId, method, cents: (cents === null || isNaN(cents)) ? null : cents, newId, ts: received }));

      /* LOUD: money that may need chasing. Quiet: everything that is fine. */
      /* PAY LATER (pay-later-1, owner 2026-11-07): still UNPAID in payment_status, so still owed and never counted as
         paid, but NOT an unpaid-at-the-door problem: the driver said the customer is paying later and texts the pay link.
         The Operator shows it as awaiting payment; Lyle follows up after 24 hours with nothing recorded (pay-later.mjs). */
      const payLater = method === 'UNPAID' && (p.pay_later === true || String(p.payment_state || '').toUpperCase() === 'PAY_LATER' ||
        String(p.unpaid_reason || '').toUpperCase() === 'NOT_HOME_PAY_LATER');
      if (payLater) {
        /* Picked after a plain "Didn't pay" on the same stop: that alarm no longer stands. */
        fx.push(db.prepare(
          `UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = 'SYSTEM', resolution_note = ?
            WHERE route_stop_id = ? AND type = 'UNPAID' AND resolved = 0`
        ).bind(received, 'The driver changed it to: customer not home, paying later', stopId));
      } else if (method === 'UNPAID') {
        fx.push(openProblemStatement(db, {
          stopId, orderId: stop.order_id, type: 'UNPAID', severity: 'CRITICAL',
          message: 'Driver reported UNPAID'
        }));
      } else if ((method === 'VENMO' || method === 'ZELLE') && (cents === null || isNaN(cents))) {
        fx.push(openProblemStatement(db, {
          stopId, orderId: stop.order_id, type: 'PAYMENT_UNVERIFIED', severity: 'WARN',
          message: method + ' reported without a verified amount'
        }));
      } else if (cents !== null && !isNaN(cents)) {
        /* MISMATCH AGAINST WHAT THE CUSTOMER WAS ACTUALLY ASKED FOR.

           This repriced from `orders.amount_due_cents`, which the Operator can
           edit after the day is approved. So an edit that had not been
           re-approved — a price the driver was never shown — became the number
           the collection was judged against, and collecting exactly the amount
           on the phone raised a money alarm. The finalized amount is what was
           sent to the phone, so that is what a collection is compared with.
           Repricing stays as the fallback for stops finalized before 0030.
           (Codex audit, 5.0H.21.) */
        const stopRow = await db.prepare(
          `SELECT s.standards_rev, s.finalized_amount_cents, s.wood_type,
                  o.package, o.service, o.amount_due_cents,
                  o.amount_override_cents, o.distance_state, o.distance_fee_cents, o.pricing_treatment, o.service_recovery_id,
                  o.extra_work_cents, ${AGREED_ORDER_COLUMNS}
             FROM route_stops s JOIN orders o ON o.id = s.order_id WHERE s.id = ?`
        ).bind(stopId).first();
        if (stopRow) {
          const std = await getStandardsByRev(db, stopRow.standards_rev);
          /* A CUSTOM COUNT REPORTED WITH THE PAYMENT REPRICES BEFORE IT JUDGES.

             The repricing runs on the COMPLETE event, and the phone sends
             PAYMENT first — with the final piece count already in it. So a
             driver who counted 14 pieces instead of 12 and collected the
             correct new total was compared against the OLD frozen amount, and a
             PAYMENT_MISMATCH was opened that the completion then never closed.
             The Operator chases a discrepancy that does not exist, on the
             orders that are hardest to check by hand.

             When the count is in this payload and the order is CUSTOM, the
             comparison uses what that count is worth. (Codex audit round 5.) */
          /* ...WITH THE SERVICE RECORDED AT THE DOOR (LD-6): see priceCountedCustom. */
          /* ...AND AN AGREED PRICE WINS (price-photo-1, Lambeth 11/7): the count is judged by pricing.js
             agreedCountedCents, the phone's own call, so collecting the agreed $202 for 140 pieces is right. */
          /* ...AND A PACKAGE SWITCHED TO CUSTOM AT THE DOOR IS ONE TOO (move-stop-1; Pagett 11/22: the order still said
             MIXED, so $357.94 collected for 166 was judged against the old $490). See countedAsCustom. */
          const countedNow = countedAsCustom(stopRow, p) &&
            p.custom_pieces !== undefined && p.custom_pieces !== null && p.custom_pieces !== ''
              ? countedProductAtDoor(std, countRow(stopRow, p), p).product_cents
              : null;

          const due = countedNow !== null
            ? countedNow
            : (stopRow.finalized_amount_cents !== null &&
               stopRow.finalized_amount_cents !== undefined
              ? Number(stopRow.finalized_amount_cents)
              : priceStop(std, {
                  pkg: stopRow.package, service: stopRow.service,
                  customPieces: p.custom_pieces || null,
                  amountOverrideCents: stopRow.amount_due_cents, atDoorDump: !!p.at_door_dump
                }).amount_due_cents);
          /* AN ACCEPTED LONG-DISTANCE FEE (CR1): a price worked out here (a count in
             this payload, or a legacy stop) is the wood; the customer also owes an
             accepted fee. A finalized amount already includes it. */
          /* ...plus extra work timed in THIS payment (extra-work-hourly-1): read before this batch, so it is added. */
          const owed = ((countedNow !== null || stopRow.finalized_amount_cents === null ||
                        stopRow.finalized_amount_cents === undefined)
            ? customerAmountFor(stopRow, { product: due }).customer_amount_cents : due) + extraDelta;
          if (owed && cents !== owed) {
            raisedUrgentProblem = true;
            fx.push(openProblemStatement(db, {
              stopId, orderId: stop.order_id, type: 'PAYMENT_MISMATCH', severity: 'WARN',
              message: 'Collected ' + (cents / 100).toFixed(2) + ' vs due ' + (owed / 100).toFixed(2)
            }));
          }
        }
      }
    }

    /* A driver's final custom piece count reprices everything from that stop's
       stamped standards revision — total, dump discount, amount due.

       WITH THE SERVICE THE DRIVER RECORDED, NOT THE ONE THE ORDER WAS PLACED WITH
       (LD-6, 2026-09-29). This priced the count with `o.service`, so a customer
       who pre-selected DUMPED and had it stacked at the door was booked at the
       discounted price while the phone collected the full one — and the payment
       check above opened a PAYMENT_MISMATCH the phone had not caused. Who may
       change the service at the door is unchanged (the driver, recorded, no
       approval); the price now follows the recorded final service, through the
       same pricing.js rule the phone uses. The order's pre-selected service is
       left as it was placed: it is what decides whether a dump earns the
       discount. */
    if ((type === 'DELIVERED' || type === 'COMPLETE' || type === 'CORRECTION') &&
        p.custom_pieces !== undefined && p.custom_pieces !== null && p.custom_pieces !== '') {
      const stopRow = await db.prepare(
        `SELECT s.standards_rev, s.order_id, s.wood_type, o.package, o.service, o.amount_due_cents,
                o.amount_override_cents, o.distance_state, o.distance_fee_cents, o.pricing_treatment, o.service_recovery_id,
                o.extra_work_cents, ${AGREED_ORDER_COLUMNS}
           FROM route_stops s JOIN orders o ON o.id = s.order_id WHERE s.id = ?`
      ).bind(stopId).first();
      if (stopRow && countedAsCustom(stopRow, p)) {
        const std = await getStandardsByRev(db, stopRow.standards_rev);
        /* ...AND WITH THE WOOD HE SAID AT THE DOOR (wood-type-1, 2026-10-24): Mexican or normal, the
           same wood the phone priced the count with; else the wood approval stamped on the stop. */
        /* ...AND THE AGREED PRICE WINS (price-photo-1, owner 11/9; Lambeth 11/7 paid $253.72 for a $202 agreement).
           `priced` stays the count's own price (orders.amount_due_cents, the wood); the CUSTOMER AMOUNT below is the
           agreed rule's product (agreed-price.mjs), and the open item says both figures when they differ. */
        const atDoor = countedProductAtDoor(std, countRow(stopRow, p), p);
        const priced = atDoor.priced;
        fx.push(db.prepare(`UPDATE orders SET amount_due_cents = ?, updated_at = ? WHERE id = ?`)
          .bind(priced.amount_due_cents, received, stopRow.order_id));
        /* AND THE LEDGER MUST USE THE NEW PRICE (5.0H.20).

           A driver's final custom piece count reprices the order. The COMPLETE
           branch below then took the amount from the FROZEN approval snapshot,
           so the sale was recorded at the old value while the money collected
           was the new one — captured revenue quietly wrong on exactly the orders
           that are hardest to check. Carried across so both use one number. */
        /* + extra work timed in this same event (extra-work-hourly-1): stopRow was read before this batch. */
        repricedCents = customerAmountFor(stopRow, { product: atDoor.product_cents }).customer_amount_cents + extraDelta;
        /* And it becomes the one downstream figure, in the same batch. */
        fx.push(db.prepare(
          `UPDATE route_stops
              SET finalized_amount_cents = ?, finalized_basis = ?, finalized_at = ?,
                  updated_at = ?
            WHERE id = ?`
        ).bind(repricedCents, 'CORRECTION:driver-custom-count',
          received, received, stopId));
        /* The stop remembers the wood it was counted as, so the books, the money screen and a later
           re-approval read the same wood the price came from. */
        if (priced.final_wood_type && priced.final_wood_type !== (stopRow.wood_type || null) &&
            (p.wood_type || stopRow.wood_type)) {
          fx.push(db.prepare(`UPDATE route_stops SET wood_type = ? WHERE id = ?`)
            .bind(priced.final_wood_type, stopId));
        }
        /* wood-at-barn-1: a wood he said at the door is his, and a re-approval keeps it (wood_source DOOR). */
        if (normalizeWoodType(p.wood_type)) {
          fx.push(db.prepare(`UPDATE route_stops SET wood_source = 'DOOR', wood_said_at = ? WHERE id = ?`)
            .bind(received, stopId));
        }

        /* FAR FROM THE ESTIMATE, A PERSON IS TOLD (LD-3 review flag). Policy-neutral: the
           price above stands exactly as the count made it and nothing is blocked; Lyle gets a
           WARN review item carrying the estimate, the count and this amount. Same batch, so the
           flag exists if and only if the repricing does. See _lib/custom-count-review.mjs. */
        let snapNow = {};
        try { snapNow = stop.operational_snapshot_json ? JSON.parse(stop.operational_snapshot_json) : {}; } catch { snapNow = {}; }
        fx.push(...deviationStatements(db, { stopId, orderId: stopRow.order_id, snap: snapNow,
          countedPieces: Number(p.custom_pieces), proposedCents: repricedCents, newId, ts: received }));
        fx.push(...agreedPriceStatements(db, { stopId, orderId: stopRow.order_id, rule: atDoor.rule, newId, ts: received }));
      }
    }

    /* THE WOOD A PACKAGE WAS STACKED IN, SAID AT THE DOOR (wood-early-1, owner 2026-10-26). The phone asks "Which wood
       are you stacking?" before the stacking and sends that answer as wood_type with wood_said DOOR. A package's price
       never changes with the wood; the stop just remembers which wood it was, like a custom stop's count does, so the
       books and a re-approval read what was really stacked. Nothing is written for an older phone (no wood_said). */
    if ((type === 'DELIVERED' || type === 'COMPLETE') && p.wood_said === 'DOOR' && normalizeWoodType(p.wood_type) &&
        stop && String(stop.package || '').toUpperCase() !== 'CUSTOM') {
      fx.push(db.prepare(`UPDATE route_stops SET wood_type = ?, wood_source = 'DOOR', wood_said_at = ? WHERE id = ?`)
        .bind(normalizeWoodType(p.wood_type), received, stopId));
    }

    /* Explicit problem-worthy driver reports. */
    const PROBLEMATIC = {
      RELOAD: ['RELOAD', 'WARN', 'Driver needs a reload / ran short of wood'],
      CANCELLATION: ['CANCELLATION', 'CRITICAL', 'Customer canceled'],
      COMPLAINT: ['COMPLAINT', 'CRITICAL', 'Customer complaint reported'],
      DAMAGE: ['DAMAGE', 'CRITICAL', 'Damage or safety issue reported']
    };
    if (PROBLEMATIC[type]) {
      const [t, sev, msg] = PROBLEMATIC[type];
      if (t === 'COMPLAINT' || t === 'DAMAGE') raisedUrgentProblem = true;
      fx.push(openProblemStatement(db, {
        stopId, orderId: stop.order_id, type: t, severity: sev,
        message: p.message ? String(p.message) : msg
      }));
    }

    /* CLOSED AT THE DOOR (live-dispatch-1): the stop is CANCELED with $0 and the reason, the order is canceled, and the
       Operator gets one card. In THIS event's batch, after its receipt (the receipt goes in while the stop is still
       PENDING, so 0031's trigger lets it in; the stop is then closed). A completed stop is refused by the guard below. */
    if (type === 'DOOR_CANCELED') {
      const said = readDoorOutcome(p);
      if (said.error || String(stop.status).toUpperCase() !== 'PENDING') {
        results.push({ event_id: eventId, ok: false, code: said.error ? 'BAD_DOOR_OUTCOME' : 'STOP_NOT_OPEN', retry: false,
          message: said.error || 'That stop is already finished, so it cannot be canceled at the door. Tell HSF.' });
        continue;
      }
      const nameRow = await db.prepare(`SELECT display_name FROM drivers WHERE id = ?`).bind(who.driverId).first()
        .catch(() => null);
      fx.push(...closeAtDoorStatements(db, { stop, outcome: said.outcome, reason: said.reason, by: 'DRIVER', ts: received,
        name: stop.customer_name, driverName: nameRow && nameRow.display_name }));
    }

    /* An order change is only a problem when it actually moves logistics or
       money. A routine upgrade the driver already handled stays informational. */
    if ((type === 'ORDER_CHANGE' || type === 'CORRECTION') &&
        (p.affects_logistics === true || p.affects_money === true)) {
      fx.push(openProblemStatement(db, {
        stopId, orderId: stop.order_id, type: 'ORDER_CHANGE_AFFECTS_PLAN', severity: 'WARN',
        message: p.message ? String(p.message) : 'Order change affects route timing or money'
      }));
    }

    if (type === 'EXCEPTION') {
      fx.push(db.prepare(
        `INSERT INTO exceptions (id, route_stop_id, severity, type, message, resolved, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      ).bind(
        newId('exc'), stopId,
        String(p.severity || 'WARN').toUpperCase(),
        String(p.type || 'DRIVER_REPORTED'),
        p.message ? String(p.message) : null,
        received
      ));
    }

    if (type === 'COMPLETE') {
      /* ONE TRIP OF A SPLIT ORDER IS NOT THE ORDER (order-split-trips-1). The order is delivered when
         its LAST open trip is: the statement below only marks it COMPLETED when no other live stop of
         it is still to do, which is every unsplit order. An earlier trip collects nothing, so it books
         no revenue line and settles no fee — the trip that collects does both, once. */
      let tripSnap = {};
      try { tripSnap = stop.operational_snapshot_json ? JSON.parse(stop.operational_snapshot_json) : {}; } catch { tripSnap = {}; }
      const earlierTrip = !!(tripSnap && tripSnap.visit && Number(tripSnap.visit.count) > 1 && !tripSnap.visit.final);
      fx.push(db.prepare(`UPDATE route_stops SET status = 'COMPLETE', updated_at = ? WHERE id = ?`)
        .bind(received, stopId));
      fx.push(db.prepare(
        `UPDATE orders SET order_status = 'COMPLETED', updated_at = ?
          WHERE id = ? AND NOT EXISTS (
            SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
             WHERE s.order_id = ? AND s.id != ? AND s.status = 'PENDING' AND r.status != 'CANCELED')`)
        .bind(received, stop.order_id, stop.order_id, stopId));
      /* A DELIVERED ORDER IS NOT WAITING ON A FEE (5.0H.120.6): a long-distance decision nobody settled is waived in
         this same batch ("Delivered before a fee was agreed; no fee charged"). Money is not touched. */
      if (!earlierTrip) for (const st of deliveredFeeSettleStatements(db, stop.order_id, { ts: received })) fx.push(st);
      /* EXTRA WORK NOBODY TIMED (extra-work-hourly-1). A phone from before Driver 4.31.0 finishes the stop without the
         minutes, which is exactly how the $39 was lost on 11/1. The completion stands; the Operator is told, in words, to
         enter the time on the order, and the charge then shows as still owed. */
      if (!earlierTrip && extraDelta === 0 && (p.extra_work_minutes === undefined || p.extra_work_minutes === null || p.extra_work_minutes === '')) {
        const xwLine = await liveExtraWork(db, stop.order_id);
        if (xwLine && (xwLine.minutes === null || xwLine.minutes === undefined)) {
          fx.push(openProblemStatement(db, { stopId, orderId: stop.order_id, type: 'EXTRA_WORK_NOT_TIMED', severity: 'WARN',
            message: (stop.customer_name || 'This customer') + ': the extra work (' + xwLine.description + ', $' +
              (Number(xwLine.rate_cents_per_hour) / 100).toFixed(2).replace(/\.00$/, '') + ' an hour) was not timed, so it ' +
              'was not collected. Enter the minutes on the order; what is left shows as still owed.' }));
        }
      }

      /* 5.0G — a finished delivery becomes a line in the revenue ledger.

         Upserted on the stop id, so replaying the event (which the offline
         queue is designed to do) updates one row instead of counting the job
         twice. PRACTICE, SANDBOX and TEST work never reaches the ledger at
         all: a driver learning the app must not create revenue. */
      if (!earlierTrip && (stop.data_mode === 'PRODUCTION' || stop.data_mode === 'TRAINING')) {
        {
          let snap = {};
          try { snap = stop.operational_snapshot_json ? JSON.parse(stop.operational_snapshot_json) : {}; } catch { snap = {}; }

          /* ONE AUTHORITY, READ (5.0H.21, Part 2).

             This took the amount from the frozen approval snapshot, so a
             door-side correction never reached the revenue ledger: the customer
             was charged one thing on the phone and the business recorded
             another. `finalized_amount_cents` is what whatever last authorised
             a change wrote — approval, a correction, or this event's own custom
             count — and it is what the ledger records. */
          /* Extra work timed in THIS event moved the stop by extraDelta in the batch; the figures read above predate it. */
          let cents = repricedCents !== null ? repricedCents
            : (typeof stop.finalized_amount_cents === 'number'
                ? stop.finalized_amount_cents + extraDelta
                : ((snap && typeof snap.amount_due_cents === 'number')
                    ? snap.amount_due_cents + extraDelta : null));
          if (cents === null) {
            const std = await getStandardsByRev(db, stop.standards_rev);
            const priced = priceStop(std, {
              pkg: stop.package, service: stop.service,
              customPieces: snap.custom_pieces || null,
              amountOverrideCents: stop.amount_due_cents, atDoorDump: false,
              woodType: stop.wood_type || (snap && snap.wood_type) || null
            });
            cents = (customerAmountFor(stop, { product: priced.amount_due_cents || 0 }).customer_amount_cents || 0) + extraDelta;
          }

          const pay = await db.prepare(
            `SELECT method, verified_amount_cents, custody_state, reconciliation_status
               FROM payment_status WHERE route_stop_id = ?`
          ).bind(stopId).first();

          /* Received means the money is actually accounted for: cash in hand at
             the barn, or an electronic payment someone verified. A driver
             saying "VENMO" is not the same as the money having arrived.

             THE CODE DID NOT DO WHAT THAT PARAGRAPH SAYS. The second clause was
             "any reported amount", so a driver typing a Venmo figure marked the
             ledger RECEIVED before anyone had looked at the account. The
             season's received total counted money that might never arrive, and
             `awaiting_confirmation` read zero — so the one number that says
             "somebody still has to check this" said there was nothing to check.

             An electronic payment is received when the Operator has verified
             it, and not before. (Codex audit round 5, 5.0H.21.) */
          const physical = pay && ['CASH', 'CHECK'].indexOf(String(pay.method || '').toUpperCase()) !== -1;
          const settled = pay && ['VERIFIED', 'RECONCILED']
            .indexOf(String(pay.reconciliation_status || '').toUpperCase()) !== -1;
          const gotIt = pay && (
            (physical && pay.custody_state === 'RECEIVED') ||
            (!physical && settled &&
              pay.verified_amount_cents !== null && pay.verified_amount_cents !== undefined)
          );
          let receivedCents = gotIt
            ? (pay.verified_amount_cents !== null && pay.verified_amount_cents !== undefined
                ? pay.verified_amount_cents : cents)
            : 0;
          /* split-pay-1: a split has reached HSF part by part (the cash counted in, each Venmo or Zelle seen). */
          if (pay && isSplit(pay.method)) {
            receivedCents = receivedFromParts((await partsForStops(db, [stopId])).get(stopId) || []);
          }

          /* THE LEDGER LINE IS PART OF THE DELIVERY, NOT A BEST EFFORT.

             This was wrapped in a `try {} catch {}` that swallowed every
             failure, with the reasoning that bookkeeping must not fail a
             delivery. The consequence was worse than the thing it feared: the
             event row was written, the ledger line was not, and the retry was
             told DUPLICATE_IGNORED — so the money was never recorded and never
             could be. Inside one transaction the trade-off disappears. If the
             ledger write fails, nothing commits, and the phone's next retry
             does the whole thing properly. */
          /* A PERSON-DECIDED $0 IS NOT A DEBT (5.0H.82). Approval froze whether this
             stop owes anything; a make-good or a full discount books $0 with
             nothing to chase, instead of an UNPAID line for a free delivery. */
          const noPaymentDue = String((snap && snap.payment_obligation) || '').toUpperCase() === 'NO_PAYMENT_DUE';
          /* LEDGER PROPAGATION CAN FAIL AFTER THE DELIVERY COMMITS (5.0H.82, test 23).
             Test controls only: the completion commits without its ledger line, the
             way a lost or failed write would leave it, so the test can prove that
             reconciliation later books exactly one charge. */
          const dropLedger = testControlsEnabled(context.env) &&
            String(context.request.headers.get('X-HSF-Test-Fail-At') || '').toUpperCase() === 'LEDGER';
          if (!dropLedger) {
            fx.push(deliveryRevenueStatement(db, {
              existingId: await existingDeliveryRevenueId(db, stopId, stop.order_id),
              routeStopId: stopId, orderId: stop.order_id, driverId: who.driverId,
              customerName: stop.customer_name, amountCents: cents,
              receivedCents, paymentMethod: pay ? pay.method : null,
              occurredDate: stop.route_date, standardsRev: stop.standards_rev,
              dataMode: stop.data_mode, createdBy: 'driver:' + who.driverId,
              complimentary: noPaymentDue
            }));
          }
        }
      }
    }

    /* A FRIEND NAMED AT THE DOOR, WITH A NUMBER (review-ref-1): the lead on Lyle's list, in this event's batch. */
    if (type === 'NOTE') {
      const lead = doorLeadStatement(db, { orderId: stop.order_id, payload: p, driverId: who.driverId, ts: received });
      if (lead) fx.push(lead);
    }

    fx.push(auditStatement(db, {
      actorType: DRIVER_ACTOR, actorId: who.driverId,
      action: 'DRIVER_EVENT_' + type,
      entityType: 'route_stop', entityId: stopId,
      after: { event_id: eventId, payload: ev.payload ?? null }
    }));

    /* ONE TRANSACTION FOR THE WHOLE EVENT. */
    /* A DELIBERATE GAP, SO THE CANCELLATION RACE CAN BE PROVED RATHER THAN
       ARGUED. The stop was read at the top of this loop; a cancellation can
       commit before this batch runs, and the triggers then abort it. Without a
       way to widen that window the terminal-refusal path could only be reasoned
       about. Requires the test-controls flag, needs an explicit header, and a
       caller abusing it only slows their own request. */
    {
      const pauseHeader = testControlsEnabled(context.env)
        ? context.request.headers.get('X-HSF-Test-Pause-Ms') : null;
      const pauseMs = pauseHeader === null ? NaN : Number(pauseHeader);
      if (pauseHeader !== null && Number.isFinite(pauseMs) && pauseMs > 0) {
        await new Promise((r) => setTimeout(r, Math.min(pauseMs, 5000)));
      }
    }

    try {
      await db.batch(fx);
    } catch (err) {
      const msg = String((err && err.message) || err);
      /* Another delivery of the same event won the race. Its side effects
         committed, so this is a genuine duplicate. */
      if (/UNIQUE|PRIMARY KEY|constraint/i.test(msg) && /completion_events/i.test(msg)) {
        results.push({ event_id: eventId, ok: true, status: 'DUPLICATE_IGNORED' });
        continue;
      }
      /* THE CANCELLATION THAT ARRIVED WHILE THIS WAS RUNNING.

         The check at the top of the loop reads the stop; the cancellation can
         commit between that read and this batch, and then the 0029/0031
         triggers abort it — correctly. But the phone was told NOT_RECORDED,
         retry: true, so a truck with no signal would sit re-sending a COMPLETE
         for a customer who cancelled, forever, and the driver would keep seeing
         it fail with no reason given. Same fact, same terminal answer as the
         read-path check: stop trying, and here is why. (Codex audit, 5.0H.21.) */
      if (/canceled|cancelled/i.test(msg)) {
        results.push({ event_id: eventId, ok: false, code: 'STOP_CANCELED',
          retry: false,
          message: 'That customer cancelled while this was sending. The stop is ' +
            'no longer on your route — do not deliver to them.' });
        continue;
      }
      /* Anything else: NOTHING was written, including the receipt, so the phone
         must retry. Saying so is what makes recovery possible. */
      results.push({ event_id: eventId, ok: false, code: 'NOT_RECORDED',
        retry: true, detail: msg });
      continue;
    }

    results.push({ event_id: eventId, ok: true, status: 'RECORDED' });
    if (type === 'COMPLETE') await releaseSettledFeeObligations(db, [stop.order_id]);

    /* IS THIS DRIVER MATERIALLY OFF THE SENT PLAN? (P2R) Judged from the real
       arrival stamp against the approved schedule, with the threshold kept in
       one place. A few minutes either way is ordinary drift, and re-planning for
       it is churn. */
    if (type === 'ARRIVED' && stop && stop.route_date && ev.client_created_at) {
      const dev = await deviationFromPlan(db, stopId, ev.client_created_at).catch(() => null);
      if (dev !== null && Math.abs(dev) >= REPAIR_POLICY.DEVIATION_MIN) {
        materialDates.set(stop.route_date, stopId);
      }
    }
  }

  /* ONE REPAIR PER DAY PER BATCH, not one per event. A phone coming back into
     signal flushes a whole morning at once; re-planning for each timestamp would
     plan the same day ten times in one second. The coalescing guard inside
     `considerRepair` covers separate batches too. */
  for (const [date, ref] of materialDates) {
    await repairInBackground(context, date, 'DRIVER_DEVIATION', ref);
  }

  /* NO EVENT SYNC HERE (OCP1). This request may have just started a route repair, and a sync beside
     that solve was proven (release gate, truck-full) to take the local runtime down. Driver
     checkpoints — every few minutes on the road, never a repair — are the day's heartbeat.
   *
   * ONE EXCEPTION, AND ONLY WITHOUT A REPAIR (notify-lyle-1). A complaint, damage or a payment that
   * does not match is exactly what Lyle should hear about now, not at the next checkpoint. When this
   * batch started no repair, the sync (throttled, after the response) is safe and sends the buzz. */
  if (raisedUrgentProblem && !materialDates.size) eventsInBackground(context, db);
  return ok({
    accepted: results.filter((r) => r.ok).length,
    rejected: results.filter((r) => !r.ok).length,
    results
  });
});
