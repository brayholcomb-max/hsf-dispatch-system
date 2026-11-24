/* Driver-side integration adapter for the shared data layer.
   PASS 5.0A: NOT WIRED INTO THE DRIVER APP. index.html does not load this file,
   so Driver build 4.6.1 behaves exactly as it does today.

   FEATURE FLAG
     HSF_SHARED_DATA_ENABLED defaults to false. With the flag off, every entry
     point here returns { enabled: false } and touches nothing.

   WHAT IT DOES WHEN ENABLED (local dev only for now)
     1. GET /api/driver/route/current with the device token.
     2. Transform the approved route snapshot into the Driver app's own stop
        shape — so no driver ever retypes a customer order.
     3. Store it locally so the route works offline like any other route.

   SAFETY RULES THAT ARE NOT NEGOTIABLE
     * An in-progress route is NEVER silently replaced.
     * A newer route version surfaces as "UPDATED ROUTE AVAILABLE" and waits
       for explicit acceptance.
     * Accepting an update rewrites only stops the driver has not started.
       Started and completed stops are protected and reported back.
     * Offline: the current local route is preserved untouched. */
import './business-date-client.js';

export const HSF_SHARED_DATA_ENABLED = false;

/* Runtime config. Local dev flips `enabled` explicitly; nothing flips it in a
   shipped build because this module is not loaded by a shipped build. */
const config = {
  enabled: HSF_SHARED_DATA_ENABLED,
  baseUrl: '',
  deviceToken: '',
  fetchImpl: (typeof fetch === 'function' ? fetch.bind(globalThis) : null)
};

export function configureSharedData(opts = {}) {
  if (typeof opts.enabled === 'boolean') config.enabled = opts.enabled;
  if (typeof opts.baseUrl === 'string') config.baseUrl = opts.baseUrl.replace(/\/$/, '');
  if (typeof opts.deviceToken === 'string') config.deviceToken = opts.deviceToken;
  if (typeof opts.fetchImpl === 'function') config.fetchImpl = opts.fetchImpl;
  return { ...config, fetchImpl: undefined };
}

export function sharedDataEnabled() { return !!config.enabled; }

/* WHICH STOP IS WHICH, ACROSS A SYNC (order-split-trips-1). It was the order id, and a split order
   has one stop per trip, so its trips overwrote each other in every map below. A trip is its order
   plus its portion; every ordinary stop keys exactly as before, by its order id. */
export function syncKeyLocal(ls) {
  if (!ls || !ls.sharedOrderId) return '';
  return ls.sharedOrderId + (ls.visit && ls.visit.key ? '#v' + ls.visit.key : '');
}
export function syncKeyRemote(rs) {
  if (!rs) return '';
  return String(rs.order_id || '') + (rs.visit && Number(rs.visit.count) > 1 && rs.visit.key ? '#v' + rs.visit.key : '');
}

/* ---------- transform ---------- */

/* WHERE THE MAP BUTTONS GO (address-truth-1, Driver 4.26.3). The server sends nav_point { lat, lng, label } for an address
   verified on the map, or null. Kept on the stop as navPoint { lat, lng, label }; null means navigate by the text. */
export function navPointSeed(remoteStop) {
  const p = remoteStop && remoteStop.nav_point;
  if (!p || typeof p !== 'object') return null;
  const lat = Number(p.lat), lng = Number(p.lng);
  if (p.lat === null || p.lng === null || !isFinite(lat) || !isFinite(lng)) return null;
  return { lat, lng, label: String(p.label || '').trim() };
}

/* A CORRECTED OR NEWLY VERIFIED ADDRESS AFTER DOWNLOAD (address-truth-1). A place fact, not a change to the route, so it
   never asks the driver anything: every held stop of the same route takes the server's current point. Returns how many
   stops changed. Mutates the held stops, like the route facts refresh. */
export function refreshStopNav(localStops, remote) {
  if (!Array.isArray(localStops) || !remote || !Array.isArray(remote.stops)) return 0;
  const byKey = new Map(remote.stops.map((rs) => [syncKeyRemote(rs), rs]));
  let changed = 0;
  for (const ls of localStops) {
    if (!ls || !ls.sharedOrderId) continue;
    const rs = byKey.get(syncKeyLocal(ls));
    if (!rs) continue;
    /* loading-clarity-1: a Senior delivery marked after the route reached the phone is refreshed the same way. */
    const sd = seniorDeliverySeed(rs);
    if (JSON.stringify(sd) !== JSON.stringify(ls.seniorDelivery || null)) { ls.seniorDelivery = sd; changed += 1; }
    const next = navPointSeed(rs);
    if (JSON.stringify(next) === JSON.stringify(ls.navPoint || null)) continue;
    ls.navPoint = next;
    changed += 1;
  }
  return changed;
}

/* NOTES AND PLACEMENT CHANGED AFTER THE ROUTE WAS SENT (order-photos-1, Driver 4.29.0; Carbridge 10/31, Kenmore 11/1).
   The server sends `order_update` only when the order's own words differ from the approved snapshot. Kept on the stop
   as liveUpdate { notes, notesChanged, placement, placementChanged, label }; the snapshot's notes / placement stay
   exactly as approved. Null when nothing changed (or an older server). */
export function liveUpdateSeed(remoteStop) {
  const u = remoteStop && remoteStop.order_update;
  if (!u || typeof u !== 'object' || (!u.notes_changed && !u.placement_changed)) return null;
  return {
    notes: u.notes_changed ? String(u.notes || '') : null,
    notesChanged: !!u.notes_changed,
    placement: u.placement_changed ? String(u.placement_access || '') : null,
    placementChanged: !!u.placement_changed,
    label: String(u.label || 'Updated by HSF after your route was sent')
  };
}
/* THE CUSTOMER'S PHOTOS OF WHERE THE WOOD GOES (order-photos-1), oldest first: { id, caption, url, w, h }. Only this
   driver's photo endpoint is accepted as the url; anything else is dropped. */
export function orderPhotosSeed(remoteStop) {
  const list = remoteStop && Array.isArray(remoteStop.photos) ? remoteStop.photos : [];
  return list.filter((p) => p && p.photo_id && /^\/api\/driver\/order-photos\/[A-Za-z0-9_%-]+$/.test(String(p.url || '')))
    .map((p) => ({ id: String(p.photo_id), caption: p.caption ? String(p.caption) : '', url: String(p.url),
      w: Number(p.width) > 0 ? Number(p.width) : null, h: Number(p.height) > 0 ? Number(p.height) : null }));
}
/* EXTRA WORK BY THE HOUR ON THIS STOP (extra-work-hourly-1, Driver 4.31.0): { id, description, rateCents, estimateMinutes,
   minutes, minutesSource } or null. `minutes` is what HSF already holds (a re-download keeps the time); the phone's own
   timer or typed minutes win over it. The stop's amountDue never includes the charge: the phone adds it (stopDueCents). */
export function extraWorkSeed(remoteStop) {
  const x = remoteStop && remoteStop.extra_work;
  if (!x || typeof x !== 'object' || !x.id || !(Number(x.rate_cents) > 0)) return null;
  const n = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
  return { id: String(x.id), description: String(x.description || 'Extra work'), rateCents: Math.round(Number(x.rate_cents)),
    estimateMinutes: n(x.estimate_minutes), minutes: n(x.minutes), minutesSource: x.minutes_source ? String(x.minutes_source) : null };
}
/* LIVE FACTS ON A HELD ROUTE (order-photos-1). Like refreshStopNav: not a change to the route, so it never asks the
   driver anything and touches started and finished stops too (it is information, not his work). Every held stop of
   the same route takes the server's current note update and photo list. A stop whose details the server withheld is
   left as it was. Returns { changed, notesNew } where notesNew lists the held stops whose update text is new to this
   phone (the caller says so once). Mutates the held stops. */
/* What the held stop should show, against what IT holds: the server's current words (the live update, else the snapshot)
   compared with the stop's own notes / placement. A started stop keeps the notes it was seeded with when the route is
   re-approved (adoptRemoteIdentity), so after a re-approval that folded Lyle's note into the snapshot the server sends
   no update, and the phone must still show the newer words. */
function heldUpdate(ls, rs) {
  const norm = (x) => String(x || '').replace(/\s+/g, ' ').trim();
  const u = liveUpdateSeed(rs);
  const snap = rs.snapshot || {};
  const notesNow = u && u.notesChanged ? u.notes : String(snap.notes || '');
  const placeNow = u && u.placementChanged ? u.placement : String(snap.placement_access || '');
  const notesChanged = norm(notesNow) !== norm(ls.notes);
  const placementChanged = norm(placeNow) !== norm(ls.placement);
  if (!notesChanged && !placementChanged) return null;
  return { notes: notesChanged ? notesNow : null, notesChanged, placement: placementChanged ? placeNow : null, placementChanged,
    label: (u && u.label) || 'Updated by HSF after your route was sent' };
}
export function refreshStopLive(localStops, remote) {
  const out = { changed: 0, notesNew: [] };
  if (!Array.isArray(localStops) || !remote || !Array.isArray(remote.stops)) return out;
  const byKey = new Map(remote.stops.map((rs) => [syncKeyRemote(rs), rs]));
  for (const ls of localStops) {
    if (!ls || !ls.sharedOrderId) continue;
    const rs = byKey.get(syncKeyLocal(ls));
    if (!rs) continue;
    /* move-stop-1: "added by the office" is not personal, so it is refreshed for every stop, details or not. */
    const oa = officeAddedSeed(rs);
    if (JSON.stringify(oa) !== JSON.stringify(ls.officeAdded || null)) { ls.officeAdded = oa; out.changed += 1; }
    if (rs.detail_withheld === true) continue;
    const upd = heldUpdate(ls, rs);
    const photos = orderPhotosSeed(rs);
    const updBefore = JSON.stringify(ls.liveUpdate || null), photosBefore = JSON.stringify(ls.orderPhotos || []);
    if (JSON.stringify(upd) !== updBefore) {
      const prev = ls.liveUpdate || null;
      if (upd && (!prev || prev.notes !== upd.notes || prev.placement !== upd.placement)) out.notesNew.push(ls);
      ls.liveUpdate = upd;
      out.changed += 1;
    }
    if (JSON.stringify(photos) !== photosBefore) { ls.orderPhotos = photos; out.changed += 1; }
    /* extra-work-hourly-1: a line Lyle added, changed or removed after the route was sent. Information, never his work:
       the minutes he timed live in the stop's flow and are not touched. */
    const xw = extraWorkSeed(rs);
    if (JSON.stringify(xw) !== JSON.stringify(ls.extraWork || null)) { ls.extraWork = xw; out.changed += 1; }
    /* price-photo-1: an agreed price set, changed or cleared after the route was sent (the count is priced by it). */
    const ap = agreedPriceSeed(rs);
    if (JSON.stringify(ap) !== JSON.stringify(ls.agreedPrice || null)) { ls.agreedPrice = ap; out.changed += 1; }
    /* review-ref-1: a review that reached HSF after the route was sent (the feed checks every 15 minutes). */
    const pr = priorReviewSeed(rs);
    if (JSON.stringify(pr) !== JSON.stringify(ls.priorReview || null)) { ls.priorReview = pr; out.changed += 1; }
    /* review-status-1: "No review yet" can turn into "Already left us a Google review" (or into nothing) on any sync. */
    const rk = reviewKnownSeed(rs);
    if (rk !== (ls.reviewKnown || null)) { ls.reviewKnown = rk; out.changed += 1; }
    /* live-dispatch-1: "Office handles customer contact" set or cleared after the route was sent. */
    const oc = rs.office_contact ? String(rs.office_contact) : null;
    if (oc !== (ls.officeContact || null)) { ls.officeContact = oc; out.changed += 1; }
  }
  return out;
}

