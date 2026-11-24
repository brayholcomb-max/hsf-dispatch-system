/* GET /api/driver/route/current

   Returns the ONE approved route belonging to the calling device's driver:
   today's if there is one, otherwise the next upcoming one. Everything is
   filtered by the driver_id resolved from the device token, so a driver can
   never see another driver's route or another customer's details.

   ?date=YYYY-MM-DD pins a specific date (used by tests and by the operator
   when helping a driver over the phone).

   PRIVACY CONTRACT (5.0B), enforced here in the DATA, not with CSS:

     ?view=list  (default for the whole-route view)
        The driver sees the ROUTE ORDER as ADDRESSES ONLY. Future stops carry
        no name, phone, payment, placement/access, review context or notes.
     ?view=full  or  ?stop=<stop_id>
        Full customer detail, and only for the CURRENT/NEXT stop — the first
        stop that is still PENDING — plus any stop already completed (the driver
        needs their own record of what they just did).

   Honest limitation: to execute offline a phone must hold what it will need.
   With view=list the server never sends future-stop details at all, so nothing
   private is on the phone to browse. A future pass that pre-downloads a whole
   day for deep-offline use must revisit this; see
   docs/NEXT_DRIVER_SHARED_DATA_CANDIDATE.md. */

import { handler, ok, unauthorized, forbidden, notFound, requireDb, fail } from '../../../_lib/http.mjs';
import { driverGuard } from '../../../_lib/auth.mjs';
import { dollarStringFromCents, newId } from '../../../_lib/db.mjs';
import { businessToday, yesterdayOf } from '../../../_lib/business-date.mjs';
import { PAYMENT_DUE, WORK_DELIVERY } from '../../../_lib/payment-obligation.mjs';
import { commitmentInterval } from '../../../_lib/commitments.mjs';
import { defaultAssumptions, serviceMinutesForItems } from '../../../_lib/optimizer/adapter.mjs';
import { getActiveStandards, getStandardsByRev, woodPricingFor } from '../../../_lib/standards.mjs';
import { stopWoodOf } from '../../../_lib/wood-type.mjs';
import { customerAmountFor } from '../../../_lib/price-truth.mjs';
import { agreedPiecesOf } from '../../../_lib/agreed-price.mjs';
import { isFillMySpace } from '../../../_lib/order-items.mjs';
import { driverGreetName } from '../../../_lib/customer-name.mjs';
import { splitPartner, isZeroTrip, mentionedOrderIds } from '../../../_lib/split-trips.mjs';
import { navPointFor } from '../../../_lib/address-truth.mjs';
import { photosByOrder, liveOrderUpdate } from '../../../_lib/order-photos.mjs';
import { extraWorkByOrder, extraWorkForDriver } from '../../../_lib/extra-work.mjs';
import { toldFor } from '../../../_lib/time-windows.mjs';
import { priorReviewsFor, priorReviewForDriver, reviewFeedFresh, reviewKnownForDriver } from '../../../_lib/prior-review.mjs';
import { officeAddedFor } from '../../../_lib/move-stops.mjs';
import { seniorDeliveryOf } from '../../../_lib/senior-delivery.mjs';
import { readLoadingSettings } from '../../../_lib/loading-settings.mjs';
import Pricing from '../../../../pricing.js';

/* WHEN THE DRIVER IS DUE AT THE BARN (release-c-1, owner 2026-10-16: "show the barn time, a little overestimated so
   they arrive early"). The time frozen with the approved route (routes.planned_schedule_json, written once at approval
   from the plan's `starts_at_barn`, "6:45 AM"). The phone shows it rounded DOWN to the quarter hour and 15 minutes
   earlier (barnByMin in app.js), so this sends the plan's own figure and nothing invented: a route approved without
   one sends null and the phone says no barn time. */
export function barnStartOf(plannedScheduleJson) {
  let p = null;
  try { p = plannedScheduleJson ? JSON.parse(plannedScheduleJson) : null; } catch { p = null; }
  const clock = p && p.starts_at_barn ? String(p.starts_at_barn).trim() : '';
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(clock);
  if (!m) return { starts_at_barn: null, starts_at_barn_min: null };
  const h = Number(m[1]) % 12 + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  return { starts_at_barn: clock, starts_at_barn_min: h * 60 + Number(m[2]) };
}

export function breaksOf(plannedScheduleJson) {
  let p = null;
  try { p = plannedScheduleJson ? JSON.parse(plannedScheduleJson) : null; } catch { p = null; }
  return (p && Array.isArray(p.breaks) ? p.breaks : []).filter((b) => b && b.until).map((b) => ({
    from: b.from || null, until: String(b.until), before_load: Number.isFinite(Number(b.before_load)) && b.before_load !== null ? Number(b.before_load) : null }));
}

const newDownloadId = () => newId('dl');

/* THE PRICE LIST THE PHONE SHOWS WHEN NO STOP IS BEING PRICED (price-calc-1, owner Bray 2026-11-13: "In practice mode
   ... the order calculator ... I'm seeing the OLD pricing"). Help's Order calculator and every Practice stop priced
   themselves from the highest revision any stop on the phone carried, so a phone still holding last weekend's route
   (stamped rev 8, $295) showed $295 after the 11/9 price change. Each stop keeps its own revision (an honored old
   quote stays old); this is the ACTIVE revision, sent with every answer to this GET, route or no route, in the same
   shape a stop's wood_pricing has, so the phone prices the calculator and Practice from today's list. */
async function activeStandardsForPhone(db) {
  try { return woodPricingFor(await getActiveStandards(db)); } catch { return null; }
}

