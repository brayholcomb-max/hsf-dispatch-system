/* /api/driver/day-close — the one door a Saturday closes through (5.0H.66).

   Everything about this endpoint is shaped by the barn having no signal.

   THE PHONE HAS ALREADY WRITTEN THIS DOWN before the request is made, and the
   driver has already been told the day is closed. This is not the moment of
   closing; it is the moment the server finds out. So:

     - it is idempotent by write_key, because a queued event replays;
     - it accepts a close whose timestamp is hours or a day old, because that
       is what "no signal at the barn" means;
     - it never invents a time of its own for a physical fact.

   IT STILL REFUSES A CLOSE THAT WOULD RECORD SOMETHING UNTRUE. The phone owns
   the button; the server owns whether the row may exist. A close over an open
   stop, a handoff with no place, an exception with no reason — those are
   refused by name, and the phone keeps the queued event and shows the driver
   what is missing.

     POST { route_id, closed_at, return_kind, return_at, return_label,
            money_handoff, money_note, property_handoff, property_note,
            stops_total, stops_settled, write_key,
            leave_open?: { stop_ids, why: OFFICE_MOVED | NOT_DOING, note } }   (move-stop-1: stops he leaves open,
            still owed, the office told by name) */

import { handler, ok, badRequest, notFound, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { closeRefusal, recordedLate, dayCloseFor, readLeaveOpen, LEAVE_OPEN_WHY, LEAVE_OPEN_EXCEPTION, DELIVERED_EVENTS }
  from '../../_lib/day-close.mjs';
import { deriveRoute } from '../operator/learning.js';
import { recordRouteActuals } from '../operator/plan-actuals.js';
import { deriveWorkFromDayClose, releasePayForRoute, recordDerivedWork } from '../../_lib/back-office.mjs';
import { writeInstant, refusedReturnAt, refusedClosedAt, quarantineDriverWrite, etClock,
  TIME_REFUSED_TYPE } from '../../_lib/driver-day-guard.mjs';
import { businessDate } from '../../_lib/business-date.mjs';
import { recordDayCloseFact, factsStatement, returnTimeRequiredFrom, payStartBasis, returnTimeCard }
  from '../../_lib/shift-evidence.mjs';

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const url = new URL(context.request.url);
  const routeId = String(url.searchParams.get('route_id') || '').trim();
  if (!routeId) return badRequest('route_id is required');

  const route = await db.prepare(
    `SELECT id, driver_id, route_date FROM routes WHERE id = ?`).bind(routeId).first();
  if (!route) return notFound('No such route');
  if (route.driver_id !== who.driverId) return forbidden('That is not your route');

  const close = await dayCloseFor(db, routeId);
  return ok({
    route_id: routeId,
    closed: !!close,
    close: close || null,
    /* So the phone can stop saying WAITING TO SYNC the moment this is true,
       without needing to have kept the response to its own POST. */
    says: close ? 'This day is closed.' : 'This day has not been closed yet.'
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const routeId = String(body.route_id || '').trim();
  if (!routeId) return badRequest('route_id is required');

  const route = await db.prepare(
    `SELECT id, driver_id, route_date, status, data_mode, practice_session_id
       FROM routes WHERE id = ?`).bind(routeId).first();
  if (!route) return notFound('No such route');

  /* PRACTICE CLOSES NOTHING. A day that was never worked cannot be finished,
     and a practice route must never produce a fact the Operator or the
     learning layer will read as a real Saturday. */
  if (route.practice_session_id) {
    return badRequest('That is a practice route. Nothing in Practice closes a real day.',
      { recorded: false });
  }

  /* ALREADY CLOSED IS NOT AN ERROR — it is the second delivery of the same
     event. Answered with the row that exists so the phone can stop waiting. */
  const existing = await dayCloseFor(db, routeId);
  if (existing) {
    return ok({ recorded: true, duplicate: true, route_id: routeId, close: existing,
      says: 'This day was already closed.' });
  }

  const stops = await db.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status IN ('COMPLETE', 'CANCELED') THEN 1 ELSE 0 END) AS settled
       FROM route_stops WHERE route_id = ?`).bind(routeId).first();

  /* STOPS HE LEAVES OPEN (move-stop-1): only his own open stops with nothing delivered, paid or finished on them. */
  const leave = readLeaveOpen(body);
  let leftOpen = [];
  if (leave && route.driver_id === who.driverId) {
    const { results: openRows = [] } = await db.prepare(
      `SELECT s.id, s.order_id, o.customer_name,
              (SELECT COUNT(*) FROM completion_events e WHERE e.route_stop_id = s.id
                 AND e.event_type IN (${DELIVERED_EVENTS.map(() => '?').join(', ')})) AS delivered_n
         FROM route_stops s JOIN orders o ON o.id = s.order_id
        WHERE s.route_id = ? AND s.status NOT IN ('COMPLETE', 'CANCELED')`).bind(...DELIVERED_EVENTS, routeId).all()
      .catch(() => ({ results: [] }));
    leftOpen = openRows.filter((r) => leave.ids.includes(String(r.id)) && Number(r.delivered_n || 0) === 0);
  }

  const refusal = closeRefusal({ route, driverId: who.driverId, stops, body, leftOpen: leftOpen.length });
  if (refusal) {
    /* WHICH CUSTOMER, BY NAME (driver-close-1). "One stop is still open" was all the phone ever heard, and the phone
       then said the day was closed anyway (Bowman, 11/14 4:51 PM: "it says my day is closed"). The open stops go back
       with the refusal so the phone can ask "Did you deliver <name>?" and send the missing finish. */
    let openStops = null;
    if (refusal.reason === 'STOPS_UNRESOLVED') {
      try {
        const { results = [] } = await db.prepare(
          `SELECT s.id AS route_stop_id, s.stop_sequence, o.customer_name,
                  (SELECT GROUP_CONCAT(DISTINCT e.event_type) FROM completion_events e
                    WHERE e.route_stop_id = s.id AND e.event_type IN ('DELIVERED', 'PAYMENT', 'PHOTO', 'COMPLETE')) AS recorded
             FROM route_stops s JOIN orders o ON o.id = s.order_id
            WHERE s.route_id = ? AND s.status NOT IN ('COMPLETE', 'CANCELED')
            ORDER BY s.stop_sequence`).bind(routeId).all();
        openStops = results.map((r) => {
          const recorded = String(r.recorded || '').split(',').filter(Boolean);
          /* move-stop-1: nothing delivered, paid or finished there, so he may leave it open ("The office moved it"). */
          return { route_stop_id: r.route_stop_id, customer_name: r.customer_name || null, stop_sequence: r.stop_sequence,
            recorded: recorded.filter((t) => t !== 'COMPLETE'), can_leave: !recorded.some((t) => DELIVERED_EVENTS.includes(t)) };
        });
      } catch (e) { openStops = null; }
      /* And the office can see the driver tried (unfinished-stops.mjs shows the stop with its button at once). One row
         per quarter hour: the phone re-asks on its own while the stop is open, and that is not news each time. */
      try {
        const ts = nowIso();
        await db.prepare(
          `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
           SELECT ?, 'DRIVER', ?, 'DAY_CLOSE_REFUSED', 'route', ?, NULL, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM audit_log WHERE action = 'DAY_CLOSE_REFUSED' AND entity_type = 'route'
                                AND entity_id = ? AND created_at > ?)`
        ).bind(newId('aud'), who.driverId, routeId,
          JSON.stringify({ reason: refusal.reason, open: refusal.open ?? null,
            open_stops: (openStops || []).map((x) => x.route_stop_id) }), ts,
          routeId, new Date(Date.parse(ts) - 15 * 60000).toISOString()).run();
      } catch (e) { /* the refusal stands either way */ }
    }
    return badRequest(refusal.says, { recorded: false, reason: refusal.reason,
      open: refusal.open ?? null, ...(openStops ? { open_stops: openStops } : {}) });
  }

  /* THE PHONE'S CLOCK IS THE CLOSE TIME. The server's clock is when it heard.
     Conflating them would turn a Sunday-morning sync into a Sunday-morning
     shift end. Both are stored; neither is derived from the other. */
  let closedAt = String(body.closed_at || '').trim() || nowIso();
  const receivedAt = nowIso();
  let kind = String(body.return_kind || '').toUpperCase();
  let returnAt = String(body.return_at || '').trim() || null;
  let returnLabel = String(body.return_label || '').trim() || null;
  let returnBasis = 'DRIVER_CONFIRMED';

  /* A TIME FROM BEFORE THE DAY IS NOT A TIME ABOUT THE DAY (driver-day-guard-1, 2026-10-06).
   *
   * Conrad's 3 October FINISH DAY carried return_at 2026-10-02T14:55:15.366Z — his 26 September
   * close's return, to the millisecond, still on the phone because a new day's route is laid over
   * the old shift. It was stored as the truth about 3 October. The close itself is real and is
   * kept (a refusal here would leave the 4.20.0 phone re-sending it on every sync, WAITING TO SYNC
   * for ever, with his pay never released). What is not kept is a time that cannot be about this
   * day: the return is stored as NOT RECORDED with no time, the claimed one is kept whole on a
   * quarantined record, and the owner gets a card. No time is invented in its place. A close time
   * from before the day is treated the same way: the receipt stands in as when HSF heard, and the
   * close is marked recorded-late so no hours are ever derived from it. */
  const closeDay = businessDate(Date.parse(writeInstant(closedAt, receivedAt).at));
  const returnRefused = refusedReturnAt({ route, returnAt, closeDay });
  const closeRefused = refusedClosedAt({ route, closedAt, receiptDay: businessDate(Date.parse(receivedAt)) });
  const claimed = { return_kind: kind || null, return_at: returnAt, return_label: returnLabel,
    closed_at: closedAt };
  if (returnRefused) {
    kind = 'NOT_RECORDED';
    returnAt = null;
    returnLabel = null;
    returnBasis = 'PHONE_TIME_REFUSED';
  }
  if (closeRefused) closedAt = receivedAt;
  const late = closeRefused ? true : recordedLate({ routeDate: route.route_date, closedAt });

  const norm = (v) => {
    const s = String(v || '').trim().toUpperCase();
    return s === 'DONE' || s === 'EXCEPTION' ? s : null;
  };

  await db.prepare(
    `INSERT INTO route_day_close
       (route_id, driver_id, delivery_date, return_kind, return_at, return_label,
        return_basis, closed_at, received_at, closed_by, recorded_late,
        money_handoff, money_note, property_handoff, property_note,
        stops_total, stops_settled, write_key, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(route_id) DO NOTHING`
  ).bind(
    routeId, route.driver_id, route.route_date,
    kind, returnAt,
    returnLabel,
    returnBasis,
    closedAt, receivedAt, 'DRIVER', late ? 1 : 0,
    norm(body.money_handoff), String(body.money_note || '').trim() || null,
    norm(body.property_handoff), String(body.property_note || '').trim() || null,
    Number((stops && stops.total) || 0), Number((stops && stops.settled) || 0),
    String(body.write_key || '').trim() || null, receivedAt
  ).run();

  const close = await dayCloseFor(db, routeId);

  /* THE STOPS HE LEFT OPEN, TOLD TO THE OFFICE BY NAME (move-stop-1). Nothing is recorded on the stops (no money, no
     status): they stay owed. One open exception per stop (never doubled), and an audit row with what he said. */
  if (leftOpen.length) {
    try {
      const drv = await db.prepare(`SELECT display_name FROM drivers WHERE id = ?`).bind(route.driver_id).first().catch(() => null);
      const firstName = String((drv && drv.display_name) || 'The driver').trim().split(/\s+/)[0];
      const ts = nowIso();
      const said = LEAVE_OPEN_WHY[leave.why];
      const stmts = leftOpen.map((r) => db.prepare(
        `INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message, resolved, created_at)
         SELECT ?, ?, ?, 'WARN', ?, ?, 0, ?
          WHERE NOT EXISTS (SELECT 1 FROM exceptions WHERE route_stop_id = ? AND type = ? AND resolved = 0)`
      ).bind(newId('exc'), r.id, r.order_id, LEAVE_OPEN_EXCEPTION,
        firstName + ' finished his day without ' + (r.customer_name || 'a customer') + ' (he says ' + said + ')' +
          (leave.note ? ': "' + leave.note + '"' : '') + '. Nothing was delivered or paid there, so it is still owed. ' +
          'Move it to another driver (TODAY > Move a stop), or settle it on the order.',
        ts, r.id, LEAVE_OPEN_EXCEPTION));
      await db.batch(stmts);
      await audit(db, { actorType: 'DRIVER', actorId: who.driverId, action: 'DAY_CLOSED_WITH_OPEN_STOPS', entityType: 'route',
        entityId: routeId, after: { why: leave.why, note: leave.note || null,
          stops: leftOpen.map((r) => ({ route_stop_id: r.id, order_id: r.order_id, customer_name: r.customer_name || null })) } });
    } catch (e) { /* the day is closed; the stops are still open on the route either way */ }
  }

  /* THE END HE TYPED, AND WHY (driver-walkthrough-fixes-1, owner 2026-10-22): when the driver changed the end time the
     phone proposed (his last event), his reason is kept beside the close so the owner sees it with the hours. */
  const endNote = String(body.end_note || '').trim();
  if (endNote) {
    try {
      await audit(db, { actorType: 'DRIVER', actorId: who.driverId, action: 'DRIVER_END_TIME_CHANGED',
        entityType: 'route_day_close', entityId: routeId, after: { closed_at: closedAt, note: endNote.slice(0, 500) } });
    } catch (e) { /* the day is closed; the note is a courtesy */ }
  }

  /* THE BARN RETURN AS ITS OWN FACT (timekeeping-1). FINISH DAY's BACK AT THE BARN, kept in shift_events beside the tap's
     own RETURNED_TO_BARN, so the return is known when either one reached the server. Only a return on the route's own
     day and not in the future: a refused or carried time never becomes one. Best-effort, like everything after the
     close. */
  try {
    await recordDayCloseFact(db, { route, close, writeKey: String(body.write_key || '').trim() || null,
      receivedAt, deviceId: who.deviceId || null });
  } catch (e) { /* the day is closed; the return can be read from the close itself */ }

  /* THE REFUSED TIME, KEPT AND SHOWN (driver-day-guard-1). After the close, so the card can never
     stand in the way of the day closing. Says whose earlier close the time matches, when one does,
     because that is the evidence it was carried over rather than mistyped. */
  let timeRefused = null;
  if (returnRefused || closeRefused) {
    try {
      const name = await db.prepare(`SELECT display_name FROM drivers WHERE id = ?`)
        .bind(route.driver_id).first().catch(() => null);
      const first = String((name && name.display_name) || 'A driver').trim().split(/\s+/)[0];
      const twin = returnRefused ? await db.prepare(
        `SELECT delivery_date FROM route_day_close
          WHERE driver_id = ? AND route_id <> ? AND return_at = ? ORDER BY delivery_date DESC LIMIT 1`
      ).bind(route.driver_id, routeId, claimed.return_at).first().catch(() => null) : null;
      const q = await quarantineDriverWrite(db, {
        type: TIME_REFUSED_TYPE, kind: 'DAY_CLOSE', driverId: route.driver_id, route,
        day: route.route_date, at: claimed.closed_at, basis: 'PHONE',
        reason: returnRefused || closeRefused,
        writeKey: String(body.write_key || '').trim() || null,
        payload: { ...body, received_at: receivedAt },
        message: first + '\u2019s FINISH DAY for ' + route.route_date + ' carried ' +
          (returnRefused
            ? 'a return time of ' + etClock(claimed.return_at) + ', from before that day' +
              (twin ? ' (the same time as ' + first + '\u2019s ' + twin.delivery_date + ' close)' : '') +
              '. HSF kept the close and recorded the return as unknown.'
            : 'a close time of ' + etClock(claimed.closed_at) + ', from before that day. HSF kept the ' +
              'close as heard at ' + etClock(receivedAt) + ' and will not work hours out from it.') +
          ' The day closed at ' + etClock(closedAt) + '. If ' + first + ' drove back after that, ' +
          'his ' + route.route_date + ' hours need the drive added by hand.'
      });
      timeRefused = { reason: returnRefused || closeRefused, quarantine_id: q.id, claimed };
    } catch (e) { /* the day is closed; the audit of the claim is best-effort */ }
  }

  /* FINISH DAY ENDS LOCATION SHARING, ON THE SERVER TOO (driver-location-1). The phone stops
     its own sharing when the driver taps FINISH DAY, but a phone at a barn with no signal may
     never get that STOP through. The close is the authority: the session for this day ends here,
     whatever the phone managed to send. Best-effort, like everything after the close. */
  try {
    const { results: open = [] } = await db.prepare(
      `SELECT id FROM driver_tracking_sessions
        WHERE driver_id = ? AND delivery_date = ? AND ended_at IS NULL`
    ).bind(route.driver_id, route.route_date).all();
    if (open.length) {
      const { closeSession } = await import('../../_lib/tracking.mjs');
      for (const s of open) await closeSession(db, s.id, 'DAY_CLOSED');
      const { driverDayLocation } = await import('../../_lib/where-trucks.mjs');
      await driverDayLocation(db, route.driver_id, route.route_date, { persist: 'ALWAYS' });
    }
  } catch (e) { /* the day is closed; the session times out by itself if this fails */ }

  /* THE DAY IS OVER, SO ITS EVIDENCE IS COMPLETE (5.0H.70).
   *
   * This is the natural moment to turn a finished Saturday into learning
   * observations: every event that day will ever have now exists, it happens
   * exactly once per route, and it costs the driver and the Operator nothing.
   *
   * Before this, observations were only created when somebody opened the
   * learning screen with a date — so a real Saturday taught the system nothing
   * until a human went looking, and production had one real route and zero
   * observations.
   *
   * BEST-EFFORT, AND DELIBERATELY LAST. A driver at a barn with no signal has
   * already been told their day is closed; a statistics failure must never
   * turn that into an error. Derivation is idempotent and re-runnable from the
   * raw events, so the worst case is that it happens later instead.
   *
   * IT LEARNS NOTHING BY ITSELF. Every observation is graded ELIGIBLE,
   * QUARANTINED or EXCLUDED by the same rules as before, and no standard is
   * auto-applied by any path. */
  try {
    /* THIS ROUTE, NOT THE WHOLE CALENDAR DATE (5.0H.71). Sweeping the date
       meant the first driver to finish derived evidence about every driver
       still out on the road — and a stop that had not finished was written as a
       permanent sentinel that immutability then made uncorrectable. */
    await deriveRoute(db, routeId);
  } catch (e) { /* the day is closed; evidence can be derived again later */ }
  /* AND PLANNED AGAINST ACTUAL, FOR THIS ROUTE (driver-stats-1). The same moment, the same rule: only finished stops, measured
     loads, and the day once every stop is done. Best-effort, after the close, and never a reason to refuse it. */
  try { await recordRouteActuals(db, routeId); } catch (e) { /* re-recordable from the raw events */ }

  /* A CLOSED DAY'S STATE CONVERGES WITH ITS EVIDENCE (5.0H.81E, P0). Any stop
     whose COMPLETE reached the server while its derived state did not advance is
     brought into line now. Guarded and idempotent; best-effort like the above. */
  try {
    const { convergeCompletedDeliveries } = await import('../../_lib/reconcile.mjs');
    await convergeCompletedDeliveries(db, { actor: 'SYSTEM:day-close' });
    /* And every completed delivery has exactly one charge (5.0H.82). */
    const { convergeLedger } = await import('../../_lib/money-truth.mjs');
    await convergeLedger(db, { actor: 'SYSTEM:day-close' });
  } catch (e) { /* the day is closed; TODAY converges it on the next load */ }

  /* ---- AND IT FEEDS THE BACK OFFICE (5.0H.72, Phase 20) -------------------
   *
   * The driver has just told HSF who he is, when he left the barn and that he
   * is finished. Asking Bray to type that in again on Sunday, from memory,
   * would be the app failing at the one thing it is for.
   *
   * TWO THINGS IT REFUSES TO DO:
   *   · derive hours from a day closed on a LATER date. Conrad closed the 5th
   *     on the 6th; that is a real confirmation and a useless clock, and using
   *     it would say he worked twenty-six hours.
   *   · decide that anybody was paid. It creates the work record. What that is
   *     worth, and whether it was handed over, stay separate statements.
   *
   * It is also strictly best-effort: a back office that cannot be written must
   * never stop a driver finishing his day at the barn. */
  let workDerived = null;
  try {
    const d = await deriveWorkFromDayClose(db, { routeId, now: receivedAt, entered_by: 'FINISH_DAY' });
    if (d.created) {
      const r = d.record;
      /* Written only if the day has no work record yet, in one statement (ops-integrity-1, RISK-2). */
      const wr = await recordDerivedWork(db, r, { id: newId('wrk'), enteredBy: 'FINISH_DAY', ts: receivedAt });
      if (wr.inserted) workDerived = { work_id: wr.work_id, minutes: r.minutes };
    }
  } catch (e) { /* never block the close */ }

  /* ---- AND PAY REVIEW FOLLOWS, WITHOUT ANYBODY PRESSING ANYTHING ----------
   *
   * The owner's idea: "we don't pay till they mark their orders complete...
   * when they do it, then it tells us in Operator app to pay."
   *
   * 5.0H.72 got half of it. FINISH DAY created the work record, and Bray still
   * had to press CALCULATE before the amount appeared on PEOPLE TO PAY. That
   * is a button whose only possible answer is yes, which is a button that
   * should not exist.
   *
   * `releasePayForRoute` checks the gate itself — every stop terminal, the day
   * durably closed — so this cannot release pay for a day that is not actually
   * finished, however it is called.
   *
   * BEST-EFFORT, LIKE EVERYTHING ELSE AFTER THE CLOSE. If it throws, the day
   * stays closed and the repair sweep picks it up. A driver at the barn must
   * never be told to try again because the back office had a bad moment. */
  let payReleased = null;
  try {
    const rel = await releasePayForRoute(db, routeId, { now: receivedAt, entered_by: 'FINISH_DAY' });
    payReleased = { state: rel.state, created: !!rel.created };
  } catch (e) { payReleased = { state: 'PAY_CALCULATION_PENDING', created: false }; }

  /* CASH THE DRIVER IS STILL CARRYING. `money_handoff` is what he actually
     said at the return, and an EXCEPTION means the money did not change hands.
     Recording it as custody is what turns "he still has it" from something
     somebody has to remember into something the back office is holding open. */
  try {
    const { results: cashStops = [] } = await db.prepare(
      /* THREE DIFFERENT NUMBERS, KEPT APART (5.0H.75). `verified` is money
         somebody counted. `expected` is what the customer owed. Collapsing
         them with COALESCE turned an invoice into a receipt. */
      `SELECT s.id AS route_stop_id, s.order_id,
              p.verified_amount_cents AS verified_cents,
              COALESCE(s.finalized_amount_cents, o.amount_due_cents) AS expected_cents
         FROM route_stops s
         JOIN orders o ON o.id = s.order_id
         LEFT JOIN payment_status p ON p.route_stop_id = s.id
        WHERE s.route_id = ?
          AND UPPER(COALESCE(p.method, '')) IN ('CASH','CHECK')
          /* CR1: 'RECEIVED' is the value that means the business has it. This
             read 'WITH_OWNER', which payment_status never holds, so cash already
             recorded received still opened a "driver is holding it" row. */
          AND COALESCE(p.custody_state, '') <> 'RECEIVED'`
    ).bind(routeId).all();
    for (const c of cashStops) {
      const verified = Number(c.verified_cents);
      const expected = Number(c.expected_cents);
      const hasVerified = Number.isFinite(verified) && verified > 0;
      const hasExpected = Number.isFinite(expected) && expected > 0;
      /* UNKNOWN IS NOT ZERO. A cash stop with nothing known about the money at
         all is a question for Bray, not a $0 custody row. */
      if (!hasVerified && !hasExpected) continue;
      const cents = hasVerified ? verified : expected;
      const already = await db.prepare(
        `SELECT id FROM cash_custody WHERE route_stop_id = ? AND status = 'OPEN'`)
        .bind(c.route_stop_id).first();
      if (already) continue;
      await db.prepare(
        `INSERT INTO cash_custody (id, amount_cents, expected_cents, amount_source,
           instrument, route_stop_id, order_id,
           held_by_kind, held_by_driver_id, source, status, notes, data_mode,
           entered_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'CASH', ?, ?, 'DRIVER', ?, 'APP_DERIVED', 'OPEN', ?, 'PRODUCTION',
                 'FINISH_DAY', ?, ?)`
      ).bind(newId('csh'), cents, hasExpected ? expected : null,
        hasVerified ? 'VERIFIED' : 'EXPECTED_ONLY',
        c.route_stop_id, c.order_id, route.driver_id,
        hasVerified
          ? 'Counted and verified. Recorded at FINISH DAY, before anybody handed it over.'
          : 'The driver reported cash. Nobody has recorded how much, so this is ' +
            'what the customer owed rather than what he is carrying.',
        receivedAt, receivedAt).run();
    }
  } catch (e) { /* never block the close */ }

  /* FINISH DAY IS NOT A BARN RETURN (timekeeping-1). A close with no return to the barn after the truck last left, and
     no handoff, is RETURN TIME REQUIRED now, while the driver still remembers: the owner's TODAY card reads the same
     facts on its next load. It is said here too, so a Driver release can ask "when did you get back?" on the spot.
     4.20.0 ignores the field; nothing about the close changes because of it. */
  let returnRequired = null;
  try {
    const facts = await factsStatement(db, 'r.id = ?', [routeId]).first();
    const need = returnTimeRequiredFrom(facts, await payStartBasis(db));
    if (need) {
      returnRequired = { route_id: routeId, finished_at: need.finished_at, why: need.why,
        ask: 'Did you drive back to the barn after your last delivery? What time did you get there?',
        owner_card: returnTimeCard(need).title };
    }
  } catch (e) { /* the day is closed; TODAY reads the same facts */ }

  return ok({
    recorded: true, duplicate: false, route_id: routeId, close,
    recorded_late: late,
    /* move-stop-1: the stops he left open (still owed; the office has them). */
    ...(leftOpen.length ? { left_open: leftOpen.map((r) => ({ route_stop_id: r.id, customer_name: r.customer_name || null })) } : {}),
    return_time_required: !!returnRequired,
    ...(returnRequired ? { return_required: returnRequired } : {}),
    ...(timeRefused ? { time_refused: timeRefused } : {}),
    /* Reported so the Driver's own screen never has to mention it. This is a
       back-office consequence of finishing, not a thing the driver did. */
    work_recorded: workDerived,
    /* WHAT THE DRIVER IS TOLD. "Sent for review", never "paid" — Bray records
       the payment, and the phone must not promise money on his behalf. */
    pay: payReleased,
    pay_says: payReleased && payReleased.state === 'READY_TO_PAY'
      ? 'Pay sent for review.'
      : (payReleased && payReleased.state === 'WORK_IN_PROGRESS'
          ? 'Some work on this day is still unfinished.'
          : 'Pay review will follow.'),
    says: late
      ? 'Recorded. This closes ' + route.route_date + ', and it is marked as ' +
        'confirmed afterwards rather than on the day.'
      : 'Day closed.'
  });
});
