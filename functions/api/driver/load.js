/* /api/driver/load — the manifest for one truckload, and the timing of it.

   Pass 5.0H.18, Gate 4. A Saturday is not a list of customers; it is a truck
   being filled, emptied over three or four driveways, driven back to the barn,
   and filled again. The planner has always known that. Approval used to discard
   it, so the phone showed a flat list and the barn trip in the middle existed
   only in whoever's head remembered it.

   This endpoint answers the two questions the driver actually has at the barn:

     WHAT GOES ON THE TRUCK RIGHT NOW — every customer in this load, with the
     canonical item lines, the piece counts, the money, and any time the
     Operator committed to. Not the whole day: putting load 2's wood on the
     truck for load 1 is the mistake this prevents.

     DOES IT FIT — the planned junior-equivalents for this load against the
     capacity the driver themselves recorded. Both numbers are shown. If the
     truck was never measured, this says UNKNOWN rather than a comfortable
     number nobody stood behind.

   The load structure is READ, never accepted. `load_index` on the stop rows was
   computed at commit from evidenced capacity; a phone that could post its own
   banding could quietly overload a truck.

     GET  ?date=YYYY-MM-DD&load=N    → the manifest for that load
     POST { route_id, load_index, event, note, write_key }
          event: LOAD_STARTED | LOAD_CONFIRMED | LEFT_BARN | RETURNED_TO_BARN
          position: { lat, lng, accuracy_m, at }   optional (barn-checkin-1): the phone's fix at the tap */

import { handler, ok, badRequest, notFound, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso } from '../../_lib/db.mjs';
import { trucksByDriver, capacityOf } from '../../_lib/trucks.mjs';
import { recordObservation } from '../../_lib/capacity-learning.mjs';
import { truckForDriver } from '../../_lib/trucks.mjs';
import { leftBarnCompositionJson } from '../../_lib/onboard-inventory.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { considerRepair } from '../../_lib/route-repair-auto.mjs';
import { refreshStaffingInBackground } from '../../_lib/staffing-refresh.mjs';
import { countLoadJe } from '../../_lib/optimizer/vendor/optimizer/count.ts';
import { seniorDeliveryOf } from '../../_lib/senior-delivery.mjs';
import { piecesFor } from '../../_lib/physical-load.mjs';
import { getActiveStandards, forWood } from '../../_lib/standards.mjs';
import { testControlsEnabled } from '../../_lib/http.mjs';
import { plausibleClientTime } from '../../_lib/client-time.mjs';
import { writeInstant, routeIsBehind, onlyRouteFor, isDayClosed, quarantineDriverWrite, etClock }
  from '../../_lib/driver-day-guard.mjs';
import { businessDate } from '../../_lib/business-date.mjs';
import { recordLoadEventFact } from '../../_lib/shift-evidence.mjs';
import { normalizeWoodType } from '../../_lib/standards.mjs';
import { countTargetInWood, applyLoadWood } from '../../_lib/load-wood.mjs';
import { judgeTap, flagsForNewEvent, locationColumns, joinFlags, BARN_TAP_EVENTS, GAP_EVENTS }
  from '../../_lib/barn-checkin.mjs';

const today = () => businessToday();

/* The events a phone may record. Anything else is refused by name rather than
   stored as a string nobody will ever be able to interpret. */
/* LOAD_DID_NOT_FIT is the one new thing a driver can say, and it is the only
   thing a person can tell us that the app cannot work out for itself: the
   difference between "it would not fit" and "he chose to make two trips".
   Everything else on this list already happens on a normal Saturday. */
const EVENTS = ['LOAD_STARTED', 'LOAD_CONFIRMED', 'LEFT_BARN', 'RETURNED_TO_BARN',
                /* 5.0H.66: A HANDOFF IS NOT A BARN. Some Saturdays end at a
                   teammate's driveway or wherever the truck could be left, and
                   until now the app called that RETURNED_TO_BARN because it was
                   the only word it had. The learning layer then paid a shift
                   against a barn arrival that never happened. Two words,
                   because they are two facts. */
                'RETURNED_TO_HANDOFF',
                'LOAD_DID_NOT_FIT',
                /* 5.0H.57: wood aboard that no customer is owed. The one piece
                   of inventory the software cannot derive — cancellations,
                   downsizes and reassignments it works out for itself. */
                'EXTRA_WOOD_ABOARD',
                /* 5.0H.81F: what the driver counted onto a COUNT load, with when
                   counting began and ended. Refused on a NO COUNT load. */
                'LOAD_COUNTED',
                /* wood-at-barn-1 (owner 2026-10-24 9:40 PM): which wood is on the truck, MEXICAN or NORMAL,
                   said by the driver once per load at the barn. Every stop on the load gets it. */
                'WOOD_LOADED',
                /* driver-undo-1 (owner 2026-11-22: "people don't have the ability to go back"): LOAD READY tapped too
                   soon, taken back before GO so he can fix the count. Recorded beside the LOAD_CONFIRMED it takes back,
                   never instead of it (the first confirmation stays; the recount is a new LOAD_COUNTED, latest wins).
                   Refused once the load has LEFT_BARN. */
                'LOAD_REOPENED'];

/* Every column the POST reads from a route, in one place, because the day guard can swap the
   route the phone named for the one the write actually belongs to (driver-day-guard-1). */
const ROUTE_COLUMNS = `id, driver_id, route_date, status, load_count, data_mode, practice_session_id,
            approved_truck_id, approved_truck_described_as,
            version, approved_capacity_model_rev, barn_events_json`;

/* Junior-equivalents actually delivered from one departed load: the lines
   frozen onto its LEFT_BARN event whose stops are now complete. Null when the
   load never left with a composition, because then nothing is known. */
