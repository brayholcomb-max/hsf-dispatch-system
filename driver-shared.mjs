/* HSF Driver 4.7 — the shared-data integration, actually wired.

   This module is the ONLY bridge between the Driver app (a classic script) and
   the shared backend. It:
     1. loads the sync adapter and the offline event queue (both real modules),
     2. enables shared data once this phone has been paired,
     3. checks for an assigned route on open/foreground, and on demand,
     4. mirrors real driver actions into the append-only event queue,
     5. renders its own small UI into the existing screens through afterRender().

   Nothing here interrupts an in-progress stop, and nothing here is required for
   the delivery workflow to work: with no pairing, no signal, or no backend, the
   Driver app behaves exactly as 4.6.1 did. */

import {
  configureSharedData, sharedDataEnabled, checkForAssignedRoute, replaceFinishedDayPlan, heldDayBehind,
  fetchTruckProfile, saveTruckProfile,
  correctOrderItems, fetchReadiness, recordReadinessItem, requestDeparture,
  applyRouteSync, planRouteSync, stopStarted, pruneStaleLocalStops, routeShapeFromRemote, refreshStopNav,
  refreshStopLive, fetchOrderPhoto, uploadStackPhoto, createStackPhotoQueue, idbPhotoStore,
  fetchLoads, recordLoadEvent, postDayClose, locationRequest,
  fetchMyAvailability, sendMyAvailability, fetchDayTruck, chooseDayTruck, sendOnTime, fetchMyReferrals, sendBarnCheckin,
  officeRemovalOnly, movedAwayOf
} from './driver-sync.mjs';
import { createLocationSharing } from './driver-location.mjs';
import { createEventQueue } from './event-queue.mjs';

const TOKEN_KEY = 'hsfDriverDeviceToken_v1';
const DRIVER_KEY = 'hsfDriverIdentity_v1';
const LASTSYNC_KEY = 'hsfLastSyncAt_v1';
const REVOKED_KEY = 'hsfDeviceRevoked_v1';
const STORAGE_KEY = 'hsfStoragePersisted_v1';
const CKPT_KEY = 'hsfCheckpointPending_v1';
/* THE QUEUE OF CORRECTIONS THAT HAVE NOT REACHED THE SERVER.

   It lived only in module memory. The phone told the driver "Saved on this
   phone — it goes up when you have signal", and then a reload, a tab the OS
   killed to reclaim memory, or a service-worker update threw it away with no
   sign that anything had been lost. A promise the app could not keep, on the
   one path built for bad signal. (Codex audit round 3, 5.0H.21.) */
const CORRQ_KEY = 'hsfCorrectionQueue_v1';
/* P2R: the barn-event queue survives a refresh too. It did not — it lived only in
   memory, so a barn with no signal plus a cold open lost every queued load event,
   a TRUCK IS FULL report included. The correction queue beside it was always
   persisted; this was the one that had been missed. */
const LOADQ_KEY = 'hsfLoadEventQueue_v1';
/* OS1 (plan D gap 3.1): LEAVE THE BARN survives no signal. The departure time is the one
   timestamp a shift's pay starts from, and the barn is where there is no signal. It used to
   post directly and, offline, only said "try again", so a driver who drove anyway had no
   recorded departure: the 9/19 defect by another road. Now the tap is written here first,
   with the phone's own time, and replayed on the next sync. The server keeps that time only
   when it is plausible (functions/_lib/client-time.mjs) and still decides work state. */
const DEPQ_KEY = 'hsfDepartureQueue_v1';
const CKPT_SEQ_KEY = 'hsfCheckpointSeq_v1';
const REQ_KEY = 'hsfPairRequest_v1';        // { nonce, request_id, driver_name, at }
/* The last departure/return checklist the server sent, kept so a cold open
   with no signal at the barn still shows the list (5.0H.81 Stage A). */
const READINESS_CACHE_KEY = 'hsfReadinessCache_v1';

const state = {
  pairing: false,
  syncing: false,
  lastResult: null,
  pendingPlan: null,
  recovery: null,
  /* 5.0E name-first pairing */
  roster: null,
  rosterLoading: false,
  /* DP1 (pairing storm): when the name list failed, the earliest the phone asks again, and how
     many failures in a row. See loadRoster(). */
  rosterRetryAt: 0,
  rosterFailures: 0,
  chosenDriverId: '',
  unlistedOpen: false,
  typedName: '',
  nameMatches: [],
  exactMatchId: '',
  addMeAsked: false,
  /* 5.0H.13 Gate 1 — the SERVER truck profile. `truckSync` is what the driver
     is told: SYNCED, PENDING SYNC, BLOCKED or NEEDS OPERATOR REVIEW. */
  truck: null,
  truckReady: false,
  truckNeeds: null,
  truckVocab: null,
  truckLoading: false,
  truckSync: '',
  truckError: '',
  truckDraft: null,
  truckOpen: false,
  /* 5.0H.16 Gate 3: the correction the driver is composing, and the queue that
     survives no signal. */
  correction: null,
  correctionSync: '',
  correctionError: '',
  correctionQueue: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(CORRQ_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch { return []; }
  })(),
  /* truck-pick-1: which of his trucks is coming on the held route's day, as the server last said, and a tap
     made with no signal waiting to go up. */
  dayTruck: null,
  dayTruckLoading: false,
  dayTruckPending: null,
  /* 5.0H.16 Gate 5: the same-day readiness the Operator can actually see. */
  readiness: null,
  readinessLoading: false,
  readinessSync: '',
  /* 5.0H.18 Gate 4: the truckload manifests the server banded, and the queue of
     load timings taken at a barn with no signal. */
  loads: null,
  loadsLoading: false,
  loadsSync: '',
  /* FR1 review: the last finished fetch of the load list, { key, at }, keyed by the route the
     phone held when it asked. It is what stops a failing /api/driver/load being asked every
     five seconds, and what lets a route that just arrived be asked about at once. */
  loadsAttempt: null,
  loadEventQueue: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(LOADQ_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch { return []; }
  })(),
  /* Departures tapped with no signal: { routeId, date, writeKey, leavingAnyway,
     clientDepartedAt, queuedOffline, refused }. */
  departureQueue: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(DEPQ_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch { return []; }
  })(),
  /* P2R: a TRUCK IS FULL report changes today's route. While it is still on this
     phone the driver keeps the last safe route and is told an update is waiting;
     once it has reached the server, a fresh route is pulled straight away. */
  routeUpdate: '',                 // '' | 'WAITING_FOR_CONNECTION' | 'COMING'
  /* Route acceptances the office has not been told about yet (5.0H.59). */
  acceptQueue: [],
  requestState: null,          // PENDING | DENIED | EXPIRED | ERROR
  requestError: '',
  /* Set when the server says this device is no longer authorized. The route
     already on the phone is NOT erased — the driver may be mid-delivery. */
  revoked: (() => { try { return localStorage.getItem(REVOKED_KEY) === '1'; } catch { return false; } })(),
  online: (typeof navigator === 'undefined') ? true : navigator.onLine !== false
};

let queue = null;

function token() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } }
function identity() {
  try { return JSON.parse(localStorage.getItem(DRIVER_KEY) || 'null'); } catch { return null; }
}

/* The device token was revoked, or is otherwise refused. Clear the credential
   so nothing keeps retrying with it, but leave the downloaded route in place:
   the driver may be standing at a customer's house right now. */
function markRevoked(sentToken) {
  if (state.revoked) return;
  /* A REFUSAL ONLY REVOKES THE CREDENTIAL IT REFUSED (release-fb-1, gate f015930 round 2). A request that left with
     no token, or with a token this phone no longer holds, says nothing about the token it holds now: a request in
     flight while the phone was being re-paired came back 401 and marked the NEW pairing "taken off HSF", which
     hid Start today and GO. With nothing stored there is nothing to revoke, and a later pairing must not inherit
     a stale "revoked". */
  const now = token();
  if (!now) return;
  if (sentToken !== undefined && sentToken !== now) return;
  state.revoked = true;
  try {
    localStorage.setItem(REVOKED_KEY, '1');
    localStorage.removeItem(TOKEN_KEY);
  } catch { /* nothing else to do */ }
  configureSharedData({ enabled: false, baseUrl: '', deviceToken: '' });
  const a = app();
  if (a && a.renderIfIdle) a.renderIfIdle();
}

function clearRevoked() {
  state.revoked = false;
  try { localStorage.removeItem(REVOKED_KEY); } catch {}
}

/* Ask the browser to keep this app's storage. Without it, iOS can evict a
   web app's data after a stretch of disuse — which would mean a driver's
   pairing and half-finished route. Best effort: refusal changes nothing. */
async function requestPersistentStorage() {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage) return null;
    let granted = null;
    if (navigator.storage.persisted) granted = await navigator.storage.persisted();
    if (!granted && navigator.storage.persist) granted = await navigator.storage.persist();
    try { localStorage.setItem(STORAGE_KEY, granted ? '1' : '0'); } catch {}
    return granted;
  } catch { return null; }
}

function storagePersisted() {
  try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
}

/* ---------------------------------------------------------------------------
   IS THIS PHONE READY FOR SATURDAY? (5.0H.62, Phase 3)
   ---------------------------------------------------------------------------

   "Offline files are present" was the old answer and it is not the question.
   A phone is field-ready when the business state needed to run the ASSIGNED
   ROUTE is usable locally, cold, with no signal. Files on their own prove the
   app will start; they say nothing about whether Saturday is on it.

   Every component below is checked separately so a failure names its own layer.
   One red light that could mean any of eight things sends somebody to guess.

   IT MUST NOT NEED THE NETWORK. The whole point is that readiness is
   established the evening before, so that at the barn there is nothing left to
   download. Online, the route half is checked against the server; offline, it
   is checked against what the phone already holds, and says so. */

export const READY_REASONS = [
  'NO_SERVICE_WORKER', 'CACHE_INCOMPLETE', 'MIXED_GENERATION',
  'STORAGE_NOT_PERSISTED', 'STORAGE_PROBE_FAILED', 'QUEUE_PROBE_FAILED',
  'QUEUE_CORRUPT', 'NOT_PAIRED', 'REVOKED',
  'NO_ROUTE_ON_SERVER', 'ROUTE_NOT_DOWNLOADED', 'ROUTE_VERSION_STALE',
  'STOP_COUNT_MISMATCH', 'TRUCK_MISMATCH', 'ROUTE_DATE_WRONG',
  'UNSENT_WORK', 'DEAD_EVENTS',
  'GEAR_NOT_CONFIRMED'
];

/* A RISK IS NOT A BREAKAGE (5.0H.71).

   Every reason above used to mean the same thing: NOT_READY. That put a phone
   which can run the whole Saturday cold, with no signal, on Harlan's exception
   list — because Safari answered no to a request for persistent storage.

   Those are two different facts. "This phone cannot execute the day" is an
   emergency the evening before, because at the barn there is no signal left to
   fix it with. "This phone's saved data could be evicted if the phone fills
   up" is a durability risk over weeks, and it does not stop tomorrow: the
   cache is complete, the storage round trip works, the queue writes and reads,
   and the route on it is the route that was sent.

   Declining persistence is also the NORMAL answer on an iPhone, not a fault.
   So a durability reason is still recorded — it is true and somebody may want
   it — but on its own it does not make a phone an exception, because a list
   that cries wolf about the normal case is a list nobody reads. */
export const DURABILITY_REASONS = ['STORAGE_NOT_PERSISTED', 'GEAR_NOT_CONFIRMED'];

/* A write/read/delete round trip on the storage the app actually uses. A phone
   in a private-mode-like state accepts writes and keeps nothing, which no
   try/catch would ever notice. */
function storageProbe() {
  const k = 'hsf_probe_v1';
  const v = 'p' + Date.now();
  try {
    localStorage.setItem(k, v);
    const back = localStorage.getItem(k);
    localStorage.removeItem(k);
    return back === v;
  } catch { return false; }
}

/* THE PERSISTENCE REQUEST NOW REACHES PHONES THAT WERE ALREADY PAIRED.

   `requestPersistentStorage()` was called in exactly one place: the moment a
   NEW pairing was approved. Every phone paired before that change — which is
   all of them — never asked the browser for persistent storage and never had
   the flag written, so `storagePersisted()` answered false for ever, from a
   `localStorage` value that had simply never been set. Asking again is free and
   idempotent, so readiness asks the platform rather than reading the souvenir. */
async function storageState() {
  let persisted = null;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage) {
      if (navigator.storage.persisted) persisted = await navigator.storage.persisted();
      if (!persisted && navigator.storage.persist) {
        persisted = await navigator.storage.persist();
      }
      try { localStorage.setItem(STORAGE_KEY, persisted ? '1' : '0'); } catch { /* fine */ }
    }
  } catch { persisted = null; }
  return { persisted, probe: storageProbe() };
}

/* Does the cache hold every critical file of the generation this phone boots?

   FR1 (2026-09-25). This used to open `self.HSF_CACHE` (the generation THIS
   DOCUMENT was loaded from) and call the phone MIXED whenever more than one
   Driver cache existed. Both halves were wrong on Conrad's iPhone:
     - `caches.open` CREATES a missing cache, so an out-of-date tab asking about
       its own retired generation brought it back, and
     - the leftover it brought back then made the CURRENT app, complete and
       controlling, report MIXED_GENERATION for good.
   The answer now comes from `self.HSF_offlineGeneration` (precache-manifest.js),
   which asks the controlling worker and never creates a cache. A leftover old
   generation is counted, not blamed; an out-of-date tab is `page_stale`, which
   is a fact about the tab and not a reason the phone cannot run the day. */
async function cacheState() {
  const out = { controlling: false, complete: false, mixed: false, generation: null, missing: [],
    page_generation: null, page_stale: false, obsolete: 0 };
  try {
    out.page_generation = (typeof self !== 'undefined' && self.HSF_CACHE) || null;
    out.generation = out.page_generation;
    if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
      out.controlling = !!navigator.serviceWorker.controller;
    }
    if (typeof caches === 'undefined' || !out.generation) return out;

    if (typeof self !== 'undefined' && typeof self.HSF_offlineGeneration === 'function') {
      const g = await self.HSF_offlineGeneration();
      out.controlling = !!g.controlling;
      out.generation = g.generation || out.generation;
      out.missing = (g.missing || []).map((m) => (m && (m.label || m.url)) || String(m));
      out.complete = !!g.complete;
      out.page_stale = !!g.page_stale;
      out.obsolete = (g.obsolete || []).length;
      /* Kept for the receipt's shape: true now means only "this open document
         is older than the app the phone boots". It is never a reason code. */
      out.mixed = out.page_stale;
      return out;
    }

    /* A manifest without the helper cannot happen in one generation, but if it
       ever did: read-only, and never open a cache that does not exist. */
    if (!(await caches.has(out.generation))) {
      out.missing = ((self.HSF_CRITICAL) || []).map((i) => i.label || i.url);
      return out;
    }
    const cache = await caches.open(out.generation);
    const list = (typeof self !== 'undefined' && self.HSF_CRITICAL) || [];
    for (const item of list) {
      let hit = await cache.match(item.url, { ignoreSearch: true });
      if (!hit && (item.url === './' || item.url === './index.html')) {
        hit = await cache.match(item.url === './' ? './index.html' : './', { ignoreSearch: true });
      }
      if (!hit) out.missing.push(item.label || item.url);
    }
    out.complete = out.missing.length === 0;
  } catch { /* leave the honest defaults */ }
  return out;
}

/* THE WHOLE ANSWER. `opts.date` is the business date being asked about; when
   omitted the phone asks about the route it currently holds. */
export async function phoneReadiness(opts = {}) {
  const reasons = [];
  const push = (r) => { if (reasons.indexOf(r) === -1) reasons.push(r); };

  /* ---- identity ---- */
  const tok = token();
  const driver = identity();
  const identityOk = !!tok && !!driver && !state.revoked;
  if (!tok || !driver) push('NOT_PAIRED');
  else if (state.revoked) push('REVOKED');

  /* ---- code and shell ---- */
  const cache = await cacheState();
  if (!cache.controlling) push('NO_SERVICE_WORKER');
  if (!cache.complete) push('CACHE_INCOMPLETE');
  /* MIXED_GENERATION IS NO LONGER RAISED BY THIS BUILD (FR1). A second Driver
     cache is a leftover the worker deletes, and an out-of-date open tab does
     not stop the app the phone boots. Neither answers "can this phone run the
     route with no signal", so neither may say NOT READY. The code stays in
     READY_REASONS because older builds in the field still send it. */

  /* ---- storage ---- */
  const store = await storageState();
  if (store.persisted === false) push('STORAGE_NOT_PERSISTED');
  if (!store.probe) push('STORAGE_PROBE_FAILED');
  const qProbe = queue ? queue.probe() : false;
  if (!qProbe) push('QUEUE_PROBE_FAILED');

  /* ---- the outbox ---- */
  let unsent = 0, dead = 0, corrupt = false;
  try {
    unsent = queue ? queue.pending().length : 0;
    dead = queue ? queue.dead().length : 0;
    corrupt = !!(queue && queue.corruptRaw());
  } catch { corrupt = true; }
  if (corrupt) push('QUEUE_CORRUPT');
  if (dead > 0) push('DEAD_EVENTS');
  /* Unsent work is a fact to report, not by itself a reason a phone cannot
     work: the queue existing and retrying is the design. It becomes a reason
     only when the phone also cannot write, which the probes above catch. */

  /* ---- the route ---- */
  /* THE ROUTE THE PHONE ACTUALLY HOLDS. It lives in the Driver app's shift as
     `sharedRoute`, not in this module — the app is the working copy and this is
     the reporting layer, and reading a second copy would be a second truth. */
  let localRoute = null, localStops = null;
  try {
    const a = app();
    localRoute = a && a.routeShape ? a.routeShape() : null;
    const sh = a && a.getShift ? a.getShift() : null;
    localStops = sh && Array.isArray(sh.stops) ? sh.stops.length : null;
  } catch { /* the app may not be up yet, which is itself not a failure */ }
  const localId = (localRoute && (localRoute.route_id || localRoute.routeId)) || null;
  const lv = localRoute ? Number(localRoute.version) : NaN;
  const localVersion = Number.isFinite(lv) ? lv : null;
  const localDate = (localRoute && (localRoute.route_date || localRoute.routeDate)) || null;

  let serverId = null, serverVersion = null, serverStops = null, truckMatches = null;
  /* What the server said about a route for this driver: ROUTE, DRAFT (being
     planned, not sent), NONE, or UNKNOWN (could not ask). */
  let serverKnown = 'UNKNOWN';
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;

  if (identityOk && online) {
    try {
      const res = await timedFetch('/api/driver/route/current' +
        (opts.date ? '?date=' + encodeURIComponent(opts.date) : ''), {
        headers: { Authorization: 'Bearer ' + tok }
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (res && res.status === 404) {
        serverKnown = (data && data.error && data.error.draft_pending) ? 'DRAFT' : 'NONE';
      } else if (res && !res.ok) serverKnown = 'UNKNOWN';
      const r = res && res.ok && data ? (data.route || null) : null;
      if (r) {
        serverKnown = 'ROUTE';
        serverId = r.route_id || r.id || null;
        serverVersion = Number(r.version);
        /* The server puts `stops` beside `route`, not inside it (5.0H.79
           Phase 0 finding); read both so the count comparison can fire. */
        serverStops = Array.isArray(data.stops) ? data.stops.length
          : (Array.isArray(r.stops) ? r.stops.length : null);
        const lt = (localRoute && (localRoute.approved_truck_id || localRoute.approvedTruckId)) || null;
        truckMatches = (!r.approved_truck_id || !lt) ? null : (r.approved_truck_id === lt);
      }
    } catch { /* offline mid-check is not a failure; the local half still counts */ }
  }

  /* A driver with no route assigned is not un-ready — he is not working. Only
     a driver who HAS a route is judged on whether he holds it. */
  const expectsRoute = !!serverId || !!localId;
  if (expectsRoute) {
    if (online && !serverId && !localId) push('NO_ROUTE_ON_SERVER');
    if (serverId && !localId) push('ROUTE_NOT_DOWNLOADED');
    if (serverId && localId && serverId !== localId) push('ROUTE_NOT_DOWNLOADED');
    if (serverId && localId && serverId === localId &&
        Number.isFinite(serverVersion) && Number.isFinite(localVersion) &&
        serverVersion > localVersion) push('ROUTE_VERSION_STALE');
    if (serverStops !== null && localStops !== null && serverStops !== localStops) {
      push('STOP_COUNT_MISMATCH');
    }
    if (truckMatches === false) push('TRUCK_MISMATCH');
    if (opts.date && localDate && String(localDate) !== String(opts.date)) push('ROUTE_DATE_WRONG');
  }

  /* ---- what the driver brings (owner 2026-10-14) ----
     Whether the driver ticked his own wheelbarrow, strap and blower or broom for this date. It
     rides on the receipt (reason_codes, so no new column) beside the verdict and never decides
     it: the Driver's own READY FOR TOMORROW screen is where an unticked gear block stops
     YOU'RE READY, and the Operator reads this to know whether the driver said so. */
  try {
    const a = app();
    if (a && typeof a.gearConfirmed === 'function' && !a.gearConfirmed(opts.date || localDate || undefined)) {
      push('GEAR_NOT_CONFIRMED');
    }
  } catch { /* the app may not be up yet */ }

  /* ---- the verdict ----
     UNKNOWN is reserved for a phone that cannot even examine itself. Anything
     it CAN see and does not like is NOT_READY, which is actionable. */
  const canSelfExamine = store.probe || cache.complete || identityOk;
  /* Only a reason that stops the day decides the verdict. The durability ones
     ride along in reason_codes so nothing is hidden. */
  const blocking = reasons.filter((r) => DURABILITY_REASONS.indexOf(r) === -1);
  const verdict = !canSelfExamine ? 'UNKNOWN' : (blocking.length ? 'NOT_READY' : 'READY');

  /* ROUTE TRUTH IS ITS OWN FACT (5.0H.81 Stage A).

     `verdict` answers "can this phone run a route": app cached, storage kept,
     identity intact. On 2026-09-12 both of the driver's phones answered READY
     all morning while no route existed anywhere, and CHECK MY APP said "your
     route ... saved on it". Whether THIS phone holds a route for the day is a
     separate question with its own answer, carried beside the verdict so a
     screen can never say ready-for-tomorrow without a route, and TODAY can
     tell "phone fine, route missing" from "phone broken". */
  const routeReady = !!localId && (!opts.date || !localDate || String(localDate) === String(opts.date));

  return {
    verdict,
    route_ready: routeReady,
    route_on_server: serverKnown,
    reason_codes: reasons,
    blocking_reasons: blocking,
    for_date: opts.date || localDate || null,
    app_build: (typeof self !== 'undefined' && self.HSF_APP_BUILD) || null,
    cache_generation: cache.generation,
    sw_controlling: cache.controlling,
    cache_complete: cache.complete,
    cache_missing: cache.missing,
    mixed_generation: cache.mixed,
    /* FR1: which generation this open document came from, whether it is older
       than the one the phone boots, and how many retired caches are lying
       around. Facts for the screen and the receipt; none of them a verdict. */
    page_generation: cache.page_generation,
    page_stale: cache.page_stale,
    obsolete_caches: cache.obsolete,
    storage_persisted: store.persisted,
    storage_probe: store.probe,
    queue_probe: qProbe,
    queue_corrupt: corrupt,
    identity_ok: identityOk,
    online,
    route_id: serverId,
    route_version: Number.isFinite(serverVersion) ? serverVersion : null,
    local_route_id: localId,
    local_route_version: Number.isFinite(localVersion) ? localVersion : null,
    stop_count_server: serverStops,
    stop_count_local: localStops,
    truck_matches: truckMatches,
    unsent_events: unsent,
    dead_events: dead
  };
}

/* Send the receipt. Non-PII by construction: only the fields below are sent,
   and the server drops anything else. Silent and best-effort — a phone that
   cannot report its readiness is still a phone that can deliver firewood. */
/* ---------------------------------------------------------------------------
   LATE CLOSEOUT (5.0H.62, Phase 4)
   ---------------------------------------------------------------------------
   Deliberately NOT on the event queue. The queue is for facts a driver produced
   while working, replayed until the server takes them. A late closeout is a
   conversation: he answers, the server accepts or refuses, and he sees which.
   Queuing it would mean telling him it was recorded before anybody knew. */
async function getUnresolved() {
  const t = token();
  if (!t) return [];
  const res = await timedFetch('/api/driver/late-closeout', {
    headers: { Authorization: 'Bearer ' + t }
  });
  if (!res || !res.ok) return [];
  const data = await res.json().catch(() => null);
  return (data && data.unresolved) || [];
}

async function recordLateCloseout(body) {
  const t = token();
  if (!t) return { error: 'NOT_PAIRED' };
  const res = await timedFetch('/api/driver/late-closeout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
    body: JSON.stringify(body || {})
  });
  const data = await res.json().catch(() => null);
  if (!res || !res.ok) return { error: (data && data.error && data.error.message) || 'FAILED' };
  return data;
}

export async function reportReadiness(opts = {}) {
  const tok = token();
  if (!tok) return null;
  let r;
  try { r = await phoneReadiness(opts); } catch { return null; }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return r;
  /* What the phone is allowed to do with location rides with every check (release-c location). */
  let loc = null;
  try { loc = await location.checkPermission({ send: false }); } catch { loc = null; }
  try {
    await timedFetch('/api/driver/phone-ready', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
      body: JSON.stringify({
        for_date: r.for_date, app_build: r.app_build,
        cache_generation: r.cache_generation, verdict: r.verdict,
        reason_codes: r.reason_codes,
        /* FR1: sent for the server to use once it accepts them (it drops
           unknown fields today). `page_stale` is how the Operator side can
           tell an old second tab from the app the driver actually uses. */
        page_generation: r.page_generation, page_stale: r.page_stale,
        obsolete_caches: r.obsolete_caches,
        sw_controlling: r.sw_controlling, cache_complete: r.cache_complete,
        storage_persisted: r.storage_persisted, storage_probe: r.storage_probe,
        queue_probe: r.queue_probe, queue_corrupt: r.queue_corrupt,
        identity_ok: r.identity_ok,
        route_ready: r.route_ready, route_on_server: r.route_on_server,
        route_id: r.route_id, route_version: r.route_version,
        local_route_id: r.local_route_id, local_route_version: r.local_route_version,
        stop_count_server: r.stop_count_server, stop_count_local: r.stop_count_local,
        truck_matches: r.truck_matches,
        unsent_events: r.unsent_events, dead_events: r.dead_events,
        location: loc || undefined
      })
    });
  } catch { /* the local verdict is still useful */ }
  return r;
}

/* THE STACK PHOTO SAVES ITSELF (price-photo-1, owner 2026-11-09). One queue per page: the photo is kept in IndexedDB
   the moment it is taken and sent to HSF on its own (driver-sync.mjs createStackPhotoQueue), on capture, on every flush (signal back, the
   app in front) and on its own timer while anything waits. `stackState` is the latest answer per stop, kept here so a
   screen can draw it without waiting; a change re-renders when the driver is not typing. */
let stackQueue = null;
const stackState = { byStop: {}, durable: true, at: 0 };
function stackPhotos() {
  if (stackQueue) return stackQueue;
  stackQueue = createStackPhotoQueue({
    store: idbPhotoStore(),
    upload: (rec) => uploadStackPhoto(rec),
    onChange: () => { refreshStackState().catch(() => {}); },
    onSent: (rec) => { const a = app(); if (a && a.stackPhotoSent) { try { a.stackPhotoSent(rec); } catch { /* next render */ } } }
  });
  return stackQueue;
}
async function refreshStackState() {
  const q = stackPhotos();
  const recs = await q.store.all().catch(() => []);
  const by = {};
  for (const r of recs) {
    if (!r.stopId) continue;
    const b = by[r.stopId] || (by[r.stopId] = { queued: 0, sent: 0, refused: 0, lastError: null, lastId: null, sentIds: [] });
    if (r.state === 'QUEUED') { b.queued++; if (r.lastError) b.lastError = r.lastError; }
    else if (r.state === 'SENT') { b.sent++; b.sentIds.push(r.id); }
    else if (r.state === 'REFUSED') { b.refused++; b.lastError = r.lastError; }
    b.lastId = r.id;
  }
  stackState.byStop = by; stackState.durable = q.store.durable !== false; stackState.at = Date.now();
  const a = app();
  /* A photo HSF already has whose stop never heard (the page reloaded between HSF's answer and the stop): told now.
     The app's stackPhotoSent writes only the first time. */
  if (a && a.stackPhotoSent) {
    for (const r of recs) { if (r.state === 'SENT' && r.stopId) { try { a.stackPhotoSent(r); } catch { /* next refresh */ } } }
  }
  if (a && a.renderIfIdle) a.renderIfIdle();
  return stackState;
}
function pumpStackPhotos() {
  if (!sharedDataEnabled()) return Promise.resolve({ sent: 0 });
  return stackPhotos().pump().catch(() => ({ sent: 0 }));
}

