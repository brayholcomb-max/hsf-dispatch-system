/* DID THE ROUTE ACTUALLY REACH THE PHONE?

   The Operator screen used to answer this with a device count: a driver with a
   paired phone was shown as ready. Pairing means somebody was approved to carry
   a phone, once, possibly weeks ago. It says nothing about whether today's
   route is on it.

   The four states below are the only honest answers, and each one names the
   evidence it is based on rather than an inference:

     NOT SENT             the route is not approved, so there is nothing to get
     AVAILABLE TO DRIVER  approved, but this exact version has never been
                          fetched by their device
     DOWNLOADED [time]    that exact version was fetched, at that moment
     DRIVER HAS OLDER VERSION
                          they fetched an earlier version and not this one —
                          the most dangerous state of the four, because the
                          phone looks fine and is showing yesterday's plan

   Nothing here says "the driver has seen it". A downloaded route is on a
   device; whether a person read it is not something this system can know, and
   claiming otherwise is exactly the kind of small dishonesty that makes an app
   untrustworthy. */

import { selectIn } from './db.mjs';

export const DELIVERY = {
  NOT_SENT: 'NOT SENT',
  AVAILABLE: 'AVAILABLE TO DRIVER',
  DOWNLOADED: 'DOWNLOADED',
  STALE: 'DRIVER HAS OLDER VERSION'
};

export async function routeDeliveryState(db, route) {
  if (!route) return { state: DELIVERY.NOT_SENT, detail: 'No route has been built yet.' };
  if (route.status !== 'APPROVED') {
    return {
      state: DELIVERY.NOT_SENT,
      detail: 'This route is ' + route.status + '. A driver cannot download it until it is approved.',
      route_version: route.version, downloaded_version: null, downloaded_at: null
    };
  }

  const { results: downloads = [] } = await db.prepare(
    `SELECT route_version, device_id, downloaded_at FROM route_downloads
      WHERE route_id = ? ORDER BY downloaded_at DESC`
  ).bind(route.id).all();

  const current = downloads.find((d) => Number(d.route_version) === Number(route.version));
  if (current) {
    return {
      state: DELIVERY.DOWNLOADED,
      detail: 'Version ' + route.version + ' reached the phone.',
      route_version: route.version,
      downloaded_version: route.version,
      downloaded_at: current.downloaded_at,
      device_id: current.device_id || null
    };
  }

  if (downloads.length) {
    const newest = downloads[0];
    return {
      state: DELIVERY.STALE,
      detail: 'Their phone has version ' + newest.route_version + '. You have approved version ' +
        route.version + '. They will see UPDATED ROUTE AVAILABLE next time they have signal — ' +
        'until then they are working from the older one.',
      route_version: route.version,
      downloaded_version: Number(newest.route_version),
      downloaded_at: newest.downloaded_at,
      device_id: newest.device_id || null
    };
  }

  return {
    state: DELIVERY.AVAILABLE,
    detail: 'Approved and waiting. Their phone has not fetched it yet — that happens when ' +
      'they open the app with signal.',
    route_version: route.version,
    downloaded_version: null,
    downloaded_at: null
  };
}

/* Many routes at once, for the ROUTES board — one query rather than one per
   route, because the board renders every driver. */
export async function deliveryStatesForDate(db, date) {
  const { results: routes = [] } = await db.prepare(
    `SELECT id, driver_id, status, version FROM routes WHERE route_date = ? AND status != 'CANCELED'`
  ).bind(date).all();
  if (!routes.length) return new Map();

  const ids = routes.map((r) => r.id);
  const downloads = await selectIn(db, (q) =>
    `SELECT route_id, route_version, device_id, downloaded_at FROM route_downloads
      WHERE route_id IN (${q})`, ids);
  downloads.sort((a, b) => String(b.downloaded_at).localeCompare(String(a.downloaded_at)));

  const byRoute = new Map();
  for (const d of downloads) {
    if (!byRoute.has(d.route_id)) byRoute.set(d.route_id, []);
    byRoute.get(d.route_id).push(d);
  }

  const out = new Map();
  for (const r of routes) {
    const list = byRoute.get(r.id) || [];
    if (r.status !== 'APPROVED') {
      out.set(r.id, { state: DELIVERY.NOT_SENT, route_version: r.version,
        detail: 'This route is ' + r.status + '.' });
      continue;
    }
    const current = list.find((d) => Number(d.route_version) === Number(r.version));
    if (current) {
      out.set(r.id, { state: DELIVERY.DOWNLOADED, route_version: r.version,
        downloaded_version: r.version, downloaded_at: current.downloaded_at,
        detail: 'Version ' + r.version + ' reached the phone.' });
    } else if (list.length) {
      out.set(r.id, { state: DELIVERY.STALE, route_version: r.version,
        downloaded_version: Number(list[0].route_version), downloaded_at: list[0].downloaded_at,
        detail: 'Their phone still has version ' + list[0].route_version + '.' });
    } else {
      out.set(r.id, { state: DELIVERY.AVAILABLE, route_version: r.version,
        downloaded_version: null, downloaded_at: null,
        detail: 'Approved and waiting for their phone to fetch it.' });
    }
  }
  return out;
}
