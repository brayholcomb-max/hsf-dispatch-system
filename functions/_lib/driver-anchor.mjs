/* WHERE A DRIVER ACTUALLY IS, AT THE MOMENT A REPAIR IS BEING BUILT (5.0H.57).
 *
 * A Saturday at 11:30 is not a Saturday at 8:00, and the difference is not the
 * clock — it is that three trucks are somewhere other than the barn. Every
 * repair before this pass projected the afternoon FROM THE BARN, because that
 * is where the optimizer's day begins, and then said so honestly in a footnote:
 * "times are estimates for drivers already out". Honest, and not good enough.
 * A driver who has just finished a customer four minutes from a new order was
 * costed as though he were twenty minutes away at the barn, and the day was
 * planned around the wrong truck.
 *
 * THE PROBLEM WITH SOLVING IT IS THAT THE OBVIOUS ANSWER IS OFTEN ABSENT.
 * Background GPS on a phone in a truck bed on a rural road is not a thing that
 * can be relied on: sessions end, signal drops, a sample from 9:40 is still
 * sitting in the table at 11:30. Building rolling dispatch on top of live GPS
 * would mean rolling dispatch works on the Saturdays where it is least needed.
 *
 * SO THE ANCHOR IS EVIDENCE, RANKED, AND IT SAYS WHICH KIND IT IS.
 *
 *   GPS_FRESH        a good sample, recent enough and accurate enough to be
 *                    where the truck is now
 *   JUST_COMPLETED   the customer this driver finished, with nothing started
 *                    since. This is the flagship case and it is STRONG: a
 *                    driver who marked 123 Main St complete at 11:14 was at
 *                    123 Main St at 11:14, and it is 11:16.
 *   AT_CUSTOMER      a stop the driver has arrived at or parked at and not yet
 *                    finished — they are there now, by definition
 *   EN_ROUTE_TARGET  the customer they are driving toward. Not where they are;
 *                    where they will be, and the only honest thing to plan the
 *                    NEXT leg from, because the leg they are on is not a leg
 *                    the repair may change
 *   BARN             departed nothing yet, so the barn is not a fallback, it is
 *                    the truth
 *   UNKNOWN          out on the road with nothing to go on
 *
 * UNKNOWN IS A REAL ANSWER AND IT IS NOT ZERO. It is not the barn either. A
 * repair that cannot locate a driver must say so and plan conservatively around
 * them rather than invent a position that makes the arithmetic come out.
 */

import { freshness, FRESH_SECONDS, MAX_USABLE_ACCURACY_M } from './location.mjs';
import { liveLocationFor } from './tracking.mjs';

/* HOW OLD A FIX MAY BE AND STILL BE "WHERE THE TRUCK IS".
 *
 * `FRESH_SECONDS` (180) is the threshold the Operator map uses to decide
 * whether to print a clock time or an age — a display decision. Dispatch is a
 * different question with a different cost of being wrong: routing a driver
 * from a position he left four minutes ago is a small error, and one he left
 * twenty minutes ago is a wrong plan. Six minutes is two of the map's fresh
 * windows, which is generous for a display and tight for a decision. */
export const ANCHOR_FRESH_SECONDS = 360;

/* A JUST-FINISHED CUSTOMER GOES STALE TOO, but far more slowly than a GPS fix,
   because it is a fact about work rather than a sample of a moving object. A
   driver who completed a stop three minutes ago is at that stop. One who
   completed it forty minutes ago and started nothing since is doing something
   this software does not know about, and his position is genuinely unknown. */
export const JUST_COMPLETED_MINUTES = 25;

const STARTED_EVENTS = ['ARRIVED', 'PARKED', 'DELIVERED', 'PAYMENT', 'COMPLETE'];

function iso(t) { return new Date(t).toISOString(); }
function minutesBetween(aIso, bMs) {
  const t = Date.parse(aIso);
  if (!Number.isFinite(t)) return null;
  return (bMs - t) / 60000;
}

/**
 * Where each driver on this day can honestly be planned from.
 *
 * Returns Map(driver_id → anchor), where an anchor is:
 *   { kind, lat, lng, at, says, order_id?, customer_name?, confident }
 *
 * `says` is the sentence a person reads. `confident` is whether this position
 * is good enough to route a next leg from — UNKNOWN and a stale fix are not.
 */