/* Shared data turns on when — and only when — this phone has been paired. */
function boot() {
  const t = token();
  configureSharedData({ enabled: !!t, baseUrl: '', deviceToken: t });
  queue = createEventQueue({ baseUrl: '', deviceToken: t });
  /* price-photo-1: a photo taken before a reload (or before signal) is still waiting: read where it is, send it. */
  if (t && typeof setTimeout === 'function') {
    setTimeout(() => { const q = stackPhotos(); q.resume(); refreshStackState().catch(() => {}); }, 800);
  }
  /* ASK FOR PERSISTENT STORAGE ON EVERY PAIRED BOOT, NOT ONLY AT PAIRING.

     This used to run in exactly one place: the moment a NEW pairing was
     approved. Every phone paired before that change therefore never asked the
     browser to keep its data, and `storagePersisted()` answered false for ever
     from a flag that had simply never been written. The request is free and
     idempotent, so a paired phone asks each time it starts. */
  if (t) { requestPersistentStorage().catch(() => { /* best effort */ }); }
  /* Alerts: what this phone can do, and a quiet repair if it already said yes (driver-push-1). After the first
     paint, so it never slows a cold start at the barn. */
  if (typeof setTimeout === 'function') setTimeout(() => { alertsRefresh().catch(() => {}); }, t ? 1200 : 0);
  return !!t;
}

/* 5.0F — every network call this module makes is bounded.

   Nothing here is required to deliver firewood, so nothing here is allowed to
   sit and wait. Without a deadline a stalled connection — Wi-Fi that is
   associated but not actually passing traffic, which is exactly what a barn or
   a rural driveway produces — leaves a request pending forever, and anything
   waiting on it never finishes. Timeouts are the difference between "no signal,
   carry on" and an app that appears to hang. */
const NET_TIMEOUT_MS = 8000;

/* THE BODY IS INSIDE THE DEADLINE (route-rollover-1, 2026-11-23). The timer used to be cleared as soon as the headers
   arrived, so every caller's `await res.json()` had no limit: a barn-edge connection that delivers headers and then
   stalls left the caller waiting for ever. The abort timer now runs until the body has been read (or the deadline
   passes), and json()/text() on the returned response are raced against the rest of the same deadline, rejecting
   with TIMEOUT, which every caller already treats as no signal. */
function bindBodyDeadline(res, endAt, done) {
  try {
    ['json', 'text', 'blob', 'arrayBuffer'].forEach((m) => {
      const orig = res && typeof res[m] === 'function' ? res[m] : null;
      if (!orig) return;
      res[m] = function () {
        let t = null;
        const left = Math.max(0, endAt - Date.now());
        return Promise.race([
          Promise.resolve().then(() => orig.call(res)),
          new Promise((_, reject) => { t = setTimeout(() => reject(new Error('TIMEOUT')), left + 250); })
        ]).finally(() => { if (t) clearTimeout(t); done(); });
      };
    });
  } catch { done(); }
  return res;
}

function timedFetch(url, options = {}, ms = NET_TIMEOUT_MS) {
  const opts = { ...options };
  const endAt = Date.now() + ms;
  let timer = null;
  try {
    if (typeof AbortController === 'function') {
      const ac = new AbortController();
      opts.signal = ac.signal;
      timer = setTimeout(() => { try { ac.abort(); } catch { /* already done */ } }, ms);
    }
  } catch { /* no AbortController: the race below still bounds it */ }
  const done = () => { if (timer) { clearTimeout(timer); timer = null; } };

  const network = fetch(url, opts);
  let dl = null;
  const deadline = new Promise((_, reject) => {
    dl = setTimeout(() => reject(new Error('TIMEOUT')), ms + 250);
  });

  return Promise.race([network, deadline]).then(
    (res) => { if (dl) clearTimeout(dl); return bindBodyDeadline(res, endAt, done); },
    (err) => { if (dl) clearTimeout(dl); done(); throw err; });
}

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const app = () => (typeof window !== 'undefined' ? window.HSFApp : null);
function toast(msg) { const a = app(); if (a && a.toast) a.toast(msg); }

/* ---------------------------------------------------------------------------
   CONNECTING: the driver chooses their own name and the phone ASKS.
   An Operator approves that exact request on TODAY; until then the phone has
   no token and sees nothing (security-1, owner 2026-11-29).
   ---------------------------------------------------------------------------
   pair(code) was deleted in 5.0H.14 along with /api/driver/pair. From 5.0H.58
   to security-1 the server wrote the row already APPROVED by AUTO_PAIR; it is
   PENDING again, and this phone polls until the Operator answers.
   --------------------------------------------------------------------------- */


function unpair() {
  /* THIS PHONE'S ALERTS BELONG TO THE DRIVER WHO TURNED THEM ON (driver-push-1). Switching driver tells HSF to stop
     sending him alerts here (best effort, with his token while it still exists); the next driver who pairs gets them
     the next time the app checks, without a tap, because the permission and the subscription are the phone's. */
  try {
    const oldTok = token(), ep = savedEndpoint();
    if (oldTok && ep) {
      timedFetch('/api/driver/push-subscription?endpoint=' + encodeURIComponent(ep),
        { method: 'DELETE', headers: { Authorization: 'Bearer ' + oldTok } }).catch(() => {});
    }
  } catch { /* never block a switch on this */ }
  saveEndpoint('');
  alerts.verified = false;
  try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(DRIVER_KEY); } catch {}
  /* His customers' photos go with him (order-photos-1): the next driver on this phone never sees them. */
  try {
    for (const u of photoObjectUrls.values()) { try { URL.revokeObjectURL(u); } catch {} }
    photoObjectUrls.clear();
    photoState.expected = 0; photoState.saved = 0; photoState.missing = [];
    if (typeof caches !== 'undefined' && caches.delete) caches.delete(PHOTO_CACHE).catch(() => {});
  } catch { /* never block a switch on this */ }
  /* THE QUEUE BELONGS TO THE DRIVER WHO MADE IT.

     Corrections waiting to go up are that driver's work against that driver's
     stops. Leaving them behind meant the next person paired to this phone
     flushed somebody else's corrections under their own token — refused by the
     server, but attempted, and reported to the wrong person as failed work.
     (Codex audit round 5, 5.0H.21.) */
  try {
    localStorage.removeItem(CORRQ_KEY); localStorage.removeItem(LOADQ_KEY);
    localStorage.removeItem(DEPQ_KEY);
  } catch {}
  state.correctionQueue = [];
  state.loadEventQueue = [];
  state.departureQueue = [];
  state.routeUpdate = '';
  state.correction = null;
  state.correctionSync = '';
  state.correctionError = '';
  clearRevoked();
  boot();
}

/* ---------------------------------------------------------------------------
   ROUTE SYNC
   --------------------------------------------------------------------------- */

/* A shift is "in progress" when any stop has been started. An automatic sync
   never disturbs that; it only reports that an update is available. */
function anyStopStarted(shift) {
  return (shift.stops || []).some((s) => stopStarted(s));
}

/* ---------------------------------------------------------------------------
   THE TRUCK, FROM THE SERVER (5.0H.13, Gate 1)
   --------------------------------------------------------------------------- */
/* A GENERATION COUNTER, NOT JUST A BUSY FLAG (5.0H.13, Codex finding).

   `truckLoading` stopped two GETs overlapping and nothing else. A GET issued
   before a save could still land AFTER the save's response and overwrite the
   newly-saved profile with the older one — the driver would watch their own
   entry revert. Every write bumps the generation; a response from an older
   generation is read and discarded. */
let truckGen = 0;

async function loadTruck() {
  if (!sharedDataEnabled() || state.truckLoading) return;
  state.truckLoading = true;
  const gen = ++truckGen;
  const res = await fetchTruckProfile();
  state.truckLoading = false;
  if (gen !== truckGen) return;      /* superseded — a newer write already won */
  if (res.ok) {
    state.truck = res.profile;
    state.truckReady = !!res.ready;
    state.truckNeeds = res.needs || null;
    state.truckVocab = res.vocabulary || null;
    state.truckError = '';
    state.truckSync = 'SYNCED';
  } else if (res.offline) {
    state.truckSync = 'PENDING SYNC';
    /* Same storm as the name list (DP1): Settings re-renders on the failure and would ask again
       at once. It waits 30 s, or for the online event. */
  } else if (res.error === 'DEVICE_NOT_AUTHORIZED') {
    state.truckSync = 'BLOCKED';
    state.truckError = 'This phone is no longer authorized.';
  } else {
    state.truckSync = 'BLOCKED';
    state.truckError = res.message || 'Could not read your truck.';
  }
  if (!res.ok) state.truckTriedAt = Date.now();
  const a = app();
  if (a) a.renderIfIdle();
}

async function saveTruck(payload) {
  /* Claim the newest generation BEFORE the request goes out, so any GET
     already in flight is superseded whatever order the responses arrive in. */
  const gen = ++truckGen;
  state.truckSync = 'SAVING';
  const a = app();
  if (a) a.renderIfIdle();

  /* One key per attempt, kept on the draft, so a retry after a dropped
     connection updates the same row instead of racing itself. */
  const draft = state.truckDraft || {};
  if (!draft.write_key) {
    draft.write_key = 'twk_' + Date.now().toString(36) + '_' +
      Math.random().toString(36).slice(2, 8);
  }
  state.truckDraft = draft;

  const res = await saveTruckProfile({ ...payload, write_key: draft.write_key });
  if (gen !== truckGen) return res;  /* a newer save superseded this one */
  if (res.ok) {
    state.truck = res.profile;
    state.truckReady = !!res.ready;
    state.truckDraft = null;
    state.truckOpen = false;
    state.truckSync = 'SYNCED';
    state.truckError = '';
    toast(res.ready ? 'Truck saved' : 'Saved — capacity still unknown');
  } else if (res.offline) {
    /* The draft survives. It is labelled PENDING SYNC and is never presented
       as something the Operator can plan with. */
    state.truckDraft = { ...draft, ...payload };
    state.truckSync = 'PENDING SYNC';
    toast('Saved on this phone — it will go up when you have signal');
  } else if (res.error === 'DEVICE_NOT_AUTHORIZED') {
    state.truckSync = 'BLOCKED';
    state.truckError = 'This phone is no longer authorized.';
  } else {
    /* A validation refusal is the sentence the driver needs to read, not a
       generic failure — "an estimate needs a number and a note" is guidance. */
    state.truckDraft = { ...draft, ...payload };
    state.truckSync = 'NEEDS OPERATOR REVIEW';
    state.truckError = res.message || 'Could not save your truck.';
  }
  if (a) a.renderIfIdle();
  return res;
}

/* Retried by the ordinary sync, so a truck entered in a dead spot reaches the
   Operator on the drive back without the driver doing anything. */
function openTruck() {
  state.truckOpen = true;
  state.truckError = '';
  if (!state.truck && !state.truckLoading) loadTruck();
}
function closeTruck() { state.truckOpen = false; state.truckError = ''; }

async function flushTruckDraft() {
  if (!state.truckDraft || !sharedDataEnabled()) return;
  if (state.truckSync !== 'PENDING SYNC') return;
  await saveTruck(state.truckDraft);
}

/* ---------------------------------------------------------------------------
   WHICH TRUCK HE IS BRINGING (truck-pick-1, owner 2026-10-21)

   The server's answer is the only answer: whether to ask (two or more trucks), the options, and the choice. A copy
   is kept on the phone per day so the card still says "Truck: ..." with no signal at the barn, and a tap made with
   no signal is kept and sent on the next sync, the same way every other barn tap is. Practice never calls out.
   --------------------------------------------------------------------------- */
const DAY_TRUCK_KEY = 'hsfDayTruck_v1';
const DAY_TRUCK_PENDING_KEY = 'hsfDayTruckPending_v1';
try { state.dayTruckPending = JSON.parse(localStorage.getItem(DAY_TRUCK_PENDING_KEY) || 'null'); } catch { state.dayTruckPending = null; }

function saveDayTruckPending() {
  try {
    if (state.dayTruckPending) localStorage.setItem(DAY_TRUCK_PENDING_KEY, JSON.stringify(state.dayTruckPending));
    else localStorage.removeItem(DAY_TRUCK_PENDING_KEY);
  } catch { /* the in-memory copy still goes up this session */ }
}
function keepDayTruck(data) {
  state.dayTruck = data;
  try { localStorage.setItem(DAY_TRUCK_KEY, JSON.stringify({ driver: (identity() || {}).id || null, data })); } catch { /* best effort */ }
}
function dayTruckState(date) {
  if (!date) return null;
  if (state.dayTruck && state.dayTruck.date === date) return state.dayTruck;
  try {
    const kept = JSON.parse(localStorage.getItem(DAY_TRUCK_KEY) || 'null');
    if (kept && kept.data && kept.data.date === date && kept.driver === ((identity() || {}).id || null)) return kept.data;
  } catch { /* an unreadable copy is no copy */ }
  return null;
}
async function loadDayTruck(date) {
  if (!date || !sharedDataEnabled() || isPracticeMode() || state.dayTruckLoading === date) return;
  state.dayTruckLoading = date;
  const res = await fetchDayTruck(date);
  if (state.dayTruckLoading === date) state.dayTruckLoading = false;
  if (res.ok && res.data) {
    /* A tap still waiting to go up wins on this phone until the server has it. */
    const p = state.dayTruckPending;
    keepDayTruck(p && p.date === date ? withPending(res.data, p) : res.data);
  }
  const a = app();
  if (a) a.renderIfIdle();
}
function withPending(data, p) {
  const t = p.truck_id && (data.trucks || []).find((x) => x.truck_id === p.truck_id);
  if (!t) return data;
  return { ...data, state: 'CHOSEN', chosen: { ...t, chosen_by: 'DRIVER_CHOSE', pending: true } };
}
/* One tap: one of his trucks (truck_id), or one he is adding (new_truck). */
async function pickDayTruck(date, choice) {
  if (!date || !choice) return { ok: false };
  if (isPracticeMode()) return { ok: true, practice: true };
  const payload = { date, ...choice };
  const before = dayTruckState(date);
  if (before && choice.truck_id) keepDayTruck(withPending(before, payload));
  const a = app();
  if (a) a.renderIfIdle();
  const res = await chooseDayTruck(payload);
  if (res.ok && res.data) {
    if (state.dayTruckPending && state.dayTruckPending.date === date) { state.dayTruckPending = null; saveDayTruckPending(); }
    keepDayTruck(res.data);
    toast(res.data.says || 'Saved');
  } else if (res.offline) {
    state.dayTruckPending = { ...payload, driver: (identity() || {}).id || null };
    saveDayTruckPending();
    toast('Saved on this phone. It goes to HSF when you have signal.');
  } else {
    /* A refusal is a sentence for the driver (not his truck, a day that is over, the wood question once he has
       left the barn). The card goes back to what the server last said. */
    if (before) keepDayTruck(before);
    toast((res.message || 'That did not save') + (res.details && res.details.needs_wood_answer ? ' Call the owner.' : ''));
  }
  if (a) a.renderIfIdle();
  return res;
}
async function flushDayTruck() {
  const p = state.dayTruckPending;
  if (!p || !sharedDataEnabled() || isPracticeMode()) return;
  /* A tap made by the driver who was on this phone is never sent as somebody else's. */
  if (p.driver !== ((identity() || {}).id || null)) { state.dayTruckPending = null; saveDayTruckPending(); return; }
  const { driver, ...payload } = p;
  const res = await chooseDayTruck(payload);
  if (res.ok && res.data) {
    state.dayTruckPending = null;
    saveDayTruckPending();
    keepDayTruck(res.data);
  } else if (!res.offline) {
    /* Refused for good (not his truck any more, the day is over): dropped, and the card asks again. */
    state.dayTruckPending = null;
    saveDayTruckPending();
    loadDayTruck(p.date);
  }
}

/* ---------------------------------------------------------------------------
   ON TIME (on-time-1, owner 2026-11-06)

   "I'm running late" (the minutes he needs) and the one-tap "why?" after a long drive. Kept on the phone first, so Home
   says "You told HSF: about 2:40 PM" with no signal, and sent now or on the next sync with the same write key (the server
   keeps one row per key). Practice never sends; a tap made by another driver on this phone is never sent as his.
   --------------------------------------------------------------------------- */
const ON_TIME_KEY = 'hsfOnTime_v1';
function onTimeStore() {
  try { const v = JSON.parse(localStorage.getItem(ON_TIME_KEY) || 'null'); return v && typeof v === 'object' ? v : { late: {}, outbox: [] }; }
  catch { return { late: {}, outbox: [] }; }
}
function saveOnTime(v) { try { localStorage.setItem(ON_TIME_KEY, JSON.stringify(v)); } catch { /* the tap still goes up this session */ } }
function lateReportFor(date) {
  const me = (identity() || {}).id || null;
  const r = date ? (onTimeStore().late || {})[date] : null;
  return r && r.driver === me ? r : null;
}
async function sendOnTimeNow(item) {
  const { driver, ...payload } = item;
  const res = await sendOnTime(payload);
  return res;
}
async function reportOnTime(payload) {
  if (isPracticeMode()) return { ok: true, practice: true };
  const item = { ...payload, client_at: new Date().toISOString(), driver: (identity() || {}).id || null };
  const store = onTimeStore();
  if (payload.kind === 'RUNNING_LATE') {
    (store.late = store.late || {})[payload.date] = { driver: item.driver, eta_minutes: payload.eta_minutes, said_at: item.client_at,
      expected_at: new Date(Date.parse(item.client_at) + payload.eta_minutes * 60000).toISOString() };
  }
  if (!sharedDataEnabled()) { saveOnTime(store); return { ok: true, local: true }; }
  const res = await sendOnTimeNow(item);
  if (!(res && res.ok) && res && res.offline) (store.outbox = store.outbox || []).push(item);
  saveOnTime(store);
  return res || { ok: false };
}
/* I'm running late: the minutes he needs, for that route day. */
function reportRunningLate(date, etaMinutes) {
  return reportOnTime({ kind: 'RUNNING_LATE', date, eta_minutes: Number(etaMinutes),
    write_key: 'late:' + date + ':' + Date.now() });
}
function reportGapReason({ routeStopId, reason, gapMinutes = null, plannedDriveMinutes = null }) {
  return reportOnTime({ kind: 'GAP_REASON', route_stop_id: routeStopId, reason, gap_minutes: gapMinutes,
    planned_drive_minutes: plannedDriveMinutes, write_key: 'gap:' + routeStopId });
}
/* ASK TO COME EARLY (no-idle-1): he opened the ready text proposing a time, and what the customer said. Kept and sent
   like the two above (same outbox, one row per key on the server). */
function reportEarlyAsk({ routeStopId, proposedMin }) {
  return reportOnTime({ kind: 'EARLY_ASK', route_stop_id: routeStopId, proposed_min: Number(proposedMin),
    write_key: 'early:' + routeStopId + ':' + Number(proposedMin) });
}
function reportEarlyAnswer({ routeStopId, answer }) {
  return reportOnTime({ kind: 'EARLY_ANSWER', route_stop_id: routeStopId, answer: String(answer || '').toUpperCase(),
    write_key: 'early-answer:' + routeStopId + ':' + String(answer || '').toUpperCase() });
}
async function flushOnTime() {
  const store = onTimeStore();
  const list = store.outbox || [];
  if (!list.length || !sharedDataEnabled() || isPracticeMode()) return;
  const me = (identity() || {}).id || null;
  const keep = [];
  for (const item of list) {
    if (item.driver !== me) continue;                 // never sent as somebody else's
    const res = await sendOnTimeNow(item);
    if (res && !res.ok && res.offline) keep.push(item);   // a refusal is final; offline waits for the next sync
  }
  store.outbox = keep;
  saveOnTime(store);
}

/* ---------------------------------------------------------------------------
   I'M AT THE BARN (barn-checkin-1, owner Bray 2026-11-22: "these guys need to login when they get to the barn")

   One tap when he pulls in, before the gear and before loading. Kept on the phone first (Home and Start know he checked
   in with no signal), then sent with one fresh fix and the same write key until HSF has it. The tap also turns location
   sharing on for his route (started_by BARN_CHECKIN), so the server can see the truck at the barn and judge the load taps
   that follow. Where the phone is never stops him: HSF records the tap and says what it saw.
   --------------------------------------------------------------------------- */
const CHECKIN_KEY = 'hsfBarnCheckin_v1';
const BARN_TAP_EVENTS = ['LOAD_STARTED', 'WOOD_LOADED', 'LOAD_COUNTED', 'LOAD_CONFIRMED'];
function checkinStore() {
  try { const v = JSON.parse(localStorage.getItem(CHECKIN_KEY) || 'null'); return v && typeof v === 'object' ? v : { days: {}, outbox: [] }; }
  catch { return { days: {}, outbox: [] }; }
}
function saveCheckins(v) { try { localStorage.setItem(CHECKIN_KEY, JSON.stringify(v)); } catch { /* the tap still goes up this session */ } }
/* One fresh fix, or null. Never throws and never waits longer than `timeoutMs`. */
function quickFix(timeoutMs = 8000, maximumAge = 60000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    setTimeout(() => finish(null), timeoutMs + 500);
    try {
      if (typeof navigator === 'undefined' || !navigator.geolocation) return finish(null);
      navigator.geolocation.getCurrentPosition(
        (p) => finish({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy,
          at: new Date(p.timestamp || Date.now()).toISOString() }),
        () => finish(null), { enableHighAccuracy: true, timeout: timeoutMs, maximumAge });
    } catch { finish(null); }
  });
}
/* His check-in for a route day on this phone, or null. */
function checkinFor(date) {
  const me = (identity() || {}).id || null;
  const r = date ? (checkinStore().days || {})[date] : null;
  return r && r.driver === me ? r : null;
}
async function checkInAtBarn({ routeId = null, date } = {}) {
  if (!date) return { ok: false, why: 'NO_DATE' };
  const me = (identity() || {}).id || null;
  const store = checkinStore();
  const had = (store.days || {})[date];
  if (had && had.driver === me) return { ok: true, already: true, checkin: had };
  const at = new Date().toISOString();
  const item = { date, route_id: routeId || undefined, client_at: at, driver: me,
    write_key: 'checkin:' + date + ':' + (me || 'x') + ':' + Date.parse(at) };
  (store.days = store.days || {})[date] = { driver: me, route_id: routeId || null, at, verdict: null, synced: false };
  saveCheckins(store);
  if (isPracticeMode()) return { ok: true, practice: true, checkin: store.days[date] };
  const a0 = app(); if (a0) a0.render();
  /* Sharing first, so the fixes start flowing while he gears up (the server refuses a closed or past day). */
  if (sharedDataEnabled() && routeId && date === businessDayOf(Date.now())) {
    startLocationSharing({ routeId, date, startedBy: 'BARN_CHECKIN' }).catch(() => null);
  }
  item.position = await quickFix(8000);
  const s2 = checkinStore();
  if (!sharedDataEnabled()) return { ok: true, local: true, checkin: (s2.days || {})[date] };
  const { driver, ...payload } = item;
  const res = await sendBarnCheckin(payload);
  const d = res && res.ok ? (res.data || {}) : null;
  if (d && (d.recorded || d.already_recorded)) {
    const day = (s2.days || {})[date];
    if (day) { day.synced = true; day.verdict = d.verdict || null; day.says = d.says || null; }
  } else if (res && res.offline) {
    (s2.outbox = s2.outbox || []).push(item);
  }
  saveCheckins(s2);
  const a = app(); if (a) a.render();
  return res || { ok: false };
}
async function flushCheckins() {
  const store = checkinStore();
  const list = store.outbox || [];
  if (!list.length || !sharedDataEnabled() || isPracticeMode()) return;
  const me = (identity() || {}).id || null;
  const keep = [];
  for (const item of list) {
    if (item.driver !== me) continue;                       // never sent as somebody else's
    const { driver, ...payload } = item;
    const res = await sendBarnCheckin(payload);
    if (res && !res.ok && res.offline) { keep.push(item); continue; }
    const d = res && res.ok ? (res.data || {}) : null;
    const day = (store.days || {})[item.date];
    if (d && day) { day.synced = true; day.verdict = d.verdict || null; day.says = d.says || null; }
  }
  store.outbox = keep;
  saveCheckins(store);
}

/* ---------------------------------------------------------------------------
   GATE 3 — CORRECTING A MIXED ORDER FROM THE PHONE (5.0H.16)
   --------------------------------------------------------------------------- */

/* Open the sheet on the stop's CURRENT canonical lines. A correction starts
   from what the order actually is, not from a blank form the driver has to
   retype — retyping is how a Sophomore quietly disappears. */
function openCorrection(stop) {
  if (!stop) return;
  const lines = Array.isArray(stop.items) && stop.items.length
    ? stop.items.map((l) => ({ package: l.package, quantity: l.quantity,
        custom_pieces: l.customPieces == null ? null : l.customPieces }))
    : (stop.pkg ? [{ package: stop.pkg, quantity: 1,
        custom_pieces: stop.pkg === 'CUSTOM' ? (stop.customPieces || null) : null }] : []);
  state.correction = {
    stopId: stop.id,
    sharedStopId: stop.sharedStopId || '',
    lines,
    reason: '',
    /* Stable for the life of this correction, so every retry of the SAME
       correction is one action on the server. */
    writeKey: 'corr_' + Date.now().toString(36) + '_' +
      Math.random().toString(36).slice(2, 8),
    expectedRevision: stop.orderRevision == null ? undefined : stop.orderRevision
  };
  state.correctionError = '';
  state.correctionSync = '';
  const a = app();
  if (a) a.render();
}

function closeCorrection() {
  state.correction = null;
  state.correctionError = '';
  const a = app();
  if (a) a.render();
}

function correctionSetLine(index, field, value) {
  const c = state.correction;
  if (!c || !c.lines[index]) return;
  if (field === 'quantity') c.lines[index].quantity = Math.max(1, Number(value) || 1);
  else if (field === 'custom_pieces') c.lines[index].custom_pieces = Number(value) || null;
  else c.lines[index][field] = value;
}
function correctionAddLine() {
  const c = state.correction;
  if (!c) return;
  c.lines.push({ package: 'SOPHOMORE', quantity: 1, custom_pieces: null });
  const a = app(); if (a) a.render();
}
function correctionRemoveLine(index) {
  const c = state.correction;
  if (!c || c.lines.length <= 1) return;
  c.lines.splice(index, 1);
  const a = app(); if (a) a.render();
}

/* Send it. The server prices it; the phone never does. */
async function submitCorrection() {
  const c = state.correction;
  const a = app();
  if (!c) return { ok: false };
  if (!String(c.reason || '').trim()) {
    state.correctionError = 'Say what changed at the door.';
    if (a) a.render();
    return { ok: false };
  }
  state.correctionSync = 'SAVING';
  state.correctionError = '';
  if (a) a.render();

  const res = await correctOrderItems({
    routeStopId: c.sharedStopId, items: c.lines, reason: c.reason,
    writeKey: c.writeKey, expectedRevision: c.expectedRevision
  });

  if (res.ok) {
    /* The stop's own lines and amount become what the SERVER said they are —
       never a locally recomputed total. */
    applyCorrectionToStop(c.stopId, res.data);
    state.correction = null;
    state.correctionSync = 'SYNCED';
    /* P2R: the driver has told HSF what they saw; the Operator decides the
       order and the price. What the customer actually PAYS is the driver's own
       fact to record, so that is what the message asks for — it does not tell
       the driver what to charge, because that is exactly what is being decided. */
    toast(res.data.proposed
      ? 'Sent to the Operator. Record what the customer actually pays.'
      : (res.data.operator_notified
          ? 'Recorded — the Operator has been told the route changed'
          : 'Recorded — ' + res.data.amount_due_display));
  } else if (res.offline) {
    /* Queued with the SAME write key, so the replay is this correction and not
       another one. Deliberately NOT applied locally: the amount is the
       server's answer, and inventing one here is the second pricer this
       project has spent three passes removing. */
    /* LATEST WINS, PER STOP.

       Two offline corrections for one stop both carried the revision read
       before either was sent. On replay the first one succeeded and moved the
       revision, so the SECOND — the one the driver actually meant, made after
       looking again — was refused as stale and then deleted. The driver's final
       answer was the one thrown away.

       Replacing by stop keeps exactly one intention per customer, which is what
       a correction is: not a log of every time somebody changed their mind, but
       the answer to "what did they actually take". */
    state.correctionQueue = state.correctionQueue.filter(
      (x) => x.sharedStopId !== c.sharedStopId);

    /* A BOUND THAT REFUSES RATHER THAN SILENTLY EVICTS.

       An unbounded queue in local storage eventually fails to save and the
       failure is swallowed. A cap that dropped the oldest would lose a
       correction without telling anyone, which is the same defect one step
       later. A driver with this many unsent corrections has a signal problem
       that needs saying out loud, not a queue that quietly forgets. */
    if (state.correctionQueue.length >= 50) {
      state.correctionSync = 'BLOCKED';
      state.correctionError = 'There are already 50 corrections waiting to go up. ' +
        'Get signal and let them send before making another — nothing has been lost.';
      if (a) a.render();
      return res;
    }

    state.correctionQueue.push({ ...c });
    saveCorrectionQueue();
    state.correction = null;
    state.correctionSync = 'PENDING SYNC';
    toast('Saved on this phone — it goes up when you have signal');
  } else if (res.reloadRequired) {
    state.correctionSync = 'RELOAD';
    state.correctionError = res.message ||
      'The Operator changed this order. Sync and look again before correcting it.';
  } else {
    state.correctionSync = 'BLOCKED';
    state.correctionError = res.message || 'That did not save. Nothing was changed.';
  }
  if (a) a.render();
  return res;
}