/* ADDED BY THE OFFICE (move-stop-1): { at, how: MOVED | ADDED, from } when the office put this stop on the route after the
   day was sent (MOVE A STOP, DRIVER IS OUT, ADD TO DRIVER NOW), else null. Null from an older server. */
export function officeAddedSeed(remoteStop) {
  const a = remoteStop && remoteStop.office_added;
  if (!a || typeof a !== 'object') return null;
  return { at: String(a.at || ''), how: String(a.how || '').toUpperCase() === 'ADDED' ? 'ADDED' : 'MOVED',
    from: a.from ? String(a.from) : null };
}

/* MOVED TO ANOTHER DRIVER (move-stop-1): the orders the office took off this driver's route today (route.moved_away).
   Map order id -> who has it now (a first name, or null when it waits for a driver). */
export function movedAwayOf(remote) {
  const list = remote && remote.route && Array.isArray(remote.route.moved_away) ? remote.route.moved_away : [];
  return new Map(list.filter((m) => m && m.order_id).map((m) => [String(m.order_id), m.to ? String(m.to) : null]));
}

/* Work AT THE DOOR on this phone: he got there, parked, started the work, or the stop is closed. Texting his ETA or setting
   off is not (the office may move such a stop, and the phone then lets it go). */
export function doorStarted(localStop) {
  if (!localStop) return false;
  if (localStop.status && localStop.status !== 'PENDING') return true;
  const f = localStop.flow || {};
  return !!(f.serviceStartedAt || f.parked || f.arrivedAt);
}

/* THE OFFICE ONLY TOOK STOPS AWAY (move-stop-1): every stop that goes was moved to another driver by the office and has
   nothing at the door on this phone, and every stop that stays keeps its stop, its truckload and its place. Nothing the
   driver is doing changes, so the phone applies it at once instead of holding it for a tap (a stop he can no longer
   deliver must not hold his FINISH DAY open). */
export function officeRemovalOnly(local, remote, plan) {
  if (!plan || plan.action !== 'UPDATE_AVAILABLE' || plan.differentRoute) return false;
  if ((plan.add || []).length || (plan.keptBecauseStarted || []).length || !(plan.remove || []).length) return false;
  const away = movedAwayOf(remote);
  if (!plan.remove.every((r) => away.has(String(r.local && r.local.sharedOrderId)) && !doorStarted(r.local))) return false;
  if (duplicateSharedStops((local && local.stops) || [])) return false;
  const goneKeys = new Set(plan.remove.map((r) => syncKeyLocal(r.local)));
  const staying = ((local && local.stops) || []).filter((ls) => ls.sharedOrderId && !goneKeys.has(syncKeyLocal(ls)));
  const remoteStops = (remote && remote.stops) || [];
  if (staying.length !== remoteStops.length) return false;
  return staying.every((ls, i) => {
    const rs = remoteStops[i];
    const li = (x) => (x === undefined || x === null ? 1 : Number(x));
    return syncKeyLocal(ls) === syncKeyRemote(rs) && String(ls.sharedStopId || '') === String(rs.stop_id || '') &&
      li(ls.loadIndex) === li(rs.load_index);
  });
}

/* ALREADY REVIEWED (review-ref-1, owner 2026-11-13): { source, basis, reviewDate } when HSF is sure this customer already
   left a Google review (functions/_lib/prior-review.mjs sends only a HIGH answer), else null. The review page then asks
   for a referral instead of a review. Null from an older server: today's page. */
export function priorReviewSeed(remoteStop) {
  const p = remoteStop && remoteStop.prior_review;
  if (!p || typeof p !== 'object' || p.reviewed !== true) return null;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(p.review_date || '')) ? String(p.review_date) : null;
  return { source: String(p.source || ''), basis: String(p.basis || ''), reviewDate: day };
}

/* THE LINE BY THE CUSTOMER'S NAME (review-status-1, owner 2026-11-23): 'REVIEWED', 'NOT_YET' or null, from the server's
   review_known (prior-review.mjs reviewKnownForDriver). Anything else, or an older server with no field, is null: the
   phone shows no line, which is today's page. */
export function reviewKnownSeed(remoteStop) {
  const k = remoteStop && remoteStop.review_known;
  return k === 'REVIEWED' || k === 'NOT_YET' ? k : null;
}

/* THE AGREED PRICE ON THE PHONE (price-photo-1): { cents, pieces } or null. Cents must be a whole, non-negative
   number; pieces a positive count or null (a fill-my-space order, or none recorded: the price covers the delivery). */
export function agreedPriceSeed(remoteStop) {
  const a = remoteStop && remoteStop.agreed_price;
  if (!a || typeof a !== 'object') return null;
  const c = Math.round(Number(a.cents));
  if (a.cents === null || a.cents === undefined || a.cents === '' || !Number.isFinite(c) || c < 0) return null;
  const n = Math.floor(Number(a.pieces));
  return { cents: c, pieces: Number.isFinite(n) && n > 0 ? n : null };
}

/* wood-type-1: the two woods HSF sells; anything else is no wood (= the one list). */
export function woodTypeSeed(v) {
  const w = String(v || '').toUpperCase().trim();
  return w === 'NORMAL' || w === 'MEXICAN' ? w : '';
}
/* loading-clarity-1: one Senior delivery ({ load, of, pieces }) or null; the office's trailer answer. */
export function seniorDeliverySeed(remoteStop) {
  const d = remoteStop && remoteStop.senior_delivery;
  if (!d || typeof d !== 'object') return null;
  const n = Math.round(Number(d.pieces));
  return { load: Number(d.load) >= 1 ? Number(d.load) : null, of: Number(d.of) >= 1 ? Number(d.of) : 3,
    pieces: Number.isFinite(n) && n > 0 ? n : null };
}
export function loadingSeed(l) {
  return { trailerHasWood: !!(l && l.trailer_has_wood === true), trailerSetAt: (l && l.trailer_set_at) || null };
}
export function woodPricingSeed(p) {
  if (!p || typeof p !== 'object' || !p.packages || typeof p.packages !== 'object') return null;
  return { rev: p.rev == null ? null : Number(p.rev), packages: p.packages,
    woodCounts: p.wood_counts && typeof p.wood_counts === 'object' ? p.wood_counts : null,
    woodMatters: p.wood_matters === true };
}

/* Map the server's operational snapshot onto the Driver app's stop-card fields.
   Names on the right are the Driver app's own field names (see newStop() in
   app.js). Deliberately partial: `flow`, `result`, `std` and `id` are created
   by the Driver app's own newStop() so the wizard, gates, and standards
   snapshot logic stay the single source of truth. */
