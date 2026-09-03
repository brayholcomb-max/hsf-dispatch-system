/* LOCATION SHARING, ON THE PHONE (5.0H.50).
 *
 * WHAT THIS IS HONEST ABOUT, because the whole feature is worthless otherwise:
 *
 * A web page cannot follow a truck. `navigator.geolocation.watchPosition` runs
 * while the page is alive and in front of the driver; iOS suspends a
 * backgrounded PWA within seconds, Android throttles it, and no service worker
 * anywhere has access to the Geolocation API. There is no arrangement of
 * timers, wake locks or background sync that changes this. A web build that
 * claimed to track a driver with the phone in their pocket would be lying, and
 * the Operator would draw a dot that stopped moving the moment the driver put
 * the phone down.
 *
 * So this module has two providers and says which one it is using:
 *
 *   NATIVE_BACKGROUND — the HSF Driver app installed on the phone. The native
 *                       shell registers `window.HSFLocationNative` and the OS
 *                       keeps delivering positions with the app backgrounded
 *                       and the screen locked.
 *   WEB_FOREGROUND    — the browser. Updates only while the app is open on
 *                       screen. Reported as exactly that, everywhere.
 *
 * The rest of the Driver app does not care which. Route execution is identical.
 *
 * WHEN IT RUNS: only during active HSF work. Sharing starts when the driver
 * leaves the barn on an approved route and stops when the route is closed. It
 * is not a background service that lives on the phone; there is no code path
 * here that samples without an open server session, and the server refuses
 * samples for a session it has closed. */

const QUEUE_KEY = 'hsfLocationQueue_v1';
const STATE_KEY = 'hsfLocationState_v1';
/* A day of driving at the moving cadence is roughly 700 samples. A queue longer
   than this is a phone that has been offline for a very long time, and the
   oldest fixes are the least useful. */
const MAX_QUEUED = 900;
/* Never send more than the server accepts in one request. */
const MAX_PER_POST = 200;

export const PROVIDERS = { NATIVE: 'NATIVE_BACKGROUND', WEB: 'WEB_FOREGROUND' };

export function detectProvider(win = typeof window === 'undefined' ? null : window) {
  if (win && win.HSFLocationNative && typeof win.HSFLocationNative.start === 'function') {
    return PROVIDERS.NATIVE;
  }
  if (win && win.navigator && win.navigator.geolocation) return PROVIDERS.WEB;
  return null;
}

/* ONE STATE, AND THE STATES ARE MUTUALLY EXCLUSIVE (5.0H.51, Parts 12–14).
 *
 * A screenshot caught the phone saying all three of these at once:
 *
 *     LOCATION SHARING ON
 *     Location permission is off for this phone.
 *     [ TURN OFF SHARING ]
 *
 * They cannot all be true, and the reason they appeared together is that the
 * screen was rendering three independent flags. There is now one function that
 * answers "what is the location situation" with exactly one answer, and the
 * screen renders that answer and nothing else.
 *
 * ON IS AN OBSERVATION, NOT AN INTENTION. A JavaScript flag saying sharing
 * should be running is not evidence that it is. Saying ON requires the
 * permission, the mechanism and — once the first minute is past — an actual
 * fix. */
export const LOCATION_STATES = {
  OFF: 'OFF',                        /* no active route: nothing is collected */
  NEEDS_PERMISSION: 'NEEDS_PERMISSION',
  STARTING: 'STARTING',              /* asked for, no fix yet — the first moments */
  APP_OPEN: 'APP_OPEN',              /* web: reporting while the app is on screen */
  BACKGROUND: 'BACKGROUND',          /* native: reporting with the phone locked */
  DELAYED: 'DELAYED',                /* sharing, but nothing heard for a while */
  ERROR: 'ERROR'
};

/* Longer than a couple of cadence periods: below this, silence is normal. */
const DRIVER_STALE_SECONDS = 600;
/* How long a just-started session may go without a fix before it is worth
   mentioning. A cold GPS fix outdoors takes seconds; indoors it can take a
   minute. */
const STARTUP_GRACE_SECONDS = 90;

