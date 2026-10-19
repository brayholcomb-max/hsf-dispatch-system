/* /api/driver/readiness — the departure checklist, and the gate on leaving.

   The checklist is not a reminder. START ROUTE / LEAVE BARN fails closed until
   the required items are confirmed, and the refusal names the exact missing
   item rather than saying "please complete the checklist" — a driver at 7am
   should not have to go and count which box is empty.

   Route approval is deliberately NOT gated on this: the Operator approves the
   night before, when nobody has fuel in the truck yet. Leaving is the gate.

     GET  ?date=YYYY-MM-DD                     → this driver's checklist
     POST { item_key, state, note, write_key } → record one confirmation
     POST { action: 'DEPART', route_id }       → try to leave the barn */

import { handler, ok, badRequest, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { readinessState, returnState, confirmStatements, DEPARTURE_ITEMS, RETURN_ITEMS }
  from '../../_lib/readiness.mjs';
import { startRefusal, workStateFor } from '../../_lib/work-state.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { plausibleClientTime, routeFirstApprovedAt } from '../../_lib/client-time.mjs';
import { writeInstant, routeIsBehind, onlyRouteFor, isDayClosed, quarantineDriverWrite, etClock }
  from '../../_lib/driver-day-guard.mjs';
import { businessDate } from '../../_lib/business-date.mjs';
import { leftBarnCompositionJson, GO_INFERRED_LOAD_NOTE } from '../../_lib/onboard-inventory.mjs';
import { recordLoadEventFact, recordChecklistFact } from '../../_lib/shift-evidence.mjs';

/* THE BARN ARRIVAL A ONE-LOAD GO CARRIES (timekeeping-1). When the phone still held its own load-1 start, GO writes it
   (PL-2), and that tap is the driver at the barn. A start inferred at GO is not an arrival and writes nothing. */
async function goArrivalFact(db, route, { driverId, deviceId, loadEvents, loadStartedAt, departedAt, receipt }) {
  if (!loadEvents.length || !loadStartedAt || Date.parse(loadStartedAt) > Date.parse(departedAt)) return;
  try {
    await recordLoadEventFact(db, { route, driverId, deviceId, event: 'LOAD_STARTED', loadIndex: 1,
      writeKey: loadEventKey(route.id, 1, 'LOAD_STARTED'), clientAt: loadStartedAt, occurredAt: loadStartedAt,
      receivedAt: receipt });
  } catch (e) { /* the departure is recorded; the arrival is evidence on top of it */ }
}

/* ONE DEPARTURE, ONE RECORD OF IT (rc-os1-1 round 1). Two POSTs of the same queued departure (the
   phone's reconnect sync and a flush racing it) both read "no departure yet" before either wrote.
   The route_departures row was already idempotent; its audit was not, so the owner's record said
   the truck left twice. Every departure audit is written only while this route has none, checked
   inside the same atomic batch, so the second request adds nothing. */
const DEPARTURE_ACTIONS = ['ROUTE_DEPARTED', 'ROUTE_DEPARTED_WITH_OUTSTANDING'];
function departureAudit(db, { actorId, action, routeId, after }) {
  return db.prepare(
    `INSERT INTO audit_log
       (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     SELECT ?, 'DRIVER', ?, ?, 'route', ?, NULL, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM audit_log WHERE entity_type = 'route' AND entity_id = ?
                          AND action IN (${DEPARTURE_ACTIONS.map(() => '?').join(', ')}))`
  ).bind(newId('aud'), actorId, action, routeId, JSON.stringify(after), nowIso(), routeId, ...DEPARTURE_ACTIONS);
}

const today = () => businessToday();

/* The route the phone named, kept beside a departure the day guard re-homed (driver-day-guard-1).
   Best-effort: the departure is already recorded. */
async function departureRedirectAudit(db, driverId, routeId, from) {
  await db.prepare(
    `INSERT INTO audit_log
       (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     VALUES (?, 'DRIVER', ?, 'DRIVER_EVENT_REDIRECTED', 'route', ?, ?, ?, ?)`
  ).bind(newId('aud'), driverId, routeId, JSON.stringify(from),
    JSON.stringify({ route_id: routeId, event: 'DEPART' }), nowIso()).run().catch(() => null);
}

/* ONE LOAD, ONE GO (PL-2, dp1-preflight-fixes).
 *
 * On a day with a reload the truck is loaded on the load screen, and that flow posts LOAD_STARTED
 * and LEFT_BARN to /api/driver/load. On a one-load day there is no load screen on the way out: GO
 * (START THE ROUTE) is the truck leaving, and it reaches only this endpoint. So the departure was
 * recorded and the load was not, and everything that reads LEFT_BARN (the Operator map's "still
 * at the barn", the mid-day repair's anchor, what is aboard the truck, the truck switch) believed
 * a truck that had left was still loading.
 *
 * Nothing new is asked of the driver. On a one-load day the departure IS load 1 starting and
 * leaving, so both are written in the same atomic batch as the departure, at the departure's own
 * time (the phone's time of the tap when it is plausible). They carry the very write keys the
 * phone's load flow uses, and each is written only while that load has no such event, so a replay,
 * a second tap, or the phone's own LOAD_STARTED / LEFT_BARN for load 1 can never make a second.
 * A day with more than one load is left exactly as it was: the load flow already records it. */
const loadEventKey = (routeId, loadIndex, event) => 'rle_' + routeId + '_' + loadIndex + '_' + event;

async function oneLoadGoStatements(db, route, { driverId, receipt, departedAt, clientAt, loadStartedAt }) {
  const declared = route.load_count == null ? 1 : Number(route.load_count);
  if (declared > 1) return [];
  const span = await db.prepare(
    `SELECT MAX(COALESCE(load_index, 1)) AS loads, COALESCE(SUM(CASE WHEN COALESCE(load_index, 1) = 1
            THEN load_je ELSE 0 END), 0) AS je
       FROM route_stops WHERE route_id = ? AND UPPER(status) != 'CANCELED'`
  ).bind(route.id).first().catch(() => null);
  if (span && Number(span.loads) > 1) return [];

  const plannedJe = span ? Number(span.je) : null;
  const composition = await leftBarnCompositionJson(db, route.id, 1);
  /* The barn event as it stood when this load began, exactly as load.js freezes it at LOAD_STARTED. */
  let barnEventJson = null;
  try {
    const all = route.barn_events_json ? JSON.parse(route.barn_events_json) : null;
    const mine = Array.isArray(all) ? all.find((e) => Number(e.load_index) === 1) : null;
    if (mine) {
      barnEventJson = JSON.stringify({ ...mine, executed: true,
        route_version: route.version == null ? null : Number(route.version),
        capacity_model_rev: route.approved_capacity_model_rev || null,
        frozen_at: receipt });
    }
  } catch (e) { barnEventJson = null; }

  const write = (event, at, { compositionJson = null, barn = null, note = GO_INFERRED_LOAD_NOTE } = {}) => db.prepare(
    `INSERT OR IGNORE INTO route_load_events
       (id, route_id, driver_id, delivery_date, load_index, event, planned_je,
        note, write_key, created_at, composition_json, truck_id, barn_event_json, client_created_at)
     SELECT ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM route_load_events
                         WHERE route_id = ? AND load_index = 1 AND event = ?)`
  ).bind(newId('rle'), route.id, driverId, route.route_date, event, plannedJe, note,
    loadEventKey(route.id, 1, event), receipt, compositionJson, route.approved_truck_id || null,
    barn, at, route.id, event);

  /* Loading began no later than the truck left. When the phone still held its own queued
     LOAD_STARTED (a COUNT load opened at the barn with no signal), that tap's time travels with the
     departure, so this row is the same fact the phone's own event would have been. */
  const phoneStart = !!(loadStartedAt && Date.parse(loadStartedAt) <= Date.parse(departedAt));
  const startedAt = phoneStart ? loadStartedAt : clientAt;
  return [
    /* Only a start inferred at GO carries GO_INFERRED_LOAD_NOTE: shift learning skips that one, and keeps a
       start the phone really recorded. */
    write('LOAD_STARTED', startedAt, { barn: barnEventJson,
      note: phoneStart ? 'Load start from the phone, sent with GO' : GO_INFERRED_LOAD_NOTE }),
    write('LEFT_BARN', clientAt, { compositionJson: composition })
  ];
}

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || today();
  const state = await readinessState(db, who.driverId, date);

  const departure = await db.prepare(
    `SELECT route_id, released_by, released_at, departed_at, blocked_reason
       FROM route_departures WHERE driver_id = ? AND delivery_date = ?`
  ).bind(who.driverId, date).first();

  return ok({
    delivery_date: date,
    ...state,
    departed: !!(departure && departure.departed_at),
    departed_at: departure ? departure.departed_at : null,
    /* Carries its OWN state. Sending the bare definitions made the Driver app
       read the departure row for a shared key and draw the shirt as returned
       when the driver had only confirmed they were carrying it. */
    return_items: await returnState(db, who.driverId, date)
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || today());

  /* ---- leaving the barn ---- */
  if (String(body.action || '').toUpperCase() === 'DEPART') {
    let routeId = String(body.route_id || '').trim();
    if (!routeId) return badRequest('route_id is required to leave');

    const DEPART_COLUMNS = `id, driver_id, status, version, route_date, data_mode, practice_session_id, approved_at,
              load_count, approved_truck_id, approved_capacity_model_rev, barn_events_json`;
    let route = await db.prepare(
      `SELECT ${DEPART_COLUMNS} FROM routes WHERE id = ?`).bind(routeId).first();
    if (!route) return badRequest('No such route');

    /* A DEPARTURE BELONGS TO THE DAY THE TRUCK LEFT (driver-day-guard-1, 2026-10-06).
     *
     * The 4.20.0 phone sends the route it holds and that route's own date as `date`, so a phone
     * still carrying last Saturday's route passes the WRONG_DAY check below with last Saturday's
     * date — and a departure tapped this Saturday would be written to last Saturday's route (onto a
     * closed day, or as the start of a day that ended a week ago). The day of a departure is the
     * day of the tap (`client_departed_at`, else the receipt). When that day is after the route's:
     *
     *   - it is RE-HOMED to the driver's one approved production route that day, if there is
     *     exactly one and it is not closed: the same door, the right route, audited;
     *   - otherwise it is QUARANTINED (kept whole, owner card) and refused by name, which the
     *     phone already shows and does not retry. A departure gate never held a truck, and it does
     *     not start now: he drives, and the office has his tap. */
    let departRedirectedFrom = null;
    if (route.driver_id === who.driverId) {
      const heardAt = nowIso();
      const tapped = writeInstant(body.client_departed_at, heardAt);
      const tapDay = businessDate(Date.parse(tapped.at));
      if (routeIsBehind(route, tapDay)) {
        const target = await onlyRouteFor(db, who.driverId, tapDay, DEPART_COLUMNS);
        const t = target.route;
        const tClosed = t ? await isDayClosed(db, t.id) : false;
        if (t && !tClosed) {
          departRedirectedFrom = { route_id: route.id, route_date: route.route_date };
          route = t;
          routeId = t.id;
          body.date = t.route_date;
        } else {
          const reason = !t ? (target.count > 1 ? 'MORE_THAN_ONE_ROUTE_THAT_DAY' : 'NO_ROUTE_THAT_DAY')
            : 'THAT_DAYS_ROUTE_ALREADY_CLOSED';
          const name = await db.prepare(`SELECT display_name FROM drivers WHERE id = ?`)
            .bind(who.driverId).first().catch(() => null);
          const first = String((name && name.display_name) || 'A driver').trim().split(/\s+/)[0];
          await quarantineDriverWrite(db, {
            kind: 'DEPARTURE', driverId: who.driverId, route, day: tapDay,
            at: tapped.at, basis: tapped.basis, reason,
            writeKey: String(body.write_key || '').trim() || null,
            payload: { ...body, received_at: heardAt },
            message: first + '\u2019s phone tapped LEAVE THE BARN at ' + etClock(tapped.at) +
              ' on the ' + route.route_date + ' route, a day that was already over. ' +
              (reason === 'NO_ROUTE_THAT_DAY' ? first + ' has no approved route on ' + tapDay + '.'
                : reason === 'MORE_THAN_ONE_ROUTE_THAT_DAY'
                  ? first + ' has more than one route on ' + tapDay + ', so HSF could not tell which.'
                  : first + '\u2019s ' + tapDay + ' route is already closed.') +
              ' No departure was recorded. If ' + first + ' worked on ' + tapDay +
              ', that tap is when he left: use it for his hours.'
          });
          return badRequest('Your phone is still showing the route for ' + route.route_date +
            '. Close HSF and open it again to get today\u2019s route. The office has the time you left.',
            { blocked: true, reason: 'ROUTE_DAY_OVER', quarantined: true });
        }
      }
    }

    /* THE ONE DOOR INTO A PRODUCTION SESSION (5.0H.58, Phase 3).

       Everything else a driver can tap in this app is navigation. So every
       precondition that decides whether somebody is really working is checked
       here, in one shared place — functions/_lib/work-state.mjs, which reads
       the record this leaves and therefore must not be able to disagree with
       the endpoint that writes it.

       ALREADY-STARTED IS NOT AN ERROR. A double tap, a retry after a tunnel,
       a second tab, a refresh and a replayed offline queue all mean what the
       first tap meant. The write below is idempotent (COALESCE on
       departed_at), so the answer is the ORIGINAL departure time and no
       second session is created. */
    const priorDeparture = await db.prepare(
      `SELECT departed_at FROM route_departures WHERE route_id = ?`).bind(routeId).first();
    /* THE DAY THE DRIVER IS ACTUALLY STANDING IN.
     *
     * An earlier draft of this check passed `route.route_date` as the current
     * day, which compares the route's date with itself: the WRONG_DAY refusal
     * could never fire, and a driver could start next Saturday's route today.
     *
     * The phone's own local date is the right source and the only correct one.
     * The server's clock is UTC and Georgia is four or five hours behind it, so
     * a driver leaving the barn at eight on a Saturday evening is already
     * Sunday by UTC — comparing against the server's date would refuse an
     * ordinary departure. `body.date` is what the phone says its day is.
     *
     * A DELIBERATE DECISION NOT TO SECOND-GUESS THE PHONE'S CLOCK. A draft of
     * this also refused any claimed date more than a day from the server's,
     * and that is the wrong trade: it invents a way for a real Saturday to be
     * refused, in exchange for very little. A phone can only ever start a route
     * that is ALREADY APPROVED and ALREADY ASSIGNED to that driver, for the
     * exact date it claims — so the worst a wrong clock buys is starting your
     * own route early, in the open, with an audited departure row and the
     * Operator watching the day on TODAY. */
    const claimed = String(body.date || today());

    const refusal = startRefusal({
      route, driverId: who.driverId, date: claimed,
      prior: priorDeparture,
      requestedVersion: body.route_version === undefined ? null : body.route_version
    });
    if (refusal && refusal.already) {
      return ok({ departed: true, departed_at: priorDeparture.departed_at,
        already: true, note: refusal.says,
        work_state: await workStateFor(db, who.driverId, { date: route.route_date || date }) });
    }
    if (refusal) {
      if (refusal.reason === 'NOT_YOUR_ROUTE') return forbidden(refusal.says);
      return badRequest(refusal.says, { blocked: true, reason: refusal.reason });
    }

    const state = await readinessState(db, who.driverId, route.route_date || date);

    /* A CHECKLIST MAY REFUSE TO BLESS A DEPARTURE. IT MAY NOT REFUSE TO RECORD ONE (P2, 2026-09-20).
     *
     * WHAT THIS COST, on a real Saturday. On 2026-09-19 Bowman hit this gate with eleven items
     * outstanding. The gate did what it was built to do: it refused, wrote `blocked_reason`, and
     * recorded no departure time. He drove anyway — all four of his deliveries completed, the
     * first of them hours before the refusal was even logged. Warrick never tapped it at all.
     *
     * So the truck left and HSF did not write down when. `departed_at` stayed NULL for both
     * drivers, which is the one timestamp that decides how long a shift was, which is what
     * decides what a driver is owed. The day-after review had to report HOURS UNKNOWN for both
     * of them, and the owner cannot pay two people from a number the app threw away.
     *
     * A gate on a phone does not hold a truck. It only ever decided whether reality got written
     * down. So: the refusal stays exactly as it was for an ordinary tap — the driver is told what
     * is missing, by name, and nothing is recorded as a departure. But a driver who says he is
     * leaving anyway is reporting a fact, and a fact is recorded: the time he left, and the list
     * of what was still outstanding when he did, audited as its own kind of event so that nobody
     * can later mistake it for a clean departure. Truth about a Saturday that actually happened
     * beats a tidy record of one that did not. */
    const leavingAnyway = body.leaving_anyway === true;
    if (!state.ready && !leavingAnyway) {
      /* Refusal is recorded, so "I said I was ready" and "the app said I was
         not" cannot both be true later. Nothing else is mutated. */
      await db.prepare(
        `INSERT INTO route_departures
           (id, route_id, driver_id, delivery_date, blocked_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (route_id) DO UPDATE SET
           blocked_reason = excluded.blocked_reason, updated_at = excluded.updated_at`
      ).bind(newId('dep'), routeId, who.driverId, route.route_date || date,
        state.summary, nowIso(), nowIso()).run();

      return badRequest(state.summary, {
        blocked: true,
        reason: 'DEPARTURE_CHECKLIST_INCOMPLETE',
        missing: state.missing,
        problems: state.problems,
        /* The phone needs to know an override exists; it must never take it on its own. */
        may_leave_anyway: true,
        departed: false
      });
    }

    /* THE TIME HE LEFT, NOT THE TIME THE BARN'S SIGNAL LET IT THROUGH (OS1, plan D gap 3.1).
     *
     * The phone queues a departure tapped with no signal and sends `client_departed_at`, the
     * moment of the tap. It is kept only when plausible (after this route was approved, not after
     * this receipt, within 12 hours of it; see client-time.mjs); otherwise the receipt time is
     * used, exactly as before. When the two differ by more than a couple of minutes, both are
     * audited as ROUTE_DEPARTED_LATE_SYNC so nobody later mistakes a synced time for a guess.
     * The departure row stays the only door into a production session (work-state.mjs). */
    const receipt = nowIso();
    /* Bounded by the route's FIRST approval (OS1 review S3): a later re-approval rewrites
       routes.approved_at and must not make a real, earlier departure implausible. */
    const clientAt = body.client_departed_at
      ? plausibleClientTime(body.client_departed_at, receipt,
          { notBefore: await routeFirstApprovedAt(db, route) })
      : null;
    const departedTs = clientAt || receipt;
    const lateSync = clientAt && (Date.parse(receipt) - Date.parse(clientAt)) > 2 * 60 * 1000
      ? departureAudit(db, { actorId: who.driverId, action: 'ROUTE_DEPARTED_LATE_SYNC', routeId,
          after: { departed_at: clientAt, received_at: receipt } })
      : null;
    const clientRejected = body.client_departed_at && !clientAt
      ? departureAudit(db, { actorId: who.driverId, action: 'ROUTE_DEPARTED_CLIENT_TIME_REFUSED', routeId,
          after: { claimed: String(body.client_departed_at).slice(0, 40), used: receipt } })
      : null;
    const timeAudits = [lateSync, clientRejected].filter(Boolean);
    /* PL-2: on a one-load day this GO is also load 1 starting and leaving the barn. */
    const loadStartedAt = body.client_load_started_at
      ? plausibleClientTime(body.client_load_started_at, receipt,
          { notBefore: await routeFirstApprovedAt(db, route) })
      : null;
    const loadEvents = await oneLoadGoStatements(db, route, {
      driverId: who.driverId, receipt, departedAt: departedTs, clientAt, loadStartedAt });

    if (!state.ready && leavingAnyway) {
      /* DEPARTURE IS ALWAYS RECORDABLE (owner rule, OS1). A physical item outstanding (fuel,
       * straps, the shirt) does not unlock the checklist; it never did and it still does not. It
       * only decides whether the truck that left gets a time. The FR1 phone offered this only
       * when the outstanding items were system checks, which left a driver with an empty fuel
       * box exactly where Bowman was on 9/19: gone, and unrecorded. The server always accepted
       * it; what is outstanding is written down by key and by name, split physical from system,
       * so the owner can see what left without being confirmed. */
      const ts = departedTs;
      const outstanding = state.summary;
      const systemKeys = new Set(state.items.filter((i) => i.system).map((i) => i.key));
      await db.batch([
        db.prepare(
          `INSERT INTO route_departures
             (id, route_id, driver_id, delivery_date, departed_at, blocked_reason,
              write_key, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (route_id) DO UPDATE SET
             departed_at = COALESCE(route_departures.departed_at, excluded.departed_at),
             /* The outstanding list is KEPT, not cleared: this departure is a real one and an
                incomplete one, and both halves are true at once. */
             blocked_reason = excluded.blocked_reason,
             updated_at = excluded.updated_at`
        ).bind(newId('dep'), routeId, who.driverId, route.route_date || date, ts,
          outstanding, body.write_key || null, receipt, receipt),
        /* The time notes first: they are guarded by the departure audit, so they must be
           written before this batch writes it. */
        ...timeAudits,
        ...loadEvents,
        departureAudit(db, {
          actorId: who.driverId, action: 'ROUTE_DEPARTED_WITH_OUTSTANDING', routeId,
          after: {
            departed_at: ts,
            outstanding: state.missing.map((m) => m.key),
            outstanding_labels: state.missing.map((m) => m.label),
            physical_outstanding: state.missing.filter((m) => !systemKeys.has(m.key)).map((m) => m.key),
            system_outstanding: state.missing.filter((m) => systemKeys.has(m.key)).map((m) => m.key),
            problems: state.problems.map((p) => ({ key: p.key, note: p.note || null }))
          }
        })
      ]);
      await goArrivalFact(db, route, { driverId: who.driverId, deviceId: who.deviceId || null, loadEvents,
        loadStartedAt, departedAt: departedTs, receipt });
      const after = await db.prepare(
        `SELECT departed_at FROM route_departures WHERE route_id = ?`).bind(routeId).first();
      if (departRedirectedFrom) await departureRedirectAudit(db, who.driverId, routeId, departRedirectedFrom);
      return ok({
        departed: true, departed_at: after && after.departed_at,
        ...(departRedirectedFrom ? { route_id: routeId, redirected_from: departRedirectedFrom } : {}),
        left_with_outstanding: true,
        outstanding: state.missing,
        note: 'Recorded that you left, and what was still outstanding when you did.',
        work_state: await workStateFor(db, who.driverId, { date: route.route_date || date })
      });
    }

    const ts = departedTs;
    /* AN ORDINARY DEPARTURE (driver-redesign-1). The required items are answered. Whatever the driver marked
       missing on the optional part of the checklist is written down with it, by name, and nothing else is:
       an item he was never asked is not "outstanding". */
    const outstanding = state.outstanding || [];
    await db.batch([
      db.prepare(
        `INSERT INTO route_departures
           (id, route_id, driver_id, delivery_date, departed_at, blocked_reason,
            write_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (route_id) DO UPDATE SET
           departed_at = COALESCE(route_departures.departed_at, excluded.departed_at),
           blocked_reason = excluded.blocked_reason, updated_at = excluded.updated_at`
      ).bind(newId('dep'), routeId, who.driverId, route.route_date || date, ts,
        outstanding.length ? state.summary : null, body.write_key || null, receipt, receipt),
      ...timeAudits,
      ...loadEvents,
      departureAudit(db, { actorId: who.driverId, action: 'ROUTE_DEPARTED', routeId,
        after: outstanding.length
          ? { departed_at: ts, outstanding: outstanding.map((o) => o.key),
              outstanding_labels: outstanding.map((o) => o.label),
              problems: outstanding.map((o) => ({ key: o.key, note: o.note || null })) }
          : { departed_at: ts } })
    ]);

    await goArrivalFact(db, route, { driverId: who.driverId, deviceId: who.deviceId || null, loadEvents,
      loadStartedAt, departedAt: departedTs, receipt });
    const after = await db.prepare(
      `SELECT departed_at FROM route_departures WHERE route_id = ?`).bind(routeId).first();
    if (departRedirectedFrom) await departureRedirectAudit(db, who.driverId, routeId, departRedirectedFrom);
    return ok({ departed: true, departed_at: after && after.departed_at,
      ...(departRedirectedFrom ? { route_id: routeId, redirected_from: departRedirectedFrom } : {}),
      ...(outstanding.length ? { outstanding } : {}),
      note: 'Have a good one. The Operator can see you have left.',
      /* The state the server now holds, returned with the transition that
         caused it, so the phone never has to guess whether it worked. */
      work_state: await workStateFor(db, who.driverId, { date: route.route_date || date }) });
  }

  /* ---- one checklist confirmation ---- */
  const itemKey = String(body.item_key || '').trim().toUpperCase();
  const phase = String(body.phase || 'DEPARTURE').toUpperCase();
  const known = (phase === 'RETURN' ? RETURN_ITEMS : DEPARTURE_ITEMS)
    .some((i) => i.key === itemKey);
  if (!known) return badRequest('Unknown checklist item');

  const state = String(body.state || 'CONFIRMED').toUpperCase();
  if (['CONFIRMED', 'PENDING', 'NOT_APPLICABLE', 'PROBLEM'].indexOf(state) === -1) {
    return badRequest('state must be CONFIRMED, PENDING, NOT_APPLICABLE or PROBLEM');
  }
  if (state === 'PROBLEM' && !String(body.note || '').trim()) {
    return badRequest('Say what the problem is, so the Operator can fix it');
  }

  await db.batch(confirmStatements(db, {
    driverId: who.driverId, date, routeId: body.route_id || null,
    itemKey, state, note: body.note, phase,
    actorType: 'DRIVER', actorId: who.driverId, writeKey: body.write_key
  }));

  /* HSF PROPERTY PICKED UP AT THE BARN PUTS THE DRIVER THERE (timekeeping-1). The tick carries no tap time, so the
     receipt is kept and labelled as such. Best-effort: the tick is recorded. */
  try {
    await recordChecklistFact(db, { driverId: who.driverId, deviceId: who.deviceId || null, date, itemKey, state,
      phase, writeKey: body.write_key || null, receivedAt: nowIso() });
  } catch (e) { /* the checklist stands */ }

  /* The SAME shape the GET returns, including the return-phase state. The
     Driver app replaces its whole readiness object with this response, so a
     POST that answered with departure state only made the return checklist
     forget itself the moment a driver ticked one item on it. */
  const fresh = await readinessState(db, who.driverId, date);
  const departure = await db.prepare(
    `SELECT route_id, released_by, released_at, departed_at, blocked_reason
       FROM route_departures WHERE driver_id = ? AND delivery_date = ?`
  ).bind(who.driverId, date).first();
  return ok({
    delivery_date: date, ...fresh,
    departed: !!(departure && departure.departed_at),
    departed_at: departure ? departure.departed_at : null,
    return_items: await returnState(db, who.driverId, date)
  });
});