/* THE ROUTE A DRIVER SHOULD BE WORKING (livefix-2, 2026-10-11).

   This returned the EARLIEST approved route from yesterday on, finished or not. Two things went wrong on the
   weekend of 10/10:

     - Saturday 6:12 PM Warrick closed his day and cleared his phone. The next sync was handed the same
       Saturday route again (still "approved", still today), and the phone laid out four undone stops
       for a day that was over.
     - Sunday 1:45 PM his Sunday route was approved. His phone asked at 1:57, 3:05 and 5:05 PM and was
       handed Saturday's route every time, because Saturday sorts first. Sunday's was never offered.

   A route is FINISHED when its day was closed, or when its date is before today and nothing on it is left to
   do. A finished route is history, not the day's work: it is never offered as the current route, whether or
   not a later one exists (the Operator can still pin it with ?date=). A past route with work still open (a
   driver finishing after midnight, a day not yet closed) keeps its place. With nothing to do the answer is
   the ordinary "no approved route" one, and the phone keeps whatever it already holds. */
async function currentRoute(db, driverId, floor) {
  const { results: routes = [] } = await db.prepare(
    `SELECT * FROM routes
      WHERE driver_id = ? AND status = 'APPROVED' AND route_date >= ?
      ORDER BY route_date ASC LIMIT 8`
  ).bind(driverId, floor).all();
  const today = businessToday();
  for (const r of routes) {
    const closed = await db.prepare(`SELECT 1 AS n FROM route_day_close WHERE route_id = ?`).bind(r.id).first();
    if (closed) continue;
    if (String(r.route_date) >= today) return r;
    const open = await db.prepare(
      `SELECT 1 AS n FROM route_stops s
        WHERE s.route_id = ? AND UPPER(s.status) = 'PENDING'
          AND s.operational_snapshot_json IS NOT NULL AND TRIM(s.operational_snapshot_json) != ''
        LIMIT 1`
    ).bind(r.id).first();
    if (open) return r;
  }
  return null;
}

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const url = new URL(context.request.url);
  const pinned = url.searchParams.get('date');
  const view = (url.searchParams.get('view') || 'full').toLowerCase();

  /* Yesterday in Georgia as the floor. This used to be yesterday in UTC, a
     deliberate fudge so a Saturday route stayed reachable for a driver still
     working after midnight UTC — which is 8 PM at the customer's house. With
     a real business date the fudge is unnecessary and the floor is honest. */
  const floor = yesterdayOf(businessToday());

  const route = pinned
    ? await db.prepare(
        `SELECT * FROM routes
          WHERE driver_id = ? AND status = 'APPROVED' AND route_date = ?`
      ).bind(who.driverId, pinned).first()
    : await currentRoute(db, who.driverId, floor);

  if (!route) {
    /* "NOT SENT YET" IS A DIFFERENT FACT FROM "NO ROUTE" (5.0H.81 Stage A).

       On 2026-09-12 the Operator wrote seven DRAFT routes for the driver and
       never approved one. The phone asked here all morning and was told, in
       effect, nothing exists — so it said "ready", the driver ticked every
       departure item, and the day ran off-app. A draft is invisible to the
       phone by design (approve == send), but the phone may know that one is
       being planned, so it can say "Lyle has not sent today's route yet"
       instead of implying nobody is coming. Still a 404: nothing here is a
       route the driver may act on. */
    const draft = await db.prepare(
      `SELECT route_date FROM routes
        WHERE driver_id = ? AND status NOT IN ('APPROVED', 'CANCELED')
          AND route_date >= ? ORDER BY route_date ASC LIMIT 1`
    ).bind(who.driverId, pinned || floor).first();
    return fail(404, 'NOT_FOUND', 'No approved route is assigned to you yet',
      { draft_pending: !!draft, draft_date: draft ? draft.route_date : null,
        active_standards: await activeStandardsForPhone(db) });
  }

  const { results: stops = [] } = await db.prepare(
    /* THE REVISION THE DRIVER IS ACTUALLY LOOKING AT (5.0H.16, Gate 3).

       The snapshot freezes the order as it was when the day was COMMITTED —
       and committing it changes the order (status → ASSIGNED), which bumps the
       revision. So the frozen number is stale the moment it is written, and a
       correction that sent it back was refused every single time as "the
       Operator changed this order".

       The phone's compare-and-swap token has to be the revision at DOWNLOAD,
       because the download is what the driver has seen. Read live, joined
       here, so a correction is refused only when the order really has moved
       since this phone last looked. */
    /* THE CURRENT AUTHORIZED ORDER = frozen snapshot + latest amendment
       (5.0H.18). The snapshot is what was approved and is never rewritten; an
       amendment is what changed at the customer's house. The driver must be
       shown the composition, because showing them the snapshot alone is how a
       corrected order reverted to two stale lines on the next sync. */
    `SELECT s.id, s.order_id, s.stop_sequence, s.status, s.version,
            s.operational_snapshot_json, o.revision AS order_revision,
            s.load_index, s.load_je, s.finalized_amount_cents,
            s.planned_arrival_min, s.planned_departure_min, s.standards_rev, s.wood_type,
            o.amount_due_cents, o.amount_override_cents, o.distance_state, o.distance_fee_cents, o.extra_work_cents,
            o.pricing_treatment, o.service_recovery_id, o.fill_mode, o.amount_override_reason, o.custom_pieces AS agreed_custom_pieces,
            o.canonical_key, o.package AS order_package,
            o.customer_name AS live_customer_name, o.title AS live_title, o.payment_preference, o.phone AS live_phone,
            o.address AS live_address, o.address_status, o.address_checked_for, o.address_formatted,
            o.geocode_lat, o.geocode_lng,
            o.notes AS live_notes, o.placement_access AS live_placement, o.updated_at AS live_updated_at,
            o.office_contact_reason AS live_office_contact,
            a.items_json      AS amend_items,
            a.items_summary   AS amend_summary,
            a.amount_due_cents AS amend_amount,
            a.reason          AS amend_reason,
            a.created_at      AS amend_at,
            a.seq             AS amend_seq,
            ps.method         AS pay_method,
            ps.verified_amount_cents AS pay_verified_cents
       FROM route_stops s
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN payment_status ps ON ps.route_stop_id = s.id
       LEFT JOIN route_stop_amendments a
              ON a.route_stop_id = s.id
             AND a.seq = (SELECT MAX(seq) FROM route_stop_amendments
                           WHERE route_stop_id = s.id)
      WHERE s.route_id = ?
        /* A CANCELLED CUSTOMER IS NOT ON THE ROUTE (5.0H.21, Part 1).

           Cancelling an order used to set the order status and nothing else, so
           the stop stayed PENDING and this endpoint kept handing the customer to
           the driver — who could then deliver to somebody who had called off,
           and complete them. The stop is kept as history and excluded from the
           work. */
        AND s.status != 'CANCELED'
        /* A STOP WITH NO FROZEN SNAPSHOT IS NOT A DELIVERY (5.0H.19).

           The Operator's manual route-stops endpoint can add a stop to an
           approved route, and it writes no operational snapshot — no name, no address, no
           amount, no load band. Approval is what freezes those. Until 5.0H.19
           the phone never noticed such an edit at all (the sync compared only
           the route version), so the hole was invisible; making the phone
           notice would have handed the driver a blank card with nothing on it
           and no way to know who it was for.

           An unfrozen stop is withheld until the day is approved again, which
           is the step that gives it a customer, a price and a load. The
           Operator's screens still show it, because that is where it needs
           fixing. */
        AND s.operational_snapshot_json IS NOT NULL
        AND TRIM(s.operational_snapshot_json) != ''
      ORDER BY s.stop_sequence`
  ).bind(route.id).all();

  /* PROPOSED CORRECTIONS STILL WAITING ON A DECISION, per stop (P2R). */
  const pendingByStop = new Map();
  if (stops.length) {
    const marks = stops.map(() => '?').join(',');
    const { results: pend = [] } = await db.prepare(
      `SELECT route_stop_id, id, to_summary, to_amount_cents, created_at
         FROM order_correction_proposals
        WHERE status IN ('PROPOSED', 'APPLYING') AND route_stop_id IN (${marks})`
    ).bind(...stops.map((x) => x.id)).all().catch(() => ({ results: [] }));
    for (const p of pend) {
      pendingByStop.set(p.route_stop_id, { proposal_id: p.id, proposed: p.to_summary,
        proposed_amount_cents: p.to_amount_cents, since: p.created_at });
    }
  }

  /* If anything was withheld for that reason, the route says so rather than
     quietly being short a customer. */
  const unfrozen = await db.prepare(
    `SELECT COUNT(*) AS n FROM route_stops
      WHERE route_id = ? AND status != 'CANCELED'
        AND (operational_snapshot_json IS NULL
             OR TRIM(operational_snapshot_json) = '')`
  ).bind(route.id).first();

  /* Customers called off after this day was sent. Named, so a driver who
     remembers seeing them is not left wondering where they went. */
  const canceled = await db.prepare(
    `SELECT COUNT(*) AS n FROM route_stops
      WHERE route_id = ? AND status = 'CANCELED'`
  ).bind(route.id).first();

  const driver = await db.prepare(`SELECT display_name FROM drivers WHERE id = ?`)
    .bind(who.driverId).first();

  /* THE PHONE ACTUALLY HAS IT NOW.

     Until this pass the Operator screen showed a PAIRED device and let that
     stand for "the route reached the driver". Those are different facts, and
     the difference is a Saturday morning where somebody is holding a phone with
     last week's route on it. What is recorded here is narrow and true: this
     driver's device fetched THIS route at THIS version, at this moment.

     Recorded on the fetch that actually returns the route, so it cannot drift
     from what was served. One row per version per device — a phone that polls
     every thirty seconds must not write 2,880 rows a day. */
  const already = await db.prepare(
    `SELECT id FROM route_downloads
      WHERE route_id = ? AND route_version = ? AND driver_id = ?
        AND COALESCE(device_id, '') = COALESCE(?, '')`
  ).bind(route.id, route.version, who.driverId, who.deviceId || null).first();

  if (!already) {
    await db.prepare(
      `INSERT INTO route_downloads (id, route_id, route_version, driver_id, device_id, view, downloaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(newDownloadId(), route.id, route.version, who.driverId,
      who.deviceId || null, view, new Date().toISOString()).run();
  }

  /* Loads the Operator moved off the barn for this driver on this day. */
  const { results: reloadPoints = [] } = await db.prepare(
    `SELECT c.load_index, p.label, p.street AS address
       FROM reload_point_choices c JOIN load_points p ON p.id = c.load_point_id
      WHERE c.cleared_at IS NULL AND c.delivery_date = ? AND c.driver_id = ?
      ORDER BY c.load_index`
  ).bind(route.route_date, who.driverId).all().catch(() => ({ results: [] }));

  /* THE ROUTES AFTER THIS ONE (practice-eta-1, owner 2026-10-21: two routes coming up, Home leads with the nearest
     and says the later one quietly). Dates only. */
  const { results: laterRows = [] } = await db.prepare(
    `SELECT route_date FROM routes WHERE driver_id = ? AND status = 'APPROVED' AND route_date > ?
      ORDER BY route_date ASC LIMIT 3`
  ).bind(who.driverId, route.route_date).all().catch(() => ({ results: [] }));
  const laterDates = laterRows.map((r) => String(r.route_date));

  /* EARLIER DAYS THAT ARE CLOSED, AS HSF KNOWS IT (stale-route-1, 2026-10-23).
     Conrad's Tuesday 10/20 was closed at 7:17 PM, but not on the phone he opened on Friday, so that phone still
     counted Tuesday's finished stops as work in progress and held Friday's route behind a tap. The phone only
     knew about closes made on itself. This names this driver's earlier routes (the last 30 days) whose day close
     HSF holds, so the phone can let go of one whichever device closed it. Ids only. */
  const { results: closedRows = [] } = await db.prepare(
    `SELECT r.id FROM routes r JOIN route_day_close c ON c.route_id = r.id
      WHERE r.driver_id = ? AND r.route_date < ? AND r.route_date >= date(?, '-30 days')
      ORDER BY r.route_date DESC LIMIT 20`
  ).bind(who.driverId, route.route_date, route.route_date).all().catch(() => ({ results: [] }));
  const closedRouteIds = closedRows.map((r) => String(r.id));

  /* MOVED TO ANOTHER DRIVER BY THE OFFICE (move-stop-1): the orders MOVE A STOP took off this driver's route today. The phone
     lets go of such a stop even when he had texted his ETA or set off for it (nothing at the door), so FINISH DAY is not
     held open by a customer who is now another driver's. Order ids and who has it now (a first name, or null = held). */
  const { results: movedRows = [] } = await db.prepare(
    `SELECT m.order_id, m.created_at, d.display_name AS to_name FROM stop_moves m LEFT JOIN drivers d ON d.id = m.to_driver_id
      WHERE m.delivery_date = ? AND m.from_driver_id = ? ORDER BY m.created_at`
  ).bind(route.route_date, who.driverId).all().catch(() => ({ results: [] }));
  const movedAway = movedRows
    .filter((r) => !stops.some((s) => String(s.order_id) === String(r.order_id) && s.status === 'PENDING'))
    .map((r) => ({ order_id: String(r.order_id), to: r.to_name ? String(r.to_name).trim().split(/\s+/)[0] : null, at: r.created_at }));

  /* WHERE THE BARN IS (driver-fixes-2, owner 2026-10-20: after the last stop the phone opens the map to the barn).
     The home-base load point the Operator already holds; only sent to this paired driver with his route. */
  const barnRow = await db.prepare(
    `SELECT label, street, city, state, zip, latitude, longitude FROM load_points WHERE is_home_base = 1 AND active = 1 LIMIT 1`
  ).first().catch(() => null);
  const barnAddress = barnRow ? [barnRow.street, barnRow.city, [barnRow.state, barnRow.zip].filter(Boolean).join(' ')]
    .filter((x) => x && String(x).trim()).join(', ') : '';

  /* WHO TO CALL ABOUT THE WOOD (wood-early-1, owner 2026-10-26: "Not sure which wood? Call Bray."). Bray's own number is
     the one the Operator saves in Help (operator_settings `owners`.bray_phone); it reaches the phone with the route, at
     runtime, never inside a shipped file. Null until somebody saves it: the phone then offers its owner number. */
  const ownersRow = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'owners'`)
    .first().catch(() => null);
  let brayPhone = null;
  try { brayPhone = ownersRow ? (JSON.parse(ownersRow.value_json) || {}).bray_phone || null : null; } catch { brayPhone = null; }

  return ok({
    /* price-calc-1: the ACTIVE revision, beside the route (each stop still carries its own). */
    active_standards: await activeStandardsForPhone(db),
    route: {
      route_id: route.id,
      route_date: route.route_date,
      version: route.version,
      approved_at: route.approved_at,
      driver_id: who.driverId,
      driver_name: driver ? driver.display_name : '',
      /* GATE 4: the shape of the day, so the phone can say "LOAD 2 of 3" and
         show the barn reload without replanning anything. */
      load_count: route.load_count == null ? 1 : Number(route.load_count),
      /* WHERE EACH LOAD IS PICKED UP (5.0H.49).

         Absent from this list means the barn, which is every load of almost
         every Saturday. A load that appears here is one the Operator moved
         because he is bringing the wood out — so the phone says GO TO RELOAD
         and the address, instead of sending a driver back to a barn where the
         wood is not.

         The driver is told WHERE, and nothing about why. Choosing this was an
         owner decision made for reasons that are not a driver's problem. */
      load_points: reloadPoints.map((r) => ({
        load_index: Number(r.load_index),
        name: r.label || r.address || 'Reload point',
        address: r.address || null,
        at_home_base: false
      })),
      barn: barnAddress ? { name: (barnRow && barnRow.label) || 'The barn', address: barnAddress,
        /* live-track-1: the barn's point, so the phone can tell it has left the barn when GO was not tapped. */
        ...(typeof barnRow.latitude === 'number' && typeof barnRow.longitude === 'number'
          ? { lat: barnRow.latitude, lng: barnRow.longitude } : {}) } : null,
      later_dates: laterDates,
      owner_contact: { name: 'Bray', phone: brayPhone ? String(brayPhone) : null },
      /* THE TRAILER HAS WOOD (loading-clarity-1): the office's yes / no and when it was said, read live. */
      loading: await readLoadingSettings(db).then((l) => ({ trailer_has_wood: l.trailer_has_wood, trailer_set_at: l.trailer_set_at }))
        .catch(() => ({ trailer_has_wood: false, trailer_set_at: null })),
      closed_route_ids: closedRouteIds,
      moved_away: movedAway,
      capacity_je: route.capacity_je == null ? null : Number(route.capacity_je),
      /* When he is due at the barn, as approved (release-c-1). */
      ...barnStartOf(route.planned_schedule_json),
      /* A TWO-WINDOW DAY (schedule-calendar-1): the break between the two parts, as approved, and the load he comes
         back for after it. Empty on every ordinary day. */
      breaks: breaksOf(route.planned_schedule_json),
      /* COUNT OR NO COUNT, AS APPROVED (5.0H.81E). Frozen with the load bands at
         approval, from the one derivation. The phone never works it out; a
         route approved before this pass carries null, which means unknown. */
      barn_events: (() => {
        try { return route.barn_events_json ? JSON.parse(route.barn_events_json) : null; }
        catch { return null; }
      })(),
      stop_order_basis: 'CAPACITY AND WORKLOAD SUGGESTION, NOT ROAD ORDER',
      /* Stops the Operator has added since this day was approved, which have no
         frozen customer, price or load yet. Named rather than silently missing. */
      canceled_stops: canceled ? Number(canceled.n) : 0,
      canceled_note: (canceled && Number(canceled.n))
        ? Number(canceled.n) + ' customer(s) on this day were cancelled and are ' +
          'no longer on your route. Do not deliver to them.'
        : null,
      awaiting_approval: unfrozen ? Number(unfrozen.n) : 0,
      awaiting_approval_note: (unfrozen && Number(unfrozen.n))
        ? Number(unfrozen.n) + ' change(s) to this day have not been approved yet, ' +
          'so they are not on your route. The Operator has to approve the day again.'
        : null
    },
    view,
    stops: await (async () => {
      /* HOW LONG THE WORK AT THE DOOR TAKES, from the same model the approval
         checks promises with (P2R). The planned departure minus the planned
         arrival is NOT that number: when a driver is early the planner waits for
         the window to open, and the wait is in there too — which told a driver
         forty-five minutes early to call because he would be "late". */
      const std = await getActiveStandards(db).catch(() => null);
      const assumptions = defaultAssumptions();
      const workMinutes = (snap) => {
        try {
          const m = serviceMinutesForItems(snap.items || [], snap.service, assumptions, std);
          return Number(m) > 0 ? Math.round(Number(m)) : null;
        } catch { return null; }
      };
      /* EACH STOP'S PACKAGE LIST, FROM ITS OWN REVISION (wood-type-1, 2026-10-24). The phone priced a
         counted custom stop from its OWN settings (the shipped 210 / 70 / 20), never from the revision
         the stop was approved under, so on the morning the stopgap rev 2 (190 / 63 / 20) went live the
         phone and the server would have priced every counted custom stop on different curves. Each
         stop now carries its revision's packages and wood counts, and the phone hands them to the same
         Pricing.packagesForWood + customTotalCents the server calls. One read per revision. */
      const woodPricingByRev = new Map();
      for (const rev of [...new Set(stops.map((s) => s.standards_rev).filter((r) => r !== null && r !== undefined))]) {
        const rs = await getStandardsByRev(db, rev).catch(() => null);
        if (rs && Number(rs.rev) === Number(rev)) woodPricingByRev.set(Number(rev), woodPricingFor(rs));
      }
      /* PHOTOS ON THE ORDER, READ LIVE (order-photos-1, migration 0114). Not planning content, so never frozen: a photo
         Lyle adds after the route was approved reaches the phone on its next sync. One query for the whole route. */
      const photosOf = await photosByOrder(db, stops.map((s) => s.order_id)).catch(() => new Map());
      /* EXTRA WORK BY THE HOUR, READ LIVE (extra-work-hourly-1, migration 0116). Not frozen: a line Lyle adds after the
         route was sent reaches the phone on its next sync, like a photo. One query for the whole route. */
      const extraOf = await extraWorkByOrder(db, stops.map((s) => s.order_id)).catch(() => new Map());
      /* WHAT EACH CUSTOMER WAS TOLD FOR TODAY (no-idle-1): the window the day-before or update text named, so the phone
         can see a driver on track to arrive before it and offer "Ask to come early". A told window is a soft promise;
         the customer's own hard window still travels as promise_open_min / promise_close_min. One read for the route. */
      const toldOf = await toldFor(db, stops.map((s) => s.order_id), route.route_date).catch(() => new Map());
      /* ADDED BY THE OFFICE AFTER THE DAY WAS SENT (move-stop-1): MOVE A STOP, DRIVER IS OUT, ADD TO DRIVER NOW. The phone
         says "NEW STOP added by the office" until he opens it. Not personal data: sent for every stop. */
      const officeOf = await officeAddedFor(db, { date: route.route_date, driverId: who.driverId }).catch(() => new Map());
      /* ALREADY REVIEWED, READ LIVE (review-ref-1, owner 2026-11-13: "just ask for a referral instead of a review"). Only for
         the stops whose details are sent (the current one, the done ones, or the full view), and only a HIGH answer
         reaches the phone (prior-review.mjs): a review that arrives after the route was sent counts on the next sync. */
      const showsDetail = (s, i) => view === 'full' || s.status !== 'PENDING' || i === stops.findIndex((x) => x.status === 'PENDING');
      const priorOf = await priorReviewsFor(db, stops.filter(showsDetail).map((s) => ({ id: s.order_id,
        customer_name: s.live_customer_name, phone: s.live_phone })), { asOf: route.route_date }).catch(() => new Map());
      /* NO REVIEW YET (review-status-1, owner 2026-11-23): said only while the Google review feed is fresh (one read). */
      const feedFresh = priorOf.size ? await reviewFeedFresh(db) : false;
      const earlyOf = new Map();
      {
        const { results: asks = [] } = await db.prepare(
          `SELECT route_stop_id, kind, proposed_min, answer, recorded_at FROM early_arrival_asks WHERE route_id = ?
            ORDER BY recorded_at, rowid`).bind(route.id).all().catch(() => ({ results: [] }));
        for (const a of asks) {
          const e = earlyOf.get(a.route_stop_id) || { asked_min: null, answer: null };
          if (a.kind === 'ASKED') e.asked_min = Number(a.proposed_min);
          if (a.kind === 'ANSWER') e.answer = a.answer;
          earlyOf.set(a.route_stop_id, e);
        }
      }
      /* The current/next stop is the first one still PENDING. */
      const currentIdx = stops.findIndex((s) => s.status === 'PENDING');
      /* THE FIRST TRUCKLOAD OF A HAND-SPLIT ORDER (split-trips.mjs: two orders naming each other, this one at $0).
         Another trip of the same order follows, so the review is asked on that last trip, not here (owner
         2026-10-16: "review asked only on the LAST trip"). The planner's own trips say so in `visit`. */
      const firstOfPair = new Set();
      for (const s of stops) {
        if (!isZeroTrip(s) || !mentionedOrderIds({ id: s.order_id, amount_override_reason: s.amount_override_reason }).length) continue;
        const partner = await splitPartner(db, { id: s.order_id, amount_override_cents: s.amount_override_cents,
          amount_override_reason: s.amount_override_reason }).catch(() => null);
        if (partner) firstOfPair.add(s.id);
      }
      return stops.map((s, i) => {
        let snap = {};
        try { snap = s.operational_snapshot_json ? JSON.parse(s.operational_snapshot_json) : {}; }
        catch { snap = {}; }

        /* COMPOSE THE AMENDMENT OVER THE FROZEN SNAPSHOT (5.0H.18).

           The frozen fields are left in place under `approved_*` so the record
           of what was agreed is still on the phone and still auditable — the
           driver sees the current order, and the original is one field away
           rather than destroyed. */
        if (s.amend_items) {
          let amendedItems = null;
          try { amendedItems = JSON.parse(s.amend_items); } catch { amendedItems = null; }
          if (Array.isArray(amendedItems) && amendedItems.length) {
            snap.approved_items = snap.items || null;
            snap.approved_items_summary = snap.items_summary || null;
            snap.approved_amount_due_cents = snap.amount_due_cents;
            snap.items = amendedItems;
            snap.items_summary = s.amend_summary || snap.items_summary;
            if (s.amend_amount !== null && s.amend_amount !== undefined) {
              snap.amount_due_cents = Number(s.amend_amount);
            }
            snap.pkg = amendedItems.length === 1 ? amendedItems[0].package : 'MIXED';
            snap.amended = {
              seq: s.amend_seq, reason: s.amend_reason, at: s.amend_at,
              what: 'Corrected at the customer’s house.'
            };
          }
        }

        /* ONE AMOUNT, AND THE PHONE READS IT TOO (5.0H.21, Part 2).

           Snapshot-plus-amendment is how this screen has always priced a stop,
           and it is right whenever a correction went through the amendment
           path. It is not the authority. The authority is the finalized amount,
           and any writer that sets it without also writing an amendment — an
           approval, a repricing, a later adjustment — leaves this screen showing
           a number the ledger disagrees with. This is the screen the driver
           reads the total off to the customer standing in the driveway, so it
           is the last place that should be inferring the price. */
        if (s.finalized_amount_cents !== null && s.finalized_amount_cents !== undefined) {
          snap.amount_due_cents = Number(s.finalized_amount_cents);
        }
        /* THE PHONE ADDS THE EXTRA WORK ITSELF (extra-work-hourly-1). Once timed, the order's charge is part of the frozen
           amount (price-truth), but the phone works the charge out from ITS minutes, offline, and adds it. So the amount
           it is handed is the package and accepted fee alone, and the line travels beside it, on the stop that collects
           (never on an earlier trip of a split order). */
        const laterTrip = !!(snap.visit && Number(snap.visit.count) > 1 && !snap.visit.final);
        const xwRow = laterTrip ? null : (extraOf.get(s.order_id) || null);
        const xwIncluded = Number(s.extra_work_cents) > 0 ? Math.round(Number(s.extra_work_cents)) : 0;
        if (xwIncluded > 0 && !laterTrip && typeof snap.amount_due_cents === 'number' && snap.amount_due_cents >= xwIncluded) {
          snap.amount_due_cents -= xwIncluded;
        }

        /* FILL MY SPACE, READ LIVE (0082). Not planning content — it moves no load, time or
           price — so it is not frozen into the approval: an owner who marks an order on an
           already-approved day must reach the driver on the next sync, not after a re-approval.
           Applies only to an order that still has a CUSTOM line. */
        snap.fill_mode = isFillMySpace({ fill_mode: s.fill_mode, package: snap.pkg },
          Array.isArray(snap.items) ? snap.items : null) ? 'FILL_SPACE' : null;

        const base = {
          stop_id: s.id,
          order_id: s.order_id,
          /* The CAS token for a correction: live at download, not frozen. */
          order_revision: s.order_revision,
          stop_sequence: s.stop_sequence,
          /* GATE 4: which truckload this customer belongs to. A reload happens
             wherever this number changes between consecutive stops. */
          load_index: s.load_index == null ? 1 : Number(s.load_index),
          load_je: s.load_je == null ? null : Number(s.load_je),
          /* The approved schedule for this stop (0045). Departure minus arrival is
             the service time the plan allowed — which the phone needs, because a
             promise's END is the latest COMPLETION, not the latest arrival (P2R). */
          planned_arrival_min: s.planned_arrival_min == null ? null : Number(s.planned_arrival_min),
          planned_departure_min: s.planned_departure_min == null ? null : Number(s.planned_departure_min),
          /* no-idle-1: the wait the plan built in before this stop (frozen at approval), the window the customer was
             TOLD (start/end minutes, or null), and the driver's early ask for it so far. Not personal data. */
          planned_wait_min: snap.planned_wait_min == null ? null : Number(snap.planned_wait_min),
          told_window: (() => {
            const t = toldOf.get(String(s.order_id));
            return t ? { start_min: t.start_min, end_min: t.end_min, early_yes: !!t.early_yes } : null;
          })(),
          early_ask: earlyOf.get(s.id) || null,
          office_added: (() => {
            const a = officeOf.get(String(s.order_id));
            return a && s.status === 'PENDING' ? { at: a.at, how: a.how, from: a.from } : null;
          })(),
          status: s.status,
          stop_version: s.version,
          /* ONE TRIP OF A SPLIT ORDER (order-split-trips-1): which trip, of how many, and whether this
             is the one that collects. Null for every ordinary stop. Not personal data, so it is sent
             with the address even for a stop whose details are withheld. */
          visit: (snap.visit && Number(snap.visit.count) > 1) ? {
            key: Number(snap.visit.key) || null, index: Number(snap.visit.index) || null,
            count: Number(snap.visit.count), final: !!snap.visit.final,
            label: snap.visit.label || null,
            order_items_summary: snap.visit.order_items_summary || null,
            order_amount_due_cents: snap.visit.order_amount_due_cents == null ? null
              : Number(snap.visit.order_amount_due_cents),
            /* ONE PART OF AN OPERATOR SPLIT ACROSS DRIVERS (split-order-1): "Part 1 of 2", and the FIRST name of the
               driver who collects (the phone says "collected by Sawyer"). Never another driver's phone or stop. */
            ...(snap.visit.split ? { split: true,
              collector_first_name: String(snap.visit.collector_name || '').trim().split(/\s+/)[0] || null,
              collects_here: !!snap.visit.final } : {})
          } : null,
          /* ANOTHER TRIP OF THIS ORDER COMES AFTER THIS ONE (release-c-1): an earlier planner trip, or the $0 first
             truckload of a hand-split pair. The review is asked on the last trip only. Not personal data. */
          later_trip_follows: !!((snap.visit && Number(snap.visit.count) > 1 && !snap.visit.final) || firstOfPair.has(s.id)),
          /* The address is always visible: the driver needs to see the whole
             route order to drive it sensibly. */
          address: snap.address || '',
          /* WHERE THE MAP BUTTONS GO (address-truth-1, 2026-10-23: a map app trusted a wrong town over the ZIP). Read LIVE
             from the order, like fill_mode: { lat, lng, label, basis: 'VERIFIED' } when the address was verified on the
             map (a correction made after approval reaches the phone on its next sync), else null and the phone
             navigates by the address text. A place fact, so it is sent with a withheld stop's address too. */
          nav_point: navPointFor({ address: s.live_address, address_status: s.address_status,
            address_checked_for: s.address_checked_for, address_formatted: s.address_formatted,
            geocode_lat: s.geocode_lat, geocode_lng: s.geocode_lng }),
          /* THE WOOD THIS STOP GOES OUT AS, and the package list to price and count it with
             (wood-type-1). Sent with a withheld stop too: the barn count for a load reads every stop
             on it. wood_type null = a stop approved before 0111 (one list, the wood changes nothing). */
          wood_type: stopWoodOf(s, snap),
          /* The wood approval built the plan in (wood-at-barn-1); wood_type above is the driver's once he says it. */
          approved_wood_type: stopWoodOf({}, snap),
          wood_pricing: s.standards_rev == null ? null : (woodPricingByRev.get(Number(s.standards_rev)) || null),
          /* ONE SENIOR DELIVERY, AND HOW MANY PIECES (loading-clarity-1, owner 2026-11-24): "Senior delivery 2 of 3, 165
             pieces from the SENIOR pile". Read live from the order (senior-delivery.mjs), sized in the stop's own
             revision and wood (165 in secondary wood). Null for every other stop. Not personal data. */
          senior_delivery: (() => {
            const sd = seniorDeliveryOf({ ...s, package: s.order_package }, Array.isArray(snap.items) ? snap.items : null);
            if (!sd) return null;
            const wp = s.standards_rev == null ? null : woodPricingByRev.get(Number(s.standards_rev));
            const pk = wp ? Pricing.packagesForWood(wp.packages, wp.wood_counts, stopWoodOf({}, snap) || Pricing.DEFAULT_WOOD_TYPE) : null;
            return { load: sd.load, of: sd.of, pieces: pk ? Pricing.seniorDeliveryPieces(pk) : null };
          })()
        };

        const isCurrent = i === currentIdx;
        const isDone = s.status !== 'PENDING';
        const fullDetail = view === 'full' || isCurrent || isDone;

        if (!fullDetail) {
          /* Future stop in list view: ADDRESS ONLY. No name, phone, payment,
             placement, review context or notes are sent at all. */
          return { ...base, detail_withheld: true, snapshot: { address: base.address } };
        }

        return {
          ...base,
          is_current: isCurrent,
          detail_withheld: false,
          /* WHAT HSF RECORDED AS PAID FOR A STOP THAT IS DONE (4.20.5, livefix-2).

             A phone that downloads a finished stop again (re-download, reinstall, a second device) has no local
             payment record, and used to show "Payment: UNPAID $295.00" for a stop that was paid. The recorded method
             and verified amount are sent for a stop that is done, so the phone shows what HSF has, or nothing; it
             never invents UNPAID. Null for a stop still to do and for a done stop with no payment row. */
          /* HOW THE CUSTOMER SAID THEY WOULD PAY (owner walkthrough round 2, 2026-10-22): a Venmo or Zelle customer's
             code opens full screen the moment the driver reaches payment. Read live from the order. */
          payment_preference: s.payment_preference ? String(s.payment_preference).toUpperCase().trim() : null,
          recorded_payment: (isDone && s.pay_method)
            ? { method: String(s.pay_method).toUpperCase(),
                verified_amount_cents: s.pay_verified_cents === null || s.pay_verified_cents === undefined
                  ? null : Number(s.pay_verified_cents) }
            : null,
          /* amount as a dollar string too: the Driver app's stop model stores
             amountDue as text and never does float math. */
          amount_due_display: (snap.amount_due_cents === null || snap.amount_due_cents === undefined)
            ? '' : dollarStringFromCents(snap.amount_due_cents),
          /* WHAT A COUNT AT THE DOOR IS WORTH, WITHOUT A SIGNAL (LD-1, 2026-09-29).

             A custom stop is approved at an ESTIMATE, and the amount above is
             that estimate. When the driver sets the final count the server
             reprices it (events.js, CORRECTION:driver-custom-count) as
             customerAmountFor(order, counted wood): the counted wood, plus an
             ACCEPTED long-distance fee, or $0 for a make-good. The phone has to
             reach the same number on its own — often with no signal — so it is
             handed the two parts of that rule that are not the wood. Read live
             from the order, the way the server's repricing reads them. */
          ...(() => {
            const parts = customerAmountFor(s, { product: 0 });
            return { surcharge_cents: parts.surcharge_cents || 0, complimentary: !!parts.complimentary };
          })(),
          /* THE AGREED PRICE, READ LIVE (price-photo-1, Lambeth 11/7: $202 agreed, $253.72 collected). An owner-set
             total and the pieces it was agreed for (the order's custom pieces; null for fill-my-space, which covers
             the space). The phone prices a final custom count with pricing.js agreedCountedCents over these, the
             server's own call (agreed-price.mjs). Null when nobody set a price. */
          agreed_price: (s.amount_override_cents === null || s.amount_override_cents === undefined || s.amount_override_cents === '')
            ? null : { cents: Number(s.amount_override_cents), pieces: agreedPiecesOf({ ...s, agreed_fill_mode: s.fill_mode }) },
          /* WHETHER THERE IS ANYTHING TO COLLECT (5.0H.79).

             Frozen at approve time and carried here. The fallback matters: a
             route approved BEFORE this release has no `payment_obligation` in
             its snapshot, and a phone reading `undefined` must not decide the
             delivery is free. Deriving it from the same frozen amount gives an
             old route exactly the answer a new one would get. */
          /* A ROUTE APPROVED BEFORE THIS RELEASE COLLECTS. Its snapshot has no
             decision, and its `amount_due_basis` cannot supply one: the approve
             path reported ORDER_TOTAL_OVERRIDE for an uncounted custom order.
             Failing closed keeps an old route exactly as it behaved before;
             every route approved from now on carries the real decision. */
          payment_obligation: snap.payment_obligation || PAYMENT_DUE,
          work_kind: snap.work_kind || WORK_DELIVERY,
          /* THE APPROVED PROMISE, AS NUMBERS (P2R, 2026-09-21).
           *
           * The phone's "call the customer" rule compared a new ETA with the time
           * the customer was LAST TOLD — a field the driver typed or the ETA text
           * filled in. That is a stale communication timestamp making a live
           * decision, and the owner asked for it gone. What the driver should
           * compare against is what HSF PROMISED: the window, parsed once, here,
           * by the same parser the planner and the approval use — so the phone
           * never becomes a second implementation of what a promise means.
           * WINDOW START is the earliest allowed ARRIVAL; WINDOW END is the latest
           * allowed COMPLETION. A preference is not a promise and sends nothing. */
          ...(() => {
            const iv = commitmentInterval(snap.time_commitment || '');
            return iv ? { promise_open_min: iv.start, promise_close_min: iv.end,
                          promise_kind: iv.kind, promise_text: iv.text }
                      : { promise_open_min: null, promise_close_min: null,
                          promise_kind: null, promise_text: null };
          })(),
          /* A correction the driver proposed that nobody has decided yet. The
             stop keeps showing what was APPROVED, marked as waiting (P2R). */
          correction_pending: pendingByStop.get(s.id) || null,
          /* THE CANONICAL GREETING, BUILT HERE (customer-messaging-1, owner 2026-10-06): the name part
             a driver text puts after "Good morning, ", read LIVE from the order (a title recorded after
             approval counts) through /customer-greeting.mjs. Null means the neutral greeting. Driver
             4.20.0 ignores this field; the next Driver release reads it
             (docs/DRIVER_GREETING_INTEGRATION.md). */
          customer_greeting: driverGreetName(s.live_title, s.live_customer_name || snap.name || ''),
          service_minutes: workMinutes(snap),
          /* NOTES AND PLACEMENT CHANGED AFTER THE ROUTE WAS SENT (order-photos-1; Carbridge 10/31, Kenmore 11/1). The
             snapshot below keeps what was approved and is never rewritten; this is the order's own words, sent only
             when they differ from the frozen ones, so the phone shows them labelled as an update. Null otherwise. */
          order_update: liveOrderUpdate(snap, { notes: s.live_notes, placement_access: s.live_placement,
            updated_at: s.live_updated_at }),
          /* The customer's photos of where the wood goes, oldest first. Each url is this driver's own photo endpoint
             (device token, own route only); never a bucket URL. */
          photos: photosOf.get(s.order_id) || [],
          /* live-dispatch-1: "Office handles customer contact" (the reason in words), read live; null otherwise. The phone
             skips the arrival text and every call prompt for this stop and says the office is in touch. */
          office_contact: s.live_office_contact || null,
          /* { id, description, rate_cents, estimate_minutes, minutes, minutes_source, charge_cents } or null. `minutes` is
             what HSF already has (a phone that downloads again keeps the time); amount_due_display never includes it. */
          extra_work: extraWorkForDriver(xwRow),
          /* { reviewed, source, basis, review_date } when HSF is sure they already left a Google review, else null. */
          prior_review: priorReviewForDriver(priorOf.get(s.order_id)),
          /* review-status-1: the line by the customer's name. 'REVIEWED', 'NOT_YET' (the feed is fresh and nothing
             matches them, not even weakly), or null (HSF cannot say: the phone shows nothing). Read-only, read live. */
          review_known: reviewKnownForDriver(priorOf.get(s.order_id), { feedFresh }),
          snapshot: snap
        };
      });
    })()
  });
});
