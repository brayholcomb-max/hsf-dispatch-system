/* THE SATURDAY, GEOGRAPHICALLY (5.0H.49B/C).
 *
 * THE MAP IS A VIEW. It is not another planner, and it does not get an opinion.
 * Everything below is read off `plan.route_view` — the same structure the route
 * cards, the assignment board and the send payload read — so the map cannot
 * disagree with the list beside it. There is no route calculation in this file.
 *
 * WHAT IS DRAWN, AND ON WHAT. A Google basemap via the Maps JavaScript API,
 * because Google's Routes policy says Routes results shown on a map must be
 * shown on a Google map, and HSF's pins and road shapes are Routes results.
 * The basemap needs a BROWSER key — a separate key restricted to that one API
 * and to HSF's own domain, handed over by basemapFor() below. Never the server
 * key. Without it there is no map, and the card says so in one line.
 *
 * THE ROAD ROUTE is asked for after the optimizer has decided the order, for
 * exactly that order, with waypoint optimisation off — see
 * _lib/route-geometry.mjs. A driver whose geometry fails gets pins and no line.
 * There is no fallback drawing: a straight line between two houses is not a
 * route and is never presented as one.
 *
 * NO LIVE GPS. Progress here is EVENT-DERIVED: what a driver reported, when
 * they reported it, and what the scheduler now expects because of it.
 */