export function stopSeedFromSnapshot(remoteStop) {
  const s = (remoteStop && remoteStop.snapshot) || {};
  const unknownToBlank = (v) => (!v || v === 'UNKNOWN' ? '' : v);
  return {
    /* shared-data provenance: how a completion event finds its route stop */
    sharedStopId: remoteStop.stop_id || '',
    sharedOrderId: remoteStop.order_id || '',
    sharedRouteVersion: s.route_version || null,
    /* ONE TRIP OF A SPLIT ORDER (order-split-trips-1): "Trip 1 of 2", and whether this is the trip
       that collects. Null for every ordinary stop. */
    visit: remoteStop.visit && Number(remoteStop.visit.count) > 1 ? {
      key: Number(remoteStop.visit.key) || null,
      index: Number(remoteStop.visit.index) || null,
      count: Number(remoteStop.visit.count),
      final: remoteStop.visit.final === true,
      orderItemsSummary: remoteStop.visit.order_items_summary || '',
      orderAmountDueCents: remoteStop.visit.order_amount_due_cents == null ? null
        : Number(remoteStop.visit.order_amount_due_cents),
      /* split-order-1: a part of an order the Operator split across drivers, and who collects it. */
      split: remoteStop.visit.split === true,
      collectorFirstName: remoteStop.visit.collector_first_name || ''
    } : null,
    /* ANOTHER TRIP OF THIS ORDER COMES AFTER THIS ONE (release-c-1): an earlier planner trip, or the $0 first
       truckload of a hand-split order. The review step is on the last trip only (owner 2026-10-16). */
    laterTripFollows: remoteStop.later_trip_follows === true,

    /* A STOP THE SERVER ALREADY KNOWS IS DELIVERED STAYS DELIVERED (4.20.3, livefix-2).
       This seed never carried the stop's status, so a phone that downloaded a finished route again (it had
       been cleared after the day closed) laid four fresh, undone stops on screen, the first of them ready
       for ETA and START DRIVING. The key is only present when the server says COMPLETE, so a seed can never
       blank the status of a stop the driver is working. */
    ...(remoteStop.status === 'COMPLETE' ? { status: 'COMPLETE' } : {}),
    /* WHAT THE PHONE MAY SAY ABOUT SUCH A STOP (4.20.5, livefix-2). A stop done on the server has no local
       payment record on a re-download, a reinstall or a second device, and the screens used to read that gap as
       "UNPAID". serverDone marks it as the server's record; serverPay is the payment the server recorded for it
       (route payload recorded_payment), or null when the route did not carry one. The phone prints no
       payment line for a server-done stop unless serverPay is present. */
    ...(remoteStop.status === 'COMPLETE' ? {
      serverDone: true,
      serverPay: (remoteStop.recorded_payment && remoteStop.recorded_payment.method)
        ? { method: String(remoteStop.recorded_payment.method).toUpperCase(),
            cents: (remoteStop.recorded_payment.verified_amount_cents === null
                    || remoteStop.recorded_payment.verified_amount_cents === undefined)
              ? null : Number(remoteStop.recorded_payment.verified_amount_cents) }
        : null
    } : {}),

    name: s.name || '',
    /* Only ever the title the Operator actually recorded. When it is blank the
       texts use "Mr." + last name (owner rule 2026-09-25), never the first name. */
    title: s.title || '',
    phone: s.phone || '',
    address: s.address || '',
    /* Verified map point for the nav buttons (address-truth-1), or null. */
    navPoint: navPointSeed(remoteStop),
    pkg: unknownToBlank(s.pkg),
    /* CANONICAL ITEM LINES ON THE PHONE (5.0H.14, Gate 1, finding C).

       The snapshot has carried `items` since 0018 and nothing on the phone
       read them, so a Sophomore + Junior arrived as the single word MIXED and
       every count, photo check and correction downstream treated it as one
       package. `pkg` stays as the legacy projection — the phone still shows it
       where a one-word label is genuinely what is wanted — but the LINES are
       what the driver works from.

       Normalised here, once, at the boundary: quantity is a real number,
       custom pieces survive, and the order the Operator recorded is the order
       the driver sees. */
    items: Array.isArray(s.items)
      ? s.items.map((it, i) => ({
          package: String(it.package || '').toUpperCase(),
          quantity: Math.max(1, Number(it.quantity) || 1),
          customPieces: it.custom_pieces == null ? null : Number(it.custom_pieces),
          seq: it.seq == null ? i + 1 : Number(it.seq),
          /* Per-line delivery progress. A driver carrying two Juniors has two
             things to bring, and one tick for both is how one gets left in the
             truck. */
          done: 0
        }))
      : null,
    /* The standards revision the amount was frozen at, kept so the phone can
       never quietly re-price a route against today's numbers. */
    standardsRev: s.standards_rev || remoteStop.standards_rev || null,
    /* THE WOOD AND THE PACKAGE LIST OF THIS STOP'S REVISION (wood-type-1, 2026-10-24). The phone
       prices and counts the stop with Pricing.packagesForWood(packages, wood_counts, woodType), the
       same call the server makes. Null from an older server: the phone's own packages, as before.
       woodType is the approved wood until the driver says otherwise at the door (a custom stop). */
    woodType: woodTypeSeed(remoteStop.wood_type || s.wood_type),
    /* THE WOOD THE PLAN WAS BUILT IN (wood-at-barn-1): the snapshot's, frozen at approval. The barn count target
       arrives worked out in this wood; when the driver says another wood is on the truck, the phone works the
       target out again in his. woodType above may already be his answer, once HSF has it. */
    approvedWood: woodTypeSeed(remoteStop.approved_wood_type || s.wood_type || remoteStop.wood_type),
    woodPricing: woodPricingSeed(remoteStop.wood_pricing),
    /* ONE SENIOR DELIVERY (loading-clarity-1): "Senior delivery 2 of 3", 165 pieces from the SENIOR pile. Null otherwise. */
    seniorDelivery: seniorDeliverySeed(remoteStop),
    /* The order revision this route was built from. A correction sends it back
       as `expected_revision`, so a phone that has been in a dead spot since
       the Operator edited the order is told to sync rather than overwriting a
       decision the driver never saw. */
    /* THE LIVE VALUE WINS — that was the bug (5.0H.16).

       This read the SNAPSHOT's revision first. A snapshot is frozen when the
       day is committed, and committing it changes the order (status →
       ASSIGNED), which bumps the revision — so the frozen number is stale the
       instant it is written, and every correction on an approved route was
       refused as "the Operator changed this order" when nobody had.

       The token has to be the revision at DOWNLOAD, because the download is
       what the driver has actually seen. The snapshot value is only a fallback
       for a route pulled by a build that did not send the live one. */
    orderRevision: remoteStop.order_revision != null ? remoteStop.order_revision
      : (s.order_revision != null ? s.order_revision : null),
    /* GATE 4 (5.0H.18): which truckload this customer is on, and how much of
       the truck they take. A reload sits wherever this changes. */
    loadIndex: remoteStop.load_index == null ? 1 : Number(remoteStop.load_index),
    loadJe: remoteStop.load_je == null ? null : Number(remoteStop.load_je),
    /* THE APPROVED ROUTE'S FROZEN TIMES (on-time-1): minutes from midnight, or null. Only the planned drive between two
       stops is read from them (arriving here minus leaving the stop before), to ask "why?" after a long one. */
    plannedArriveMin: remoteStop.planned_arrival_min == null ? null : Number(remoteStop.planned_arrival_min),
    plannedLeaveMin: remoteStop.planned_departure_min == null ? null : Number(remoteStop.planned_departure_min),
    /* ASK TO COME EARLY (no-idle-1): the wait the plan built in before this stop, the window the customer was TOLD (the
       day-before text), and what was already asked. A told window is a soft promise; promiseOpenMin is the hard one. */
    plannedWaitMin: remoteStop.planned_wait_min == null ? null : Number(remoteStop.planned_wait_min),
    toldStartMin: remoteStop.told_window && remoteStop.told_window.start_min != null ? Number(remoteStop.told_window.start_min) : null,
    toldEndMin: remoteStop.told_window && remoteStop.told_window.end_min != null ? Number(remoteStop.told_window.end_min) : null,
    earlyAskServer: remoteStop.early_ask || null,
    customDesc: '',
    /* FILL MY SPACE (0082). The target is the customer's rack/space, filled completely; the
       CUSTOM line's piece count is a planning estimate for the truck and never the quantity.
       Read live by the server, so an owner marking an approved order reaches the phone. */
    fillMySpace: s.fill_mode === 'FILL_SPACE',
    /* Dollar string, never a float — matches the Driver app's amountDue field.
       Blank means "price it from the current standard", which is exactly what
       the app already does. */
    amountDue: remoteStop.amount_due_display || '',
    /* THE REST OF THE SERVER'S PRICE RULE FOR A COUNTED CUSTOM STOP (LD-1).
       `amountDue` above is the APPROVED ESTIMATE on a custom stop. Once the
       driver sets the final count, the server charges the counted wood plus an
       accepted long-distance fee (or $0 for a make-good), and the phone works
       out that same figure offline from these two. A route from an older
       server lacks them: no fee, not complimentary — which is what it had. */
    surchargeCents: Number(remoteStop.surcharge_cents) > 0 ? Math.round(Number(remoteStop.surcharge_cents)) : 0,
    complimentary: remoteStop.complimentary === true,
    /* price-photo-1: the owner-set total and the pieces it covers, read live; a final custom count is priced by
       pricing.js agreedCountedCents over it (Lambeth 11/7). Null: no agreed price, the count prices itself. */
    agreedPrice: agreedPriceSeed(remoteStop),
    /* WHETHER ANYTHING IS OWED HERE, and what kind of work this is (5.0H.79).

       Both are decisions the server froze at approve time. The phone carries
       them so the payment step can be skipped truthfully on a free delivery
       instead of asking a customer how they would like to pay nothing.

       A route downloaded by an older build simply lacks them; `paymentDue()`
       in app.js falls back to the amount, which is the same answer. */
    paymentObligation: remoteStop.payment_obligation || '',
    /* How the customer said they would pay, as one of the phone's methods (round 2): VENMO / ZELLE / CASH / CHECK, else ''. */
    payMethodKnown: (() => {
      const p = String(remoteStop.payment_preference || '').toUpperCase();
      return /VENMO/.test(p) ? 'VENMO' : /ZELLE/.test(p) ? 'ZELLE' : /CASH/.test(p) ? 'CASH' : /CHECK/.test(p) ? 'CHECK' : '';
    })(),
    workKind: remoteStop.work_kind || '',
    service: unknownToBlank(s.service),
    expectedHome: unknownToBlank(s.expected_home),
    reviewStatus: unknownToBlank(s.review_status),
    reviewOnFile: '',
    /* review-ref-1: they already left HSF a Google review (HIGH only), read live. */
    priorReview: priorReviewSeed(remoteStop),
    /* review-status-1: the line by the customer's name ('REVIEWED' | 'NOT_YET' | null), read live. */
    reviewKnown: reviewKnownSeed(remoteStop),
    placement: s.placement_access || '',
    windowPart: unknownToBlank(s.time_window),
    timeCommit: s.time_commitment || '',
    notes: s.notes || '',
    /* THE APPROVED PROMISE (P2R). Parsed by the server with the same parser the
       planner uses; the phone compares its live ETA against this, never against
       a remembered "last told" time. Null means no hard promise. */
    promiseOpenMin: remoteStop.promise_open_min == null ? null : Number(remoteStop.promise_open_min),
    promiseCloseMin: remoteStop.promise_close_min == null ? null : Number(remoteStop.promise_close_min),
    promiseKind: remoteStop.promise_kind || null,
    /* The work at the door, from the planner's own model. Never departure minus
       arrival: that includes any wait for the window to open (P2R). */
    serviceMinutes: Number(remoteStop.service_minutes) > 0 ? Number(remoteStop.service_minutes) : null,
    /* A correction this driver proposed that nobody has decided yet (P2R). */
    correctionPending: remoteStop.correction_pending || null,
    /* order-photos-1: the order's notes / placement when they changed after approval, and the customer's photos. Read
       live by the server; refreshed on every sync by refreshStopLive, started stops included. */
    liveUpdate: liveUpdateSeed(remoteStop),
    orderPhotos: orderPhotosSeed(remoteStop),
    /* extra-work-hourly-1: the order's extra work by the hour, on the stop that collects; timed at the door. */
    extraWork: extraWorkSeed(remoteStop),
    /* live-dispatch-1: the office handles this customer's texts and calls (the reason in words), or null. */
    officeContact: remoteStop.office_contact ? String(remoteStop.office_contact) : null,
    /* move-stop-1: put on this route by the office after the day was sent ("NEW STOP added by the office"), or null. */
    officeAdded: officeAddedSeed(remoteStop)
  };
}

/* ---------- plan ---------- */

/* A local stop counts as STARTED once the service clock has run or its status
   left PENDING. Those are the stops an update must never rewrite. */
export function stopStarted(localStop) {
  if (!localStop) return false;
  if (localStop.status && localStop.status !== 'PENDING') return true;
  const f = localStop.flow || {};
  return !!(f.serviceStartedAt || f.parked || f.etaTextSent || f.startedDriving);
}

/* ONE CUSTOMER, ONE STOP ON THE PHONE (route-merge-fix-1, Driver 4.26.9 / v97).

   Rhett, Sunday 2026-10-25: his phone held 14 stops for a 4-stop route, and his first customer was listed three
   times after he finished her. Every accepted update ADDED its stops again: a plan worked out against one stop list
   (the Practice shift, or a list a second sync had already changed) was applied to another, and applyRouteSync
   trusted the plan's "add" list without looking at what the phone already held. Once a customer was on the phone
   twice nothing could take the copy off, because every later sync matched the order and kept both.

   A copy is chosen per customer: the one with the most recorded work (done, then moved-on/skipped, then started,
   then untouched); on a tie the one already carrying the server's stop id, then the first. */
function progressRank(ls) {
  if (!ls) return 0;
  if (ls.status === 'COMPLETE') return 4;
  if (ls.status && ls.status !== 'PENDING') return 3;
  if (stopStarted(ls)) return 2;
  return 1;
}
export function pickHeldCopy(copies, remoteStop) {
  let best = null;
  for (const c of copies || []) {
    if (!best) { best = c; continue; }
    const a = progressRank(c), b = progressRank(best);
    if (a > b) best = c;
    else if (a === b && remoteStop && remoteStop.stop_id &&
             c.sharedStopId === remoteStop.stop_id && best.sharedStopId !== remoteStop.stop_id) best = c;
  }
  return best;
}
/* The phone's server stops grouped by customer (order + trip), in the order the phone holds them. */
export function heldCopiesByKey(localStops) {
  const groups = new Map();
  for (const ls of localStops || []) {
    if (!ls || !ls.sharedOrderId) continue;
    const k = syncKeyLocal(ls);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(ls);
  }
  return groups;
}
/* How many extra copies of a server customer the phone holds (0 on a healthy phone). */
export function duplicateSharedStops(localStops) {
  let n = 0;
  for (const copies of heldCopiesByKey(localStops).values()) n += copies.length - 1;
  return n;
}

/* A STARTED OR FINISHED STOP KEEPS WHAT HAPPENED AND TAKES THE NEW VERSION'S IDENTITY. Its count, payment, photos and
   texts are the driver's and are never rewritten; which server stop it is and which truckload it is on are the
   server's, so the next event goes to the right row and the list bands it with the load it is really on. */
export function adoptRemoteIdentity(ls, rs) {
  if (!ls || !rs) return ls;
  if (rs.stop_id) ls.sharedStopId = rs.stop_id;
  const v = rs.snapshot && rs.snapshot.route_version;
  if (v !== undefined && v !== null) ls.sharedRouteVersion = v;
  ls.loadIndex = rs.load_index == null ? 1 : Number(rs.load_index);
  if (rs.load_je !== undefined) ls.loadJe = rs.load_je == null ? null : Number(rs.load_je);
  return ls;
}

/* LOAD STATE BELONGS TO A TRUCKLOAD OF CUSTOMERS, NOT TO A NUMBER (route-merge-fix-1).

   shift.loads is keyed "1", "2", ... and nothing ever looked at it again when a new version arrived. A re-approval
   that re-bands the day would leave "load 2 started / confirmed / left the barn" on whatever customers are load 2
   now. Per old load number, by the customers it carried before and carries after:
     same customers at the same number              kept
     the same customers now under another number    moved there
     some of the same customers still at the number kept (the same truckload, re-planned)
     nobody it carried is on that load any more     dropped (it was about other customers)
   A load the phone held no customers for keeps its state while the day still has that load. Pure; returns a new
   object, and the numbers it moved or dropped. */
