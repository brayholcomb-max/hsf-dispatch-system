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
/* The route the driver himself turned sharing off for (release-c location), so Settings can offer to turn
   it back on after the app restarts. */
const TURNED_OFF_KEY = 'hsfLocationTurnedOff_v1';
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

/* WHAT THIS PHONE IS ALLOWED TO DO WITH LOCATION, AS IT CAN KNOW IT (release-c location).
 *
 * Never asks for anything: reading a permission must not pop a prompt at the driver.
 *
 *   iPhone app   window.HSFLocationNative.status() (shipped in build 4) gives iOS's own answer:
 *                ALWAYS, WHEN_IN_USE, DENIED, RESTRICTED, NOT_DETERMINED. Fields a later build may add
 *                (precise, servicesEnabled, lowPower) are read when present and never guessed.
 *   web          navigator.permissions 'geolocation': GRANTED, PROMPT or DENIED. A watchPosition
 *                PERMISSION_DENIED is the same fact, and wins over a permissions API that disagrees.
 *
 * Precision, Location Services and Low Power are UNKNOWN here unless the phone actually says; the server
 * reads precision from the accuracy of the fixes it already receives. */
const ERROR_WORDS = { 1: 'PERMISSION_DENIED', 2: 'POSITION_UNAVAILABLE', 3: 'TIMEOUT' };
const onOff = (v) => (v === true ? 'ON' : (v === false ? 'OFF' : 'UNKNOWN'));
export async function readPermission({ win, provider, errorCode = null } = {}) {
  const out = { provider: provider || null, permission: 'UNKNOWN', precision: 'UNKNOWN',
    services: 'UNKNOWN', low_power: 'UNKNOWN', error: ERROR_WORDS[errorCode] || null };
  try {
    if (provider === PROVIDERS.NATIVE && win && win.HSFLocationNative &&
        typeof win.HSFLocationNative.status === 'function') {
      const st = await win.HSFLocationNative.status();
      const p = String((st && st.permission) || '').toUpperCase();
      if (['ALWAYS', 'WHEN_IN_USE', 'DENIED', 'RESTRICTED', 'NOT_DETERMINED'].indexOf(p) !== -1) out.permission = p;
      if (st && typeof st.precise === 'boolean') out.precision = st.precise ? 'PRECISE' : 'APPROXIMATE';
      if (st && typeof st.servicesEnabled === 'boolean') out.services = onOff(st.servicesEnabled);
      if (st && typeof st.lowPower === 'boolean') out.low_power = onOff(st.lowPower);
    } else if (win && win.navigator && win.navigator.permissions &&
               typeof win.navigator.permissions.query === 'function') {
      const st = await win.navigator.permissions.query({ name: 'geolocation' });
      const s = String((st && st.state) || '').toUpperCase();
      if (s === 'GRANTED' || s === 'PROMPT' || s === 'DENIED') out.permission = s;
    }
  } catch { /* UNKNOWN is the honest answer */ }
  if (out.error === 'PERMISSION_DENIED' && out.permission !== 'ALWAYS' && out.permission !== 'WHEN_IN_USE') {
    out.permission = 'DENIED';
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------------------------
   EFFORTLESS AND HARD TO MISS (live-track-1, owner 2026-11-14 after Saturday morning's field data: Bowman tapped GO and was
   never asked; Warrick on Always went dark 35 min; three drivers drove without tapping GO. "The app needs to be performing
   well so it's easy for them to do this.")
   ------------------------------------------------------------------------------------------------------------------ */

/* What to show the driver about permission, from the newest readPermission() answer. One word each:
     OK         Always (iPhone app) or allowed (web): nothing to show
     UPGRADE    iPhone app on While Using: works while the route was started on screen; ask for Always
     ASK        never asked (iPhone NOT_DETERMINED, web PROMPT) or unknown on the iPhone app: the one-screen explainer
     DENIED     off, blocked, or Location Services off: the red banner with Open Settings, on every screen */
export function permissionNeed(report) {
  const r = report || {};
  const p = String(r.permission || 'UNKNOWN').toUpperCase();
  if (p === 'DENIED' || p === 'RESTRICTED' || r.services === 'OFF' || r.error === 'PERMISSION_DENIED') return 'DENIED';
  if (p === 'ALWAYS' || p === 'GRANTED') return 'OK';
  if (p === 'WHEN_IN_USE') return 'UPGRADE';
  if (p === 'NOT_DETERMINED' || p === 'PROMPT') return 'ASK';
  return r.provider === PROVIDERS.NATIVE ? 'ASK' : 'OK';
}

/* THE iPHONE APP STOPPED SENDING? (Warrick, 11/14.) Read when the app comes back to the screen, from the app's own status()
   and the server's answer about the session. Build 4 sends nothing while the truck is still (iOS's 25 m filter), so a
   quiet stretch alone is not a fault; the engine not running while the day's session is open is.
     REARM     the session is open but the engine is not running (or not updating): start it again (idempotent)
     STOP      the engine runs but the session is closed: stop it (never track past FINISH DAY)
     OK        nothing to do */
export function nativeHealth({ status = null, serverTracking = false } = {}) {
  const st = status || {};
  const running = !!st.active && st.updating !== false;
  if (serverTracking && !running) return { verdict: 'REARM', why: st.active ? 'NOT_UPDATING' : 'NOT_RUNNING' };
  if (!serverTracking && st.active) return { verdict: 'STOP', why: 'SESSION_CLOSED' };
  return { verdict: 'OK', why: null };
}

/* LEFT THE BARN WITHOUT TAPPING GO (Conrad, Barrett, Milo, 11/14). Decided on the phone from fixes it never sends: a fix
   inside the barn's radius this route day, then a fix outside it, both believable. Never before he has been seen at the
   barn, so a driver opening the app at home is never started. */
export const BARN_LEAVE_RADIUS_M = 400;
export function barnGeofence({ seenAtBarn = false, fix = null, barn = null } = {}) {
  if (!fix || !barn || !Number.isFinite(Number(barn.lat)) || !Number.isFinite(Number(barn.lng))) return { at_barn: null, left: false };
  const acc = Number(fix.accuracy_m);
  if (Number.isFinite(acc) && acc > 100) return { at_barn: null, left: false };    // too vague to judge either way
  const R = 6371000, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(Number(fix.lat) - Number(barn.lat)), dLng = rad(Number(fix.lng) - Number(barn.lng));
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(Number(barn.lat))) * Math.cos(rad(Number(fix.lat))) * Math.sin(dLng / 2) ** 2;
  const d = 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  const atBarn = d <= BARN_LEAVE_RADIUS_M;
  return { at_barn: atBarn, left: !!seenAtBarn && !atBarn, metres: Math.round(d) };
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
  now = () => Date.now(), onChange = () => {},
  /* Called with readPermission()'s answer whenever it differs from the last one handed over. */
  onPermissionReport = null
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
  /* Until the server answers, the server's own driving cadence (location.mjs CADENCE.MOVING, live-track-1). */
  let cadence = { mode: 'MOVING', every_seconds: 10, or_metres: 25 };
  let lastError = null;
  let permission = 'UNKNOWN';
  let errorCode = null;
  let lastReportKey = null;
  let sendingReportKey = null;
  let watchingPermission = false;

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
      background_capable: provider === PROVIDERS.NATIVE,
      /* What the phone last said it is allowed to do, and what the driver must be shown about it (live-track-1). */
      report: lastReport,
      need: needNow(),
      /* The route he turned sharing off for himself, until it starts again or the day ends. */
      turned_off: running ? null : turnedOff()
    };
  }

  function changed() { try { onChange(state()); } catch { /* never break the app */ } }

  /* Read what the phone is allowed to do, and hand it over only when it changed (release-c location). */
  let lastReport = null;
  /* SAFARI SAYS "prompt" EVEN AFTER ALLOW. A position the browser actually gave is the proof; kept a week. */
  const WEB_OK_KEY = 'hsfWebLocationOk_v1';
  function webProven() {
    const at = Date.parse(store.read(WEB_OK_KEY, null) || '');
    return Number.isFinite(at) && now() - at < 7 * 86400000;
  }
  function markWebOk() { store.write(WEB_OK_KEY, new Date(now()).toISOString()); }
  function needNow() {
    if (!lastReport) return null;
    const n = permissionNeed(lastReport);
    return n === 'ASK' && lastReport.provider !== PROVIDERS.NATIVE && webProven() ? 'OK' : n;
  }
  async function checkPermission({ force = false, send = true } = {}) {
    const report = await readPermission({ win, provider: detectProvider(win), errorCode });
    lastReport = report;
    const key = JSON.stringify(report);
    /* send:false is the readiness check, which carries the answer in its own request. */
    if (!send) { lastReportKey = key; watchWebPermission(); return report; }
    /* ONE REPORT PER CHANGE (weekend-1 gate 11/14): coming back to the app runs this from two visibility listeners at
       once (live-track-1's locationAlive and release-c's back-from-Settings check); both read the same new answer
       before either had HSF's reply, so HSF was told twice. The same answer already on its way is not sent again. */
    if ((force || (key !== lastReportKey && key !== sendingReportKey)) && typeof onPermissionReport === 'function') {
      sendingReportKey = key;
      /* Remembered as told only once HSF has it: no signal now means it is sent on the next look. */
      try { const res = await onPermissionReport(report); if (res && res.ok) lastReportKey = key; }
      catch { /* the route goes on */ }
      finally { if (sendingReportKey === key) sendingReportKey = null; }
    }
    watchWebPermission();
    return report;
  }
  /* A browser that announces a change in its location permission is listened to, once. */
  function watchWebPermission() {
    if (watchingPermission || !win || !win.navigator || !win.navigator.permissions ||
        typeof win.navigator.permissions.query !== 'function' || detectProvider(win) !== PROVIDERS.WEB) return;
    watchingPermission = true;
    try {
      win.navigator.permissions.query({ name: 'geolocation' }).then((st) => {
        if (st && 'onchange' in st) st.onchange = () => { checkPermission(); };
      }, () => {});
    } catch { /* not every browser can */ }
  }
  function turnedOff() { return store.read(TURNED_OFF_KEY, null); }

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
    if (sinceMs < 10000) return false;                       /* the hard floor (CADENCE.FLOOR_SECONDS) */
    if (sinceMs >= (cadence.every_seconds || 10) * 1000) return true;
    const moved = metresBetween(lastSentPoint, fix);
    return moved >= (cadence.or_metres || 25);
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
        /* The bridge only says GRANTED or DENIED here; the full iOS answer is read from status(). */
        onPermission: (p) => { permission = String(p || 'UNKNOWN'); changed(); checkPermission(); }
      });
      return;
    }
    if (!win || !win.navigator || !win.navigator.geolocation) return;
    watchId = win.navigator.geolocation.watchPosition(
      (position) => {
        const was = errorCode;
        permission = 'GRANTED';
        errorCode = null;
        markWebOk();
        if (was) checkPermission();
        const f = fixFrom(position);
        if (f) accept(f);
      },
      (err) => {
        const was = errorCode;
        errorCode = err && err.code ? err.code : null;
        if (errorCode !== was) checkPermission();
        permission = err && err.code === 1 ? 'DENIED' : permission;
        lastError = err && err.code === 1
          ? 'Location permission is off for this phone. Turn it on so the ' +
            'Operator can see where you are.'
          : String((err && err.message) || err);
        changed();
      },
      /* Highest accuracy, and never a cached fix older than 5 s (live-track-1: a fix every 10 s must be a new one). */
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 }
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
    checkPermission,
    provider: () => provider,

    /* ASK FOR LOCATION NOW, NOT ONLY AT GO (live-track-1). Called from the one-screen explainer's button (at pairing,
       on opening the app, the night before). Shows the phone's own prompt and sends nothing anywhere:
         web     one getCurrentPosition, the fix thrown away
         iPhone  build 4 can only prompt from start(). So, ONLY while iOS has never been asked (NOT_DETERMINED) and no
                 route is sharing, start() then stop() at once: start() asks iOS and, permission not being granted yet,
                 starts no updates; stop() leaves nothing running. The answer is read back from status() for a minute
                 and told to HSF as usual. Always comes as iOS's own upgrade prompt at GO (build 4 asks once). */
    async requestPermission() {
      const prov = detectProvider(win);
      if (prov === PROVIDERS.NATIVE) {
        let st = null;
        try { st = await win.HSFLocationNative.status(); } catch { st = null; }
        const p = String((st && st.permission) || '').toUpperCase();
        if (p !== 'NOT_DETERMINED' || running || (st && st.active)) { await checkPermission({ force: true }); return { ok: true, asked: false, permission: p || 'UNKNOWN' }; }
        try {
          await win.HSFLocationNative.start({ cadence, onPosition: () => {}, onError: () => {}, onPermission: () => {} });
        } catch { /* the prompt may still be up */ }
        try { await win.HSFLocationNative.stop(); } catch { /* nothing running */ }
        /* Read the answer back as the driver gives it. */
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => (win.setTimeout ? win.setTimeout(r, 1500) : setTimeout(r, 1500)));
          let now = null;
          try { now = await win.HSFLocationNative.status(); } catch { now = null; }
          const q = String((now && now.permission) || '').toUpperCase();
          if (q && q !== 'NOT_DETERMINED') break;
        }
        const rep = await checkPermission({ force: true });
        changed();
        return { ok: true, asked: true, permission: rep.permission };
      }
      if (win && win.navigator && win.navigator.geolocation) {
        await new Promise((resolve) => {
          try {
            win.navigator.geolocation.getCurrentPosition(() => { errorCode = null; markWebOk(); resolve(); },
              (err) => { errorCode = err && err.code ? err.code : null; resolve(); },
              { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
          } catch { resolve(); }
        });
        const rep = await checkPermission({ force: true });
        changed();
        return { ok: true, asked: true, permission: rep.permission };
      }
      return { ok: false, why: 'this phone cannot share location' };
    },

    /* BACK ON THE SCREEN (live-track-1): carry on a route that is sharing (the page may have been reloaded while the app
       was away), and on the iPhone app make sure the engine is really running; tell HSF what was found. Never starts
       anything for a day the server has closed. */
    async foreground({ onHealth = null } = {}) {
      if (!post) return { ok: false };
      if (!running) {
        const r = await this.resume().catch(() => null);
        if (r && r.resumed) { changed(); }
      }
      const prov = detectProvider(win);
      if (prov !== PROVIDERS.NATIVE) return { ok: true, provider: prov, running };
      let st = null;
      try { st = await win.HSFLocationNative.status(); } catch { st = null; }
      const h = nativeHealth({ status: st, serverTracking: running });
      if (h.verdict === 'REARM') {
        /* start() is idempotent in build 4: it refreshes the token and the session and starts updates again. */
        try { win.HSFLocationNative.start({ cadence, onPosition: (position) => { const f = fixFrom(position); if (f) accept(f); },
          onError: (err) => { lastError = String((err && err.message) || err); changed(); },
          onPermission: () => { checkPermission(); } }); } catch { /* reported below */ }
      } else if (h.verdict === 'STOP') {
        try { win.HSFLocationNative.stop(); } catch { /* already stopped */ }
      }
      const report = { action: 'HEALTH', verdict: h.verdict, why: h.why,
        native_active: !!(st && st.active), native_updating: !!(st && st.updating),
        last_sent_at: (st && st.lastSentAt) || null, queued: st && Number.isFinite(Number(st.queued)) ? Number(st.queued) : null,
        last_error: st && st.lastError ? String(st.lastError).slice(0, 200) : null,
        permission: st && st.permission ? String(st.permission) : null, session_open: running };
      if (typeof onHealth === 'function') { try { await onHealth(report); } catch { /* the route goes on */ } }
      else { try { await post('/api/driver/location', report); } catch { /* next time */ } }
      return { ok: true, provider: prov, health: h };
    },

    /* THE BARN GEOFENCE, WHILE THE APP IS OPEN (live-track-1). `fixNow` is one fresh fix (never sent); `remember` keeps
       "seen at the barn today" on the phone. When he has left the barn and no route is sharing, sharing starts for his
       route (started_by AUTO_LEFT_BARN). It records no departure: GO is still his, and still asked for. */
    async checkBarn({ routeId, date, barn, departed = false } = {}) {
      if (running || departed || !routeId || !barn) return { started: false };
      const fix = await new Promise((resolve) => {
        try {
          if (!win || !win.navigator || !win.navigator.geolocation) return resolve(null);
          win.navigator.geolocation.getCurrentPosition(
            (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy }),
            () => resolve(null), { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
        } catch { resolve(null); }
      });
      const key = 'hsfSeenAtBarn_v1';
      const seen = store.read(key, null);
      const seenToday = !!(seen && seen.date === date && seen.route_id === routeId);
      const g = barnGeofence({ seenAtBarn: seenToday, fix, barn });
      if (g.at_barn === true && !seenToday) store.write(key, { date, route_id: routeId, at: new Date(now()).toISOString() });
      if (!g.left) return { started: false, at_barn: g.at_barn };
      const res = await this.start({ routeId, date, startedBy: 'AUTO_LEFT_BARN' });
      return { started: !!(res && res.ok), auto: true };
    },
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
      store.write(TURNED_OFF_KEY, null);
      persist();
      beginWatching();
      changed();
      checkPermission();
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
    /* SHARING TURNED OFF BY THE DRIVER, remembered for this route so he can turn it back on; any other end
       of sharing (the day closed, the server closed it) forgets it. */
    store.write(TURNED_OFF_KEY, had && reason === 'DRIVER_STOPPED'
      ? { route_id: had.route_id, date: had.date, at: new Date(now()).toISOString() } : null);
    session = null;
    persist();
    changed();
    return { ok: true, stopped: !!had, reason };
  }
}