function reconcileDecidedCorrections(remote) {
  try {
    const a = app();
    if (!a || !a.getShift) return;
    const remoteStops = (remote && (remote.stops || (remote.data && remote.data.stops))) || [];
    const byStop = new Map(remoteStops.map((rs) => [rs.stop_id, rs]));
    let decided = 0, approved = 0;
    for (const stop of (a.getShift().stops || [])) {
      if (!stop.correctionPending || !stop.sharedStopId) continue;
      const rs = byStop.get(stop.sharedStopId);
      if (!rs || rs.detail_withheld || rs.correction_pending) continue;
      const snap = rs.snapshot || {};
      const items = Array.isArray(snap.items) ? snap.items : null;
      const wasSummary = JSON.stringify((stop.items || []).map((i) => [i.package, i.quantity]));
      if (items && items.length) {
        stop.items = items.map((l, i) => ({ package: String(l.package || '').toUpperCase(),
          quantity: Math.max(1, Number(l.quantity) || 1),
          customPieces: l.custom_pieces == null ? null : Number(l.custom_pieces),
          seq: l.seq == null ? i + 1 : Number(l.seq), done: 0 }));
        stop.pkg = stop.items.length === 1 ? stop.items[0].package : 'MIXED';
      }
      if (rs.amount_due_display !== undefined) {
        stop.amountDue = String(rs.amount_due_display || '').replace('$', '');
      }
      if (JSON.stringify((stop.items || []).map((i) => [i.package, i.quantity])) !== wasSummary) approved++;
      stop.correctionPending = null;
      decided++;
    }
    if (decided) {
      if (typeof a.saveShift === 'function') a.saveShift();
      toast(approved
        ? 'The Operator approved your correction — the stop now shows it'
        : 'The Operator kept the original order for this stop');
    }
  } catch { /* a reconciliation must never break a sync */ }
}

function applyCorrectionToStop(stopId, data) {
  const a = app();
  if (!a || !a.stopById) return;
  const stop = a.stopById(stopId);
  if (!stop) return;
  /* A PROPOSAL CHANGES NOTHING ON THE STOP (P2R, 2026-09-21).
     The driver's correction is now a proposal the Operator decides. The stop
     keeps what was APPROVED — items and amount due — and is marked as waiting.
     Applying the reply as though it were a correction would have emptied the
     amount due, because a proposal carries a PROPOSED amount, not a new one. */
  if (data && data.proposed) {
    stop.correctionPending = {
      proposal_id: data.proposal_id || null,
      proposed: data.proposed_items_summary || null,
      proposed_amount_display: data.proposed_amount_display || null
    };
    if (typeof a.saveShift === 'function') a.saveShift();
    return;
  }
  stop.items = (data.items || []).map((l, i) => ({
    package: l.package, quantity: l.quantity,
    customPieces: l.custom_pieces == null ? null : l.custom_pieces,
    seq: l.seq == null ? i + 1 : l.seq,
    /* Progress already recorded against a line that survived is kept — a
       driver who has stacked one of two Juniors does not start again. */
    done: 0
  }));
  stop.amountDue = String(data.amount_due_display || '').replace('$', '');
  stop.pkg = stop.items.length === 1 ? stop.items[0].package : 'MIXED';
  if (typeof a.saveShift === 'function') a.saveShift();
}

/* The queue is written to storage every time it changes. Quota or a private
   window can refuse; a correction still in memory is better than an exception,
   so a failure here is not allowed to lose the one that just succeeded. */
function saveLoadEventQueue() {
  try { localStorage.setItem(LOADQ_KEY, JSON.stringify(state.loadEventQueue)); }
  catch { /* the in-memory queue is still there for this session */ }
}

function saveDepartureQueue() {
  try { localStorage.setItem(DEPQ_KEY, JSON.stringify(state.departureQueue)); }
  catch { /* the in-memory queue is still there for this session */ }
}

/* A departure this phone recorded and the server has not confirmed yet, for this date. */
function pendingDeparture(date) {
  return (state.departureQueue || []).find((q) => q.date === date && !q.refused) || null;
}

function saveCorrectionQueue() {
  try { localStorage.setItem(CORRQ_KEY, JSON.stringify(state.correctionQueue)); }
  catch { /* the in-memory queue is still there for this session */ }
}

/* Replayed by the ordinary sync, exactly once each. */
async function flushCorrections() {
  if (!state.correctionQueue.length || !sharedDataEnabled()) return;
  const queue = state.correctionQueue.slice();
  for (const c of queue) {
    const res = await correctOrderItems({
      routeStopId: c.sharedStopId, items: c.lines, reason: c.reason,
      writeKey: c.writeKey, expectedRevision: c.expectedRevision
    });
    if (res.ok || (res.data && (res.data.already_applied || res.data.already_recorded))) {
      /* A replay now answers with the same shape as the first attempt, so it
         is applied too — that is the case where the correction committed and
         the reply was lost. Guarded anyway: a response without item lines must
         never be written over the stop, because that empties the driver's
         screen. */
      if (res.data && (res.data.proposed ||
          (Array.isArray(res.data.items) && res.data.items.length))) {
        applyCorrectionToStop(c.stopId, res.data);
      }
      state.correctionQueue = state.correctionQueue.filter((x) => x.writeKey !== c.writeKey);
      saveCorrectionQueue();
    } else if (!res.offline) {
      /* A refusal is not a retry loop — it needs a person. */
      state.correctionQueue = state.correctionQueue.filter((x) => x.writeKey !== c.writeKey);
      saveCorrectionQueue();
      state.correctionError = res.message || 'A saved correction was refused.';
    }
  }
  const a = app();
  if (a) a.renderIfIdle();
}

/* ---------------------------------------------------------------------------
   GATE 5 — READINESS AND LEAVING THE BARN (5.0H.16)
   --------------------------------------------------------------------------- */
/* THE ITEMS THE PHONE ANSWERS FOR ITSELF (P2, 2026-09-20).
 *
 * Two of the departure items were never questions for a person. "Package photos and payment/
 * review codes saved offline" asks a driver to vouch for a cache he cannot see. "Load checked
 * against the route" asks him to confirm, as a separate tick, the thing the load screen he just
 * used already compared. Neither tap made anything truer, and the owner's report was exactly
 * this: HSF asking drivers to prove technical state by hand.
 *
 * So the phone checks its own state and records the answer as a normal confirmation — same write
 * key, same offline queue, same audit. If the check FAILS the item stays outstanding and says so
 * in system words ("not downloaded yet"), because a phone with no cached media genuinely is not
 * ready for a driveway with no signal. What it never does is ask a human to assert it. */
/* WHAT THE PHONE ACTUALLY HOLDS FOR THE DAY (FR1). The route lives in the
   app's shift (`sharedRoute` + `stops`), which is the one route truth every
   screen reads. These checks read `state.route`, which nothing in this module
   ever sets, so since P2 neither system item could ever pass by itself and
   every driver confirmed both by hand. Found while taking the button away. */
function phoneRouteNow() {
  try {
    const a = app();
    const shift = a && a.getShift ? a.getShift() : null;
    const shape = (a && a.routeShape ? a.routeShape() : null) || {};
    const stops = shift && Array.isArray(shift.stops) ? shift.stops : [];
    const v = shape.routeVersion != null ? shape.routeVersion : shape.version;
    return {
      routeId: shape.routeId || shape.route_id || null,
      version: v == null || v === '' ? null : Number(v),
      date: shape.routeDate || shape.route_date || null,
      loadCount: Number(shape.loadCount) >= 1 ? Math.floor(Number(shape.loadCount)) : 1,
      stops
    };
  } catch { return { routeId: null, version: null, date: null, loadCount: 1, stops: [] }; }
}

/* THE LOAD LIST IS ABOUT ONE ROUTE VERSION (FR1 review).

   THE DEFECT. The list was fetched once and kept until the page reloaded. A driver who opened the
   app before the day was approved got an empty list; the route then arrived in the still-open
   app (GET TODAY'S ROUTE syncs the route only), and the check read "The load list covers 0 of 5
   stops" until a reload. The system item has no I HAVE IT, so LEAVE THE BARN stayed disabled and
   only "Leave anyway" (needs signal, records the day as incomplete) was left. It also counted
   the stops the driver added by hand, which the server's list never has.

   THE RULES.
     1. The list is evidence only about the route id AND version it was built for. Any other
        list, or none, is refetched as soon as the phone holds a route and has signal.
     2. Only HSF's own stops that are not CANCELED are compared, by stop id: a hand-added stop is
        not the load list's business.
     3. A fetch that fails, or answers about some other route, is not repeated for a minute for
        the same route. A server that keeps refusing is asked once a minute, never on every draw.
     4. SYSTEM TRUTH WHEN IT CAN BE VERIFIED, A PERSON WHEN IT CANNOT. With no signal, or no
        usable answer, the phone cannot compare anything, so the item falls back to the driver's
        own I HAVE IT against the LOAD screen instead of a dead end. It never offers that tick
        while the phone can check for itself.

   Pure, so tests/backend/load-list-truth.test.mjs can drive it with no phone. Returns
   { check, fetch }: the check the screen draws, and whether to ask the server now. */
export const LOADS_RETRY_MS = 60000;
const loadsKey = (routeId, version) =>
  routeId ? String(routeId) + '@' + (version == null ? '' : String(Number(version))) : '';

export function loadListCheck({ loads = null, attempt = null, phone = {}, online = true,
                                loading = false, now = Date.now() } = {}) {
  const stops = Array.isArray(phone.stops) ? phone.stops : [];
  if (!phone.routeId || !stops.length) {
    return { fetch: false, check: { ok: false, says: 'The load list has not downloaded yet.',
      fix: 'Tap GET TODAY\u2019S ROUTE.', action: 'route-get' } };
  }
  const fromHsf = stops.filter((st) => st && (st.sharedStopId || st.sharedOrderId) &&
    String(st.status || '').toUpperCase() !== 'CANCELED');
  const phoneKey = loadsKey(phone.routeId, phone.version);
  const route = loads && loads.route ? loads.route : null;
  const listKey = route ? loadsKey(route.route_id, route.version) : '';
  const listStops = route
    ? ((loads.loads || loads.legs || []).reduce((all, l) => all.concat((l && l.stops) || []), []))
    : [];

  /* 1 + 2: a list for exactly this route, compared stop by stop. A phone whose route carries no
     version (a shift saved before versions were kept) can only be matched by the route id. */
  const sameRoute = !!route && (listKey === phoneKey ||
    (phone.version == null && String(route.route_id) === String(phone.routeId)));
  if (sameRoute && listStops.length && fromHsf.length) {
    const ids = new Set(listStops.map((x) => x.stop_id).filter(Boolean));
    const orders = new Set(listStops.map((x) => x.order_id).filter(Boolean));
    const covered = fromHsf.filter((st) => (st.sharedStopId && ids.has(st.sharedStopId)) ||
      (st.sharedOrderId && orders.has(st.sharedOrderId))).length;
    const all = covered === fromHsf.length;
    return { fetch: false, check: all
      ? { ok: true, says: 'The load list covers every stop on the route.', fix: '', action: '' }
      : { ok: false, says: 'The load list covers ' + covered + ' of ' + fromHsf.length + ' stops.',
          fix: 'Tap GET TODAY\u2019S ROUTE. If it stays wrong, call Mr. Ashcroft.', action: 'route-get' } };
  }

  /* The server's list is NEWER than the route on the phone: that is the phone being behind, and
     it is known, not unverifiable. */
  if (route && phone.version != null && route.route_id === phone.routeId &&
      Number(route.version) > Number(phone.version)) {
    return { fetch: false, check: { ok: false, says: 'The route on this phone is older than the load list.',
      fix: 'Tap GET TODAY\u2019S ROUTE.', action: 'route-get' } };
  }

  /* 3: stale, empty, or never fetched. Ask, unless this route was asked about a moment ago. */
  const askedJustNow = !!(attempt && attempt.key === phoneKey && (now - Number(attempt.at || 0)) < LOADS_RETRY_MS);
  const fetch = !!online && !loading && !askedJustNow;
  if (loading || fetch) {
    return { fetch, check: { ok: false, pending: true,
      says: 'HSF is checking the load list against the route.', fix: '', action: '' } };
  }
  /* 4: nothing the phone can verify. The driver checks it and says so. */
  return { fetch: false, check: { ok: false, human: true,
    says: online ? 'HSF could not check the load list just now.'
      : 'No signal, so HSF cannot check the load list.',
    fix: 'Check the truck against the LOAD screen, then tap I HAVE IT.', action: '' } };
}

function systemReadinessChecks(date, cache) {
  const out = {};
  const r = phoneRouteNow();
  const stopCount = r.stops.length;
  /* The route packet and its media: cached, for the day being asked about.

     FR1 (2026-09-25): "Package photos and payment/review codes saved offline"
     used to be answered from the route alone. It now also needs the app
     generation the phone boots to be complete and in control, which is where
     the photos and QR codes live. `fix` and `action` are the ONE thing to do
     about it, for the screen. */
  try {
    const routeOk = !!(r.routeId && stopCount > 0 && (!date || !r.date || String(r.date) === String(date)));
    const swSupported = typeof navigator !== 'undefined' && !!navigator.serviceWorker;
    const mediaOk = !!(cache && cache.complete && (cache.controlling || !swSupported));
    /* The customers' own photos of where the wood goes (order-photos-1), saved on the phone by cacheOrderPhotos. */
    const photosShort = Math.max(0, Number(photoState.expected || 0) - Number(photoState.saved || 0));
    const photosOk = photosShort === 0;
    out.OFFLINE_MEDIA = {
      ok: routeOk && mediaOk && photosOk,
      route_ok: routeOk,
      media_ok: mediaOk,
      photos_ok: photosOk,
      photos_expected: Number(photoState.expected || 0),
      photos_saved: Number(photoState.saved || 0),
      says: !routeOk ? 'The route has not downloaded to this phone yet.'
        : (!mediaOk ? 'The photos and payment codes are not all saved on this phone yet.'
          : (!photosOk ? (photosShort === 1 ? '1 customer photo is' : photosShort + ' customer photos are') + ' not saved on this phone yet.'
          : 'Route and materials are on this phone.')),
      fix: !routeOk ? 'Tap GET TODAY\u2019S ROUTE.'
        : (!mediaOk ? 'Tap PREPARE FOR OFFLINE USE and wait for OFFLINE READY.'
          : (!photosOk ? 'Tap GET TODAY\u2019S ROUTE with a signal. The photos save by themselves.' : '')),
      action: !routeOk ? 'route-get' : (!mediaOk ? 'prepare-offline' : (!photosOk ? 'route-get' : ''))
    };
  } catch {
    out.OFFLINE_MEDIA = { ok: false, route_ok: false, media_ok: false,
      says: 'The route has not downloaded to this phone yet.',
      fix: 'Tap GET TODAY\u2019S ROUTE.', action: 'route-get' };
  }

  /* The manifest against the route: both are generated from the same approved day, so this is a
     comparison of what the phone holds, never a judgement about physical wood. Only the server's
     list for THIS route version counts as the system's answer (loadListCheck); the phone's own
     bands compared with the phone's own stops proved nothing and are no longer asked. */
  try {
    out.LOAD_CHECKED = loadListCheck({ loads: state.loads, attempt: state.loadsAttempt, phone: r,
      online: !(typeof navigator !== 'undefined' && navigator.onLine === false),
      loading: state.loadsLoading }).check;
  } catch {
    out.LOAD_CHECKED = { ok: false, says: 'The load list has not downloaded yet.',
      fix: 'Tap GET TODAY\u2019S ROUTE.', action: 'route-get' };
  }
  return out;
}

/* The same checks, with the phone's own cache read first. What the departure
   screen draws for a system item, so the words on it are the check's own. */
let systemChecksLast = null;
async function systemChecksNow(date) {
  let cache = null;
  try { cache = await cacheState(); } catch { cache = null; }
  systemChecksLast = { date: date || null, at: Date.now(), checks: systemReadinessChecks(date, cache) };
  return systemChecksLast.checks;
}

/* Record what the phone verified, without ever asking the driver. Only ever moves an item TO
   confirmed on success; a failing check is left outstanding so the gate still sees it. */
let systemRunning = false;
async function runSystemReadiness(date) {
  if (!sharedDataEnabled() || systemRunning) return;
  const items = ((state.readiness && state.readiness.items) || []).filter((i) => i.system);
  if (!items.length) return;
  systemRunning = true;
  try {
    /* The server's load manifest for the route the phone holds NOW, when it is missing or about
       another route and there is signal to ask (loadListCheck decides, with its backoff). */
    const due = loadListCheck({ loads: state.loads, attempt: state.loadsAttempt, phone: phoneRouteNow(),
      online: !(typeof navigator !== 'undefined' && navigator.onLine === false),
      loading: state.loadsLoading });
    if (due.fetch && date) {
      try { await loadLoads(date); } catch { /* the check falls back to the driver's own tick */ }
    }
    const before = JSON.stringify(systemChecksLast && systemChecksLast.checks);
    const checks = await systemChecksNow(date);
    let changed = JSON.stringify(checks) !== before;
    for (const item of items) {
      const check = checks[item.key];
      if (!check || !check.ok) continue;
      if (item.state === 'CONFIRMED') continue;
      /* Goes through the ordinary confirmation path: local first, queued when offline, deduped by
         the same write key. The note records that the phone answered it, not a person. */
      await confirmReadiness(item.key, { date, note: 'Checked by the app: ' + check.says });
      changed = false;                 // confirmReadiness has already redrawn
    }
    if (changed) { const a = app(); if (a) a.renderIfIdle(); }
  } finally { systemRunning = false; }
}

/* THE TWO LISTS, DRAWABLE WITH NO SIGNAL AT ALL (DP1, 2026-09-30).

   The departure list is now the one checklist the driver answers at the start of the day, and the
   return list is the one closeout state FINISH DAY reads. Both used to need one successful fetch
   (or a cached copy from the night before) before the phone could draw them, which was fine while
   a second, local-only checklist existed to fall back on. That list is gone, so a phone that has
   never fetched the list draws these copies, records what the driver answers locally first, and
   sends it when it has a bar, exactly as it did for a fetched list. The server stays the judge of
   READY: this copy never sends anything the server did not already define.

   Mirrors of DEPARTURE_ITEMS and RETURN_ITEMS in functions/_lib/readiness.mjs.
   tests/backend/dp1-driver-truth.test.mjs fails if they drift. */
export const DEPARTURE_ITEMS_LOCAL = [
  { key: 'FUEL', label: 'Full tank of fuel', ownership: 'DRIVER_OWNED', why: 'A fuel stop mid-route costs the customer their window.', optional: true },
  { key: 'PHONE', label: 'Phone charged, charger in the truck', ownership: 'DRIVER_OWNED', why: 'The route, the photos and the payment screens all live on it.', optional: true },
  { key: 'WATER', label: 'Water', ownership: 'DRIVER_OWNED', why: 'Stacking is hot work.', optional: true },
  { key: 'GLOVES_BOOTS', label: 'Work gloves and proper footwear', ownership: 'DRIVER_OWNED', why: 'Split wood and sneakers do not mix.', optional: true },
  { key: 'WHEELBARROW', label: 'Wheelbarrow is in my truck right now', ownership: 'DRIVER_OWNED', why: 'Most stacks are not next to the driveway.', today_only: true },
  { key: 'STRAPS', label: 'Strap is in my truck right now', ownership: 'DRIVER_OWNED', why: 'A shifting load is the one that ends up on the road.', today_only: true },
  { key: 'BLOWER_BROOM', label: 'Blower or broom is in my truck right now', ownership: 'DRIVER_OWNED', why: 'Leaving the driveway clean is most of the review.', today_only: true },
  { key: 'WEATHER_GEAR', label: 'Weather and dark gear if needed', ownership: 'DRIVER_OWNED', why: 'Short winter days and rain are normal here.', optional: true },
  { key: 'HSF_SHIRT', label: 'HSF shirt', ownership: 'HSF_OWNED', why: 'The customer should know who is in their driveway.', optional: true },
  { key: 'MOISTURE_METER', label: 'Moisture meter', ownership: 'HSF_OWNED', why: 'It answers the one question customers ask most.', today_only: true },
  { key: 'PAYMENT_ENVELOPE', label: 'HSF payment envelope (cash and checks go in it)', ownership: 'HSF_OWNED', why: 'Every cash and check payment comes back in one place.', optional: true },
  { key: 'LOCATION', label: 'Location sharing on if required', ownership: 'DRIVER_OWNED', why: 'So somebody knows where the truck is.', optional: true },
  { key: 'OFFLINE_MEDIA', label: 'Package photos and payment/review codes saved offline', ownership: 'DRIVER_OWNED', system: true, why: 'Half these driveways have no signal.', optional: true },
  { key: 'LOAD_CHECKED', label: 'Load checked against the route', ownership: 'DRIVER_OWNED', system: true, why: 'The wrong load is a wasted trip for everyone on it.' }
];
export const RETURN_ITEMS_LOCAL = [
  { key: 'HSF_SHIRT', label: 'HSF shirt returned', ownership: 'HSF_OWNED' },
  { key: 'MOISTURE_METER', label: 'Moisture meter returned', ownership: 'HSF_OWNED' },
  { key: 'OTHER_EQUIPMENT', label: 'Any other HSF equipment returned', ownership: 'HSF_OWNED', optional: true },
  { key: 'EXTRA_WOOD', label: 'Extra firewood returned or accounted for', ownership: 'HSF_OWNED' },
  { key: 'CASH_CHECKS', label: 'Cash and checks handed over', ownership: 'HSF_OWNED' },
  { key: 'ELECTRONIC', label: 'Venmo and Zelle payments told to the owner (who paid, how much)', ownership: 'DRIVER_OWNED' },
  { key: 'PHOTOS', label: 'Completion photos uploaded', ownership: 'DRIVER_OWNED', optional: true },
  { key: 'PROBLEMS', label: 'Anything that went wrong reported', ownership: 'DRIVER_OWNED' },
  { key: 'LOCATION_OFF', label: 'Location sharing ended', ownership: 'DRIVER_OWNED', optional: true }
];

/* The server's GET shape, with nothing confirmed. `local_only` says HSF has not answered yet. */
export function readinessSkeleton(date) {
  const items = DEPARTURE_ITEMS_LOCAL.map((d) => ({
    key: d.key, label: d.label, why: d.why, ownership: d.ownership,
    optional: !!d.optional, system: !!d.system, today_only: !!d.today_only,
    state: 'PENDING', note: null, confirmed_by: null, confirmed_at: null
  }));
  return {
    delivery_date: date || null, local_only: true,
    ready: false, items,
    missing: items.filter((i) => !i.optional).map((i) => ({ key: i.key, label: i.label, why: i.why })),
    problems: [], summary: '',
    departed: false, departed_at: null,
    return_items: RETURN_ITEMS_LOCAL.map((d) => ({
      key: d.key, label: d.label, ownership: d.ownership, optional: !!d.optional,
      state: 'PENDING', note: null, confirmed_at: null
    }))
  };
}

/* THE LIST THE SCREEN DRAWS, whatever the network did (DP1). What HSF said last, else the copy
   from the night before, else the list itself, each with this phone's own answers laid on top. */
function readinessOrLocal(date) {
  if (state.readiness) return state.readiness;
  if (!date) return null;
  try {
    const cached = JSON.parse(localStorage.getItem(READINESS_CACHE_KEY) || 'null');
    if (cached && cached.date === date && cached.data) return mergeLocalReadiness(cached.data, date);
  } catch { /* an unreadable cache is the same as no cache */ }
  /* Asked and not answered yet: the screen says it is checking rather than drawing a blank list
     over answers HSF may already hold. A failed ask leaves the list itself in state.readiness. */
  if (state.readinessLoading) return null;
  return mergeLocalReadiness(readinessSkeleton(date), date);
}

/* THE ONE DEPARTURE, AS THIS PHONE KNOWS IT (DP1). Recorded by HSF, or tapped here and still
   going up, or tapped here and refused (the truck left; LEAVE ANYWAY keeps the time). */
function departureFor(routeId, date) {
  const r = state.readiness;
  if (r && r.departed && (!r.delivery_date || !date || r.delivery_date === date)) {
    return { recorded: true, pending: !!r.departure_pending_sync, refused: false, at: r.departed_at || null };
  }
  const q = (state.departureQueue || []).find((x) => x.date === date && (!routeId || x.routeId === routeId));
  if (q) return { recorded: !q.refused, pending: true, refused: !!q.refused, at: q.clientDepartedAt || null };
  return { recorded: false, pending: false, refused: false, at: null };
}

async function loadReadiness(date) {
  if (!sharedDataEnabled() || state.readinessLoading) return;
  state.readinessLoading = true;
  const res = await fetchReadiness(date);
  state.readinessLoading = false;
  if (res.ok) {
    state.readiness = mergeLocalReadiness(res.data, date);
    state.readinessSync = 'SYNCED';
    try { localStorage.setItem(READINESS_CACHE_KEY, JSON.stringify({ date, data: res.data })); } catch {}
    /* Deliberately after the state is in place, and deliberately not awaited into the caller's
       critical path: a self-check that cannot run must never stop the list rendering. */
    runSystemReadiness(date).catch(() => {});
  } else if (res.offline) {
    state.readinessSync = 'PENDING SYNC';
    /* NO SIGNAL AT THE BARN IS THE ORDINARY STATE OF THE BARN. The list of
       things to confirm does not change between the driveway and the yard, so
       the copy fetched last time — usually the night before — is shown, and
       what he ticks goes up when he has a bar. */
    if (!state.readiness) {
      try {
        const cached = JSON.parse(localStorage.getItem(READINESS_CACHE_KEY) || 'null');
        if (cached && cached.date === date && cached.data) {
          state.readiness = mergeLocalReadiness(cached.data, date);
        }
      } catch { /* an unreadable cache is the same as no cache */ }
    }
    /* Never fetched and nothing cached: the list itself (DP1), so the one checklist can still be
       answered with no signal. It carries `local_only`, and READY stays the server's word. */
    if (!state.readiness) state.readiness = mergeLocalReadiness(readinessSkeleton(date), date);
  } else {
    state.readinessSync = 'BLOCKED';
    /* Same list on a refusal, so a screen that asks when it has no list does not ask again at once. */
    if (!state.readiness) state.readiness = mergeLocalReadiness(readinessSkeleton(date), date);
  }
  const a = app();
  if (a) a.renderIfIdle();
}

/* READINESS SURVIVES NO SIGNAL (5.0H.19).

   The screen told drivers "what you have ticked is on this phone and goes up
   when you get a bar". That was not true: a confirmation POSTed directly, and a
   failure only changed a label. At a barn with no signal the driver ticked
   twelve boxes, watched them do nothing, and could not pass the departure gate.

   Now every confirmation is written to the phone FIRST and queued, exactly like
   a delivery event, and replayed on the next sync. The write key already
   carries the item, the date and the phase, so a replay is the same
   confirmation rather than a second one. The local copy is what the screen
   draws until the server answers, so the ticks stay ticked. */
const READY_LOCAL_KEY = 'hsfReadinessLocal_v1';

function localReadiness() {
  try { return JSON.parse(localStorage.getItem(READY_LOCAL_KEY) || '{}') || {}; }
  catch { return {}; }
}
function saveLocalReadiness(all) {
  try { localStorage.setItem(READY_LOCAL_KEY, JSON.stringify(all)); } catch {}
}

/* Lay whatever this phone recorded over whatever the server last said, so a
   checklist ticked offline still reads as ticked after a re-render. */