export function rekeyLoadState(beforeStops, afterStops, loads, afterLoadCount = null) {
  const src = (loads && typeof loads === 'object') ? loads : {};
  const setsOf = (stops) => {
    const m = new Map();
    for (const s of stops || []) {
      if (!s || !s.sharedOrderId) continue;
      const n = Number(s.loadIndex) >= 1 ? Math.floor(Number(s.loadIndex)) : 1;
      if (!m.has(n)) m.set(n, new Set());
      m.get(n).add(syncKeyLocal(s));
    }
    return m;
  };
  const before = setsOf(beforeStops), after = setsOf(afterStops);
  const same = (a, b) => !!a && !!b && a.size === b.size && [...a].every((k) => b.has(k));
  const meets = (a, b) => !!a && !!b && [...a].some((k) => b.has(k));
  const maxAfter = Math.max(1, Number(afterLoadCount) || 0, ...(after.size ? [...after.keys()] : [1]));
  const out = {}, moved = [], dropped = [];
  const keys = Object.keys(src).filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b));
  const place = (n, st) => { if (!out[String(n)]) { out[String(n)] = st; return true; } return false; };
  /* Exact matches first, so a moved load never loses its slot to a partial one. */
  const pending = [];
  for (const k of keys) {
    const n = Number(k), st = src[k], was = before.get(n);
    if (!was || !was.size) { pending.push([n, st, 'EMPTY']); continue; }
    if (same(was, after.get(n))) { place(n, st); continue; }
    let target = null;
    for (const [m, set] of after) if (same(was, set)) { target = m; break; }
    if (target !== null) { if (place(target, st)) moved.push({ from: n, to: target }); else dropped.push(n); continue; }
    pending.push([n, st, 'PARTIAL']);
  }
  for (const [n, st, why] of pending) {
    const keep = why === 'EMPTY' ? n <= maxAfter : meets(before.get(n), after.get(n));
    if (keep && place(n, st)) continue;
    dropped.push(n);
  }
  /* Anything that is not a load number is carried as it was. */
  for (const k of Object.keys(src)) if (!/^\d+$/.test(k)) out[k] = src[k];
  return { loads: out, moved, dropped };
}

/* Decide what a sync should do. Pure function: no I/O, no mutation — the
   caller shows the plan to the driver and only then applies it. */
export function planRouteSync(local, remote) {
  const localRoute = (local && local.sharedRoute) || null;
  const localStops = (local && local.stops) || [];

  if (!remote || !remote.route) return { action: 'NO_ROUTE', reason: 'No approved route is assigned yet' };

  const remoteStops = remote.stops || [];
  const sameRoute = localRoute && localRoute.route_id === remote.route.route_id;

  if (!localRoute) {
    return {
      action: 'INSTALL',
      routeId: remote.route.route_id,
      version: remote.route.version,
      add: remoteStops.slice(),
      update: [], protectedStops: [], remove: [],
      reason: 'No shared route on this phone yet'
    };
  }

  /* THE VERSION IS NOT THE ONLY THING THAT CAN CHANGE (5.0H.19).

     This returned UP_TO_DATE on a matching version WITHOUT ever comparing the
     stops. The Operator's manual route editor
     (functions/api/operator/routes/[routeId]/stops.js) deliberately holds the
     approved version until re-approval — that is asserted behaviour, so the
     driver can tell "this is the day I was sent" — and it can add or remove
     stops on an approved route. Those two facts together meant a customer could
     be taken off a driver's route, or added to it, and the phone would compare
     one number, see no difference, and never look at the list. The driver would
     drive to somebody who was cancelled, or never hear about somebody who was
     added.

     The version is still the primary signal. But when it matches, the stop SET
     is compared as well, and a genuine difference is an update the driver is
     told about. Identical version AND identical stops is the only thing that is
     actually up to date. */
  if (sameRoute && Number(localRoute.version) === Number(remote.route.version)) {
    /* AN ORDERED FINGERPRINT, NOT A SET.

       Comparing WHICH customers are on the route caught an added or removed one
       and missed everything else — reversing two stops, or a changed load band,
       are identical as sets and are both things the driver has to know.

       Compared on the fields a local stop genuinely carries after
       `stopSeedFromSnapshot`: the order, the stop identity and the truckload
       band, in delivery order. Money and snapshot contents are deliberately not
       in here: the local and remote shapes differ, and a comparison across two
       shapes would report a change on every sync. */
    /* FILL MY SPACE is carried too (0082): it is read live, so marking an order on an approved
       day changes nothing else, and the phone must still rewrite that unstarted stop. Appended only
       when set, so every other stop fingerprints exactly as before. */
    /* One copy per customer (route-merge-fix-1): a phone holding a customer twice compares as the route it should
       hold, and the extra copies are a REPAIR below, never a question for the driver. */
    const heldGroups = heldCopiesByKey(localStops);
    const remoteByKey = new Map(remoteStops.map((rs) => [syncKeyRemote(rs), rs]));
    const dupCount = duplicateSharedStops(localStops);
    const localPrint = [...heldGroups.entries()]
      .map(([k, copies]) => pickHeldCopy(copies, remoteByKey.get(k)))
      .map((ls) => [syncKeyLocal(ls), ls.sharedStopId || '',
        ls.loadIndex === undefined || ls.loadIndex === null ? 1 : ls.loadIndex].join('~') +
        (ls.fillMySpace ? '~FMS' : ''))
      .join('|');
    const remotePrint = remoteStops
      .map((rs) => [syncKeyRemote(rs), rs.stop_id || '',
        rs.load_index === undefined || rs.load_index === null ? 1 : rs.load_index].join('~') +
        (rs.snapshot && rs.snapshot.fill_mode === 'FILL_SPACE' ? '~FMS' : ''))
      .join('|');
    const sameStops = localPrint === remotePrint;

    /* THE SAME ROUTE, WITH A CUSTOMER LISTED MORE THAN ONCE: nothing on the server changed, so there is nothing
       to ask the driver. The extra copies come off and every recorded tap stays on the copy that is kept. */
    if (sameStops && dupCount > 0) {
      return {
        action: 'REPAIR_DUPLICATES',
        routeId: remote.route.route_id,
        version: remote.route.version,
        fromVersion: localRoute.version,
        differentRoute: false,
        add: [], update: [], protectedStops: [], remove: [], keptBecauseStarted: [],
        duplicates: dupCount,
        reason: 'This phone listed a customer more than once'
      };
    }

    if (sameStops) {
      return {
        action: 'UP_TO_DATE',
        routeId: remote.route.route_id,
        version: remote.route.version,
        add: [], update: [], protectedStops: [], remove: []
      };
    }
    /* Falls through to the diff below, which builds the add/remove lists and
       protects anything the driver has already started. */
  }

  /* Either a new version of the same route, or a different route entirely. */
  /* The copy that is kept when the phone holds a customer more than once (route-merge-fix-1). */
  const groups = heldCopiesByKey(localStops);

  const add = [], update = [], protectedStops = [];
  remoteStops.forEach((rs) => {
    const localMatch = pickHeldCopy(groups.get(syncKeyRemote(rs)), rs);
    if (!localMatch) { add.push(rs); return; }
    if (stopStarted(localMatch)) { protectedStops.push({ remote: rs, local: localMatch, why: 'ALREADY_STARTED' }); return; }
    update.push({ remote: rs, local: localMatch });
  });

  const remoteOrderIds = new Set(remoteStops.map(syncKeyRemote));
  /* MOVED TO ANOTHER DRIVER (move-stop-1): a stop the office moved away goes even when he had texted his ETA or set off
     for it; only work at the door keeps it on this phone (his work is never dropped). */
  const away = movedAwayOf(remote);
  const remove = localStops.filter((ls) => ls.sharedOrderId && !remoteOrderIds.has(syncKeyLocal(ls)))
    .map((ls) => ({ local: ls, started: stopStarted(ls) && !(away.has(String(ls.sharedOrderId)) && !doorStarted(ls)) }));

  return {
    action: 'UPDATE_AVAILABLE',
    routeId: remote.route.route_id,
    version: remote.route.version,
    fromVersion: localRoute.version,
    differentRoute: !sameRoute,
    add, update, protectedStops,
    remove: remove.filter((r) => !r.started),
    keptBecauseStarted: remove.filter((r) => r.started).map((r) => r.local),
    duplicates: duplicateSharedStops(localStops),
    reason: sameRoute
      ? (Number(localRoute.version) === Number(remote.route.version)
          ? 'The Operator changed which customers are on your route'
          : 'The operator changed your route — version ' + remote.route.version)
      : 'A different route is now assigned to you'
  };
}

/* A STOP TYPED ON THIS PHONE BELONGS TO THE DAY IT WAS TYPED (livefix-3-store-4, Driver 4.20.14 / v80).

   Tobin, 2026-10-15: Thursday's route was still a draft, so his phone had none. At 6:48 PM he tapped Add a stop
   (the Stops screen offers it with no route), which puts a blank stop on the phone at once. When Friday's route
   (one customer) arrived at 9:17 PM it was installed AROUND that stop, because applyRouteSync kept every stop
   without a sharedOrderId as "a stop the driver added". Home said 0 of 2 stops for a one-customer day.

   A stop added by hand is kept on a route only when it was added for THAT route: while the phone held it, or on
   that route's own business day. One added for another route, or on another day, is not part of this route
   and goes, unless the driver has started it (his work is never dropped). Stops from older builds carry no
   tag; their id is 's' + Date.now() in base 36, which says when they were made. */
/* Georgia's business day comes from the one shared rule (business-date-client.js), never a second copy. */
export function businessDayOf(ms) {
  const t = Number(ms);
  const bd = globalThis.HSFBusinessDate;
  if (!isFinite(t) || !bd) return '';
  return bd.today(t);
}
export function localStopAddedDay(ls) {
  if (!ls) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(ls.addedOnDay || ''))) return String(ls.addedOnDay);
  const m = /^s([0-9a-z]{8})[0-9a-z]*$/.exec(String(ls.id || ''));
  if (!m) return '';
  const t = parseInt(m[1], 36);
  return (t > 1.5e12 && t < 4e12) ? businessDayOf(t) : '';
}
export function staleLocalStop(ls, route) {
  if (!ls || ls.sharedOrderId || stopStarted(ls)) return false;
  const rid = route ? String(route.route_id || route.routeId || '') : '';
  const rdate = route ? String(route.route_date || route.routeDate || '') : '';
  if (!rid) return false;
  if (ls.localRouteId) return String(ls.localRouteId) !== rid;
  const day = localStopAddedDay(ls);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(rdate)) return false;
  return day !== rdate;
}
/* The stops of a shift that holds a route, without the ones that do not belong to it. */
export function pruneStaleLocalStops(local) {
  const stops = (local && Array.isArray(local.stops)) ? local.stops : [];
  const route = (local && local.sharedRoute) || null;
  const kept = stops.filter((s) => !staleLocalStop(s, route));
  return { stops: kept, dropped: stops.length - kept.length };
}