export function locationSituation({
  sharing, provider, permission, lastFixAt, startedAt, error, queued = 0,
  now = Date.now()
} = {}) {
  const ageOf = (iso) => {
    const t = Date.parse(iso || '');
    return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 1000)) : null;
  };

  if (!sharing) {
    return {
      code: LOCATION_STATES.OFF,
      headline: 'Location sharing off',
      detail: 'It turns on by itself when you leave the barn, and off when you ' +
              'close out the route.',
      action: null, tone: 'quiet'
    };
  }
  if (permission === 'DENIED') {
    /* THE ONE THE SCREENSHOT GOT WRONG. Sharing cannot be on without
       permission, so this state never offers to turn anything off — it offers
       the only thing that helps. */
    return {
      code: LOCATION_STATES.NEEDS_PERMISSION,
      headline: 'Location needed for this route',
      detail: 'Share your location while you are delivering so HSF can keep ' +
              'customer times right.',
      action: { label: 'ENABLE LOCATION', act: 'loc-enable' }, tone: 'attention'
    };
  }
  if (error) {
    return {
      code: LOCATION_STATES.ERROR,
      headline: 'Location is not working',
      detail: String(error),
      action: { label: 'TRY AGAIN', act: 'loc-retry' }, tone: 'attention'
    };
  }

  const fixAge = ageOf(lastFixAt);
  const sessionAge = ageOf(startedAt);
  if (fixAge === null) {
    if (sessionAge !== null && sessionAge <= STARTUP_GRACE_SECONDS) {
      return {
        code: LOCATION_STATES.STARTING,
        headline: 'Finding your location…',
        detail: null, action: null, tone: 'quiet'
      };
    }
    return {
      code: LOCATION_STATES.DELAYED,
      headline: 'Location not updating',
      detail: queued ? queued + ' update(s) waiting for signal.' : 'No signal yet.',
      action: null, tone: 'attention'
    };
  }
  if (fixAge > DRIVER_STALE_SECONDS) {
    return {
      code: LOCATION_STATES.DELAYED,
      headline: 'Location not updating',
      detail: queued ? queued + ' update(s) waiting for signal.' : null,
      action: null, tone: 'attention'
    };
  }

  return provider === PROVIDERS.NATIVE
    ? { code: LOCATION_STATES.BACKGROUND, headline: 'Sharing location',
        detail: 'Keeps working when your phone is locked.', action: null, tone: 'ok' }
    /* NEVER DESCRIBED AS BACKGROUND. A web build stops the moment the app
       leaves the screen, and the driver is told that in one clause. */
    : { code: LOCATION_STATES.APP_OPEN, headline: 'Sharing location',
        detail: 'While this app is open.', action: null, tone: 'ok' };
}

/**
 * The controller.
 *
 * `post(path, body)` is injected so this module never learns about tokens; the
 * Driver's existing authenticated poster does that job and this one only knows
 * about positions.
 */
