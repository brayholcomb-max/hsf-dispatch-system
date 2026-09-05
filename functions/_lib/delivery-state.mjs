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

   THE LINE THIS FILE USED TO END ON (5.0H.57):

     "Nothing here says 'the driver has seen it'. A downloaded route is on a
      device; whether a person read it is not something this system can know."

   That was true and it is no longer. The Driver app now reports when it is
   actually WORKING FROM a version — the tap on USE UPDATED ROUTE — and when it
   is holding one back because the driver is parked at a customer or driving to
   one. So two more states exist, and they are the two that matter most when
   Harlan has just sent a change with a customer's promised time in it:

     WORKING FROM IT      the driver took the update. This is the only state
                          that means the new route is the one being driven.
     ON THEIR PHONE, WAITING
                          the phone has it and is deliberately holding it until
                          a safe moment. Not a problem — the app behaving
                          correctly — and Harlan should read it as "he has it"
                          rather than as silence.

   The distinction is not academic. A fetch and an application look identical
   from the server unless the app says which, and the difference decides whether
   somebody picks up the telephone. */

import { selectIn } from './db.mjs';

export const DELIVERY = {
  NOT_SENT: 'NOT SENT',
  AVAILABLE: 'AVAILABLE TO DRIVER',
  DOWNLOADED: 'DOWNLOADED',
  STALE: 'DRIVER HAS OLDER VERSION',
  /* 5.0H.57: the driver's own app said so. */
  APPLIED: 'WORKING FROM IT',
  WAITING: 'ON THEIR PHONE, WAITING'
};

/* HOW LONG A TIME-SENSITIVE CHANGE MAY SIT BEFORE IT IS WORTH A PHONE CALL.
 *
 * Not an alarm clock. A driver between two stops is unreachable for a few
 * minutes by design — he is driving — and an app that starts shouting after
 * ninety seconds teaches people to ignore it. Twelve minutes is longer than any
 * normal gap between finishing one customer and starting the next, so a change
 * that has not landed by then is genuinely not landing on its own. */
export const CALL_HIM_AFTER_MINUTES = 12;

/* The acceptance a phone reported for a route, newest first. APPLIED beats
   WAITING for the same version: a phone that held an update and then took it
   is working from it. */
async function acceptancesFor(db, routeIds) {
  if (!routeIds.length) return new Map();
  const rows = await selectIn(db, (q) =>
    `SELECT route_id, route_version, state, accepted_at FROM route_version_accepted
      WHERE route_id IN (${q})`, routeIds).catch(() => []);
  const byRoute = new Map();
  for (const r of rows) {
    if (!byRoute.has(r.route_id)) byRoute.set(r.route_id, []);
    byRoute.get(r.route_id).push(r);
  }
  for (const list of byRoute.values()) {
    list.sort((a, b) => {
      const v = Number(b.route_version) - Number(a.route_version);
      if (v !== 0) return v;
      if (a.state !== b.state) return a.state === 'APPLIED' ? -1 : 1;
      return String(b.accepted_at).localeCompare(String(a.accepted_at));
    });
  }
  return byRoute;
}

/* Minutes since an approval, for deciding whether silence has gone on too
   long. Null when there is nothing to measure from. */
function minutesSince(iso, now) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((now - t) / 60000));
}