/* A DAY THAT IS OVER IS NOT WORK IN PROGRESS (4.20.3, livefix-2, 2026-10-11).

   planRouteSync waits for a tap whenever a stop has been started, because a route that rearranges itself under
   somebody mid-delivery is worse than a stale one. That protection kept Warrick's phone on Saturday all of Sunday:
   the stops of a day he had already finished and closed counted as started, so Sunday's route sat behind a banner.

   When the server offers a LATER day than the phone holds, and the phone's own day is before today, the old day
   is let go when there is nothing in progress to protect. Returns the plan to apply, with every stop of the old
   day set to go (started or not), or null when the usual rules apply. The closeout record, unsent events and
   unsent messages are not in the shift; they have their own storage and survive.

   WHAT COUNTS AS NOTHING IN PROGRESS (stale-route-1, Driver 4.26.2 / v90, 2026-10-23). The old day's date is
   before today and ANY of these holds:
     - the day was closed on this phone (dayClosed), or
     - HSF says it was closed (route.closed_route_ids: closed on another phone, or by the owner). Conrad's
       Tuesday was closed at 7:17 PM, not on the phone he opened on Friday, and Friday's route sat behind a
       tap he was never told to make;
     - every stop of the old day is finished (complete, skipped, cancelled, or done on the server);
     - no stop of the old day was started on this phone.
   route-rollover-1 (2026-11-23): an old day with a started stop still open is let go too ('EARLIER_DAY'). Holding
   it for a tap left Sawyer at the barn with no route. A day before today is never work in progress.

   allowToday (driver-walkthrough-fixes-1): the driver closed TODAY's day and tapped "Prepare for <next day>" on Home.
   That tap is the answer the automatic rule waits for, so a CLOSED day dated today is replaced too. Never set by
   an automatic sync (route-rollover-1 kept it that way: the cash reminder on today's shift stays until morning).

   driverTapped (stale-route-1): the driver tapped "Get today's route" while his phone holds an unfinished day
   from BEFORE today. That tap is his answer, so the old day goes whatever its state. A day dated today is never
   replaced this way: a route in progress today is not given up by any tap but the closed-day one above. */
export const FINISHED_STOP_STATUSES = ['COMPLETE', 'COMPLETED', 'DELIVERED', 'SKIPPED', 'CANCELED', 'CANCELLED'];
export function stopFinished(ls) {
  if (!ls) return true;
  if (ls.serverDone) return true;
  return FINISHED_STOP_STATUSES.indexOf(String(ls.status || '').toUpperCase()) !== -1;
}
/* Why the held day may go: 'CLOSED_HERE', 'CLOSED_ON_SERVER', 'ALL_DONE', 'NOTHING_STARTED', or '' (it may not). */
export function heldDayOverReason(local, remote, { dayClosed } = {}) {
  const lr = (local && local.sharedRoute) || null;
  if (!lr) return '';
  const id = String(lr.route_id || lr.routeId || '');
  try { if (id && typeof dayClosed === 'function' && dayClosed(id)) return 'CLOSED_HERE'; } catch { /* not closed here */ }
  const rr = (remote && remote.route) || {};
  const serverClosed = Array.isArray(rr.closed_route_ids) ? rr.closed_route_ids.map(String) : [];
  if (id && serverClosed.indexOf(id) !== -1) return 'CLOSED_ON_SERVER';
  const stops = ((local && local.stops) || []).filter((s) => s && (s.sharedOrderId || stopStarted(s)));
  if (stops.length && stops.every(stopFinished)) return 'ALL_DONE';
  if (!stops.some(stopStarted)) return 'NOTHING_STARTED';
  return '';
}
/* The held route's day is before today and the server offers a later, different route (the precondition of
   every rule here). */
export function heldDayBehind(local, remote, plan, today) {
  if (!plan || plan.action !== 'UPDATE_AVAILABLE' || !plan.differentRoute) return false;
  const lr = (local && local.sharedRoute) || null;
  const rr = (remote && remote.route) || null;
  if (!lr || !rr) return false;
  const localDate = String(lr.route_date || lr.routeDate || '');
  const remoteDate = String(rr.route_date || '');
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  if (!DATE.test(localDate) || !DATE.test(remoteDate) || !DATE.test(String(today || ''))) return false;
  return localDate < remoteDate && localDate < String(today);
}
export function replaceFinishedDayPlan(local, remote, plan, { today, dayClosed, allowToday = false, driverTapped = false } = {}) {
  try {
    if (!plan || plan.action !== 'UPDATE_AVAILABLE' || !plan.differentRoute) return null;
    const lr = (local && local.sharedRoute) || null;
    const rr = (remote && remote.route) || null;
    if (!lr || !rr) return null;
    const localDate = String(lr.route_date || lr.routeDate || '');
    const remoteDate = String(rr.route_date || '');
    const DATE = /^\d{4}-\d{2}-\d{2}$/;
    if (!DATE.test(localDate) || !DATE.test(remoteDate) || !DATE.test(String(today || ''))) return null;
    if (!(localDate < remoteDate)) return null;
    let why = '';
    if (localDate < String(today)) {
      /* route-rollover-1 (Sawyer, Mon 2026-11-23; owner: "this cannot happen at all"). A day BEFORE today never holds
         the new route back, finished or not: the reason is named when there is one, and otherwise it is simply an
         earlier day. Nothing of it is lost by going: unsent events, messages and the close-out keep their own
         storage, and the server keeps offering an unfinished past route ahead of a later one (route/current), so a
         driver finishing late is not switched under himself. */
      why = heldDayOverReason(local, remote, { dayClosed }) || (driverTapped ? 'DRIVER_TAPPED' : 'EARLIER_DAY');
    } else if (allowToday && localDate === String(today)) {
      /* Today's day: only a close (here or on HSF) with the Prepare tap. Kept a tap on purpose (route-rollover-1,
         owner decision 11/23): Home's "You still have $X in cash" line lives on today's shift and must stay until
         morning; by then today is an earlier day and goes on its own. */
      const r = heldDayOverReason(local, remote, { dayClosed });
      if (r === 'CLOSED_HERE' || r === 'CLOSED_ON_SERVER') why = r;
    }
    if (!why) return null;
    const remoteOrders = new Set((remote.stops || []).map(syncKeyRemote));
    return Object.assign({}, plan, {
      newDay: true,
      newDayWhy: why,
      remove: ((local && local.stops) || [])
        .filter((ls) => ls.sharedOrderId && !remoteOrders.has(syncKeyLocal(ls)))
        .map((ls) => ({ local: ls, started: false })),
      keptBecauseStarted: []
    });
  } catch { return null; }
}

/* The approved day's load structure, kept on the shift so every screen can
   read it without another request. */
export function routeShapeFromRemote(remote) {
  const r = (remote && remote.route) || {};
  return {
    loadCount: r.load_count == null ? 1 : Number(r.load_count),
    /* Loads the Operator moved off the barn — usually none. Carried onto the
       shift so the phone can say GO TO RELOAD and the address while it is
       offline, which is exactly when a driver most needs to know where to go. */
    loadPoints: Array.isArray(r.load_points) ? r.load_points.map((p) => ({
      load_index: Number(p.load_index),
      name: p.name || 'Reload point',
      address: p.address || null
    })) : [],
    /* The barn's address, for the map after the last stop (driver-fixes-2). Null when HSF has none. */
    barn: r.barn && r.barn.address ? { name: r.barn.name || 'The barn', address: String(r.barn.address) } : null,
    /* Later approved routes for this driver, dates only (practice-eta-1): Home names the next one quietly. */
    /* Bray's number for "Not sure which wood? Call Bray." (wood-early-1), as the server holds it. Null when not saved. */
    ownerContact: r.owner_contact && r.owner_contact.phone
      ? { name: String(r.owner_contact.name || 'Bray'), phone: String(r.owner_contact.phone) } : null,
    /* THE TRAILER HAS WOOD (loading-clarity-1): the office's yes / no, read live with every route answer. */
    loading: loadingSeed(r.loading),
    laterDates: Array.isArray(r.later_dates) ? r.later_dates.map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) : [],
    capacityJe: r.capacity_je == null ? null : Number(r.capacity_je),
    /* COUNT OR NO COUNT per load, as approved (5.0H.81E). Null for a route from
       before barn events existed, which the phone treats as unknown. */
    barnEvents: Array.isArray(r.barn_events) ? r.barn_events.map((e) => ({
      load_index: Number(e.load_index),
      count: e.count === 'COUNT' ? 'COUNT' : (e.count === 'NO_COUNT' ? 'NO_COUNT' : null),
      why: e.why || null,
      deliveries: Number(e.deliveries) || 0,
      count_target_pieces: e.count_target_pieces == null ? null : Number(e.count_target_pieces)
    })) : null,
    /* A break between two parts of the day, as approved (schedule-calendar-1): [{ until, before_load }]. */
    breaks: Array.isArray(r.breaks) ? r.breaks.filter((b) => b && b.until).map((b) => ({
      from: b.from || null, until: String(b.until), before_load: b.before_load == null ? null : Number(b.before_load) })) : [],
    stopOrderBasis: r.stop_order_basis || 'CAPACITY AND WORKLOAD SUGGESTION, NOT ROAD ORDER',
    routeVersion: r.version == null ? null : Number(r.version),
    routeId: r.route_id || '',
    routeDate: r.route_date || '',
    /* When he is due at the barn, as approved ("6:45 AM", 405). Null when the route was approved without one. */
    barnStartClock: r.starts_at_barn || null,
    barnStartMin: Number.isFinite(Number(r.starts_at_barn_min)) && r.starts_at_barn_min !== null ? Number(r.starts_at_barn_min) : null
  };
}

/* Apply a plan. `makeStop` must be the Driver app's own newStop factory, so a
   synced stop is indistinguishable from a hand-entered one. Returns the new
   stops array plus a summary; never mutates its inputs. */