function mergeLocalReadiness(server, date) {
  const withDeparture = (r) => {
    const dep = r && !r.departed ? pendingDeparture(date) : null;
    return dep ? { ...r, departed: true, departed_at: dep.clientDepartedAt, departure_pending_sync: true } : r;
  };
  const mine = localReadiness()[date];
  if (!server) return withDeparture(server);
  if (!mine && !(server.items || []).some(staleToday)) return withDeparture(server);
  /* The later of the two times: a tap here this morning is newer than HSF's copy of last night's. */
  const later = (a, b) => (!a ? b : (!b ? a : (String(a) > String(b) ? a : b)));
  const apply = (list, phase) => (list || []).map((i) => {
    const rec = mine && mine[phase + ':' + i.key];
    return rec ? { ...i, state: rec.state, note: rec.note || i.note,
      confirmed_at: rec.state === 'CONFIRMED' ? later(i.confirmed_at, rec.at) : (i.confirmed_at || rec.at), pending_sync: true } : i;
  });
  /* IN MY TRUCK RIGHT NOW (release-c gear): a wheelbarrow or strap tick from an earlier day is still to do. */
  const items = apply(server.items, 'DEPARTURE').map((i) => (staleToday(i)
    ? { ...i, state: 'PENDING', earlier_confirmed_at: i.confirmed_at, confirmed_at: null } : i));
  const required = items.filter((i) => !i.optional);
  return withDeparture({
    ...server,
    items,
    return_items: apply(server.return_items, 'RETURN'),
    missing: required.filter((i) => i.state !== 'CONFIRMED' && i.state !== 'NOT_APPLICABLE')
      .map((i) => ({ key: i.key, label: i.label, why: i.why })),
    /* The server's rule (readiness.mjs): a required item answered and not reported broken; an optional item
       marked missing never holds the truck (driver-redesign-1). */
    ready: required.every((i) => i.state === 'CONFIRMED' || i.state === 'NOT_APPLICABLE')
  });
}

/* The business day of an instant, and of now (Georgia's, from the page's HSFBusinessDate). */
const TODAY_ONLY_KEYS = DEPARTURE_ITEMS_LOCAL.filter((d) => d.today_only).map((d) => d.key);
function businessDayOf(ms) {
  try {
    if (typeof HSFBusinessDate !== 'undefined' && HSFBusinessDate.today) return HSFBusinessDate.today(ms);
  } catch { /* fall through */ }
  /* index.html loads business-date-client.js before this module, so this only runs where the helper is
     missing. The phone's own calendar day (a driver's phone is on Georgia time), never a UTC slice: that
     reads tomorrow from 8 PM Eastern and would call tonight's wheelbarrow tick stale. */
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
/* A CONFIRMED wheelbarrow or strap said on an earlier day than now (readiness.mjs isStaleToday). */
function staleToday(i) {
  if (!i || i.state !== 'CONFIRMED' || !(i.today_only || TODAY_ONLY_KEYS.indexOf(i.key) !== -1)) return false;
  const t = Date.parse(i.confirmed_at || '');
  return Number.isFinite(t) && businessDayOf(t) < businessDayOf(Date.now());
}

async function confirmReadiness(itemKey, opts = {}) {
  /* THE PHASE IS PART OF THE MEASUREMENT'S IDENTITY (5.0H.18).

     Without it, "I have the HSF shirt" this morning and "the HSF shirt is back"
     tonight produce the SAME write key, and the server correctly treats the
     second as a replay of the first — so the return tick silently did nothing
     and the shirt stayed marked as out. Two different facts about the same
     object need two different keys. */
  const phase = opts.phase || 'DEPARTURE';
  const date = opts.date || '';
  const st = opts.state || 'CONFIRMED';
  /* A wheelbarrow or strap tick carries the day it was made (release-c gear): this morning's is a new fact,
     never a replay of last night's, so the server records its time and lets the truck leave. */
  const key = 'rdy_' + itemKey + '_' + date + '_' + phase + '_' + st +
    (phase === 'DEPARTURE' && TODAY_ONLY_KEYS.indexOf(itemKey) !== -1 ? '_' + businessDayOf(Date.now()) : '');

  /* LOCAL FIRST. The tick belongs to the driver the moment they tap it. */
  const all = localReadiness();
  if (!all[date]) all[date] = {};
  all[date][phase + ':' + itemKey] = {
    state: st, note: opts.note || null, at: new Date().toISOString(),
    routeId: opts.routeId || null, writeKey: key, sent: false
  };
  saveLocalReadiness(all);
  if (state.readiness) state.readiness = mergeLocalReadiness(state.readiness, date);
  state.readinessSync = 'PENDING SYNC';
  {
    const a0 = app();
    if (a0) a0.render();
  }

  const res = await recordReadinessItem({
    item_key: itemKey, state: st,
    note: opts.note, date, phase,
    route_id: opts.routeId, write_key: key
  });
  if (res.ok) {
    const seen = localReadiness();
    if (seen[date] && seen[date][phase + ':' + itemKey]) {
      seen[date][phase + ':' + itemKey].sent = true;
      saveLocalReadiness(seen);
    }
    state.readiness = mergeLocalReadiness(res.data, date);
    state.readinessSync = 'SYNCED';
  } else if (res.offline) {
    state.readinessSync = 'PENDING SYNC';
  } else {
    /* A refusal needs a person. The local tick stands — the driver DID have the
       thing — but the screen says the Operator's system would not take it. */
    state.readinessSync = 'BLOCKED';
    toast(res.message || 'Could not record that');
  }
  const a = app();
  if (a) a.render();
  return res;
}

/* A CHECKLIST TICK STILL ON THIS PHONE (OS1 review B1). While one is, a server refusal of the
   departure for DEPARTURE_CHECKLIST_INCOMPLETE is about the server's copy, not about the truck. */
function hasUnsentReadiness(date) {
  const mine = localReadiness()[date] || {};
  return Object.keys(mine).some((k) => k.startsWith('DEPARTURE:') && mine[k] && !mine[k].sent);
}

/* THE CHECKLIST CHANGED ON THE SERVER, so a departure it refused is asked again (OS1 review B1).
   A refusal read against a checklist that was still on the phone is not the server's answer to
   the checklist the driver actually ticked. */
function reopenDepartures(dates) {
  if (!dates || !dates.size) return;
  let changed = false;
  for (const q of state.departureQueue || []) {
    if (q.refused && dates.has(q.date)) { q.refused = false; changed = true; }
  }
  if (changed) saveDepartureQueue();
}

/* Replayed on every sync, like the delivery outbox. */
async function flushReadiness() {
  if (!sharedDataEnabled()) return { ok: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    state.readinessSync = 'PENDING SYNC';
    return { ok: false, offline: true };
  }
  const all = localReadiness();
  let sentAny = false;
  const landed = new Set();
  for (const date of Object.keys(all)) {
    for (const composite of Object.keys(all[date])) {
      const rec = all[date][composite];
      if (!rec || rec.sent) continue;
      const [phase, itemKey] = composite.split(':');
      const res = await recordReadinessItem({
        item_key: itemKey, state: rec.state, note: rec.note, date, phase,
        route_id: rec.routeId, write_key: rec.writeKey
      });
      if (res.ok) { rec.sent = true; sentAny = true; landed.add(date); state.readiness = res.data; }
      else if (res.offline) { saveLocalReadiness(all); reopenDepartures(landed); return { ok: false, offline: true }; }
      else { rec.sent = true; state.readinessSync = 'BLOCKED'; }
    }
  }
  saveLocalReadiness(all);
  reopenDepartures(landed);
  if (sentAny) {
    state.readinessSync = 'SYNCED';
    const a = app();
    if (a) a.renderIfIdle();
  }
  return { ok: true };
}

/* LEAVE BARN fails closed and names the missing item — the driver should never
   have to go and work out which box is empty. */
/* ---------------------------------------------------------------------------
   GATE 5 — WHERE THE TRUCK IS (5.0H.50)

   Sharing is a consequence of work, never a setting a driver has to remember.
   It starts when the truck leaves the barn on an approved route and stops when
   the route is closed, and both of those already exist as things the driver
   does. The only manual control is a way to turn it OFF, because a person must
   always be able to stop being located.

   The controller itself lives in driver-location.mjs and knows nothing about
   tokens; this hands it a way to talk and a way to say what changed.
   --------------------------------------------------------------------------- */
const location = createLocationSharing({
  post: (path, body, method) => locationRequest(body, method || 'POST'),
  onChange: () => { const a = app(); if (a) a.renderIfIdle(); },
  /* ALWAYS / WHILE USING / OFF, TOLD TO HSF WHEN IT CHANGES (release-c location). The Operator is shown a
     driver whose phone is not on Always and precise; this is how HSF knows. Never in practice, never
     unpaired, never a position. */
  onPermissionReport: (report) => {
    if (!sharedDataEnabled() || !token() || isPracticeMode()) return null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
    return locationRequest({ action: 'PERMISSION', ...report }).catch(() => null);
  }
});

/** Start sharing for the route the driver is actually working. */
async function startLocationSharing({ routeId, date, startedBy } = {}) {
  if (!sharedDataEnabled()) return { ok: false };
  const r = routeShapeForSharing();
  const res = await location.start({
    routeId: routeId || r.routeId, date: date || r.date,
    startedBy: startedBy || 'DRIVER_STARTED',
    /* A PRACTICE RUN MUST NOT TEACH THE MODEL (Part 29). The flag travels with
       the session so every sample it ever holds is excluded at the source. */
    practice: isPracticeMode()
  });
  const a = app(); if (a) a.render();
  return res;
}

async function stopLocationSharing(reason = 'DRIVER_STOPPED') {
  const res = await location.stop(reason);
  const a = app(); if (a) a.render();
  return res;
}

/* GO WAS TAPPED BUT SHARING NEVER STARTED (Bowman, 11/14: GO in the iPhone app, never asked, no fixes). The start is
   one request at GO; if it found no signal, nothing tried again. Now, on every return to the app: his departure for
   today is recorded, nothing is sharing, and he did not turn it off himself -> start it (the server refuses a closed day). */
async function startIfLeftButNotSharing() {
  if (!sharedDataEnabled() || !token() || isPracticeMode()) return null;
  const st = location.state();
  if (st.sharing) return null;
  const shape = routeShapeForSharing();
  const today = businessDayOf(Date.now());
  const r = state.readiness;
  if (!shape.routeId || shape.date !== today || !r || !r.departed || (r.delivery_date && r.delivery_date !== today)) return null;
  if (st.turned_off && st.turned_off.route_id === shape.routeId) return null;
  return startLocationSharing({ routeId: shape.routeId, date: today, startedBy: 'DEPARTED' }).catch(() => null);
}

/* LEFT THE BARN WITHOUT GO (live-track-1). Only on the route's own day, only from an hour before his barn time, only
   before any departure, only while nothing is sharing. location.checkBarn keeps the fix on the phone. */
let barnCheckBusy = false;
async function checkBarnGeofence() {
  if (barnCheckBusy || !sharedDataEnabled() || !token() || isPracticeMode()) return null;
  const a = app();
  const shape = a && a.routeShape ? a.routeShape() : null;
  if (!shape || !shape.barn || !Number.isFinite(Number(shape.barn.lat))) return null;
  const date = shape.routeDate || shape.route_date || null;
  const routeId = shape.route_id || shape.routeId || null;
  if (!routeId || !date || date !== businessDayOf(Date.now())) return null;
  const st = location.state();
  if (st.sharing) return null;
  const r = state.readiness;
  if (r && r.departed && (!r.delivery_date || r.delivery_date === date)) return null;
  const barnMin = Number(shape.starts_at_barn_min);
  if (Number.isFinite(barnMin) && typeof HSFBusinessDate !== 'undefined' && HSFBusinessDate.clock) {
    const hm = String(HSFBusinessDate.clock(Date.now()) || '').split(':');
    const nowMin = Number(hm[0]) * 60 + Number(hm[1]);
    if (Number.isFinite(nowMin) && nowMin < barnMin - 60) return null;
  }
  barnCheckBusy = true;
  try {
    const res = await location.checkBarn({ routeId, date, barn: shape.barn, departed: false });
    if (res && res.started) { const b = app(); if (b) b.render(); }
    return res;
  } finally { barnCheckBusy = false; }
}

function routeShapeForSharing() {
  try {
    const a = app();
    const shape = a && a.routeShape ? a.routeShape() : null;
    if (shape) {
      return { routeId: shape.route_id || shape.routeId || null,
               date: shape.routeDate || shape.route_date || null };
    }
  } catch { /* the app may not be up yet */ }
  const r = state.route || {};
  return { routeId: r.route_id || r.id || null, date: r.route_date || r.date || null };
}

function isPracticeMode() {
  try {
    const a = app();
    return !!(a && a.isPracticeMode && a.isPracticeMode());
  } catch { return false; }
}

async function leaveBarn({ routeId, date, leavingAnyway = false }) {
  /* THE TIME OF THE TAP IS THE FACT (OS1). A departure first tapped with no signal keeps its
     original time through every retry, including a later LEAVE ANYWAY after the server refused
     the replay, because that is when the truck actually went. An ordinary refusal at the barn
     (signal, checklist not done) keeps nothing: the driver is still standing there. */
  const prior = (state.departureQueue || []).find((q) => q.routeId === routeId && q.date === date);
  const clientDepartedAt = prior && prior.queuedOffline ? prior.clientDepartedAt : new Date().toISOString();
  /* PL-2: on a one-load day the server records load 1 starting and leaving from this departure.
     A LOAD_STARTED this phone still holds (a load opened at the barn with no signal) goes up after
     the departure, so its time travels with it and the server's row is the same fact. */
  const heldStart = (state.loadEventQueue || []).find((q) => q.routeId === routeId &&
    Number(q.loadIndex) === 1 && q.event === 'LOAD_STARTED');
  const entry = {
    routeId, date, writeKey: 'dep_' + routeId + '_' + (date || ''),
    leavingAnyway: !!leavingAnyway, clientDepartedAt,
    clientLoadStartedAt: (prior && prior.clientLoadStartedAt) || (heldStart && heldStart.clientAt) || null,
    queuedOffline: !!(prior && prior.queuedOffline), refused: false
  };
  state.departureQueue = (state.departureQueue || []).filter((q) => q !== prior).concat([entry]);
  /* WRITTEN DOWN BEFORE ANY ATTEMPT TO SEND IT, so a cold open at the barn cannot lose it. */
  saveDepartureQueue();
  /* THE CHECKLIST GOES UP FIRST (OS1 review B1). Ticks made with no signal are still on this
     phone; sending the departure ahead of them asks the server about a checklist it has not seen. */
  if (hasUnsentReadiness(date)) await flushReadiness();
  const res = await sendDeparture(entry);
  if (res.offline) {
    entry.queuedOffline = true;
    saveDepartureQueue();
    if (state.readiness) state.readiness = mergeLocalReadiness(state.readiness, date);
    toast('No signal. The time you left is saved on this phone and goes up when you have a bar');
  } else if (res.checklist_pending) {
    toast('Your checklist is still going up. The time you left is saved and goes up right after it');
  } else if (!res.ok) {
    const missing = (res.message || '').trim();
    toast(missing || 'Not ready to leave yet');
    loadReadiness(date);
  }
  const a = app();
  if (a) a.render();
  return res;
}

/* One attempt at one queued departure. Success removes it; no signal keeps it; a refusal keeps
   it only when it had been queued offline (the truck already left), marked refused so the next
   sync does not replay it, and the screen offers LEAVE ANYWAY with the original time. */
async function sendDeparture(entry) {
  const res = await requestDeparture({ routeId: entry.routeId, date: entry.date,
    writeKey: entry.writeKey, leavingAnyway: entry.leavingAnyway,
    clientDepartedAt: entry.clientDepartedAt, clientLoadStartedAt: entry.clientLoadStartedAt || null });
  if (res.ok) {
    state.departureQueue = (state.departureQueue || []).filter((q) => q !== entry &&
      !(q.routeId === entry.routeId && q.date === entry.date));
    saveDepartureQueue();
    state.readiness = { ...(state.readiness || {}), departed: true,
      departed_at: (res.data && res.data.departed_at) || entry.clientDepartedAt,
      departure_pending_sync: false };
    state.departureOutstanding = null;
    if (res.data && res.data.left_with_outstanding) {
      /* Recorded honestly, and said out loud: he left, and HSF knows what was outstanding. */
      toast('Recorded that you left, and what was still outstanding');
    }
    /* THE MOMENT WORK STARTS. Nobody has to remember to turn this on, and the
       driver is told in plain words on the home screen that it happened. */
    startLocationSharing({ routeId: entry.routeId, date: entry.date, startedBy: 'DEPARTED' });
    toast('Have a good one');
    return res;
  }
  if (res.offline) return res;
  /* The refusal's own words: `details` from driverPost (OS1 review B1). */
  const refusal = res.details || res.data || {};
  /* NOT A REFUSAL YET (OS1 review B1). The server read its copy of the checklist, and ticks this
     phone made with no signal have not reached it. The departure stays queued, unrefused, with the
     time of the tap, and goes up again right after the checklist does. Only a refusal of the
     checklist the server actually holds is final. */
  if (refusal.reason === 'DEPARTURE_CHECKLIST_INCOMPLETE' && hasUnsentReadiness(entry.date)) {
    entry.queuedOffline = true;
    entry.refused = false;
    saveDepartureQueue();
    return { ...res, checklist_pending: true };
  }
  /* THE OVERRIDE IS OFFERED, NEVER TAKEN (P2, 2026-09-20). The app does not decide that a
     driver is leaving, but when he is leaving regardless, the one thing that must not happen
     is the departure going unrecorded, because that timestamp is what his pay is worth. The
     app asks once, in plain words, and only a deliberate second tap records it. */
  if (entry.queuedOffline && refusal.may_leave_anyway) {
    entry.refused = true;
  } else {
    state.departureQueue = (state.departureQueue || []).filter((q) => q !== entry);
  }
  saveDepartureQueue();
  if (refusal.may_leave_anyway) {
    state.departureOutstanding = {
      routeId: entry.routeId, date: entry.date,
      missing: (refusal.missing || []).map((m) => m.label || m.key),
      says: (res.message || '').trim()
    };
  }
  return res;
}

/* Replayed on every sync, before the load events, like every other outbox on this phone. */
async function flushDepartures() {
  if (!sharedDataEnabled() || !(state.departureQueue || []).length) return { ok: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, offline: true };
  for (const entry of state.departureQueue.slice()) {
    if (entry.refused) continue;
    const res = await sendDeparture(entry);
    if (res.offline) return { ok: false, offline: true };
    if (res.checklist_pending) continue;
    if (!res.ok) {
      toast((res.message || '').trim() || 'The office did not take your departure. Open the checklist.');
      loadReadiness(entry.date);
    }
  }
  const a = app();
  if (a) a.renderIfIdle();
  return { ok: true };
}

/* ---------------------------------------------------------------------------
   GATE 4 — THE TRUCKLOADS (5.0H.18)

   The bands themselves are read-only here. What the phone contributes is the
   TIMING: when the driver started loading, when they said the truck matched
   the manifest, when they left, and when they got back for the reload. Those
   four stamps are what makes a later planned-versus-actual comparison possible
   at all, and they have to survive a barn with no signal — so every one is
   written to the shift first and queued, exactly like a delivery event.
   --------------------------------------------------------------------------- */
async function loadLoads(date) {
  if (!sharedDataEnabled() || state.loadsLoading) return;
  state.loadsLoading = true;
  /* Keyed by the route the phone holds as it asks, so a route that arrives later is asked about
     straight away while the same route is not asked again for a minute (loadListCheck). */
  const asked = phoneRouteNow();
  let res;
  try { res = await fetchLoads(date); } catch { res = { ok: false, offline: true }; }
  state.loadsLoading = false;
  state.loadsAttempt = { key: loadsKey(asked.routeId, asked.version), at: Date.now() };
  if (res.ok) { state.loads = res.data; state.loadsSync = 'SYNCED'; }
  else if (res.offline) state.loadsSync = 'PENDING SYNC';
  else state.loadsSync = 'BLOCKED';
  const a = app();
  if (a) a.renderIfIdle();
}

/* The write key is derived from the route, the load and the event, so a replay
   of the same confirmation is the same confirmation. */
function loadEventKey(routeId, loadIndex, event) {
  return 'rle_' + routeId + '_' + loadIndex + '_' + event;
}

async function recordLoad({ routeId, loadIndex, event, note, je = null,
  counted = null, countStartedAt = null, countCompletedAt = null,
  leftBehind = null, cause = null, woodType = null, woodSeq = null, seq = null }) {
  if (!routeId) return { ok: false, error: 'NO_ROUTE' };
  /* A truck on the road is a truck on the road, whichever button got it there. */
  if (event === 'LEFT_BARN') {
    startLocationSharing({ routeId, startedBy: 'LOAD_LEFT_BARN' });
  }
  /* MOST LOAD EVENTS HAPPEN ONCE PER LOAD, so the write key is the event. An
     EXTRA WOOD statement is a driver correcting himself — "actually about
     half" — and must be allowed to replace the earlier one rather than being
     swallowed as a duplicate, so its key carries the amount. */
  /* A BARN COUNT is keyed by what was counted, so a recount is a new fact and a
     replay of the same count is the same fact (5.0H.81F). */
  const writeKey = loadEventKey(routeId, loadIndex, event) +
    (je === null || je === undefined ? '' : ':' + je) +
    (counted === null || counted === undefined ? '' : ':n' + counted) +
    /* WHICH WOOD (wood-at-barn-1): each answer is its own fact, so a change of mind is never swallowed as a replay of
       the first one; a replay of the same answer is the same key. */
    (event === 'WOOD_LOADED' ? ':' + (woodType || '') + ':' + (woodSeq || 1) : '') +
    /* driver-undo-1: LOAD READY taken back and said again is a new fact, so the take-back count is in the key. */
    ((event === 'LOAD_REOPENED' || event === 'LOAD_CONFIRMED') && seq ? ':r' + seq : '');
  const already = state.loadEventQueue.some((q) => q.writeKey === writeKey);
  if (!already) {
    /* clientAt: the phone's time of the tap (OS1, migration 0079). The server keeps it only when
       plausible, so a LEFT_BARN flushed from the road is timed at the barn. */
    state.loadEventQueue.push({ routeId, loadIndex, event, note, je, writeKey,
      counted, countStartedAt, countCompletedAt, leftBehind, cause, woodType,
      clientAt: new Date().toISOString() });
    /* WRITTEN DOWN BEFORE ANY ATTEMPT TO SEND IT, so a refresh at a barn with no
       signal cannot lose it. */
    saveLoadEventQueue();
    /* WHERE THE PHONE WAS (barn-checkin-1): a barn tap carries one quick fix, added to the saved tap once it comes (a few
       seconds at most). No fix is not a failure: the server says NO_LOCATION and the load goes on. */
    if (BARN_TAP_EVENTS.includes(event) && !isPracticeMode()) {
      const fix = await quickFix(4000, 120000);
      const q = state.loadEventQueue.find((x) => x.writeKey === writeKey);
      if (fix && q && !q.position) { q.position = fix; saveLoadEventQueue(); }
    }
  }
  if (event === 'LOAD_DID_NOT_FIT') state.routeUpdate = 'WAITING_FOR_CONNECTION';
  const res = await flushLoadEvents();
  const a = app();
  if (a) a.render();
  return res;
}

async function flushLoadEvents() {
  if (!state.loadEventQueue.length || !sharedDataEnabled()) return { ok: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    state.loadsSync = 'PENDING SYNC';
    return { ok: false, offline: true };
  }
  const queued = state.loadEventQueue.slice();
  let repairSent = false;
  for (const q of queued) {
    const res = await recordLoadEvent(q);
    if (res.ok || (res.data && res.data.already_recorded)) {
      state.loadEventQueue = state.loadEventQueue.filter((x) => x.writeKey !== q.writeKey);
      saveLoadEventQueue();
      state.loadsSync = 'SYNCED';
      if (q.event === 'LOAD_DID_NOT_FIT') repairSent = true;
    } else if (res.offline) {
      state.loadsSync = 'PENDING SYNC';
      return { ok: false, offline: true };
    } else {
      /* A refusal needs a person, not a retry loop — but the driver has already
         loaded the truck, so the local record stands and the timing is lost
         rather than the load being blocked. */
      state.loadEventQueue = state.loadEventQueue.filter((x) => x.writeKey !== q.writeKey);
      saveLoadEventQueue();
      state.loadsSync = 'BLOCKED';
    }
  }
  /* THE REPORT HAS LANDED, so the new route is worked out on the server. Pull it
     now rather than on the next scheduled sync — the driver is at the barn
     deciding what to put on the truck. */
  if (repairSent) {
    state.routeUpdate = 'COMING';
    /* `sync` is the module-level route check. (A first version called the
       `maybeSync` closure that lives inside the boot block — out of scope here,
       so it threw, and the try/catch would have hidden that the route was never
       pulled.) */
    setTimeout(() => { sync({ manual: false }).catch(() => null); }, 1500);
  }
  return { ok: true };
}


/* ---------------------------------------------------------------------------
   THE DAY CLOSE (5.0H.66) — the one fact a Saturday ends on.

   THE BARN HAS NO SIGNAL. That is not an edge case at HSF, it is where the day
   ends every single week. So FINISH DAY cannot be a request that succeeds or
   fails; it has to be a local fact that later reaches the server.

   ORDER OF OPERATIONS, and every step of it matters:

     1. WRITE IT DOWN LOCALLY.
     2. READ IT BACK. A write to localStorage can be silently refused — a full
        disk, Private Browsing, a quota abort mid-write. If step 2 does not
        return what step 1 wrote, the driver is NOT told the day is closed,
        because it isn't.
     3. ONLY THEN tell them, and queue it for the server.

   IT LIVES IN ITS OWN KEY, not in the shift. "End shift and clear customer
   data" wipes the shift, and the close has to outlive that: a day closed at a
   barn with no bars, cleared on the way home, and synced from the driveway on
   Sunday morning is an ordinary sequence, not a corner case.

   BACKGROUND SYNC IS NOT A DEPENDENCY. This flushes on the ordinary reconnect
   path like everything else. If the browser happens to offer a background sync
   it is a bonus, never the mechanism.
   --------------------------------------------------------------------------- */

const DAYCLOSE_KEY = 'hsfDayClose_v1';

function readDayClose() {
  try { return JSON.parse(localStorage.getItem(DAYCLOSE_KEY) || 'null'); }
  catch { return null; }
}

/* Returns the stored record, or null if the write did not survive. The caller
   MUST treat null as "the day is not closed" and say so. */
function writeDayClose(rec) {
  try {
    localStorage.setItem(DAYCLOSE_KEY, JSON.stringify(rec));
  } catch (e) {
    return null;
  }
  /* THE READ-BACK. Not paranoia: a quota failure on some browsers throws, and
     on others it does not. The only way to know a fact was persisted is to go
     and get it. */
  const back = readDayClose();
  if (!back || back.write_key !== rec.write_key) return null;
  return back;
}

/* Was this day closed on this phone, and has the server heard? Everything the
   UI needs to say something true. */
function dayCloseState(routeId) {
  const rec = readDayClose();
  if (!rec) return { closed: false, synced: false, record: null };
  if (routeId && rec.route_id && rec.route_id !== routeId) {
    /* A close belonging to a different route is somebody else's day, or last
       week's. It is not this one. */
    return { closed: false, synced: false, record: null, other: rec.route_id };
  }
  /* HSF REFUSED IT, SO IT IS NOT CLOSED (driver-close-1). The phone used to keep a refused close as "closed": the
     driver read "Day closed" (Bowman, 11/14 4:51 PM) while the server still had the customer open and his day was never
     closed. A refusal the server has not since accepted is a day that is NOT closed, with the customer it names. */
  if (rec.refused && !rec.synced_at) {
    return { closed: false, synced: false, refused: true, record: rec,
      reason: rec.refused, says: rec.refused_says || 'HSF did not accept the close.',
      open_stops: Array.isArray(rec.refused_open) ? rec.refused_open : [] };
  }
  return { closed: true, synced: !!rec.synced_at, record: rec,
    pay_state: rec.pay_state || null,
    says: dayCloseSays(rec, !!rec.synced_at) };
}

/* FINISH DAY. Local first, always. */
async function closeDay({ routeId, returnKind, returnAt, returnLabel,
                          moneyHandoff, moneyNote, propertyHandoff, propertyNote,
                          stopsTotal, stopsSettled, closedAt: endAt, endNote, leaveOpen = null }) {
  /* THE OFFICIAL END (owner 2026-10-22): the driver confirms when his day ended (his last event, or a time he typed
     with a reason) and that is the close time pay runs to. Never later than now. */
  const endMs = Date.parse(endAt || '');
  const closedAt = Number.isFinite(endMs) && endMs <= Date.now() + 2 * 60000 ? new Date(endMs).toISOString() : new Date().toISOString();
  const rec = {
    route_id: routeId || '',
    closed_at: closedAt,
    return_kind: returnKind || 'NOT_RECORDED',
    return_at: returnAt || null,
    return_label: returnLabel || '',
    money_handoff: moneyHandoff || null,
    money_note: moneyNote || '',
    property_handoff: propertyHandoff || null,
    property_note: propertyNote || '',
    stops_total: stopsTotal == null ? null : Number(stopsTotal),
    stops_settled: stopsSettled == null ? null : Number(stopsSettled),
    end_note: endNote || '',
    /* move-stop-1: stops he leaves open ("The office moved these / I'm not doing them"): still owed, the office told. */
    leave_open: leaveOpen && Array.isArray(leaveOpen.stopIds) && leaveOpen.stopIds.length
      ? { stop_ids: leaveOpen.stopIds.map(String), why: leaveOpen.why === 'NOT_DOING' ? 'NOT_DOING' : 'OFFICE_MOVED' } : null,
    /* Derived once, here, so a replay is the same close however many times the
       queue delivers it. */
    write_key: 'dayclose:' + (routeId || 'local') + ':' + closedAt,
    synced_at: null
  };

  const stored = writeDayClose(rec);
  if (!stored) {
    /* THE ONE CASE WHERE THE DRIVER IS NOT TOLD THE DAY IS CLOSED. Saying so
       would be a promise the phone cannot keep: a force-quit would lose it and
       nobody would ever know the day had been finished. */
    return { ok: false, reason: 'LOCAL_WRITE_FAILED',
      says: 'This phone could not save the closeout, so the day is NOT closed. ' +
            'Free up some space and try again, or tell the Operator.' };
  }

  state.dayClose = stored;
  /* THE STOPS GO UP BEFORE THE CLOSE (driver-close-1): a finish still in the outbox would otherwise reach HSF after
     the close it is needed for, and the close would be refused over a stop the phone has already finished. */
  await flushQueueBriefly();
  const res = await flushDayClose({ force: true });
  const a = app();
  if (a) a.renderIfIdle();
  /* A REFUSAL IS NOT A CLOSE (driver-close-1). This returned ok: true whatever the server said, and the driver was told
     "Day closed on this phone" about a day HSF had refused. Offline is still a close (the barn has no signal); a
     refusal is not, and the caller is told who is still open. */
  if (res && res.refused) {
    return { ok: false, refused: res.refused, says: res.says || 'HSF did not accept the close.',
      open_stops: res.open_stops || [], record: readDayClose() || stored };
  }
  return { ok: true, record: readDayClose() || stored, synced: !!(res && res.synced),
    says: dayCloseSays(readDayClose() || stored, !!(res && res.synced)) };
}

/* WHAT THE PHONE IS ALLOWED TO SAY ABOUT PAY (5.0H.75).
 *
 * Four states and not one of them is "PAID". Bray records an actual payment;
 * the phone must never promise money on his behalf, and a driver who reads
 * PAID on his phone and is not paid on Monday has been lied to by the app.
 *
 *   not synced        the server has not been told the day is closed, so
 *                     nothing has been sent for review and saying otherwise
 *                     would be a promise the phone cannot keep;
 *   READY_TO_PAY      the back office has the amount;
 *   anything else     it is closed and the pay side has not caught up. The
 *                     driver is not shown a repair instruction: that is Bray's
 *                     job and there is nothing the driver can do about it. */
export function dayCloseSays(rec, synced) {
  if (!synced) return 'DAY CLOSED ON THIS PHONE — WAITING TO SYNC';
  const st = rec && rec.pay_state;
  if (st === 'READY_TO_PAY' || st === 'PAID' || st === 'PARTIAL') {
    return 'DAY CLOSED — PAY SENT FOR REVIEW';
  }
  if (st) return 'DAY CLOSED — PAY REVIEW PENDING';
  /* An older local close, from before this was stored. It is genuinely synced
     and the phone genuinely does not know the rest. */
  return 'DAY CLOSED';
}

/* Sends it once. A close that is already synced does nothing; a close the
   server has already recorded (duplicate) counts as synced, because it is. */
async function flushDayClose({ force = false } = {}) {
  const rec = readDayClose();
  if (!rec || rec.synced_at) return { ok: true, synced: !!(rec && rec.synced_at) };
  /* A REFUSED CLOSE IS ASKED AGAIN, NOT HAMMERED (driver-close-1). It goes up again on its own (the office may have
     finished the stop: "Driver says delivered"), at most every two minutes from the ordinary flush; FINISH DAY and an
     answered customer ask at once. */
  if (rec.refused && !force && Date.now() - (Date.parse(rec.refused_at || '') || 0) < 2 * 60000) {
    return { ok: false, synced: false, refused: rec.refused, says: rec.refused_says || '',
      open_stops: rec.refused_open || [], waiting: true };
  }
  if (!sharedDataEnabled()) return { ok: false, synced: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, synced: false, offline: true };
  }
  if (!rec.route_id) {
    /* A hand-entered day has no server route. It is genuinely closed on this
       phone and there is nothing to send; saying WAITING TO SYNC for ever
       would be a lie about a queue that does not exist. */
    const done = { ...rec, synced_at: rec.closed_at, no_server_route: true };
    writeDayClose(done); state.dayClose = done;
    return { ok: true, synced: true, local_only: true };
  }

  let res;
  try {
    res = await postDayClose({
      route_id: rec.route_id, closed_at: rec.closed_at,
      return_kind: rec.return_kind, return_at: rec.return_at,
      return_label: rec.return_label,
      money_handoff: rec.money_handoff, money_note: rec.money_note,
      property_handoff: rec.property_handoff, property_note: rec.property_note,
      stops_total: rec.stops_total, stops_settled: rec.stops_settled,
      end_note: rec.end_note || '',
      ...(rec.leave_open ? { leave_open: rec.leave_open } : {}),
      write_key: rec.write_key
    });
  } catch (e) {
    return { ok: false, synced: false, offline: true };
  }
  if (res && res.offline) return { ok: false, synced: false, offline: true };

  if (res && res.ok && res.data && res.data.recorded) {
    /* ---- WHAT HAPPENED TO HIS PAY (5.0H.75) ------------------------------
     *
     * The server has returned `pay` and `pay_says` since 5.0H.73 and this
     * function threw them away, so the phone said "Day closed." and the
     * release report claimed the driver saw PAY SENT FOR REVIEW. He did not.
     * That was an overclaim and this is the fix.
     *
     * It is STORED, not recomputed, because the phone cannot know whether the
     * back office managed to create the pay record — only the server does. It
     * is stored on the close so it survives a force-quit, which is the whole
     * reason the close is written locally in the first place. */
    const done = { ...rec, synced_at: new Date().toISOString(),
      pay_state: (res.data.pay && res.data.pay.state) || null,
      pay_says: res.data.pay_says || null,
      /* An earlier refusal is over: HSF accepted this close (driver-close-1). */
      refused: null, refused_says: null, refused_open: null, refused_at: null };
    writeDayClose(done); state.dayClose = done;
    return { ok: true, synced: true, duplicate: !!res.data.duplicate,
      pay_state: done.pay_state };
  }
  /* A REFUSAL IS NOT A RETRY. The server said the close records something
     untrue — an open stop, a hand-off with no place. The local close stands so
     the driver has not lost their evening, and the reason is kept so the app
     can say what is missing rather than spinning against a server that will
     never accept it. */
  if (res && !res.offline && res.error && res.error !== 'DEVICE_NOT_AUTHORIZED') {
    /* WHY, AND WHO (driver-close-1): the server's own reason (STOPS_UNRESOLVED, RETURN_NOT_CONFIRMED...) and the open
       customers by name, so the app can ask "Did you deliver <name>?" instead of saying the day is closed. */
    const d = res.details || {};
    const held = { ...rec, refused: d.reason || res.error,
                   refused_says: res.message || '',
                   refused_open: Array.isArray(d.open_stops) ? d.open_stops : [],
                   refused_at: new Date().toISOString() };
    writeDayClose(held); state.dayClose = held;
    return { ok: false, synced: false, refused: held.refused, says: held.refused_says, open_stops: held.refused_open };
  }
  return { ok: false, synced: false };
}