export async function routeDeliveryState(db, route, { now = Date.now() } = {}) {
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

  /* WHAT THE PHONE SAID ABOUT THIS VERSION OUTRANKS WHAT THE SERVER SAW.
     A download is the server's observation; an acceptance is the app stating
     what it is working from. When both exist, the second is the better fact. */
  const accepted = (await acceptancesFor(db, [route.id])).get(route.id) || [];
  const mine = accepted.filter((a) => Number(a.route_version) === Number(route.version));
  const applied = mine.find((a) => a.state === 'APPLIED');
  const waiting = mine.find((a) => a.state === 'WAITING');

  if (applied) {
    return {
      state: DELIVERY.APPLIED,
      detail: 'They tapped it. Version ' + route.version + ' is the route being driven.',
      route_version: route.version,
      downloaded_version: route.version,
      downloaded_at: applied.accepted_at,
      accepted_at: applied.accepted_at,
      needs_a_call: false
    };
  }
  if (waiting) {
    return {
      state: DELIVERY.WAITING,
      detail: 'On their phone. It is holding the update until they finish the customer ' +
        'they are with — it never changes a route mid-delivery or mid-drive.',
      route_version: route.version,
      downloaded_version: route.version,
      downloaded_at: waiting.accepted_at,
      accepted_at: waiting.accepted_at,
      needs_a_call: false
    };
  }

  const current = downloads.find((d) => Number(d.route_version) === Number(route.version));
  if (current) {
    return {
      state: DELIVERY.DOWNLOADED,
      detail: 'Version ' + route.version + ' reached the phone.',
      route_version: route.version,
      downloaded_version: route.version,
      downloaded_at: current.downloaded_at,
      device_id: current.device_id || null,
      needs_a_call: false
    };
  }

  /* HOW LONG THE SILENCE HAS LASTED. A change approved ninety seconds ago has
     not arrived because he is driving; one approved twenty minutes ago has not
     arrived because something is wrong. Only the second is worth a telephone
     call, and this is the one place that decides which. */
  const waitedMinutes = minutesSince(route.approved_at, now);
  const tooLong = waitedMinutes !== null && waitedMinutes >= CALL_HIM_AFTER_MINUTES;

  if (downloads.length) {
    const newest = downloads[0];
    return {
      state: DELIVERY.STALE,
      detail: 'Their phone has version ' + newest.route_version + '. You have approved version ' +
        route.version + '. They will see ROUTE UPDATED when they finish their next customer — ' +
        'until then they are working from the older one.',
      route_version: route.version,
      downloaded_version: Number(newest.route_version),
      downloaded_at: newest.downloaded_at,
      device_id: newest.device_id || null,
      waited_minutes: waitedMinutes,
      needs_a_call: tooLong
    };
  }

  return {
    state: DELIVERY.AVAILABLE,
    detail: 'Approved and waiting. Their phone has not fetched it yet - it picks it up ' +
      'when they finish a customer with signal.',
    route_version: route.version,
    downloaded_version: null,
    downloaded_at: null,
    waited_minutes: waitedMinutes,
    needs_a_call: tooLong
  };
}

/* Many routes at once, for the ROUTES board — one query rather than one per
   route, because the board renders every driver. */
export async function deliveryStatesForDate(db, date, { now = Date.now() } = {}) {
  const { results: routes = [] } = await db.prepare(
    `SELECT id, driver_id, status, version, approved_at FROM routes
      WHERE route_date = ? AND status != 'CANCELED'`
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
  /* The same question the single-route path asks, asked once for the whole
     board — the day screen renders every driver, and this must not become one
     round trip per driver. */
  const accepted = await acceptancesFor(db, ids);

  const out = new Map();
  for (const r of routes) {
    const list = byRoute.get(r.id) || [];
    if (r.status !== 'APPROVED') {
      out.set(r.id, { state: DELIVERY.NOT_SENT, route_version: r.version,
        detail: 'This route is ' + r.status + '.', needs_a_call: false });
      continue;
    }

    const mine = (accepted.get(r.id) || [])
      .filter((a) => Number(a.route_version) === Number(r.version));
    const applied = mine.find((a) => a.state === 'APPLIED');
    const waiting = mine.find((a) => a.state === 'WAITING');
    const waitedMinutes = minutesSince(r.approved_at, now);
    const tooLong = waitedMinutes !== null && waitedMinutes >= CALL_HIM_AFTER_MINUTES;

    if (applied) {
      out.set(r.id, { state: DELIVERY.APPLIED, route_version: r.version,
        downloaded_version: r.version, downloaded_at: applied.accepted_at,
        accepted_at: applied.accepted_at, needs_a_call: false,
        detail: 'They tapped it. This is the route being driven.' });
    } else if (waiting) {
      out.set(r.id, { state: DELIVERY.WAITING, route_version: r.version,
        downloaded_version: r.version, downloaded_at: waiting.accepted_at,
        accepted_at: waiting.accepted_at, needs_a_call: false,
        detail: 'On their phone, held until they finish the customer they are with.' });
    } else {
      const current = list.find((d) => Number(d.route_version) === Number(r.version));
      if (current) {
        out.set(r.id, { state: DELIVERY.DOWNLOADED, route_version: r.version,
          downloaded_version: r.version, downloaded_at: current.downloaded_at,
          needs_a_call: false,
          detail: 'Version ' + r.version + ' reached the phone.' });
      } else if (list.length) {
        out.set(r.id, { state: DELIVERY.STALE, route_version: r.version,
          downloaded_version: Number(list[0].route_version), downloaded_at: list[0].downloaded_at,
          waited_minutes: waitedMinutes, needs_a_call: tooLong,
          detail: 'Their phone still has version ' + list[0].route_version + '.' });
      } else {
        out.set(r.id, { state: DELIVERY.AVAILABLE, route_version: r.version,
          downloaded_version: null, downloaded_at: null,
          waited_minutes: waitedMinutes, needs_a_call: tooLong,
          detail: 'Approved and waiting for their phone.' });
      }
    }
  }
  return out;
}