export function applyRouteSync(local, remote, plan, makeStop) {
  if (!plan || plan.action === 'UP_TO_DATE' || plan.action === 'NO_ROUTE') {
    return { changed: false, stops: (local && local.stops) || [], summary: plan };
  }

  /* THE NEW VERSION REPLACES THE PHONE'S LIST FOR THIS ROUTE (route-merge-fix-1, Driver 4.26.9 / v97).

     This used to replay the plan's add / update lists onto whatever the phone held when the plan was APPLIED,
     which was not always the list it was worked out from: a plan made while the Practice shift was on screen, or
     before a second sync had already added the same customers, put every one of them on the phone again. The
     result is now worked out from the stops the phone holds right now and the server's list, whatever the plan
     says, so applying it twice gives the same phone:
       every server stop appears exactly once, in the server's order;
       a customer the phone already holds keeps ONE local copy (the one with the most recorded work), with the
         same local id, so the resume card and the outbox keep pointing at it;
       untouched, it is rewritten from the new version; started or finished, it keeps everything the driver
         recorded and takes the new version's stop id and truckload (adoptRemoteIdentity);
       a server stop the operator took off goes when untouched and stays when started, unless the plan names it
         (a closed earlier day, replaceFinishedDayPlan);
       a stop typed on this phone stays unless it belongs to another route or day (livefix-3-store-4). */
  const stops = ((local && local.stops) || []).slice();
  /* What each truckload carried BEFORE this version (the copies below are rewritten in place). */
  const loadsBefore = stops.map((s) => (s && s.sharedOrderId
    ? { sharedOrderId: s.sharedOrderId, visit: s.visit || null, loadIndex: s.loadIndex } : null)).filter(Boolean);
  const remoteStops = (remote && remote.stops) || [];
  const remoteKeys = new Set(remoteStops.map(syncKeyRemote));
  const removeIds = new Set((plan.remove || []).map((r) => syncKeyLocal(r.local)));
  const groups = heldCopiesByKey(stops);
  const chosen = new Map();          /* key -> the one local copy that stays */
  const replacedIds = {};            /* local id of a dropped copy -> local id of the kept one */
  let updated = 0, protectedCount = 0, collapsed = 0;
  for (const rs of remoteStops) {
    const k = syncKeyRemote(rs);
    if (chosen.has(k)) continue;
    const keep = pickHeldCopy(groups.get(k), rs);
    if (!keep) continue;
    chosen.set(k, keep);
    if (stopStarted(keep)) { adoptRemoteIdentity(keep, rs); protectedCount += 1; }
    else { Object.assign(keep, stopSeedFromSnapshot(rs)); updated += 1; }
  }
  /* A started stop the operator took off: one copy stays (the driver's work is never dropped). */
  for (const [k, copies] of groups) {
    if (chosen.has(k) || remoteKeys.has(k) || removeIds.has(k)) continue;
    const keep = pickHeldCopy(copies, null);
    if (keep && stopStarted(keep)) chosen.set(k, keep);
  }
  let droppedLocal = 0, removedCount = 0;
  const kept = stops.filter((s) => {
    if (!s.sharedOrderId) {
      if (staleLocalStop(s, remote && remote.route)) { droppedLocal += 1; return false; }
      return true;
    }
    const k = syncKeyLocal(s);
    const keep = chosen.get(k);
    if (keep === s) return true;
    if (keep) { collapsed += 1; if (s.id && keep.id) replacedIds[s.id] = keep.id; return false; }
    removedCount += 1;
    return false;
  });

  /* Add the server stops the phone does not hold. */
  let addedCount = 0;
  for (const rs of remoteStops) {
    const k = syncKeyRemote(rs);
    if (chosen.has(k)) continue;
    const fresh = typeof makeStop === 'function' ? makeStop() : {};
    Object.assign(fresh, stopSeedFromSnapshot(rs));
    chosen.set(k, fresh);
    kept.push(fresh);
    addedCount += 1;
  }

  /* A stop the server finished that this phone never did (4.20.5): keep what HSF recorded for it current, so the
     phone can show the payment HSF has instead of guessing. A stop with a local completion is never touched. */
  const remoteByOrder = new Map((remote.stops || []).map((rs) => [syncKeyRemote(rs), rs]));
  kept.forEach((ls) => {
    const rs = ls.sharedOrderId ? remoteByOrder.get(syncKeyLocal(ls)) : null;
    if (rs && rs.status === 'COMPLETE' && ls.status === 'COMPLETE' && ls.result
        && !ls.result.completedAt && !ls.result.payMethod) {
      const seed = stopSeedFromSnapshot(rs);
      ls.serverDone = true;
      ls.serverPay = seed.serverPay;
    }
  });

  /* Order by the operator's sequence, with any locally-added manual stops last. */
  const seqOf = new Map((remote.stops || []).map((rs) => [syncKeyRemote(rs), Number(rs.stop_sequence) || 999]));
  kept.sort((a, b) => (seqOf.get(syncKeyLocal(a)) ?? 999) - (seqOf.get(syncKeyLocal(b)) ?? 999));

  /* The truckload state follows its customers (rekeyLoadState), on the same route only: another route's loads are
     replaceStops' business (a closed day starts clean). */
  const sameRoute = !!(local && local.sharedRoute && remote && remote.route &&
    (local.sharedRoute.route_id || local.sharedRoute.routeId) === remote.route.route_id);
  const shape = routeShapeFromRemote(remote);
  const loadRekey = (sameRoute && local && local.loads && typeof local.loads === 'object')
    ? rekeyLoadState(loadsBefore, kept, local.loads, shape.loadCount) : null;

  return {
    changed: true,
    stops: kept,
    /* Present only when the truckload state was looked at; the caller writes it back to shift.loads. */
    loads: loadRekey ? loadRekey.loads : undefined,
    replacedIds,
    sharedRoute: Object.assign({
      route_id: remote.route.route_id,
      route_date: remote.route.route_date,
      version: remote.route.version,
      synced_at: new Date().toISOString()
    }, shape),
    summary: {
      action: plan.action,
      added: addedCount,
      updated,
      removed: removedCount,
      protectedStops: protectedCount,
      droppedLocal: Math.max(0, droppedLocal),
      /* Extra copies of a customer taken off this phone (route-merge-fix-1). */
      collapsed,
      loadsMoved: loadRekey ? loadRekey.moved : [],
      loadsDropped: loadRekey ? loadRekey.dropped : []
    }
  };
}

/* ---------- fetch ---------- */

/* Returns { enabled:false } when the flag is off, { offline:true } when the
   network failed (local route preserved), or { ok:true, remote }. */
/* THE DEADLINE COVERS THE BODY TOO (route-rollover-1, 2026-11-23). Every call below cleared its timer the moment the
   headers arrived and then awaited res.json() with no limit. At a barn edge the headers get through and the body
   does not: the server records the download, and the phone waits for ever (Sawyer, 7:47 AM, the route was served
   and never shown). The abort timer now runs until the body is read, and the read itself is raced against what is
   left of the same deadline. A body that does not arrive in time is OFFLINE, exactly like no answer at all. */
export const BODY_TIMEOUT = Symbol('BODY_TIMEOUT');
export async function readJsonBy(res, endAt) {
  let t = null;
  try {
    const left = Math.max(0, Number(endAt) - Date.now());
    return await Promise.race([
      Promise.resolve().then(() => res.json()),
      new Promise((resolve) => { t = setTimeout(() => resolve(BODY_TIMEOUT), left + 250); })
    ]);
  } catch (e) {
    return (e && e.name === 'AbortError') ? BODY_TIMEOUT : null;
  } finally { if (t) clearTimeout(t); }
}

export async function fetchAssignedRoute() {
  if (!config.enabled) return { enabled: false };
  if (!config.deviceToken) return { ok: false, error: 'NO_DEVICE_TOKEN' };
  if (!config.fetchImpl) return { ok: false, error: 'NO_FETCH' };

  /* 5.0F: bounded, for the same reason as everywhere else — a route check that
     never returns is worse than one that fails, because the caller waits. */
  const controller = (typeof AbortController === 'function') ? new AbortController() : null;
  const endAt = Date.now() + 8000;
  const deadline = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, 8000) : null;

  let res, data = null;
  try {
    try {
      res = await config.fetchImpl(config.baseUrl + '/api/driver/route/current', {
        headers: { Authorization: 'Bearer ' + config.deviceToken },
        ...(controller ? { signal: controller.signal } : {})
      });
    } catch {
      /* Offline, or the deadline fired. Either way the answer is the same: keep
         whatever is already on the phone and carry on with the route. */
      return { ok: false, offline: true, error: 'OFFLINE' };
    }
    data = await readJsonBy(res, endAt);
    if (data === BODY_TIMEOUT) return { ok: false, offline: true, error: 'OFFLINE' };
  } finally {
    if (deadline) clearTimeout(deadline);
  }

  if (res.status === 404) {
    /* The server says whether a route is being planned for this driver
       (5.0H.81): "not sent yet" and "no route" are different sentences. */
    const err = (data && data.error) || {};
    return { ok: false, error: 'NO_ROUTE_ASSIGNED',
      draftPending: !!err.draft_pending, draftDate: err.draft_date || null,
      activeStandards: woodPricingSeed(err.active_standards) };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, error: 'DEVICE_NOT_AUTHORIZED' };
  if (!res.ok || !data || data.ok === false) {
    return { ok: false, error: (data && data.error && data.error.message) || ('HTTP ' + res.status) };
  }
  /* price-calc-1: the active revision rides with every answer (route or not), for the calculator and Practice. */
  return { ok: true, remote: data, activeStandards: woodPricingSeed(data.active_standards) };
}

/* ONE ORDER PHOTO'S BYTES (order-photos-1), through this phone's device token. Only this driver's own photo endpoint;
   resolves to the Response (ok or not), or null offline. Bounded like every other call. */
export async function fetchOrderPhoto(url) {
  if (!config.enabled || !config.deviceToken || !config.fetchImpl) return null;
  if (!/^\/api\/driver\/order-photos\/[A-Za-z0-9_%-]+$/.test(String(url || ''))) return null;
  const controller = (typeof AbortController === 'function') ? new AbortController() : null;
  const deadline = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, 15000) : null;
  try {
    return await config.fetchImpl(config.baseUrl + url, {
      headers: { Authorization: 'Bearer ' + config.deviceToken }, cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {})
    });
  } catch { return null; }
  finally { if (deadline) clearTimeout(deadline); }
}

/* THE STACK PHOTO, SENT (price-photo-1, owner 2026-11-09). One attempt to hand one queued photo to HSF:
   POST /api/driver/stop-photos/:stopId with the image as the body and the phone's id for it in a header, so a retry is
   the same photo, never a second one. Bounded (90 s: a 400 KB photo on one bar of signal). The answer says what the
   queue (createStackPhotoQueue, below) does next:
     { ok: true, photo_id, duplicate }   HSF has it: done
     { ok: false, fatal: true, code }    HSF will never take it (not a photo, too large, not your stop): stop, say so
     { ok: false, unauthorized: true }   this phone is not paired any more: stop until it is
     { ok: false, retry: true }          no signal, a timeout, a 5xx: try again later */
export async function uploadStackPhoto(rec) {
  if (!config.enabled) return { ok: false, retry: true, code: 'NOT_CONNECTED' };
  if (!config.deviceToken) return { ok: false, retry: true, code: 'NO_DEVICE_TOKEN' };
  if (!config.fetchImpl) return { ok: false, retry: true, code: 'NO_FETCH' };
  if (!rec || !rec.sharedStopId || !/^[A-Za-z0-9_-]+$/.test(String(rec.sharedStopId))) return { ok: false, fatal: true, code: 'NO_STOP' };
  if (!rec.data) return { ok: false, fatal: true, code: 'NO_PHOTO' };
  const controller = (typeof AbortController === 'function') ? new AbortController() : null;
  const deadline = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, 90000) : null;
  let res;
  try {
    const body = (typeof Blob === 'function') ? new Blob([rec.data], { type: rec.type || 'image/jpeg' }) : rec.data;
    res = await config.fetchImpl(config.baseUrl + '/api/driver/stop-photos/' + encodeURIComponent(rec.sharedStopId), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.deviceToken, 'Content-Type': rec.type || 'image/jpeg',
        'X-HSF-Photo-Id': String(rec.id), 'X-HSF-Taken-At': String(rec.takenAt || ''),
        'X-HSF-Width': String(rec.width || ''), 'X-HSF-Height': String(rec.height || '') },
      body, cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {})
    });
  } catch (e) {
    return { ok: false, retry: true, code: 'NETWORK', message: String((e && e.message) || e) };
  } finally { if (deadline) clearTimeout(deadline); }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (res.ok && data && data.ok) return { ok: true, photo_id: data.photo_id || null, duplicate: !!data.duplicate, skipped: data.skipped || null };
  const err = (data && data.error) || {};
  if (res.status === 401) return { ok: false, unauthorized: true, code: 'UNAUTHORIZED' };
  if (err.fatal === true || res.status === 404 || res.status === 413 || res.status === 415) {
    return { ok: false, fatal: true, code: err.code || ('HTTP_' + res.status), message: err.message || '' };
  }
  return { ok: false, retry: true, code: err.code || ('HTTP_' + res.status), message: err.message || '' };
}

/* Convenience wrapper: fetch + plan in one call, for a SYNC ASSIGNED ROUTE
   button. Applying the plan stays a separate, explicit step. */
export async function checkForAssignedRoute(localShift) {
  const fetched = await fetchAssignedRoute();
  if (!fetched.ok) return fetched;
  return { ok: true, remote: fetched.remote, activeStandards: fetched.activeStandards || null,
    plan: planRouteSync(localShift, fetched.remote) };
}

/* Browser convenience: if a page loads this as a module, expose it under the
   app's existing namespace without touching anything else. */
if (typeof globalThis !== 'undefined') {
  const ns = (globalThis.HSF = globalThis.HSF || {});
  ns.sharedData = {
    HSF_SHARED_DATA_ENABLED, configureSharedData, sharedDataEnabled,
    stopSeedFromSnapshot, stopStarted, planRouteSync, applyRouteSync,
    routeShapeFromRemote, replaceFinishedDayPlan, heldDayOverReason, heldDayBehind, stopFinished, staleLocalStop, pruneStaleLocalStops, fetchLoads, recordLoadEvent, postDayClose,
    fetchAssignedRoute, checkForAssignedRoute
  };
}