import { handler, ok, badRequest, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { routeView } from '../../_lib/route-view.mjs';
import { reloadChoicesFor } from '../../_lib/reload-points.mjs';
import { homeBasePoint } from '../../_lib/home-base.mjs';
import { driverAnchors } from '../../_lib/driver-anchor.mjs';
import { classifyWork } from '../../_lib/repair-plan.mjs';
import { routeGeometry } from '../../_lib/route-geometry.mjs';
import { liveLocationFor } from '../../_lib/tracking.mjs';
import { driverStatus, PROVIDER_WORDS, freshness } from '../../_lib/location.mjs';
import { liveEta, etaClock } from '../../_lib/live-eta.mjs';

/* Deterministic stand-in coordinates, test controls only — the same seam and
   the same gate as the synthetic road matrix. A laptop has no Maps key, and the
   visual matrix still has to photograph the real component drawing a real day
   rather than an empty state. Never reachable in production. */
function syntheticLatLng(text) {
  let h = 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
  return { lat: 34.15 + ((h % 1200) / 10000), lng: -84.50 - (((h >> 11) % 1200) / 10000) };
}

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  const date = String(url.searchParams.get('date') || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('Which day?');

  const synthetic = testControlsEnabled(context.env)
    ? context.request.headers.get('X-HSF-Test-Geocode') : null;
  const fake = synthetic === '1';

  /* THE SAME PLAN THE ROUTE CARDS SHOW. Fetched through the plan endpoint's own
     authority rather than re-derived, so "the map and the list disagree" is not
     a state this system can reach. */
  const planRes = await fetch(new URL('/api/operator/plan?date=' + date, url.origin), {
    headers: { Authorization: context.request.headers.get('Authorization') || '' }
  });
  const planBody = await planRes.json().catch(() => null);
  const plan = planBody && planBody.plan;
  if (!plan) {
    return ok({ delivery_date: date, drivers: [], basemap: basemapFor(context.env),
                reason: (planBody && planBody.reason) || 'No plan for that day yet.' });
  }
  const view = plan.route_view || routeView(plan, { date });

  /* Coordinates, from what has already been geocoded. Nothing is guessed: an
     address nobody has looked up has no pin and says so, rather than being
     dropped onto a town centroid and drawn as though it were known. */
  const orderIds = view.drivers.flatMap((d) => d.stops.map((s) => s.order_id));
  const coords = new Map();
  const addressOf = new Map();
  for (let i = 0; i < orderIds.length; i += 80) {
    const slice = orderIds.slice(i, i + 80);
    if (!slice.length) continue;
    const q = slice.map(() => '?').join(',');
    const { results = [] } = await db.prepare(
      `SELECT id, address, geocode_lat, geocode_lng, geocode_status
         FROM orders WHERE id IN (${q})`).bind(...slice).all();
    for (const r of results) {
      addressOf.set(r.id, r.address || null);
      if (typeof r.geocode_lat === 'number' && typeof r.geocode_lng === 'number') {
        coords.set(r.id, { lat: r.geocode_lat, lng: r.geocode_lng });
      } else if (fake) {
        coords.set(r.id, syntheticLatLng(r.address || r.id));
      }
    }
  }

  const barnRow = await homeBasePoint(db);
  const barn = barnRow && typeof barnRow.latitude === 'number'
    ? { lat: barnRow.latitude, lng: barnRow.longitude, name: 'The barn', address: barnRow.address }
    : (fake ? { ...syntheticLatLng('THE BARN'), name: 'The barn',
                address: (barnRow && barnRow.address) || null }
            : (barnRow ? { lat: null, lng: null, name: 'The barn', address: barnRow.address || null } : null));

  const choices = await reloadChoicesFor(db, date);
  const pointById = new Map(choices.map((c) => [c.load_point_id, c]));

  /* PROGRESS, WHERE IT IS KNOWN, AND ONLY WHERE IT IS KNOWN. */
  const progress = new Map();
  {
    const { results = [] } = await db.prepare(
      `SELECT s.order_id, s.status
         FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE r.route_date = ? AND r.status != 'CANCELED'`).bind(date).all();
    for (const r of results) progress.set(r.order_id, r);
  }

  /* WHERE EACH TRUCK ACTUALLY IS, AND WHICH CUSTOMER IS THE LIVE ONE
     (5.0H.57, Parts 50-51).
   *
   * The map drew a day as one line from the barn through every customer, with
   * finished stops shaded. That is a picture of the PLAN. At half past eleven
   * the useful picture is a different one: what has been done, where the truck
   * is now, and what is left — and until this pass nothing on the map knew the
   * middle one.
   *
   * `driverAnchors` is the same evidence the mid-day repair plans from, so the
   * map and the plan cannot disagree about where somebody is. `classifyWork`
   * marks the customer being served or driven to, which is the one stop that is
   * neither history nor future. */
  const anchors = await driverAnchors(db, date).catch(() => new Map());
  const work = await classifyWork(db, date).catch(() => new Map());

  let unplaced = 0;
  let requestsThisCall = 0;
  const drivers = view.drivers.map((d, i) => ({
    driver_id: d.driver_id,
    /* Where the future half of this driver's line should START. Never the
       barn once he has left it — that is the picture that made a mid-day map
       useless. `confident: false` means the app could not establish it, and
       the map must say so rather than draw a line from a guess. */
    anchor: (function () {
      const a = anchors.get(d.driver_id);
      if (!a) return null;
      return { kind: a.kind, says: a.says, confident: !!a.confident,
               lat: a.lat === undefined ? null : a.lat,
               lng: a.lng === undefined ? null : a.lng,
               at: a.at || null,
               customer_name: a.customer_name || null };
    })(),
    driver_name: d.driver_name,
    route_start: d.route_start,
    route_end: d.route_end,
    deliveries: d.deliveries,
    paid_display: d.paid_display,
    legs: d.segments.map((seg) => {
      const chosen = seg.load_point_id ? pointById.get(seg.load_point_id) : null;
      const at = seg.at_home_base
        ? barn
        : (chosen && typeof chosen.latitude === 'number'
            ? { lat: chosen.latitude, lng: chosen.longitude,
                name: chosen.label || seg.location, address: chosen.address }
            : (fake ? { ...syntheticLatLng(seg.location), name: seg.location, address: null }
                    : { lat: null, lng: null, name: seg.location, address: null }));
      return {
        load_number: seg.load_number,
        load_of: seg.load_of,
        is_reload: seg.is_reload,
        at_home_base: seg.at_home_base,
        owner_brings_wood: seg.owner_brings_wood,
        /* The reload's own card on the map: where, when the driver gets there,
           when loading starts, when they leave. */
        place: at,
        driver_expected: seg.loading_starts,
        leaves: seg.leaves,
        stops: seg.stops.map((s) => {
          const c = coords.get(s.order_id) || null;
          if (!c) unplaced += 1;
          const p = progress.get(s.order_id);
          return {
            order_id: s.order_id,
            seq: s.stop_sequence,
            customer_name: s.customer_name,
            package_label: s.package_label,
            amount_display: s.amount_display,
            time_commitment: s.time_commitment,
            expected_arrival: s.expected_arrival,
            expected_finish: s.expected_finish,
            keeps_promise: s.keeps_promise,
            address: addressOf.get(s.order_id) || null,
            lat: c ? c.lat : null,
            lng: c ? c.lng : null,
            /* Truthful states. Never "here now".
               CURRENT is new in 5.0H.57: the customer a driver has arrived at
               or is driving to. It is neither done nor merely upcoming, and it
               is the stop a person looking at this map is asking about. */
            status: p && p.status === 'COMPLETE' ? 'COMPLETED'
              : (p && p.status === 'CANCELED' ? 'CANCELED'
              : ((work.get(s.order_id) || {}).state === 'STARTED' ||
                 (work.get(s.order_id) || {}).state === 'EN_ROUTE'
                   ? 'CURRENT' : 'UPCOMING')),
            work_state: (work.get(s.order_id) || {}).state || null
          };
        })
      };
    })
  }));

  /* ---- THE SHAPE OF THE ROADS (5.0H.49B) ----------------------------------
   *
   * Asked for AFTER the optimizer has decided the order, for exactly that
   * order, with waypoint optimisation off. Google draws HSF's plan; it never
   * chooses it. See _lib/route-geometry.mjs.
   *
   * THE WAYPOINT LIST IS THE WHOLE DAY, not the customers. It starts at the
   * barn, passes through every customer in sequence, RETURNS TO THE RELOAD
   * POINT wherever that is — the barn normally, a street corner when the
   * Operator is bringing the wood out — and ends back at the barn. A line that
   * skipped the reloads would be drawing a day nobody is having.
   *
   * A driver whose geometry fails gets pins and no line, with the reason named.
   * Never a straight line standing in for a road. */
  /* WAYPOINTS BY ADDRESS WHEN NO COORDINATE IS ON FILE (5.0H.49C).

     Production orders have never been geocoded — the Geocoding API was never
     enabled and the road matrix never needed it. So a waypoint goes out as a
     coordinate when HSF has one and as the street address when it does not,
     and Compute Routes resolves the address itself. The resolved coordinates
     come back on the legs and are written to the order and the barn below, so
     the pins are on file from then on and the next look is a cache hit. */
  /* The address travels with the waypoint even when the coordinate is known:
     it is the waypoint's identity for the geometry cache, so the first look
     (addresses) and every later look (coordinates) fingerprint the same. */
  const wp = (kind, node, address, ref) => {
    const addr = String(address || '').trim();
    if (node && typeof node.lat === 'number') return { kind, lat: node.lat, lng: node.lng, address: addr || undefined, ref };
    return addr ? { kind, address: addr, ref } : null;
  };

  for (const d of drivers) {
    const waypoints = [];
    const home = wp('BARN', barn, barn && barn.address, { barn: true });
    if (home) waypoints.push(home);
    for (const leg of d.legs) {
      if (leg.is_reload) {
        const r = leg.at_home_base
          ? wp('RELOAD_BARN', barn, barn && barn.address, { barn: true })
          : wp('RELOAD', leg.place, leg.place && leg.place.address,
               { load_point_id: (pointById.get(leg.place && leg.place.id) || {}).load_point_id || null,
                 leg: leg.load_number });
        if (r) waypoints.push(r);
      }
      for (const s of leg.stops) {
        const w = wp('STOP', s, s.address, { order_id: s.order_id });
        if (w) waypoints.push(w);
      }
    }
    /* Drivers come home. The last leg of the day is a real leg and it is often
       the longest one on the map. */
    if (home && waypoints.length > 1) waypoints.push({ ...home });

    const geo = await routeGeometry(context.env, db, {
      planId: planBody.plan_id, routeVersion: planBody.plan_revision || null,
      driverId: d.driver_id, date, waypoints
    });

    /* WRITE BACK WHAT THE ROADS TAUGHT US. A resolved coordinate is a fact
       about the address that will not change, and storing it is what makes
       the pins appear and the next render free. Never overwrites a coordinate
       HSF already had. */
    if (geo.ok && Array.isArray(geo.resolved)) {
      const stopIndex = new Map();
      d.legs.forEach((leg) => leg.stops.forEach((s) => stopIndex.set(s.order_id, s)));
      for (const r of geo.resolved) {
        if (!r || !r.ref || typeof r.lat !== 'number') continue;
        if (r.ref.order_id) {
          const s = stopIndex.get(r.ref.order_id);
          if (s && s.lat === null) {
            s.lat = r.lat; s.lng = r.lng;
            await db.prepare(
              `UPDATE orders SET geocode_lat = ?, geocode_lng = ?, geocode_status = 'OK',
                                 geocode_checked_at = ?
                WHERE id = ? AND geocode_lat IS NULL`
            ).bind(r.lat, r.lng, new Date().toISOString(), r.ref.order_id).run().catch(() => {});
          }
        } else if (r.ref.barn && barn && barn.lat === null) {
          barn.lat = r.lat; barn.lng = r.lng;
          await db.prepare(
            `UPDATE load_points SET latitude = ?, longitude = ?, geocode_status = 'OK'
              WHERE is_home_base = 1 AND latitude IS NULL`
          ).bind(r.lat, r.lng).run().catch(() => {});
        }
      }
      /* Reload legs at the barn share its position. */
      d.legs.forEach((leg) => {
        if (leg.is_reload && leg.at_home_base && barn && typeof barn.lat === 'number') {
          leg.place = { ...leg.place, lat: barn.lat, lng: barn.lng };
        }
      });
    }
    requestsThisCall += Number(geo.requests || 0);
    d.road = {
      available: geo.ok === true,
      polylines: geo.ok ? geo.polylines : [],
      sections: geo.sections || 0,
      from_cache: geo.from_cache === true,
      status: geo.status,
      /* Named, so the screen can say WHY there is no line rather than drawing
         one that is not true. */
      why: geo.ok ? null : geo.why
    };
    d.waypoint_count = waypoints.length;
  }

  /* Counted AFTER the roads have been asked, so an address that resolved just
     now is not reported as missing. */
  unplaced = drivers.reduce((n, d) => n + d.legs.reduce((m, l) =>
    m + l.stops.filter((s) => s.lat === null).length, 0), 0);

  /* The NEXT stop of each driver, from what has actually been reported.
   *
   * NOT WHEN SOMEBODY IS ALREADY ON THEIR WAY SOMEWHERE (5.0H.57). This marked
   * the first UPCOMING stop as NEXT regardless, so a driver who had set off
   * toward customer 2 got customer 2 drawn as CURRENT and customer 3 drawn as
   * NEXT — the map saying, on the same screen, that two different people were
   * the one he was going to. The stop he is driving to IS the next stop; there
   * is nothing after it to promote. */
  for (const d of drivers) {
    const flat = d.legs.flatMap((l) => l.stops);
    if (flat.some((s) => s.status === 'CURRENT')) continue;
    const next = flat.find((s) => s.status === 'UPCOMING');
    if (next) next.status = flat.some((s) => s.status === 'COMPLETED') ? 'NEXT' : 'UPCOMING';
  }

  /* ---- WHERE THE TRUCKS ACTUALLY ARE (5.0H.50) -----------------------------
   *
   * Two sources of truth now sit on this screen and they are not
   * interchangeable. What the driver REPORTED is the business record: left the
   * barn, arrived, delivered, paid. Where the phone SAYS the truck is is
   * evidence about travel — better than nothing between two reports, and never
   * permitted to overwrite one.
   *
   * So the live block is assembled separately, labelled with its own age and
   * its own provider, and the map draws it as a different kind of thing from a
   * stop. A driver with no session gets nulls and the screen says so; it never
   * shows this morning's last position as though it were now. */
  const departures = new Map();
  {
    const { results = [] } = await db.prepare(
      `SELECT driver_id, departed_at FROM route_departures WHERE delivery_date = ?`
    ).bind(date).all().catch(() => ({ results: [] }));
    for (const r of results) departures.set(r.driver_id, r.departed_at);
  }
  const routeOf = new Map();
  {
    const { results = [] } = await db.prepare(
      `SELECT id, driver_id, version FROM routes
        WHERE route_date = ? AND status = 'APPROVED'`).bind(date).all().catch(() => ({ results: [] }));
    for (const r of results) routeOf.set(r.driver_id, r);
  }
  /* Which loads have physically left the barn, so a reload the driver has
     already done is not offered as the thing they are driving to. */
  const loadsLeft = new Set();
  {
    const { results = [] } = await db.prepare(
      `SELECT driver_id, load_index FROM route_load_events
        WHERE delivery_date = ? AND event = 'LEFT_BARN'`
    ).bind(date).all().catch(() => ({ results: [] }));
    for (const r of results) loadsLeft.add(r.driver_id + ':' + r.load_index);
  }

  let liveDrivers = 0, etaRequests = 0;
  for (const d of drivers) {
    const live = await liveLocationFor(db, d.driver_id, date);
    const departed = !!departures.get(d.driver_id);
    const route = routeOf.get(d.driver_id) || null;

    /* THE NEXT THING THIS DRIVER IS DRIVING TO, walking the day in the order it
       is actually executed: a reload comes before the load it opens. */
    let target = null, atReload = false;
    for (const leg of d.legs) {
      if (leg.is_reload && !loadsLeft.has(d.driver_id + ':' + leg.load_number)) {
        target = { kind: 'RELOAD', ref: String(leg.load_number),
                   name: leg.place && leg.place.name, lat: leg.place && leg.place.lat,
                   lng: leg.place && leg.place.lng, owner_brings_wood: leg.owner_brings_wood };
        atReload = true;
        break;
      }
      const nextStop = leg.stops.find((s) => s.status === 'NEXT' || s.status === 'UPCOMING');
      if (nextStop) {
        target = { kind: 'CUSTOMER', ref: nextStop.order_id, name: nextStop.customer_name,
                   lat: nextStop.lat, lng: nextStop.lng,
                   planned: nextStop.expected_arrival };
        break;
      }
    }

    const allStops = d.legs.flatMap((l) => l.stops);
    const complete = allStops.length > 0 &&
      allStops.every((s) => s.status === 'COMPLETED' || s.status === 'CANCELED');

    /* THE ETA IS ONLY ASKED FOR WHEN THERE IS SOMETHING TO ASK ABOUT: a live
       position, a target with a place, and a session that is actually running.
       See _lib/live-eta.mjs for how rarely this reaches Google. */
    let eta = null;
    if (live.tracking && live.sample && target &&
        typeof target.lat === 'number' && typeof target.lng === 'number' &&
        !live.freshness.stale) {
      eta = await liveEta(context.env, db, {
        driverId: d.driver_id, date, routeId: route && route.id,
        routeVersion: route && route.version,
        from: { lat: live.sample.lat, lng: live.sample.lng, at: live.sample.at },
        target
      });
      if (eta) etaRequests += eta.requests || 0;
    }
    if (live.tracking && live.sample) liveDrivers += 1;

    const status = driverStatus({
      stops: allStops, legs: d.legs, departed, routeComplete: complete,
      freshnessState: live.freshness.state,
      nextStopName: target && target.kind === 'CUSTOMER' ? target.name : null,
      atReload: atReload && departed && live.tracking
    });

    d.live = {
      tracking: live.tracking,
      provider: live.provider,
      provider_says: PROVIDER_WORDS[live.provider] || PROVIDER_WORDS.NONE,
      /* Present ONLY while a session is open. A closed day has no current
         position, and `last_known` is where the truck was, said as history. */
      position: live.tracking && live.sample
        ? { lat: live.sample.lat, lng: live.sample.lng,
            accuracy_m: live.sample.accuracy_m, at: live.sample.at }
        : null,
      last_known_at: live.last_known ? live.last_known.at : null,
      freshness: live.freshness,
      stale: live.freshness.stale,
      says: live.freshness.says,
      samples: live.samples || 0,
      quarantined: live.quarantined || 0,
      is_practice: !!live.is_practice,
      ended_by: live.ended_by || null
    };
    d.status = status;
    d.next_target = target
      ? { kind: target.kind, ref: target.ref, name: target.name,
          owner_brings_wood: !!target.owner_brings_wood, planned: target.planned || null }
      : null;
    d.live_eta = eta
      ? { drive_seconds: eta.drive_seconds, basis: eta.basis, says: eta.says,
          arrives: etaClock(eta.eta_iso), arrives_iso: eta.eta_iso,
          target_kind: eta.target_kind, target_name: eta.target_name,
          from_cache: !!eta.from_cache }
      : null;
  }

  return ok({
    delivery_date: date,
    basemap: basemapFor(context.env),
    /* SAID ONCE, and asserted by tests/backend/map-truth.test.mjs against the
       plan it was built from. */
    totals: {
      drivers: view.totals.drivers,
      deliveries: view.totals.deliveries,
      reloads: view.totals.reloads,
      loads: view.totals.loads
    },
    barn,
    drivers,
    /* THE ROAD ROUTE, for the day as a whole. Available only when EVERY driver
       has real geometry: a map where one route follows the roads and another is
       simply missing is readable, but one where the difference is not stated is
       not. */
    road_geometry: {
      available: drivers.length > 0 && drivers.every((d) => d.road && d.road.available),
      drivers_with_roads: drivers.filter((d) => d.road && d.road.available).length,
      requests_this_call: requestsThisCall,
      why: drivers.length && drivers.every((d) => d.road && d.road.available)
        ? null
        : (drivers.find((d) => d.road && !d.road.available) || {}).road?.why ||
          'No road route is available for this day.'
    },
    /* WHAT THE SCREEN IS ALLOWED TO CLAIM ABOUT LIVE POSITION.
       `available` is about THIS DAY: is any driver actually sharing right now.
       `provider` is about HOW: a native app that keeps reporting with the phone
       in a pocket, or a web page that only reports while it is open. The map
       prints the difference, because a dot that stops moving means two very
       different things in those two worlds. */
    live_location: {
      available: liveDrivers > 0,
      drivers_sharing: liveDrivers,
      providers: [...new Set(drivers.map((d) => d.live && d.live.provider)
        .filter((p) => p && p !== 'NONE'))],
      eta_requests_this_call: etaRequests,
      why: liveDrivers > 0 ? null
        : 'No driver is sharing location right now. Progress is what the drivers ' +
          'reported and what the plan expects because of it.'
    },
    unplaced_stops: unplaced
  });
});

/* Which renderer the browser may use. The key is a BROWSER key: public by
   design, protected by an HTTP referrer restriction, and never the server
   secret. Absent, and the map simply is not offered. */
export function basemapFor(env) {
  const key = (env && env.HSF_MAPS_BROWSER_KEY) || null;
  return key
    ? { mode: 'GOOGLE', browser_key: key,
        attribution_required: true,
        note: 'Google-derived locations must be shown on a Google map.' }
    /* NOT "SCHEMATIC" ANY MORE (5.0H.49B, Part 1).
     *
     * There used to be a fallback drawing: pins on a blank canvas joined by
     * dashed straight lines, with a paragraph underneath explaining that the
     * lines were not roads. It was honest and it was useless — the one thing a
     * route map is for is seeing that a driver crosses the county twice, and a
     * straight line looks the same whether the roads agree or not.
     *
     * So there is no substitute. Either this is a street map with the real
     * driving route on it, or there is no map and the route list stands. */
    : { mode: 'NONE', browser_key: null,
        attribution_required: false,
        note: 'No street map is configured.' };
}