/* THE OUTBOX, SENT BEFORE A CLOSE, BUT NEVER WAITED ON FOR LONG (driver-close-1). The barn's one bar can hold a request
   open for minutes; FINISH DAY must still answer the driver. Six seconds, then the close is asked anyway (the outbox goes
   on in the background and the next flush sends the close after it). */
async function flushQueueBriefly(ms = 6000) {
  if (!queue || !sharedDataEnabled()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  let timer = null;
  try {
    await Promise.race([queue.flush().catch(() => null), new Promise((r) => { timer = setTimeout(r, ms); })]);
  } catch { /* the close is asked either way */ } finally { if (timer) clearTimeout(timer); }
}

/* "DID YOU DELIVER <NAME>?" (driver-close-1, Bowman and Sawyer 11/14).

   HSF refused the close because a stop the phone thinks is finished is still open on the server: the delivery, the
   photo and the cash are there, the COMPLETE from FINISH STOP is not. The driver answers for that customer here.

     DELIVERED      the missing COMPLETE goes through the ordinary outbox, id `late-COMPLETE-<stop>`, with what the
                    phone knows about the stop (the caller's payload) and `late_confirm`. Its time is when he answered,
                    and it is labelled as carrying no observed timing, so no speed figure is ever made from it
                    (functions/_lib/stop-settle.mjs). A REVIEW_STATUS goes with it when the phone holds the answer.
                    A COMPLETE already waiting in the outbox IS the finish: it is sent, never doubled.
     NOT DELIVERED  nothing is finished. An EXCEPTION tells the office, in words, and the stop stays open for a person.

   Then the outbox is sent and the close is asked again at once; it closes when HSF has the stop. */
async function answerOpenStop({ routeStopId, delivered, completePayload = null, reviewStatus = null, name = '' } = {}) {
  const id = String(routeStopId || '').trim();
  if (!id) return { ok: false, reason: 'NO_STOP' };
  if (!sharedDataEnabled() || !queue) return { ok: false, reason: 'UNPAIRED' };
  const stop = { sharedStopId: id };
  const at = new Date().toISOString();
  if (delivered) {
    let waiting = false;
    try { waiting = queue.pending().some((e) => e.route_stop_id === id && e.event_type === 'COMPLETE'); } catch { waiting = false; }
    if (!waiting) {
      if (reviewStatus && reviewStatus.outcome) {
        mirror('REVIEW_STATUS', stop, reviewStatus, { eventId: 'late-REVIEW_STATUS-' + id });
      }
      const r = mirror('COMPLETE', stop, { ...(completePayload || {}), late_confirm: true, source: 'DAY_CLOSE_REFUSED',
        timing: 'NOT_OBSERVED', confirmed_at: at }, { eventId: 'late-COMPLETE-' + id });
      if (!r || !r.durable) return { ok: false, reason: 'NOT_SAVED' };
    }
  } else {
    const r = mirror('EXCEPTION', stop, { severity: 'WARN', type: 'DRIVER_SAYS_NOT_DELIVERED',
      message: (name || 'This customer') + ' was NOT delivered, the driver says, when HSF refused his FINISH DAY ' +
        'because the stop was still open. Settle the stop (the order sheet) so his day can close.' },
      { eventId: 'late-EXCEPTION-' + id });
    if (!r || !r.durable) return { ok: false, reason: 'NOT_SAVED' };
  }
  /* The answer is kept on the close, so the screen says what he said until HSF has it. */
  const rec = readDayClose();
  if (rec) {
    const kept = writeDayClose({ ...rec, answers: { ...(rec.answers || {}), [id]: delivered ? 'DELIVERED' : 'NOT_DELIVERED' } });
    if (kept) state.dayClose = kept;
  }
  await flushQueueBriefly();
  const close = rec ? await flushDayClose({ force: true }) : null;
  const a = app();
  if (a) a.renderIfIdle();
  return { ok: true, closed: !!(close && close.synced), refused: (close && close.refused) || null,
    open_stops: (close && close.open_stops) || [], offline: !!(close && close.offline) };
}

/* "THE OFFICE MOVED IT / I'M NOT DOING IT" (move-stop-1), answered for a customer HSF named when it refused FINISH DAY. The
   stop is added to the close's leave_open (nothing is recorded on the stop itself: no event, no money), the answer is kept
   on the close so the screen says it, and the close is asked again at once. HSF accepts it for a stop with nothing
   delivered, paid or finished on it, and tells the office by name. */
async function leaveOpenStop({ routeStopId, why = 'OFFICE_MOVED' } = {}) {
  const id = String(routeStopId || '').trim();
  if (!id) return { ok: false, reason: 'NO_STOP' };
  const rec = readDayClose();
  if (!rec) return { ok: false, reason: 'NO_CLOSE' };
  const prev = rec.leave_open && Array.isArray(rec.leave_open.stop_ids) ? rec.leave_open.stop_ids : [];
  const kept = writeDayClose({ ...rec,
    leave_open: { stop_ids: [...new Set([...prev, id])], why: why === 'NOT_DOING' ? 'NOT_DOING' : 'OFFICE_MOVED' },
    answers: { ...(rec.answers || {}), [id]: 'LEFT_OPEN' } });
  if (!kept) return { ok: false, reason: 'NOT_SAVED' };
  state.dayClose = kept;
  await flushQueueBriefly();
  const close = await flushDayClose({ force: true });
  const a = app();
  if (a) a.renderIfIdle();
  return { ok: true, closed: !!(close && close.synced), refused: (close && close.refused) || null,
    open_stops: (close && close.open_stops) || [], offline: !!(close && close.offline) };
}

/* ONE ORDERED FLUSH AT A TIME (OS1 review B1). Readiness first, then departures, then load
   events, each awaited, so a departure is only ever asked about after every checklist tick this
   phone holds has been sent. A second caller while one is running shares it. */
let barnFlush = null;
function flushBarnOutboxes() {
  if (barnFlush) return barnFlush;
  barnFlush = (async () => {
    try { await flushCheckins(); } catch { /* retried on the next sync */ }
    try { await flushReadiness(); } catch { /* retried on the next sync */ }
    try { await flushDepartures(); } catch { /* retried on the next sync */ }
    try { await flushLoadEvents(); } catch { /* retried on the next sync */ }
    try { await flushDayTruck(); } catch { /* retried on the next sync */ }
    try { await flushOnTime(); } catch { /* retried on the next sync */ }
    return { ok: true };
  })().finally(() => { barnFlush = null; });
  return barnFlush;
}

/* The phone's business day (Georgia), from the one shared rule. */
function bizTodayNow() {
  try { return (typeof HSFBusinessDate !== 'undefined' && HSFBusinessDate.today) ? HSFBusinessDate.today() : ''; }
  catch { return ''; }
}

/* TODAY'S ROUTE IS WAITING BEHIND AN UNFINISHED EARLIER DAY (stale-route-1). The server offers a later, different
   route, the phone's own day is before today, and the old day could not be let go on its own (a started stop is
   still open on it). Home and Help say so and offer "Get today's route"; null otherwise. */
function pendingNewDay() {
  try {
    if (!state.pendingPlan) return null;
    const a = app();
    const shift = a && a.getShift ? a.getShift() : null;
    const { remote, plan } = state.pendingPlan;
    if (!shift || !heldDayBehind(shift, remote, plan, bizTodayNow())) return null;
    const lr = shift.sharedRoute || {};
    const open = (shift.stops || []).filter((x) => x && x.status === 'PENDING').length;
    return { date: String(remote.route.route_date), heldDate: String(lr.route_date || lr.routeDate || ''),
      heldOpen: open, stops: (remote.stops || []).length };
  } catch { return null; }
}

/* "GET TODAY'S ROUTE" (stale-route-1). The tap is the driver's answer: an earlier day still on the phone, finished
   or not, gives way to the route HSF has for him now. Only a day BEFORE today is ever given up this way
   (replaceFinishedDayPlan, driverTapped); a route in progress today is not. Unsent events, messages and the
   close-out keep their own storage. With nothing waiting, it is the ordinary route check, asked for by hand. */
async function takeTodayRoute() {
  if (state.pendingPlan && pendingNewDay()) {
    const a = app();
    const shift = a && a.getShift ? a.getShift() : null;
    const { remote, plan } = state.pendingPlan;
    const rep = shift ? replaceFinishedDayPlan(shift, remote, plan, {
      today: bizTodayNow(), dayClosed: (id) => { try { return !!dayCloseState(id).closed; } catch { return false; } },
      driverTapped: true }) : null;
    if (rep) {
      apply(remote, rep);
      state.routeUpdate = '';
      reportAcceptance(remote.route_id || (remote.route && remote.route.route_id) || null,
        remote.version || (remote.route && remote.route.version) || null, 'APPLIED');
      toast(newDayWords(remote));
      return { ok: true, action: 'INSTALLED', updated: true, newDay: true };
    }
  }
  return sync({ manual: true, takeToday: true });
}

/* "Today's route", or the day it is for when that is later. */
function newDayWords(remote) {
  const d = String((remote && remote.route && remote.route.route_date) || '');
  const t = bizTodayNow();
  return (!d || !t || d <= t) ? 'New day \u2014 today\u2019s route is on your phone'
    : 'Your next route is on your phone';
}

async function sync({ manual = false, nextAfterClose = false, takeToday = false } = {}) {
  if (!sharedDataEnabled()) return { ok: false, error: 'NOT_PAIRED' };
  const a = app();
  if (!a) return { ok: false, error: 'NO_APP' };
  if (state.syncing) return { ok: false, error: 'BUSY' };
  /* PRACTICE NEVER TOUCHES THE ROUTE (route-merge-fix-1, Driver 4.26.9 / v97). While Practice is open getShift() is
     the Practice shift: a plan worked out against it adds every customer of the real day, and when it waited for a
     tap it was accepted later onto the REAL shift. Rhett's phone, Sat 2026-10-24 to Sun 10-25: 4, 8, 6, 10, 14 stops
     for a 4-stop route, his first customer three times. The route is checked when he is back on his day. */
  if (isPracticeMode()) {
    if (manual) toast('Practice is open. Your route is checked when you leave Practice.');
    return { ok: false, error: 'PRACTICE' };
  }
  state.syncing = true;

  /* A PHONE THAT ALREADY HOLDS A ROUTE WITH A STRAY STOP IN IT (livefix-3-store-4). The route on the server
     is unchanged, so the plan says UP TO DATE and nothing would ever be applied: the stray stop typed on
     another day is taken off here, before asking, and with no signal too. Started stops are never touched. */
  try {
    const held = a.getShift();
    if (held && held.sharedRoute) {
      const pruned = pruneStaleLocalStops(held);
      if (pruned.dropped > 0) a.replaceStops(pruned.stops);
    }
  } catch { /* a tidy-up never blocks a sync */ }

  let shift = a.getShift();
  /* ALWAYS LET GO OF THE BUSY FLAG (route-rollover-1, 2026-11-23). A throw or a reject inside the route check used to
     leave state.syncing true, and every sync after it — open, return, the hourly check, the driver's own tap —
     answered BUSY until the app was killed. A failed check is now an ordinary failed check. */
  let result;
  try {
    result = await checkForAssignedRoute(shift);
  } catch (e) {
    result = { ok: false, error: 'SYNC_FAILED', message: String((e && e.message) || e) };
  } finally {
    state.syncing = false;
  }
  if (!result || typeof result !== 'object') result = { ok: false, error: 'SYNC_FAILED' };
  /* THE ACTIVE PRICE LIST (price-calc-1): kept on the phone for Help's Order calculator and Practice, whatever the
     route answer was. A stop is never priced from it; each stop keeps its own revision. */
  try { if (result && result.activeStandards && a.setLiveStandards) a.setLiveStandards(result.activeStandards); } catch { /* never blocks a sync */ }
  /* Anything typed with no signal goes up on the next successful sync. */
  flushTruckDraft();
  flushCorrections();
  /* THE BARN, IN THE ORDER IT HAPPENED (OS1 review B1): the checklist, then the departure it
     allowed, then the load timings. Fired together, the departure reached the server before the
     ticks made with no signal and was refused against a checklist the server had not seen. */
  if (!(result && result.offline)) await flushBarnOutboxes();

  if (!result.ok) {
    state.lastResult = result;
    if (result.offline) {
      if (manual) toast('OFFLINE — using the last downloaded route');
      return { ok: false, offline: true };
    }
    if (result.error === 'DEVICE_NOT_AUTHORIZED') {
      markRevoked();
      return { ok: false, error: 'DEVICE_NOT_AUTHORIZED' };
    }
    if (result.error === 'NO_ROUTE_ASSIGNED') {
      /* Say so plainly and NEVER erase what is already on the phone. "Not sent
         yet" and "no route" are different sentences (5.0H.81): on 2026-09-12
         the Operator had a draft all morning and the phone implied nobody was
         coming. */
      state.routeCheck = { at: Date.now(), server: result.draftPending ? 'DRAFT' : 'NONE',
        draftDate: result.draftDate || null };
      if (manual) toast(result.draftPending
        ? 'Mr. Ashcroft has not sent your route yet. It is still being planned.'
        : 'No route is assigned to you yet');
      return { ok: false, error: 'NO_ROUTE_ASSIGNED', draftPending: !!result.draftPending };
    }
    if (manual) toast('Sync failed: ' + (result.error || 'unknown'));
    return result;
  }

  /* THE PLAN IS WORKED OUT AGAINST THE PHONE AS IT IS NOW (route-merge-fix-1). The one checkForAssignedRoute made
     is from before the barn outboxes were flushed; in that gap another sync (open, return, a push, a recovery) can
     have changed the stops, and a plan from before it would put its customers on the phone a second time. */
  if (isPracticeMode()) return { ok: false, error: 'PRACTICE' };
  shift = a.getShift();
  const plan = planRouteSync(shift, result.remote);
  state.lastResult = { ok: true, plan };
  state.routeCheck = { at: Date.now(), server: 'ROUTE',
    routeId: (result.remote && (result.remote.route_id || (result.remote.route && result.remote.route.route_id))) || null,
    date: (result.remote && result.remote.route && result.remote.route.route_date) || null,
    version: (result.remote && (result.remote.version || (result.remote.route && result.remote.route.version))) || null };
  try { localStorage.setItem(LASTSYNC_KEY, new Date().toISOString()); } catch {}

  /* A CORRECTION THE OPERATOR HAS NOW DECIDED (P2R, 2026-09-21).
     The route diff compares customers, their order and their loads — not their
     item lines — so an APPROVED correction arrives as "up to date" and would
     otherwise never reach the stop. Any stop this phone marked as waiting whose
     server copy is no longer waiting takes the server's decided version: the
     corrected lines and amount if it was approved, the original if it was not. */
  reconcileDecidedCorrections(result.remote);
  /* A VERIFIED OR CORRECTED ADDRESS since the download (address-truth-1): copied onto the held stops of this same route on
     every sync, whatever else the sync decides. Never a prompt. */
  refreshNavFacts(result.remote);
  /* A NOTE OR A PHOTO ADDED SINCE THE DOWNLOAD (order-photos-1): the same, for the order's changed notes / placement and
     its photos. Every held stop of this route, started ones too; never a prompt. Then the photos are saved on the phone. */
  refreshLiveFacts(result.remote);

  if (plan.action === 'UP_TO_DATE') {
    refreshRouteFacts(result.remote);
    if (manual) toast('Route is up to date');
    return { ok: true, action: 'UP_TO_DATE' };
  }

  /* THE SAME ROUTE WITH A CUSTOMER LISTED MORE THAN ONCE (route-merge-fix-1): nothing changed on the server, so
     there is no decision to ask for. The extra copies come off; every recorded tap stays on the copy kept. */
  if (plan.action === 'REPAIR_DUPLICATES') {
    apply(result.remote, plan);
    state.routeUpdate = '';
    toast('Route fixed \u2014 each customer is on your list once');
    return { ok: true, action: 'REPAIRED', duplicates: plan.duplicates || 0 };
  }

  /* A DAY THAT IS OVER IS NOT WORK IN PROGRESS (4.20.3, livefix-2, 2026-10-11; stale-route-1, 2026-10-23).

     An update waits for a tap because a route that rearranges itself under somebody mid-delivery is worse
     than a stale one. That protection held Warrick's phone on Saturday's route all of Sunday (livefix-2), and on
     10/23 held Conrad's on Tuesday all of Friday: Tuesday was done and closed, but closed on another phone, so
     this one still counted its delivered stops as "started". When the route on the server is a LATER day than
     the one on the phone and the phone's own day is before today, the old day goes when it was closed (here or
     on HSF), when every stop of it is finished, or when none of it was started (replaceFinishedDayPlan). Checked
     first, so a new day always starts clean (replaceStops: no old start, return or loads carried over). What is
     not in the shift stays: the closeout record, the unsent events and the unsent messages have their own
     storage. A started stop still open on an earlier day is never let go without the driver's tap. */
  const replacement = replaceFinishedDayPlan(shift, result.remote, plan, {
    today: bizTodayNow(),
    dayClosed: (id) => { try { return !!dayCloseState(id).closed; } catch { return false; } },
    /* The driver tapped "Prepare for <next day>" on a day he has closed (driver-walkthrough-fixes-1). */
    allowToday: !!nextAfterClose,
    /* The driver tapped "Get today's route" (stale-route-1). */
    driverTapped: !!takeToday
  });
  if (replacement) {
    apply(result.remote, replacement);
    state.pendingPlan = null;
    state.routeUpdate = '';
    toast(newDayWords(result.remote));
    return { ok: true, action: 'INSTALLED', updated: true, newDay: true, why: replacement.newDayWhy };
  }

  /* THE OFFICE MOVED STOPS TO ANOTHER DRIVER, AND NOTHING ELSE CHANGED (move-stop-1, Desmond 11/22: the handed-off stops
     stayed open on his phone and FINISH DAY could not close). Every stop that stays is exactly as it was, so this is
     applied at once whatever he has started, and Home says which customers went (shift.movedAwayNotice) until he taps OK. */
  if (officeRemovalOnly(shift, result.remote, plan)) {
    const away = movedAwayOf(result.remote);
    const gone = (plan.remove || []).map((r) => ({ order_id: String(r.local.sharedOrderId),
      name: r.local.name || r.local.address || 'A customer', to: away.get(String(r.local.sharedOrderId)) || null }));
    apply(result.remote, plan);
    const sh = a.getShift();
    sh.movedAwayNotice = [...(Array.isArray(sh.movedAwayNotice) ? sh.movedAwayNotice : []), ...gone.map((g) => ({ ...g, at: Date.now() }))];
    if (a.saveShift) a.saveShift();
    state.routeUpdate = '';
    reportAcceptance(result.remote.route_id || (result.remote.route && result.remote.route.route_id) || null,
      result.remote.version || (result.remote.route && result.remote.route.version) || null, 'APPLIED');
    toast(gone.length === 1 ? gone[0].name + ' is going to another driver. It is off your route.'
      : gone.length + ' stops are going to another driver. They are off your route.');
    a.render();
    return { ok: true, action: 'INSTALLED', updated: true, movedAway: gone.length };
  }

  /* A first install with nothing started can be applied straight away — there
     is nothing to disturb. */
  /* A NEWER ROUTE BEFORE ANY WORK HAS STARTED IS NOT A DECISION (5.0H.81).

     `INSTALL` is the first download; `UPDATE_AVAILABLE` is a changed day. Both
     used to be treated the same only in the first case, so a driver who had
     the route already was asked to approve every change the Operator made
     before he left the barn — including the ones made to fix his day. Nothing
     of his can be lost while nothing has started, so it installs and says so.
     The moment a stop is started, an update waits for a tap: a route that
     rearranges itself under somebody mid-delivery is worse than a stale one. */
  if ((plan.action === 'INSTALL' || plan.action === 'UPDATE_AVAILABLE') && !anyStopStarted(shift)) {
    const hadRoute = !!(shift.sharedRoute && shift.sharedRoute.routeId);
    apply(result.remote, plan);
    state.routeUpdate = '';
    /* SAME CUSTOMERS, NEW ORDER OR RELOAD (P2R): said plainly. A count of
       "changed" stops is accurate and tells a driver at the barn nothing. */
    const sameCustomers = !(plan.add || []).length && !(plan.remove || []).length;
    toast(hadRoute
      ? (sameCustomers ? 'ROUTE UPDATED — we\u2019ve adjusted your remaining stops'
                       : 'ROUTE UPDATED — ' + (plan.add.length + (plan.update ? plan.update.length : 0)) + ' stop(s)')
      : 'Route downloaded — ' + plan.add.length + ' stop(s), nothing to retype');
    return { ok: true, action: 'INSTALLED', updated: hadRoute };
  }

  /* Anything else waits for an explicit tap. */
  state.pendingPlan = { remote: result.remote, plan };

  /* TELL THE OFFICE THE PHONE HAS IT (5.0H.59, Phase 2B).
   *
   * `ON THEIR PHONE, WAITING` has existed since 5.0H.57 — in the migration, in
   * the API, and in both readers on the Operator side — and nothing ever sent
   * it. `reportAcceptance` had exactly one call site and it hard-coded APPLIED.
   *
   * The cost was paid by the driver doing everything right. A phone that had
   * fetched the new route and was correctly holding it until a safe boundary
   * showed on the Operator's board as DRIVER HAS OLDER VERSION, and twelve
   * minutes later asked Harlan to ring him about a route already on his phone. */
  reportAcceptance(
    result.remote.route_id || (result.remote.route && result.remote.route.route_id) || null,
    result.remote.version || (result.remote.route && result.remote.route.version) || null,
    'WAITING');

  a.render();
  if (manual) toast('UPDATED ROUTE AVAILABLE — review it before accepting');
  return { ok: true, action: 'UPDATE_AVAILABLE' };
}

/* THE SAME ROUTE, A FACT ADDED SINCE IT WAS DOWNLOADED (release-c-1). A phone that already holds tonight's route at its
   approved version is "up to date" and never re-applies it, so a route-level fact this release sends for the first
   time (the barn time) is copied onto the held route here. Stops are never touched. */
function refreshRouteFacts(remote) {
  const a = app();
  if (!a || !remote || !remote.route) return;
  const shift = a.getShift();
  const held = shift && shift.sharedRoute;
  if (!held || (held.route_id || held.routeId) !== remote.route.route_id) return;
  const facts = routeShapeFromRemote(remote);
  const contactSame = JSON.stringify(held.ownerContact || null) === JSON.stringify(facts.ownerContact || null);
  /* loading-clarity-1: the trailer answer changes during the day without a new route version. */
  const loadingSame = JSON.stringify(held.loading || null) === JSON.stringify(facts.loading || null);
  if (held.barnStartMin === facts.barnStartMin && held.barnStartClock === facts.barnStartClock && contactSame && loadingSame) return;
  held.loading = facts.loading || null;
  held.barnStartMin = facts.barnStartMin;
  held.barnStartClock = facts.barnStartClock;
  /* wood-early-1: Bray's number, saved in the Operator after this route reached the phone. */
  held.ownerContact = facts.ownerContact || null;
  if (a.saveShift) a.saveShift();
  if (a.renderIfIdle) a.renderIfIdle();
}

function refreshNavFacts(remote) {
  try {
    const a = app();
    if (!a || !remote || !remote.route) return;
    const shift = a.getShift();
    const held = shift && shift.sharedRoute;
    if (!held || (held.route_id || held.routeId) !== remote.route.route_id) return;
    if (refreshStopNav(shift.stops, remote) > 0) {
      if (a.saveShift) a.saveShift();
      if (a.renderIfIdle) a.renderIfIdle();
    }
  } catch { /* a map point refresh never blocks a sync */ }
}

/* order-photos-1: notes / placement changed after approval and the order's photos, copied onto the held stops of the
   same route on every sync (refreshStopLive). A note update that is new to this phone is said once, by name. */
function refreshLiveFacts(remote) {
  try {
    const a = app();
    if (!a || !remote || !remote.route || isPracticeMode()) return;
    const shift = a.getShift();
    const held = shift && shift.sharedRoute;
    if (!held || (held.route_id || held.routeId) !== remote.route.route_id) { cacheOrderPhotosSoon(); return; }
    const r = refreshStopLive(shift.stops, remote);
    if (r.changed > 0) {
      if (a.saveShift) a.saveShift();
      if (a.renderIfIdle) a.renderIfIdle();
    }
    const open = r.notesNew.filter((ls) => !ls.status || ls.status === 'PENDING');
    if (open.length) {
      const who = open.map((ls) => String(ls.name || '').trim().split(/\s+/)[0]).filter(Boolean);
      toast('HSF updated the note for ' + (who.length === 1 ? who[0] : open.length + ' customers') + '. It is on the stop.');
    }
  } catch { /* a live-facts refresh never blocks a sync */ }
  cacheOrderPhotosSoon();
}

/* =============================================================
   THE CUSTOMER'S PHOTOS, SAVED ON THIS PHONE (order-photos-1, Driver 4.29.0 / hsf-driver-v106)

   Half these driveways have no signal, so a photo of where to stack is worth nothing if it only loads online. Every
   photo on the held route is fetched once with the device token and kept in its own Cache Storage bucket,
   "hsf-order-photos" (the service worker keeps that one across app updates; it never serves it to anything but this
   code). Photos of customers no longer on the phone's route are deleted from it: a customer's yard is not kept on a
   driver's phone after the day. The screen draws a photo from an object URL made from the saved bytes, so nothing
   with a token is ever put in an <img> address. Practice never touches it.
   ============================================================= */
const PHOTO_CACHE = 'hsf-order-photos';
const photoKey = (id) => (typeof location !== 'undefined' ? location.origin : '') + '/__hsf-order-photo/' + encodeURIComponent(id);
const photoObjectUrls = new Map();     /* photo id -> object URL for this page */
const photoState = { expected: 0, saved: 0, missing: [], running: false, again: false, at: 0 };
function heldOrderPhotos() {
  const a = app();
  const shift = a && a.getShift ? a.getShift() : null;
  const out = new Map();
  for (const s of (shift && Array.isArray(shift.stops) ? shift.stops : [])) {
    for (const p of (s && Array.isArray(s.orderPhotos) ? s.orderPhotos : [])) if (p && p.id && p.url) out.set(p.id, p);
  }
  return out;
}
/* The photo store, by its own fixed name (never an app generation: the service worker's rule about generations does not
   apply, and it keeps this one). Only a WRITE creates it; a read asks whether it exists first, so looking never makes an
   empty store (stale-page-cache.test.mjs). */
async function photoCache(create = false) {
  try {
    if (typeof caches === 'undefined' || !caches.open) return null;
    if (!create && caches.has && !(await caches.has(PHOTO_CACHE))) return null;
    return await caches.open(PHOTO_CACHE);
  } catch { return null; }
}
let photoTimer = null;
function cacheOrderPhotosSoon() {
  if (photoTimer) return;
  photoTimer = setTimeout(() => { photoTimer = null; cacheOrderPhotos().catch(() => {}); }, 60);
}
async function cacheOrderPhotos() {
  if (isPracticeMode()) return photoState;
  if (photoState.running) { photoState.again = true; return photoState; }
  photoState.running = true;
  try {
    const want = heldOrderPhotos();
    const cache = await photoCache(want.size > 0);
    let saved = 0;
    const missing = [];
    for (const [id, p] of want) {
      let hit = cache ? await cache.match(photoKey(id)).catch(() => null) : null;
      if (!hit && sharedDataEnabled() && !(typeof navigator !== 'undefined' && navigator.onLine === false)) {
        const res = await fetchOrderPhoto(p.url);
        if (res && res.ok) {
          const blob = await res.blob().catch(() => null);
          if (blob && blob.size) {
            const copy = new Response(blob, { headers: { 'Content-Type': blob.type || res.headers.get('Content-Type') || 'image/jpeg' } });
            if (cache) await cache.put(photoKey(id), copy).catch(() => null);
            if (!photoObjectUrls.has(id)) photoObjectUrls.set(id, URL.createObjectURL(blob));
            hit = true;
          }
        }
      }
      if (hit || photoObjectUrls.has(id)) saved += 1; else missing.push(id);
    }
    /* A customer who is no longer on this phone's route takes his photos with him. */
    if (cache) {
      const keys = await cache.keys().catch(() => []);
      for (const k of keys) {
        const m = /\/__hsf-order-photo\/([^/?#]+)$/.exec(k.url || '');
        const id = m ? decodeURIComponent(m[1]) : null;
        if (!id || !want.has(id)) {
          await cache.delete(k).catch(() => null);
          if (id && photoObjectUrls.has(id)) { try { URL.revokeObjectURL(photoObjectUrls.get(id)); } catch {} photoObjectUrls.delete(id); }
        }
      }
    }
    const before = photoState.saved + '/' + photoState.expected;
    photoState.expected = want.size; photoState.saved = saved; photoState.missing = missing; photoState.at = Date.now();
    const a = app();
    if (before !== saved + '/' + want.size && a && a.renderIfIdle) a.renderIfIdle();
  } finally {
    photoState.running = false;
    if (photoState.again) { photoState.again = false; cacheOrderPhotosSoon(); }
  }
  return photoState;
}
/* The object URL to draw a photo with, from the bytes saved on this phone (or fetched now when they are not and there
   is a signal). Null when this phone does not have it. */
async function orderPhotoSrc(id) {
  if (!id) return null;
  if (photoObjectUrls.has(id)) return photoObjectUrls.get(id);
  const cache = await photoCache();
  const hit = cache ? await cache.match(photoKey(id)).catch(() => null) : null;
  if (hit) {
    const blob = await hit.blob().catch(() => null);
    if (blob && blob.size) { photoObjectUrls.set(id, URL.createObjectURL(blob)); return photoObjectUrls.get(id); }
  }
  const p = heldOrderPhotos().get(id);
  if (!p) return null;
  await cacheOrderPhotos().catch(() => null);
  return photoObjectUrls.get(id) || null;
}

function apply(remote, plan) {
  const a = app();
  if (!a || isPracticeMode()) return;
  const shift = a.getShift();
  const applied = applyRouteSync(shift, remote, plan, a.newStop);
  if (!applied.changed) return;
  /* The truckload state follows its customers to the new version (route-merge-fix-1, rekeyLoadState), and a
     reference to a copy that was taken off points at the copy that stayed. */
  if (applied.loads) shift.loads = applied.loads;
  const moved = applied.replacedIds || {};
  if (shift.startRouteCustomerId && moved[shift.startRouteCustomerId]) shift.startRouteCustomerId = moved[shift.startRouteCustomerId];
  a.replaceStops(applied.stops, applied.sharedRoute, { newDay: !!(plan && plan.newDay) });
  state.pendingPlan = null;
  a.render();
  /* The new version's photos are saved on the phone, and a customer taken off takes his with him (order-photos-1). */
  cacheOrderPhotosSoon();
}

/* A ROUTE CHECK AT A SAFE BOUNDARY (5.0H.57, Parts 32-37).
 *
 * The app checked for a newer route on open, on coming back to the foreground,
 * on reconnecting, and when somebody tapped SYNC. Every one of those is a
 * moment the driver is looking at the phone for some other reason — which was
 * fine when a route changed once, before anybody left the barn.
 *
 * A live Saturday changes repeatedly: a new order at 9:15, another at 10:30, a
 * cancellation at 12:05. A driver who keeps the app open all morning — which is
 * exactly what a driver does — hits none of those triggers, so the newest route
 * sat on the server while he drove the old one. Asking him to remember to tap
 * SYNC is asking him to do the software's job while driving.
 *
 * FINISHING A CUSTOMER IS THE RIGHT MOMENT. He is parked, the truck is still,
 * the delivery is done, and the next thing he is going to do is drive somewhere.
 * It is the only point in the flow where a changed destination costs nothing.
 *
 * THREE RULES, because a check that gets any of them wrong is worse than none:
 *
 *   BOUNDED.        A driver on one bar of signal must not stand in a driveway
 *                   waiting for Cloudflare. The check gives up quickly and the
 *                   route already on the phone stays exactly as it was.
 *   NEVER APPLIED.  It stores a pending update; a person taps to take it. A
 *                   route that rearranges itself under somebody is worse than
 *                   one that is out of date.
 *   NEVER LOUD.     No toast when there is nothing new, which is most of the
 *                   time. The screen shows an update when there is one.
 */
const BOUNDARY_CHECK_MS = 6000;

async function checkAtBoundary() {
  if (!sharedDataEnabled()) return { ok: false, reason: 'OFF' };
  if (navigator.onLine === false) return { ok: false, reason: 'OFFLINE' };
  if (state.pendingPlan) return { ok: true, reason: 'ALREADY_WAITING' };

  /* The race IS the timeout. `sync` has no cancel — letting it finish in the
     background is harmless and it will simply set `pendingPlan` a moment later
     if it wins. What must not happen is the driver waiting on it. */
  let timer = null;
  const bounded = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: 'SLOW' }), BOUNDARY_CHECK_MS);
  });
  try {
    const res = await Promise.race([sync({ manual: false }), bounded]);
    return res || { ok: false, reason: 'NONE' };
  } catch {
    /* A failed check is not a failed delivery. */
    return { ok: false, reason: 'ERROR' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* WHETHER THE PHONE IS HOLDING A NEWER ROUTE, for a screen that needs to say so
   at a safe moment rather than the instant it arrives. */
function pendingRouteSummary() {
  if (!state.pendingPlan) return null;
  const plan = state.pendingPlan.plan || {};
  const remote = state.pendingPlan.remote || {};
  return {
    version: remote.version || (remote.route && remote.route.version) || null,
    added: (plan.add || []).length,
    removed: (plan.remove || []).length,
    changed: (plan.update || []).length,
    next: (plan.add || [])[0] ? ((plan.add || [])[0].name || null) : null
  };
}

function acceptPending() {
  if (!state.pendingPlan) return;
  /* A tap in Practice is not a tap on the day (route-merge-fix-1). */
  if (isPracticeMode()) { toast('Leave Practice first, then take the new route.'); return; }
  const { remote } = state.pendingPlan;
  const version = remote.version || (remote.route && remote.route.version) || null;
  const routeId = remote.route_id || (remote.route && remote.route.route_id) || null;
  /* WORKED OUT AGAIN AGAINST THE PHONE AS IT IS AT THE TAP (route-merge-fix-1). The waiting plan was made minutes or
     hours ago, against whatever was on screen then (the Practice shift, on Rhett's phone); applied to today's stops it
     added every customer a second time. The server's route it carries is still the one being accepted. */
  const a = app();
  const plan = a ? planRouteSync(a.getShift(), remote) : state.pendingPlan.plan;
  if (plan.action === 'UP_TO_DATE' || plan.action === 'NO_ROUTE') {
    state.pendingPlan = null;
    refreshRouteFacts(remote);
    toast('Route is up to date');
    if (a) a.render();
    reportAcceptance(routeId, version, 'APPLIED');
    return;
  }
  apply(remote, plan);
  toast('Route updated — started stops were kept');

  /* AND THE OPERATOR NEEDS TO KNOW IT LANDED (5.0H.57, Part 39).
   *
   * `route_downloads` records that the phone FETCHED a version. That is not the
   * same fact as the driver working from it, and when Harlan has just sent a
   * time-sensitive change the difference decides whether he picks up the
   * telephone. Reported through the same queue as everything else, so it
   * survives a tunnel and is deduplicated by the server. */
  reportAcceptance(routeId, version, 'APPLIED');
}

/* THE EVIDENCE HAS TO SURVIVE A DEAD SPOT (5.0H.59, Phase 2B).

   This was a bare fetch with a swallowed rejection, under a comment claiming it
   went "through the same queue as everything else". It did not. A driver who
   accepted a new route in a hollow lost the only proof he had accepted it, and
   the Operator's board went on saying the route had not reached him — which on
   a Saturday means a phone call about a problem that does not exist.

   It is kept locally until the server takes it, and retried on every flush,
   like every other piece of driver evidence. The immediate attempt stays,
   because with signal the office should know within the second. */
function reportAcceptance(routeId, version, stateName) {
  if (!routeId || !version) return;
  const writeKey = 'accept:' + routeId + ':' + version + ':' + stateName;
  if (!state.acceptQueue.some((q) => q.writeKey === writeKey)) {
    state.acceptQueue.push({ routeId, version, stateName, writeKey,
                             recordedAt: new Date().toISOString() });
  }
  flushAcceptances();
}

async function flushAcceptances() {
  if (!state.acceptQueue.length || !sharedDataEnabled()) return { ok: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, offline: true };
  }
  const queued = state.acceptQueue.slice();
  for (const q of queued) {
    try {
      const res = await timedFetch('/api/driver/route-accepted', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ route_id: q.routeId, route_version: q.version,
                               state: q.stateName, recorded_at: q.recordedAt })
      });
      /* A refusal is final — the row is a duplicate, or the route is not this
         driver's. Retrying it for ever would be a queue that never empties. */
      if (res.ok || (res.status >= 400 && res.status < 500)) {
        state.acceptQueue = state.acceptQueue.filter((x) => x.writeKey !== q.writeKey);
      }
    } catch {
      return { ok: false, offline: true };     // no signal: keep it and try later
    }
  }
  return { ok: true, left: state.acceptQueue.length };
}