/* THE DRIVER'S OWN TRUCK, ON THE SERVER (5.0H.13, Gate 1, finding A).

   The Driver app has always had a truck form. It wrote `settings.truck` in
   localStorage, where no planner could ever see it, while
   `/api/driver/truck` — built in 5.0H.12 — had literally zero non-test
   callers. So a driver could fill in their truck, see READY on their own
   phone, and the Operator's board would still say CAPACITY UNKNOWN. Two
   truths, no connection between them, and the app said the Operator would
   "research its real capacity" as though that were a workflow.

   These two functions are that connection. The server profile is the only
   truth; the local copy becomes a draft that is clearly labelled as one. */
export async function fetchTruckProfile() {
  if (!config.enabled) return { enabled: false };
  if (!config.deviceToken) return { ok: false, error: 'NO_DEVICE_TOKEN' };
  if (!config.fetchImpl) return { ok: false, error: 'NO_FETCH' };

  const controller = (typeof AbortController === 'function') ? new AbortController() : null;
  const deadline = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, 8000) : null;
  let res;
  try {
    res = await config.fetchImpl(config.baseUrl + '/api/driver/truck', {
      headers: { Authorization: 'Bearer ' + config.deviceToken },
      ...(controller ? { signal: controller.signal } : {})
    });
  } catch {
    return { ok: false, offline: true, error: 'OFFLINE' };
  } finally {
    if (deadline) clearTimeout(deadline);
  }

  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, error: 'DEVICE_NOT_AUTHORIZED' };
  }
  if (!res.ok || !data || data.ok !== true) {
    return { ok: false, error: (data && data.error && data.error.code) || 'TRUCK_FETCH_FAILED',
      message: (data && data.error && data.error.message) || 'Could not read your truck' };
  }
  return { ok: true, profile: data.profile, ready: data.ready, needs: data.needs,
    vocabulary: data.vocabulary };
}

/* `writeKey` makes an offline replay a no-op rather than a second write, so
   the outbox can retry as often as it likes. */
export async function saveTruckProfile(payload) {
  if (!config.enabled) return { enabled: false };
  if (!config.deviceToken) return { ok: false, error: 'NO_DEVICE_TOKEN' };
  if (!config.fetchImpl) return { ok: false, error: 'NO_FETCH' };

  const controller = (typeof AbortController === 'function') ? new AbortController() : null;
  const deadline = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, 10000) : null;
  let res;
  try {
    res = await config.fetchImpl(config.baseUrl + '/api/driver/truck', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.deviceToken,
                 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      ...(controller ? { signal: controller.signal } : {})
    });
  } catch {
    /* PENDING SYNC, not lost: the caller keeps the draft and retries. */
    return { ok: false, offline: true, error: 'OFFLINE' };
  } finally {
    if (deadline) clearTimeout(deadline);
  }

  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, error: 'DEVICE_NOT_AUTHORIZED' };
  }
  if (!res.ok || !data || data.ok !== true) {
    /* A refusal from the capacity rules is not an error to swallow — it is the
       exact sentence the driver needs to read. */
    return { ok: false, error: (data && data.error && data.error.code) || 'TRUCK_SAVE_FAILED',
      message: (data && data.error && data.error.message) || 'Could not save your truck' };
  }
  return { ok: true, profile: data.profile, ready: data.ready, note: data.note };
}

/* ---------------------------------------------------------------------------
   THE CALLS THE DRIVER'S SCREENS MAKE (5.0H.16, Gates 3 and 5)

   Four endpoints existed with zero callers in either app. An endpoint with a
   passing test is not a workflow, and this project has now made that mistake
   three times — the truck profile, the readiness service, and the correction
   contract. These are the functions the real screens use.
   --------------------------------------------------------------------------- */

async function driverPost(path, payload, timeoutMs = 10000) {
  if (!config.enabled) return { enabled: false };
  if (!config.deviceToken) return { ok: false, error: 'NO_DEVICE_TOKEN' };
  if (!config.fetchImpl) return { ok: false, error: 'NO_FETCH' };

  const controller = (typeof AbortController === 'function') ? new AbortController() : null;
  const endAt = Date.now() + timeoutMs;
  const deadline = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, timeoutMs) : null;
  let res, data = null;
  try {
    try {
      res = await config.fetchImpl(config.baseUrl + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + config.deviceToken,
                   'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {})
      });
    } catch {
      /* Offline is not failure — the caller queues and replays with the same
         write key, which the server treats as one action however many times it
         arrives. */
      return { ok: false, offline: true, error: 'OFFLINE' };
    }
    /* A reply cut off mid-body is the same: the write key makes the replay one action (route-rollover-1). */
    data = await readJsonBy(res, endAt);
    if (data === BODY_TIMEOUT) return { ok: false, offline: true, error: 'OFFLINE' };
  } finally {
    if (deadline) clearTimeout(deadline);
  }
  if (res.status === 401 || res.status === 403) return { ok: false, error: 'DEVICE_NOT_AUTHORIZED' };
  if (!res.ok || !data || data.ok !== true) {
    return { ok: false,
      error: (data && data.error && data.error.code) || 'REQUEST_FAILED',
      message: (data && data.error && data.error.message) || 'That did not save',
      /* WHY IT WAS REFUSED, as the server said it (OS1 review B1). A departure refusal carries
         `reason`, `missing` and `may_leave_anyway`; without them the phone could not tell "the
         checklist has not reached the server yet" from a real refusal, and dropped the tap. */
      details: (data && data.error && typeof data.error === 'object') ? data.error : null,
      reloadRequired: !!(data && (data.reload_required ||
        (data.error && data.error.reload_required))) };
  }
  return { ok: true, data };
}

async function driverGet(path, timeoutMs = 8000) {
  if (!config.enabled) return { enabled: false };
  if (!config.deviceToken) return { ok: false, error: 'NO_DEVICE_TOKEN' };
  if (!config.fetchImpl) return { ok: false, error: 'NO_FETCH' };
  const controller = (typeof AbortController === 'function') ? new AbortController() : null;
  const endAt = Date.now() + timeoutMs;
  const deadline = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, timeoutMs) : null;
  let res, data = null;
  try {
    try {
      res = await config.fetchImpl(config.baseUrl + path, {
        headers: { Authorization: 'Bearer ' + config.deviceToken },
        ...(controller ? { signal: controller.signal } : {})
      });
    } catch {
      return { ok: false, offline: true, error: 'OFFLINE' };
    }
    data = await readJsonBy(res, endAt);
    if (data === BODY_TIMEOUT) return { ok: false, offline: true, error: 'OFFLINE' };
  } finally {
    if (deadline) clearTimeout(deadline);
  }
  if (res.status === 401 || res.status === 403) return { ok: false, error: 'DEVICE_NOT_AUTHORIZED' };
  if (!res.ok || !data || data.ok !== true) {
    return { ok: false, error: (data && data.error && data.error.code) || 'REQUEST_FAILED',
      message: (data && data.error && data.error.message) || 'Could not read that' };
  }
  return { ok: true, data };
}

/* GATE 3: correct the LINES of a mixed order. The write key is the caller's,
   so a queued retry is the same correction rather than a second one. */
export function correctOrderItems({ routeStopId, items, reason, writeKey, expectedRevision }) {
  return driverPost('/api/driver/order-correction', {
    route_stop_id: routeStopId, items, reason,
    write_key: writeKey, expected_revision: expectedRevision
  }, 12000);
}

/* WHICH OF HIS TRUCKS IS COMING ON A DAY (truck-pick-1). Asked only of a driver with two or more; the server says
   whether to ask at all, so a one-truck driver never sees the question. */
/* HIS OWN REFERRALS (review-ref-1): friends he named at the door, how many ordered, how many were delivered. */
export function fetchMyReferrals() {
  return driverGet('/api/driver/referrals');
}
export function fetchDayTruck(date) {
  return driverGet('/api/driver/day-truck?date=' + encodeURIComponent(date));
}
export function chooseDayTruck(payload) {
  return driverPost('/api/driver/day-truck', payload);
}

/* ON TIME (on-time-1): "I'm running late" with the minutes he needs, and the one-tap "why?" after a long drive. */
export function sendOnTime(payload) {
  return driverPost('/api/driver/on-time', payload);
}

/* I'M AT THE BARN (barn-checkin-1): the check-in with the phone's fix, when it has one. */
export function sendBarnCheckin(payload) {
  return driverPost('/api/driver/barn-checkin', payload);
}

/* GATE 5: the same-day readiness checklist and the gate on leaving. */
export function fetchReadiness(date) {
  return driverGet('/api/driver/readiness' + (date ? '?date=' + encodeURIComponent(date) : ''));
}
export function recordReadinessItem(payload) {
  return driverPost('/api/driver/readiness', payload);
}
export function requestDeparture({ routeId, date, writeKey, leavingAnyway = false, clientDepartedAt = null,
  clientLoadStartedAt = null }) {
  return driverPost('/api/driver/readiness',
    { action: 'DEPART', route_id: routeId, date, write_key: writeKey,
      /* Only ever true when a driver has deliberately tapped through the override. The server
         records the departure and keeps the outstanding list; see readiness.js. */
      leaving_anyway: !!leavingAnyway,
      /* The moment of the tap, which may be long before this request finds a bar (OS1). */
      client_departed_at: clientDepartedAt || undefined,
      /* PL-2: when this phone still holds an unsent LOAD_STARTED for load 1, its time. */
      client_load_started_at: clientLoadStartedAt || undefined });
}

/* LC1: WHETHER HE CAN WORK, ANSWERED BY HIM.
 *
 * Deliberately NOT queued through the outbox the way a delivery event is. An outbox event is a
 * record of something that already happened in a driveway, and replaying it later changes nothing
 * about the fact. An availability answer is the opposite: it is an input to a plan that is being
 * worked out now, and a yes that arrives on Saturday morning because the phone was in a dead spot
 * on Thursday is worse than no answer at all — HSF would already have staffed around its absence.
 *
 * So this is online-only and says so. The screen tells him it did not go through and leaves his
 * answer on the screen to send again, rather than promising to deliver it later. */
export function fetchMyAvailability(date) {
  return driverGet('/api/driver/availability' + (date ? '?date=' + encodeURIComponent(date) : ''));
}
export function sendMyAvailability({ date, answer, start, end, endIsHard, note }) {
  return driverPost('/api/driver/availability', {
    date, answer, start: start || null, end: end || null,
    end_is_hard: !!endIsHard, note: note || null
  }, 12000);
}

/* GATE 4: the truckload manifests, and the timing of each load.

   `fetchLoads` is a read of what the server banded at approval — the phone
   never posts a banding, only what happened to it. `recordLoadEvent` carries
   the caller's write key so a barn with no signal can replay the confirmation
   without it becoming two. */