export function createLocationSharing({
  post, storage = (typeof localStorage === 'undefined' ? null : localStorage),
  win = (typeof window === 'undefined' ? null : window),
  now = () => Date.now(), onChange = () => {}
} = {}) {
  let provider = detectProvider(win);
  let watchId = null;
  let timer = null;
  let running = false;
  let session = null;
  let lastSentAt = 0;
  let lastSentPoint = null;
  let lastFix = null;
  let target = null;             /* where the driver is heading, for the cadence */
  let cadence = { mode: 'MOVING', every_seconds: 45, or_metres: 250 };
  let lastError = null;
  let permission = 'UNKNOWN';

  const store = {
    read(key, fallback) {
      if (!storage) return fallback;
      try { const v = storage.getItem(key); return v ? JSON.parse(v) : fallback; }
      catch { return fallback; }
    },
    write(key, value) {
      if (!storage) return;
      try { storage.setItem(key, JSON.stringify(value)); } catch { /* full or private */ }
    }
  };

  function queued() { return store.read(QUEUE_KEY, []); }
  function setQueue(list) {
    /* OLDEST FIRST OUT. A sample from ninety minutes ago has already been
       superseded as "where is he"; the recent tail is what has value. */
    store.write(QUEUE_KEY, list.slice(-MAX_QUEUED));
  }

  function persist() {
    store.write(STATE_KEY, session
      ? { session_id: session.session_id, route_id: session.route_id,
          date: session.date, provider, started_at: session.started_at }
      : null);
  }

  function state() {
    const situation = locationSituation({
      sharing: running, provider, permission,
      lastFixAt: lastFix ? lastFix.recorded_at : null,
      startedAt: session ? session.started_at : null,
      error: lastError, queued: queued().length, now: now()
    });
    return {
      sharing: running,
      provider,
      /* ONE ANSWER. The screen renders this and nothing else. */
      situation,
      says: situation.headline,
      session_id: session ? session.session_id : null,
      route_id: session ? session.route_id : null,
      delivery_date: session ? session.date : null,
      queued: queued().length,
      last_fix_at: lastFix ? lastFix.recorded_at : null,
      permission,
      error: lastError,
      /* A web build must never be described as background tracking, and the
         Operator is told the same thing by the server. */
      background_capable: provider === PROVIDERS.NATIVE
    };
  }

  function changed() { try { onChange(state()); } catch { /* never break the app */ } }

  function metresBetween(a, b) {
    if (!a || !b) return Infinity;
    const R = 6371000, rad = (d) => (d * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /* WORTH SENDING? The cadence the server handed back, applied on the phone so
     that a driver parked for forty minutes at a customer's house costs forty
     minutes of nothing rather than forty minutes of radio. */
  function worthSending(fix) {
    const sinceMs = now() - lastSentAt;
    if (sinceMs < 20000) return false;                       /* the hard floor */
    if (sinceMs >= (cadence.every_seconds || 45) * 1000) return true;
    const moved = metresBetween(lastSentPoint, fix);
    return moved >= (cadence.or_metres || 250);
  }

  function accept(fix) {
    lastFix = fix;
    if (!running) return;
    if (!worthSending(fix)) return;
    lastSentAt = now();
    lastSentPoint = { lat: fix.lat, lng: fix.lng };
    const list = queued();
    list.push(fix);
    setQueue(list);
    changed();
    flush();
  }

  function fixFrom(position) {
    const c = position && position.coords ? position.coords : position;
    if (!c || !Number.isFinite(Number(c.latitude)) || !Number.isFinite(Number(c.longitude))) {
      return null;
    }
    return {
      /* The phone's own key for this fix, so a queue that drains twice after a
         tunnel cannot write it twice. */
      write_key: 'loc_' + (session ? session.session_id : 'x') + '_' +
                 Math.round(Number(position.timestamp || now())) + '_' +
                 Math.round(Number(c.latitude) * 1e5) + '_' +
                 Math.round(Number(c.longitude) * 1e5),
      recorded_at: new Date(Number(position.timestamp || now())).toISOString(),
      lat: Number(c.latitude), lng: Number(c.longitude),
      accuracy_m: Number.isFinite(Number(c.accuracy)) ? Number(c.accuracy) : null,
      heading: Number.isFinite(Number(c.heading)) ? Number(c.heading) : null,
      speed_mps: Number.isFinite(Number(c.speed)) ? Number(c.speed) : null,
      source: provider || PROVIDERS.WEB
    };
  }

  let flushing = false;
  async function flush() {
    if (flushing || !session || !post) return { ok: false };
    if (win && win.navigator && win.navigator.onLine === false) return { ok: false, offline: true };
    const list = queued();
    if (!list.length) return { ok: true, sent: 0 };
    flushing = true;
    try {
      const batch = list.slice(0, MAX_PER_POST);
      const res = await post('/api/driver/location', {
        samples: batch,
        target: target && Number.isFinite(target.lat)
          ? { lat: target.lat, lng: target.lng } : undefined
      });
      if (res && res.ok) {
        setQueue(list.slice(batch.length));
        if (res.next_sample) cadence = res.next_sample;
        /* THE SERVER CLOSED THE DAY. Stop immediately: a phone must not keep
           sampling into a session that no longer exists. */
        if (res.tracking === false) await stop('SERVER_CLOSED', { tellServer: false });
        lastError = null;
      } else if (res && res.status === 401) {
        await stop('UNAUTHORIZED', { tellServer: false });
      } else {
        lastError = (res && res.message) || 'Location could not be sent';
      }
      changed();
      return { ok: !!(res && res.ok), sent: batch.length };
    } catch (e) {
      lastError = String((e && e.message) || e);
      return { ok: false, error: lastError };
    } finally {
      flushing = false;
    }
  }

  function beginWatching() {
    if (provider === PROVIDERS.NATIVE) {
      /* The native shell owns the OS permission prompt, the background mode and
         the Android foreground-service notification. It hands positions back in
         the same shape the browser uses so nothing downstream has to branch. */
      win.HSFLocationNative.start({
        cadence,
        onPosition: (position) => { const f = fixFrom(position); if (f) accept(f); },
        onError: (err) => { lastError = String((err && err.message) || err); changed(); },
        onPermission: (p) => { permission = String(p || 'UNKNOWN'); changed(); }
      });
      return;
    }
    if (!win || !win.navigator || !win.navigator.geolocation) return;
    watchId = win.navigator.geolocation.watchPosition(
      (position) => {
        permission = 'GRANTED';
        const f = fixFrom(position);
        if (f) accept(f);
      },
      (err) => {
        permission = err && err.code === 1 ? 'DENIED' : permission;
        lastError = err && err.code === 1
          ? 'Location permission is off for this phone. Turn it on so the ' +
            'Operator can see where you are.'
          : String((err && err.message) || err);
        changed();
      },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 }
    );
    /* The browser only fires watchPosition when the position CHANGES, and a
       truck stopped at a customer's house changes nothing for forty minutes. A
       heartbeat keeps the queue draining and the Operator's clock honest. */
    timer = win.setInterval(() => { flush(); }, 60000);
  }

  function endWatching() {
    if (provider === PROVIDERS.NATIVE && win && win.HSFLocationNative) {
      try { win.HSFLocationNative.stop(); } catch { /* already stopped */ }
    }
    if (watchId !== null && win && win.navigator && win.navigator.geolocation) {
      try { win.navigator.geolocation.clearWatch(watchId); } catch { /* gone */ }
      watchId = null;
    }
    if (timer !== null && win) { win.clearInterval(timer); timer = null; }
  }

  return {
    state,
    provider: () => provider,
    setTarget(t) {
      target = t && Number.isFinite(Number(t.lat))
        ? { lat: Number(t.lat), lng: Number(t.lng) } : null;
    },

    /** Start sharing for one approved route. Idempotent. */
    async start({ routeId, date, startedBy = 'DRIVER_STARTED', practice = false } = {}) {
      if (!post || !routeId) return { ok: false, why: 'no route' };
      provider = detectProvider(win);
      if (!provider) return { ok: false, why: 'this phone cannot share location' };
      if (running && session && session.route_id === routeId) return { ok: true, already: true };

      const res = await post('/api/driver/location', {
        action: 'START', route_id: routeId, date, provider,
        started_by: startedBy, practice
      });
      if (!res || !res.ok) {
        lastError = (res && res.message) || 'Location sharing could not be started';
        changed();
        return { ok: false, why: lastError };
      }
      session = { session_id: res.session_id, route_id: routeId, date,
                  started_at: new Date(now()).toISOString() };
      if (res.cadence && res.cadence.MOVING) cadence = res.cadence.MOVING;
      running = true;
      persist();
      beginWatching();
      changed();
      return { ok: true, session_id: res.session_id, provider };
    },

    /** Stop sharing. Always safe to call; called on route close and by hand. */
    async stop(reason = 'DRIVER_STOPPED', { tellServer = true } = {}) {
      return stop(reason, { tellServer });
    },

    flush,

    /** Re-attach to a session that survived an app restart, without opening a
     *  second one. The server is the authority on whether it is still open. */
    async resume() {
      if (!post) return { ok: false };
      const saved = store.read(STATE_KEY, null);
      const res = await post('/api/driver/location', null, 'GET');
      if (res && res.ok && res.tracking) {
        session = { session_id: res.session_id,
                    route_id: (saved && saved.route_id) || null,
                    date: res.delivery_date,
                    started_at: res.started_at };
        provider = detectProvider(win);
        running = true;
        if (res.cadence && res.cadence.MOVING) cadence = res.cadence.MOVING;
        persist();
        beginWatching();
        changed();
        return { ok: true, resumed: true };
      }
      if (saved) { session = null; running = false; persist(); }
      changed();
      return { ok: true, resumed: false };
    }
  };

  async function stop(reason, { tellServer = true } = {}) {
    endWatching();
    const had = session;
    running = false;
    /* A problem with sharing is a problem about sharing. Once sharing is over
       the message is stale advice about a thing that is no longer happening. */
    lastError = null;
    if (had && tellServer && post) {
      /* Flush what is left BEFORE closing: the last minutes of a route are the
         ones that say when the driver actually got back. */
      try { await flush(); } catch { /* the day still ends */ }
      try { await post('/api/driver/location', { action: 'STOP', reason }); }
      catch { /* the server's own timeout closes it if this never arrives */ }
    }
    session = null;
    persist();
    changed();
    return { ok: true, stopped: !!had, reason };
  }
}