/* ---------------------------------------------------------------------------
   EVENTS — mirror real driver actions into the append-only queue.
   Local first, retried on reconnect, deduplicated by event_id server-side.
   --------------------------------------------------------------------------- */
/* THE CALLER HAS TO BE ABLE TO TELL THESE THREE APART (5.0H.62):
 *
 *   { durable: true }              the event is on this phone and will replay
 *   { durable: false, ... }        the write FAILED — nothing is recorded
 *   { skipped: 'UNPAIRED'|'LOCAL' } there is nowhere to report to, which is
 *                                   not a failure and not a success
 *
 * The old version returned null for the third case and for a thrown write
 * alike, and `sharedMirror` in app.js caught the throw so a delivery could be
 * marked recorded when nothing had been written anywhere. */
function mirror(type, stop, payload, opts = {}) {
  if (!sharedDataEnabled() || !queue) return { skipped: 'UNPAIRED', durable: false };
  if (!stop || !stop.sharedStopId) return { skipped: 'LOCAL_STOP', durable: false };
  let ev;
  try {
    ev = queue.enqueue({
      route_stop_id: stop.sharedStopId,
      event_type: type,
      payload: payload || {},
      /* A STABLE ID MAKES REPLAY AND REPAIR THE SAME EVENT. A milestone passes
         one, so re-queueing it after a crash produces the identical event_id
         and the server's own dedupe absorbs it. */
      event_id: opts.eventId || undefined
    });
  } catch (e) {
    return { durable: false, error: String((e && e.message) || e) };
  }
  flushSoon();
  return { durable: !!ev.durable, event: ev, event_id: ev.event_id };
}

let flushTimer = null;
function flushSoon() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 1200);
}

async function flush() {
  if (!sharedDataEnabled() || !queue) return { ok: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, offline: true };
  /* Route acceptances ride out on the same reconnection as everything else. */
  flushAcceptances().catch(() => { /* retried on the next flush */ });
  /* price-photo-1: and every stack photo still waiting. */
  pumpStackPhotos();
  const res = await queue.flush();
  /* AND SO DOES THE DAY CLOSE (5.0H.66). This is the ordinary reconnect path,
     which is deliberately the only mechanism: a Background Sync that the
     browser may or may not grant must never be what a closed day depends on.
     AFTER THE STOPS (driver-close-1): a COMPLETE in this batch is what a refused close was waiting for. */
  flushDayClose().catch(() => { /* the local close stands; retried next time */ });
  if (res && res.unauthorized) markRevoked();
  if (res && res.dead) toast(res.dead + ' event(s) could not be accepted — see Settings');
  /* THE SERVER SAID THIS PHONE IS A DAY BEHIND (4.20.3, livefix-2). A tap for a stop that was finished on an
     earlier day is refused with fetch_route: the phone asks for today's route right away rather than leaving
     the driver working yesterday's. A manual sync would say the same thing; this one is quiet. */
  if (res && res.dayOver) {
    toast('That stop was finished on an earlier day — getting today\u2019s route');
    sync({ manual: false }).catch(() => { /* retried by the next route check */ });
  }
  const a = app();
  if (a && res && res.sent) a.renderIfIdle();
  return res;
}


/* ---------------------------------------------------------------------------
   SERVER CHECKPOINTS — the recovery layer, never the working copy.

   Order of operations is always: save locally, then (maybe) tell the server.
   Nothing here is allowed to slow down or block a delivery.

   These deliberately do NOT ride the event queue. The queue is append-only and
   would faithfully deliver all twenty of the checkpoints produced by twenty
   rapid taps on +1; a checkpoint is latest-wins state, so it is coalesced into
   one pending write instead. The local save still happens on every single tap.
   --------------------------------------------------------------------------- */

function nextSeq() {
  let n = 0;
  try { n = parseInt(localStorage.getItem(CKPT_SEQ_KEY) || '0', 10) || 0; } catch {}
  n += 1;
  try { localStorage.setItem(CKPT_SEQ_KEY, String(n)); } catch {}
  return n;
}

function pendingCheckpoint() {
  try { return JSON.parse(localStorage.getItem(CKPT_KEY) || 'null'); } catch { return null; }
}
function setPendingCheckpoint(c) {
  try {
    if (c) localStorage.setItem(CKPT_KEY, JSON.stringify(c));
    else localStorage.removeItem(CKPT_KEY);
  } catch {}
}

let ckptTimer = null;

/* Called by the app after a meaningful change. Cheap and synchronous. */
function checkpoint(type, payload) {
  if (!sharedDataEnabled()) return null;
  const a = app();
  if (!a) return null;
  let built;
  try { built = buildCheckpoint(a, type, payload); } catch { return null; }
  if (!built) return null;

  /* Coalesce: the newest state replaces any older un-sent one. The sequence is
     only claimed when a checkpoint is actually queued, so it stays monotonic. */
  built.sequence = nextSeq();
  setPendingCheckpoint(built);

  if (ckptTimer) clearTimeout(ckptTimer);
  ckptTimer = setTimeout(() => { ckptTimer = null; sendCheckpoint(); }, 4000);
  return built;
}

/* THE ROUTE THIS PHONE IS ON.

   `applyRouteSync` stores the route as `sharedRoute.route_id` — the same
   snake_case shape the server sent — and two readers here asked for
   `.routeId`, which is never set. `buildCheckpoint` therefore returned null on
   every call and `compareProgress` answered NO_LOCAL for a phone with a full
   day of work on it: the entire server-checkpoint recovery layer was inert,
   silently, because a missing property reads as "no route" rather than as an
   error. Found while wiring the load events through the same object
   (5.0H.18).

   Both spellings are accepted, so a shift saved by an older build still
   resolves after an update. */
function sharedRouteId(shift) {
  const r = (shift && shift.sharedRoute) || null;
  if (!r) return '';
  return r.route_id || r.routeId || '';
}

/* Only the current, authorized stop. A checkpoint must not become a side door
   around route privacy. */
function buildCheckpoint(a, type, payload) {
  const shift = a.getShift();
  const routeId = sharedRouteId(shift);
  if (!routeId) return null;

  const stop = (payload && payload.stop) || null;
  const state = Object.assign({
    route_version: shift.sharedRoute.version,
    current_stop_id: stop ? stop.sharedStopId || null : null
  }, (payload && payload.state) || {});

  return {
    route_id: routeId,
    route_stop_id: stop ? stop.sharedStopId || null : null,
    route_version: shift.sharedRoute.version,
    checkpoint_type: type,
    client_updated_at: new Date().toISOString(),
    completed: !!(payload && payload.completed),
    state
  };
}

async function sendCheckpoint() {
  const c = pendingCheckpoint();
  if (!c || !sharedDataEnabled()) return { ok: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, offline: true };
  const sent = token();
  if (!sent) return { ok: false };
  try {
    const res = await timedFetch('/api/driver/checkpoint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sent },
      body: JSON.stringify(c)
    });
    if (res.status === 401 || res.status === 403) { markRevoked(sent); return { ok: false }; }
    if (!res.ok) return { ok: false, retry: true };
    setPendingCheckpoint(null);
    return { ok: true };
  } catch {
    return { ok: false, offline: true };   // stays pending, retried on reconnect
  }
}

/* ---------------------------------------------------------------------------
   RECOVERY — only when the phone has lost work, never as a silent overwrite.
   --------------------------------------------------------------------------- */
async function fetchServerCheckpoint() {
  if (!sharedDataEnabled()) return null;
  const sent = token();
  if (!sent) return null;
  try {
    const res = await timedFetch('/api/driver/checkpoint', {
      headers: { Authorization: 'Bearer ' + sent }, cache: 'no-store'
    });
    if (res.status === 401 || res.status === 403) { markRevoked(sent); return null; }
    if (!res.ok) return null;
    const data = await res.json();
    return (data && data.checkpoint) || null;
  } catch { return null; }
}

/* LOCAL_NEWER | SERVER_NEWER | SAME | NO_LOCAL — decided on the phone's own
   recorded timestamps, never guessed. */
function compareProgress(shift, remote) {
  if (!remote) return 'NO_SERVER';
  const localRoute = sharedRouteId(shift);
  if (!localRoute || (shift.stops || []).length === 0) return 'NO_LOCAL';
  if (localRoute !== remote.route_id) return 'DIFFERENT_ROUTE';

  const localAt = shift.lastProgressAt ? Date.parse(shift.lastProgressAt) : 0;
  const remoteAt = remote.client_updated_at ? Date.parse(remote.client_updated_at) : 0;
  if (!localAt && remoteAt) return 'SERVER_NEWER';
  if (localAt && !remoteAt) return 'LOCAL_NEWER';
  if (Math.abs(localAt - remoteAt) < 1000) return 'SAME';
  return localAt > remoteAt ? 'LOCAL_NEWER' : 'SERVER_NEWER';
}

async function checkForRecovery() {
  if (!sharedDataEnabled() || state.revoked) return null;
  /* Practice is not the day: its shift is never compared with, or rebuilt from, the day's checkpoint (route-merge-fix-1). */
  if (isPracticeMode()) return null;
  const a = app();
  if (!a) return null;
  const remote = await fetchServerCheckpoint();
  if (!remote || remote.completed) return null;

  const verdict = compareProgress(a.getShift(), remote);
  /* A SAVED ROUTE COMES BACK ON ITS OWN (driver-redesign-1, design D4: "If the app finds saved progress, it
     restores it without asking"). recover() is the same two careful steps it always was: download the
     authorized route, then lay the saved progress on the stop it belongs to, never inventing a count, a
     payment or a review. Only saved work from a DIFFERENT route waits for a person (Home's banner). */
  if (verdict === 'NO_LOCAL' || verdict === 'SERVER_NEWER') {
    state.recovery = { remote, verdict };
    return recover().then(() => state.recovery);
  }
  if (verdict === 'DIFFERENT_ROUTE') {
    state.recovery = { remote, verdict };
    a.renderIfIdle();
    return state.recovery;
  }
  /* Local is the same or newer: keep local and make sure the server catches up. */
  if (verdict === 'LOCAL_NEWER') sendCheckpoint();
  return null;
}

/* Recovery is deliberately two steps: fetch the authorized route from the
   server (which re-applies route privacy), then lay the saved progress back on
   top of the stop it belongs to. Progress is never invented for a stop the
   server did not return. */
async function recover() {
  const rec = state.recovery;
  const a = app();
  if (!rec || !a) return { ok: false };

  const synced = await sync({ manual: true });
  if (!synced || (!synced.ok && synced.error !== 'UP_TO_DATE')) {
    toast('Could not download the route — try again with signal');
    return { ok: false };
  }
  if (state.pendingPlan) acceptPending();

  const shift = a.getShift();
  const st = rec.remote.state || {};
  const target = (shift.stops || []).find((x) => x.sharedStopId === rec.remote.route_stop_id);
  if (!target) {
    toast('Route downloaded. The saved stop is no longer on your route.');
    state.recovery = null;
    a.render();
    return { ok: true, restoredStop: false };
  }

  a.restoreProgress(target, st);
  state.recovery = null;
  a.render();
  toast('Your progress was recovered');
  return { ok: true, restoredStop: true };
}

function dismissRecovery() {
  state.recovery = null;
  const a = app();
  if (a) a.render();
}


/* ---------------------------------------------------------------------------
   5.0E — NAME FIRST, then an Operator approves.

   Nobody memorises a code. The driver says who they are, the Operator taps
   approve on a phone that is already trusted, and this phone quietly collects
   its credential.

   Choosing a name proves nothing and unlocks nothing: until an approval exists
   there is no token, and with no token there is no route, no customer, and no
   address. That is the whole reason approval is a separate step.
   --------------------------------------------------------------------------- */

function newNonce() {
  const bytes = new Uint8Array(32);
  (globalThis.crypto || {}).getRandomValues?.(bytes);
  let out = '';
  for (const b of bytes) out += ('0' + b.toString(16)).slice(-2);
  return out;
}

/* Something the Operator will actually recognise on the approval card. */
function deviceLabel() {
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  const device = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone'
    : /Android/.test(ua) ? 'Android phone' : 'Phone';
  const browser = /CriOS|Chrome/.test(ua) ? 'Chrome' : /Firefox/.test(ua) ? 'Firefox' : 'Safari';
  const installed = (typeof window !== 'undefined' && window.matchMedia &&
    window.matchMedia('(display-mode: standalone)').matches) ? ' · installed' : '';
  return device + ' · ' + browser + installed;
}