export function fetchLoads(date) {
  return driverGet('/api/driver/load' + (date ? '?date=' + encodeURIComponent(date) : ''));
}
export function recordLoadEvent({ routeId, loadIndex, event, note, writeKey, je = null,
  counted = null, countStartedAt = null, countCompletedAt = null,
  leftBehind = null, cause = null, clientAt = null, woodType = null, position = null }) {
  return driverPost('/api/driver/load', {
    route_id: routeId, load_index: loadIndex, event, note, write_key: writeKey,
    /* barn-checkin-1: where the phone was at the tap ({ lat, lng, accuracy_m, at }), when it knew. The server judges it;
       nothing is ever refused for it. */
    position: position || undefined,
    /* WOOD_LOADED / LOAD_CONFIRMED (wood-at-barn-1): MEXICAN or NORMAL, which wood is on the truck. */
    wood_type: woodType || undefined,
    /* When it happened on the phone (OS1, migration 0079); the server keeps it if plausible. */
    client_created_at: clientAt || undefined,
    /* TRUCK IS FULL (P2R): whose wood is still at the barn, and why. The first
       version queued these on the phone and then dropped them here, so the server
       received a truck-full report it could not measure and re-planned the day at
       the truck's full size. Only an end-to-end test of the real screen found it. */
    left_behind_stop_ids: Array.isArray(leftBehind) && leftBehind.length ? leftBehind : undefined,
    cause: cause || undefined,
    /* LOAD_COUNTED only (5.0H.81F): the barn count and the phone's two times. */
    counted_pieces: counted === null || counted === undefined ? undefined : Number(counted),
    count_started_at: countStartedAt || undefined,
    count_completed_at: countCompletedAt || undefined,
    /* Only EXTRA_WOOD_ABOARD carries a number the server cannot work out for
       itself. Every other load event's size is the planned load, which the
       server reads from the route — a client is not trusted to state it. */
    je: je === null || je === undefined ? undefined : Number(je) });
}

/* THE DAY CLOSE ON THE WIRE (5.0H.66).

   Carries the phone's own close time and its write key, because the close
   happened at the barn and this request may not leave the driveway until
   Sunday. The server treats a replay of the same key as the same close. */
export function postDayClose(payload) {
  return driverPost('/api/driver/day-close', payload);
}

/* GATE 5: WHERE THE TRUCK IS (5.0H.50).

   One door for the whole of location sharing — start, samples, stop, and the
   read that tells a restarted app whether a session is still open. It is a
   single function rather than four because `driver-location.mjs` must not learn
   about device tokens: it knows about positions, this knows about the wire, and
   neither knows about the other's problem.

   The body is flattened onto the result because the location controller reasons
   about the SERVER'S answer — keep sampling, stop, sample this often — and
   should not have to reach through a transport envelope to find it. */
export async function locationRequest(payload, method = 'POST') {
  const res = method === 'GET'
    ? await driverGet('/api/driver/location')
    : await driverPost('/api/driver/location', payload);
  if (res && res.ok) return { ok: true, ...(res.data || {}) };
  return res || { ok: false, error: 'REQUEST_FAILED' };
}

/* ---------- THE STACK PHOTO QUEUE ON THE PHONE (price-photo-1, owner Bray 2026-11-09) ----------

   Here, in the sync adapter, and not a module of its own: every deploy and gate script copies a fixed list of the
   phone's modules, and a module missing from one list would stop the whole shared layer loading. Exported for
   driver-shared.mjs (the browser) and the Node suites.

   "Make it so they can just press a button and it takes that photo... it saves automatically to the app and doesn't
   even need to be sent to us." Until now the after photo lived in one page's memory: a reload, iOS closing the app, or
   no signal at the customer's house and it was gone unless the driver texted it himself. 11 of the 11/7-11/8 stops
   never reached the owner.

   Contract (the same shape as event-queue.mjs, for bytes):
     1. The photo is SAVED on the phone first (IndexedDB: survives a reload, a closed app, a dead spot), then sent.
     2. Each photo carries an id made once, when it was taken. HSF stores one photo per id, so a retry never doubles.
     3. pump() sends what is waiting, oldest first, while there is signal: on capture, when signal comes back, when the
        app comes to the front, and on a timer while anything waits (15 s, 30 s, 1, 2, 5 min, then every 5 min).
     4. HSF has it -> SENT: the bytes are dropped from the phone, the record (id, stop, HSF's photo id) kept 3 days.
     5. HSF can never take it (not a photo, too large, not this driver's stop) -> REFUSED, kept with the reason, so the
        driver is told to text it instead. Nothing is silently thrown away.
     6. Not paired any more -> stop until it is. No signal, a timeout, a 5xx -> wait and try again, forever.

   The store and the upload are injected, so the queue runs in Node tests with a memory store and a fake upload. */

const BACKOFF_MS = [15000, 30000, 60000, 120000, 300000];
const SENT_KEEP_MS = 3 * 24 * 3600 * 1000;

function newPhotoId() {
  if (globalThis.crypto && crypto.randomUUID) return 'sp-' + crypto.randomUUID().replace(/-/g, '');
  return 'sp-' + Date.now().toString(16) + Math.random().toString(16).slice(2, 12);
}

/* A store with the four calls the queue needs. In memory: what Node tests use, and the phone's fallback when the
   browser refuses IndexedDB (then a photo survives only while the app is open, and status says durable: false). */
export function memoryPhotoStore() {
  const m = new Map();
  return {
    durable: false,
    put: async (rec) => { m.set(rec.id, { ...rec }); return true; },
    get: async (id) => (m.has(id) ? { ...m.get(id) } : null),
    all: async () => [...m.values()].map((r) => ({ ...r })),
    delete: async (id) => { m.delete(id); return true; }
  };
}

/* The phone's store: one IndexedDB object store, keyPath id. Bytes are kept as an ArrayBuffer (older iOS Safari would
   not keep a Blob in IndexedDB). Any failure to open falls back to memory, said by `durable`. */
export function idbPhotoStore(name = 'hsf-stack-photos') {
  const idb = (typeof indexedDB !== 'undefined') ? indexedDB : null;
  if (!idb) return memoryPhotoStore();
  let dbp = null;
  const open = () => {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        let req;
        try { req = idb.open(name, 1); } catch (e) { reject(e); return; }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('indexedDB open failed'));
      });
    }
    return dbp;
  };
  const tx = (mode, fn) => open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction('photos', mode);
    const os = t.objectStore('photos');
    const req = fn(os);
    t.oncomplete = () => resolve(req ? req.result : true);
    t.onerror = () => reject(t.error || new Error('indexedDB write failed'));
    t.onabort = () => reject(t.error || new Error('indexedDB write aborted'));
  }));
  const mem = memoryPhotoStore();
  const store = {
    durable: true,
    put: (rec) => tx('readwrite', (os) => os.put(rec)).then(() => true, () => { store.durable = false; return mem.put(rec); }),
    get: (id) => tx('readonly', (os) => os.get(id)).then((r) => r || null, () => mem.get(id)),
    all: () => tx('readonly', (os) => os.getAll()).then((r) => (r || []).concat([]), () => mem.all()),
    delete: (id) => tx('readwrite', (os) => os.delete(id)).then(() => true, () => mem.delete(id))
  };
  return store;
}

export function createStackPhotoQueue(opts = {}) {
  const store = opts.store || memoryPhotoStore();
  const upload = opts.upload;
  const now = opts.now || (() => Date.now());
  const online = opts.online || (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const onChange = opts.onChange || (() => {});
  const onSent = opts.onSent || (() => {});
  const setTimer = opts.setTimer || ((f, ms) => setTimeout(f, ms));
  const clearTimer = opts.clearTimer || ((t) => clearTimeout(t));
  let running = null;
  let again = false;
  let timer = null;
  let stopped = false;          /* not paired: wait for resume() */
  let lastPump = null;

  function schedule(recs) {
    if (timer) { clearTimer(timer); timer = null; }
    const waiting = recs.filter((r) => r.state === 'QUEUED');
    if (!waiting.length || stopped) return;
    const next = Math.min(...waiting.map((r) => Number(r.nextAt) || 0));
    const wait = Math.max(1000, next - now());
    timer = setTimer(() => { timer = null; pump().catch(() => {}); }, Math.min(wait, BACKOFF_MS[BACKOFF_MS.length - 1]));
  }

  /* Save first, then try. Returns the record (without its bytes) once it is safely stored. */
  async function add({ stopId, sharedStopId, data, type, width, height, takenAt, id }) {
    const rec = { id: id || newPhotoId(), stopId: stopId || null, sharedStopId: sharedStopId || null,
      data: data || null, type: type || 'image/jpeg', bytes: data && data.byteLength ? data.byteLength : 0,
      width: width || null, height: height || null, takenAt: takenAt || new Date(now()).toISOString(),
      state: 'QUEUED', tries: 0, nextAt: 0, lastError: null, photoId: null, sentAt: null };
    await store.put(rec);
    onChange();
    pumpSoon();
    const { data: _d, ...meta } = rec;
    return meta;
  }

  function pumpSoon() { setTimer(() => { pump().catch(() => {}); }, 50); }

  async function pumpOnce(force) {
    const recs = (await store.all()).sort((a, b) => String(a.takenAt).localeCompare(String(b.takenAt)));
    let sent = 0, changed = false;
    for (const r of recs) {
      if (r.state !== 'QUEUED' || stopped) continue;
      if (!force && (Number(r.nextAt) || 0) > now()) continue;
      if (!online()) break;
      if (!r.sharedStopId) continue;          /* a stop the phone made itself: nothing to send it to */
      let res;
      try { res = await upload(r); } catch (e) { res = { ok: false, retry: true, code: 'THREW', message: String((e && e.message) || e) }; }
      if (res && res.ok) {
        const done = { ...r, data: null, state: 'SENT', photoId: res.photo_id || null, sentAt: new Date(now()).toISOString(),
          lastError: null, skipped: res.skipped || null };
        await store.put(done);
        sent++; changed = true;
        try { onSent(done); } catch { /* the screen catches up on the next render */ }
      } else if (res && res.unauthorized) {
        stopped = true; changed = true;
        break;
      } else if (res && res.fatal) {
        await store.put({ ...r, state: 'REFUSED', lastError: (res.code || 'REFUSED') + (res.message ? ': ' + res.message : '') });
        changed = true;
      } else {
        const tries = (Number(r.tries) || 0) + 1;
        await store.put({ ...r, tries, nextAt: now() + BACKOFF_MS[Math.min(tries - 1, BACKOFF_MS.length - 1)],
          lastError: (res && res.code) || 'RETRY' });
        changed = true;
        /* No signal after all: leave the rest for the next try instead of failing each of them now. */
        if (res && (res.code === 'NETWORK' || res.code === 'NOT_CONNECTED' || res.code === 'NO_DEVICE_TOKEN')) break;
      }
    }
    /* SENT records older than three days go: HSF has them, the phone does not need to remember. */
    const cutoff = now() - SENT_KEEP_MS;
    for (const r of recs) {
      if (r.state === 'SENT' && r.sentAt && Date.parse(r.sentAt) < cutoff) { await store.delete(r.id); changed = true; }
    }
    if (changed) onChange();
    return { sent };
  }

  /* One pump at a time; a call while one runs asks for one more round after it. */
  async function pump({ force = false } = {}) {
    if (running) { again = true; return running; }
    running = (async () => {
      let total = 0;
      try {
        do { again = false; const r = await pumpOnce(force); total += r.sent; force = false; } while (again);
      } finally {
        lastPump = now();
        const recs = await store.all().catch(() => []);
        running = null;
        schedule(recs);
      }
      return { sent: total };
    })();
    return running;
  }

  /* What one stop's photos are doing, for its page; or every stop's when no id is given. */
  async function status(stopId) {
    const recs = (await store.all()).filter((r) => !stopId || r.stopId === stopId);
    const pick = (st) => recs.filter((r) => r.state === st);
    const refused = pick('REFUSED');
    return {
      durable: store.durable !== false,
      queued: pick('QUEUED').length,
      sent: pick('SENT').length,
      refused: refused.length,
      lastError: refused.length ? refused[refused.length - 1].lastError : (pick('QUEUED').map((r) => r.lastError).filter(Boolean).pop() || null),
      stopped,
      lastPump,
      ids: recs.map((r) => r.id)
    };
  }

  /* The bytes of one photo still on the phone (a thumbnail after a reload), or null. */
  async function bytesOf(id) {
    const r = await store.get(id);
    return r && r.data ? { data: r.data, type: r.type } : null;
  }

  function resume() { stopped = false; pumpSoon(); }

  return { add, pump, status, bytesOf, resume, store };
}