async function deliveredFromLoad(db, routeId, loadIndex) {
  const left = await db.prepare(
    `SELECT composition_json FROM route_load_events
      WHERE route_id = ? AND load_index = ? AND event = 'LEFT_BARN'
      ORDER BY created_at DESC LIMIT 1`
  ).bind(routeId, loadIndex).first();
  let comp = null;
  try { comp = left && left.composition_json ? JSON.parse(left.composition_json) : null; }
  catch { comp = null; }
  const lines = comp && Array.isArray(comp.lines) ? comp.lines : null;
  if (!lines || !lines.length) return null;
  const ids = lines.map((l) => l.order_id);
  const { results: done = [] } = await db.prepare(
    `SELECT order_id FROM route_stops
      WHERE route_id = ? AND order_id IN (${ids.map(() => '?').join(',')})
        AND UPPER(status) IN ('COMPLETE', 'COMPLETED')`
  ).bind(routeId, ...ids).all();
  const delivered = new Set(done.map((r) => r.order_id));
  const je = lines.reduce((n, l) =>
    n + (delivered.has(l.order_id) && Number.isFinite(Number(l.je)) ? Number(l.je) : 0), 0);
  return Math.round(je * 1000) / 1000;
}

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || today();

  const route = await db.prepare(
    `SELECT id, route_date, status, version, load_count, capacity_je, barn_events_json
       FROM routes
      WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED'`
  ).bind(who.driverId, date).first();
  if (!route) {
    return ok({
      delivery_date: date, route: null, loads: [],
      what_to_do: 'No approved route for this day yet. The Operator sends the ' +
        'day when it is ready.'
    });
  }

  const { results: stops = [] } = await db.prepare(
    `SELECT s.id, s.order_id, s.stop_sequence, s.status, s.load_index, s.load_je,
            s.operational_snapshot_json, s.finalized_amount_cents,
            a.items_json AS amended_items_json, a.items_summary AS amended_summary,
            a.amount_due_cents AS amended_amount_cents, a.seq AS amended_seq
       FROM route_stops s
       LEFT JOIN route_stop_amendments a
              ON a.route_stop_id = s.id
             AND a.seq = (SELECT MAX(seq) FROM route_stop_amendments
                           WHERE route_stop_id = s.id)
      WHERE s.route_id = ? AND s.status != 'CANCELED'
      ORDER BY s.stop_sequence ASC`
  ).bind(route.id).all();

  /* Capacity is the driver's own evidence or nothing. `capacityOf` returns null
     for UNKNOWN and this passes the null straight through — a load screen that
     invented a denominator would be the capacity lie in a new place. */
  const truckByDriver = await trucksByDriver(db, { date: route.route_date });
  const liveCapacity = capacityOf(truckByDriver.get(who.driverId) || null);
  /* The route's stored capacity is what the day was BANDED against. If the
     driver has since re-measured the truck, both numbers matter: the bands
     cannot silently re-cut themselves under an approved day. */
  const bandedCapacity = route.capacity_je == null ? null : Number(route.capacity_je);

  const byLoad = new Map();
  for (const s of stops) {
    let snap = {};
    try { snap = JSON.parse(s.operational_snapshot_json || '{}') || {}; } catch { snap = {}; }

    /* A driver correction supersedes the frozen snapshot — same composition as
       the route download, so the manifest and the stop card never disagree. */
    let items = Array.isArray(snap.items) ? snap.items : null;
    let summary = snap.items_summary || snap.pkg || '';
    let amountCents = snap.amount_due_cents;
    if (s.amended_items_json) {
      try {
        const amended = JSON.parse(s.amended_items_json);
        if (Array.isArray(amended)) items = amended;
      } catch { /* keep the snapshot's lines rather than dropping the stop */ }
      if (s.amended_summary) summary = s.amended_summary;
      if (s.amended_amount_cents != null) amountCents = Number(s.amended_amount_cents);
    }
    /* ONE AMOUNT (5.0H.21, Part 2). The manifest totals money the driver will
       collect, so it must read the same finalized figure the stop card, the
       ledger and MONEY read. Recomposing it from snapshot-plus-amendment here
       would be a fifth place that could drift. */
    if (s.finalized_amount_cents != null) amountCents = Number(s.finalized_amount_cents);

    const idx = s.load_index == null ? 1 : Number(s.load_index);
    if (!byLoad.has(idx)) byLoad.set(idx, []);
    byLoad.get(idx).push({
      stop_id: s.id,
      order_id: s.order_id,
      stop_sequence: Number(s.stop_sequence),
      status: s.status,
      name: snap.name || '',
      address: snap.address || '',
      service: snap.service || '',
      items: items,
      items_summary: summary,
      amount_due_cents: amountCents == null ? null : Number(amountCents),
      /* The Operator's promise to this customer travels with the load, because
         "before 11:00" is a loading decision before it is a driving one. */
      time_commitment: snap.time_commitment || '',
      time_window: snap.time_window || '',
      placement_access: snap.placement_access || '',
      load_je: s.load_je == null ? null : Number(s.load_je),
      amended: s.amended_seq ? { seq: Number(s.amended_seq) } : null
    });
  }

  const { results: events = [] } = await db.prepare(
    `SELECT load_index, event, COALESCE(client_created_at, created_at) AS created_at, note,
            counted_pieces, count_started_at, count_completed_at, wood_type
       FROM route_load_events
      WHERE route_id = ? ORDER BY COALESCE(client_created_at, created_at) ASC`
  ).bind(route.id).all();

  const loadCount = Math.max(
    route.load_count == null ? 1 : Number(route.load_count),
    ...(byLoad.size ? [...byLoad.keys()] : [1]));

  /* COUNT / NO COUNT per load, from the approved route (5.0H.81E). */
  let barnEvents = null;
  try { barnEvents = route.barn_events_json ? JSON.parse(route.barn_events_json) : null; }
  catch { barnEvents = null; }

  const loads = [];
  for (let i = 1; i <= loadCount; i++) {
    const mine = byLoad.get(i) || [];
    const plannedJe = mine.reduce((n, s) => n + Number(s.load_je || 0), 0);
    const mineEvents = events.filter((e) => Number(e.load_index) === i);
    const at = (name) => {
      const row = mineEvents.filter((e) => e.event === name).pop();
      return row ? row.created_at : null;
    };
    loads.push({
      load_index: i,
      load_count: loadCount,
      /* Null when the route predates barn events: unknown, never NO COUNT. */
      count: (() => {
        const e = Array.isArray(barnEvents) ? barnEvents.find((x) => Number(x.load_index) === i) : null;
        return e ? { count: e.count, why: e.why, count_target_pieces: e.count_target_pieces } : null;
      })(),
      /* The barn trip is stated, not implied by a gap in the numbering. */
      requires_reload_first: i > 1,
      stops: mine,
      stop_count: mine.length,
      planned_je: Math.round(plannedJe * 100) / 100,
      capacity_je: bandedCapacity,
      /* No percentage when there is no capacity: a fraction with an invented
         denominator reads as a measurement. */
      fits: bandedCapacity == null ? null : plannedJe <= bandedCapacity + 0.0001,
      capacity_known: bandedCapacity != null,
      capacity_note: bandedCapacity == null
        ? 'This truck has never been measured, so nothing here can say whether ' +
          'the load fits. Record what actually fits after this run.'
        : null,
      capacity_changed_since_approval:
        liveCapacity != null && bandedCapacity != null &&
        Math.abs(liveCapacity - bandedCapacity) > 0.0001
          ? { banded_at: bandedCapacity, truck_now: liveCapacity,
              what_to_do: 'The day was planned against the older number. ' +
                'Tell the Operator before you load.' }
          : null,
      amount_due_cents: mine.reduce((n, s) => n + Number(s.amount_due_cents || 0), 0),
      all_delivered: mine.length > 0 && mine.every((s) => s.status !== 'PENDING'),
      started_at: at('LOAD_STARTED'),
      confirmed_at: at('LOAD_CONFIRMED'),
      left_barn_at: at('LEFT_BARN'),
      returned_at: at('RETURNED_TO_BARN'),
      /* The wood he said is on the truck for this load (wood-at-barn-1), or null: the stops' approved wood. */
      wood_type: (mineEvents.filter((e) => e.wood_type && (e.event === 'WOOD_LOADED' || e.event === 'LOAD_CONFIRMED')).pop() || {}).wood_type || null,
      /* THE BARN COUNT, latest recount wins (5.0H.81F). Null when nobody counted. */
      counted: (() => {
        const row = mineEvents.filter((e) => e.event === 'LOAD_COUNTED').pop();
        if (!row) return null;
        const secs = row.count_started_at && row.count_completed_at
          ? Math.round((Date.parse(row.count_completed_at) - Date.parse(row.count_started_at)) / 1000) : null;
        return { pieces: Number(row.counted_pieces), started_at: row.count_started_at || null,
          completed_at: row.count_completed_at || null, seconds: secs, recorded_at: row.created_at };
      })()
    });
  }

  return ok({
    delivery_date: date,
    route: {
      route_id: route.id, version: Number(route.version),
      load_count: loadCount, capacity_je: bandedCapacity,
      stop_order_basis: 'CAPACITY AND WORKLOAD SUGGESTION, NOT ROAD ORDER'
    },
    loads
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const event = String(body.event || '').trim().toUpperCase();
  if (!EVENTS.includes(event)) {
    return badRequest('Unknown load event. Expected one of: ' + EVENTS.join(', '),
      { recorded: false });
  }

  let routeId = String(body.route_id || '').trim();
  if (!routeId) return badRequest('route_id is required');

  let route = await db.prepare(
    /* `data_mode` WAS USED HERE AND NEVER SELECTED (found 5.0H.56 continuation).

       Thirty lines below, the capacity observation is written with
       `dataMode: route.data_mode || 'PRODUCTION'`. This SELECT did not include
       the column, so `route.data_mode` was always undefined and every
       observation claimed PRODUCTION — which is exactly the flag
       `ineligibleReason` reads to keep rehearsals and fixtures out of the
       capacity model. A practice Saturday was training the real trucks.

       Nothing else in this file reads it; the column was named in the write
       and missing from the read, which is the kind of defect that leaves no
       trace at all until somebody asks why a truck's proven floor moved on a
       day nobody delivered anything. */
    `SELECT ${ROUTE_COLUMNS} FROM routes WHERE id = ?`
  ).bind(routeId).first();
  if (!route) return notFound('No such route');
  if (route.driver_id !== who.driverId) return forbidden('That is not your route');

  /* DOES THIS WRITE BELONG TO THIS ROUTE'S DAY? (driver-day-guard-1, 2026-10-06)
   *
   * On 3 October Warrick's phone, still holding his 19 September route, posted load 1 starting at
   * 7:46 AM to that closed route, and this endpoint stored it there. The day a load event belongs
   * to is the day the phone says it happened (driver-day-guard.mjs). When that day is after the
   * route's own day, the event is not this route's:
   *
   *   - it is RE-HOMED to the driver's one approved production route on that day, when there is
   *     exactly one, it is not closed yet, and it has this load. Unambiguous, so it is applied —
   *     the load really did start, on the day it started — and audited with where it came from;
   *   - otherwise it is QUARANTINED: kept whole, an owner card raised, nothing applied anywhere.
   *
   * Both answers are 200. The 4.20.0 phone drops an event from its queue on any 200 and also on
   * any refusal, so a refusal would lose the fact with nobody told; a 200 never strands it and
   * never makes it retry. A truck-full report is never re-homed: its left-behind customers are the
   * old route's, and a repair of the wrong day from it would be worse than asking. */
  const receivedAt = nowIso();
  const happened = writeInstant(body.client_created_at, receivedAt);
  const writeDayIs = businessDate(Date.parse(happened.at));
  let redirectedFrom = null;
  if (routeIsBehind(route, writeDayIs)) {
    const wantLoad = Math.max(1, Number(body.load_index) || 1);
    const target = event === 'LOAD_DID_NOT_FIT' ? { route: null, count: 0 }
      : await onlyRouteFor(db, who.driverId, writeDayIs, ROUTE_COLUMNS);
    const t = target.route;
    const tLoads = t ? (t.load_count == null ? 1 : Number(t.load_count)) : 0;
    const tClosed = t ? await isDayClosed(db, t.id) : false;
    if (t && !tClosed && wantLoad <= tLoads) {
      redirectedFrom = { route_id: route.id, route_date: route.route_date };
      route = t;
      routeId = t.id;
      /* The phone's key names the old route, and last week's row may already hold it. The re-homed
         event gets its own deterministic key, so a replay of the same tap is still the same event. */
      const k = String(body.write_key || '').trim();
      body.write_key = k ? k + '@' + routeId : '';
    } else {
      const reason = event === 'LOAD_DID_NOT_FIT' ? 'TRUCK_FULL_ON_A_PAST_ROUTE'
        : !t ? (target.count > 1 ? 'MORE_THAN_ONE_ROUTE_THAT_DAY' : 'NO_ROUTE_THAT_DAY')
        : tClosed ? 'THAT_DAYS_ROUTE_ALREADY_CLOSED' : 'NO_SUCH_LOAD_THAT_DAY';
      const name = await db.prepare(`SELECT display_name FROM drivers WHERE id = ?`)
        .bind(who.driverId).first().catch(() => null);
      const first = String((name && name.display_name) || 'A driver').trim().split(/\s+/)[0];
      const why = {
        TRUCK_FULL_ON_A_PAST_ROUTE: 'A truck-full report names that old route\u2019s customers, so HSF did not apply it to any day.',
        MORE_THAN_ONE_ROUTE_THAT_DAY: first + ' has more than one route on ' + writeDayIs + ', so HSF could not tell which one it belongs to.',
        NO_ROUTE_THAT_DAY: first + ' has no approved route on ' + writeDayIs + '.',
        THAT_DAYS_ROUTE_ALREADY_CLOSED: first + '\u2019s ' + writeDayIs + ' route is already closed.',
        NO_SUCH_LOAD_THAT_DAY: first + '\u2019s ' + writeDayIs + ' route has no load ' + wantLoad + '.'
      }[reason];
      const q = await quarantineDriverWrite(db, {
        kind: 'LOAD_EVENT', driverId: who.driverId, route, day: writeDayIs,
        at: happened.at, basis: happened.basis, reason,
        writeKey: String(body.write_key || '').trim() || null,
        payload: { ...body, received_at: receivedAt },
        message: first + '\u2019s phone sent ' + event.replace(/_/g, ' ') + ' (load ' + wantLoad + ') at ' +
          etClock(happened.at) + ' against the ' + route.route_date + ' route, a day that was already over. ' +
          why + ' Nothing was changed. If ' + first + ' worked on ' + writeDayIs + ', check that day\u2019s ' +
          'loads and hours.'
      });
      return ok({ recorded: false, quarantined: true, quarantine_id: q.id, reason,
        event, load_index: wantLoad,
        note: 'Kept for the office to look at. It was not added to the ' + route.route_date + ' route.' });
    }
  }

  const loadIndex = Math.max(1, Number(body.load_index) || 1);
  const declared = route.load_count == null ? 1 : Number(route.load_count);
  if (loadIndex > declared) {
    return badRequest('This day has ' + declared + ' load(s). There is no load ' +
      loadIndex + ' to record.', { recorded: false, load_count: declared });
  }

  /* THE BARN COUNT (5.0H.81F, Stage C2).
   *
   * Only a COUNT load is counted, so a count against a NO COUNT load (or a day
   * with no barn events) is refused: it would be evidence of work HSF told the
   * driver not to do. The pieces are what the driver counted onto the truck.
   * The two times are the phone's own; they are kept only when they describe a
   * possible count (both real, in order, under six hours), otherwise null.
   * Count time is learned from real stamps, never filled in. */
  let countedPieces = null, countStartedAt = null, countCompletedAt = null;
  if (event === 'LOAD_COUNTED') {
    let all = null;
    try { all = route.barn_events_json ? JSON.parse(route.barn_events_json) : null; }
    catch { all = null; }
    const be = Array.isArray(all) ? all.find((e) => Number(e.load_index) === loadIndex) : null;
    if (!be || be.count !== 'COUNT') {
      return badRequest('Load ' + loadIndex + ' is not a COUNT load, so there is no barn count to record.',
        { recorded: false, reason: 'NOT_A_COUNT_LOAD' });
    }
    const n = Number(body.counted_pieces);
    if (!Number.isInteger(n) || n <= 0 || n > 5000) {
      return badRequest('counted_pieces must be the whole number of pieces counted onto the truck.',
        { recorded: false, reason: 'BAD_COUNT' });
    }
    countedPieces = n;
    const s = Date.parse(body.count_started_at || ''), c = Date.parse(body.count_completed_at || '');
    if (Number.isFinite(s) && Number.isFinite(c) && s <= c && c - s <= 6 * 3600 * 1000) {
      countStartedAt = new Date(s).toISOString();
      countCompletedAt = new Date(c).toISOString();
    }
  }

  /* WHICH WOOD IS ON THE TRUCK (wood-at-barn-1). WOOD_LOADED must name one of the two woods; LOAD_CONFIRMED
     may carry the same answer. An older phone (4.26.5) sends neither, and its loads are recorded exactly as
     before: every stop keeps the wood approval stamped. */
  const woodSaid = normalizeWoodType(body.wood_type);
  if (event === 'WOOD_LOADED' && !woodSaid) {
    return badRequest('wood_type must be MEXICAN or NORMAL.', { recorded: false, reason: 'BAD_WOOD' });
  }
  const eventWood = (event === 'WOOD_LOADED' || event === 'LOAD_CONFIRMED') ? woodSaid : null;

  /* IDEMPOTENT REPLAY. The phone records these offline and flushes later; a
     retried confirmation must not become a second one, because the timings are
     the evidence base Part 4 measures actual-versus-planned against. */
  const writeKey = String(body.write_key || '').trim();
  if (writeKey) {
    const seen = await db.prepare(
      `SELECT id, created_at FROM route_load_events WHERE write_key = ?`
    ).bind(writeKey).first();
    if (seen) {
      return ok({ recorded: false, already_recorded: true, at: seen.created_at,
        note: 'Already recorded. Nothing was written a second time.' });
    }
  }

  /* NOT AFTER GO (driver-undo-1). A load that left the barn stays confirmed: the truck is on the road. */
  if (event === 'LOAD_REOPENED') {
    const left = await db.prepare(
      `SELECT 1 AS x FROM route_load_events WHERE route_id = ? AND load_index = ? AND event = 'LEFT_BARN' LIMIT 1`
    ).bind(routeId, loadIndex).first();
    if (left) {
      return badRequest('Load ' + loadIndex + ' already left the barn, so it stays ready. Nothing was changed.',
        { recorded: false, reason: 'ALREADY_LEFT' });
    }
  }

  /* The planned size of this load, stored with the event so a later comparison
     of planned against actual does not depend on the stops still being
     unchanged. */
  const planned = await db.prepare(
    `SELECT COALESCE(SUM(load_je), 0) AS je FROM route_stops
      WHERE route_id = ? AND load_index = ?`
  ).bind(routeId, loadIndex).first();

  /* WHAT IS ACTUALLY ON THE TRUCK, PHOTOGRAPHED AS IT PULLS AWAY (5.0H.57).
   *
   * `planned_je` above records HOW MUCH left. It cannot record WHAT left, and
   * the difference decides whether a late order at half past eleven can be
   * served from the bed or needs a trip back to the barn.
   *
   * It has to be frozen here rather than derived later, and the reason is
   * specific: working out what is still aboard means matching deliveries
   * against the customers who were loaded — and a mid-day repair rewrites
   * exactly those route rows. By two o'clock the route says C belongs to
   * Colby, and C's wood has been in Conrad's truck since eight.
   *
   * Only for LEFT_BARN. A load being confirmed or a truck coming back are
   * different facts and neither of them is a departure. */
  let compositionJson = null;
  let truckIdForLoad = route.approved_truck_id || null;
  if (event === 'LEFT_BARN') {
    /* A snapshot is a bonus; the departure is the record. A driver leaving
       the barn must never be blocked by bookkeeping — the inventory reads
       back as UNKNOWN (null), which is what it honestly is. The same reader
       serves a one-load day's GO (readiness.js, PL-2). */
    compositionJson = await leftBarnCompositionJson(db, routeId, loadIndex);
  }

  const ts = nowIso();
  /* CHECKING THEN INSERTING IS NOT IDEMPOTENT ON ITS OWN.

     The replay check above is a read, and a phone flushing its outbox twice at
     once can pass it twice. `INSERT OR IGNORE` against the unique write-key
     index makes the database the arbiter rather than the gap between two
     statements — the same defect Codex found in the 5.0H.15 compare-and-swap,
     which only compared. The loser of the race gets the same honest answer the
     replay path gives, instead of a 500 at a barn with one bar of signal. */
  /* WHAT SIZE THIS EVENT IS ABOUT.
   *
   * For every load event the answer is the planned load, read from the route —
   * a phone is not trusted to state how much wood the barn put on a truck.
   *
   * EXTRA_WOOD_ABOARD is the one exception and it has to be: it is a driver
   * saying there is wood aboard that no customer is owed, which is precisely
   * the thing no route row records. It is bounded to something a person could
   * plausibly mean by "a bit spare" — an eyeballed truck bed is not a
   * measurement, and a mistyped 40 must not become forty Juniors of imaginary
   * inventory that a late order is then planned against. */
  let eventJe = planned ? Number(planned.je) : null;
  if (event === 'EXTRA_WOOD_ABOARD') {
    const stated = Number(body.je);
    eventJe = Number.isFinite(stated) && stated >= 0 && stated <= 5
      ? Math.round(stated * 100) / 100
      : null;
  }

  /* THE BARN EVENT AS IT STOOD WHEN LOADING BEGAN (5.0H.81E).
   *
   * COUNT or NO COUNT, the target, the deliveries it was for, the route version
   * and the capacity model it was derived under, photographed the moment the
   * driver starts this load. After this the departure is history: a later
   * cancellation or new order re-derives the future and never this row. Only
   * for LOAD_STARTED, and only when the approved route carried barn events. */
  let barnEventJson = null;
  if (event === 'LOAD_STARTED') {
    try {
      const all = route.barn_events_json ? JSON.parse(route.barn_events_json) : null;
      const mineEvent = Array.isArray(all)
        ? all.find((e) => Number(e.load_index) === loadIndex) : null;
      if (mineEvent) {
        barnEventJson = JSON.stringify({ ...mineEvent, executed: true,
          route_version: route.version == null ? null : Number(route.version),
          capacity_model_rev: route.approved_capacity_model_rev || null,
          frozen_at: ts });
      }
    } catch (e) { barnEventJson = null; }
  }
  /* A COUNT LOAD'S TARGET IN THE WOOD HE LOADED (wood-at-barn-1). The approved target was worked out in the
     office's wood: 221 for a normal Junior, 168 for a Mexican one (rev 7's 160; 189 on rev 6's 180). Kept on the WOOD_LOADED row, so the
     barn-count learning judges what he counted against the wood that was really on the truck. */
  let woodTarget = null;
  if (event === 'WOOD_LOADED') {
    woodTarget = await countTargetInWood(db, route, loadIndex, woodSaid).catch(() => null);
    if (woodTarget !== null) {
      barnEventJson = JSON.stringify({ load_index: loadIndex, count: 'COUNT', count_target_pieces: woodTarget,
        wood_type: woodSaid, derived: 'WOOD_AT_BARN', frozen_at: ts });
    }
  }

  /* THE PHONE'S OWN TIME (OS1, plan D gap 3.2, migration 0079). A LEFT_BARN tapped at a barn
     with no signal is queued and reaches here from the road; `created_at` is this receipt and
     stays so. `client_created_at` is when it happened, kept only when plausible (client-time.mjs),
     and the timing readers use COALESCE(client_created_at, created_at). */
  const clientAt = plausibleClientTime(body.client_created_at, ts);

  /* WHERE THE PHONE WAS, AND WHETHER THIS WAS A LOAD (barn-checkin-1, owner 2026-11-22).
   *
   * Milo tapped LOAD STARTED and the wood at 9:13 on the road and got to the barn after 10:00; Desmond tapped both at 8:07
   * with no signal and no GPS. A barn tap is judged against where the phone was (the fix it carried, else the nearest
   * shared fix within 10 minutes): OFF_SITE and NO_LOCATION are kept on the row as flags, and a LOAD STARTED to LOAD READY
   * (else GO) of under two minutes is IMPLAUSIBLE_GAP. THE TAP IS ALWAYS RECORDED: a driver is never stopped from
   * loading. Flagged loads are never learned from and an OFF_SITE tap is never a barn arrival (barn-checkin.mjs). Never
   * on practice, and a failure here records the tap unjudged, exactly as before. */
  let honesty = null;
  if ((BARN_TAP_EVENTS.includes(event) || GAP_EVENTS.includes(event)) && !route.practice_session_id &&
      String(route.data_mode || 'PRODUCTION').toUpperCase() !== 'PRACTICE') {
    try {
      const tapAt = clientAt || ts;
      const judged = BARN_TAP_EVENTS.includes(event)
        ? await judgeTap(db, { driverId: who.driverId, date: route.route_date, tapAt, bodyPosition: body.position || null })
        : null;
      const { results: existing = [] } = await db.prepare(
        `SELECT event, note, COALESCE(client_created_at, created_at) AS at FROM route_load_events
          WHERE route_id = ? AND load_index = ? AND event IN ('LOAD_STARTED', 'LOAD_CONFIRMED', 'LEFT_BARN')`
      ).bind(routeId, loadIndex).all();
      honesty = { judged, flags: flagsForNewEvent({ event, verdict: judged ? judged.verdict : null, existing, at: tapAt,
        note: String(body.note || '').trim() || null }) };
    } catch (e) { honesty = null; }
  }
  const loc = locationColumns(honesty && honesty.judged);

  const rowId = newId('rle');
  const res = await db.prepare(
    `INSERT OR IGNORE INTO route_load_events
       (id, route_id, driver_id, delivery_date, load_index, event, planned_je,
        note, write_key, created_at, composition_json, truck_id, barn_event_json,
        counted_pieces, count_started_at, count_completed_at, client_created_at, wood_type,
        lat, lng, accuracy_m, fix_at, fix_source, barn_distance_m, location_verdict, honesty_flags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(rowId, routeId, who.driverId, route.route_date, loadIndex, event,
    eventJe,
    String(body.note || '').trim() || null, writeKey || null, ts,
    compositionJson, truckIdForLoad, barnEventJson,
    countedPieces, countStartedAt, countCompletedAt, clientAt, eventWood,
    loc.lat, loc.lng, loc.accuracy_m, loc.fix_at, loc.fix_source, loc.barn_distance_m, loc.location_verdict,
    honesty ? joinFlags(honesty.flags) : null).run();

  const wrote = !!(res && res.meta && res.meta.changes);
  if (!wrote && writeKey) {
    const seen = await db.prepare(
      `SELECT created_at FROM route_load_events WHERE write_key = ?`
    ).bind(writeKey).first();
    return ok({ recorded: false, already_recorded: true,
      at: seen ? seen.created_at : null, event, load_index: loadIndex,
      note: 'Already recorded. Nothing was written a second time.' });
  }

  /* EVERY STOP ON THE LOAD GOES OUT IN THE WOOD HE SAID (wood-at-barn-1). The latest statement by the phone's own
     time wins, so a late-flushed early answer never overrides his correction. Best-effort: the event is the record,
     and the next statement (or LOAD_CONFIRMED) applies it again. */
  let woodApplied = null;
  if (eventWood) woodApplied = await applyLoadWood(db, routeId, loadIndex).catch(() => null);

  /* THE SHIFT'S OWN FACTS, AT THE TAP (timekeeping-1). Load 1 being loaded puts the driver at the barn; the last
     load's RETURNED_TO_BARN is the truck back at the barn. Written to shift_events after the day guard has placed the
     event, with the phone time this handler already judged plausible. Best-effort: the load event is the record. */
  try {
    await recordLoadEventFact(db, { route, driverId: who.driverId, deviceId: who.deviceId || null, event,
      loadIndex, writeKey: writeKey || null, rowId, clientAt: body.client_created_at || null,
      occurredAt: clientAt, receivedAt: ts, note: String(body.note || '').trim() || null,
      location: honesty && honesty.judged ? honesty.judged : null });
  } catch (e) { /* the load event stands; the shift fact can be derived again from it */ }

  /* WHERE A RE-HOMED EVENT CAME FROM, kept beside it (driver-day-guard-1). The row itself is the
     right day's; this says which route the phone named, so nobody later reads it as a tap made on
     today's screen. Best-effort: the event is already recorded. */
  if (redirectedFrom) {
    await db.prepare(
      `INSERT INTO audit_log
         (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
       VALUES (?, 'DRIVER', ?, 'DRIVER_EVENT_REDIRECTED', 'route', ?, ?, ?, ?)`
    ).bind(newId('aud'), who.driverId, routeId, JSON.stringify(redirectedFrom),
      JSON.stringify({ route_id: routeId, route_date: route.route_date, event, load_index: loadIndex,
        write_key: writeKey || null, happened_at: happened.at, time_basis: happened.basis }), ts)
      .run().catch(() => null);
  }

  /* THE TRUCK LEARNS, AND NOBODY HAD TO DO ANYTHING.

     A truck pulling away from the barn is proof that what is in it fits. That
     is the whole training signal, and it costs a driver nothing because leaving
     the barn is already recorded. The only thing a person has to say out loud
     is the opposite case, which is why LOAD_DID_NOT_FIT exists.

     Everything about eligibility — practice, tests, cancelled days, work from
     before the cutover — is decided inside recordObservation, so this stays a
     single call and there is one place that can be wrong. A failure here must
     never fail the driver's request: the load event is the operational fact and
     it is already written. */
  /* WHAT A LOAD ACTUALLY PROVES (5.0H.81E). Leaving the barn used to file the
     PLANNED size of the load as proof the truck holds at least that much. On a
     NO COUNT load nobody measured what went on, and a load that left is not yet
     a load that was carried: the planned number was a prediction filed as an
     observation. What a returning truck proves is the wood it actually
     delivered from that load, read from the composition frozen when it left and
     the stops since completed. A load with no frozen composition proves nothing.
     A reported DID NOT FIT is a person's statement about the planned load and is
     unchanged. */
  let je = null;
  if (event === 'LOAD_DID_NOT_FIT') je = planned ? Number(planned.je) : null;

  /* TRUCK IS FULL — WHAT DID GO ON (P2R, 2026-09-21).
   *
   * This used to record only the WHOLE planned load as "did not fit", which
   * threw away the one number that actually says what the truck holds: what
   * DID go on. The driver is not asked to work that out in Junior-equivalents
   * — he taps which customers' wood is still at the barn, and the arithmetic
   * happens here, from the same per-stop sizes the load was planned with.
   *
   * WHY is asked too, because it decides whether this is evidence about the
   * truck at all. "It physically would not fit" is. "I chose two trips", "the
   * schedule moved" or "not sure" are facts about the day; they are stored and
   * never teach the truck anything. */
  let missFitJe = null, missCause = null, leftBehind = [];
  let missLeftOrders = [], missLoadedOrders = [];
  if (event === 'LOAD_DID_NOT_FIT') {
    missCause = String(body.cause || 'SPACE_LIMITED').toUpperCase();
    const ids = Array.isArray(body.left_behind_stop_ids)
      ? body.left_behind_stop_ids.map(String).filter(Boolean) : [];
    if (ids.length) {
      const { results: onLoad = [] } = await db.prepare(
        `SELECT s.id, s.order_id, s.load_je, s.wood_type, o.package, o.custom_pieces,
                o.pricing_treatment, o.canonical_key, o.amount_override_cents, o.amount_override_reason
           FROM route_stops s JOIN orders o ON o.id = s.order_id
          WHERE s.route_id = ? AND s.load_index = ?`
      ).bind(routeId, loadIndex).all().catch(() => ({ results: [] }));
      /* Only stops that really are on THIS load count. A stale phone naming a
         stop from another load must not make the truck look smaller. */
      const named = new Set(ids);
      leftBehind = onLoad.filter((r) => named.has(r.id)).map((r) => r.id);
      missLeftOrders = onLoad.filter((r) => named.has(r.id)).map((r) => r.order_id);
      missLoadedOrders = onLoad.filter((r) => !named.has(r.id)).map((r) => r.order_id);
      /* PIECES, EXACTLY AS THE PAGETT COUNTS THEM. A counted load's spare is
         ceil(pieces x 1.05) whole sticks — 221 for a Junior, not 220.5 — so the
         room it takes has to be worked out from pieces the same way day-commit
         does, or the truck that just carried a Junior and its spare is judged
         unable to carry exactly that. */
      const std = await getActiveStandards(db).catch(() => null);
      const lineRows = new Map();
      const oids = onLoad.map((r) => r.order_id);
      if (oids.length) {
        const q = oids.map(() => '?').join(',');
        const { results: rows = [] } = await db.prepare(
          `SELECT order_id, package, quantity, custom_pieces FROM order_items
            WHERE order_id IN (${q}) ORDER BY order_id, seq`).bind(...oids).all()
          .catch(() => ({ results: [] }));
        for (const r of rows) {
          if (!lineRows.has(r.order_id)) lineRows.set(r.order_id, []);
          lineRows.get(r.order_id).push(r);
        }
      }
      const went = onLoad.filter((r) => !named.has(r.id)).map((r) => {
        const lines = lineRows.get(r.order_id);
        /* In the stop's wood (wood-type-1): a Mexican Junior that went on is its revision's count (160 on rev 7), not 210. */
        const pieces = std ? piecesFor({ items: lines && lines.length ? lines : null,
          package: r.package, custom_pieces: r.custom_pieces, senior_delivery: seniorDeliveryOf(r, lines) },
          forWood(std, r.wood_type)) : null;
        return { id: r.id, je: Number(r.load_je) || 0, pieces: pieces === undefined ? null : pieces };
      });
      /* WHAT PHYSICALLY WENT ON, ON THE SAME BASIS CAPACITY IS JUDGED ON.
       *
       * The last load of a day is COUNTED, and its 5% spare rides on the truck
       * too — count.ts is explicit that "the 5% is wood, so it takes room". The
       * first version of this subtracted plain delivery sizes, which on a
       * counted load under-reports what the truck held by exactly that spare,
       * and today's plan then refused its own repair for want of 5%. So the
       * one function that computes a counted load's room is asked here too. */
      let counted = false;
      try {
        const events = route.barn_events_json ? JSON.parse(route.barn_events_json) : null;
        const ev = Array.isArray(events) ? events.find((e) => Number(e.load_index) === loadIndex) : null;
        counted = !!(ev && ev.count === 'COUNT');
      } catch (e) { counted = false; }
      const f = went.length ? (counted ? countLoadJe(went) : went.reduce((t, x) => t + x.je, 0)) : 0;
      /* Kept to six places, not three. Rounding a PROVEN load down under-reports
         it: a Junior and its counted spare is 221/210 = 1.052381, and 1.052 is a
         truck that could not carry what it just carried. */
      missFitJe = f > 0 && leftBehind.length ? Math.round(f * 1e6) / 1e6 : null;
    }
  }
  if (event === 'RETURNED_TO_BARN' || event === 'RETURNED_TO_HANDOFF') {
    je = await deliveredFromLoad(db, routeId, loadIndex).catch(() => null);
  }
  if ((event === 'RETURNED_TO_BARN' || event === 'RETURNED_TO_HANDOFF' ||
       event === 'LOAD_DID_NOT_FIT') && je > 0) {
    try {
      /* WHICH TRUCK LEARNED THIS (5.0H.56 continuation, Item 3).

         This was `SELECT id FROM trucks WHERE driver_id = ? LIMIT 1` — the
         first row the database happened to return. That was correct while a
         driver had one truck. It is now the most damaging line in the file:
         Lowell leaves the barn in his Frontier and the evidence is written
         against his father's Silverado, or the reverse.

         And this evidence is not a soft signal. Observed bounds OUTRANK the
         geometry model by design, permanently, and a load written against the
         wrong truck raises a floor that truck never earned — so the planner
         will one day load a Frontier to a Silverado's proven capacity and the
         wood will not go on. Learning from a guess is worse than not learning.

         THE ROUTE ALREADY KNOWS. `approved_truck_id` was frozen onto the route
         when the day was approved, against the truck the plan was actually
         built for. That is the authority here, because it is the truck the
         load was sized against. The day's choice is the fallback for routes
         approved before that column existed, and if neither answers, NOTHING
         is recorded — an unattributed load teaches no truck anything. */
      let truckId = route.approved_truck_id || null;
      if (!truckId) {
        const resolved = await truckForDriver(db, who.driverId, { date: route.route_date });
        truckId = resolved ? resolved.id : null;
      }
      const truck = truckId ? { id: truckId } : null;
      const cut = await db.prepare(
        `SELECT cutover_at FROM go_live_cutover ORDER BY cutover_at DESC LIMIT 1`
      ).first().catch(() => null);
      if (truck && truck.id) {
        const learned = await recordObservation(db, {
          truckId: truck.id, driverId: who.driverId,
          kind: event === 'LOAD_DID_NOT_FIT' ? 'LOAD_DID_NOT_FIT' : 'LOAD_FIT',
          je, routeId, loadIndex, deliveryDate: route.route_date,
          dataMode: route.data_mode || 'PRODUCTION',
          routeStatus: route.status,
          cutoverAt: cut ? cut.cutover_at : null,
          observedAt: ts, recordedBy: 'DRIVER:' + who.driverId,
          note: event === 'LOAD_DID_NOT_FIT'
            ? (String(body.note || '').trim() || 'Driver reported the load did not fit')
            : null,
          cause: missCause, fitJe: missFitJe
        });

        /* TODAY'S TRUTH, AT ONCE. A truck that would not take its planned load
           is planned as the truck it actually is for the rest of TODAY — without
           waiting for three Saturdays of learning, and without touching what
           tomorrow is planned at. Only a space-limited miss with a real "what did
           go on" does this: a driver's choice is not evidence the truck is
           smaller. A second report the same day replaces the first. */
        if (event === 'LOAD_DID_NOT_FIT' && missCause === 'SPACE_LIMITED' && missFitJe > 0 &&
            String(route.data_mode || 'PRODUCTION').toUpperCase() !== 'PRACTICE') {
          await db.prepare(
            `INSERT INTO truck_day_capacity
               (id, delivery_date, truck_id, driver_id, capacity_je, planned_je,
                observation_id, route_id, load_index, loaded_order_ids_json,
                left_behind_order_ids_json, recorded_at, recorded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (delivery_date, truck_id) DO UPDATE SET
               capacity_je = excluded.capacity_je, planned_je = excluded.planned_je,
               observation_id = excluded.observation_id, route_id = excluded.route_id,
               load_index = excluded.load_index,
               loaded_order_ids_json = excluded.loaded_order_ids_json,
               left_behind_order_ids_json = excluded.left_behind_order_ids_json,
               recorded_at = excluded.recorded_at, recorded_by = excluded.recorded_by`
          ).bind(newId('tdc'), route.route_date, truck.id, who.driverId, missFitJe,
            Number(je) || null, learned && learned.observation_id ? learned.observation_id : null,
            routeId, loadIndex, JSON.stringify(missLoadedOrders), JSON.stringify(missLeftOrders),
            ts, 'DRIVER:' + who.driverId).run().catch(() => null);
        }
      }
    } catch (e) { /* evidence is a bonus; the load event is the record */ }
  }

  /* THE MISS REPAIRS TODAY, AT ONCE (P2R, 2026-09-21).
   *
   * Nobody at a desk has to notice. The repair is worked out the moment the
   * driver says the truck is full, and — because the same driver keeps the same
   * customers and only the reload moves — it applies on its own through the one
   * approval path, whose preflight still refuses anything that breaks a promise.
   * Run in the background: a driver standing at a barn with one bar of signal
   * gets his answer now, not after a route optimization. */
  let repair = null;
  if (event === 'LOAD_DID_NOT_FIT' && String(route.data_mode || 'PRODUCTION').toUpperCase() !== 'PRACTICE') {
    const run = considerRepair(db, context.env, route.route_date, {
      trigger: 'CAPACITY_MISS', ref: writeKey || routeId + ':' + loadIndex });
    /* A miss can move the truck's working capacity; staffing follows (CR1, coalesced). */
    /* No event sync here (OCP1): this request may already be running a route repair in the
       background, and the gate proved a sync beside that solve takes the local runtime down. The
       feed catches up on the next checkpoint, TODAY load or notifier run. */
    refreshStaffingInBackground(context, db);
    /* Waiting is a test aid only: in production a barn request never blocks on
       an optimization, whatever the client asks for. */
    const wait = body.wait_for_repair === true && testControlsEnabled(context.env);
    if (context.waitUntil && !wait) {
      context.waitUntil(run.catch(() => null));
    } else {
      repair = await run.catch(() => null);
    }
  }

  return ok({ recorded: true, event, load_index: loadIndex, at: ts,
    /* barn-checkin-1: what HSF made of where the phone was. Said to the phone; never a refusal. */
    ...(honesty ? { location_verdict: honesty.judged ? honesty.judged.verdict : null, flags: honesty.flags } : {}),
    ...(eventWood ? { wood_type: eventWood, wood_applied: woodApplied ? woodApplied.wood_type || null : null,
      ...(woodTarget !== null ? { count_target_pieces: woodTarget } : {}) } : {}),
    ...(redirectedFrom ? { route_id: routeId, redirected_from: redirectedFrom } : {}),
    ...(repair ? { repair: { verdict: repair.verdict, reasons: repair.reasons || [] } } : {}),
    /* The miss changes today's route, so the phone is told a new route is on
       its way rather than being left to guess (P2R). */
    ...(event === 'LOAD_DID_NOT_FIT' ? {
      left_behind_stop_ids: leftBehind, fit_je: missFitJe, cause: missCause,
      route_update_expected: true } : {}) });
});