export async function driverAnchors(db, date, { now = Date.now() } = {}) {
  const anchors = new Map();

  /* Every stop on the committed day, with its customer's coordinates. The
     repair needs geometry, and a stop whose address was never geocoded cannot
     anchor anything — which is itself worth knowing rather than guessing. */
  const { results: stops = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.order_id, s.status, s.stop_sequence,
            r.driver_id, r.id AS route_id,
            o.customer_name, o.geocode_lat AS lat, o.geocode_lng AS lng, o.address
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
      ORDER BY r.driver_id, s.stop_sequence`
  ).bind(date).all().catch(() => ({ results: [] }));

  /* WHEN each stop was started and finished, and by what kind of event. One
     query for the day: a repair should not cost a round trip per stop. */
  const marks = new Map();          /* stop_id → { started_at, completed_at, driving_at } */
  if (stops.length) {
    const ids = stops.map((s) => s.stop_id);
    for (let i = 0; i < ids.length; i += 80) {
      const slice = ids.slice(i, i + 80);
      const q = slice.map(() => '?').join(',');
      const { results = [] } = await db.prepare(
        /* `server_received_at`, not a column called `occurred_at` — there
           isn't one. The phone's own clock lives in `client_created_at` and is
           deliberately NOT used here: a queued event that surfaces after a
           tunnel would otherwise place a driver where he was an hour ago. For
           an anchor, when the server learned it is the conservative reading. */
        `SELECT route_stop_id, event_type, MIN(server_received_at) AS at
           FROM completion_events
          WHERE route_stop_id IN (${q})
          GROUP BY route_stop_id, event_type`
      ).bind(...slice).all().catch(() => ({ results: [] }));
      for (const r of results) {
        if (!marks.has(r.route_stop_id)) marks.set(r.route_stop_id, {});
        const m = marks.get(r.route_stop_id);
        const type = String(r.event_type).toUpperCase();
        if (type === 'STARTED_DRIVING') m.driving_at = r.at;
        else if (STARTED_EVENTS.includes(type)) {
          if (!m.started_at || r.at < m.started_at) m.started_at = r.at;
        }
        if (type === 'COMPLETE') m.completed_at = r.at;
      }
    }
  }

  const byDriver = new Map();
  for (const s of stops) {
    if (!byDriver.has(s.driver_id)) byDriver.set(s.driver_id, []);
    byDriver.get(s.driver_id).push(s);
  }

  /* Who has physically left the barn. A driver who has not is AT the barn, and
     that is knowledge rather than a fallback. */
  const departed = new Set();
  {
    const { results = [] } = await db.prepare(
      `SELECT DISTINCT driver_id FROM route_load_events
        WHERE delivery_date = ? AND event = 'LEFT_BARN'`
    ).bind(date).all().catch(() => ({ results: [] }));
    for (const r of results) departed.add(r.driver_id);
  }

  for (const [driverId, mine] of byDriver) {
    anchors.set(driverId, await anchorFor(db, driverId, date, mine, marks, departed, now));
  }
  return anchors;
}

async function anchorFor(db, driverId, date, mine, marks, departed, now) {
  const usable = (s) => Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng));

  /* ---- 1. A GPS FIX GOOD ENOUGH TO ROUTE FROM ---- */
  const live = await liveLocationFor(db, driverId, date, { now }).catch(() => null);
  if (live && live.tracking && live.sample &&
      Number.isFinite(Number(live.sample.lat)) && Number.isFinite(Number(live.sample.lng))) {
    const f = freshness(live.sample.at, now);
    const acc = live.sample.accuracy_m === null || live.sample.accuracy_m === undefined
      ? null : Number(live.sample.accuracy_m);
    const accurate = acc === null || acc <= MAX_USABLE_ACCURACY_M;
    if (f.age_seconds !== null && f.age_seconds <= ANCHOR_FRESH_SECONDS && accurate) {
      return {
        kind: 'GPS_FRESH', confident: true,
        lat: Number(live.sample.lat), lng: Number(live.sample.lng),
        at: live.sample.at,
        accuracy_m: acc,
        says: 'Where the phone last reported, ' + f.says
      };
    }
    /* A FIX THAT EXISTS AND IS NOT GOOD ENOUGH IS NOT A POSITION. It is
       recorded on the anchor as the reason the answer came from somewhere
       else, because "why did it not use the dot on the map" is the first
       question anybody would ask. */
    var rejectedFix = { age_seconds: f.age_seconds, accuracy_m: acc,
      why: !accurate ? 'ACCURACY_TOO_POOR' : 'TOO_OLD' };
  }

  /* ---- 2. AT A CUSTOMER RIGHT NOW ---- */
  /* Checked before "just completed", because a driver who has arrived at the
     next customer is there, whatever he finished before it. */
  const atCustomer = mine.find((s) => {
    const m = marks.get(s.stop_id) || {};
    const done = String(s.status).toUpperCase() === 'COMPLETE' ||
                 String(s.status).toUpperCase() === 'CANCELED';
    return !done && m.started_at && usable(s);
  });
  if (atCustomer) {
    return {
      kind: 'AT_CUSTOMER', confident: true,
      lat: Number(atCustomer.lat), lng: Number(atCustomer.lng),
      at: (marks.get(atCustomer.stop_id) || {}).started_at || null,
      order_id: atCustomer.order_id, customer_name: atCustomer.customer_name,
      says: 'At ' + (atCustomer.customer_name || 'a customer'),
      rejected_fix: typeof rejectedFix === 'undefined' ? null : rejectedFix
    };
  }

  /* ---- 3. THE CUSTOMER JUST FINISHED, WITH NOTHING STARTED SINCE ---- */
  /* THE FLAGSHIP CASE. A new order at 11:16 and a delivery completed at 11:14
     is not a hard problem; it only looked like one because nothing was reading
     the completion as a position. */
  const completed = mine
    .filter((s) => usable(s) && (marks.get(s.stop_id) || {}).completed_at)
    .sort((a, b) => String((marks.get(b.stop_id) || {}).completed_at)
      .localeCompare(String((marks.get(a.stop_id) || {}).completed_at)));
  const last = completed[0];
  if (last) {
    const age = minutesBetween((marks.get(last.stop_id) || {}).completed_at, now);
    if (age !== null && age <= JUST_COMPLETED_MINUTES) {
      return {
        kind: 'JUST_COMPLETED', confident: true,
        lat: Number(last.lat), lng: Number(last.lng),
        at: (marks.get(last.stop_id) || {}).completed_at,
        order_id: last.order_id, customer_name: last.customer_name,
        minutes_ago: Math.round(age),
        says: 'Just finished ' + (last.customer_name || 'a delivery') +
              (age < 1 ? ', a moment ago' : ', ' + Math.round(age) + ' min ago'),
        rejected_fix: typeof rejectedFix === 'undefined' ? null : rejectedFix
      };
    }
  }

  /* ---- 4. DRIVING TOWARD SOMEBODY ---- */
  /* NOT WHERE HE IS — where he will be. Planning the next leg from the customer
     he is committed to is correct precisely because that leg is not one the
     repair is allowed to change. */
  const enRoute = mine.find((s) => {
    const m = marks.get(s.stop_id) || {};
    const done = String(s.status).toUpperCase() === 'COMPLETE' ||
                 String(s.status).toUpperCase() === 'CANCELED';
    return !done && m.driving_at && !m.started_at && usable(s);
  });
  if (enRoute) {
    return {
      kind: 'EN_ROUTE_TARGET', confident: true,
      lat: Number(enRoute.lat), lng: Number(enRoute.lng),
      at: (marks.get(enRoute.stop_id) || {}).driving_at,
      order_id: enRoute.order_id, customer_name: enRoute.customer_name,
      says: 'Driving to ' + (enRoute.customer_name || 'a customer'),
      rejected_fix: typeof rejectedFix === 'undefined' ? null : rejectedFix
    };
  }

  /* ---- 5. STILL AT THE BARN ---- */
  if (!departed.has(driverId)) {
    return {
      kind: 'BARN', confident: true, lat: null, lng: null, at: null,
      says: 'Still at the barn',
      rejected_fix: typeof rejectedFix === 'undefined' ? null : rejectedFix
    };
  }

  /* ---- 6. OUT THERE SOMEWHERE ---- */
  /* Deliberately not the barn, and deliberately not the last known dot. A
     repair reads this and plans conservatively rather than confidently
     wrongly. */
  return {
    kind: 'UNKNOWN', confident: false, lat: null, lng: null, at: null,
    says: 'On the road — the app cannot tell where',
    rejected_fix: typeof rejectedFix === 'undefined' ? null : rejectedFix
  };
}

/* One driver, for a screen that is asking about one driver. */
export async function currentDriverAnchor(db, date, driverId, opts = {}) {
  const all = await driverAnchors(db, date, opts);
  return all.get(driverId) || {
    kind: 'UNKNOWN', confident: false, lat: null, lng: null, at: null,
    says: 'No route on this day'
  };
}
