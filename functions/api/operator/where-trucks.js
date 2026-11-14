/* WHERE ARE THE TRUCKS — /api/operator/where-trucks?date=YYYY-MM-DD (driver-location-1).
 *
 * ops-lane-1: this is what the Operator's NOW tab ("What's going on now") reads. `date` may be
 * left out: it is then the business today. When nobody has a route that day the answer carries
 * `next_delivery_day`, so the screen can say one calm line and when the trucks go out next.
 *
 * One screen for Lyle during a route day: for every driver, where the truck last was and how old
 * that is, how fast it is moving or how long it has been still, what the driver is doing (from his
 * own app events), the next stop with its planned time, today's trail, and the day so far.
 *
 * Operator only. A driver token is refused like every other /api/operator/* call: no driver can
 * read another driver's position.
 *
 * HONEST BY CONSTRUCTION. The web Driver app reports only while it is open on the phone. When it
 * stops reporting, this says so ("App closed since 10:42", "No update since 10:42") and never
 * draws the last position as current. No Google request is made from here except the live ETA,
 * which is throttled and cached by live-eta.mjs and only when road data is switched on. */

import { handler, ok, badRequest } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { whereTrucks, locationSettings, retentionWords, nextDeliveryAfter } from '../../_lib/where-trucks.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { liveEta, etaClock } from '../../_lib/live-eta.mjs';
import { mapsMode } from '../../_lib/geo-adapter.mjs';
import { basemapFor } from './route-map.js';
import { homeBasePoint } from '../../_lib/home-base.mjs';
import { committedPlan } from '../../_lib/committed-plan.mjs';
import { dayPlanLines } from '../../_lib/day-cycle.mjs';
import { REFRESH_SECONDS } from '../../_lib/live-track.mjs';

/* How often the screen asks again while it is open: live-track.mjs REFRESH_SECONDS (20 s since live-track-1, the
   driving cadence), so a moving truck visibly moves, and it costs nothing when nobody is looking. */

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  const asked = url.searchParams.get('date');
  const date = asked === null || asked === '' ? businessToday() : String(asked).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('Which day?');

  const roadLive = mapsMode(context.env).mode === 'LIVE';
  const liveEtaFor = roadLive
    ? async ({ driverId, date: d, route, from, target }) => {
        const e = await liveEta(context.env, db, { driverId, date: d,
          routeId: route && route.id, routeVersion: route && route.version, from, target });
        return e ? { arrives: etaClock(e.eta_iso), basis: e.basis, eta_iso: e.eta_iso } : null;
      }
    : null;

  const drivers = await whereTrucks(db, date, { liveEtaFor });
  const settings = await locationSettings(db);
  const providers = [...new Set(drivers.map((d) => d.provider).filter((p) => p && p !== 'NONE'))];

  const nextDay = drivers.length ? null : await nextDeliveryAfter(db, date);
  /* The delivery morning in the sent plan's own words (owner-review-train-3): who comes first, who reloads,
     who leaves when, who returns when. Read from the plan as sent; empty when nothing is sent. */
  const dayPlan = date === businessToday()
    ? await committedPlan(db, date).then((p) => (p ? dayPlanLines(p) : [])).catch(() => [])
    : [];

  return ok({
    delivery_date: date,
    is_today: date === businessToday(),
    next_delivery_day: nextDay,
    generated_at: new Date().toISOString(),
    refresh_seconds: REFRESH_SECONDS,
    basemap: basemapFor(context.env),
    /* The barn's point for the live map's B (operator-map-1); null when the home base has none on file. */
    barn: await homeBasePoint(db).then((h) => (h && typeof h.latitude === 'number' ? { lat: h.latitude, lng: h.longitude } : null)).catch(() => null),
    drivers,
    day_plan: dayPlan,
    counts: {
      drivers: drivers.length,
      live: drivers.filter((d) => d.seen.live).length,
      silent: drivers.filter((d) => ['SILENT', 'APP_CLOSED', 'NO_LOCATION'].includes(d.seen.state)).length,
      finished: drivers.filter((d) => d.seen.state === 'FINISHED').length
    },
    /* WHAT THIS SCREEN CAN CLAIM. A web phone is only seen while the app is open. */
    location_kind: providers.includes('NATIVE_BACKGROUND') && !providers.includes('WEB_FOREGROUND')
      ? { code: 'BACKGROUND', says: 'Phones report all through the route.' }
      : { code: 'APP_OPEN', says: 'Phones report only while the HSF app is open on them.' },
    retention: retentionWords(settings)
  });
});
