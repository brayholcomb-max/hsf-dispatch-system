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
          event: LOAD_STARTED | LOAD_CONFIRMED | LEFT_BARN | RETURNED_TO_BARN */

import { handler, ok, badRequest, notFound, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso } from '../../_lib/db.mjs';
import { trucksByDriver, capacityOf } from '../../_lib/trucks.mjs';
import { recordObservation } from '../../_lib/capacity-learning.mjs';
import { truckForDriver } from '../../_lib/trucks.mjs';
import { compositionSnapshot } from '../../_lib/onboard-inventory.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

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
                'LOAD_COUNTED'];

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
    `SELECT load_index, event, created_at, note,
            counted_pieces, count_started_at, count_completed_at
       FROM route_load_events
      WHERE route_id = ? ORDER BY created_at ASC`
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

  const routeId = String(body.route_id || '').trim();
  if (!routeId) return badRequest('route_id is required');

  const route = await db.prepare(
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
    `SELECT id, driver_id, route_date, status, load_count, data_mode,
            approved_truck_id, approved_truck_described_as,
            version, approved_capacity_model_rev, barn_events_json
       FROM routes WHERE id = ?`
  ).bind(routeId).first();
  if (!route) return notFound('No such route');
  if (route.driver_id !== who.driverId) return forbidden('That is not your route');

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
    try {
      const { results: lines = [] } = await db.prepare(
        `SELECT s.order_id, s.load_je, o.customer_name
           FROM route_stops s JOIN orders o ON o.id = s.order_id
          WHERE s.route_id = ? AND s.load_index = ?
            AND UPPER(s.status) NOT IN ('CANCELED')
          ORDER BY s.stop_sequence`
      ).bind(routeId, loadIndex).all();

      const items = new Map();
      const ids = lines.map((l) => l.order_id);
      for (let i = 0; i < ids.length; i += 80) {
        const slice = ids.slice(i, i + 80);
        const q = slice.map(() => '?').join(',');
        const { results: rows = [] } = await db.prepare(
          `SELECT order_id, package, quantity, custom_pieces FROM order_items
            WHERE order_id IN (${q}) ORDER BY order_id, seq`
        ).bind(...slice).all();
        for (const r of rows) {
          if (!items.has(r.order_id)) items.set(r.order_id, []);
          items.get(r.order_id).push(r);
        }
      }
      compositionJson = JSON.stringify(compositionSnapshot(
        lines.map((l) => ({ ...l, items: items.get(l.order_id) || null }))));
    } catch (e) {
      /* A snapshot is a bonus; the departure is the record. A driver leaving
         the barn must never be blocked by bookkeeping — the inventory reads
         back as UNKNOWN, which is what it honestly is. */
      compositionJson = null;
    }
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

  const res = await db.prepare(
    `INSERT OR IGNORE INTO route_load_events
       (id, route_id, driver_id, delivery_date, load_index, event, planned_je,
        note, write_key, created_at, composition_json, truck_id, barn_event_json,
        counted_pieces, count_started_at, count_completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('rle'), routeId, who.driverId, route.route_date, loadIndex, event,
    eventJe,
    String(body.note || '').trim() || null, writeKey || null, ts,
    compositionJson, truckIdForLoad, barnEventJson,
    countedPieces, countStartedAt, countCompletedAt).run();

  const wrote = !!(res && res.meta && res.meta.changes);
  if (!wrote && writeKey) {
    const seen = await db.prepare(
      `SELECT created_at FROM route_load_events WHERE write_key = ?`
    ).bind(writeKey).first();
    return ok({ recorded: false, already_recorded: true,
      at: seen ? seen.created_at : null, event, load_index: loadIndex,
      note: 'Already recorded. Nothing was written a second time.' });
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
        await recordObservation(db, {
          truckId: truck.id, driverId: who.driverId,
          kind: event === 'LOAD_DID_NOT_FIT' ? 'LOAD_DID_NOT_FIT' : 'LOAD_FIT',
          je, routeId, loadIndex, deliveryDate: route.route_date,
          dataMode: route.data_mode || 'PRODUCTION',
          routeStatus: route.status,
          cutoverAt: cut ? cut.cutover_at : null,
          observedAt: ts, recordedBy: 'DRIVER:' + who.driverId,
          note: event === 'LOAD_DID_NOT_FIT'
            ? (String(body.note || '').trim() || 'Driver reported the load did not fit')
            : null
        });
      }
    } catch (e) { /* evidence is a bonus; the load event is the record */ }
  }

  return ok({ recorded: true, event, load_index: loadIndex, at: ts });
});