function storedRequest() {
  try { return JSON.parse(localStorage.getItem(REQ_KEY) || 'null'); } catch { return null; }
}
function setStoredRequest(r) {
  try {
    if (r) localStorage.setItem(REQ_KEY, JSON.stringify(r));
    else localStorage.removeItem(REQ_KEY);
  } catch {}
}

/* THE NAME LIST, ASKED FOR AT A PACE A PHONE WITH NO SIGNAL CAN AFFORD (DP1, 2026-09-30).

   WHAT IT DID. A failed fetch left `roster` null, the failure re-rendered, and the render called
   this again at once, because null means "not loaded". An unpaired phone with no signal asked
   /api/driver/pair-request?names=1 about 1,355 times in four seconds (5,546 in three seconds
   against production with the API blocked): battery, data and a burst on the server, all to be
   told the same thing.

   WHAT IT DOES NOW. One immediate attempt. After a failure the phone waits, doubling the wait
   each time from 3 s up to a 2-minute ceiling, and a render in between asks nothing. A phone
   that says it is offline does not ask at all. Coming back online, or foregrounding the app,
   resets the wait and asks straight away, so pairing is as quick as it was the moment the
   network is there. The screen keeps saying what is true: no signal, and the list loads by
   itself when there is one. It never shows a list it does not have. */
const ROSTER_RETRY_FIRST_MS = 3000;
const ROSTER_RETRY_MAX_MS = 120000;
let rosterTimer = null;

function rosterBackoffMs(failures) {
  return Math.min(ROSTER_RETRY_MAX_MS, ROSTER_RETRY_FIRST_MS * Math.pow(2, Math.max(0, failures - 1)));
}

function scheduleRosterRetry() {
  if (rosterTimer) return;
  const wait = Math.max(0, state.rosterRetryAt - Date.now());
  rosterTimer = setTimeout(() => { rosterTimer = null; loadRoster(); }, wait);
}

/* The network came back, or the driver brought the app to the front: ask now, not at the end
   of a two-minute wait. */
function retryRosterNow() {
  if (state.roster || sharedDataEnabled()) return;
  state.rosterRetryAt = 0;
  state.rosterFailures = 0;
  if (rosterTimer) { clearTimeout(rosterTimer); rosterTimer = null; }
  loadRoster();
}

async function loadRoster() {
  if (state.roster || state.rosterLoading) return state.roster;
  if (Date.now() < state.rosterRetryAt) { scheduleRosterRetry(); return state.roster; }
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (offline) {
    /* Asking is pointless and the answer is known. The online event asks. */
    const said = state.requestError;
    state.requestError = 'No signal — connect to wifi or data to set this phone up.';
    if (said !== state.requestError) {
      /* Painted after this render finishes, never inside it. */
      Promise.resolve().then(() => { const a = app(); if (a) a.renderIfIdle(); });
    }
    state.rosterFailures += 1;
    state.rosterRetryAt = Date.now() + rosterBackoffMs(state.rosterFailures);
    scheduleRosterRetry();
    return state.roster;
  }
  state.rosterLoading = true;
  let failed = false;
  try {
    const res = await timedFetch('/api/driver/pair-request?names=1', { cache: 'no-store' });
    const data = await res.json();
    state.roster = (data && data.drivers) || [];
  } catch {
    state.roster = null;
    failed = true;
    state.requestError = 'No signal — connect to wifi or data to set this phone up.';
  }
  state.rosterLoading = false;
  if (failed) {
    state.rosterFailures += 1;
    state.rosterRetryAt = Date.now() + rosterBackoffMs(state.rosterFailures);
    scheduleRosterRetry();
  } else {
    state.rosterFailures = 0;
    state.rosterRetryAt = 0;
    if (/^No signal/.test(state.requestError || '')) state.requestError = '';
  }
  const a = app();
  if (a) a.renderIfIdle();
  return state.roster;
}

function chooseDriver(id) {
  state.chosenDriverId = String(id || '');
  const a = app();
  if (a) a.render();
}

/* NAME MATCHING (5.0H.11, Gate 4).

   Deliberately narrow. It is not a fuzzy search: a driver typing their own
   name knows how it is spelled, and a loose matcher on a staff list is how the
   wrong person ends up paired to a phone. So:

     * case and extra spacing are ignored — "conrad  smith" finds "Conrad Smith"
     * a prefix of either the whole name or any word in it matches, so "con"
       and "smi" both find Conrad Smith
     * accents/punctuation are folded, because a phone keyboard inserts curly
       apostrophes into O'Brien without being asked
     * NOTHING auto-selects, ever. An exact single match still requires the tap
       — two drivers named Chris must never be resolved by a race between what
       someone typed and what the list happened to contain. */
function foldName(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[‘’']/g, '')
    .replace(/[^a-zA-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function matchDrivers(typed, roster) {
  const q = foldName(typed);
  if (q.length < 2 || !Array.isArray(roster)) return [];
  const words = q.split(' ');
  return roster.filter((d) => {
    const name = foldName(d.display_name);
    if (name.startsWith(q)) return true;
    const parts = name.split(' ');
    /* Every word typed must be the start of some word in the name, so "smith
       conrad" finds "Conrad Smith" but "on" alone does not match everyone. */
    return words.every((w) => parts.some((p) => p.startsWith(w)));
  }).slice(0, 8);
}

/* THE LIVE-MATCH PAINT (5.0H.12, finding A).

   5.0H.11 ended this function with `renderIfIdle()`, and `renderIfIdle()`
   returns immediately whenever the focused element is an INPUT — which, while
   a driver is typing their name, it always is. So the feature did nothing for
   the only person who uses it, and the browser test missed it because it set
   `input.value` without focusing first. The assertion was true of the test and
   false of the product.

   Even a forced full render would be wrong here: `afterRender()` does
   `host.innerHTML = panelHtml(...)`, which destroys the input, the caret and
   the on-screen keyboard on every keystroke.

   So typing paints ONLY the suggestion list, the unlisted-name note and the
   button's enabled state, in place. The input node is never touched, so focus,
   caret, selection, IME composition and the keyboard all survive. */
function paintNameRegion() {
  if (typeof document === 'undefined') return;
  const input = document.getElementById('driverName');
  if (!input) return;

  /* THE ONLY THING LEFT TO SAY WHILE SOMEBODY TYPES (5.0H.58, Phase 1).

     This used to paint a live suggestion list under a type-ahead. The
     dropdown replaced that, and the field survives for one job: telling the
     Operator about a name that is missing from the list. So the one useful
     live answer is the opposite of the old one — if what they are typing IS
     on the list, say so, because choosing it there sets the phone up now
     instead of waiting for a person.

     Repainted in place, never through a re-render: `afterRender()` replaces
     the whole panel, which would take the keyboard down mid-word. */
  const status = document.getElementById('driverPickStatus');
  const found = (state.nameMatches || [])[0];
  const note = document.getElementById('driverUnlistedHint');
  const says = state.typedName.trim().length < 2 ? ''
    : found ? found.display_name + ' is on the list above — choose it and this phone is set up.'
    : '';
  if (note) { note.textContent = says; note.hidden = !says; }
  if (status) status.textContent = says;
}

function typeName(value) {
  state.typedName = String(value || '');
  state.nameMatches = matchDrivers(state.typedName, state.roster);
  /* The suggestion list belongs to the old type-ahead screen, which the
     dropdown replaced. matchDrivers() is kept because the unlisted-name note
     still uses it to say "that name IS on the list, choose it above". */
  /* An exact, unambiguous, fully-typed name is allowed to CONTINUE — but only
     by enabling the button, never by selecting on the driver's behalf. */
  const exact = (state.roster || []).filter(
    (d) => foldName(d.display_name) === foldName(state.typedName));
  state.exactMatchId = exact.length === 1 ? exact[0].driver_id : '';
  /* Typing something new means the previous "not on the list" answer no longer
     applies, so the recovery action comes back. */
  if (state.addMeAsked) state.addMeAsked = false;
  paintNameRegion();
}

function pickName(id) {
  const d = (state.roster || []).find((x) => x.driver_id === String(id || ''));
  if (!d) return;
  state.chosenDriverId = d.driver_id;
  state.typedName = d.display_name;
  state.nameMatches = [];
  /* CONFIRMING IS THE ONE MOMENT THE PANEL *SHOULD* BE REBUILT.

     afterRender() deliberately refuses to rebuild while #driverName has focus,
     so that typing is never interrupted. Choosing a name replaces the input
     with the confirmed-name card, which is a rebuild — so the field is blurred
     first, both to release that guard and because the keyboard's job is done. */
  try {
    const input = typeof document !== 'undefined' ? document.getElementById('driverName') : null;
    if (input && input.blur) input.blur();
  } catch { /* no DOM in a unit test */ }
  const a = app();
  if (a) a.render();
}

function clearName() {
  state.chosenDriverId = '';
  state.typedName = '';
  state.nameMatches = [];
  state.addMeAsked = false;
  try {
    const input = typeof document !== 'undefined' ? document.getElementById('driverName') : null;
    if (input && input.blur) input.blur();
  } catch { /* no DOM in a unit test */ }
  const a = app();
  if (a) a.render();
}

/* THE RECOVERY PATH FOR A NAME THAT IS NOT ON THE LIST.

   Non-privileged by construction: it creates an Operator task carrying the
   typed name and the device label, and nothing else. The Operator decides
   whether it is a new roster entry, an existing driver on a new phone, or
   someone who should not have the app at all. It grants nothing, and it never
   creates a driver. */
async function askToBeAdded() {
  const typed = String(state.typedName || '').trim();
  if (typed.length < 2) { toast('Type your name first'); return { ok: false }; }
  state.requestError = '';
  try {
    const res = await timedFetch('/api/driver/pair-request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        unlisted_name: typed, device_label: deviceLabel(), nonce: newNonce()
      })
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      state.requestError = (data && data.message) ||
        'Could not send that. Tell the Operator in person.';
    } else {
      state.addMeAsked = true;
    }
  } catch {
    state.requestError = 'No signal — this did not send. Try again with wifi or data.';
  }
  const a = app(); if (a) a.render();
  return { ok: state.addMeAsked === true };
}

/* A disconnected phone starts again from the name screen — the same request
   the Operator approves for any other phone. Nothing special, and no code. */
function reconnect() {
  try { localStorage.removeItem(REVOKED_KEY); } catch { /* private mode */ }
  state.revoked = false;
  state.chosenDriverId = '';
  state.typedName = '';
  state.requestState = null;
  state.pairing = false;
  const a = app();
  if (a) a.render();
}

/* SELECTING A NAME ASKS THE OPERATOR (security-1, owner 2026-11-29).

   A driver opens the app on a new phone and taps their name. The phone mints a
   nonce, POSTs, and the server answers PENDING: the phone shows that it is
   waiting for approval and polls. When an Operator approves the request on
   TODAY, the next poll collects the token and the driver is on their route.
   A denied request puts them back at the list with a line saying so. There is
   still no code to type and no password.

   WHAT SELECTING A NAME STILL DOES NOT DO: hand out any customer or route
   data. There is no token until the server answers, and with no token there is
   no route, no customer and no address. The rate limit, the audit row and the
   Operator's REVOKE are what stand behind that now — see
   functions/api/driver/pair-request.js and the Operator's Drivers list. */
async function pairAs(driverId) {
  const id = String(driverId || '');
  if (!id) return { ok: false };
  state.chosenDriverId = id;
  state.pairing = true;
  state.requestError = '';
  const a0 = app(); if (a0) a0.render();
  const out = await requestAccess();
  if (!out.ok) state.pairing = false;
  const a1 = app(); if (a1) a1.render();
  return out;
}

async function requestAccess() {
  /* An exact unambiguous typed name IS a choice — the button is only enabled
     for one, and confirming it here is what makes the enabled button honest. */
  if (!state.chosenDriverId && state.exactMatchId) state.chosenDriverId = state.exactMatchId;
  if (!state.chosenDriverId) { toast('Type your name and tap it first'); return { ok: false }; }
  const existing = storedRequest();
  const nonce = (existing && existing.nonce) || newNonce();
  const driver = (state.roster || []).find((d) => d.driver_id === state.chosenDriverId);

  state.requestError = '';
  let data;
  try {
    const res = await timedFetch('/api/driver/pair-request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        driver_id: state.chosenDriverId, nonce, device_label: deviceLabel()
      })
    });
    data = await res.json();
    if (!res.ok || data.ok === false) {
      state.requestError = (data && data.error && data.error.message) || ('Could not ask (' + res.status + ')');
      const a = app(); if (a) a.render();
      return { ok: false };
    }
  } catch {
    state.requestError = 'No signal — try again where you have a connection.';
    const a = app(); if (a) a.render();
    return { ok: false };
  }

  setStoredRequest({
    nonce, request_id: data.request_id,
    driver_name: (driver && driver.display_name) || data.driver_name || '',
    at: new Date().toISOString(),
    status: data.status || 'PENDING'
  });
  state.requestState = 'PENDING';
  startPolling(data.status === 'APPROVED' ? 250 : 3000);
  const a = app(); if (a) a.render();
  return { ok: true };
}

let pollTimer = null;
/* The token is minted on the first poll after the name is chosen (pairing is automatic), so the
   first poll after a fresh request goes almost at once instead of three seconds later (DP1). A
   phone that says it is offline skips the round trip and waits for the next tick. */
function startPolling(firstMs = 3000) {
  if (pollTimer) return;
  const tick = async () => {
    pollTimer = null;
    const req = storedRequest();
    if (!req || sharedDataEnabled()) return;          // paired, or nothing to wait for
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const done = offline ? false : await checkRequest();
    if (!done) pollTimer = setTimeout(tick, 5000);
  };
  pollTimer = setTimeout(tick, firstMs);
}

/* Returns true when there is nothing left to wait for. */
async function checkRequest() {
  const req = storedRequest();
  if (!req) return true;
  let data;
  try {
    const res = await timedFetch('/api/driver/pair-request?nonce=' + encodeURIComponent(req.nonce),
      { cache: 'no-store' });
    data = await res.json();
    if (!res.ok && res.status !== 200) {
      /* 410 = already used, 404 = unknown: either way this request is finished
         and the phone should start over rather than poll forever. */
      if (res.status === 410 || res.status === 404) {
        setStoredRequest(null);
        state.requestState = 'ERROR';
        state.requestError = (data && data.error && data.error.message) || 'That request is no longer valid.';
        const a = app(); if (a) a.render();
        return true;
      }
      return false;
    }
  } catch {
    return false;                                     // offline: keep waiting
  }

  if (data.status === 'APPROVED' && data.device_token) {
    try {
      localStorage.setItem(TOKEN_KEY, data.device_token);
      localStorage.setItem(DRIVER_KEY, JSON.stringify(data.driver));
    } catch { /* private mode: it simply will not stick */ }
    setStoredRequest(null);
    state.requestState = null;
    clearRevoked();
    boot();
    requestPersistentStorage();
    state.pairing = false;
    toast('This phone is set up as ' + (data.driver && data.driver.name));
    sync({ manual: false });
    const a = app(); if (a) a.render();
    return true;
  }

  /* DENIED OR LAPSED (security-1). The Operator said no, or nobody answered for a week: the dead nonce is
     thrown away and the driver is back at the list, told what happened. */
  if (data.status === 'DENIED' || data.status === 'EXPIRED') {
    setStoredRequest(null);
    state.requestState = null;
    state.pairing = false;
    state.chosenDriverId = '';
    state.requestError = data.status === 'DENIED'
      ? 'The Operator did not approve this phone. Ask them, then choose your name again.'
      : 'Nobody approved this phone in time. Choose your name again to ask once more.';
    const a = app(); if (a) a.render();
    return true;
  }

  if (req.status !== 'PENDING') setStoredRequest({ ...req, status: 'PENDING' });
  state.requestState = 'PENDING';
  const a = app(); if (a) a.renderIfIdle();
  return false;
}

function cancelRequest() {
  setStoredRequest(null);
  state.requestState = null;
  state.pairing = false;
  state.chosenDriverId = '';
  state.typedName = '';
  state.nameMatches = [];
  state.exactMatchId = '';
  state.addMeAsked = false;
  const a = app(); if (a) a.render();
}


/* The customers a waiting route update adds (with "added by the office" when the server says so) or moves away, in words:
   a name when the phone may show it, else the address. */
function pendingWords(which) {
  try {
    const p = state.pendingPlan;
    if (!p || !p.plan) return [];
    if (which === 'add') {
      return (p.plan.add || []).map((rs) => {
        const snap = rs.snapshot || {};
        return { name: (rs.detail_withheld ? '' : snap.name) || '', address: rs.address || snap.address || '',
          office: !!rs.office_added, from: rs.office_added && rs.office_added.from ? String(rs.office_added.from) : null };
      });
    }
    const away = movedAwayOf(p.remote);
    return (p.plan.remove || []).filter((r) => r.local && away.has(String(r.local.sharedOrderId)))
      .map((r) => ({ name: r.local.name || r.local.address || 'A customer', to: away.get(String(r.local.sharedOrderId)) || null }));
  } catch { return []; }
}

function status() {
  const id = identity();
  return {
    paired: sharedDataEnabled(),
    driver: id,
    queued: queue ? queue.size() : 0,
    dead: queue ? queue.dead().length : 0,
    lastSyncAt: (() => { try { return localStorage.getItem(LASTSYNC_KEY); } catch { return null; } })(),
    pendingUpdate: !!state.pendingPlan,
    /* move-stop-1: what a waiting update brings and takes away, so the banner can say "NEW STOP added by the office". */
    pendingAdds: pendingWords('add'),
    pendingAway: pendingWords('away'),
    pendingNewDay: pendingNewDay(),
    revoked: state.revoked,
    request: storedRequest(),
    requestState: state.requestState,
    pairing: state.pairing,
    unlistedOpen: state.unlistedOpen,
    requestError: state.requestError,
    roster: state.roster,
    chosenDriverId: state.chosenDriverId,
    typedName: state.typedName,
    nameMatches: state.nameMatches,
    exactMatchId: state.exactMatchId,
    addMeAsked: state.addMeAsked,
    recovery: state.recovery || null,
    checkpointPending: !!pendingCheckpoint(),
    storagePersistent: storagePersisted(),
    online: state.online
  };
}

/* ---------------------------------------------------------------------------
   UI injected into the existing screens.
   --------------------------------------------------------------------------- */
function panelHtml(routeName) {
  const st = status();

  /* Removed by the Operator: say it in the driver's words, and say what to do.
     The route already downloaded stays on screen — this is not the moment to
     wipe a delivery the driver is standing in front of. */
  if (st.revoked) {
    if (routeName !== 'setup' && routeName !== 'stops') return '';
    return '<div class="alarm">' +
      '<h3>THIS PHONE WAS DISCONNECTED</h3>' +
      '<p>The Operator took this phone off. Anything already on it is still here, and the ' +
      'work you have done is saved. If that was a mistake, choose your name again below \u2014 ' +
      'if they meant it, the Operator has to put you back on first.</p>' +
      '<button type="button" class="btn btn--primary btn--big" data-act="shared-reconnect">' +
        'CHOOSE MY NAME AGAIN</button>' +
    '</div>';
  }

  if (!st.paired) {
    if (routeName !== 'setup' && routeName !== 'stops') return '';

    /* ==================================================================
       PAIR YOUR PHONE (5.0H.58, Phase 1)

       WHAT THIS REPLACES. Three screens: type your name, tap THIS IS ME,
       then wait for the Operator to approve you. Every one of those steps
       was a place a fifteen-year-old at a barn at seven in the morning
       could get stuck, and the last one was not even true any more —
       5.0H.57A made the server approve the row on the spot, while the
       phone still said "Waiting for approval" and "The Operator has to
       approve this phone first."

       WHAT IT IS NOW. One dropdown. Open it, tap your name, you are on
       your route. Nothing else, and nobody else involved.

       WHY A DROPDOWN AND NOT THE TYPE-AHEAD. The type-ahead was added when
       this screen was a select holding every active driver and the
       complaint was scrolling a staff list. That reasoning was about a
       list nobody could see the end of. This one names the people who
       actually drive — a dozen or so — and a dropdown asks for a tap
       instead of a spelling. A driver who cannot spell their own surname
       the way the roster has it is not a hypothetical, and typing on a
       phone with cold hands is worse than scrolling with them.
       ================================================================== */

    const bitsOut = [];
    if (st.requestError) {
      bitsOut.push('<div class="note note--warn">' + esc(st.requestError) + '</div>');
    }

    const roster = st.roster;
    const pairingNow = st.pairing || (st.request && !st.requestError);

    /* WAITING FOR THE OPERATOR (security-1). The phone asked and has nothing until an Operator approves it.
       There is no CHECK AGAIN button: the phone polls by itself and this card replaces itself when the
       answer comes. Before the server has answered, it is only the round trip, and it says so. */
    if (pairingNow) {
      const who = (st.request && st.request.driver_name) ||
        (roster && st.chosenDriverId
          ? (roster.find((d) => d.driver_id === st.chosenDriverId) || {}).display_name : '') || '';
      if (st.request && st.request.status === 'PENDING') {
        bitsOut.push('<div class="card card--brand" data-pair-waiting="1">' +
          '<div class="card-head"><h3>Waiting for approval</h3></div>' +
          (who ? '<p>This phone asked to be set up as <strong>' + esc(who) + '</strong>.</p>' : '') +
          '<p>Ask Bray or the Operator to approve it in HSF. It opens by itself when they do.</p>' +
          '<p class="small muted">Leave the app open. Nothing about your route shows until then.</p>' +
          '<button type="button" class="btn btn--ghost btn--sm" data-act="shared-cancel-request">' +
            'Wrong name \u2014 start over</button>' +
        '</div>');
        return bitsOut.join('');
      }
      bitsOut.push('<div class="card card--brand">' +
        '<div class="card-head"><h3>Pairing this phone\u2026</h3></div>' +
        (who ? '<p>Setting this phone up as <strong>' + esc(who) + '</strong>.</p>' : '') +
        '<p class="small muted">A couple of seconds. Leave the app open.</p>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-act="shared-cancel-request">' +
          'Wrong name \u2014 start over</button>' +
      '</div>');
      return bitsOut.join('');
    }

    /* WHO ARE YOU? TAP YOUR NAME (driver-redesign-1, design D1). The names are drawn by app.js Screens.setup
       from status().roster, as buttons: one tap pairs the phone (pairAs, unchanged: a nonce, one POST, the token
       collected on the next poll), and a paired phone is set up, so the tap goes straight to Home. This panel
       keeps only the round trip itself ("Pairing this phone...") and an error to say. */

    return bitsOut.join('');
  }

  const bits = [];

  /* SAVED WORK FROM THE SERVER COMES BACK ON ITS OWN (driver-redesign-1): see checkForRecovery. Saved work
     from a DIFFERENT route is the one case that still needs a person, and Home says so as its problem banner. */

  /* A TRUCK IS FULL REPORT THAT HAS NOT LEFT THIS PHONE (P2R, 2026-09-21).
     The optimizer runs on the server, not here, so HSF does not pretend to
     re-plan offline. What the driver needs to know is that the report is safe,
     that the route he is holding is still the one to follow, and that it will
     change by itself the moment there is signal. */
  if (!st.pendingUpdate && state.routeUpdate === 'WAITING_FOR_CONNECTION') {
    bits.push('<div class="note note--warn"><strong>ROUTE UPDATE WAITING FOR CONNECTION</strong><br>' +
      'Your truck-full report is saved on this phone. Keep using this route — it updates as soon ' +
      'as you have signal.</div>');
  } else if (!st.pendingUpdate && state.routeUpdate === 'COMING') {
    bits.push('<div class="note note--info"><strong>YOUR ROUTE IS BEING UPDATED</strong><br>' +
      'HSF has your truck-full report and is working out the rest of your day.</div>');
  }
  if (st.pendingUpdate) state.routeUpdate = '';

  /* A NEWER ROUTE WAITING FOR A TAP is Home's one problem banner now ("Your route changed." / "See my new
     route", design D14), not an alarm on every screen. Taking it is still a tap, and still only at Home: a
     route that rearranges itself under somebody mid-delivery is worse than one that is out of date. */

  /* ---- YOUR TRUCK, ON THE SERVER (5.0H.13, Gate 1) ----

     This card replaces the old Settings form as the truth. The old form wrote
     localStorage and told the driver "the operator researches its real
     capacity", which was not a workflow — nobody could see the answer and
     nothing planned with it.

     The description and the capacity are laid out as two separate questions on
     purpose. A driver who has never loaded a full Saturday should say UNKNOWN
     and move on; the app says so in as many words, because the alternative is
     someone typing a number to get past a form and the whole day being planned
     on it. */
  if (routeName === 'setup' || routeName === 'mytruck') {
    const t = state.truck;
    const sync = state.truckSync;
    const ready = state.truckReady;
    const draft = state.truckDraft;
    /* My truck already lists every truck by name and what it carries; with no list (no signal yet) the card says it. */
    const onMine = routeName === 'mytruck' && typeof document !== 'undefined' && !!document.querySelector('[data-my-trucks]');

    const pill = sync === 'SYNCED' ? '<span class="pill pill--ok">SYNCED</span>'
      : sync === 'PENDING SYNC' ? '<span class="pill pill--warn">PENDING SYNC</span>'
      : sync === 'SAVING' ? '<span class="pill">SAVING…</span>'
      : sync === 'NEEDS OPERATOR REVIEW' ? '<span class="pill pill--warn">NEEDS OPERATOR REVIEW</span>'
      : sync === 'BLOCKED' ? '<span class="pill pill--bad">BLOCKED</span>'
      : '';

    let body;
    if (state.truckOpen) {
      const d = draft || (t ? {
        year: t.year, make: t.make, model: t.model, trim: t.trim,
        cab_style: t.cab_style, bed_description: t.bed_description,
        truck_type: t.truck_type, truck_size: t.truck_size,
        stacking_method: t.stacking_method, cover_method: t.cover_method,
        capacity_evidence: t.capacity_evidence, capacity_juniors: t.capacity_juniors,
        evidence_note: t.evidence_note, driver_notes: t.driver_notes
      } : {});
      const v = (k) => esc(d[k] == null ? '' : d[k]);
      const sel = (k, opts, label) =>
        '<label class="small muted" for="tk_' + k + '">' + label + '</label>' +
        '<select id="tk_' + k + '" class="tkfield" data-tk="' + k + '">' +
          opts.map((o) => {
            const val = typeof o === 'string' ? o : o.value;
            const lab = typeof o === 'string' ? (o || '—') : o.label;
            return '<option value="' + esc(val) + '"' +
              (String(d[k] || '') === val ? ' selected' : '') + '>' + esc(lab) + '</option>';
          }).join('') +
        '</select>';
      const txt = (k, label, extra) =>
        '<label class="small muted" for="tk_' + k + '">' + label + '</label>' +
        '<input type="text" id="tk_' + k + '" class="tkfield" data-tk="' + k + '" ' +
          'value="' + v(k) + '"' + (extra || '') + '>';
      const vocab = state.truckVocab || {};

      body =
        '<h4 class="h4">What do you drive?</h4>' +
        '<div class="field-2">' + txt('year', 'Year', ' inputmode="numeric"') +
          txt('make', 'Make') + '</div>' +
        '<div class="field-2">' + txt('model', 'Model') + txt('trim', 'Trim') + '</div>' +
        '<div class="field-2">' + txt('cab_style', 'Cab') +
          txt('bed_description', 'Bed') + '</div>' +
        sel('truck_type', [''].concat(vocab.truck_type || ['PICKUP']), 'Type') +
        sel('truck_size', [''].concat(vocab.truck_size || ['UNKNOWN']), 'Size') +
        sel('stacking_method', [''].concat(vocab.stacking_method || ['STACKED']), 'How do you load it?') +
        sel('cover_method', [''].concat(vocab.cover_method || ['NONE']), 'Covered?') +
        '<p class="small muted">None of the above is used to work out how much fits. ' +
          'It is here so the Operator knows which truck is in the driveway.</p>' +

        '<h4 class="h4">How much actually fits?</h4>' +
        sel('capacity_evidence', [
          { value: 'UNKNOWN', label: 'I do not know yet' },
          { value: 'OBSERVED', label: 'I have loaded it full — I know what fit' }
        ], 'Pick the true one') +
        txt('capacity_juniors', 'Junior-equivalents that fit', ' inputmode="decimal"') +
        txt('evidence_note', 'What actually fit? (date, and what you loaded)') +
        '<p class="small muted"><strong>UNKNOWN is a real answer.</strong> If you have not ' +
          'loaded a full day yet, leave it. Nobody will plan Saturday around a number ' +
          'you had to make up — and a made-up number is how you end up at a house ' +
          'with the wrong load.</p>' +
        (state.truckError
          ? '<div class="note note--warn"><strong>' + esc(state.truckError) + '</strong></div>'
          : '') +
        '<div class="btn-row">' +
          '<button type="button" class="btn btn--primary" data-act="shared-truck-save">SAVE TRUCK</button>' +
          '<button type="button" class="btn btn--ghost" data-act="shared-truck-cancel">Cancel</button>' +
        '</div>';
    } else if (t) {
      const desc = [t.year, t.make, t.model, t.trim].filter(Boolean).join(' ');
      body = onMine
        ? '<p class="small muted">Not your truck any more, or it carries a different amount? Change it here, or call the owner.</p>' +
          '<button type="button" class="btn btn--ghost btn--sm" data-act="shared-truck-edit">Change my truck</button>'
        : (desc ? '<p><strong>' + esc(desc) + '</strong></p>' : '') +
        (t.describes ? '<p class="small muted">' + esc(t.describes) + '</p>' : '') +
        '<p class="' + (ready ? 'note' : 'note note--warn') + '"><strong>' +
          esc(String(t.strength || '').replace(/\s*\u2014\s*/g, '. ')) + '</strong>' +
          (t.capacity_juniors
            ? '<br>About ' + esc(t.capacity_juniors) + ' Juniors.'
            : '') +
          (t.evidence_note ? '<br><span class="small">' + esc(t.evidence_note) + '</span>' : '') +
        '</p>' +
        (state.truckNeeds && !ready
          ? '<p class="small muted">' + esc(state.truckNeeds.why) + '</p>'
          : '') +
        /* PROMINENCE FOLLOWS WHAT IS ACTUALLY NEXT.

           Once a truck is on file, changing it is a rare errand — but it was
           drawn as a full-width black slab, the same weight as SYNC ASSIGNED
           ROUTE directly below it. Two equally loud buttons on one screen means
           neither is the answer to "what do I do now".

           Nothing moved and nothing was removed; the rare one is simply quiet
           now. When there IS no truck on file, adding one is the next action
           and keeps its weight. */
        '<button type="button" class="btn ' + (ready ? 'btn--ghost btn--sm' : 'btn--dark') +
          '" data-act="shared-truck-edit">' +
          (ready ? 'Change my truck' : 'ADD WHAT FITS') + '</button>';
    } else {
      body =
        '<p class="small muted">The Operator plans Saturday from what each truck can carry. ' +
          'Tell them about yours once and it is done.</p>' +
        '<button type="button" class="btn btn--primary" data-act="shared-truck-edit">' +
          'ADD MY TRUCK</button>';
    }

    /* On My truck the page already names every truck (driver-walkthrough-fixes-1): the card is the way to change one,
       and its sync state shows only when something is wrong (owner rule). */
    const quietPill = onMine && sync === 'SYNCED' ? '' : pill;
    bits.push('<div class="card">' +
      '<div class="card-head"><h3>' + (onMine ? 'Something wrong here?' : 'My truck') + '</h3>' + quietPill + '</div>' + body +
      (draft && sync === 'PENDING SYNC'
        ? '<p class="small muted">Saved on this phone. It goes up on the next sync — ' +
          'the Operator cannot plan with it until then.</p>'
        : '') +
    '</div>');
  }

  if (routeName === 'stops' || routeName === 'setup') {
    bits.push('<div class="card">' +
      '<div class="card-head"><h3>Assigned route</h3>' +
        '<span class="pill ' + (st.online ? 'pill--ok' : 'pill--warn') + '">' +
          (st.online ? 'ONLINE' : 'OFFLINE') + '</span></div>' +
      '<p class="small muted mb0">' +
        (st.driver ? 'Paired as <strong>' + esc(st.driver.name) + '</strong>. ' : '') +
        (st.lastSyncAt ? 'Last checked ' + esc(new Date(st.lastSyncAt).toLocaleTimeString()) + '. ' : 'Not checked yet. ') +
        (st.queued ? '<strong>' + st.queued + ' update(s) waiting to send.</strong>' : 'Everything sent.') +
      '</p>' +
      (st.online ? '' : '<div class="note note--warn small">OFFLINE — USING LAST DOWNLOADED ROUTE</div>') +
      /* THE PANEL READS THE SAME ROUTE TRUTH AS EXECUTION (5.0H.81 Stage A) and
         offers the one normal way to get a route only when there is none. It
         used to carry its own SYNC ASSIGNED ROUTE beside Settings' copy: two
         buttons, one meaning, and neither said whether the phone had a route. */
      (function () {
        const t = api.routeTruth ? api.routeTruth() : { hasRoute: false, stops: 0, server: 'UNKNOWN' };
        if (t.hasRoute) {
          return '<p class="small mb0"><strong>' + t.stops + ' stop' + (t.stops === 1 ? '' : 's') +
            '</strong>' + (t.date ? ' for ' + esc(t.date) : '') + ' · route downloaded.</p>';
        }
        const why = t.server === 'DRAFT' ? 'Mr. Ashcroft has not sent your route yet. It is still being planned.'
          : (t.server === 'NONE' ? 'No route is assigned to you yet.'
            : 'Could not reach HSF to check for your route.');
        return '<p class="small mb0">' + esc(why) + '</p>' +
          '<button type="button" class="btn btn--primary btn--sm" data-act="route-get">' +
          (t.syncing ? 'GETTING YOUR ROUTE…' : 'GET LATEST ROUTE') + '</button>';
      })() +
      /* REFERENCE, NOT INSTRUCTION.

         Three lines about browser storage sat at the same level as the button a
         driver came here to press. It is worth keeping — a phone that clears
         its storage mid-route is a real problem — but it is something you go
         and read once, not something you re-read every Saturday. Folded away,
         with the state itself still visible in the summary line so nothing is
         hidden, only quieted. */
      (routeName === 'setup'
        ? '<details class="det small muted" style="margin-top:10px">' +
            '<summary>Route saved on this phone' +
              (st.storagePersistent ? '' : ' — tap to read') + '</summary>' +
            '<p class="mb0" style="margin-top:6px">' +
              (st.storagePersistent
                ? 'This phone is set to keep your route and your progress.'
                : 'Your route is saved on this phone, but the phone ' +
                  'may clear it if storage runs low. ' +
                  (/\bHSFDriverNative\/\d/.test((typeof navigator !== 'undefined' && navigator.userAgent) || '')
                    ? 'Keep the app installed.'
                    : 'Keep the app installed from the Home Screen.')) +
            '</p>' +
          '</details>'
        : '') +
    '</div>');
  }
  return bits.join('');
}

function afterRender(routeName) {
  const host = document.getElementById('sharedPanel');
  if (!host) return;
  /* NEVER REBUILD THE PANEL UNDER A TYPING DRIVER (5.0H.12, finding A).

     This assignment replaces the whole panel, input and all. A poll result, a
     roster arriving, or an online/offline event landing mid-word would take
     the keyboard down and lose the caret. The suggestion region repaints
     itself in place instead — see paintNameRegion(). */
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (active && active.id === 'driverName') { paintNameRegion(); return; }
  /* MY TRUCK draws its card UNDER the page's title and truck list (driver-walkthrough-fixes-1). */
  const slot = routeName === 'mytruck' ? document.getElementById('myTruckSlot') : null;
  if (slot) { host.innerHTML = ''; slot.innerHTML = panelHtml(routeName); }
  else host.innerHTML = panelHtml(routeName);

  /* An unpaired phone needs the name list, and needs to keep checking whether
     someone approved it. Both start themselves — there is nothing for a driver
     to remember to press. */
  if (!sharedDataEnabled() && !state.revoked &&
      (routeName === 'setup' || routeName === 'stops')) {
    loadRoster();
    if (storedRequest()) startPolling();
  }

  /* A paired phone opening Settings reads its truck from the server. There is
     no local copy to fall back to any more — that was the whole defect. */
  if (sharedDataEnabled() && !state.revoked && (routeName === 'setup' || routeName === 'mytruck') &&
      state.truck === null && !state.truckLoading &&
      Date.now() - (state.truckTriedAt || 0) > 30000) {
    loadTruck();
  }

  /* The name input reports its own changes. `renderIfIdle` is used on every
     keystroke so the caret and the on-screen keyboard are never disturbed
     mid-word; the input's own value is left alone by the re-render because it
     is re-emitted with exactly what was typed. */
  /* CHOOSING A NAME IS THE WHOLE FLOW (5.0H.58, Phase 1). A <select> reports
     through `change`, not through the app's click delegation, so it is wired
     here — one listener, and the tap that closes the wheel is the tap that
     pairs the phone. */
  const pick = document.getElementById('driverPick');
  if (pick && !pick.dataset.wired) {
    pick.dataset.wired = '1';
    pick.addEventListener('change', function () {
      const v = pick.value;
      if (!v) return;
      if (v === '__unlisted') {
        state.unlistedOpen = true;
        pick.value = '';
        const a = app(); if (a) a.render();
        return;
      }
      state.unlistedOpen = false;
      pairAs(v);
    });
  }

  const nameInput = document.getElementById('driverName');
  if (nameInput && !nameInput.dataset.wired) {
    nameInput.dataset.wired = '1';
    /* `input` covers typing, paste and autofill in one event. This field now
       exists only to tell the Operator a name that is missing from the list. */
    nameInput.addEventListener('input', function () { typeName(nameInput.value); });
    if (document.activeElement !== nameInput && state.typedName) {
      try { nameInput.setSelectionRange(nameInput.value.length, nameInput.value.length); } catch {}
    }
  }
}

/* ---------------------------------------------------------------------------
   ALERTS ON THIS PHONE (driver-push-1, owner 2026-10-17: "make sure the app can send notifications to the
   drivers. Make it easy for them.")
   ---------------------------------------------------------------------------

   ONE ANSWER, computed here and drawn by Home and Settings (app.js alertsCardHtml / alertsSettingsHtml):

     ON                  nothing on Home (status only when wrong); Settings offers Send me a test alert
     OFF                 one big TURN ON ALERTS button: one tap asks the phone, subscribes, tells HSF
     NEEDS_HOME_SCREEN   an iPhone in a Safari tab: web push does not exist there (Apple delivers it only to an app
                         added to the Home Screen, iOS 16.4+), so instead of a button that cannot work, the three
                         steps: Share, Add to Home Screen, open HSF from the Home Screen. The button is there.
     BLOCKED             he said no once: the phone will not ask again, so the words say where to turn it on
     UNSUPPORTED         this browser has no web push at all (an old iPhone, an odd browser): Settings says so
     NATIVE              inside the HSF Driver iPhone app: WKWebView has no web push; native push is a later
                         app build (HSF_DRIVER_APP_NATIVE.md, "Push notifications"). Settings says so; Home says
                         nothing, because there is nothing he can do about it
     NOT_PAIRED / UNKNOWN  nothing anywhere

   SELF-REPAIRING. On every paired boot, a phone that already has permission makes sure its subscription exists and
   that HSF has it (a new endpoint after an iOS update, a server row that was retired): no tap, no card. */
const VAPID_PUBLIC_KEY_B64 =
  'BKe2kySdYS2JGKnwh0gk6PgzzIqib5NsYgfdOlv7jP6h_Iq5p66CxSzIAFO_N_MaceVQtHFS37GiWrrsw_jmzjU';
const ALERTS_ENDPOINT_KEY = 'hsf.alerts.endpoint';
const alerts = { state: 'UNKNOWN', busy: false, message: '', verified: false };

function vapidKeyBytes() {
  const s = VAPID_PUBLIC_KEY_B64.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function alertsEnv() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const ua = String(nav.userAgent || '');
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && Number(nav.maxTouchPoints) > 1);
  let standalone = false;
  try { standalone = !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || nav.standalone === true; }
  catch { standalone = nav.standalone === true; }
  const native = /\bHSFDriverNative\/\d/.test(ua);
  const supported = typeof window !== 'undefined' && 'serviceWorker' in nav && 'PushManager' in window && 'Notification' in window;
  return { isIOS, standalone, native, supported };
}
const savedEndpoint = () => { try { return localStorage.getItem(ALERTS_ENDPOINT_KEY) || ''; } catch { return ''; } };
const saveEndpoint = (e) => { try { if (e) localStorage.setItem(ALERTS_ENDPOINT_KEY, e); else localStorage.removeItem(ALERTS_ENDPOINT_KEY); } catch { /* private mode */ } };
function setAlerts(state, message) {
  const changed = alerts.state !== state || (message !== undefined && alerts.message !== message);
  alerts.state = state;
  if (message !== undefined) alerts.message = message;
  const a = app();
  if (changed && a && a.renderIfIdle) a.renderIfIdle();
}
async function swRegistration() {
  /* The Driver app's own worker (app.js registerSW), never the Operator's /operator/ one. */
  const reg = await navigator.serviceWorker.getRegistration('./').catch(() => null);
  if (reg) return reg;
  return navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' });
}
async function tellServer(sub) {
  const j = sub.toJSON();
  const res = await timedFetch('/api/driver/push-subscription', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() },
    body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys })
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.error && data.error.message) || 'HSF did not take it');
  saveEndpoint(j.endpoint);
}
/* The state at boot, and after anything changes. Never asks the person anything. */
export async function alertsRefresh() {
  if (!token()) { setAlerts('NOT_PAIRED'); return alerts.state; }
  const env = alertsEnv();
  if (env.native) { setAlerts('NATIVE'); return alerts.state; }
  if (env.isIOS && !env.standalone) { setAlerts('NEEDS_HOME_SCREEN'); return alerts.state; }
  if (!env.supported) { setAlerts('UNSUPPORTED'); return alerts.state; }
  const perm = Notification.permission;
  if (perm === 'denied') { setAlerts('BLOCKED'); return alerts.state; }
  if (perm !== 'granted') { setAlerts('OFF'); return alerts.state; }
  try {
    const reg = await swRegistration();
    let sub = reg ? await reg.pushManager.getSubscription() : null;
    /* Permission without a subscription: make one now (allowed once permission is granted), so a phone is never
       "allowed but deaf". */
    if (!sub && reg) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes() });
    if (!sub) { setAlerts('OFF'); return alerts.state; }
    if (savedEndpoint() !== sub.endpoint || !alerts.verified) {
      /* Once per boot: does HSF still have THIS subscription? If not, give it again. Offline: trust the phone. */
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        let on = savedEndpoint() === sub.endpoint;
        try {
          const r = await timedFetch('/api/driver/push-subscription?endpoint=' + encodeURIComponent(sub.endpoint),
            { headers: { Authorization: 'Bearer ' + token() } });
          const d = await r.json().catch(() => null);
          on = !!(r.ok && d && d.this_phone && d.this_phone.on);
        } catch { /* no answer: keep what the phone knows */ }
        if (!on) await tellServer(sub);
        alerts.verified = true;
      }
    }
    setAlerts('ON');
  } catch {
    setAlerts('OFF');
  }
  return alerts.state;
}
/* TURN ON ALERTS. Called straight from the tap: iOS only shows its permission prompt for a request made inside the
   user's gesture, so the prompt is asked for BEFORE anything else waits. */
export function alertsTurnOn() {
  const env = alertsEnv();
  if (!env.supported || (env.isIOS && !env.standalone) || env.native) return Promise.resolve(alertsRefresh());
  alerts.busy = true;
  let asked;
  try { asked = Notification.requestPermission(); } catch (e) { asked = Promise.reject(e); }
  return Promise.resolve(asked).then(async (perm) => {
    if (perm === 'denied') { setAlerts('BLOCKED', ''); return { ok: false, why: 'BLOCKED' }; }
    if (perm !== 'granted') { setAlerts('OFF', 'Tap Allow when the phone asks.'); return { ok: false, why: 'NOT_ALLOWED' }; }
    const reg = await swRegistration();
    await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ||
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes() }));
    await tellServer(sub);
    alerts.verified = true;
    setAlerts('ON', '');
    return { ok: true };
  }).catch((e) => {
    setAlerts(Notification.permission === 'denied' ? 'BLOCKED' : 'OFF',
      'Alerts did not turn on' + (e && e.message ? ' (' + e.message + ')' : '') + '. Try again with signal.');
    return { ok: false, why: 'FAILED' };
  }).finally(() => { alerts.busy = false; });
}
export async function alertsTest() {
  try {
    const res = await timedFetch('/api/driver/push-test', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() }, body: '{}' });
    const data = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, says: (data && data.error && data.error.message) || 'The test did not send.' };
    return { ok: !!(data && data.accepted), says: (data && data.says) || 'Sent.' };
  } catch {
    return { ok: false, says: 'No signal. Try again when you have some.' };
  }
}

/* ---------------------------------------------------------------------------
   HIS OWN REFERRALS (review-ref-1, owner 2026-11-14: "a clear way for the guys to level up")

   { named, ordered, delivered, recent } from the server, kept on the phone per driver so Home and Help show the last
   numbers with no signal. Practice never calls out. Nothing about pay.
   --------------------------------------------------------------------------- */
const MY_REFERRALS_KEY = 'hsfMyReferrals_v1';
function myReferrals() {
  if (state.myReferrals) return state.myReferrals;
  try {
    const kept = JSON.parse(localStorage.getItem(MY_REFERRALS_KEY) || 'null');
    if (kept && kept.data && kept.driver === ((identity() || {}).id || null)) return kept.data;
  } catch { /* an unreadable copy is no copy */ }
  return null;
}
async function loadMyReferrals() {
  if (!sharedDataEnabled() || isPracticeMode() || state.myReferralsLoading) return;
  state.myReferralsLoading = true;
  const res = await fetchMyReferrals().catch(() => ({ ok: false }));
  state.myReferralsLoading = false;
  if (res && res.ok && res.data) {
    const d = res.data;
    const next = { named: Number(d.named) || 0, ordered: Number(d.ordered) || 0, delivered: Number(d.delivered) || 0,
      recent: Array.isArray(d.recent) ? d.recent.slice(0, 5) : [] };
    const changed = JSON.stringify(next) !== JSON.stringify(myReferrals());
    state.myReferrals = next;
    try { localStorage.setItem(MY_REFERRALS_KEY, JSON.stringify({ driver: (identity() || {}).id || null, data: next })); } catch { /* best effort */ }
    const a = app();
    if (changed && a) a.renderIfIdle();
  }
}

/* ---------------------------------------------------------------------------
   Wire-up
   --------------------------------------------------------------------------- */
const api = {
  boot, unpair, sync, flush, mirror, status, afterRender, acceptPending,
  /* 5.0H.62 — the phone has to be able to say whether it can actually keep a
     promise, and whether a previous queue was found damaged. */
  queueProbe: () => (queue ? queue.probe() : false),
  queueCorruption: () => (queue ? queue.takeCorruption() : null),
  queueCorruptRaw: () => (queue ? queue.corruptRaw() : null),
  queuePending: () => (queue ? queue.pending() : []),
  queueDead: () => (queue ? queue.dead() : []),
  queueAcked: () => (queue ? queue.acked() : []),
  /* 5.0H.62 — can this phone do Saturday, and tell the server so. */
  phoneReadiness, reportReadiness, READY_REASONS,
  /* driver-push-1: alerts on this phone. */
  alertsState: () => ({ state: alerts.state, busy: alerts.busy, message: alerts.message }),
  alertsRefresh, alertsTurnOn, alertsTest,
  /* 5.0H.62 — the driver who did the work closes it out himself. */
  getUnresolved, recordLateCloseout,
  checkAtBoundary, pendingRouteSummary, takeTodayRoute, pendingNewDay,
  requestPersistentStorage, clearRevoked,
  checkpoint, sendCheckpoint, checkForRecovery, dismissRecovery, compareProgress, recover,
  loadRoster, chooseDriver, pairAs, requestAccess, checkRequest, cancelRequest, reconnect,
  typeName, pickName, clearName, askToBeAdded, matchDrivers, foldName, paintNameRegion,
  loadTruck, saveTruck, flushTruckDraft, openTruck, closeTruck,
  /* truck-pick-1 */
  loadDayTruck, pickDayTruck, flushDayTruck, dayTruckState,
  /* review-ref-1 */
  loadMyReferrals, myReferrals,
  /* on-time-1 */
  reportRunningLate, reportGapReason, flushOnTime, lateReportFor,
  /* barn-checkin-1 */
  checkInAtBarn, checkinFor, flushCheckins,
  /* no-idle-1 */
  reportEarlyAsk, reportEarlyAnswer,
  openCorrection, closeCorrection, correctionSetLine, correctionAddLine,
  correctionRemoveLine, submitCorrection, flushCorrections,
  loadReadiness, confirmReadiness, leaveBarn, flushDepartures, flushBarnOutboxes,
  departureQueueSize: () => (state.departureQueue || []).filter((q) => !q.refused).length,
  loadLoads, recordLoad, flushLoadEvents, flushReadiness,
  closeDay, flushDayClose, dayCloseState, answerOpenStop, leaveOpenStop,
  startLocationSharing, stopLocationSharing,
  /* Read by the Driver's home screen and Settings so the phone can say, in
     plain words, whether it is sharing and what kind of sharing it is. */
  locationState: () => location.state(),
  /* live-track-1: the explainer's ALLOW LOCATION button (the phone's own prompt; nothing is sent). */
  requestLocationPermission: () => location.requestPermission().then((r) => { const a = app(); if (a) a.render(); return r; }),
  locationTarget: (t) => location.setTarget(t),
  flushLocation: () => location.flush(),
  loadsState: () => state.loads,
  loadsStatus: () => ({ sync: state.loadsSync, queued: state.loadEventQueue.length }),
  routeUpdateState: () => state.routeUpdate,
  acceptQueueSize: () => state.acceptQueue.length,
  flushAcceptances,
  correctionState: () => state.correction,
  correctionStatus: () => ({ sync: state.correctionSync, error: state.correctionError,
    queued: state.correctionQueue.length }),
  readinessState: () => state.readiness,
  /* DP1: the list the screens draw even with no fetch, and the one departure as the phone knows it. */
  readinessOrLocal: (date) => readinessOrLocal(date),
  departureFor: (routeId, date) => departureFor(routeId, date),
  departureOutstanding: () => state.departureOutstanding || null,
  /* FR1: what the phone itself verified for the system items (route packet,
     offline media, load list), and a way to re-run it when the offline state
     changes. The screen draws these instead of asking the driver to vouch. */
  systemChecks: () => (systemChecksLast ? systemChecksLast.checks : null),
  runSystemReadiness: (date) => runSystemReadiness(date).catch(() => {}),
  /* THE ONE ROUTE TRUTH EVERY SCREEN READS (5.0H.81 Stage A): what is on this
     phone (from the shift, the execution store) and what the server said last
     time it was asked. No screen keeps its own copy. */
  routeTruth: () => {
    const a = app();
    const shift = a && a.getShift ? a.getShift() : null;
    const shape = a && a.routeShape ? a.routeShape() : {};
    const stops = shift && Array.isArray(shift.stops) ? shift.stops.length : 0;
    return {
      hasRoute: !!(shape && shape.routeId),
      routeId: (shape && shape.routeId) || null,
      version: (shape && shape.routeVersion) || null,
      date: (shape && shape.routeDate) || null,
      stops,
      server: state.routeCheck ? state.routeCheck.server : 'UNKNOWN',
      serverDraftDate: state.routeCheck ? state.routeCheck.draftDate || null : null,
      checkedAt: state.routeCheck ? state.routeCheck.at : null,
      /* The route HSF offered on the last check (stale-route-1): Help offers "Get today's route" when it is not
         the one on this phone. */
      serverRouteId: state.routeCheck && state.routeCheck.server === 'ROUTE' ? state.routeCheck.routeId || null : null,
      serverRouteDate: state.routeCheck && state.routeCheck.server === 'ROUTE' ? state.routeCheck.date || null : null,
      pendingUpdate: !!state.pendingPlan,
      pendingNewDay: pendingNewDay(),
      syncing: !!state.syncing
    };
  },
  /* SWITCH DRIVER is the explicit secondary action; unpairing is what it is. */
  switchDriver: () => { unpair(); const a = app(); if (a) a.render(); },
  /* Read by the Driver's BEFORE YOU LEAVE screen so it can say NO SIGNAL
     honestly rather than showing a checklist that looks shared and is not. */
  readinessSyncState: () => state.readinessSync,
  /* Read by app.js's truckPlannable(): the server's answer, never the local
     draft's. Returns false until the profile has actually been read. */
  truckReady: () => !!state.truckReady,
  /* The truck HSF has on file for this driver (year, make, model), or null (livefix-3-store-3, from
     appstore-web-1): Settings' "Save and start" adopts it when the phone's own draft is empty. */
  serverTruck: () => (state.truck ? { year: state.truck.year || '', make: state.truck.make || '',
                                       model: state.truck.model || '' } : null),
  dismissPending() { state.pendingPlan = null; const a = app(); if (a) a.render(); },

  /* LC1: WHETHER HE CAN WORK. Straight through to the server both ways, with no local copy kept.
     Availability is a fact about a day HSF is planning right now, and a stale answer cached on a
     phone is worse than no answer: it would show him a yes he has since changed, or hide an ask he
     has not seen. Both calls return the server's own view and the screen renders that. */
  myAvailability: (date) => fetchMyAvailability(date),
  saveMyAvailability: (payload) => sendMyAvailability(payload),

  enabled: sharedDataEnabled,
  queueRef: () => queue,
  /* order-photos-1: the customer's photos on the stop. orderPhotoNow is the object URL already made on this page (or
     null), orderPhotoSrc resolves one from the saved bytes, orderPhotosState says how many are saved on this phone. */
  orderPhotoNow: (id) => photoObjectUrls.get(id) || null,
  orderPhotoSrc: (id) => orderPhotoSrc(id),
  orderPhotosState: () => ({ expected: photoState.expected, saved: photoState.saved, missing: photoState.missing.slice(), at: photoState.at }),
  cacheOrderPhotos: () => cacheOrderPhotos(),
  /* price-photo-1: the stack photo. stackPhotoAdd saves it on the phone and sends it on its own (a promise of the saved
     record); stackPhotoState is what one stop's photos are doing right now ({ queued, sent, refused, lastError } or
     null), drawn without waiting; stackPhotoBytes is a photo still on the phone (a thumbnail after a reload). */
  stackPhotoAdd: (rec) => {
    if (isPracticeMode()) return Promise.resolve({ skipped: 'PRACTICE' });
    return stackPhotos().add(rec).then((r) => { refreshStackState().catch(() => {}); return r; });
  },
  stackPhotoState: (stopId) => (stackState.byStop[stopId] ? { ...stackState.byStop[stopId], durable: stackState.durable } : null),
  stackPhotoBytes: (id) => stackPhotos().bytesOf(id),
  stackPhotoPump: () => pumpStackPhotos()
};

if (typeof globalThis !== 'undefined') {
  const ns = (globalThis.HSF = globalThis.HSF || {});
  ns.shared = api;
}

boot();

if (typeof window !== 'undefined') {
  /* Check for an assigned route when the app opens or comes back to the
     foreground WITH signal. Never mid-stop: sync() only reports, and applying
     an update to a started route always needs a tap. */
  const maybeSync = () => {
    if (!sharedDataEnabled()) return;
    if (document.visibilityState !== 'visible') return;
    if (navigator.onLine === false) return;
    sync({ manual: false });
    flush();
    sendCheckpoint();
    checkForRecovery();
  };
  window.addEventListener('load', () => setTimeout(maybeSync, 1200));
  document.addEventListener('visibilitychange', maybeSync);
  /* LOCATION THAT LOOKS AFTER ITSELF (live-track-1, owner 2026-11-14). On opening and every time the app comes back:
     carry on a route that is sharing (the page may have been reloaded while away), on the iPhone app make sure the
     location engine is running and tell HSF what was found, and while the app is open on route day before GO, notice
     the phone leaving the barn and start sharing for his route. Never in Practice, never unpaired. */
  const locationAlive = () => {
    if (!sharedDataEnabled() || !token() || isPracticeMode()) return;
    if (document.visibilityState !== 'visible') return;
    location.foreground({ onHealth: (r) => locationRequest(r).catch(() => null) })
      .then(() => startIfLeftButNotSharing())
      .then(() => checkBarnGeofence()).catch(() => null);
    location.checkPermission().catch(() => null);
  };
  window.addEventListener('load', () => setTimeout(locationAlive, 2000));
  document.addEventListener('visibilitychange', locationAlive);
  setInterval(() => { if (document.visibilityState === 'visible') checkBarnGeofence(); }, 60000);
  /* BACK FROM SETTINGS (release-c location): a driver told to set Always comes back to HSF, and that is when
     the change is read and told to HSF. Sent only when it changed. */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && sharedDataEnabled()) location.checkPermission().catch(() => null);
  });
  window.addEventListener('online', () => {
    state.online = true;
    /* An unpaired phone waiting for the name list asks at once (DP1). */
    retryRosterNow();
    state.truckTriedAt = 0;
    const a = app(); if (a) a.renderIfIdle();
    maybeSync();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) retryRosterNow();
  });
  window.addEventListener('offline', () => {
    state.online = false;
    const a = app(); if (a) a.renderIfIdle();
  });
}

export default api;
